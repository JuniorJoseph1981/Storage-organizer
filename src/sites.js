// Sites (houses, offices...), membership and access checks.
// Rule: every read or write of inventory data goes through requireSite(); non-members get a plain 404.
import { HttpError, now, json, readJson, text, randomId, normCode, toB64Url } from './util.js';
import { isLimited, countAttempt, clientIp, WINDOW } from './auth.js';
import { sha256Hex } from './util.js';
import { frameOrigins } from './extras.js';

const SITE_ID_RE = /^[a-z0-9]{4,20}$/;

// 'admin' | 'member' | 'display' (wall display key) | null (no access)
export async function roleIn(env, user, siteId) {
  if (user.kiosk) return user.siteId === siteId ? 'display' : null;
  const r = await env.DB.prepare('SELECT role FROM memberships WHERE site_id = ? AND user_id = ?').bind(siteId, user.id).first();
  return r ? r.role : null;
}

// write: members and admins only (the display may only read and change quantities). admin: site admins only.
export async function requireSite(env, user, siteId, { write = false, admin = false, missing = 'Site not found' } = {}) {
  if (typeof siteId !== 'string' || !SITE_ID_RE.test(siteId)) throw new HttpError(404, missing);
  const role = await roleIn(env, user, siteId);
  if (!role) throw new HttpError(404, missing);
  if (admin && role !== 'admin') throw new HttpError(403, 'Only site admins can do that');
  if (write && role === 'display') throw new HttpError(403, 'The display cannot change this');
  return role;
}

export async function listSites(env, user) {
  if (user.kiosk) {
    const s = await env.DB.prepare('SELECT id, name FROM sites WHERE id = ?').bind(user.siteId).first();
    return json({ sites: s ? [{ ...s, role: 'display' }] : [], canCreate: false });
  }
  const { results } = await env.DB.prepare(
    `SELECT s.id, s.name, m.role FROM memberships m JOIN sites s ON s.id = m.site_id
     WHERE m.user_id = ? ORDER BY s.name COLLATE NOCASE`,
  ).bind(user.id).all();
  return json({ sites: results, canCreate: !!user.can_create_sites });
}

export async function createSite(request, env, user) {
  if (!user.can_create_sites) {
    throw new HttpError(403, 'Your account can’t create sites. Ask a site admin, or join one with its code.');
  }
  const name = text((await readJson(request)).name, 'Name', { max: 60, required: true });
  const id = randomId(8);
  const t = now();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO sites (id, name, join_code, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(id, name, randomId(12), user.id, t),
    env.DB.prepare('INSERT INTO memberships (site_id, user_id, role, created_at) VALUES (?, ?, ?, ?)').bind(id, user.id, 'admin', t),
  ]);
  return json({ id }, 201);
}

// Join an existing site with its code (the person already has an account).
export async function joinSite(request, env, user) {
  const code = normCode((await readJson(request)).code);
  const keys = [[`joinsite:user:${user.id}`, 10], [`joinsite:ip:${clientIp(request)}`, 20]];
  for (const [k, max] of keys) {
    if (await isLimited(env, k, max)) throw new HttpError(429, 'Too many attempts. Please wait 15 minutes and try again.');
  }
  const site = code.length >= 8 ? await env.DB.prepare('SELECT id, name FROM sites WHERE join_code = ?').bind(code).first() : null;
  if (!site) {
    await Promise.all(keys.map(([k]) => countAttempt(env, k, WINDOW)));
    throw new HttpError(403, 'That site code is not right');
  }
  await env.DB.prepare('INSERT OR IGNORE INTO memberships (site_id, user_id, role, created_at) VALUES (?, ?, ?, ?)')
    .bind(site.id, user.id, 'member', now()).run();
  return json({ id: site.id, name: site.name });
}

// Whether a site shows the wine & drinks fields: its own setting, else guessed from its name.
export async function isDrinksSite(env, siteId, name) {
  const row = await env.DB.prepare('SELECT drinks FROM site_settings WHERE site_id = ?').bind(siteId).first();
  return row ? !!row.drinks : /\b(wine|wines|bar|cellar|drinks?|champagne)\b/i.test(name || '');
}

