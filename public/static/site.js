import { h, $, api, header, toast, rememberSite, pickSite } from './common.js';

header({ back: '/' });

const params = new URLSearchParams(location.search);
let siteId = params.get('s');
let data = null;

const fmtCode = (c) => (c || '').replace(/(.{4})/g, '$1-').replace(/-$/, '');
async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Press and hold to copy'); }
}
const run = (fn) => async () => { try { await fn(); } catch (e) { toast(e.message); } };

async function load() {
  if (!siteId) {
    const { sites } = await api('/api/sites');
    const s = pickSite(sites);
    if (!s) { location.href = '/'; return; }
    siteId = s.id;
  }
  data = await api('/api/sites/' + siteId);
  rememberSite(siteId);
  render();
}

function section(title, ...kids) { return h('div', { class: 'card' }, h('h2', { class: 'nomargin' }, title), ...kids); }

function render() {
  const admin = data.role === 'admin';
  const out = [];
  out.push(h('h1', {}, data.name), h('p', { class: 'muted' }, admin ? 'You are an admin of this site.' : 'You are a member of this site.'));

  if (admin) {
    const nameIn = h('input', { type: 'text', value: data.name, maxLength: 60 });
    out.push(section('Name', nameIn, h('div', { class: 'mt' }, h('button', { type: 'button', onclick: run(async () => {
      await api('/api/sites/' + siteId, { method: 'PUT', body: { name: nameIn.value } }); toast('Renamed'); load();
    }) }, 'Save name'))));

    out.push(section('Wine & drinks',
      h('p', { class: 'muted small' }, data.drinks
        ? 'On: items here have flavours, vintage, drink-by year and “Fill in details from photo”.'
        : 'Off: items here have only the plain storage fields.'),
      h('button', { type: 'button', onclick: run(async () => {
        await api(`/api/sites/${siteId}/drinks`, { method: 'PUT', body: { on: !data.drinks } }); load();
      }) }, data.drinks ? 'Turn off' : 'Turn on')));

    out.push(section('Join code',
      h('p', { class: 'muted small' }, 'Give this code to people who should be in this site. They enter it when they create an account, or under “Join a site”. Anyone with it can join, so only share it with people you want here, and close it afterwards if you like.'),
      data.join_code ? h('div', { class: 'code' }, fmtCode(data.join_code)) : h('p', {}, 'Joining by code is closed.'),
      h('div', { class: 'row mt' },
        data.join_code ? h('button', { type: 'button', onclick: () => copy(fmtCode(data.join_code)) }, 'Copy') : null,
        h('button', { type: 'button', onclick: run(async () => { await api(`/api/sites/${siteId}/join-code`, { method: 'POST', body: { action: 'new' } }); load(); }) }, data.join_code ? 'New code' : 'Open joining'),
        data.join_code ? h('button', { type: 'button', onclick: run(async () => { await api(`/api/sites/${siteId}/join-code`, { method: 'POST', body: { action: 'close' } }); load(); }) }, 'Close joining') : null)));

    const emailIn = h('input', { type: 'email', placeholder: 'name@example.com', autocomplete: 'off', maxLength: 254 });
    const roleSel = h('select', {}, h('option', { value: 'member' }, 'Member'), h('option', { value: 'admin' }, 'Admin'));
    out.push(section('Invite by email',
      h('p', { class: 'muted small' }, 'They create their own password. If they already have an account they are added straight away; otherwise they register with this email address and leave the code empty (valid for 14 days).'),
      emailIn, h('div', { class: 'row mt' }, roleSel, h('button', { class: 'primary', type: 'button', onclick: run(async () => {
        const r = await api(`/api/sites/${siteId}/invites`, { method: 'POST', body: { email: emailIn.value, role: roleSel.value } });
        toast(r.added ? 'Added to the site' : 'Invited'); load();
      }) }, 'Invite')),
      ...data.invites.map((i) => h('div', { class: 'member' }, h('div', { class: 'grow' }, i.email, h('div', { class: 'muted small' }, `Invited as ${i.role}, waiting to register`)),
        h('button', { type: 'button', onclick: run(async () => { await api(`/api/sites/${siteId}/invites/${encodeURIComponent(i.email)}`, { method: 'DELETE' }); load(); }) }, 'Cancel')))));
  }

  const adminCount = data.members.filter((m) => m.role === 'admin').length;
  out.push(section(`People (${data.members.length})`, ...data.members.map((m) => h('div', { class: 'member' },
    h('div', { class: 'grow' }, h('strong', {}, m.name, m.you ? ' (you)' : ''), m.email ? h('div', { class: 'muted small' }, m.email) : null),
    h('span', { class: 'badge' }, m.role),
    admin && !m.you ? h('button', { type: 'button', onclick: run(async () => {
      await api(`/api/sites/${siteId}/members/${m.id}`, { method: 'PUT', body: { role: m.role === 'admin' ? 'member' : 'admin' } }); load();
    }) }, m.role === 'admin' ? 'Make member' : 'Make admin') : null,
    admin && !m.you ? h('button', { type: 'button', onclick: run(async () => {
      const { code } = await api(`/api/sites/${siteId}/members/${m.id}/reset-code`, { method: 'POST', body: {} });
      prompt(`One-time code for ${m.name}, valid 24 hours. They tap “Forgot password?” on the login screen and enter it.`, fmtCode(code));
    }) }, 'Reset password') : null,
    admin && !m.you ? h('button', { type: 'button', class: 'danger', onclick: run(async () => {
      if (!confirm(`Remove ${m.name} from ${data.name}?`)) return;
      await api(`/api/sites/${siteId}/members/${m.id}`, { method: 'DELETE' }); load();
    }) }, 'Remove') : null))));

  if (admin) {
    const url = data.kiosk_key ? `${location.origin}/?k=${data.kiosk_key}` : null;
    const box = url ? h('input', { class: 'urlbox', type: 'text', readOnly: true, value: url, onfocus: (e) => e.target.select() }) : null;
    out.push(section('Wall display',
      h('p', { class: 'muted small' }, 'A link for a tablet or Home Assistant dashboard (Webpage card). It can browse, search and change quantities in this site only, nothing else. Anyone who has the link can see this site’s inventory, so keep it private; “New link” cancels the old one.'),
      url ? [box, h('div', { class: 'row mt' }, h('button', { type: 'button', onclick: () => copy(url) }, 'Copy link'),
        h('button', { type: 'button', onclick: run(async () => { await api(`/api/sites/${siteId}/kiosk`, { method: 'POST', body: { action: 'new' } }); load(); }) }, 'New link'),
        h('button', { type: 'button', onclick: run(async () => { await api(`/api/sites/${siteId}/kiosk`, { method: 'POST', body: { action: 'off' } }); load(); }) }, 'Turn off'))]
        : h('button', { class: 'primary', type: 'button', onclick: run(async () => { await api(`/api/sites/${siteId}/kiosk`, { method: 'POST', body: { action: 'new' } }); load(); }) }, 'Create display link')));

    const haIn = h('input', { type: 'text', value: data.frames || '', maxLength: 400, placeholder: 'e.g. http://192.168.1.50:8123', autocomplete: 'off', autocapitalize: 'off' });
    out.push(section('Home Assistant address',
      h('p', { class: 'muted small' }, 'The address you type to open Home Assistant. Only pages at this address may show the display link inside them. Separate two addresses with a space.'),
      haIn, h('div', { class: 'mt' }, h('button', { type: 'button', onclick: run(async () => {
        await api(`/api/sites/${siteId}/frames`, { method: 'PUT', body: { addresses: haIn.value } }); toast('Saved'); load();
      }) }, 'Save address'))));
  }

  const canLeave = !(admin && adminCount <= 1);
  const danger = [];
  if (canLeave) danger.push(h('button', { type: 'button', class: 'danger', onclick: run(async () => {
    if (!confirm(`Leave ${data.name}? You will need a join code or an invite to get back in.`)) return;
    const me = data.members.find((m) => m.you);
    await api(`/api/sites/${siteId}/members/${me.id}`, { method: 'DELETE' });
    try { localStorage.removeItem('siteId'); } catch {}
    location.href = '/';
  }) }, 'Leave this site'));
  else danger.push(h('p', { class: 'muted small' }, 'You are the only admin. Make someone else an admin before leaving, or delete the site.'));
  if (admin) danger.push(h('button', { type: 'button', class: 'danger', onclick: run(async () => {
    const typed = prompt(`This permanently deletes ${data.name}, all its areas, items and photos.\n\nType the site name to confirm:`);
    if (typed === null) return;
    await api('/api/sites/' + siteId, { method: 'DELETE', body: { confirm: typed } });
    try { localStorage.removeItem('siteId'); } catch {}
    location.href = '/';
  }) }, 'Delete this site…'));
  out.push(section('Leave or delete', h('div', { class: 'row' }, ...danger)));

  $('#root').replaceChildren(...out);
}

load().catch((e) => { $('#root').replaceChildren(h('h1', {}, 'Site not found'), h('p', { class: 'muted' }, e.message), h('a', { class: 'btn', href: '/' }, 'Go home')); });
