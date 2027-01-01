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
import { invoke, isTauri } from "@tauri-apps/api/core";
import Database from "@tauri-apps/plugin-sql";
import { mkdir, readDir, remove, writeTextFile } from "@tauri-apps/plugin-fs";
import { appDataDir, join, BaseDirectory } from "@tauri-apps/api/path";
import * as Y from "yjs";

let dbPromise: Promise<Database> | null = null;

/** Singleton connection — one pool per app, never one per call site. */
export function getDb(): Promise<Database> {
  // Outside the desktop app (plain browser / preview) there is no Tauri IPC
  // bridge, and plugin-sql dies with a cryptic
  // "Cannot read properties of undefined (reading 'invoke')".
  // Fail with a sentence a human can act on instead.
  if (!isTauri()) {
    return Promise.reject(
      new Error(
        "The database only works inside the Stories by Nj desktop app, " +
          "not in a web browser. Run `npm run tauri -- dev` and use the app window.",
      ),
    );
  }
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
    `SELECT id FROM projects
     WHERE deleted_at IS NULL AND archived_at IS NULL
     ORDER BY COALESCE(last_opened_at, created_at) DESC LIMIT 1`,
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
  await db.execute(
    `UPDATE projects SET last_opened_at = ${NOW} WHERE id = ?`,
    [projectId],
  );

  const docs = await db.select<{ id: string }[]>(
    `SELECT id FROM documents
     WHERE project_id = ? AND deleted_at IS NULL AND archived_at IS NULL
     ORDER BY sort_order, created_at LIMIT 1`,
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
  // Keep documents.updated_at meaning "last edited" (dashboard recency).
  await db.execute(
    `UPDATE documents SET updated_at = ${NOW} WHERE id = ?`,
    [documentId],
  );
}

// ── Compaction & snapshots (Stage 0, TTD §3.4 / §8) ─────────────────────────

export interface UpdateStats {
  count: number;
  /** Approximate stored size. Blobs written by plugin-sql land as JSON
   *  array TEXT, so LENGTH() counts characters (~bytes) of that encoding. */
  bytes: number;
}

export async function getUpdateStats(
  documentId: string,
): Promise<UpdateStats> {
  const db = await getDb();
  const rows = await db.select<{ count: number; bytes: number }[]>(
    `SELECT COUNT(*) AS count, COALESCE(SUM(LENGTH("update")), 0) AS bytes
     FROM doc_updates WHERE document_id = ?`,
    [documentId],
  );
  return {
    count: Number(rows[0]?.count ?? 0),
    bytes: Number(rows[0]?.bytes ?? 0),
  };
}

export async function getMaxSeq(documentId: string): Promise<number> {
  const db = await getDb();
  const rows = await db.select<{ seq: number }[]>(
    "SELECT COALESCE(MAX(seq), 0) AS seq FROM doc_updates WHERE document_id = ?",
    [documentId],
  );
  return Number(rows[0]?.seq ?? 0);
}

/** Named snapshot row — the compaction safety copy and (later) the
 *  version-history timeline's named drafts. */
export async function createSnapshot(
  documentId: string,
  label: string,
  update: Uint8Array,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    `INSERT INTO snapshots (id, document_id, label, "update")
     VALUES (?, ?, ?, ?)`,
    [uuid(), documentId, label, toParam(update)],
  );
}

/** Deletes log rows the caller has already snapshotted. Returns rows removed. */
export async function pruneUpdatesUpTo(
  documentId: string,
  maxSeq: number,
): Promise<number> {
  const db = await getDb();
  const result = await db.execute(
    'DELETE FROM doc_updates WHERE document_id = ? AND seq <= ?',
    [documentId, maxSeq],
  );
  return result.rowsAffected;
}

export interface SnapshotInfo {
  id: string;
  label: string;
  createdAt: string;
  bytes: number;
}

export async function listSnapshots(
  documentId: string,
): Promise<SnapshotInfo[]> {
  const db = await getDb();
  const rows = await db.select<
    { id: string; label: string; created_at: string; bytes: number }[]
  >(
    `SELECT id, label, created_at, LENGTH("update") AS bytes
     FROM snapshots WHERE document_id = ? ORDER BY created_at DESC`,
    [documentId],
  );
  return rows.map((r) => ({
    id: r.id,
    label: r.label,
    createdAt: r.created_at,
    bytes: Number(r.bytes),
  }));
}

