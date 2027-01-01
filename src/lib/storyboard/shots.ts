// ── Storyboard SQL ───────────────────────────────────────────────────────────
// Shot/scene queries for the grid. Everything the grid reads or writes goes
// through here so the row shape stays in ONE place.
//
// WHY A MAPPER EXISTS: migration 0002 stores snake_case (`sort_order`,
// `shot_type`, `local_image_path`) while ShotData is camelCase. Returning
// `SELECT *` straight into ShotData compiles fine and then renders
// `undefined` for every field — the mapper makes that impossible.
//
// WHY KEYS ARE WHITELISTED: `UPDATE` SET-clauses built from JS property
// names would emit `shotType = ?` against a `shot_type` column (SQL error)
// and would interpolate untrusted keys into SQL. Fixed table below.
import { getDb, uuid } from "@/lib/db";
import type { AspectRatioKey, ShotData } from "./constants";

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

/** Raw SQLite row — exactly the columns migration 0002 defines. */
interface ShotRow {
  id: string;
  scene_id: string;
  sort_order: number;
  shot_type: string;
  camera_movement: string;
  lens: string | null;
  lighting: string | null;
  audio_notes: string | null;
  local_image_path: string | null;
  annotation_data: string | null;
}

function toShot(r: ShotRow): ShotData {
  return {
    id: r.id,
    order: r.sort_order,
    shotType: r.shot_type,
    cameraMovement: r.camera_movement,
    lens: r.lens ?? undefined,
    lighting: r.lighting ?? undefined,
    audioNotes: r.audio_notes ?? undefined,
    localImagePath: r.local_image_path,
    annotationData: r.annotation_data ?? undefined,
  };
}

/** Editable ShotData fields → their real columns. `null` = not writable. */
const SHOT_COLUMNS: Record<keyof ShotData, string | null> = {
  id: null, // primary key, never updated in place
  order: "sort_order",
  shotType: "shot_type",
  cameraMovement: "camera_movement",
  lens: "lens",
  lighting: "lighting",
  audioNotes: "audio_notes",
  localImagePath: "local_image_path",
  annotationData: "annotation_data",
};

export interface SceneInfo {
  title: string;
  aspectRatio: AspectRatioKey;
}

export async function loadScene(sceneId: string): Promise<SceneInfo | null> {
  const db = await getDb();
  const rows = await db.select<{ title: string; aspect_ratio: string }[]>(
    "SELECT title, aspect_ratio FROM scenes WHERE id = ?",
    [sceneId],
  );
  if (rows.length === 0) return null;
  // Guard the CHECK constraint's value into the union type.
  const ratio = rows[0].aspect_ratio as AspectRatioKey;
  return { title: rows[0].title, aspectRatio: ratio };
}

export async function listShots(sceneId: string): Promise<ShotData[]> {
  const db = await getDb();
  const rows = await db.select<ShotRow[]>(
    "SELECT * FROM shots WHERE scene_id = ? ORDER BY sort_order ASC",
    [sceneId],
  );
  return rows.map(toShot);
}

/**
 * Appends an empty shot at the end of the sequence. The next sort order is
 * computed by SQLite itself (`MAX+1` over an aggregate always yields one
 * row), so no read-then-write race between two rapid clicks.
 */
export async function insertShot(sceneId: string): Promise<void> {
  const db = await getDb();
  await db.execute(
    `INSERT INTO shots (id, scene_id, sort_order)
     SELECT ?, ?, COALESCE(MAX(sort_order), 0) + 1 FROM shots
     WHERE scene_id = ?`,
    [uuid(), sceneId, sceneId],
  );
}

export async function updateShot(
  shotId: string,
  updates: Partial<ShotData>,
): Promise<void> {
  const entries = (Object.keys(updates) as (keyof ShotData)[])
    .filter((k) => SHOT_COLUMNS[k] !== null && updates[k] !== undefined)
    .map((k) => [SHOT_COLUMNS[k] as string, updates[k] as string | number] as const);

  if (entries.length === 0) return;

  const db = await getDb();
  const setClause = entries.map(([col], i) => `${col} = ?${i + 1}`).join(", ");
  const values: (string | number)[] = entries.map(([, v]) => v);
  values.push(shotId);

  await db.execute(
    `UPDATE shots SET ${setClause}, updated_at = ${NOW}
     WHERE id = ?${entries.length + 1}`,
    values,
  );
}

export async function deleteShot(shotId: string): Promise<void> {
  const db = await getDb();
  await db.execute("DELETE FROM shots WHERE id = ?", [shotId]);
}

/** Persists the grid's aspect ratio onto the scene row. */
export async function saveSceneAspect(
  sceneId: string,
  aspectRatio: AspectRatioKey,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    `UPDATE scenes SET aspect_ratio = ?, updated_at = ${NOW} WHERE id = ?`,
    [aspectRatio, sceneId],
  );
}
