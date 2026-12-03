// JSON API for areas, items, photos, search and the activity log.
// Every statement uses bound parameters; every input is validated first.
import { HttpError, now, json, readJson, text, integer, randomId, likeEscape } from './util.js';

const MAX_PHOTO_BYTES = 3 * 1024 * 1024; // the browser resizes to ~200 KB; this is a safety cap
const ITEM_COLS = 'id, area_id, name, category, detail, quantity, notes, tags, vintage, drink_by, photo, updated_at';
const AREA_ID_RE = /^[a-z0-9]{4,20}$/;

// ---- helpers ------------------------------------------------------------------
async function log(env, user, action, itemName, areaName, delta = null) {
  const t = now();
  if (action === 'qty') {
    // Fold rapid +/- taps by the same person on the same item into one log line.
    const recent = await env.DB.prepare(
      `SELECT id FROM activity WHERE action = 'qty' AND user_id IS ? AND item_name = ? AND area_name = ? AND at > ?
       ORDER BY id DESC LIMIT 1`,
    ).bind(user.id, itemName, areaName, t - 120).first();
    if (recent) {
      await env.DB.prepare('UPDATE activity SET delta = delta + ?, at = ? WHERE id = ?').bind(delta, t, recent.id).run();
      return;
    }
  }
  await env.DB.prepare(
    'INSERT INTO activity (at, user_id, user_name, action, item_name, area_name, delta) VALUES (?, ?, ?, ?, ?, ?, ?)',
  ).bind(t, user.id, user.name, action, itemName, areaName, delta).run();
}

const isUnique = (e) => /UNIQUE/i.test(String(e && e.message));

async function getArea(env, id) {
  if (!AREA_ID_RE.test(id)) throw new HttpError(404, 'Area not found');
  const area = await env.DB.prepare(
    'SELECT id, name, location, notes, photo, updated_at FROM areas WHERE id = ?',
  ).bind(id).first();
  if (!area) throw new HttpError(404, 'Area not found');
  return area;
}