// ── Backups (Stage 0, TTD §3.3) ─────────────────────────────────────────────
// Backups are whole-database file copies, deliberately SEPARATE from version
// history (doc_updates/snapshots). Creation uses SQLite `VACUUM INTO`, which
// writes a transactionally consistent copy without closing the live pool.
// Restore is a manual file swap while the app is closed (documented in
// BUILD-AND-HOW-TO.md) until an in-app restart-based restore lands —
// replacing stories.db under the running sqlx pool is not safe.

export interface BackupInfo {
  name: string;
  path: string;
}

async function backupsDir(): Promise<string> {
  return join(await appDataDir(), "backups");
}

/** Creates a timestamped, consistent whole-DB backup under $APPDATA/backups. */
export async function createBackup(): Promise<BackupInfo> {
  const db = await getDb();
  const dir = await backupsDir();
  await mkdir(dir, { recursive: true });
  // Colons/dots are illegal or awkward in Windows filenames — flatten them.
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const name = `stories-${stamp}.db`;
  const path = await join(dir, name);
  // VACUUM INTO takes a string literal, not a bound parameter; the path is
  // app-generated (timestamped, under AppData), quotes escaped defensively.
  const escaped = path.replace(/'/g, "''");
  await db.execute(`VACUUM INTO '${escaped}'`);
  return { name, path };
}

/** Lists backups newest-first. A missing backups dir (first run) is []. */
export async function listBackups(): Promise<BackupInfo[]> {
  try {
    const dir = await backupsDir();
    const entries = await readDir(dir);
    const backups: BackupInfo[] = [];
    for (const entry of entries) {
      // Managed backups only: app-generated timestamped filenames. Other
      // .db files parked here by hand (e.g. stories-before-restore.db)
      // are neither listed nor counted toward retention — restore those
      // with the manual file-swap procedure in BUILD-AND-HOW-TO.md.
      if (entry.name && backupTime(entry.name)) {
        backups.push({
          name: entry.name,
          path: await join(dir, entry.name),
        });
      }
    }
    return backups.sort((a, b) => b.name.localeCompare(a.name));
  } catch {
    return [];
  }
}

/** Deletes all but the newest `keep` backups (best effort per file). */
export async function pruneBackups(keep = 7): Promise<void> {
  const backups = await listBackups(); // newest first
  for (const stale of backups.slice(keep)) {
    try {
      await remove(stale.path);
    } catch (e) {
      console.error("[db] failed to prune old backup:", stale.name, e);
    }
  }
}

/** Timestamp encoded in a backup filename (`stories-<ISO-flattened>.db`). */
function backupTime(name: string): Date | null {
  const m = name.match(
    /^stories-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.db$/,
  );
  if (!m) return null;
  const date = new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Automatic backups are taken at most once per this interval. */
export const AUTO_BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000;
const BACKUP_RETENTION = 7;

let autoBackupPromise: Promise<BackupInfo | null> | null = null;

/**
 * Creates a backup if none exists within the last interval (or none at
 * all), then prunes down to the retention count. Singleton promise:
 * React StrictMode double-mounts must not create two backups (the second
 * VACUUM INTO would collide on the timestamped filename). Returns the
 * created backup, or null when a recent one already existed.
 */
export function ensureAutoBackup(): Promise<BackupInfo | null> {
  if (!autoBackupPromise) {
    autoBackupPromise = doAutoBackup().catch((e) => {
      autoBackupPromise = null; // allow a later retry after a real failure
      throw e;
    });
  }
  return autoBackupPromise;
}

async function doAutoBackup(): Promise<BackupInfo | null> {
  // Only timestamped backups count: other .db files in the folder (e.g. a
  // manually copied "stories-before-restore.db") sort first but have no
  // time, and must not force a new automatic backup on every launch.
  const backups = await listBackups();
  let newest: Date | null = null;
  for (const b of backups) {
    const t = backupTime(b.name);
    if (t && (!newest || t > newest)) newest = t;
  }
  if (newest && Date.now() - newest.getTime() < AUTO_BACKUP_INTERVAL_MS) {
    return null;
  }
  const created = await createBackup();
  await pruneBackups(BACKUP_RETENTION);
  return created;
}

/**
 * Stages a backup for restore on next launch (Rust `stage_restore`
 * command): copies `$APPDATA/backups/<name>` to `stories.db.restore`.
 * The swap itself happens in Rust before the SQL pool opens on the next
 * start — callers must tell the user to close and reopen the app.
 */
export async function stageRestore(backupName: string): Promise<void> {
  if (!isTauri()) {
    throw new Error(
      "Restore only works inside the Stories by Nj desktop app, not in a web browser.",
    );
  }
  await invoke("stage_restore", { backupName });
}

/** SQLite integrity check — 'ok' on a healthy database. */
export async function checkIntegrity(): Promise<string> {
  const db = await getDb();
  const rows = await db.select<{ integrity_check: string }[]>(
    "PRAGMA integrity_check",
  );
  return rows[0]?.integrity_check ?? "unknown";
}

// ── Projects & documents (Stage 1) ──────────────────────────────────────────
// Lifecycle columns come from migration 0003: archived_at / deleted_at are
// nullable timestamps (NULL = live), so archive and trash are reversible
// soft states — nothing is destroyed until a future permanent-delete flow.

export interface ProjectInfo {
  id: string;
  name: string;
  description: string;
  archivedAt: string | null;
  lastOpenedAt: string | null;
  updatedAt: string;
}

export type DocumentType = "prose" | "screenplay" | "treatment";

export interface DocumentInfo {
  id: string;
  projectId: string;
  title: string;
  type: DocumentType;
  sortOrder: number;
  /** User folder label ('' = ungrouped), migration 0004. */
  folder: string;
  archivedAt: string | null;
  updatedAt: string;
}

interface ProjectRow {
  id: string;
  name: string;
  description: string;
  archived_at: string | null;
  last_opened_at: string | null;
  updated_at: string;
}

interface DocumentRow {
  id: string;
  project_id: string;
  title: string;
  type: DocumentType;
  sort_order: number;
  folder: string;
  archived_at: string | null;
  updated_at: string;
}

const toProject = (r: ProjectRow): ProjectInfo => ({
  id: r.id,
  name: r.name,
  description: r.description ?? "",
  archivedAt: r.archived_at,
  lastOpenedAt: r.last_opened_at,
  updatedAt: r.updated_at,
});

const toDocument = (r: DocumentRow): DocumentInfo => ({
  id: r.id,
  projectId: r.project_id,
  title: r.title,
  type: r.type,
  sortOrder: r.sort_order,
  folder: r.folder ?? "",
  archivedAt: r.archived_at,
  updatedAt: r.updated_at,
});

/** Live projects (deleted excluded; archived only when requested),
 *  most-recently-opened first. */
export async function listProjects(
  includeArchived = false,
): Promise<ProjectInfo[]> {
  const db = await getDb();
  const rows = await db.select<ProjectRow[]>(
    `SELECT id, name, description, archived_at, last_opened_at, updated_at
     FROM projects
     WHERE deleted_at IS NULL ${includeArchived ? "" : "AND archived_at IS NULL"}
     ORDER BY COALESCE(last_opened_at, updated_at) DESC`,
  );
  return rows.map(toProject);
}

export async function createProject(name: string): Promise<string> {
  const db = await getDb();
  const id = uuid();
  await db.execute(
    "INSERT INTO projects (id, name, aspect_ratio) VALUES (?, ?, '16:9')",
    [id, name],
  );
  return id;
}

export async function renameProject(
  projectId: string,
  name: string,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    `UPDATE projects SET name = ?, updated_at = ${NOW} WHERE id = ?`,
    [name, projectId],
  );
}

export async function setProjectArchived(
  projectId: string,
  archived: boolean,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    `UPDATE projects SET archived_at = ${archived ? NOW : "NULL"},
       updated_at = ${NOW} WHERE id = ?`,
    [projectId],
  );
}

