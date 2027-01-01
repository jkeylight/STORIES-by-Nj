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
import * as Y from "yjs";
import {
  appendUpdate,
  loadDocState,
  loadUpdates,
  saveDocState,
} from "./db";

const LOAD_ORIGIN = "load"; // updates applied during load are never re-saved
const FLUSH_DEBOUNCE_MS = 400;
const STATE_SAVE_INTERVAL_MS = 10_000;

export interface OpenDoc {
  ydoc: Y.Doc;
  /** Flushes pending writes, then detaches. Safe to call twice. */
  destroy: () => Promise<void>;
}

export async function openDoc(documentId: string): Promise<OpenDoc> {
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

  // ── Persist loop ────────────────────────────────────────────────────────
  let pending: Uint8Array | null = null;
  let stateDirty = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stateTimer: ReturnType<typeof setTimeout> | null = null;
  let lastStateSave = Date.now();

  // Serializes flushes — concurrent MAX(seq)+1 inserts would collide.
  let queue: Promise<void> = Promise.resolve();
  const runExclusive = (task: () => Promise<void>): Promise<void> => {
    queue = queue.then(task, task);
    return queue;
  };

  const doFlush = async (force: boolean): Promise<void> => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    const update = pending;
    pending = null;
    if (update) {
      await appendUpdate(documentId, update, "local");
    }
    if (stateDirty) {
      const elapsed = Date.now() - lastStateSave;
      if (force || elapsed >= STATE_SAVE_INTERVAL_MS) {
        await saveDocState(
          documentId,
          Y.encodeStateAsUpdate(ydoc),
          Y.encodeStateVector(ydoc),
        );
        stateDirty = false;
        lastStateSave = Date.now();
      } else if (!stateTimer) {
        // Typing stopped before the interval elapsed — re-arm, or state would
        // stay stale forever (flush only fires on edit-quiescence).
        stateTimer = setTimeout(
          () => {
            stateTimer = null;
            void runExclusive(() => doFlush(false)).catch((e) =>
              console.error("[crdt] deferred state save failed:", e),
            );
          },
          STATE_SAVE_INTERVAL_MS - elapsed + 10,
        );
      }
    }
  };

  const onUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin === LOAD_ORIGIN) return; // what we just loaded — already stored
    pending = pending ? Y.mergeUpdates([pending, update]) : update;
    stateDirty = true;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      void runExclusive(() => doFlush(false)).catch((e) =>
        console.error("[crdt] flush failed:", e),
      );
    }, FLUSH_DEBOUNCE_MS);
  };

  ydoc.on("update", onUpdate);

  let destroyed = false;
  const destroy = async (): Promise<void> => {
    if (destroyed) return;
    destroyed = true;
    ydoc.off("update", onUpdate);
    if (stateTimer) {
      clearTimeout(stateTimer);
      stateTimer = null;
    }
    await runExclusive(() => doFlush(true)).catch((e) =>
      console.error("[crdt] final flush failed:", e),
    );
    ydoc.destroy();
  };

  return { ydoc, destroy };
}
