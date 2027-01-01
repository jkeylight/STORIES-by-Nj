// ── Storyboard constants & types ────────────────────────────────────────────
// Centralizes the aspect-ratio math so the UI, animation engine, and (later)
// the SQLite row-mapper all speak the same language.
//
// DB mapping note (when shots come from SQLite): the `shots` table stores
// `sort_order`, `shot_type`, `camera_movement`, `local_image_path` — the
// row-mapper converts those to the camelCase fields below. Values for
// shotType/cameraMovement are chosen from the DB CHECK-constraint enums so
// mock data and persisted data stay1:1.

export const ASPECT_RATIOS = {
  "16:9": 16 / 9,
  "2.39:1": 2.39, // Anamorphic
  "4:3": 4 / 3,
  "1:1": 1,
} as const;

export type AspectRatioKey = keyof typeof ASPECT_RATIOS;

export interface ShotData {
  id: string;
  order: number;
  shotType: string; // "Wide" | "Medium" | "Close-up" | …
  cameraMovement: string; // "Static" | "Dolly In" | …
  lens?: string;
  lighting?: string;
  audioNotes?: string;
  localImagePath: string | null; // relative to AppData — NO leading slash
  annotationData?: string; // JSON: canvas lines/arrows
}
