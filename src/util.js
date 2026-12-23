// Small helpers shared by the Worker modules.

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const now = () => Math.floor(Date.now() / 1000);

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

// Read a JSON object body (max 32 KB).
export async function readJson(request) {
  const type = request.headers.get('content-type') || '';
  if (!type.includes('application/json')) throw new HttpError(415, 'Expected JSON');
  const text = await request.text();
  if (text.length > 32 * 1024) throw new HttpError(413, 'Request too large');
  try {
    const data = JSON.parse(text);
    if (data === null || typeof data !== 'object' || Array.isArray(data)) throw 0;
    return data;
  } catch {
    throw new HttpError(400, 'Invalid JSON');
  }
}

// Validate a text field: trims, collapses nothing inside, enforces length.
export function text(value, label, { max, required = false } = {}) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') throw new HttpError(400, `${label} must be text`);
  const v = value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (required && !v) throw new HttpError(400, `${label} is required`);
  if (v.length > max) throw new HttpError(400, `${label} must be at most ${max} characters`);
  return v;
}

export function integer(value, label, { min, max }) {
  if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) value = Number(value);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new HttpError(400, `${label} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

// No look-alike characters (0/o, 1/l/i) so ids are easy to read if typed.
const ID_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export function randomId(len = 8) {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  let out = '';
  for (const b of bytes) out += ID_ALPHABET[b % ID_ALPHABET.length];
  return out;
}

export const toB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
export const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const toB64Url = (buf) => toB64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export async function sha256Hex(str) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Constant-time string comparison (hash both sides first so lengths match).
export async function safeEqual(a, b) {
  const [x, y] = await Promise.all([sha256Hex(String(a)), sha256Hex(String(b))]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

// Join codes: ignore case, dashes and spaces.
export const normCode = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Escape % _ \ for use inside LIKE ... ESCAPE '\'
export const likeEscape = (s) => s.replace(/[\\%_]/g, (c) => '\\' + c);
