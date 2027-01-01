-- ═══════════════════════════════════════════════════════════════════════════
-- Migration 3 — Project & Document Management (Stage 1)
--
-- Additive only (safe on existing databases; sqlx applies it once at
-- startup and records it in _sqlx_migrations):
--   * projects.description     — free-text project description (UI Stage 1)
--   * projects.archived_at     — archived projects are hidden from the
--                                dashboard but restorable, never destroyed
--   * projects.deleted_at      — soft delete ("trash"); restorable
--   * projects.last_opened_at  — dashboard recency ordering
--   * documents.archived_at / deleted_at — same lifecycle for documents
-- NULL means "live". Timestamps use the same UTC ISO format as every other
-- table in this vault.
-- ═══════════════════════════════════════════════════════════════════════════

ALTER TABLE projects ADD COLUMN description TEXT NOT NULL DEFAULT '';
ALTER TABLE projects ADD COLUMN archived_at TEXT;
ALTER TABLE projects ADD COLUMN deleted_at TEXT;
ALTER TABLE projects ADD COLUMN last_opened_at TEXT;

ALTER TABLE documents ADD COLUMN archived_at TEXT;
ALTER TABLE documents ADD COLUMN deleted_at TEXT;

CREATE INDEX IF NOT EXISTS idx_projects_lifecycle
  ON projects(deleted_at, archived_at);
CREATE INDEX IF NOT EXISTS idx_documents_lifecycle
  ON documents(deleted_at, archived_at);
