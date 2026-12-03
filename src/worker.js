// Storage Organizer: one Worker serves the API, the photos and the front-end.
import { HttpError, json } from './util.js';
import { currentUser, register, login, logout } from './auth.js';
import * as api from './api.js';

const PAGES = { '/': '/home.html', '/print': '/print.html' };
// Reachable without logging in (the login page and what it needs to render).
const PUBLIC_STATIC = new Set(['/static/app.css', '/static/login.js', '/static/common.js', '/static/icon.svg', '/static/logo.png']);

const SECURITY_HEADERS = {
  'content-security-policy':
    "default-src 'self'; img-src 'self' blob: data:; style-src 'self'; script-src 'self'; " +
    "connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  'x-frame-options': 'DENY',
};

function safeNext(value) {
  return typeof value === 'string' && /^\/(?![/\\])/.test(value) && value.length < 300 ? value : '/';
}

async function asset(env, request, path, cache) {
  const res = await env.ASSETS.fetch(new Request(new URL(path, request.url), { method: 'GET' }));
  if (res.status !== 200) throw new HttpError(404, 'Not found');
  const out = new Response(res.body, res);
  out.headers.set('cache-control', cache);
  return out;
}

async function route(request, env) {
  const url = new URL(request.url);
  const { pathname } = url;
  const method = request.method;

  // CSRF defence in depth (cookie is SameSite=Lax too): refuse cross-origin writes.
  if (method !== 'GET' && method !== 'HEAD') {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) throw new HttpError(403, 'Cross-origin request refused');
  }

  // ---- public routes ----
  if (method === 'POST' && pathname === '/api/login') return login(request, env);
  if (method === 'POST' && pathname === '/api/register') return register(request, env);
  if (method === 'GET' && PUBLIC_STATIC.has(pathname)) return asset(env, request, pathname, 'public, no-cache');

  const user = await currentUser(env, request);

  if (method === 'GET' && pathname === '/login') {
    if (user) return Response.redirect(new URL(safeNext(url.searchParams.get('next')), url).href, 302);
    return asset(env, request, '/login.html', 'no-store');
  }

  const pageMatch = pathname.match(/^\/a\/[a-z0-9]{4,20}$/);
  const isPage = method === 'GET' && (PAGES[pathname] || pageMatch);
  if (!user) {
    if (isPage) {
      const next = encodeURIComponent(pathname + url.search);
      return Response.redirect(new URL(`/login?next=${next}`, url).href, 302);
    }
    throw new HttpError(401, 'Please log in');
  }

  // ---- logged-in routes ----
  if (isPage) return asset(env, request, pageMatch ? '/area.html' : PAGES[pathname], 'private, no-cache');
  if (method === 'GET' && pathname.startsWith('/static/') && !pathname.includes('..')) {
    return asset(env, request, pathname, 'private, no-cache');
  }

  let m;
  if (method === 'GET' && (m = pathname.match(/^\/photo\/([A-Za-z0-9.]+)$/))) return api.servePhoto(env, m[1]);
  if (method === 'POST' && pathname === '/api/logout') return logout(request, env);
  if (method === 'GET' && pathname === '/api/me') return json({ user: { name: user.name, email: user.email } });

  if (method === 'GET' && pathname === '/api/areas') return api.listAreas(env);
  if (method === 'POST' && pathname === '/api/areas') return api.createArea(request, env, user);
  if (method === 'GET' && pathname === '/api/search') return api.search(env, url);
  if (method === 'GET' && pathname === '/api/categories') return api.categories(env);
  if (method === 'GET' && pathname === '/api/activity') return api.activity(env);

  if ((m = pathname.match(/^\/api\/areas\/([a-z0-9]+)$/))) {
    if (method === 'GET') return api.showArea(env, m[1]);
    if (method === 'PUT') return api.updateArea(request, env, user, m[1]);
    if (method === 'DELETE') return api.deleteArea(env, user, m[1]);
  }
  if ((m = pathname.match(/^\/api\/areas\/([a-z0-9]+)\/items$/)) && method === 'POST') {
    return api.createItem(request, env, user, m[1]);
  }
  if ((m = pathname.match(/^\/api\/areas\/([a-z0-9]+)\/photo$/))) {
    if (method === 'PUT') return api.putPhoto(request, env, 'areas', m[1]);
    if (method === 'DELETE') return api.removePhoto(env, 'areas', m[1]);
  }
  if ((m = pathname.match(/^\/api\/items\/(\d{1,12})$/))) {
    if (method === 'PUT') return api.updateItem(request, env, user, Number(m[1]));
    if (method === 'DELETE') return api.deleteItem(env, user, Number(m[1]));
  }
  if ((m = pathname.match(/^\/api\/items\/(\d{1,12})\/quantity$/)) && method === 'POST') {
    return api.changeQuantity(request, env, user, Number(m[1]));
  }
  if ((m = pathname.match(/^\/api\/items\/(\d{1,12})\/photo$/))) {
    if (method === 'PUT') return api.putPhoto(request, env, 'items', Number(m[1]));
    if (method === 'DELETE') return api.removePhoto(env, 'items', Number(m[1]));
  }

  throw new HttpError(404, 'Not found');
}

export default {
  async fetch(request, env) {
    let res;
    try {
      res = await route(request, env);
    } catch (e) {
      if (e instanceof HttpError) {
        const wantsHtml = (request.headers.get('accept') || '').includes('text/html');
        res = wantsHtml && request.method === 'GET'
          ? new Response(`<!doctype html><meta name="viewport" content="width=device-width"><title>${e.status}</title>` +
              `<p style="font:18px system-ui;padding:24px">${e.status}: ${e.message.replace(/[<>&]/g, '')}. <a href="/">Home</a></p>`,
            { status: e.status, headers: { 'content-type': 'text/html; charset=utf-8' } })
          : json({ error: e.message }, e.status);
      } else {
        console.error(e && e.stack ? e.stack : e);
        res = json({ error: 'Something went wrong on the server' }, 500);
      }
    }
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
    return out;
  },
};
