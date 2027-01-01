// ── Thin DB bridge ──────────────────────────────────────────────────────────
// Only what the CRDT spine needs. A generic hook layer gets extracted later,
// from patterns that actually worked — not speculatively now.
//
// R1 PROBE VERDICT (2027-01-01, empirical):
//   WRITE: tauri-plugin-sql binds any JSON value that isn't string/number/null
//          through `bind(JsonValue)` → sqlx encodes JsonValue as TEXT.
//          A byte array therefore lands in the BLOB column as a JSON string
//          (BLOB affinity = no conversion, SQLite stores TEXT as TEXT).
//   READ:  storage class comes back as `text` → plugin returns a string;
//          a native BLOB would come back as number[].
//   Both shapes are handled below. Round-trip verified BYTE-EXACT by probe.
//   Zero base64 (project rule). Future size lever if profiling ever demands
//   it: write via hex literal `X'…'` for native BLOB storage (2x smaller
//   than JSON-array text) — same reader, since fromParam() accepts both.
import Database from "@tauri-apps/plugin-sql";

let dbPromise: Promise<Database> | null = null;

/** Singleton connection — one pool per app, never one per call site. */
export function getDb(): Promise<Database> {
  if (!dbPromise) dbPromise = Database.load("sqlite:stories.db");
  return dbPromise;
}

/** Uint8Array → JSON-safe param (Uint8Array itself would serialize as an object). */
export function toParam(bytes: Uint8Array): number[] {
  return Array.from(bytes);
}

/** DB param/blob → Uint8Array, accepting every shape the plugin can return. */
export function fromParam(data: unknown): Uint8Array {
  if (data == null) throw new Error("fromParam: blob is null/undefined");
  if (data instanceof Uint8Array) return data;
  if (Array.isArray(data)) return Uint8Array.from(data as number[]);
  if (typeof data === "string") return Uint8Array.from(JSON.parse(data) as number[]);
  throw new Error(`fromParam: unexpected blob type ${typeof data}`);
}

/** UUID v4 — randomUUID needs a secure context; custom schemes may not qualify. */
export function uuid(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";

// ── Seed (first run) ────────────────────────────────────────────────────────

export interface SeedDoc {
  projectId: string;
  documentId: string;
  /** The storyboard's data root (migration 0002). Seeded with the project so
   *  the grid always has a scene to hang shots off — no router needed yet. */
  sceneId: string;
}

let seedPromise: Promise<SeedDoc> | null = null;

/**
 * Creates a project + one prose document on first run; reuses them after.
 * Singleton PROMISE (not just result): React StrictMode runs the open effect
 * twice, and two concurrent calls would both see an empty table and both
 * insert — module scope survives the remount, so both callers await the same
 * in-flight seed. Cleared on failure so a real error can be retried.
 */
export function ensureSeedDocument(): Promise<SeedDoc> {
  if (!seedPromise) {
    seedPromise = doSeed().catch((e) => {
      seedPromise = null;
      throw e;
    });
  }
  return seedPromise;
}

async function doSeed(): Promise<SeedDoc> {
  const db = await getDb();

  const projects = await db.select<{ id: string }[]>(
    "SELECT id FROM projects ORDER BY created_at LIMIT 1",
  );
  let projectId: string;
  if (projects.length === 0) {
    projectId = uuid();
    await db.execute(
      "INSERT INTO projects (id, name, aspect_ratio) VALUES (?, ?, '16:9')",
      [projectId, "Untitled Project"],
    );
  } else {
    projectId = projects[0].id;
  }

  const docs = await db.select<{ id: string }[]>(
    "SELECT id FROM documents WHERE project_id = ? AND type = 'prose' ORDER BY sort_order LIMIT 1",
    [projectId],
  );
  let documentId: string;
  if (docs.length > 0) {
    documentId = docs[0].id;
  } else {
    documentId = uuid();
    await db.execute(
      `INSERT INTO documents (id, project_id, title, type, sort_order)
       VALUES (?, ?, 'Draft', 'prose', 0)`,
      [documentId, projectId],
    );
  }

  const scenes = await db.select<{ id: string }[]>(
    "SELECT id FROM scenes WHERE project_id = ? ORDER BY sort_order, scene_number LIMIT 1",
    [projectId],
  );
  let sceneId: string;
  if (scenes.length > 0) {
    sceneId = scenes[0].id;
  } else {
    sceneId = uuid();
    await db.execute(
      `INSERT INTO scenes (id, project_id, scene_number, title, sort_order)
       VALUES (?, ?, 1, 'Sequence 01', 0)`,
      [sceneId, projectId],
    );
  }

  return { projectId, documentId, sceneId };
}

// ── CRDT persistence ────────────────────────────────────────────────────────

/** Materialized current state — the fast load path. */
export async function loadDocState(
  documentId: string,
): Promise<Uint8Array | null> {
  const db = await getDb();
  const rows = await db.select<{ state: unknown }[]>(
    "SELECT state FROM doc_state WHERE document_id = ?",
    [documentId],
  );
  if (rows.length === 0) return null;
  return fromParam(rows[0].state);
}

/** Append-only update log, replayed when doc_state is missing/stale. */
export async function loadUpdates(
  documentId: string,
): Promise<Uint8Array[]> {
  const db = await getDb();
  const rows = await db.select<{ update: unknown }[]>(
    'SELECT "update" FROM doc_updates WHERE document_id = ? ORDER BY seq',
    [documentId],
  );
  return rows.map((r) => fromParam(r.update));
}

/** Upsert materialized state + state vector (for incremental sync later). */
export async function saveDocState(
  documentId: string,
  state: Uint8Array,
  stateVector: Uint8Array,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    `INSERT INTO doc_state (document_id, state, state_vector, updated_at)
     VALUES (?, ?, ?, ${NOW})
     ON CONFLICT(document_id) DO UPDATE SET
       state = excluded.state,
       state_vector = excluded.state_vector,
       updated_at = excluded.updated_at`,
    [documentId, toParam(state), toParam(stateVector)],
  );
}

/**
 * Append one update to the git-like history. seq is computed inside the
 * statement (MAX+1) — safe for the single-writer local app; UNIQUE
 * (document_id, seq) is the backstop.
 */
export async function appendUpdate(
  documentId: string,
  update: Uint8Array,
  origin: string,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    `INSERT INTO doc_updates (document_id, seq, "update", origin)
     SELECT ?, COALESCE(MAX(seq), 0) + 1, ?, ? FROM doc_updates
     WHERE document_id = ?`,
    [documentId, toParam(update), origin, documentId],
  );
}
