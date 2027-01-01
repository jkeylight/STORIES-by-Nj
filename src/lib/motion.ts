/**
 * Reduced-motion guard for JavaScript-driven animation.
 *
 * The CSS kill-switch in index.css only covers CSS animations/transitions.
 * GSAP tweens (Flip reflow, frame entry) run outside CSS, so they must
 * check the same preference themselves (TTD §3.6). Lenis already respects
 * it internally via `respectReducedMotion`.
 */
export function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}
