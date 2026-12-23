-- Only needed if you created the database BEFORE tags/vintage/drink_by existed.
-- Run once:  npx wrangler d1 execute storage-organizer --remote --file=migrations/001_item_tags_vintage.sql
ALTER TABLE items ADD COLUMN tags TEXT NOT NULL DEFAULT '';
ALTER TABLE items ADD COLUMN vintage TEXT NOT NULL DEFAULT '';
ALTER TABLE items ADD COLUMN drink_by INTEGER;
