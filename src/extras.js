// Lending, bottle history, the home page overview, CSV export and who may frame the wall display.
import { HttpError, now, json, readJson, text, integer } from './util.js';
import { requireSite } from './sites.js';

async function itemFor(env, user, id) {
  const item = await env.DB.prepare(
    `SELECT i.id, i.name, i.vintage, i.quantity, a.name AS area_name, a.site_id
     FROM items i JOIN areas a ON a.id = i.area_id WHERE i.id = ?`,
  ).bind(id).first();
  if (!item) throw new HttpError(404, 'Item not found');
  await requireSite(env, user, item.site_id, { write: true, missing: 'Item not found' });
  return item;
}

const activity = (env, user, siteId, action, itemName, areaName) => env.DB.prepare(
  'INSERT INTO activity (at, user_id, user_name, action, item_name, area_name, site_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
).bind(now(), user.id, user.name, action, itemName, areaName, siteId).run();

// ---- lending --------------------------------------------------------------------
export async function lend(request, env, user, id) {
  const item = await itemFor(env, user, id);
  const borrower = text((await readJson(request)).borrower, 'Who has it', { max: 60, required: true });
  await env.DB.prepare(
    'INSERT INTO loans (item_id, borrower, since) VALUES (?, ?, ?) ON CONFLICT(item_id) DO UPDATE SET borrower = excluded.borrower, since = excluded.since',
  ).bind(id, borrower, now()).run();
  await activity(env, user, item.site_id, 'lend', item.name, item.area_name);
  return json({ ok: true });
}

export async function giveBack(env, user, id) {
  const item = await itemFor(env, user, id);
  await env.DB.prepare('DELETE FROM loans WHERE item_id = ?').bind(id).run();
  await activity(env, user, item.site_id, 'back', item.name, item.area_name);
  return json({ ok: true });
}

// ---- bottle history ---------------------------------------------------------------
const rating = (v) => (v === undefined || v === null || v === '' ? null : integer(v, 'Rating', { min: 1, max: 5 }));

export async function openOne(request, env, user, id) {
  const item = await itemFor(env, user, id);
  const body = await readJson(request);
  const stars = rating(body.rating);
  const note = text(body.note, 'Note', { max: 300 });
  const row = await env.DB.prepare('UPDATE items SET quantity = quantity - 1, updated_at = ? WHERE id = ? AND quantity > 0 RETURNING quantity')
    .bind(now(), id).first();
  if (!row) throw new HttpError(409, 'There are none left');
  await env.DB.prepare('INSERT INTO drink_log (site_id, item_name, vintage, area_name, user_name, at, rating, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(item.site_id, item.name, item.vintage, item.area_name, user.name, now(), stars, note).run();
  await activity(env, user, item.site_id, 'open', item.name, item.area_name);
  return json({ quantity: row.quantity });
}

export async function rateDrink(request, env, user, id) {
  const row = await env.DB.prepare('SELECT site_id FROM drink_log WHERE id = ?').bind(id).first();
  if (!row) throw new HttpError(404, 'Not found');
  await requireSite(env, user, row.site_id, { write: true, missing: 'Not found' });
  const body = await readJson(request);
  await env.DB.prepare('UPDATE drink_log SET rating = ?, note = ? WHERE id = ?')
    .bind(rating(body.rating), text(body.note, 'Note', { max: 300 }), id).run();
  return json({ ok: true });
}

// ---- home page overview -------------------------------------------------------------
export async function overview(env, user, url) {
  const site = url.searchParams.get('site');
  await requireSite(env, user, site);
  const from = 'FROM items i JOIN areas a ON a.id = i.area_id';
  const cols = 'i.id, i.name, i.vintage, i.quantity, a.id AS area_id, a.name AS area_name';
  const [low, borrowed, soon, opened] = await env.DB.batch([
    env.DB.prepare(`SELECT ${cols}, m.min ${from} JOIN item_mins m ON m.item_id = i.id WHERE a.site_id = ? AND i.quantity < m.min ORDER BY i.name LIMIT 100`).bind(site),
    env.DB.prepare(`SELECT ${cols}, l.borrower, l.since ${from} JOIN loans l ON l.item_id = i.id WHERE a.site_id = ? ORDER BY l.since LIMIT 100`).bind(site),
    // Wine: drink-by year this year or next. Food: use-by date within 14 days.
    env.DB.prepare(`SELECT ${cols}, COALESCE(d.use_by, i.drink_by) AS by_when ${from} LEFT JOIN item_dates d ON d.item_id = i.id
       WHERE a.site_id = ? AND i.quantity > 0 AND (d.use_by <= ? OR (d.use_by IS NULL AND i.drink_by <= ?))
       ORDER BY CAST(by_when AS TEXT), i.name LIMIT 100`)
      .bind(site, new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10), new Date().getUTCFullYear() + 1),
    env.DB.prepare('SELECT id, item_name, vintage, user_name, at, rating, note FROM drink_log WHERE site_id = ? ORDER BY at DESC, id DESC LIMIT 20').bind(site),
  ]);
  return json({ low: low.results, borrowed: borrowed.results, soon: soon.results, opened: opened.results });
}

