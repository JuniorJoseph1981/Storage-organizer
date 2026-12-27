// Storage Organizer: one Worker serves the API, the photos and the front-end.
import { HttpError, json } from './util.js';
import { currentUser, kioskUser, register, login, logout, changePassword, resetPassword } from './auth.js';
import * as extras from './extras.js';
import * as api from './api.js';
import * as sites from './sites.js';
import { transcribe } from './voice.js';
import { identify } from './wine.js';

const PAGES = { '/': '/home.html', '/print': '/print.html', '/site': '/site.html' };

// What the optional kiosk key may do: look things up and change quantities. Nothing else.
function kioskAllowed(method, p) {
  if (method === 'GET') {
    return p === '/' || /^\/a\/[a-z0-9]{4,20}$/.test(p) || p.startsWith('/photo/') || /^\/api\/areas\/[a-z0-9]+$/.test(p) ||
      ['/api/areas', '/api/search', '/api/categories', '/api/tags', '/api/me', '/api/sites'].includes(p);
  }
  return method === 'POST' && /^\/api\/items\/\d{1,12}\/quantity$/.test(p);
}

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

async function route(request, env, ctx) {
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
  if (method === 'POST' && pathname === '/api/reset') return resetPassword(request, env);
  // The app's own scripts, styles and logo are public (they hold no data); only the pages and API need login.
  if (method === 'GET' && pathname.startsWith('/static/') && !pathname.includes('..')) {
    return asset(env, request, pathname, 'public, no-cache');
  }

  if (method === 'GET' && pathname === '/login') {
    if (await currentUser(env, request)) return Response.redirect(new URL(safeNext(url.searchParams.get('next')), url).href, 302);
    return asset(env, request, '/login.html', 'no-store');
  }

  const pageMatch = pathname.match(/^\/a\/[a-z0-9]{4,20}$/);
  const isPage = method === 'GET' && (PAGES[pathname] || pageMatch);

  // Kiosk key: header for API calls, ?k= only for page and photo URLs (the browser can't add headers there).
  let user = null;
  const kioskKey = request.headers.get('x-kiosk-key') || (isPage || pathname.startsWith('/photo/') ? url.searchParams.get('k') : null);
  if (kioskKey) {
    user = await kioskUser(env, request, kioskKey);
    if (user) {
      ctx.kiosk = true;
      ctx.siteId = user.siteId;
      if (!kioskAllowed(method, pathname)) throw new HttpError(403, 'Not available on the display');
    }
  }
  if (!user) user = await currentUser(env, request);
  if (!user) {
    if (isPage) {
      const next = encodeURIComponent(pathname + url.search);
      return Response.redirect(new URL(`/login?next=${next}`, url).href, 302);
    }
    throw new HttpError(401, 'Please log in');
  }

  // ---- logged-in routes ----
  if (isPage) return asset(env, request, pageMatch ? '/area.html' : PAGES[pathname], 'private, no-cache');
  let m;
  if (method === 'POST' && pathname === '/api/password') return changePassword(request, env, user);
  if (method === 'GET' && pathname === '/api/overview') return extras.overview(env, user, url);
  if (method === 'GET' && pathname === '/api/export') return extras.exportCsv(env, user, url);
  if ((m = pathname.match(/^\/api\/items\/(\d{1,12})\/loan$/))) {
    if (method === 'PUT') return extras.lend(request, env, user, Number(m[1]));
    if (method === 'DELETE') return extras.giveBack(env, user, Number(m[1]));
  }
  if ((m = pathname.match(/^\/api\/items\/(\d{1,12})\/open$/)) && method === 'POST') return extras.openOne(request, env, user, Number(m[1]));
  if ((m = pathname.match(/^\/api\/drinks\/(\d{1,12})$/)) && method === 'PUT') return extras.rateDrink(request, env, user, Number(m[1]));
  if ((m = pathname.match(/^\/api\/sites\/([a-z0-9]{4,20})\/frames$/)) && method === 'PUT') return extras.setFrames(request, env, user, m[1]);
  if ((m = pathname.match(/^\/api\/sites\/([a-z0-9]{4,20})\/members\/(\d{1,12})\/reset-code$/)) && method === 'POST') {
    return sites.makeResetCode(env, user, m[1], Number(m[2]));
  }
  if (method === 'GET' && (m = pathname.match(/^\/photo\/([A-Za-z0-9.]+)$/))) return api.servePhoto(env, user, m[1]);
  if (method === 'POST' && pathname === '/api/logout') return logout(request, env);
  if (method === 'GET' && pathname === '/api/me') return json({ user: { name: user.name, email: user.email, canCreateSites: !!user.can_create_sites } });

  if (method === 'POST' && pathname === '/api/transcribe') return transcribe(request, env, user);
  if (method === 'POST' && pathname === '/api/identify') return identify(request, env, user);

  if (method === 'GET' && pathname === '/api/sites') return sites.listSites(env, user);
  if (method === 'POST' && pathname === '/api/sites') return sites.createSite(request, env, user);
  if (method === 'POST' && pathname === '/api/sites/join') return sites.joinSite(request, env, user);
  if ((m = pathname.match(/^\/api\/sites\/([a-z0-9]{4,20})$/))) {
    if (method === 'GET') return sites.showSite(env, user, m[1]);
    if (method === 'PUT') return sites.renameSite(request, env, user, m[1]);
    if (method === 'DELETE') return sites.deleteSite(request, env, user, m[1]);
  }
  if ((m = pathname.match(/^\/api\/sites\/([a-z0-9]{4,20})\/(join-code|kiosk)$/)) && method === 'POST') {
    return m[2] === 'kiosk' ? sites.kioskAction(request, env, user, m[1]) : sites.joinCodeAction(request, env, user, m[1]);
  }
  if ((m = pathname.match(/^\/api\/sites\/([a-z0-9]{4,20})\/drinks$/)) && method === 'PUT') return sites.setDrinks(request, env, user, m[1]);
  if ((m = pathname.match(/^\/api\/sites\/([a-z0-9]{4,20})\/invites$/)) && method === 'POST') {
    return sites.inviteMember(request, env, user, m[1]);
  }
  if ((m = pathname.match(/^\/api\/sites\/([a-z0-9]{4,20})\/invites\/([^/]{3,260})$/)) && method === 'DELETE') {
    return sites.cancelInvite(env, user, m[1], decodeURIComponent(m[2]));
  }
  if ((m = pathname.match(/^\/api\/sites\/([a-z0-9]{4,20})\/members\/(\d{1,12})$/))) {
    if (method === 'PUT') return sites.setMemberRole(request, env, user, m[1], Number(m[2]));
    if (method === 'DELETE') return sites.removeMember(env, user, m[1], Number(m[2]));
  }

  if (method === 'GET' && pathname === '/api/areas') return api.listAreas(env, user, url);
  if (method === 'POST' && pathname === '/api/areas') return api.createArea(request, env, user);
  if (method === 'GET' && pathname === '/api/search') return api.search(env, user, url);
  if (method === 'GET' && pathname === '/api/categories') return api.categories(env, user, url);
  if (method === 'GET' && pathname === '/api/tags') return api.tags(env, user, url);
  if (method === 'POST' && pathname === '/api/areas/bulk') return api.bulkAreas(request, env, user);
  if (method === 'GET' && pathname === '/api/activity') return api.activity(env, user, url);

  if ((m = pathname.match(/^\/api\/areas\/([a-z0-9]+)$/))) {
    if (method === 'GET') return api.showArea(env, user, m[1]);
    if (method === 'PUT') return api.updateArea(request, env, user, m[1]);
    if (method === 'DELETE') return api.deleteArea(env, user, m[1]);
  }
  if ((m = pathname.match(/^\/api\/areas\/([a-z0-9]+)\/items$/)) && method === 'POST') {
    return api.createItem(request, env, user, m[1]);
  }
  if ((m = pathname.match(/^\/api\/areas\/([a-z0-9]+)\/photo$/))) {
    if (method === 'PUT') return api.putPhoto(request, env, user, 'areas', m[1]);
    if (method === 'DELETE') return api.removePhoto(env, user, 'areas', m[1]);
  }
  if ((m = pathname.match(/^\/api\/items\/(\d{1,12})$/))) {
    if (method === 'PUT') return api.updateItem(request, env, user, Number(m[1]));
    if (method === 'DELETE') return api.deleteItem(env, user, Number(m[1]));
  }
  if ((m = pathname.match(/^\/api\/items\/(\d{1,12})\/quantity$/)) && method === 'POST') {
    return api.changeQuantity(request, env, user, Number(m[1]));
  }
  if ((m = pathname.match(/^\/api\/items\/(\d{1,12})\/move$/)) && method === 'POST') {
    return api.moveItem(request, env, user, Number(m[1]));
  }
  if ((m = pathname.match(/^\/api\/items\/(\d{1,12})\/photo$/))) {
    if (method === 'PUT') return api.putPhoto(request, env, user, 'items', Number(m[1]));
    if (method === 'DELETE') return api.removePhoto(env, user, 'items', Number(m[1]));
  }

  throw new HttpError(404, 'Not found');
}

export default {
  async fetch(request, env) {
    let res;
    const ctx = { kiosk: false };
    try {
      res = await route(request, env, ctx);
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
    // Only a page opened with the kiosk key may be framed, and only by the address(es) in FRAME_ANCESTORS.
    let fa = (env.FRAME_ANCESTORS || '').trim();
    if (ctx.kiosk) fa = `${fa} ${await extras.frameOrigins(env, ctx.siteId).catch(() => '')}`.trim();
    if (ctx.kiosk && /^[\w:\/.\-\[\] ]+$/.test(fa)) {
      out.headers.set('content-security-policy', SECURITY_HEADERS['content-security-policy'].replace("frame-ancestors 'none'", `frame-ancestors ${fa}`));
      out.headers.delete('x-frame-options');
    }
    return out;
  },
};
