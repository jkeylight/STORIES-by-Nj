// ── CRDT lifecycle: one Y.Doc per document, persisted to SQLite ─────────────
//
// Architecture (ratified v0.3.0):
//   doc_state   = materialized current state  → fast load
//   doc_updates = append-only log             → THAT is the version history
// Load: apply doc_state; if missing, replay doc_updates in seq order
//       (covers fresh docs and a crash before the state upsert).
// Save: ydoc 'update' events merge into a pending buffer, flushed on a
//       400ms debounce → appendUpdate (tiny). The full state upsert is
//       throttled to every 10s (or forced on destroy) so continuous typing
//       never re-encodes a whole 100k-word doc on the main thread.
//       Updates are the safety net; state is only an optimization.
//
// Stage 0 (TTD §3.1) hardening:
//   - A failed appendUpdate NEVER discards the pending buffer: the update
//     is re-merged into `pending` and retried with backoff. (The previous
//     code nulled `pending` before the await, so a failed write silently
//     dropped edits from the durable log.)
//   - Save status is observable: 'unsaved' → 'saving' → 'saved' | 'error'.
//     The UI must never show 'saved' before appendUpdate has resolved.
//   - flush() forces pending writes out without detaching (Ctrl+S, and
//     the window-close path in App.tsx).
//   - Auto-compaction: when the update log passes the threshold, snapshot
//     the encoded state and prune the log rows it covers — all inside the
//     serialized queue, ordered state → snapshot → prune, so an interrupt
//     at any point leaves a valid load path (TTD §3.4).
import * as Y from "yjs";
import {
  appendUpdate,
  createSnapshot,
  getMaxSeq,
  getUpdateStats,
  loadDocState,
  loadUpdates,
  pruneUpdatesUpTo,
  saveDocState,
} from "./db";

const LOAD_ORIGIN = "load"; // updates applied during load are never re-saved
const FLUSH_DEBOUNCE_MS = 400;
const STATE_SAVE_INTERVAL_MS = 10_000;
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 8_000;

/** Compaction thresholds (TTD §3.4 / project.md Phase 1). */
export const COMPACT_MIN_UPDATES = 200;
export const COMPACT_MIN_BYTES = 2_000_000;

export type SaveStatus = "saved" | "unsaved" | "saving" | "error";
export type OnSaveStatus = (status: SaveStatus, error?: string) => void;

export interface OpenDoc {
  ydoc: Y.Doc;
  /** Flushes pending writes, then detaches. Safe to call twice. */
  destroy: () => Promise<void>;
  /** Forces pending writes to SQLite now; rejects if the write failed
   *  (the data stays buffered and a retry is already scheduled). */
  flush: () => Promise<void>;
  /** Snapshots current state and prunes covered update-log rows. */
  compact: () => Promise<void>;
}

export interface OpenDocOptions {
  onSaveStatus?: OnSaveStatus;
}

