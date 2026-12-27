// Shared helpers (no framework). Text is always inserted with textContent, never innerHTML.

export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v == null) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

export const $ = (sel, root = document) => root.querySelector(sel);

// Kiosk mode: the page was opened with ?k=<KIOSK_KEY> (e.g. inside a Home Assistant dashboard iframe).
export const kioskKey = new URLSearchParams(location.search).get('k');
export const kiosk = !!kioskKey;
export const link = (path) => (kioskKey ? path + (path.includes('?') ? '&' : '?') + 'k=' + encodeURIComponent(kioskKey) : path);

export function loginUrl() {
  return '/login?next=' + encodeURIComponent(location.pathname + location.search);
}

// JSON fetch. Redirects to login on 401; throws Error(message) on other failures.
export async function api(path, { method = 'GET', body, raw } = {}) {
  const opts = { method, headers: {}, credentials: 'same-origin' };
  if (kioskKey) opts.headers['x-kiosk-key'] = kioskKey;
  if (raw) { opts.body = raw; opts.headers['content-type'] = 'image/jpeg'; }
  else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['content-type'] = 'application/json'; }
  let res;
  try { res = await fetch(path, opts); } catch { throw new Error('No connection. Check your signal and try again.'); }
  if (res.status === 401 && kiosk) throw new Error('The display key was not accepted');
  if (res.status === 401 && !path.startsWith('/api/login')) { location.href = loginUrl(); throw new Error('Please log in'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
  return data;
}

let toastTimer;
export function toast(msg) {
  let t = $('#toast');
  if (!t) { t = h('div', { id: 'toast', role: 'status' }); document.body.append(t); }
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

export function header({ back } = {}) {
  if (kiosk) {
    document.body.prepend(h('header', { class: 'bar' },
      back ? h('a', { class: 'btn link', href: link(back), 'aria-label': 'Back' }, '← Back') : null,
      h('a', { class: 'title', href: link('/') }, h('img', { src: '/static/icon.svg', alt: '' }), 'Storage')));
    return;
  }
  const bar = h('header', { class: 'bar' },
    back ? h('a', { class: 'btn link', href: back, 'aria-label': 'Back' }, '← Back') : null,
    h('a', { class: 'title', href: '/' }, h('img', { src: '/static/icon.svg', alt: '' }), 'Storage'),
    h('button', { class: 'link who', id: 'who', type: 'button', title: 'Change password', onclick: passwordForm }),
    h('button', { class: 'link', type: 'button', onclick: async () => {
      await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' });
      location.href = '/login';
    } }, 'Log out'));
  document.body.prepend(bar);
  api('/api/me').then((d) => { $('#who').textContent = d.user.name; }).catch(() => {});
}

// ---- sites ----
export const rememberSite = (id) => { try { localStorage.setItem('siteId', id); } catch {} };
export function pickSite(sites) {
  let stored = null;
  try { stored = localStorage.getItem('siteId'); } catch {}
  return sites.find((s) => s.id === stored) || sites[0] || null;
}

export const photoUrl = (key) => (key ? '/photo/' + key + (kioskKey ? '?k=' + encodeURIComponent(kioskKey) : '') : null);

// Vintage, flavour tags and drink-by as small chips.
export function itemChips(it) {
  const year = new Date().getFullYear();
  const out = [];
  if (it.vintage) out.push(h('span', { class: 'chip vintage' }, it.vintage));
  for (const t of (it.tags || '').split(',').filter(Boolean)) out.push(h('span', { class: 'chip' }, t));
  if (it.drink_by) {
    const cls = it.drink_by < year ? ' warn' : it.drink_by === year ? ' soon' : '';
    out.push(h('span', { class: 'chip' + cls }, (it.drink_by < year ? 'Past drink-by ' : 'Drink by ') + it.drink_by));
  }
  if (it.use_by) {
    const days = (Date.parse(it.use_by) - Date.parse(new Date().toLocaleDateString('en-CA'))) / 86400000;
    out.push(h('span', { class: 'chip' + (days < 0 ? ' warn' : days <= 14 ? ' soon' : '') }, (days < 0 ? 'Past use-by ' : 'Use by ') + shortDate(it.use_by)));
  }
  return out;
}

export const shortDate = (d) => new Date(d + 'T00:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

// Resize on the phone: longest side <= 1280 px, JPEG ~80%. Returns a Blob.
export async function resizeImage(file, max = 1280, quality = 0.8) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch {
    bmp = await new Promise((ok, fail) => {
      const img = new Image();
      img.onload = () => ok(img);
      img.onerror = () => fail(new Error('Could not read that photo'));
      img.src = URL.createObjectURL(file);
    });
  }
  const w = bmp.width || bmp.naturalWidth, hgt = bmp.height || bmp.naturalHeight;
  const scale = Math.min(1, max / Math.max(w, hgt));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(hgt * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  if (bmp.close) bmp.close();
  const blob = await new Promise((ok) => canvas.toBlob(ok, 'image/jpeg', quality));
  if (!blob) throw new Error('Could not process that photo');
  return blob;
}

// A "Take photo" / "Choose photo" control pair. Keeps the chosen (resized) blob in .blob.
export function photoPicker({ current, onChange }) {
  const state = { blob: null, remove: false };
  const preview = h('img', { class: 'preview', alt: '', hidden: !current, src: current || '' });
  const note = h('div', { class: 'small muted' });
  const handle = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      state.blob = await resizeImage(file);
      state.remove = false;
      preview.src = URL.createObjectURL(state.blob);
      preview.hidden = false;
      note.textContent = `Photo ready (${Math.round(state.blob.size / 1024)} KB)`;
      onChange && onChange();
    } catch (err) { note.textContent = err.message; }
  };
  const cam = h('input', { type: 'file', accept: 'image/*', capture: 'environment', onchange: handle });
  const gal = h('input', { type: 'file', accept: 'image/*', onchange: handle });
  const removeBtn = h('button', { type: 'button', class: 'danger', hidden: !current, onclick: () => {
    state.blob = null; state.remove = true; preview.hidden = true; removeBtn.hidden = true; note.textContent = 'Photo will be removed';
  } }, 'Remove');
  const el = h('div', {}, preview,
    h('div', { class: 'photo-btns' },
      h('button', { type: 'button', onclick: () => cam.click() }, '📷 Take photo'),
      h('button', { type: 'button', onclick: () => gal.click() }, '🖼 Choose photo'),
      removeBtn), cam, gal, note);
  return { el, state };
}

// Apply a picker's result to an area/item after it has been saved.
export async function savePhoto(kindPath, picker) {
  if (picker.state.blob) await api(kindPath, { method: 'PUT', raw: picker.state.blob });
  else if (picker.state.remove) await api(kindPath, { method: 'DELETE' });
}

// Bottom-sheet dialog helper.
export function sheet(title, content) {
  const dlg = h('dialog', {}, h('h2', {}, title), content);
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}

// Add / edit area form. onSaved(id) is called after saving.
export function areaForm(area, onSaved, siteId) {
  const nameIn = h('input', { type: 'text', value: area?.name || '', maxLength: 80, required: true, autocomplete: 'off' });
  const locIn = h('input', { type: 'text', value: area?.location || '', maxLength: 120, placeholder: 'e.g. Garage, top shelf', autocomplete: 'off' });
  const notesIn = h('textarea', { maxLength: 1000 }, area?.notes || '');
  notesIn.value = area?.notes || '';
  const shelvesIn = h('input', { type: 'number', min: 0, max: 20, step: 1, inputMode: 'numeric', value: area?.shelves || 0 });
  const opensIn = h('input', { type: 'checkbox', class: 'chk', checked: !!area?.opens });
  let opensTouched = false; // a new area on a wine site is ticked automatically unless you choose
  opensIn.onchange = () => { opensTouched = true; };
  const picker = photoPicker({ current: photoUrl(area?.photo) });
  const err = h('div', { class: 'err', role: 'alert' });
  const save = h('button', { class: 'primary', type: 'submit' }, 'Save');
  const form = h('form', {},
    h('label', {}, 'Name'), nameIn,
    h('label', {}, 'Where is it? ', h('small', {}, '(optional)')), locIn,
    h('label', {}, 'Shelves inside ', h('small', {}, '(0 if it has none)')), shelvesIn,
    h('label', { class: 'allwrap' }, opensIn, 'Food or drink is kept here'),
    h('label', {}, 'Notes ', h('small', {}, '(optional)')), notesIn,
    h('label', {}, 'Photo ', h('small', {}, '(optional)')), picker.el, err,
    h('div', { class: 'row mt' },
      h('button', { type: 'button', onclick: () => dlg.close() }, 'Cancel'), save));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    save.disabled = true;
    try {
      const body = { name: nameIn.value, location: locIn.value, shelves: shelvesIn.value, notes: notesIn.value, site_id: area?.site_id || siteId };
      if (opensTouched) body.opens = opensIn.checked;
      let id = area?.id;
      if (id) await api('/api/areas/' + id, { method: 'PUT', body });
      else id = (await api('/api/areas', { method: 'POST', body })).id;
      await savePhoto(`/api/areas/${id}/photo`, picker);
      dlg.close();
      onSaved(id);
    } catch (ex) { err.textContent = ex.message; save.disabled = false; }
  });
  const dlg = sheet(area ? 'Edit area' : 'New area', form);
  return dlg;
}

