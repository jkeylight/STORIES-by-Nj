import Lenis from "lenis";
import { useEffect, useState } from "react";

/**
 * Global Lenis instance.
 *
 * Uses `autoRaf: true` — Lenis runs its own requestAnimationFrame loop and
 * tears it down on `destroy()`. This replaces the hand-rolled RAF recursion
 * that leaked under React 19 StrictMode (effects double-invoke in dev).
 *
 * `respectReducedMotion` defaults to true in lenis@1.3.x: smoothing is
 * disabled and programmatic scrolls become instant for users who ask for it.
 */
let instance: Lenis | null = null;

export function initLenis(): Lenis {
  if (instance) return instance;

  instance = new Lenis({
    duration: 1.2,
    // Cinematic ease — identical to Lenis' documented default
    easing: (t: number) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
    orientation: "vertical",
    smoothWheel: true,
    autoRaf: true,
    respectReducedMotion: true,
  });

  return instance;
}

export function getLenis(): Lenis | null {
  return instance;
}

export function destroyLenis(): void {
  instance?.destroy();
  instance = null;
}

/** React binding — mounts once, destroys on unmount. */
export function useLenis(): Lenis | null {
  const [lenis, setLenis] = useState<Lenis | null>(null);

  useEffect(() => {
    const l = initLenis();
    setLenis(l);
    return () => {
      destroyLenis();
      setLenis(null);
    };
  }, []);

  return lenis;
}