export async function setDrinks(request, env, user, id) {
  await requireSite(env, user, id, { admin: true });
  const { on } = await readJson(request);
  if (typeof on !== 'boolean') throw new HttpError(400, 'Unknown action');
  await env.DB.prepare('INSERT INTO site_settings (site_id, drinks) VALUES (?, ?) ON CONFLICT(site_id) DO UPDATE SET drinks = excluded.drinks')
    .bind(id, on ? 1 : 0).run();
  return json({ drinks: on });
}

export async function showSite(env, user, id) {
  const role = await requireSite(env, user, id);
  const site = await env.DB.prepare('SELECT id, name, join_code, kiosk_key FROM sites WHERE id = ?').bind(id).first();
  const { results } = await env.DB.prepare(
    `SELECT u.id, u.name, u.email, m.role FROM memberships m JOIN users u ON u.id = m.user_id
     WHERE m.site_id = ? ORDER BY m.role, u.name COLLATE NOCASE`,
  ).bind(id).all();
  const out = {
    invites: [],
    id, name: site.name, role,
    drinks: await isDrinksSite(env, id, site.name),
    members: results.map((m) => ({ id: m.id, name: m.name, role: m.role, you: m.id === user.id, email: role === 'admin' ? m.email : undefined })),
  };
  if (role === 'admin') {
    out.frames = await frameOrigins(env, id);
    out.join_code = site.join_code;
    out.kiosk_key = site.kiosk_key;
    const inv = await env.DB.prepare('SELECT email, role, created_at FROM invites WHERE site_id = ? AND created_at > ? ORDER BY created_at DESC')
      .bind(id, now() - 14 * 86400).all();
    out.invites = inv.results;
  }
  return json(out);
}

