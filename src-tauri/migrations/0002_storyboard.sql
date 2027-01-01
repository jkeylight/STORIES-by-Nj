-- ═══════════════════════════════════════════════════════════════════════════
-- Migration 2 — Storyboard (Phase 2, schema ready)
--
-- Adapted from the original Prisma schema with these corrections:
--   * `order`  -> `sort_order`   (ORDER is a SQL keyword; breaks raw SQL)
--   * `script_text` REMOVED      (scene prose lives in a Yjs document)
--   * `project_id`, `scene_id`   now actually indexed (SQLite does not
--                                auto-index foreign keys -> table scans)
--   * `localImagePath`           stored RELATIVE to the app data dir.
--                                A leading "/" meant filesystem root and
--                                resolved to C:\assets\... on Windows.
--   * `aspect_ratio`             CHECK-constrained to the 4 valid ratios
-- ═══════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS scenes (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  -- Links to a Yjs-backed document of type 'screenplay'.
  -- Nullable: a scene can exist in the grid before it is drafted.
  document_id  TEXT REFERENCES documents(id) ON DELETE SET NULL,
  scene_number INTEGER NOT NULL,               -- narrative number (can't drift)
  title        TEXT NOT NULL,                  -- e.g. "INT. TEMPLE - DAY"
  sort_order   INTEGER NOT NULL DEFAULT 0,     -- drag order in the grid
  aspect_ratio TEXT NOT NULL DEFAULT '16:9'
               CHECK (aspect_ratio IN ('2.39:1', '16:9', '4:3', '1:1')),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (project_id, scene_number)
);

CREATE INDEX IF NOT EXISTS idx_scenes_project_order
  ON scenes(project_id, sort_order);

CREATE TABLE IF NOT EXISTS shots (
  id               TEXT PRIMARY KEY,
  scene_id         TEXT NOT NULL REFERENCES scenes(id) ON DELETE CASCADE,
  sort_order       INTEGER NOT NULL DEFAULT 0, -- shot order within scene
  shot_type        TEXT NOT NULL DEFAULT 'Wide'
                   CHECK (shot_type IN ('Wide', 'Medium', 'Close-up',
                                        'Extreme Close-up', 'OTS', 'Insert',
                                        'Two Shot', 'Tracking')),
  camera_movement  TEXT NOT NULL DEFAULT 'Static'
                   CHECK (camera_movement IN ('Static', 'Pan Left', 'Pan Right',
                                              'Tilt Up', 'Tilt Down',
                                              'Dolly In', 'Dolly Out',
                                              'Handheld', 'Crane', 'Steadicam')),
  lens             TEXT,                       -- e.g. "35mm"
  lighting         TEXT,                       -- e.g. "Chiaroscuro"
  audio_notes      TEXT,                       -- dialogue / SFX
  -- Relative to app data dir — NO leading slash.
  local_image_path TEXT,
  annotation_data  TEXT,                       -- JSON: canvas lines/arrows
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_shots_scene_order
  ON shots(scene_id, sort_order);
