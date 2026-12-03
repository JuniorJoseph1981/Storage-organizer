// Accounts, sessions and rate limiting.
import { HttpError, now, json, readJson, text, safeEqual, sha256Hex, toB64, fromB64, toB64Url } from './util.js';

// Cloudflare Workers caps PBKDF2 at 100,000 iterations.
const PBKDF2_ITERATIONS = 100000;
const SESSION_DAYS = 60;
const COOKIE = 'session';

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return toB64(bits);
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { hash: await pbkdf2(password, salt, PBKDF2_ITERATIONS), salt: toB64(salt), iter: PBKDF2_ITERATIONS };
}

// ---- rate limiting (fixed window, stored in D1) ----------------------------
// Returns true when the caller is currently blocked. Does not count the attempt.
async function isLimited(env, key, max) {
  const row = await env.DB.prepare('SELECT count, reset_at FROM rate_limits WHERE key = ?').bind(key).first();
  return !!row && row.reset_at > now() && row.count >= max;
}
async function countAttempt(env, key, windowSec) {
  const t = now();
  await env.DB.prepare(
    `INSERT INTO rate_limits (key, count, reset_at) VALUES (?, 1, ?)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN reset_at <= ? THEN 1 ELSE count + 1 END,
       reset_at = CASE WHEN reset_at <= ? THEN ? ELSE reset_at END`,
  ).bind(key, t + windowSec, t, t, t + windowSec).run();
}

const WINDOW = 15 * 60;
function clientIp(request) {
  return request.headers.get('cf-connecting-ip') || 'local';
}
async function guard(env, request, scope, email) {
  const ip = clientIp(request);
  const keys = [
    [`${scope}:ip:${ip}`, 20],
    [`${scope}:acct:${ip}:${email}`, 5],
  ];
  for (const [k, max] of keys) {
    if (await isLimited(env, k, max)) throw new HttpError(429, 'Too many attempts. Please wait 15 minutes and try again.');
  }
  return keys.map(([k]) => k);
}

// ---- sessions ---------------------------------------------------------------
function cookieHeader(request, value, maxAge) {
  const host = new URL(request.url).hostname;
  const local = host === 'localhost' || host === '127.0.0.1';
  // Lax (not Strict) so a QR code scanned from another app still arrives logged in.
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${local ? '' : '; Secure'}`;
}

function readCookie(request, name) {
  const header = request.headers.get('cookie') || '';
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

async function startSession(env, request, userId, body) {
  const token = toB64Url(crypto.getRandomValues(new Uint8Array(32)));
  const t = now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(t),
    env.DB.prepare('DELETE FROM rate_limits WHERE reset_at < ?').bind(t),
    env.DB.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .bind(await sha256Hex(token), userId, t, t + SESSION_DAYS * 86400),
  ]);
  return json(body, 200, { 'set-cookie': cookieHeader(request, token, SESSION_DAYS * 86400) });
}

// Returns { id, email, name } or null.
export async function currentUser(env, request) {
  const token = readCookie(request, COOKIE);
  if (!token || token.length > 100) return null;
  const row = await env.DB.prepare(
    `SELECT u.id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ?`,
  ).bind(await sha256Hex(token), now()).first();
  return row || null;
}

// ---- kiosk (wall display) --------------------------------------------------------
// Optional. A long secret (KIOSK_KEY) lets a dashboard iframe browse, search and change quantities
// without a login cookie. worker.js restricts what it may do. Wrong guesses are rate-limited.
export async function kioskUser(env, request, provided) {
  const secret = (env.KIOSK_KEY || '').trim();
  if (secret.length < 24 || !provided || provided.length > 200) return null;
  const key = `kiosk:ip:${clientIp(request)}`;
  if (await isLimited(env, key, 20)) throw new HttpError(429, 'Too many attempts. Please wait 15 minutes and try again.');
  if (await safeEqual(provided, secret)) return { id: null, email: '', name: 'Wine fridge display', kiosk: true };
  await countAttempt(env, key, WINDOW);
  return null;
}

// ---- handlers -----------------------------------------------------------------
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function register(request, env) {
  const body = await readJson(request);
  const email = text(body.email, 'Email', { max: 254, required: true }).toLowerCase();
  const name = text(body.name, 'Name', { max: 60, required: true });
  const password = typeof body.password === 'string' ? body.password : '';
  const joinCode = typeof body.joinCode === 'string' ? body.joinCode : '';
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address');
  if (password.length < 8 || password.length > 200) throw new HttpError(400, 'Password must be 8 to 200 characters');

  const keys = await guard(env, request, 'register', email);
  if (!env.JOIN_CODE) throw new HttpError(500, 'JOIN_CODE secret is not set on the server');
  if (!(await safeEqual(joinCode.trim(), env.JOIN_CODE.trim()))) {
    await Promise.all(keys.map((k) => countAttempt(env, k, WINDOW)));
    throw new HttpError(403, 'That family join code is not right');
  }
  const exists = await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first();
  if (exists) throw new HttpError(409, 'An account with that email already exists');

  const { hash, salt, iter } = await hashPassword(password);
  const res = await env.DB.prepare(
    'INSERT INTO users (email, name, pw_hash, pw_salt, pw_iter, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).bind(email, name, hash, salt, iter, now()).run();
  return startSession(env, request, res.meta.last_row_id, { ok: true, user: { email, name } });
}

export async function login(request, env) {
  const body = await readJson(request);
  const email = text(body.email, 'Email', { max: 254 }).toLowerCase();
  const password = typeof body.password === 'string' ? body.password : '';
  if (!email || !password || password.length > 200) throw new HttpError(400, 'Enter your email and password');

  const keys = await guard(env, request, 'login', email);
  const user = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
  // Always run PBKDF2 (even for unknown emails) so timing doesn't reveal which emails exist.
  const salt = user ? fromB64(user.pw_salt) : new Uint8Array(16);
  const computed = await pbkdf2(password, salt, user ? user.pw_iter : PBKDF2_ITERATIONS);
  const ok = user && (await safeEqual(computed, user.pw_hash));
  if (!ok) {
    await Promise.all(keys.map((k) => countAttempt(env, k, WINDOW)));
    throw new HttpError(401, 'Wrong email or password');
  }
  await env.DB.prepare('DELETE FROM rate_limits WHERE key = ?').bind(keys[1]).run();
  return startSession(env, request, user.id, { ok: true, user: { email: user.email, name: user.name } });
}

export async function logout(request, env) {
  const token = readCookie(request, COOKIE);
  if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
  return json({ ok: true }, 200, { 'set-cookie': cookieHeader(request, '', 0) });
}
