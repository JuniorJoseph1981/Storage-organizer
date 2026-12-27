// JSON API for areas, items, photos, search and the activity log.
// Every statement uses bound parameters; every input is validated first.
import { HttpError, now, json, readJson, text, integer, randomId, likeEscape } from './util.js';
import { requireSite, isDrinksSite } from './sites.js';

// Photos live in Workers KV (free plan: 1 GB, no payment card). The browser resizes them to ~200 KB,
// so 4,000 photos is about 800 MB. On the free plan KV refuses writes when full; it never bills.
const MAX_PHOTO_BYTES = 1024 * 1024;
const MAX_PHOTOS = 4000;
const ITEM_COLS = 'id, area_id, name, category, detail, quantity, notes, tags, vintage, drink_by, photo, updated_at, ' +
  '(SELECT shelf FROM item_shelves WHERE item_id = items.id) AS shelf, ' +
  '(SELECT use_by FROM item_dates WHERE item_id = items.id) AS use_by, ' +
  '(SELECT min FROM item_mins WHERE item_id = items.id) AS min_qty, ' +
  '(SELECT borrower FROM loans WHERE item_id = items.id) AS borrower, ' +
  '(SELECT ROUND(AVG(rating), 1) FROM drink_log d JOIN areas da ON da.site_id = d.site_id ' +
  ' WHERE da.id = items.area_id AND d.item_name = items.name COLLATE NOCASE AND d.vintage = items.vintage) AS rating';
const MAX_SHELVES = 20;
const AREA_ID_RE = /^[a-z0-9]{4,20}$/;