// Invite by email: an existing account is added straight away; otherwise the address is held for 14 days
// and the person can register with just that email (no code). There is no email verification, so only
// invite addresses you trust people to claim promptly.
export async function inviteMember(request, env, user, id) {
  await requireSite(env, user, id, { admin: true });
  const body = await readJson(request);
  const email = text(body.email, 'Email', { max: 254, required: true }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, 'Enter a valid email address');
  const role = body.role === 'admin' ? 'admin' : 'member';
  const existing = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
  if (existing) {
    await env.DB.prepare('INSERT OR IGNORE INTO memberships (site_id, user_id, role, created_at) VALUES (?, ?, ?, ?)')
      .bind(id, existing.id, role, now()).run();
    return json({ added: true });
  }
  await env.DB.prepare('INSERT OR REPLACE INTO invites (site_id, email, role, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(id, email, role, user.id, now()).run();
  return json({ added: false });
}

export async function cancelInvite(env, user, id, email) {
  await requireSite(env, user, id, { admin: true });
  await env.DB.prepare('DELETE FROM invites WHERE site_id = ? AND email = ?').bind(id, email.toLowerCase()).run();
  return json({ ok: true });
}

export async function renameSite(request, env, user, id) {
  await requireSite(env, user, id, { admin: true });
  const name = text((await readJson(request)).name, 'Name', { max: 60, required: true });
  await env.DB.prepare('UPDATE sites SET name = ? WHERE id = ?').bind(name, id).run();
  return json({ ok: true });
}

export async function joinCodeAction(request, env, user, id) {
  await requireSite(env, user, id, { admin: true });
  const { action } = await readJson(request);
  if (action !== 'new' && action !== 'close') throw new HttpError(400, 'Unknown action');
  const code = action === 'new' ? randomId(12) : null;
  await env.DB.prepare('UPDATE sites SET join_code = ? WHERE id = ?').bind(code, id).run();
  return json({ join_code: code });
}

export async function kioskAction(request, env, user, id) {
  await requireSite(env, user, id, { admin: true });
  const { action } = await readJson(request);
  if (action !== 'new' && action !== 'off') throw new HttpError(400, 'Unknown action');
  const key = action === 'new' ? toB64Url(crypto.getRandomValues(new Uint8Array(24))) : null; // 32 URL-safe characters
  await env.DB.prepare('UPDATE sites SET kiosk_key = ? WHERE id = ?').bind(key, id).run();
  return json({ kiosk_key: key });
}

async function adminCount(env, siteId) {
  return (await env.DB.prepare("SELECT COUNT(*) AS n FROM memberships WHERE site_id = ? AND role = 'admin'").bind(siteId).first()).n;
}

export async function setMemberRole(request, env, user, id, uid) {
  await requireSite(env, user, id, { admin: true });
  const { role } = await readJson(request);
  if (role !== 'admin' && role !== 'member') throw new HttpError(400, 'Role must be admin or member');
  const m = await env.DB.prepare('SELECT role FROM memberships WHERE site_id = ? AND user_id = ?').bind(id, uid).first();
  if (!m) throw new HttpError(404, 'Member not found');
  if (m.role === 'admin' && role === 'member' && (await adminCount(env, id)) <= 1) {
    throw new HttpError(409, 'A site needs at least one admin. Make someone else an admin first.');
  }
  await env.DB.prepare('UPDATE memberships SET role = ? WHERE site_id = ? AND user_id = ?').bind(role, id, uid).run();
  return json({ ok: true });
}

// A one-time password reset code for a member. An admin may only do this for someone whose sites they
// all administer, and never for an owner account, so it can't be used to take over other sites.
export async function makeResetCode(env, user, id, uid) {
  await requireSite(env, user, id, { admin: true });
  const target = await env.DB.prepare('SELECT u.can_create_sites FROM users u JOIN memberships m ON m.user_id = u.id WHERE u.id = ? AND m.site_id = ?')
    .bind(uid, id).first();
  if (!target) throw new HttpError(404, 'Member not found');
  const { n } = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM memberships t WHERE t.user_id = ?
     AND NOT EXISTS (SELECT 1 FROM memberships me WHERE me.site_id = t.site_id AND me.user_id = ? AND me.role = 'admin')`,
  ).bind(uid, user.id).first();
  if (target.can_create_sites || n > 0) {
    throw new HttpError(403, 'You can’t reset this person’s password. An owner can use the owner code on the “Forgot password” screen.');
  }
  const code = randomId(12);
  await env.DB.prepare(
    'INSERT INTO reset_codes (user_id, code_hash, expires_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at',
  ).bind(uid, await sha256Hex(code), now() + 86400).run();
  return json({ code });
}

// An admin removes someone, or anyone leaves themselves.
export async function removeMember(env, user, id, uid) {
  const role = await requireSite(env, user, id, { admin: user.id !== uid });
  if (role === 'display') throw new HttpError(403, 'The display cannot do that');
  const m = await env.DB.prepare('SELECT role FROM memberships WHERE site_id = ? AND user_id = ?').bind(id, uid).first();
  if (!m) throw new HttpError(404, 'Member not found');
  if (m.role === 'admin' && (await adminCount(env, id)) <= 1) {
    throw new HttpError(409, 'The last admin can’t leave. Make someone else an admin, or delete the site.');
  }
  await env.DB.prepare('DELETE FROM memberships WHERE site_id = ? AND user_id = ?').bind(id, uid).run();
  return json({ ok: true });
}

export async function deleteSite(request, env, user, id) {
  await requireSite(env, user, id, { admin: true });
  const site = await env.DB.prepare('SELECT name FROM sites WHERE id = ?').bind(id).first();
  const body = await readJson(request);
  if (body.confirm !== site.name) throw new HttpError(400, 'Type the site name exactly to confirm');
  const { results } = await env.DB.prepare(
    `SELECT photo FROM areas WHERE site_id = ? AND photo IS NOT NULL
     UNION ALL SELECT i.photo FROM items i JOIN areas a ON a.id = i.area_id WHERE a.site_id = ? AND i.photo IS NOT NULL`,
  ).bind(id, id).all();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM items WHERE area_id IN (SELECT id FROM areas WHERE site_id = ?)').bind(id),
    env.DB.prepare('DELETE FROM areas WHERE site_id = ?').bind(id),
    env.DB.prepare('DELETE FROM activity WHERE site_id = ?').bind(id),
    env.DB.prepare('DELETE FROM memberships WHERE site_id = ?').bind(id),
    env.DB.prepare('DELETE FROM invites WHERE site_id = ?').bind(id),
    env.DB.prepare('DELETE FROM site_settings WHERE site_id = ?').bind(id),
    env.DB.prepare('DELETE FROM site_frames WHERE site_id = ?').bind(id),
    env.DB.prepare('DELETE FROM drink_log WHERE site_id = ?').bind(id),
    env.DB.prepare('DELETE FROM sites WHERE id = ?').bind(id),
  ]);
  const keys = results.map((r) => r.photo);
  for (let i = 0; i < keys.length; i += 40) await Promise.all(keys.slice(i, i + 40).map((k) => env.PHOTOS.delete(k)));
  return json({ ok: true });
}
