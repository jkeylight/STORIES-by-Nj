import { useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useLenis } from "./lib/lenis";
import { createBackup, ensureSeedDocument } from "./lib/db";
import { openDoc, type OpenDoc, type SaveStatus } from "./lib/crdt";
import { Editor } from "./components/Editor";
import { StoryboardGrid } from "./components/storyboard/StoryboardGrid";

type View = "write" | "board";

const SAVE_STATUS_LABEL: Record<SaveStatus, string> = {
  saved: "Saved",
  unsaved: "Unsaved changes",
  saving: "Saving…",
  error: "Save failed",
};

/**
 * Director's Viewfinder — Phase 1 shell + Stage 0 save reliability.
 *
 * Load-bearing pieces:
 *   1. Lenis mounts once and tears down cleanly (StrictMode-safe)
 *   2. Tailwind v4 theme tokens resolve (background/surface/accent/…)
 *   3. Focus mode dims chrome only while actively typing (Stage 0 fix:
 *      previously `chars > 0` kept it dimmed forever once text existed)
 *   4. CRDT document opens from SQLite and persists through kills (S1 gate)
 *   5. Save status is visible and failures are retryable — the UI never
 *      reports "Saved" before the write resolves (TTD §3.1)
 *   6. Window close flushes pending writes before allowing close
 */
