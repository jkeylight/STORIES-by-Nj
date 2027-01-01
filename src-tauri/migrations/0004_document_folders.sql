-- ═══════════════════════════════════════════════════════════════════════════
-- Migration 4 — Document Folders (Stage 1 slice 2)
--
-- Additive only. A "folder" is a user-named grouping stored directly on the
-- document row ('' = no folder / ungrouped). Deliberately NOT a separate
-- folders table: folders here are lightweight labels the user invents while
-- organising (Main Draft, Research, ...), not filesystem objects, and a
-- label needs no lifecycle of its own. If folders ever gain metadata
-- (colour, ordering), that is a later, separate migration.
-- ═══════════════════════════════════════════════════════════════════════════

ALTER TABLE documents ADD COLUMN folder TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_documents_project_folder
  ON documents(project_id, folder, sort_order);
