-- Storage Organizer schema (Cloudflare D1 / SQLite).
-- Safe to re-run: every statement is IF NOT EXISTS.
-- Timestamps are unix seconds.

CREATE TABLE IF NOT EXISTS users (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  email      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name       TEXT NOT NULL,
  pw_hash    TEXT NOT NULL,      -- PBKDF2-SHA256 output, base64
  pw_salt    TEXT NOT NULL,      -- random 16 bytes, base64
  pw_iter    INTEGER NOT NULL,   -- iteration count used for this hash
  created_at INTEGER NOT NULL
);

-- Only a SHA-256 of the session token is stored, never the token itself.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

-- Simple fixed-window rate limiter for login / register.
CREATE TABLE IF NOT EXISTS rate_limits (
  key      TEXT PRIMARY KEY,
  count    INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS areas (
  id         TEXT PRIMARY KEY,               -- short random id, used in /a/<id>
  name       TEXT NOT NULL,
  location   TEXT NOT NULL DEFAULT '',       -- e.g. "Garage, top shelf"
  notes      TEXT NOT NULL DEFAULT '',
  photo      TEXT,                           -- R2 object key
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
-- The same area can't be created twice (case-insensitive name).
CREATE UNIQUE INDEX IF NOT EXISTS areas_name_uq ON areas(name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS items (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  area_id    TEXT NOT NULL REFERENCES areas(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  category   TEXT NOT NULL DEFAULT '',       -- e.g. "Light bulbs"
  detail     TEXT NOT NULL DEFAULT '',       -- e.g. "GU10, warm white"
  quantity   INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 0),
  notes      TEXT NOT NULL DEFAULT '',
  tags       TEXT NOT NULL DEFAULT '',       -- comma-separated flavour tags, e.g. "cherry,oak,dry"
  vintage    TEXT NOT NULL DEFAULT '',       -- e.g. "2019" or "NV"
  drink_by   INTEGER,                        -- year, optional (also "use by")
  photo      TEXT,                           -- R2 object key
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS items_area ON items(area_id);
CREATE INDEX IF NOT EXISTS items_category ON items(category COLLATE NOCASE);

-- Who added / removed / changed what. Names are copied in so the log still
-- reads correctly after an item or area is deleted.
CREATE TABLE IF NOT EXISTS activity (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  at        INTEGER NOT NULL,
  user_name TEXT NOT NULL,
  action    TEXT NOT NULL,                   -- add | edit | delete | qty | area_add | area_edit | area_delete
  item_name TEXT NOT NULL DEFAULT '',
  area_name TEXT NOT NULL DEFAULT '',
  user_id   INTEGER,
  delta     INTEGER                          -- for 'qty': net change
);
CREATE INDEX IF NOT EXISTS activity_at ON activity(at DESC);
