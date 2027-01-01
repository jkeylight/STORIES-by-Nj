import { useEffect, useRef, useState } from "react";
import { useLenis } from "./lib/lenis";

/**
 * Director's Viewfinder — Phase 0 shell.
 *
 * Proves the three load-bearing pieces before any editor work:
 *   1. Lenis mounts once and tears down cleanly (StrictMode-safe)
 *   2. Tailwind v4 theme tokens resolve (background/surface/accent/…)
 *   3. Constraint-driven focus mode animates without layout thrash
 */
function App() {
  const lenis = useLenis();
  const [focus, setFocus] = useState(false);
  const [typed, setTyped] = useState("");
  const surfaceRef = useRef<HTMLDivElement>(null);

  // Esc exits focus mode; edge-hover re-enters
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setFocus(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // When typing, the UI breathes — chrome dims to 8%
  const breathing = focus && typed.length > 0;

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
          {["Manifesto", "Treatments", "Screenplays", "Research"].map(
            (item, i) => (
              <button
                key={item}
                className={`mb-1 w-full rounded px-3 py-2 text-left text-sm transition-colors duration-200 ${
                  i === 0
                    ? "bg-surface-highlight text-primary"
                    : "text-secondary hover:bg-surface-highlight hover:text-primary"
                }`}
              >
                <span className="mr-2 font-mono text-[10px] text-secondary">
                  {String(i + 1).padStart(2, "0")}
                </span>
                {item}
              </button>
            ),
          )}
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

        {/* Measure locks to ~66ch — the constraint that makes focus feel right */}
        <div className="flex-1 overflow-y-auto" data-lenis-prevent>
          <div
            ref={surfaceRef}
            contentEditable
            suppressContentEditableWarning
            spellCheck={false}
            onInput={(e) => setTyped(e.currentTarget.textContent ?? "")}
            role="textbox"
            aria-label="Writing surface"
            aria-multiline="true"
            tabIndex={0}
            className="editor-surface focus-ring mx-auto my-16 w-full max-w-[66ch] px-6 text-lg"
          >
            <p>
              The camera does not record what happened. It records what you
              decided to look at.
            </p>
            <p className="text-secondary">
              Begin drafting — the interface recedes as you type.
            </p>
          </div>
        </div>

        <footer
          className="flex items-center justify-between border-t border-border px-6 py-2 font-mono text-[11px] text-secondary transition-opacity duration-[600ms]"
          style={{ opacity: breathing ? 0.08 : 1 }}
        >
          <span>{typed.length} chars</span>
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