export async function trashProject(projectId: string): Promise<void> {
  const db = await getDb();
  await db.execute(
    `UPDATE projects SET deleted_at = ${NOW}, updated_at = ${NOW} WHERE id = ?`,
    [projectId],
  );
}

export async function restoreProject(projectId: string): Promise<void> {
  const db = await getDb();
  await db.execute(
    `UPDATE projects SET deleted_at = NULL, updated_at = ${NOW} WHERE id = ?`,
    [projectId],
  );
}

export async function touchProject(projectId: string): Promise<void> {
  const db = await getDb();
  await db.execute(
    `UPDATE projects SET last_opened_at = ${NOW} WHERE id = ?`,
    [projectId],
  );
}

/** All non-deleted documents of a project (archived included — the UI
 *  splits them into active/archived sections), in display order. */
export async function listDocuments(
  projectId: string,
): Promise<DocumentInfo[]> {
  const db = await getDb();
  const rows = await db.select<DocumentRow[]>(
    `SELECT id, project_id, title, type, sort_order, folder, archived_at, updated_at
     FROM documents
     WHERE project_id = ? AND deleted_at IS NULL
     ORDER BY sort_order ASC, created_at ASC`,
    [projectId],
  );
  return rows.map(toDocument);
}

export async function createDocument(
  projectId: string,
  title: string,
  type: DocumentType,
  folder = "",
): Promise<string> {
  const db = await getDb();
  const id = uuid();
  await db.execute(
    `INSERT INTO documents (id, project_id, title, type, sort_order, folder)
     SELECT ?, ?, ?, ?, COALESCE(MAX(sort_order), 0) + 1, ?
     FROM documents WHERE project_id = ?`,
    [id, projectId, title, type, folder.trim(), projectId],
  );
  return id;
}

