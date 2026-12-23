-- Upgrade a single-inventory database to multiple sites. Run ONCE, after 001, on an existing database:
--   npx wrangler d1 execute storage-organizer --remote --file=migrations/002_sites.sql
-- Everything you already have moves into one site called "Home"; every existing user becomes an admin of it.
-- (New installs don't need this: schema.sql already has the site tables.)
CREATE TABLE IF NOT EXISTS sites (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, join_code TEXT UNIQUE, kiosk_key TEXT UNIQUE,
  created_by INTEGER, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS memberships (
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin', 'member')),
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

ALTER TABLE users ADD COLUMN can_create_sites INTEGER NOT NULL DEFAULT 0;
ALTER TABLE areas ADD COLUMN site_id TEXT REFERENCES sites(id) ON DELETE CASCADE;
ALTER TABLE activity ADD COLUMN site_id TEXT;

INSERT INTO sites (id, name, join_code, created_at)
  SELECT lower(hex(randomblob(4))), 'Home', lower(hex(randomblob(6))), strftime('%s', 'now')
  WHERE EXISTS (SELECT 1 FROM areas) OR EXISTS (SELECT 1 FROM users);
UPDATE areas SET site_id = (SELECT id FROM sites LIMIT 1) WHERE site_id IS NULL;
UPDATE activity SET site_id = (SELECT id FROM sites LIMIT 1) WHERE site_id IS NULL;
UPDATE users SET can_create_sites = 1;
INSERT INTO memberships (site_id, user_id, role, created_at)
  SELECT s.id, u.id, 'admin', strftime('%s', 'now') FROM users u, sites s;

DROP INDEX IF EXISTS areas_name_uq;
CREATE UNIQUE INDEX IF NOT EXISTS areas_site_name_uq ON areas(site_id, name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS areas_photo ON areas(photo) WHERE photo IS NOT NULL;
CREATE INDEX IF NOT EXISTS items_photo ON items(photo) WHERE photo IS NOT NULL;
CREATE INDEX IF NOT EXISTS activity_site_at ON activity(site_id, at DESC);
