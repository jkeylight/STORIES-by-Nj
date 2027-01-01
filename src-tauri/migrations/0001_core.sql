-- ═══════════════════════════════════════════════════════════════════════════
-- Migration 1 — Core Text Engine (M1)
--
-- Text lives in Yjs CRDT documents, NOT in flat TEXT columns.
-- `doc_state` holds the materialized current state (fast load);
-- `doc_updates` is an append-only log (that IS the version history);
-- `snapshots` are named drafts ("Draft 1", "Final").
--
-- Replaces the Prisma schema: Prisma Client cannot run inside a Tauri
-- WebView (SQLite needs a driver adapter unavailable to WebView2), and
-- `file:./dev.db` resolved to a different path than tauri-plugin-sql.
-- ═══════════════════════════════════════════════════════════════════════════

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS projects (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  aspect_ratio TEXT NOT NULL DEFAULT '16:9'
              CHECK (aspect_ratio IN ('2.39:1', '16:9', '4:3', '1:1')),
  settings    TEXT NOT NULL DEFAULT '{}',      -- JSON blob
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS documents (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_id   TEXT REFERENCES documents(id) ON DELETE CASCADE,
  title       TEXT NOT NULL DEFAULT 'Untitled',
  -- The three document types, ratified M1:
  type        TEXT NOT NULL DEFAULT 'prose'
              CHECK (type IN ('prose', 'screenplay', 'treatment')),
  sort_order  INTEGER NOT NULL DEFAULT 0,      -- renamed from `order` (SQL keyword)
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Composite index: the document-tree query is always project + order.
CREATE INDEX IF NOT EXISTS idx_documents_project_order
  ON documents(project_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_documents_parent
  ON documents(parent_id);

-- Materialized current Yjs state — what loads on open.
CREATE TABLE IF NOT EXISTS doc_state (
  document_id  TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
  state        BLOB NOT NULL,                  -- Yjs encoded state
  state_vector BLOB NOT NULL,                  -- for incremental sync later
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- Append-only CRDT log. This is the git-like version history.
CREATE TABLE IF NOT EXISTS doc_updates (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  seq         INTEGER NOT NULL,
  -- `update` is a SQLite reserved keyword -> must be quoted identically
  -- everywhere it is referenced (including from JS via tauri-plugin-sql).
  "update"    BLOB NOT NULL,
  origin      TEXT,                            -- 'local' | 'import' | future 'peer'
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (document_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_doc_updates_document
  ON doc_updates(document_id, seq);

-- Named snapshots survive compaction of doc_updates.
CREATE TABLE IF NOT EXISTS snapshots (
  id          TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  label       TEXT NOT NULL,
  "update"    BLOB NOT NULL,                   -- `update` is reserved -> quoted
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_snapshots_document
  ON snapshots(document_id, created_at);