export async function renameDocument(
  documentId: string,
  title: string,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    `UPDATE documents SET title = ?, updated_at = ${NOW} WHERE id = ?`,
    [title, documentId],
  );
}

export async function setDocumentArchived(
  documentId: string,
  archived: boolean,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    `UPDATE documents SET archived_at = ${archived ? NOW : "NULL"},
       updated_at = ${NOW} WHERE id = ?`,
    [documentId],
  );
}

export async function trashDocument(documentId: string): Promise<void> {
  const db = await getDb();
  await db.execute(
    `UPDATE documents SET deleted_at = ${NOW}, updated_at = ${NOW} WHERE id = ?`,
    [documentId],
  );
}

/**
 * Duplicates a document including its CRDT state and full update log,
 * copied SQL-side (blobs never round-trip through JS). Returns the new id.
 */
export async function duplicateDocument(
  documentId: string,
): Promise<string> {
  const db = await getDb();
  const rows = await db.select<DocumentRow[]>(
    `SELECT id, project_id, title, type, sort_order, folder, archived_at, updated_at
     FROM documents WHERE id = ?`,
    [documentId],
  );
  const source = rows[0];
  if (!source) throw new Error(`duplicateDocument: not found ${documentId}`);

  const newId = uuid();
  const maxRows = await db.select<{ max_sort: number }[]>(
    "SELECT COALESCE(MAX(sort_order), 0) AS max_sort FROM documents WHERE project_id = ?",
    [source.project_id],
  );
  await db.execute(
    `INSERT INTO documents (id, project_id, parent_id, title, type, sort_order, folder)
     VALUES (?, ?, NULL, ?, ?, ?, ?)`,
    [
      newId,
      source.project_id,
      `${source.title} (copy)`,
      source.type,
      Number(maxRows[0]?.max_sort ?? 0) + 1,
      source.folder ?? "",
    ],
  );
  await db.execute(
    `INSERT INTO doc_state (document_id, state, state_vector)
     SELECT ?, state, state_vector FROM doc_state WHERE document_id = ?`,
    [newId, documentId],
  );
  await db.execute(
    `INSERT INTO doc_updates (document_id, seq, "update", origin)
     SELECT ?, seq, "update", origin FROM doc_updates
     WHERE document_id = ? ORDER BY seq`,
    [newId, documentId],
  );
  return newId;
}

/** Moves a document one step up/down among its project's active documents,
 *  then rewrites sort_order 0..n-1 so ordering stays dense and stable. */