export function timeAgo(sec) {
  const d = Math.max(0, Date.now() / 1000 - sec);
  if (d < 60) return 'just now';
  if (d < 3600) return Math.floor(d / 60) + ' min ago';
  if (d < 86400) return Math.floor(d / 3600) + ' h ago';
  if (d < 86400 * 14) return Math.floor(d / 86400) + ' days ago';
  return new Date(sec * 1000).toLocaleDateString();
}

export const shelfName = (n) => (n === 0 ? 'On top' : 'Shelf ' + n);

function passwordForm() {
  const current = h('input', { type: 'password', required: true, autocomplete: 'current-password', maxLength: 200 });
  const next = h('input', { type: 'password', required: true, autocomplete: 'new-password', minLength: 8, maxLength: 200 });
  const err = h('div', { class: 'err', role: 'alert' });
  const form = h('form', {},
    h('label', {}, 'Current password'), current, h('label', {}, 'New password ', h('small', {}, '(at least 8 characters)')), next, err,
    h('div', { class: 'row mt' }, h('button', { type: 'button', onclick: () => dlg.close() }, 'Cancel'), h('button', { class: 'primary', type: 'submit' }, 'Change password')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/password', { method: 'POST', body: { current: current.value, password: next.value } });
      dlg.close();
      toast('Password changed');
    } catch (ex) { err.textContent = ex.message; }
  });
  const dlg = sheet('Change password', form);
}
