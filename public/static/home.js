import { h, $, api, header, areaForm, photoUrl, timeAgo, toast, kiosk, link, itemChips, sheet } from './common.js';

header();
if (kiosk) {
  document.body.classList.add('kiosk');
  for (const el of ['#tools', '#activity-head', '#log']) $(el).hidden = true;
}
const qIn = $('#q');
let seq = 0;

function areaCard(a) {
  return h('a', { class: 'card area-card', href: link('/a/' + a.id) },
    a.photo ? h('img', { class: 'thumb', src: photoUrl(a.photo), alt: '', loading: 'lazy' }) : null,
    h('div', { class: 'grow' }, h('strong', {}, a.name), h('span', { class: 'muted small' }, a.location || 'No location set')),
    a.item_count != null ? h('span', { class: 'badge' }, a.item_count + (a.item_count === 1 ? ' item' : ' items')) : null);
}

async function loadAreas() {
  const { areas } = await api('/api/areas');
  $('#count').textContent = `(${areas.length})`;
  const box = $('#areas');
  box.replaceChildren(...(areas.length ? areas.map(areaCard)
    : [h('p', { class: 'muted' }, 'No areas yet. Tap “New area” to add your first shelf, box or cupboard.')]));
}

const ACTIONS = { add: 'added', edit: 'edited', delete: 'removed', qty: 'changed', area_add: 'created area', area_edit: 'edited area', area_delete: 'deleted area' };
async function loadActivity() {
  const { activity } = await api('/api/activity');
  $('#log').replaceChildren(...activity.slice(0, 15).map((a) => {
    let what = a.item_name ? `“${a.item_name}”` : '';
    if (a.action === 'qty') what += ` by ${a.delta > 0 ? '+' : ''}${a.delta}`;
    if (a.action === 'add' && a.delta > 1) what += ` (×${a.delta})`;
    if (a.action === 'delete' && a.delta) what += ` (×${-a.delta})`;
    const where = a.area_name ? (a.item_name ? ` in ${a.area_name}` : ` “${a.area_name}”`) : '';
    return h('li', {}, h('strong', {}, a.user_name), ` ${ACTIONS[a.action] || a.action} ${what}${where} `, h('span', { class: 'muted small' }, timeAgo(a.at)));
  }));
}

// Group by category, then by item (same item in several areas = one entry, one line per area).
function groupResults(rows) {
  const cats = new Map();
  for (const it of rows) {
    const catKey = (it.category || 'Other').toLowerCase();
    if (!cats.has(catKey)) cats.set(catKey, { label: it.category || 'Other', best: 0, items: new Map() });
    const cat = cats.get(catKey);
    cat.best = Math.max(cat.best, it.score);
    const key = (it.name + '|' + it.detail + '|' + it.vintage).toLowerCase();
    if (!cat.items.has(key)) cat.items.set(key, { ...it, where: [] });
    cat.items.get(key).where.push(it);
  }
  return [...cats.values()].sort((a, b) => b.best - a.best || a.label.localeCompare(b.label));
}

function resultBlocks(rows) {
  return groupResults(rows).map((cat) => h('div', { class: 'cat' }, h('h3', {}, cat.label),
    ...[...cat.items.values()].map((it) => h('div', { class: 'res' },
      h('div', { class: 'nm' }, it.name), it.detail ? h('div', { class: 'muted small' }, it.detail) : null,
      h('div', { class: 'chips' }, ...itemChips(it)),
      h('ul', {}, ...it.where.map((w) => h('li', {},
        h('a', { href: link('/a/' + w.area_id) }, '📍 ', w.area_name, w.area_location ? h('span', { class: 'muted small' }, ' · ' + w.area_location) : null),
        h('span', { class: 'qty-pill' + (w.quantity === 0 ? ' zero' : '') }, '×' + w.quantity))))))));
}

function renderResults(data, q) {
  const out = [];
  if (data.areas.length) out.push(h('div', { class: 'cat' }, h('h3', {}, 'Areas'), ...data.areas.map(areaCard)));
  const full = data.items.filter((i) => i.score >= data.total);
  const part = data.items.filter((i) => i.score < data.total);
  out.push(...resultBlocks(full));
  if (part.length) {
    if (full.length) out.push(h('p', { class: 'partial-head' }, 'Partial matches (only some of your words)'));
    else out.push(h('p', { class: 'muted' }, `Nothing matches every word of “${q}”. Closest matches first:`));
    out.push(...resultBlocks(part));
  }
  if (!out.length) out.push(h('p', { class: 'muted' }, `Nothing found for “${q}”.`));
  $('#results').replaceChildren(...out);
}

async function doSearch() {
  const q = qIn.value.trim();
  const my = ++seq;
  history.replaceState(null, '', q ? '?q=' + encodeURIComponent(q) : location.pathname);
  $('#results').hidden = !q;
  $('#browse').hidden = !!q;
  if (!q) return;
  try {
    const data = await api('/api/search?q=' + encodeURIComponent(q));
    if (my === seq) renderResults(data, q);
  } catch (e) { if (my === seq) toast(e.message); }
}

let timer;
qIn.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(doSearch, 250); });
qIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') { qIn.blur(); clearTimeout(timer); doSearch(); } });
if (!kiosk) {
  $('#add-area').onclick = () => areaForm(null, (id) => { location.href = '/a/' + id; });
  $('#add-shelves').onclick = shelvesForm;
}

function shelvesForm() {
  const prefix = h('input', { type: 'text', maxLength: 60, placeholder: 'e.g. Wine fridge shelf', required: true, autocomplete: 'off' });
  const count = h('input', { type: 'number', min: 1, max: 40, value: 5, inputMode: 'numeric', required: true });
  const loc = h('input', { type: 'text', maxLength: 120, placeholder: 'e.g. Kitchen', autocomplete: 'off' });
  const err = h('div', { class: 'err', role: 'alert' });
  const save = h('button', { class: 'primary', type: 'submit' }, 'Create shelves');
  const form = h('form', {},
    h('p', { class: 'muted small' }, 'Creates numbered areas, e.g. “Wine fridge shelf 1” … “Wine fridge shelf 5”, each with its own QR code.'),
    h('label', {}, 'Name'), prefix, h('label', {}, 'How many shelves'), count,
    h('label', {}, 'Where is it? ', h('small', {}, '(optional)')), loc, err,
    h('div', { class: 'row mt' }, h('button', { type: 'button', onclick: () => dlg.close() }, 'Cancel'), save));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    save.disabled = true;
    try {
      const r = await api('/api/areas/bulk', { method: 'POST', body: { prefix: prefix.value, count: count.value, location: loc.value } });
      dlg.close();
      toast(`Created ${r.created} shelves`);
      loadAreas();
    } catch (ex) { err.textContent = ex.message; save.disabled = false; }
  });
  const dlg = sheet('Numbered shelves', form);
  prefix.focus();
}

qIn.value = new URLSearchParams(location.search).get('q') || '';
loadAreas().catch((e) => toast(e.message));
if (!kiosk) loadActivity().catch(() => {});
if (qIn.value) doSearch();
