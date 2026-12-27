// Turns a short spoken clip into text with Cloudflare Workers AI (Whisper).
// Free plan: a daily allowance (about 200 minutes of speech); past it, requests fail rather than bill.
import { HttpError, json, text } from './util.js';
import { isLimited, countAttempt, WINDOW } from './auth.js';
import { requireSite } from './sites.js';

const MODEL = '@cf/openai/whisper-large-v3-turbo';
const MAX_B64 = 500 * 1024; // a 10 second 16 kHz WAV is about 430 KB
const PER_WINDOW = 300;     // clips per person per 15 minutes

export async function transcribe(request, env, user) {
  if (!(request.headers.get('content-type') || '').includes('application/json')) throw new HttpError(415, 'Expected JSON');
  const raw = await request.text();
  if (raw.length > MAX_B64 + 200) throw new HttpError(413, 'That recording is too long');
  let body;
  try { body = JSON.parse(raw); } catch { throw new HttpError(400, 'Invalid JSON'); }
  const audio = body?.audio;
  // "UklGR" is base64 for "RIFF", the start of a WAV file.
  if (typeof audio !== 'string' || !audio.startsWith('UklGR') || !/^[A-Za-z0-9+/]+={0,2}$/.test(audio)) {
    throw new HttpError(400, 'Not a recording');
  }
  // Inside an area (commands) or on the home page (finding things in a site).
  const areaId = text(body.area_id, 'Area', { max: 20 });
  let siteId = text(body.site_id, 'Site', { max: 20 });
  if (areaId) {
    const area = await env.DB.prepare('SELECT site_id FROM areas WHERE id = ?').bind(areaId).first();
    if (!area) throw new HttpError(404, 'Area not found');
    await requireSite(env, user, area.site_id, { write: true, missing: 'Area not found' });
  } else await requireSite(env, user, siteId);

  const key = `voice:${user.id}`;
  if (await isLimited(env, key, PER_WINDOW)) throw new HttpError(429, 'Too many voice commands. Wait a few minutes, or type.');
  await countAttempt(env, key, WINDOW);
  if (!env.AI) throw new HttpError(503, 'Voice is not set up on this server. Type commands instead.');

  // The names in this box help it spell unusual ones (wine names especially).
  const { results } = await (areaId
    ? env.DB.prepare('SELECT name FROM items WHERE area_id = ? ORDER BY updated_at DESC LIMIT 30').bind(areaId)
    : env.DB.prepare('SELECT i.name FROM items i JOIN areas a ON a.id = i.area_id WHERE a.site_id = ? ORDER BY i.updated_at DESC LIMIT 40').bind(siteId)).all();
  try {
    const out = await env.AI.run(MODEL, {
      audio,
      language: 'en',
      vad_filter: true,
      condition_on_previous_text: false,
      ...(results.length ? { initial_prompt: results.map((r) => r.name).join(', ').slice(0, 600) } : {}),
    });
    return json({ text: String(out?.text || '').trim().slice(0, 300) });
  } catch (e) {
    console.error('transcribe failed', e?.message || e);
    throw new HttpError(503, 'Voice is unavailable just now (or today’s free allowance is used up). Type commands instead.');
  }
}
