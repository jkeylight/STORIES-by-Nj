import { useRef, useLayoutEffect, useState } from "react";
import gsap from "gsap";
import { Flip } from "gsap/Flip";
import { StoryboardFrame } from "./StoryboardFrame";
import { AspectRatioToggle } from "./AspectRatioToggle";
import { ASPECT_RATIOS, type AspectRatioKey } from "@/lib/storyboard/constants";
import { useShots } from "@/hooks/useShots";
import { prefersReducedMotion } from "@/lib/motion";

gsap.registerPlugin(Flip);

interface StoryboardGridProps {
  sceneId: string;
}

/**
 * The reflow engine, now fed by SQLite instead of mock rows.
 *
 * CAPTURE ORDER (the defect in the spec's version): Flip.getState must run
 * BEFORE the aspect-ratio change. Capturing inside the layout effect — even
 * wrapped in requestAnimationFrame — records the NEW layout, so Flip.from
 * animates new → new and nothing moves. So the click handler captures the
 * OLD bounds into a ref, and the layout effect (post-commit, pre-paint)
 * plays them against the NEW layout.
 */
export function StoryboardGrid({ sceneId }: StoryboardGridProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const pendingFlip = useRef<ReturnType<typeof Flip.getState> | null>(null);

  const { shots, loading, title, aspectRatio, addShot, setAspectRatio } =
    useShots(sceneId);

  const handleRatioChange = (ratio: AspectRatioKey) => {
    if (ratio === aspectRatio) return;
    pendingFlip.current = Flip.getState(".frame-item"); // OLD layout
    void setAspectRatio(ratio); // local state now, SQLite right after
  };

  useLayoutEffect(() => {
    const state = pendingFlip.current;
    if (!state) return;
    pendingFlip.current = null;
    // Reduced motion: layout still changes instantly, just without the tween
    // (the CSS kill-switch in index.css cannot cover GSAP — TTD §3.6).
    if (prefersReducedMotion()) return;
    Flip.from(state, {
      duration: 0.7,
      ease: "power3.inOut",
      absolute: true, // pins elements during reflow — no scroll jump
      stagger: 0.02, // subtle wave across the grid
      // No props:["aspectRatio"] — aspect-ratio is a LAYOUT property;
      // tweening it concurrently fights Flip's transform math and jitters.
      // Flip's bounds capture already handles the size delta natively.
    });
  }, [aspectRatio]);

  const ratio = aspectRatio ?? "16:9";

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      {/* Top Control Bar */}
      <div className="glass-panel flex items-center justify-between border-b border-border px-6 py-4">
        <h2 className="font-serif text-xl tracking-wide text-primary">
          {title}
        </h2>
        <div className="flex items-center gap-4">
          <AspectRatioToggle current={ratio} onChange={handleRatioChange} />
          <button
            onClick={() => void addShot()}
            disabled={!sceneId}
            className="rounded-md border border-accent/30 bg-accent/10 px-3 py-1.5 font-mono text-xs text-accent transition-colors duration-200 hover:bg-accent/20 disabled:opacity-40"
          >
            + ADD SHOT
          </button>
        </div>
      </div>

      {/* The Grid — data-lenis-prevent: wheel scrolls this container
          natively, otherwise Lenis hijacks the wheel for a window that
          never scrolls. */}
      <div className="flex-1 overflow-y-auto p-6" data-lenis-prevent>
        {loading ? (
          <div className="flex h-full items-center justify-center">
            <div
              className="h-6 w-6 animate-spin rounded-full border-2 border-accent border-t-transparent"
              aria-hidden
            />
            <span className="sr-only">Loading sequence</span>
          </div>
        ) : shots.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-4 text-secondary/50">
            <p className="font-mono text-sm tracking-widest">
              NO SHOTS IN SEQUENCE
            </p>
            <button
              onClick={() => void addShot()}
              className="text-xs text-accent hover:underline"
            >
              Create your first frame
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
            {shots.map((shot) => (
              <StoryboardFrame
                key={shot.id}
                shot={shot}
                aspectRatio={ASPECT_RATIOS[ratio]}
                isSelected={selectedId === shot.id}
                onSelect={setSelectedId}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