// ---- export -----------------------------------------------------------------------
// Spreadsheet programs run cells that start with = + - @ as formulas, so those get a leading quote.
const cell = (v) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
};

export async function exportCsv(env, user, url) {
  const site = url.searchParams.get('site');
  if (site !== 'all') await requireSite(env, user, site);
  const scope = site === 'all' ? 'a.site_id IN (SELECT site_id FROM memberships WHERE user_id = ?)' : 'a.site_id = ?';
  const { results } = await env.DB.prepare(
    `SELECT s.name AS site, a.name AS area, a.location, h.shelf, i.name, i.category, i.detail, i.quantity, m.min,
            i.vintage, i.tags, i.drink_by, d.use_by, l.borrower, i.notes
     FROM areas a JOIN sites s ON s.id = a.site_id
     LEFT JOIN items i ON i.area_id = a.id
     LEFT JOIN item_shelves h ON h.item_id = i.id
     LEFT JOIN item_mins m ON m.item_id = i.id
     LEFT JOIN loans l ON l.item_id = i.id
     LEFT JOIN item_dates d ON d.item_id = i.id
     WHERE ${scope} ORDER BY s.name, a.name, h.shelf, i.name`,
  ).bind(site === 'all' ? user.id : site).all();
  const head = ['Site', 'Area', 'Location', 'Shelf', 'Item', 'Category', 'Detail', 'Quantity', 'Minimum', 'Vintage', 'Flavours', 'Drink by', 'Use by', 'Borrowed by', 'Notes'];
  const rows = results.map((r) => [r.site, r.area, r.location, r.shelf === 0 ? 'On top' : r.shelf, r.name, r.category, r.detail, r.quantity, r.min,
    r.vintage, r.tags, r.drink_by, r.use_by, r.borrower, r.notes]);
  const csv = '\ufeff' + [head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
  return new Response(csv, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="storage-${new Date().toISOString().slice(0, 10)}.csv"`,
      'cache-control': 'no-store',
    },
  });
}

// ---- which pages may show a site's wall display inside themselves (e.g. Home Assistant) ----
export async function frameOrigins(env, siteId) {
  const row = await env.DB.prepare('SELECT origins FROM site_frames WHERE site_id = ?').bind(siteId).first();
  return row ? row.origins : '';
}

export async function setFrames(request, env, user, id) {
  await requireSite(env, user, id, { admin: true });
  const raw = text((await readJson(request)).addresses, 'Address', { max: 400 });
  const origins = [];
  for (const part of raw.split(/[\s,]+/).filter(Boolean)) {
    let u;
    try { u = new URL(part); } catch { u = null; }
    if (!u || !/^https?:$/.test(u.protocol) || !/^https?:\/\/[a-z0-9.\-:[\]]+$/i.test(u.origin)) {
      throw new HttpError(400, `“${part}” is not an address like http://192.168.1.50:8123`);
    }
    if (!origins.includes(u.origin)) origins.push(u.origin);
  }
  if (origins.length > 4) throw new HttpError(400, 'Use at most 4 addresses');
  const value = origins.join(' ');
  await (value
    ? env.DB.prepare('INSERT INTO site_frames (site_id, origins) VALUES (?, ?) ON CONFLICT(site_id) DO UPDATE SET origins = excluded.origins').bind(id, value)
    : env.DB.prepare('DELETE FROM site_frames WHERE site_id = ?').bind(id)).run();
  return json({ addresses: value });
}
