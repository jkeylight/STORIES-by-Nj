import { useEffect, useState } from "react";
import { useLenis } from "./lib/lenis";
import { ensureSeedDocument } from "./lib/db";
import { openDoc, type OpenDoc } from "./lib/crdt";
import { Editor } from "./components/Editor";
import { StoryboardGrid } from "./components/storyboard/StoryboardGrid";

type View = "write" | "board";

/**
 * Director's Viewfinder — Phase 1 shell.
 *
 * Load-bearing pieces:
 *   1. Lenis mounts once and tears down cleanly (StrictMode-safe)
 *   2. Tailwind v4 theme tokens resolve (background/surface/accent/…)
 *   3. Focus mode animates without layout thrash
 *   4. CRDT document opens from SQLite and persists through kills (S1 gate)
 */
function App() {
  const lenis = useLenis();
  const [focus, setFocus] = useState(false);
  const [view, setView] = useState<View>("write");
  const [chars, setChars] = useState(0);
  const [doc, setDoc] = useState<OpenDoc | null>(null);
  const [docId, setDocId] = useState<string | null>(null);
  const [sceneId, setSceneId] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);

  // Esc exits focus mode; edge-hover re-enters
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setFocus(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Open the CRDT document — StrictMode-safe: cancel flag + destroy.
  useEffect(() => {
    let cancelled = false;
    let opened: OpenDoc | null = null;
    (async () => {
      try {
        const seed = await ensureSeedDocument();
        if (cancelled) return;
        opened = await openDoc(seed.documentId);
        if (cancelled) {
          await opened.destroy();
          return;
        }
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
      void opened?.destroy();
      setDoc(null);
    };
  }, []);

  // When typing, the UI breathes — chrome dims to 8%
  const breathing = focus && chars > 0;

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
          <p className="mt-1 font-mono text-xs text-accent">v0.3.0</p>
        </header>
        <nav className="flex-1 overflow-y-auto p-3">
          {(
            [
              { id: "write", label: "Draft" },
              { id: "board", label: "Storyboard" },
              { id: "treatments", label: "Treatments" },
              { id: "screenplays", label: "Screenplays" },
              { id: "research", label: "Research" },
            ] as const
          ).map((item, i) => {
            const isView = item.id === "write" || item.id === "board";
            const active = item.id === view;
            return (
              <button
                key={item.id}
                onClick={isView ? () => setView(item.id) : undefined}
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
      </aside>

      {/* ── Center: writing surface ──────────────────────────────────── */}
      <main className="flex min-w-0 flex-1 flex-col">
        <header
          className="flex items-center justify-between border-b border-border px-6 py-3 transition-opacity duration-[600ms]"
          style={{ opacity: breathing ? 0.08 : 1 }}
        >
          <div className="flex items-center gap-3">
            <span className="h-2 w-2 rounded-full bg-accent" />
            <span className="font-mono text-xs text-secondary">
              {focus ? "FOCUS" : "EDIT"} · 2.39:1
            </span>
          </div>
          <div className="flex items-center gap-2">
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
          <span>{lenis ? "lenis · autoRaf" : "lenis · initializing"}</span>
          <span>60fps target</span>
        </footer>
      </main>

      {/* ── Right rail: contextual research ──────────────────────────── */}
      <aside
        className="flex w-72 shrink-0 flex-col border-l border-border bg-surface transition-all duration-[600ms] ease-[cubic-bezier(0.16,1,0.3,1)]"
        style={{
          marginRight: focus ? "-18rem" : 0,
          opacity: focus ? 0 : 1,
        }}
        aria-hidden={focus}
      >
        <header className="border-b border-border px-5 py-4">
          <p className="text-[11px] tracking-[0.22em] text-secondary uppercase">
            Reference
          </p>
        </header>
        <div className="flex-1 space-y-3 p-4">
          {[
            { k: "Lens", v: "35mm · T1.4" },
            { k: "Movement", v: "Slow dolly in" },
            { k: "Light", v: "Chiaroscuro" },
            { k: "Audio", v: "Room tone, distant bell" },
          ].map(({ k, v }) => (
            <div
              key={k}
              className="rounded border border-border bg-surface-highlight/60 p-3"
            >
              <p className="text-[10px] tracking-[0.18em] text-secondary uppercase">
                {k}
              </p>
              <p className="mt-1 font-mono text-sm text-primary">{v}</p>
            </div>
          ))}
        </div>
      </aside>
    </div>
  );
}

export default App;