// ---- helpers ------------------------------------------------------------------
async function log(env, user, siteId, action, itemName, areaName, delta = null) {
  const t = now();
  if (action === 'qty') {
    // Fold rapid +/- taps by the same person on the same item into one log line.
    const recent = await env.DB.prepare(
      `SELECT id FROM activity WHERE action = 'qty' AND site_id = ? AND user_id IS ? AND item_name = ? AND area_name = ? AND at > ?
       ORDER BY id DESC LIMIT 1`,
    ).bind(siteId, user.id, itemName, areaName, t - 120).first();
    if (recent) {
      await env.DB.prepare('UPDATE activity SET delta = delta + ?, at = ? WHERE id = ?').bind(delta, t, recent.id).run();
      return;
    }
  }
  await env.DB.prepare(
    'INSERT INTO activity (at, user_id, user_name, action, item_name, area_name, delta, site_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).bind(t, user.id, user.name, action, itemName, areaName, delta, siteId).run();
}

const isUnique = (e) => /UNIQUE/i.test(String(e && e.message));

// Load an area the user is allowed to see (404 otherwise, so ids of other sites aren't revealed).
async function getArea(env, user, id, opts = {}) {
  if (!AREA_ID_RE.test(id)) throw new HttpError(404, 'Area not found');
  const area = await env.DB.prepare(
    'SELECT a.id, a.site_id, s.name AS site_name, a.name, a.location, a.notes, a.photo, a.updated_at, COALESCE(h.shelves, 0) AS shelves ' +
      'FROM areas a JOIN sites s ON s.id = a.site_id LEFT JOIN area_shelves h ON h.area_id = a.id WHERE a.id = ?',
  ).bind(id).first();
  if (!area) throw new HttpError(404, 'Area not found');
  await requireSite(env, user, area.site_id, { ...opts, missing: 'Area not found' });
  return area;
}

async function getItem(env, user, id, opts = {}) {
  const item = await env.DB.prepare(
    `SELECT i.*, a.name AS area_name, a.site_id, h.shelf, d.use_by FROM items i JOIN areas a ON a.id = i.area_id
     LEFT JOIN item_shelves h ON h.item_id = i.id LEFT JOIN item_dates d ON d.item_id = i.id WHERE i.id = ?`,
  ).bind(id).first();
  if (!item) throw new HttpError(404, 'Item not found');
  await requireSite(env, user, item.site_id, { ...opts, missing: 'Item not found' });
  return item;
}

const dropPhoto = (env, key) => (key ? env.PHOTOS.delete(key) : null);

function areaFields(body) {
  return {
    name: text(body.name, 'Name', { max: 80, required: true }).replace(/\s+/g, ' '),
    location: text(body.location, 'Location', { max: 120 }),
    notes: text(body.notes, 'Notes', { max: 1000 }),
  };
}

// Shelf count of an area. undefined = leave as it is.
function shelfCount(value) {
  if (value === undefined) return undefined;
  return value === null || value === '' ? 0 : integer(value, 'Number of shelves', { min: 0, max: MAX_SHELVES });
}

async function saveShelfCount(env, areaId, n) {
  if (n === undefined) return;
  await env.DB.batch([
    n
      ? env.DB.prepare('INSERT INTO area_shelves (area_id, shelves) VALUES (?, ?) ON CONFLICT(area_id) DO UPDATE SET shelves = excluded.shelves').bind(areaId, n)
      : env.DB.prepare('DELETE FROM area_shelves WHERE area_id = ?').bind(areaId),
    // Items on a shelf that no longer exists stay in the area, just not on a shelf.
    env.DB.prepare('DELETE FROM item_shelves WHERE item_id IN (SELECT id FROM items WHERE area_id = ?) AND (shelf > ? OR ? = 0)').bind(areaId, n, n),
  ]);
}

// Which shelf of `area`: null = none, 0 = on top, 1..n.
function shelfIn(area, value) {
  if (value === undefined || value === null || value === '') return null;
  const shelf = integer(value, 'Shelf', { min: 0, max: MAX_SHELVES });
  if (!area.shelves || shelf > area.shelves) throw new HttpError(400, `${area.name} has no shelf ${shelf}`);
  return shelf;
}

const saveShelf = (env, itemId, shelf) => (shelf === null
  ? env.DB.prepare('DELETE FROM item_shelves WHERE item_id = ?').bind(itemId)
  : env.DB.prepare('INSERT INTO item_shelves (item_id, shelf) VALUES (?, ?) ON CONFLICT(item_id) DO UPDATE SET shelf = excluded.shelf').bind(itemId, shelf)
).run();

// "Tell me when fewer than" (undefined = leave as it is).
async function saveMin(env, itemId, value) {
  if (value === undefined) return;
  const min = value === null || value === '' ? 0 : integer(value, 'Minimum', { min: 0, max: 99999 });
  await (min
    ? env.DB.prepare('INSERT INTO item_mins (item_id, min) VALUES (?, ?) ON CONFLICT(item_id) DO UPDATE SET min = excluded.min').bind(itemId, min)
    : env.DB.prepare('DELETE FROM item_mins WHERE item_id = ?').bind(itemId)).run();
}

// Use-by date (undefined = leave as it is, empty = none).
function useByIn(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return '';
  if (!/^20\d\d-\d\d-\d\d$/.test(value) || Number.isNaN(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
    throw new HttpError(400, 'Use by must be a date');
  }
  return value;
}
async function saveUseBy(env, itemId, date) {
  if (date === undefined) return;
  await (date
    ? env.DB.prepare('INSERT INTO item_dates (item_id, use_by) VALUES (?, ?) ON CONFLICT(item_id) DO UPDATE SET use_by = excluded.use_by').bind(itemId, date)
    : env.DB.prepare('DELETE FROM item_dates WHERE item_id = ?').bind(itemId)).run();
}

// "Food or drink is kept here" (undefined = leave as it is).
async function saveOpens(env, areaId, value) {
  if (value === undefined) return;
  await env.DB.prepare('INSERT INTO area_flags (area_id, opens) VALUES (?, ?) ON CONFLICT(area_id) DO UPDATE SET opens = excluded.opens')
    .bind(areaId, value ? 1 : 0).run();
}

const placeName = (areaName, shelf) => (shelf === null ? areaName : `${areaName} · ${shelf ? 'shelf ' + shelf : 'on top'}`);

// "Cherry, OAK ; dry" -> "cherry,oak,dry"  (max 12 tags of 30 characters)
function tagsField(value) {
  if (Array.isArray(value)) value = value.join(',');
  const raw = text(value, 'Flavours', { max: 400 });
  const tags = [];
  for (const t of raw.split(/[,;\n]/)) {
    const tag = t.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!tag) continue;
    if (tag.length > 30) throw new HttpError(400, 'Each flavour must be at most 30 characters');
    if (!tags.includes(tag)) tags.push(tag);
  }
  if (tags.length > 12) throw new HttpError(400, 'Use at most 12 flavours');
  return tags.join(',');
}

function drinkBy(value) {
  if (value === undefined || value === null || value === '') return null;
  return integer(value, 'Drink by year', { min: 1900, max: 2200 });
}

function itemFields(body) {
  return {
    tags: tagsField(body.tags),
    vintage: text(body.vintage, 'Vintage', { max: 10 }),
    drink_by: drinkBy(body.drink_by),
    name: text(body.name, 'Name', { max: 100, required: true }),
    category: text(body.category, 'Category', { max: 60 }),
    detail: text(body.detail, 'Detail', { max: 200 }),
    notes: text(body.notes, 'Notes', { max: 1000 }),
    quantity: integer(body.quantity ?? 1, 'Quantity', { min: 0, max: 99999 }),
  };
}

// ---- areas --------------------------------------------------------------------
export async function listAreas(env, user, url) {
  const siteId = url.searchParams.get('site');
  await requireSite(env, user, siteId);
  const { results } = await env.DB.prepare(
    `SELECT a.id, a.name, a.location, a.photo, COUNT(i.id) AS item_count,
            COALESCE((SELECT shelves FROM area_shelves WHERE area_id = a.id), 0) AS shelves
     FROM areas a LEFT JOIN items i ON i.area_id = a.id
     WHERE a.site_id = ?
     GROUP BY a.id ORDER BY a.name COLLATE NOCASE`,
  ).bind(siteId).all();
  return json({ areas: results });
}

// Create "<prefix> 1" .. "<prefix> N" in one go (e.g. the shelves of a wine fridge).
export async function bulkAreas(request, env, user) {
  const body = await readJson(request);
  await requireSite(env, user, body.site_id, { write: true });
  const prefix = text(body.prefix, 'Name', { max: 60, required: true }).replace(/\s+/g, ' ');
  const count = integer(body.count, 'Number of shelves', { min: 1, max: 40 });
  const start = integer(body.start ?? 1, 'First number', { min: 0, max: 999 });
  const location = text(body.location, 'Location', { max: 120 });
  const names = Array.from({ length: count }, (_, i) => `${prefix} ${start + i}`);
  const marks = names.map(() => '?').join(',');
  const { results } = await env.DB.prepare(
    `SELECT name FROM areas WHERE site_id = ? AND name COLLATE NOCASE IN (${marks})`,
  ).bind(body.site_id, ...names).all();
  if (results.length) throw new HttpError(409, `Already exists: ${results.map((r) => r.name).join(', ')}`);
  const t = now();
  const rows = names.map((n) => ({ id: randomId(8), name: n }));
  await env.DB.batch(rows.map((r) => env.DB.prepare(
    'INSERT INTO areas (id, site_id, name, location, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).bind(r.id, body.site_id, r.name, location, '', t, t)));
  await log(env, user, body.site_id, 'area_add', '', `${names[0]} … ${names[names.length - 1]}`);
  return json({ created: rows.length }, 201);
}

export async function showArea(env, user, id) {
  const area = await getArea(env, user, id);
  const { results } = await env.DB.prepare(
    `SELECT ${ITEM_COLS} FROM items WHERE area_id = ? ORDER BY category COLLATE NOCASE, name COLLATE NOCASE`,
  ).bind(id).all();
  area.drinks = await isDrinksSite(env, area.site_id, area.site_name);
  const flag = await env.DB.prepare('SELECT opens FROM area_flags WHERE area_id = ?').bind(id).first();
  area.opens = flag ? !!flag.opens : area.drinks;
  return json({ area, items: results });
}

export async function createArea(request, env, user) {
  const body = await readJson(request);
  await requireSite(env, user, body.site_id, { write: true });
  const f = areaFields(body);
  const shelves = shelfCount(body.shelves);
  const id = randomId(8);
  const t = now();
  try {
    await env.DB.prepare(
      'INSERT INTO areas (id, site_id, name, location, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).bind(id, body.site_id, f.name, f.location, f.notes, t, t).run();
  } catch (e) {
    if (isUnique(e)) throw new HttpError(409, `An area called "${f.name}" already exists in this site`);
    throw e;
  }
  await saveShelfCount(env, id, shelves);
  await saveOpens(env, id, body.opens);
  await log(env, user, body.site_id, 'area_add', '', f.name);
  return json({ id }, 201);
}

export async function updateArea(request, env, user, id) {
  const old = await getArea(env, user, id, { write: true });
  const body = await readJson(request);
  const f = areaFields(body);
  const shelves = shelfCount(body.shelves);
  try {
    await env.DB.prepare('UPDATE areas SET name = ?, location = ?, notes = ?, updated_at = ? WHERE id = ?')
      .bind(f.name, f.location, f.notes, now(), id).run();
  } catch (e) {
    if (isUnique(e)) throw new HttpError(409, `An area called "${f.name}" already exists in this site`);
    throw e;
  }
  await saveShelfCount(env, id, shelves);
  await saveOpens(env, id, body.opens);
  await log(env, user, old.site_id, 'area_edit', '', f.name);
  return json({ ok: true, id: old.id });
}

export async function deleteArea(env, user, id) {
  const area = await getArea(env, user, id, { write: true });
  const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM items WHERE area_id = ?').bind(id).first();
  if (n > 0) throw new HttpError(409, 'This area still has items. Move or delete them first.');
  await env.DB.prepare('DELETE FROM areas WHERE id = ?').bind(id).run();
  await dropPhoto(env, area.photo);
  await log(env, user, area.site_id, 'area_delete', '', area.name);
  return json({ ok: true });
}

// ---- items --------------------------------------------------------------------
export async function createItem(request, env, user, areaId) {
  const area = await getArea(env, user, areaId, { write: true });
  const body = await readJson(request);
  const f = itemFields(body);
  const useBy = useByIn(body.use_by);
  const shelf = shelfIn(area, body.shelf);
  const t = now();
  const res = await env.DB.prepare(
    `INSERT INTO items (area_id, name, category, detail, quantity, notes, tags, vintage, drink_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(areaId, f.name, f.category, f.detail, f.quantity, f.notes, f.tags, f.vintage, f.drink_by, t, t).run();
  if (shelf !== null) await saveShelf(env, res.meta.last_row_id, shelf);
  await saveMin(env, res.meta.last_row_id, body.min_qty);
  await saveUseBy(env, res.meta.last_row_id, useBy);
  await log(env, user, area.site_id, 'add', f.name, placeName(area.name, shelf), f.quantity);
  return json({ id: res.meta.last_row_id }, 201);
}

export async function updateItem(request, env, user, id) {
  const old = await getItem(env, user, id, { write: true });
  const body = await readJson(request);
  const f = itemFields(body);
  const useBy = useByIn(body.use_by);
  let dest = null;
  if (body.area_id !== undefined && body.area_id !== old.area_id) {
    if (typeof body.area_id !== 'string') throw new HttpError(400, 'Invalid area');
    dest = await getArea(env, user, body.area_id, { write: true });
    if (dest.site_id !== old.site_id) throw new HttpError(400, 'Items can only move between areas of the same site');
  }
  let shelf = body.shelf === undefined ? undefined : shelfIn(dest || await getArea(env, user, old.area_id), body.shelf);
  if (dest && shelf === undefined) shelf = null; // shelves don't carry over to another area
  await env.DB.prepare(
    `UPDATE items SET area_id = ?, name = ?, category = ?, detail = ?, quantity = ?, notes = ?,
       tags = ?, vintage = ?, drink_by = ?, updated_at = ? WHERE id = ?`,
  ).bind(dest ? dest.id : old.area_id, f.name, f.category, f.detail, f.quantity, f.notes, f.tags, f.vintage, f.drink_by, now(), id).run();
  if (shelf !== undefined) await saveShelf(env, id, shelf);
  await saveMin(env, id, body.min_qty);
  await saveUseBy(env, id, useBy);
  await log(env, user, old.site_id, 'edit', f.name, dest ? dest.name : old.area_name);
  return json({ ok: true });
}

// Move an item (or some of it) to another area and/or shelf in the same site.
export async function moveItem(request, env, user, id) {
  const old = await getItem(env, user, id, { write: true });
  const body = await readJson(request);
  if (typeof body.area_id !== 'string') throw new HttpError(400, 'Choose where to move it');
  const dest = await getArea(env, user, body.area_id, { write: true });
  if (dest.site_id !== old.site_id) throw new HttpError(400, 'Items can only move between areas of the same site');
  const shelf = shelfIn(dest, body.shelf);
  const all = body.quantity === undefined || body.quantity === null || body.quantity === '';
  const count = all ? old.quantity : integer(body.quantity, 'How many', { min: 1, max: Math.max(1, old.quantity) });
  const place = placeName(dest.name, shelf);
  const t = now();

  const whole = count >= old.quantity;
  if (dest.id === old.area_id && shelf === (old.shelf ?? null)) {
    if (whole) return json({ ok: true, place });
    throw new HttpError(400, 'It is already there');
  }
  // The same thing already there just gets more. A borrowed one, or one with its own notes, stays separate.
  const twin = await env.DB.prepare(
    `SELECT i.id, i.photo, i.notes FROM items i LEFT JOIN item_shelves h ON h.item_id = i.id
     WHERE i.area_id = ? AND i.id <> ? AND i.name = ? COLLATE NOCASE AND i.detail = ? COLLATE NOCASE AND i.vintage = ? AND h.shelf IS ?
       AND (SELECT use_by FROM item_dates WHERE item_id = i.id) IS ? AND NOT EXISTS (SELECT 1 FROM loans WHERE item_id = i.id)`,
  ).bind(dest.id, id, old.name, old.detail, old.vintage, shelf, old.use_by ?? null).first();
  const lent = await env.DB.prepare('SELECT 1 FROM loans WHERE item_id = ?').bind(id).first();
  const merge = twin && !lent && (!old.notes || old.notes === twin.notes);

  if (merge) {
    await env.DB.prepare('UPDATE items SET quantity = MIN(99999, quantity + ?), updated_at = ? WHERE id = ?').bind(count, t, twin.id).run();
    if (whole) {
      // Keep the reminder and photo if the one already there has none, then remove the emptied entry.
      await env.DB.prepare('INSERT OR IGNORE INTO item_mins (item_id, min) SELECT ?, min FROM item_mins WHERE item_id = ?').bind(twin.id, id).run();
      if (old.photo && !twin.photo) await env.DB.prepare('UPDATE items SET photo = ? WHERE id = ?').bind(old.photo, twin.id).run();
      else await dropPhoto(env, old.photo);
      await env.DB.prepare('DELETE FROM items WHERE id = ?').bind(id).run();
    }
  } else if (whole) {
    await env.DB.prepare('UPDATE items SET area_id = ?, updated_at = ? WHERE id = ?').bind(dest.id, t, id).run();
    await saveShelf(env, id, shelf);
  } else {
    let photo = null;
    const data = old.photo ? await env.PHOTOS.get(old.photo, 'arrayBuffer') : null;
    if (data) { photo = randomId(24) + '.jpg'; await env.PHOTOS.put(photo, data); } // its own copy
    const res = await env.DB.prepare(
      `INSERT INTO items (area_id, name, category, detail, quantity, notes, tags, vintage, drink_by, photo, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(dest.id, old.name, old.category, old.detail, count, old.notes, old.tags, old.vintage, old.drink_by, photo, t, t).run();
    if (shelf !== null) await saveShelf(env, res.meta.last_row_id, shelf);
    if (old.use_by) await saveUseBy(env, res.meta.last_row_id, old.use_by);
  }
  if (!whole) await env.DB.prepare('UPDATE items SET quantity = quantity - ?, updated_at = ? WHERE id = ?').bind(count, t, id).run();
  await log(env, user, old.site_id, 'edit', old.name, place);
  return json({ ok: true, place });
}

export async function changeQuantity(request, env, user, id) {
  const body = await readJson(request);
  const delta = integer(body.delta, 'Change', { min: -1000, max: 1000 });
  const item = await getItem(env, user, id); // the wall display may do this too
  // Relative, atomic update so quick taps from two phones don't overwrite each other.
  const row = await env.DB.prepare(
    `UPDATE items SET quantity = MIN(99999, MAX(0, quantity + ?)), updated_at = ? WHERE id = ? RETURNING quantity`,
  ).bind(delta, now(), id).first();
  await log(env, user, item.site_id, 'qty', item.name, item.area_name, delta);
  return json({ quantity: row.quantity });
}

export async function deleteItem(env, user, id) {
  const item = await getItem(env, user, id, { write: true });
  await env.DB.prepare('DELETE FROM items WHERE id = ?').bind(id).run();
  await dropPhoto(env, item.photo);
  await log(env, user, item.site_id, 'delete', item.name, item.area_name, -item.quantity);
  return json({ ok: true });
}

// ---- photos -------------------------------------------------------------------
async function readJpeg(request) {
  if ((request.headers.get('content-type') || '').split(';')[0].trim() !== 'image/jpeg') {
    throw new HttpError(415, 'Photo must be a JPEG');
  }
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > MAX_PHOTO_BYTES) throw new HttpError(413, 'Photo is too large');
  const buf = await request.arrayBuffer();
  if (buf.byteLength < 100 || buf.byteLength > MAX_PHOTO_BYTES) throw new HttpError(413, 'Photo is too large');
  const b = new Uint8Array(buf, 0, 3);
  if (b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) throw new HttpError(400, 'That file is not a JPEG image');
  return buf;
}

// kind: 'areas' | 'items' (fixed strings chosen by the router, never user input)
export async function putPhoto(request, env, user, kind, id) {
  const table = kind === 'areas' ? 'areas' : 'items';
  const row = kind === 'areas' ? await getArea(env, user, id, { write: true }) : await getItem(env, user, id, { write: true });
  if (!row.photo) { // replacing a photo doesn't add to the total
    const { n } = await env.DB.prepare(
      `SELECT (SELECT COUNT(*) FROM areas WHERE photo IS NOT NULL) + (SELECT COUNT(*) FROM items WHERE photo IS NOT NULL) AS n`,
    ).first();
    if (n >= MAX_PHOTOS) throw new HttpError(507, 'Photo limit reached (this keeps the app inside free storage). Remove some photos first.');
  }
  const buf = await readJpeg(request);
  const key = randomId(24) + '.jpg'; // new key each time, so browsers can cache forever
  await env.PHOTOS.put(key, buf);
  await env.DB.prepare(`UPDATE ${table} SET photo = ?, updated_at = ? WHERE id = ?`).bind(key, now(), id).run();
  await dropPhoto(env, row.photo);
  return json({ photo: key });
}

export async function removePhoto(env, user, kind, id) {
  const table = kind === 'areas' ? 'areas' : 'items';
  const row = kind === 'areas' ? await getArea(env, user, id, { write: true }) : await getItem(env, user, id, { write: true });
  await env.DB.prepare(`UPDATE ${table} SET photo = NULL, updated_at = ? WHERE id = ?`).bind(now(), id).run();
  await dropPhoto(env, row.photo);
  return json({ ok: true });
}

export async function servePhoto(env, user, key) {
  if (!/^[a-z0-9]{24}\.jpg$/.test(key)) throw new HttpError(404, 'Not found');
  // Photos belong to the site of the area/item that uses them.
  const owner = await env.DB.prepare(
    `SELECT site_id FROM areas WHERE photo = ?1
     UNION ALL SELECT a.site_id FROM items i JOIN areas a ON a.id = i.area_id WHERE i.photo = ?1 LIMIT 1`,
  ).bind(key).first();
  if (!owner) throw new HttpError(404, 'Not found');
  await requireSite(env, user, owner.site_id, { missing: 'Not found' });
  const data = await env.PHOTOS.get(key, 'arrayBuffer');
  if (!data) throw new HttpError(404, 'Not found');
  return new Response(data, {
    headers: {
      'content-type': 'image/jpeg',
      'cache-control': 'private, max-age=31536000, immutable',
    },
  });
}

// ---- search -------------------------------------------------------------------
// "bulbs" should find "bulb" and vice versa, "batteries" should find "battery".
function variants(word) {
  const out = new Set([word]);
  if (word.length > 3) {
    if (word.endsWith('ies')) out.add(word.slice(0, -3) + 'y');
    else if (word.endsWith('s') && !word.endsWith('ss')) out.add(word.slice(0, -1));
    if (word.endsWith('y')) out.add(word.slice(0, -1) + 'ie');
  }
  return [...out];
}

const STOP = new Set(['a', 'an', 'the', 'and', 'or', 'with', 'of', 'for', 'in', 'on', 'to', 'is', 'it', 'that', 'has', 'some']);

// Loose matching: a row qualifies if it matches ANY word; `score` = how many of the words it matches.
// The page shows rows that match every word first, then the partial matches.
export async function search(env, user, url) {
  const q = (url.searchParams.get('q') || '').slice(0, 100);
  let words = q.toLowerCase().split(/[\s,]+/).map((w) => w.replace(/(?<=\w)-(?=\w)/g, '')).filter(Boolean);
  const meaningful = words.filter((w) => !STOP.has(w));
  words = [...new Set(meaningful.length ? meaningful : words)].slice(0, 5);

  // Scope: one site the user belongs to, or "all" = every site they belong to.
  const site = url.searchParams.get('site');
  let scope, scopeBinds;
  if (site === 'all') {
    if (user.kiosk) { scope = 'a.site_id = ?'; scopeBinds = [user.siteId]; }
    else { scope = 'a.site_id IN (SELECT site_id FROM memberships WHERE user_id = ?)'; scopeBinds = [user.id]; }
  } else {
    await requireSite(env, user, site);
    scope = 'a.site_id = ?';
    scopeBinds = [site];
  }
  if (!words.length) return json({ items: [], areas: [], total: 0 });

  const itemCols = ['i.name', 'i.category', 'i.detail', 'i.notes', 'i.tags', 'i.vintage', 'a.name', 'a.location'];
  const areaCols = ['a.name', 'a.location', 'a.notes'];
  const likes = (w, cols) => {
    const ors = [];
    const binds = [];
    for (const v of variants(w)) for (const c of cols) { ors.push(`REPLACE(${c}, '-', '') LIKE ? ESCAPE '\\'`); binds.push(`%${likeEscape(v)}%`); }
    return { sql: `(${ors.join(' OR ')})`, binds };
  };
  const combine = (cols, joiner) => {
    const parts = words.map((w) => likes(w, cols));
    return { where: parts.map((x) => x.sql).join(joiner), binds: parts.flatMap((x) => x.binds) };
  };

  const it = combine(itemCols, ' OR ');
  const ar = combine(areaCols, ' AND ');
  const [items, areas] = await Promise.all([
    env.DB.prepare(
      `SELECT i.id, i.name, i.category, i.detail, i.quantity, i.notes, i.tags, i.vintage, i.drink_by, i.photo,
              (SELECT shelf FROM item_shelves WHERE item_id = i.id) AS shelf,
              (SELECT use_by FROM item_dates WHERE item_id = i.id) AS use_by,
              a.id AS area_id, a.name AS area_name, a.location AS area_location, s.id AS site_id, s.name AS site_name
       FROM items i JOIN areas a ON a.id = i.area_id JOIN sites s ON s.id = a.site_id
       WHERE (${it.where}) AND ${scope}
       LIMIT 400`,
    ).bind(...it.binds, ...scopeBinds).all(),
    env.DB.prepare(
      `SELECT a.id, a.name, a.location, s.id AS site_id, s.name AS site_name
       FROM areas a JOIN sites s ON s.id = a.site_id
       WHERE (${ar.where}) AND ${scope} ORDER BY a.name COLLATE NOCASE LIMIT 20`,
    ).bind(...ar.binds, ...scopeBinds).all(),
  ]);

  const wordVariants = words.map(variants);
  const rows = items.results.map((r) => {
    const hay = [r.name, r.category, r.detail, r.notes, r.tags.replace(/,/g, ' '), r.vintage, r.area_name, r.area_location]
      .join(' ').toLowerCase().replace(/-/g, '');
    const score = wordVariants.filter((vs) => vs.some((v) => hay.includes(v))).length;
    return { ...r, score };
  });
  rows.sort((a, b) => b.score - a.score || a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  return json({ items: rows.slice(0, 300), areas: areas.results, total: words.length });
}

export async function tags(env, user, url) {
  const siteId = url.searchParams.get('site');
  await requireSite(env, user, siteId);
  const { results } = await env.DB.prepare(
    "SELECT i.tags FROM items i JOIN areas a ON a.id = i.area_id WHERE a.site_id = ? AND i.tags <> ''",
  ).bind(siteId).all();
  const counts = new Map();
  for (const r of results) for (const t of r.tags.split(',')) counts.set(t, (counts.get(t) || 0) + 1);
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 40).map((e) => e[0]);
  return json({ tags: top });
}

export async function categories(env, user, url) {
  const siteId = url.searchParams.get('site');
  await requireSite(env, user, siteId);
  const { results } = await env.DB.prepare(
    `SELECT i.category FROM items i JOIN areas a ON a.id = i.area_id WHERE a.site_id = ? AND i.category <> ''
     GROUP BY i.category COLLATE NOCASE ORDER BY i.category COLLATE NOCASE LIMIT 200`,
  ).bind(siteId).all();
  return json({ categories: results.map((r) => r.category) });
}

export async function activity(env, user, url) {
  const siteId = url.searchParams.get('site');
  await requireSite(env, user, siteId);
  const { results } = await env.DB.prepare(
    'SELECT at, user_name, action, item_name, area_name, delta FROM activity WHERE site_id = ? ORDER BY id DESC LIMIT 60',
  ).bind(siteId).all();
  return json({ activity: results });
}
