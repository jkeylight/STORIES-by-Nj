import { useRef } from "react";
import { useLocalImage } from "@/hooks/useLocalImage";
import { cn } from "@/lib/utils";
import gsap from "gsap";
import { useGSAP } from "@gsap/react";
import type { ShotData } from "@/lib/storyboard/constants";
import { prefersReducedMotion } from "@/lib/motion";

gsap.registerPlugin(useGSAP);

interface StoryboardFrameProps {
  shot: ShotData;
  aspectRatio: number;
  isSelected: boolean;
  onSelect: (id: string) => void;
}

export function StoryboardFrame({
  shot,
  aspectRatio,
  isSelected,
  onSelect,
}: StoryboardFrameProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const imageUrl = useLocalImage(shot.localImagePath);

  // Cinematic staggered entry — capped so hundreds of frames don't stack
  // a multi-second delay (20 * 50ms = 1s max, then everything lands together).
  useGSAP(
    () => {
      if (frameRef.current) {
        // Reduced motion: render in final state, no entrance tween.
        if (prefersReducedMotion()) {
          gsap.set(frameRef.current, { opacity: 1, y: 0, scale: 1 });
          return;
        }
        gsap.fromTo(
          frameRef.current,
          { opacity: 0, y: 20, scale: 0.95 },
          {
            opacity: 1,
            y: 0,
            scale: 1,
            duration: 0.6,
            ease: "power3.out",
            delay: Math.min(shot.order, 20) * 0.05,
          },
        );
      }
    },
    { dependencies: [] },
  );

  return (
    <div
      ref={frameRef}
      className="frame-item group relative cursor-pointer"
      onClick={() => onSelect(shot.id)}
    >
      {/* The Frame Container */}
      <div
        className={cn(
          "relative w-full overflow-hidden rounded-sm border transition-all duration-300",
          isSelected
            ? "border-accent shadow-[0_0_15px_rgba(212,163,115,0.15)]"
            : "border-border hover:border-secondary/50",
        )}
        style={{ aspectRatio }}
      >
        {/* Image Layer */}
        {imageUrl ? (
          <img
            src={imageUrl}
            alt={`Shot ${shot.order}: ${shot.shotType}`}
            className="absolute inset-0 h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
            loading="lazy"
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center bg-surface-highlight">
            <span className="font-mono text-xs tracking-widest text-secondary/50">
              EMPTY
            </span>
          </div>
        )}

        {/* Hover Overlay for Metadata */}
        <div className="absolute inset-0 flex flex-col justify-end bg-linear-to-t from-background/90 via-background/20 to-transparent p-3 opacity-0 transition-opacity duration-300 group-hover:opacity-100">
          <div className="flex items-end justify-between">
            <div>
              <p className="font-mono text-sm font-bold text-primary">
                {shot.shotType}
              </p>
              <p className="text-xs text-secondary">{shot.cameraMovement}</p>
            </div>
            <span className="font-mono text-xs text-accent">
              #{String(shot.order).padStart(3, "0")}
            </span>
          </div>
        </div>
      </div>

      {/* Bottom Label (Always visible) */}
      <div className="mt-2 flex items-center justify-between px-1">
        <span className="font-mono text-xs text-secondary">
          SHOT {shot.order}
        </span>
        <span className="text-[10px] uppercase tracking-wider text-secondary/70">
          {shot.shotType}
        </span>
      </div>
    </div>
  );
}