export async function moveDocument(
  documentId: string,
  direction: "up" | "down",
): Promise<void> {
  const db = await getDb();
  const prow = await db.select<{ project_id: string }[]>(
    "SELECT project_id FROM documents WHERE id = ?",
    [documentId],
  );
  const projectId = prow[0]?.project_id;
  if (!projectId) return;

  const active = (await listDocuments(projectId)).filter(
    (d) => !d.archivedAt,
  );
  const index = active.findIndex((d) => d.id === documentId);
  const target = direction === "up" ? index - 1 : index + 1;
  if (index < 0 || target < 0 || target >= active.length) return;

  const [moved] = active.splice(index, 1);
  active.splice(target, 0, moved);
  for (const [i, doc] of active.entries()) {
    await db.execute("UPDATE documents SET sort_order = ? WHERE id = ?", [
      i,
      doc.id,
    ]);
  }
}

/** First scene of a project, creating "Sequence 01" when the project has
 *  none yet (the storyboard always hangs off a scene row). */
export async function ensureSceneForProject(
  projectId: string,
): Promise<string> {
  const db = await getDb();
  const scenes = await db.select<{ id: string }[]>(
    "SELECT id FROM scenes WHERE project_id = ? ORDER BY sort_order, scene_number LIMIT 1",
    [projectId],
  );
  if (scenes.length > 0) return scenes[0].id;

  const nums = await db.select<{ max_num: number }[]>(
    "SELECT COALESCE(MAX(scene_number), 0) AS max_num FROM scenes WHERE project_id = ?",
    [projectId],
  );
  const sceneNumber = Number(nums[0]?.max_num ?? 0) + 1;
  const id = uuid();
  await db.execute(
    `INSERT INTO scenes (id, project_id, scene_number, title, sort_order)
     VALUES (?, ?, ?, 'Sequence 01', ?)`,
    [id, projectId, sceneNumber, sceneNumber],
  );
  return id;
}

// ── Stage 1 slice 2: descriptions, folders, trash, duplicate project, search

export async function setProjectDescription(
  projectId: string,
  description: string,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    `UPDATE projects SET description = ?, updated_at = ${NOW} WHERE id = ?`,
    [description, projectId],
  );
}

export async function setDocumentFolder(
  documentId: string,
  folder: string,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    `UPDATE documents SET folder = ?, updated_at = ${NOW} WHERE id = ?`,
    [folder.trim(), documentId],
  );
}

/** Trashed (soft-deleted) documents of a project, most recently trashed first. */
export async function listDeletedDocuments(
  projectId: string,
): Promise<DocumentInfo[]> {
  const db = await getDb();
  const rows = await db.select<DocumentRow[]>(
    `SELECT id, project_id, title, type, sort_order, folder, archived_at, updated_at
     FROM documents
     WHERE project_id = ? AND deleted_at IS NOT NULL
     ORDER BY updated_at DESC`,
    [projectId],
  );
  return rows.map(toDocument);
}

export async function restoreDocument(documentId: string): Promise<void> {
  const db = await getDb();
  await db.execute(
    `UPDATE documents SET deleted_at = NULL, updated_at = ${NOW} WHERE id = ?`,
    [documentId],
  );
}

/**
 * Permanently deletes a document and all of its CRDT data. Child rows are
 * removed explicitly (ledger order: updates/state/snapshots → unlink
 * scenes → document) rather than relying on FK cascade, which plugin-sql
 * connections do not guarantee (PRAGMA foreign_keys is migration-local).
 */
export async function permanentDeleteDocument(
  documentId: string,
): Promise<void> {
  const db = await getDb();
  await db.execute("DELETE FROM doc_updates WHERE document_id = ?", [
    documentId,
  ]);
  await db.execute("DELETE FROM doc_state WHERE document_id = ?", [
    documentId,
  ]);
  await db.execute("DELETE FROM snapshots WHERE document_id = ?", [
    documentId,
  ]);
  await db.execute(
    "UPDATE scenes SET document_id = NULL WHERE document_id = ?",
    [documentId],
  );
  await db.execute("DELETE FROM documents WHERE id = ?", [documentId]);
}

/** Trashed (soft-deleted) projects, most recently trashed first. */
export async function listDeletedProjects(): Promise<ProjectInfo[]> {
  const db = await getDb();
  const rows = await db.select<ProjectRow[]>(
    `SELECT id, name, description, archived_at, last_opened_at, updated_at
     FROM projects
     WHERE deleted_at IS NOT NULL
     ORDER BY updated_at DESC`,
  );
  return rows.map(toProject);
}

