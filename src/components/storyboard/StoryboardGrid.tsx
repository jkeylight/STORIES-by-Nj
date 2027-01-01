import { useState, useRef, useLayoutEffect } from "react";
import gsap from "gsap";
import { Flip } from "gsap/Flip";
import { StoryboardFrame } from "./StoryboardFrame";
import { AspectRatioToggle } from "./AspectRatioToggle";
import {
  ASPECT_RATIOS,
  type AspectRatioKey,
  type ShotData,
} from "@/lib/storyboard/constants";

gsap.registerPlugin(Flip);

interface StoryboardGridProps {
  shots: ShotData[];
}

/**
 * The reflow engine. GSAP Flip captures each frame's bounds BEFORE the
 * aspect-ratio change and animates old -> new after the re-render.
 *
 * CAPTURE ORDER MATTERS: Flip.getState must run before the state change.
 * Capturing inside the layout effect (post-mutation) would record the NEW
 * layout and animate new -> new = zero animation. So the click handler
 * captures into a ref, and the layout effect (pre-paint) plays it.
 */
export function StoryboardGrid({ shots }: StoryboardGridProps) {
  const [currentRatio, setCurrentRatio] = useState<AspectRatioKey>("16:9");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const pendingFlip = useRef<ReturnType<typeof Flip.getState> | null>(null);

  const handleRatioChange = (ratio: AspectRatioKey) => {
    if (ratio === currentRatio) return;
    pendingFlip.current = Flip.getState(".frame-item"); // OLD layout
    setCurrentRatio(ratio);
  };

  useLayoutEffect(() => {
    const state = pendingFlip.current;
    if (!state) return;
    pendingFlip.current = null;
    Flip.from(state, {
      duration: 0.7,
      ease: "power3.inOut",
      absolute: true, // pins elements during reflow — no scroll jump
      stagger: 0.02, // subtle wave across the grid
      // No props:["aspectRatio"] — aspect-ratio is a LAYOUT property;
      // tweening it concurrently fights Flip's transform math and jitters.
      // Flip's bounds capture already handles the size delta natively.
    });
  }, [currentRatio]);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background">
      {/* Top Control Bar */}
      <div className="glass-panel flex items-center justify-between border-b border-border px-6 py-4">
        <h2 className="font-serif text-xl tracking-wide text-primary">
          Sequence 01
        </h2>
        <AspectRatioToggle current={currentRatio} onChange={handleRatioChange} />
      </div>

      {/* The Grid — data-lenis-prevent: wheel scrolls this container natively,
          otherwise Lenis hijacks the wheel for a window that never scrolls. */}
      <div className="flex-1 overflow-y-auto p-6" data-lenis-prevent>
        <div className="grid grid-cols-2 gap-6 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {shots.map((shot) => (
            <StoryboardFrame
              key={shot.id}
              shot={shot}
              aspectRatio={ASPECT_RATIOS[currentRatio]}
              isSelected={selectedId === shot.id}
              onSelect={setSelectedId}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
