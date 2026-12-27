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
  can_create_sites INTEGER NOT NULL DEFAULT 0,  -- 1 = registered with the global JOIN_CODE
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

-- A site is a separate inventory: a house, an office, a workshop...
-- Only its members can see anything in it.
CREATE TABLE IF NOT EXISTS sites (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  join_code  TEXT UNIQUE,                    -- NULL = joining closed
  kiosk_key  TEXT UNIQUE,                    -- NULL = no wall display; grants read + quantity changes only
  created_by INTEGER,
  created_at INTEGER NOT NULL
);

-- Per-site switches. No row means the default (worked out from the site's name).
CREATE TABLE IF NOT EXISTS site_settings (
  site_id    TEXT PRIMARY KEY,
  drinks     INTEGER NOT NULL                -- 1: show wine & drinks fields (flavours, vintage, label photo)
);

CREATE TABLE IF NOT EXISTS memberships (
  site_id    TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role       TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (site_id, user_id)
);
CREATE INDEX IF NOT EXISTS memberships_user ON memberships(user_id);

CREATE TABLE IF NOT EXISTS invites (
  site_id    TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  email      TEXT NOT NULL COLLATE NOCASE,
  role       TEXT NOT NULL CHECK (role IN ('admin', 'member')),
  created_by INTEGER,
  created_at INTEGER NOT NULL,                -- invites expire after 14 days
  PRIMARY KEY (site_id, email)
);

CREATE TABLE IF NOT EXISTS areas (
  id         TEXT PRIMARY KEY,               -- short random id, used in /a/<id>
  site_id    TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  location   TEXT NOT NULL DEFAULT '',       -- e.g. "Garage, top shelf"
  notes      TEXT NOT NULL DEFAULT '',
  photo      TEXT,                           -- KV key
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
-- The same area can't be created twice in a site (case-insensitive name).
CREATE UNIQUE INDEX IF NOT EXISTS areas_site_name_uq ON areas(site_id, name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS areas_photo ON areas(photo) WHERE photo IS NOT NULL;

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
  photo      TEXT,                           -- KV key
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS items_area ON items(area_id);
CREATE INDEX IF NOT EXISTS items_category ON items(category COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS items_photo ON items(photo) WHERE photo IS NOT NULL;

-- Shelves inside an area (e.g. a cabinet with 3 shelves). No row means no shelves.
CREATE TABLE IF NOT EXISTS area_shelves (
  area_id    TEXT PRIMARY KEY REFERENCES areas(id) ON DELETE CASCADE,
  shelves    INTEGER NOT NULL
);
-- Which shelf an item is on: 1..n, or 0 for "on top". No row means not on a particular shelf.
CREATE TABLE IF NOT EXISTS item_shelves (
  item_id    INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  shelf      INTEGER NOT NULL
);

-- "Tell me when I have fewer than this."
CREATE TABLE IF NOT EXISTS item_mins (
  item_id    INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  min        INTEGER NOT NULL
);
-- Who has borrowed an item.
CREATE TABLE IF NOT EXISTS loans (
  item_id    INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  borrower   TEXT NOT NULL,
  since      INTEGER NOT NULL
);
-- Bottles opened, with optional rating. Names are copied so history survives deleting the item.
CREATE TABLE IF NOT EXISTS drink_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  site_id    TEXT NOT NULL,
  item_name  TEXT NOT NULL,
  vintage    TEXT NOT NULL DEFAULT '',
  area_name  TEXT NOT NULL DEFAULT '',
  user_name  TEXT NOT NULL,
  at         INTEGER NOT NULL,
  rating     INTEGER,
  note       TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS drink_log_site ON drink_log(site_id, at DESC);
-- Addresses (e.g. Home Assistant) allowed to show a site's wall display inside their page.
CREATE TABLE IF NOT EXISTS site_frames (
  site_id    TEXT PRIMARY KEY,
  origins    TEXT NOT NULL
);
-- One-time password reset codes made by a site admin (only a hash is kept).
CREATE TABLE IF NOT EXISTS reset_codes (
  user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  code_hash  TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

-- "Food or drink is kept here": items in the area get the "Opened one" button. No row = follow the site.
CREATE TABLE IF NOT EXISTS area_flags (
  area_id    TEXT PRIMARY KEY REFERENCES areas(id) ON DELETE CASCADE,
  opens      INTEGER NOT NULL
);
-- A use-by date (YYYY-MM-DD) for food.
CREATE TABLE IF NOT EXISTS item_dates (
  item_id    INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  use_by     TEXT NOT NULL
);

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
  delta     INTEGER,                         -- for 'qty': net change
  site_id   TEXT
);
CREATE INDEX IF NOT EXISTS activity_site_at ON activity(site_id, at DESC);