/**
 * Permanently deletes a project and everything under it, in ledger order
 * (shots → scenes → per-document CRDT rows → documents → project).
 * Asset files on disk are NOT deleted: copies may reference the same
 * relative paths, and the files themselves stay valid for any project
 * still pointing at them.
 */
export async function permanentDeleteProject(
  projectId: string,
): Promise<void> {
  const db = await getDb();
  await db.execute(
    "DELETE FROM shots WHERE scene_id IN (SELECT id FROM scenes WHERE project_id = ?)",
    [projectId],
  );
  await db.execute("DELETE FROM scenes WHERE project_id = ?", [projectId]);
  await db.execute(
    "DELETE FROM doc_updates WHERE document_id IN (SELECT id FROM documents WHERE project_id = ?)",
    [projectId],
  );
  await db.execute(
    "DELETE FROM doc_state WHERE document_id IN (SELECT id FROM documents WHERE project_id = ?)",
    [projectId],
  );
  await db.execute(
    "DELETE FROM snapshots WHERE document_id IN (SELECT id FROM documents WHERE project_id = ?)",
    [projectId],
  );
  await db.execute("DELETE FROM documents WHERE project_id = ?", [projectId]);
  await db.execute("DELETE FROM projects WHERE id = ?", [projectId]);
}

/**
 * Deep-copies a project: documents (with CRDT state + full update logs,
 * copied SQL-side), scenes (re-linked to the *copied* documents), and
 * shots. Shot image paths are shared with the original (same relative
 * files) — copies deliberately do not duplicate multi-megabyte assets.
 * Soft-deleted documents are not copied; archived ones are.
 */
export async function duplicateProject(
  sourceProjectId: string,
): Promise<string> {
  const db = await getDb();
  const prow = await db.select<
    {
      name: string;
      aspect_ratio: string;
      settings: string;
      description: string;
    }[]
  >(
    "SELECT name, aspect_ratio, settings, description FROM projects WHERE id = ?",
    [sourceProjectId],
  );
  const source = prow[0];
  if (!source) {
    throw new Error(`duplicateProject: not found ${sourceProjectId}`);
  }

  const newProjectId = uuid();
  await db.execute(
    `INSERT INTO projects (id, name, aspect_ratio, settings, description)
     VALUES (?, ?, ?, ?, ?)`,
    [
      newProjectId,
      `${source.name} (copy)`,
      source.aspect_ratio,
      source.settings,
      source.description ?? "",
    ],
  );

  // Documents first (scenes link to them), remembering old → new ids.
  const docRows = await db.select<DocumentRow[]>(
    `SELECT id, project_id, title, type, sort_order, folder, archived_at, updated_at
     FROM documents
     WHERE project_id = ? AND deleted_at IS NULL
     ORDER BY sort_order ASC, created_at ASC`,
    [sourceProjectId],
  );
  const docIdMap = new Map<string, string>();
  for (const doc of docRows) {
    const newDocId = uuid();
    docIdMap.set(doc.id, newDocId);
    await db.execute(
      `INSERT INTO documents (id, project_id, parent_id, title, type, sort_order, folder, archived_at)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?)`,
      [
        newDocId,
        newProjectId,
        doc.title,
        doc.type,
        doc.sort_order,
        doc.folder ?? "",
        doc.archived_at,
      ],
    );
    await db.execute(
      `INSERT INTO doc_state (document_id, state, state_vector)
       SELECT ?, state, state_vector FROM doc_state WHERE document_id = ?`,
      [newDocId, doc.id],
    );
    await db.execute(
      `INSERT INTO doc_updates (document_id, seq, "update", origin)
       SELECT ?, seq, "update", origin FROM doc_updates
       WHERE document_id = ? ORDER BY seq`,
      [newDocId, doc.id],
    );
  }

  // Scenes, re-linked to copied documents where the link existed.
  const sceneRows = await db.select<
    {
      id: string;
      document_id: string | null;
      scene_number: number;
      title: string;
      sort_order: number;
      aspect_ratio: string;
    }[]
  >(
    `SELECT id, document_id, scene_number, title, sort_order, aspect_ratio
     FROM scenes WHERE project_id = ? ORDER BY sort_order ASC, scene_number ASC`,
    [sourceProjectId],
  );
  for (const scene of sceneRows) {
    const newSceneId = uuid();
    await db.execute(
      `INSERT INTO scenes (id, project_id, document_id, scene_number, title, sort_order, aspect_ratio)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        newSceneId,
        newProjectId,
        scene.document_id ? (docIdMap.get(scene.document_id) ?? null) : null,
        scene.scene_number,
        scene.title,
        scene.sort_order,
        scene.aspect_ratio,
      ],
    );
    // Per-shot JS loop (not INSERT..SELECT): each copied shot needs its
    // own fresh UUID, which SQL cannot mint per row here.
    const shotRows = await db.select<
      {
        sort_order: number;
        shot_type: string;
        camera_movement: string;
        lens: string | null;
        lighting: string | null;
        audio_notes: string | null;
        local_image_path: string | null;
        annotation_data: string | null;
      }[]
    >(
      `SELECT sort_order, shot_type, camera_movement, lens, lighting,
              audio_notes, local_image_path, annotation_data
       FROM shots WHERE scene_id = ? ORDER BY sort_order ASC`,
      [scene.id],
    );
    for (const shot of shotRows) {
      await db.execute(
        `INSERT INTO shots (id, scene_id, sort_order, shot_type, camera_movement,
                            lens, lighting, audio_notes, local_image_path, annotation_data)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          uuid(),
          newSceneId,
          shot.sort_order,
          shot.shot_type,
          shot.camera_movement,
          shot.lens,
          shot.lighting,
          shot.audio_notes,
          shot.local_image_path,
          shot.annotation_data,
        ],
      );
    }
  }

  return newProjectId;
}