async function getItem(env, id) {
  const item = await env.DB.prepare(
    `SELECT i.*, a.name AS area_name FROM items i JOIN areas a ON a.id = i.area_id WHERE i.id = ?`,
  ).bind(id).first();
  if (!item) throw new HttpError(404, 'Item not found');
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
export async function listAreas(env) {
  const { results } = await env.DB.prepare(
    `SELECT a.id, a.name, a.location, a.photo, COUNT(i.id) AS item_count
     FROM areas a LEFT JOIN items i ON i.area_id = a.id
     GROUP BY a.id ORDER BY a.name COLLATE NOCASE`,
  ).all();
  return json({ areas: results });
}

// Create "<prefix> 1" .. "<prefix> N" in one go (e.g. the shelves of a wine fridge).
export async function bulkAreas(request, env, user) {
  const body = await readJson(request);
  const prefix = text(body.prefix, 'Name', { max: 60, required: true }).replace(/\s+/g, ' ');
  const count = integer(body.count, 'Number of shelves', { min: 1, max: 40 });
  const start = integer(body.start ?? 1, 'First number', { min: 0, max: 999 });
  const location = text(body.location, 'Location', { max: 120 });
  const names = Array.from({ length: count }, (_, i) => `${prefix} ${start + i}`);
  const marks = names.map(() => '?').join(',');
  const { results } = await env.DB.prepare(`SELECT name FROM areas WHERE name COLLATE NOCASE IN (${marks})`).bind(...names).all();
  if (results.length) throw new HttpError(409, `Already exists: ${results.map((r) => r.name).join(', ')}`);
  const t = now();
  const rows = names.map((n) => ({ id: randomId(8), name: n }));
  await env.DB.batch(rows.map((r) => env.DB.prepare(
    'INSERT INTO areas (id, name, location, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).bind(r.id, r.name, location, '', t, t)));
  await log(env, user, 'area_add', '', `${names[0]} … ${names[names.length - 1]}`);
  return json({ created: rows.length }, 201);
}

export async function showArea(env, id) {
  const area = await getArea(env, id);
  const { results } = await env.DB.prepare(
    `SELECT ${ITEM_COLS} FROM items WHERE area_id = ? ORDER BY category COLLATE NOCASE, name COLLATE NOCASE`,
  ).bind(id).all();
  return json({ area, items: results });
}

export async function createArea(request, env, user) {
  const f = areaFields(await readJson(request));
  const id = randomId(8);
  const t = now();
  try {
    await env.DB.prepare(
      'INSERT INTO areas (id, name, location, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).bind(id, f.name, f.location, f.notes, t, t).run();
  } catch (e) {
    if (isUnique(e)) throw new HttpError(409, `An area called "${f.name}" already exists`);
    throw e;
  }
  await log(env, user, 'area_add', '', f.name);
  return json({ id }, 201);
}

export async function updateArea(request, env, user, id) {
  const old = await getArea(env, id);
  const f = areaFields(await readJson(request));
  try {
    await env.DB.prepare('UPDATE areas SET name = ?, location = ?, notes = ?, updated_at = ? WHERE id = ?')
      .bind(f.name, f.location, f.notes, now(), id).run();
  } catch (e) {
    if (isUnique(e)) throw new HttpError(409, `An area called "${f.name}" already exists`);
    throw e;
  }
  await log(env, user, 'area_edit', '', f.name);
  return json({ ok: true, id: old.id });
}

export async function deleteArea(env, user, id) {
  const area = await getArea(env, id);
  const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM items WHERE area_id = ?').bind(id).first();
  if (n > 0) throw new HttpError(409, 'This area still has items. Move or delete them first.');
  await env.DB.prepare('DELETE FROM areas WHERE id = ?').bind(id).run();
  await dropPhoto(env, area.photo);
  await log(env, user, 'area_delete', '', area.name);
  return json({ ok: true });
}

// ---- items --------------------------------------------------------------------
export async function createItem(request, env, user, areaId) {
  const area = await getArea(env, areaId);
  const f = itemFields(await readJson(request));
  const t = now();
  const res = await env.DB.prepare(
    `INSERT INTO items (area_id, name, category, detail, quantity, notes, tags, vintage, drink_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(areaId, f.name, f.category, f.detail, f.quantity, f.notes, f.tags, f.vintage, f.drink_by, t, t).run();
  await log(env, user, 'add', f.name, area.name, f.quantity);
  return json({ id: res.meta.last_row_id }, 201);
}

export async function updateItem(request, env, user, id) {
  const old = await getItem(env, id);
  const body = await readJson(request);
  const f = itemFields(body);
  let areaId = old.area_id;
  let areaName = old.area_name;
  if (body.area_id !== undefined && body.area_id !== old.area_id) {
    if (typeof body.area_id !== 'string') throw new HttpError(400, 'Invalid area');
    const dest = await getArea(env, body.area_id);
    areaId = dest.id;
    areaName = dest.name;
  }
  await env.DB.prepare(
    `UPDATE items SET area_id = ?, name = ?, category = ?, detail = ?, quantity = ?, notes = ?,
       tags = ?, vintage = ?, drink_by = ?, updated_at = ? WHERE id = ?`,
  ).bind(areaId, f.name, f.category, f.detail, f.quantity, f.notes, f.tags, f.vintage, f.drink_by, now(), id).run();
  await log(env, user, 'edit', f.name, areaName);
  return json({ ok: true });
}

export async function changeQuantity(request, env, user, id) {
  const body = await readJson(request);
  const delta = integer(body.delta, 'Change', { min: -1000, max: 1000 });
  const item = await getItem(env, id);
  // Relative, atomic update so quick taps from two phones don't overwrite each other.
  const row = await env.DB.prepare(
    `UPDATE items SET quantity = MIN(99999, MAX(0, quantity + ?)), updated_at = ? WHERE id = ? RETURNING quantity`,
  ).bind(delta, now(), id).first();
  await log(env, user, 'qty', item.name, item.area_name, delta);
  return json({ quantity: row.quantity });
}

export async function deleteItem(env, user, id) {
  const item = await getItem(env, id);
  await env.DB.prepare('DELETE FROM items WHERE id = ?').bind(id).run();
  await dropPhoto(env, item.photo);
  await log(env, user, 'delete', item.name, item.area_name, -item.quantity);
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
export async function putPhoto(request, env, kind, id) {
  const table = kind === 'areas' ? 'areas' : 'items';
  const row = kind === 'areas' ? await getArea(env, id) : await getItem(env, id);
  const buf = await readJpeg(request);
  const key = randomId(24) + '.jpg'; // new key each time, so browsers can cache forever
  await env.PHOTOS.put(key, buf, { httpMetadata: { contentType: 'image/jpeg' } });
  await env.DB.prepare(`UPDATE ${table} SET photo = ?, updated_at = ? WHERE id = ?`).bind(key, now(), id).run();
  await dropPhoto(env, row.photo);
  return json({ photo: key });
}

export async function removePhoto(env, kind, id) {
  const table = kind === 'areas' ? 'areas' : 'items';
  const row = kind === 'areas' ? await getArea(env, id) : await getItem(env, id);
  await env.DB.prepare(`UPDATE ${table} SET photo = NULL, updated_at = ? WHERE id = ?`).bind(now(), id).run();
  await dropPhoto(env, row.photo);
  return json({ ok: true });
}

export async function servePhoto(env, key) {
  if (!/^[a-z0-9]{24}\.jpg$/.test(key)) throw new HttpError(404, 'Not found');
  const obj = await env.PHOTOS.get(key);
  if (!obj) throw new HttpError(404, 'Not found');
  return new Response(obj.body, {
    headers: {
      'content-type': 'image/jpeg',
      'cache-control': 'private, max-age=31536000, immutable',
      'content-length': String(obj.size),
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
export async function search(env, url) {
  const q = (url.searchParams.get('q') || '').slice(0, 100);
  let words = q.toLowerCase().split(/[\s,]+/).filter(Boolean);
  const meaningful = words.filter((w) => !STOP.has(w));
  words = [...new Set(meaningful.length ? meaningful : words)].slice(0, 5);
  if (!words.length) return json({ items: [], areas: [], total: 0 });

  const itemCols = ['i.name', 'i.category', 'i.detail', 'i.notes', 'i.tags', 'i.vintage', 'a.name', 'a.location'];
  const areaCols = ['a.name', 'a.location', 'a.notes'];
  const likes = (w, cols) => {
    const ors = [];
    const binds = [];
    for (const v of variants(w)) for (const c of cols) { ors.push(`${c} LIKE ? ESCAPE '\\'`); binds.push(`%${likeEscape(v)}%`); }
    return { sql: `(${ors.join(' OR ')})`, binds };
  };
  const anyWord = (cols) => {
    const parts = words.map((w) => likes(w, cols));
    return { where: parts.map((x) => x.sql).join(' OR '), binds: parts.flatMap((x) => x.binds) };
  };
  const allWords = (cols) => {
    const parts = words.map((w) => likes(w, cols));
    return { where: parts.map((x) => x.sql).join(' AND '), binds: parts.flatMap((x) => x.binds) };
  };

  const it = anyWord(itemCols);
  const ar = allWords(areaCols);
  const [items, areas] = await Promise.all([
    env.DB.prepare(
      `SELECT i.id, i.name, i.category, i.detail, i.quantity, i.notes, i.tags, i.vintage, i.drink_by, i.photo,
              a.id AS area_id, a.name AS area_name, a.location AS area_location
       FROM items i JOIN areas a ON a.id = i.area_id
       WHERE ${it.where}
       LIMIT 400`,
    ).bind(...it.binds).all(),
    env.DB.prepare(
      `SELECT a.id, a.name, a.location FROM areas a WHERE ${ar.where} ORDER BY a.name COLLATE NOCASE LIMIT 20`,
    ).bind(...ar.binds).all(),
  ]);

  const wordVariants = words.map(variants);
  const rows = items.results.map((r) => {
    const hay = [r.name, r.category, r.detail, r.notes, r.tags.replace(/,/g, ' '), r.vintage, r.area_name, r.area_location]
      .join(' ').toLowerCase();
    const score = wordVariants.filter((vs) => vs.some((v) => hay.includes(v))).length;
    return { ...r, score };
  });
  rows.sort((a, b) => b.score - a.score || a.category.localeCompare(b.category) || a.name.localeCompare(b.name));
  return json({ items: rows.slice(0, 300), areas: areas.results, total: words.length });
}

export async function tags(env) {
  const { results } = await env.DB.prepare("SELECT tags FROM items WHERE tags <> ''").all();
  const counts = new Map();
  for (const r of results) for (const t of r.tags.split(',')) counts.set(t, (counts.get(t) || 0) + 1);
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 40).map((e) => e[0]);
  return json({ tags: top });
}

export async function categories(env) {
  const { results } = await env.DB.prepare(
    `SELECT category FROM items WHERE category <> '' GROUP BY category COLLATE NOCASE ORDER BY category COLLATE NOCASE LIMIT 200`,
  ).all();
  return json({ categories: results.map((r) => r.category) });
}

export async function activity(env) {
  const { results } = await env.DB.prepare(
    'SELECT at, user_name, action, item_name, area_name, delta FROM activity ORDER BY id DESC LIMIT 60',
  ).all();
  return json({ activity: results });
}