function App() {
  useLenis();
  const [focus, setFocus] = useState(false);
  const [view, setView] = useState<View>("write");
  const [chars, setChars] = useState(0);
  const [typing, setTyping] = useState(false);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [doc, setDoc] = useState<OpenDoc | null>(null);
  const docRef = useRef<OpenDoc | null>(null);
  const [docId, setDocId] = useState<string | null>(null);
  const [sceneId, setSceneId] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("saved");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [backupMsg, setBackupMsg] = useState<string | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);

  // Status callbacks arrive from Yjs update events / flush timers, which can
  // fire while Editor syncs during a render pass (the session-(b) bug).
  // Deferring to a microtask keeps setState out of the render phase.
  const handleSaveStatus = useCallback(
    (next: SaveStatus, error?: string) => {
      queueMicrotask(() => {
        setSaveStatus(next);
        setSaveError(next === "error" ? error ?? "Unknown error" : null);
      });
    },
    [],
  );

  const handleRetrySave = useCallback(() => {
    void docRef.current?.flush().catch((e) => {
      console.error("[app] manual save retry failed:", e);
    });
  }, []);

  // Manual whole-database backup (TTD §3.3). Automatic scheduling and the
  // in-app restore flow (needs an app-restart swap) are tracked in CDD.
  const handleBackup = useCallback(async () => {
    if (!isTauri()) {
      setBackupMsg("Backups only work inside the desktop app, not a browser.");
      return;
    }
    setBackupBusy(true);
    setBackupMsg(null);
    try {
      const backup = await createBackup();
      setBackupMsg(`Backup created: ${backup.name}`);
    } catch (e) {
      console.error("[app] backup failed:", e);
      setBackupMsg(`Backup failed: ${String(e)}`);
    } finally {
      setBackupBusy(false);
    }
  }, []);

  // Focus-mode breathing dims only while typing, undims after a short idle.
  const handleActivity = useCallback(() => {
    setTyping(true);
    if (typingTimer.current) clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => setTyping(false), 2500);
  }, []);

  useEffect(() => {
    return () => {
      if (typingTimer.current) clearTimeout(typingTimer.current);
    };
  }, []);

  // Esc exits focus mode
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setFocus(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Flush pending writes before the window is allowed to close (TTD §3.1).
  // React unmount alone is not a reliable close signal in Tauri: without
  // this, typing and closing within the 400ms debounce window can lose
  // the last edits. destroy() after a successful explicit close.
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    getCurrentWindow()
      .onCloseRequested(async (event) => {
        event.preventDefault();
        try {
          await docRef.current?.flush();
        } catch (e) {
          // flush() keeps the buffer and schedules a retry, but the user
          // asked to close — surface loudly, then let them close anyway;
          // the in-memory edits are still in doc_state history on disk
          // from the last successful write.
          console.error("[app] flush on close failed:", e);
        }
        try {
          await getCurrentWindow().destroy();
        } catch {
          // Window already gone — nothing left to do.
        }
      })
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch((e) => console.error("[app] close handler failed:", e));
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // Open the CRDT document — StrictMode-safe: cancel flag + destroy.
  useEffect(() => {
    let cancelled = false;
    let opened: OpenDoc | null = null;
    (async () => {
      try {
        // Plain browser/preview has no Tauri bridge — say so plainly instead
        // of surfacing plugin-sql's "reading 'invoke'" TypeError.
        if (!isTauri()) {
          if (!cancelled) {
            setOpenError(
              "This page is running in a web browser, not the desktop app. " +
                "Close it, run `npm run tauri -- dev` in the project folder, and use the app window that opens.",
            );
          }
          return;
        }
        const seed = await ensureSeedDocument();
        if (cancelled) return;
        opened = await openDoc(seed.documentId, {
          onSaveStatus: handleSaveStatus,
        });
        if (cancelled) {
          await opened.destroy();
          return;
        }
        docRef.current = opened;
        setDocId(seed.documentId);
        setSceneId(seed.sceneId);
        setDoc(opened);
      } catch (e) {
        console.error("[app] failed to open document:", e);
        if (!cancelled) setOpenError(String(e));
      }
    })();
    return () => {
      cancelled = true;
      if (docRef.current === opened) docRef.current = null;
      void opened?.destroy().catch((e) => {
        console.error("[app] document destroy failed:", e);
      });
      setDoc(null);
    };
  }, [handleSaveStatus]);

  // When typing, the UI breathes — chrome dims to 8% (only while typing).
  const breathing = focus && typing;

  return (
    <div className="flex h-full overflow-hidden bg-background text-primary">
      {/* ── Left rail: document tree ─────────────────────────────────── */}
      <aside
        className="flex w-64 shrink-0 flex-col border-r border-border bg-surface transition-all duration-[600ms] ease-[cubic-bezier(0.16,1,0.3,1)]"
        style={{
          marginLeft: focus ? "-16rem" : 0,
          opacity: focus ? 0 : 1,
        }}
        aria-hidden={focus}
      >
        <header className="border-b border-border px-5 py-4">
          <p className="text-[11px] tracking-[0.22em] text-secondary uppercase">
            Stories by Nj
          </p>
        </header>
        <nav className="flex-1 overflow-y-auto p-3">
          {(
            [
              { id: "write", label: "Draft" },
              { id: "board", label: "Storyboard" },
            ] as const
          ).map((item, i) => {
            const active = item.id === view;
            return (
              <button
                key={item.id}
                onClick={() => setView(item.id)}
                aria-current={active ? "page" : undefined}
                className={`mb-1 w-full rounded px-3 py-2 text-left text-sm transition-colors duration-200 ${
                  active
                    ? "bg-surface-highlight text-primary"
                    : "text-secondary hover:bg-surface-highlight hover:text-primary"
                }`}
              >
                <span className="mr-2 font-mono text-[10px] text-secondary">
                  {String(i + 1).padStart(2, "0")}
                </span>
                {item.label}
              </button>
            );
          })}
        </nav>
        <div className="border-t border-border p-3">
          <button
            onClick={() => void handleBackup()}
            disabled={backupBusy}
            className="focus-ring w-full rounded border border-border px-3 py-2 text-left text-xs text-secondary transition-colors duration-200 hover:border-accent/50 hover:text-accent disabled:opacity-40"
          >
            {backupBusy ? "Backing up…" : "Back up database"}
          </button>
          {backupMsg && (
            <p
              role="status"
              className={`mt-2 font-mono text-[10px] leading-relaxed ${
                backupMsg.startsWith("Backup failed")
                  ? "text-danger"
                  : "text-secondary"
              }`}
            >
              {backupMsg}
            </p>
          )}
        </div>
      </aside>

      {/* ── Center: writing surface ──────────────────────────────────── */}
      <main className="flex min-w-0 flex-1 flex-col">
        <header
          className="flex items-center justify-between border-b border-border px-6 py-3 transition-opacity duration-[600ms]"
          style={{ opacity: breathing ? 0.08 : 1 }}
        >
          <div className="flex items-center gap-3">
            <span
              className={`h-2 w-2 rounded-full ${
                saveStatus === "error" ? "bg-danger" : "bg-accent"
              }`}
            />
            <span className="font-mono text-xs text-secondary">
              {focus ? "FOCUS" : "EDIT"}
            </span>
          </div>
          <div className="flex items-center gap-3">
            {/* Save state (TTD §3.1): visible, honest, retryable on failure. */}
            <span
              role="status"
              title={saveStatus === "error" && saveError ? saveError : undefined}
              className={`font-mono text-[11px] ${
                saveStatus === "error" ? "text-danger" : "text-secondary"
              }`}
            >
              {SAVE_STATUS_LABEL[saveStatus]}
            </span>
            {saveStatus === "error" && (
              <button
                onClick={handleRetrySave}
                className="focus-ring rounded border border-danger/50 px-3 py-1.5 text-xs text-danger transition-colors duration-200 hover:bg-danger/10"
              >
                Retry save
              </button>
            )}
            <button
              onClick={() => setFocus((f) => !f)}
              className="focus-ring rounded border border-border px-3 py-1.5 text-xs text-secondary transition-colors duration-200 hover:border-accent/50 hover:text-accent"
            >
              {focus ? "Exit focus (Esc)" : "Enter focus"}
            </button>
          </div>
        </header>

        {view === "write" ? (
          /* Measure locks to ~66ch — the constraint that makes focus feel
             right. data-lenis-prevent: wheel events here scroll natively. */
          <div className="flex-1 overflow-y-auto" data-lenis-prevent>
            <div className="mx-auto my-16 w-full max-w-[66ch] px-6 text-lg">
              {openError ? (
                <p className="font-mono text-sm text-danger">
                  Failed to open document: {openError}
                </p>
              ) : doc ? (
                <Editor
                  key={docId ?? "doc"}
                  ydoc={doc.ydoc}
                  onChange={setChars}
                  onActivity={handleActivity}
                />
              ) : (
                <p className="text-secondary">Opening document…</p>
              )}
            </div>
          </div>
        ) : sceneId ? (
          <StoryboardGrid sceneId={sceneId} />
        ) : (
          <p className="p-6 text-secondary">Opening sequence…</p>
        )}

        <footer
          className="flex items-center justify-between border-t border-border px-6 py-2 font-mono text-[11px] text-secondary transition-opacity duration-[600ms]"
          style={{ opacity: breathing ? 0.08 : 1 }}
        >
          <span>{chars} chars</span>
          <span
            className={saveStatus === "error" ? "text-danger" : undefined}
            title={saveStatus === "error" && saveError ? saveError : undefined}
          >
            {SAVE_STATUS_LABEL[saveStatus]}
            {saveStatus === "error" && saveError ? ` — ${saveError}` : ""}
          </span>
          <span>Offline · SQLite</span>
        </footer>
      </main>
    </div>
  );
}

export default App;