export async function openDoc(
  documentId: string,
  options: OpenDocOptions = {},
): Promise<OpenDoc> {
  const ydoc = new Y.Doc();

  // ── Load ────────────────────────────────────────────────────────────────
  const state = await loadDocState(documentId);
  if (state) {
    Y.applyUpdate(ydoc, state, LOAD_ORIGIN);
  } else {
    for (const update of await loadUpdates(documentId)) {
      Y.applyUpdate(ydoc, update, LOAD_ORIGIN);
    }
  }

  // ── Save-status reporting ───────────────────────────────────────────────
  let destroyed = false;
  const emit = (next: SaveStatus, error?: string): void => {
    if (destroyed) return;
    try {
      options.onSaveStatus?.(next, error);
    } catch {
      // A broken status listener must never break saving.
    }
  };

  // ── Persist loop ────────────────────────────────────────────────────────
  let pending: Uint8Array | null = null;
  let stateDirty = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stateTimer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let retryAttempt = 0;
  let lastStateSave = Date.now();
  let compactQueued = false;

  // Serializes flushes — concurrent MAX(seq)+1 inserts would collide.
  let queue: Promise<unknown> = Promise.resolve();
  const runExclusive = <T,>(task: () => Promise<T>): Promise<T> => {
    const result = queue.then(task, task) as Promise<T>;
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };

  const clearTimer = (): void => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  };

  const scheduleRetry = (): void => {
    if (destroyed || retryTimer) return;
    const delay = Math.min(
      RETRY_BASE_MS * 2 ** retryAttempt,
      RETRY_MAX_MS,
    );
    retryAttempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void runExclusive(() => doFlush(false)).catch(() => {
        // doFlush already emitted 'error' and re-scheduled the retry;
        // the status UI is the user-visible channel, not this log.
      });
    }, delay);
  };

  const doFlush = async (
    force: boolean,
    scheduleRetryOnFailure = true,
  ): Promise<void> => {
    clearTimer();
    const sending = pending;
    pending = null;
    if (sending) {
      emit("saving");
      try {
        await appendUpdate(documentId, sending, "local");
      } catch (e) {
        // NEVER discard: put the failed update back, merged with anything
        // that arrived while the write was in flight, then retry.
        pending = pending ? Y.mergeUpdates([sending, pending]) : sending;
        emit("error", e instanceof Error ? e.message : String(e));
        if (scheduleRetryOnFailure) scheduleRetry();
        throw e;
      }
      retryAttempt = 0;
    }
    if (stateDirty) {
      const elapsed = Date.now() - lastStateSave;
      if (force || elapsed >= STATE_SAVE_INTERVAL_MS) {
        emit("saving");
        try {
          await saveDocState(
            documentId,
            Y.encodeStateAsUpdate(ydoc),
            Y.encodeStateVector(ydoc),
          );
        } catch (e) {
          // state remains dirty; the log already holds the data, and the
          // next flush (retry or edit) re-attempts the upsert.
          emit("error", e instanceof Error ? e.message : String(e));
          if (scheduleRetryOnFailure) scheduleRetry();
          throw e;
        }
        stateDirty = false;
        lastStateSave = Date.now();
      } else if (!stateTimer) {
        // Typing stopped before the interval elapsed — re-arm, or state would
        // stay stale forever (flush only fires on edit-quiescence).
        stateTimer = setTimeout(
          () => {
            stateTimer = null;
            void runExclusive(() => doFlush(false)).catch(() => {});
          },
          STATE_SAVE_INTERVAL_MS - elapsed + 10,
        );
      }
    }
    // 'saved' only once the append above has resolved — never optimistically.
    if (!pending && !stateDirty) emit("saved");
    else if (pending) emit("unsaved");
  };

  // ── Compaction (runs inside the same serialized queue) ──────────────────
  const compactTask = async (force: boolean): Promise<void> => {
    await doFlush(true);
    const stats = await getUpdateStats(documentId);
    if (stats.count === 0) return;
    if (!force && stats.count < COMPACT_MIN_UPDATES && stats.bytes < COMPACT_MIN_BYTES) {
      return;
    }
    // Order is the crash-safety contract: materialized state first, then a
    // named snapshot of the same encoded state, THEN prune the log rows the
    // snapshot covers. Interrupted anywhere, doc_state (fast path) or the
    // snapshot still carries everything; prune is idempotent to re-run.
    const encoded = Y.encodeStateAsUpdate(ydoc);
    await saveDocState(documentId, encoded, Y.encodeStateVector(ydoc));
    stateDirty = false;
    lastStateSave = Date.now();
    const seq = await getMaxSeq(documentId);
    if (seq <= 0) return;
    await createSnapshot(
      documentId,
      `auto-compaction ${new Date().toISOString()}`,
      encoded,
    );
    await pruneUpdatesUpTo(documentId, seq);
  };

  const maybeCompact = (): void => {
    if (destroyed || compactQueued) return;
    compactQueued = true;
    void runExclusive(() => compactTask(false))
      .catch((e) => {
        // Compaction failure must NOT flip the save status to 'error':
        // the writes themselves already succeeded — this is housekeeping.
        console.error("[crdt] auto-compaction failed:", e);
      })
      .finally(() => {
        compactQueued = false;
      });
  };

  const onUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin === LOAD_ORIGIN) return; // what we just loaded — already stored
    pending = pending ? Y.mergeUpdates([pending, update]) : update;
    stateDirty = true;
    emit("unsaved");
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void runExclusive(() => doFlush(false))
        .then(() => maybeCompact())
        .catch(() => {
          // Already emitted as 'error' + retry scheduled by doFlush.
        });
    }, FLUSH_DEBOUNCE_MS);
  };

  ydoc.on("update", onUpdate);

  const flush = async (): Promise<void> => {
    if (destroyed) return;
    await runExclusive(() => doFlush(true));
  };

  const destroy = async (): Promise<void> => {
    if (destroyed) return;
    destroyed = true;
    ydoc.off("update", onUpdate);
    if (stateTimer) {
      clearTimeout(stateTimer);
      stateTimer = null;
    }
    clearTimer();
    // Final forced flush, one immediate retry. Scheduling is disabled here:
    // we are detaching, and the caller (App cleanup / close handler) owns
    // surfacing a failure that survives both attempts.
    try {
      await runExclusive(() => doFlush(true, false));
    } catch (e) {
      console.error("[crdt] final flush failed, retrying once:", e);
      await runExclusive(() => doFlush(true, false)).catch((retryError) => {
        console.error("[crdt] final flush retry failed:", retryError);
      });
    }
    ydoc.destroy();
  };

  const compact = async (): Promise<void> => {
    if (destroyed) return;
    await runExclusive(() => compactTask(true));
  };

  // Freshly loaded documents are, by definition, already persisted.
  options.onSaveStatus?.("saved");

  return { ydoc, destroy, flush, compact };
}