// ── Document content search (Stage 1 slice 2) ───────────────────────────────
// Matches against titles first, then the materialized text of each active
// document (loaded through the same state/replay path as openDoc).
// O(documents) full-text scan per query — fine at personal-project scale;
// a persisted plain-text index column is the later optimisation if
// profiling ever demands it.

function extractFragmentText(ydoc: Y.Doc): string {
  const frag = ydoc.getXmlFragment("default");
  const blocks: string[] = [];
  for (const child of frag.toArray()) {
    if (child instanceof Y.XmlText) {
      blocks.push(child.toString());
    } else if (child instanceof Y.XmlElement) {
      let inner = "";
      for (const c of child.toArray()) {
        if (c instanceof Y.XmlText) inner += c.toString();
      }
      blocks.push(inner);
    }
  }
  return blocks.join("\n");
}

async function loadDocumentText(documentId: string): Promise<string> {
  const ydoc = new Y.Doc();
  try {
    const state = await loadDocState(documentId);
    if (state) {
      Y.applyUpdate(ydoc, state);
    } else {
      for (const update of await loadUpdates(documentId)) {
        Y.applyUpdate(ydoc, update);
      }
    }
    return extractFragmentText(ydoc);
  } finally {
    ydoc.destroy();
  }
}

export async function searchDocuments(
  projectId: string,
  query: string,
): Promise<DocumentInfo[]> {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const active = (await listDocuments(projectId)).filter(
    (d) => !d.archivedAt,
  );
  const results: DocumentInfo[] = [];
  for (const doc of active) {
    if (doc.title.toLowerCase().includes(q)) {
      results.push(doc);
      continue;
    }
    try {
      const text = await loadDocumentText(doc.id);
      if (text.toLowerCase().includes(q)) results.push(doc);
    } catch (e) {
      console.error("[db] search: failed to load document text:", doc.id, e);
    }
  }
  return results;
}

// ── Document export (Stage 2 slice 2b) ────────────────────────────────────
// Exports land in `<appData>/exports/` — same scoped-folder pattern as
// backups (see capabilities fs:scope). Returns the absolute folder path so
// the UI can offer to open it.

/** Absolute path of the exports folder (created on demand by writes). */
export async function exportsDir(): Promise<string> {
  return join(await appDataDir(), "exports");
}

/** Write a text file into the exports folder; returns its absolute path. */
export async function writeExportFile(
  fileName: string,
  content: string,
): Promise<string> {
  if (!isTauri()) {
    throw new Error("Export only works inside the desktop app, not a browser.");
  }
  await mkdir("exports", { baseDir: BaseDirectory.AppData, recursive: true });
  await writeTextFile(`exports/${fileName}`, content, {
    baseDir: BaseDirectory.AppData,
  });
  return join(await exportsDir(), fileName);
}
