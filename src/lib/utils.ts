import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

/** Class-name merge helper (tailwind-merge v3 = Tailwind v4 aware). */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
