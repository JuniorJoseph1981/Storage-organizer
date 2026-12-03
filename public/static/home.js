import { h, $, api, header, areaForm, photoUrl, timeAgo, toast } from './common.js';

header();
const qIn = $('#q');
let seq = 0;

function areaCard(a) {
  return h('a', { class: 'card area-card', href: '/a/' + a.id },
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

// Group by category, then by item (same name+detail in several areas = one entry, one line per area).
function renderResults(data, q) {
  const box = $('#results');
  const cats = new Map();
  for (const it of data.items) {
    const catKey = (it.category || 'Other').toLowerCase();
    if (!cats.has(catKey)) cats.set(catKey, { label: it.category || 'Other', items: new Map() });
    const cat = cats.get(catKey);
    const key = (it.name + '|' + it.detail).toLowerCase();
    if (!cat.items.has(key)) cat.items.set(key, { name: it.name, detail: it.detail, where: [] });
    cat.items.get(key).where.push(it);
  }
  const out = [];
  if (data.areas.length) {
    out.push(h('div', { class: 'cat' }, h('h3', {}, 'Areas'), ...data.areas.map(areaCard)));
  }
  for (const cat of [...cats.values()].sort((a, b) => a.label.localeCompare(b.label))) {
    out.push(h('div', { class: 'cat' }, h('h3', {}, cat.label),
      ...[...cat.items.values()].map((it) => h('div', { class: 'res' },
        h('div', { class: 'nm' }, it.name), it.detail ? h('div', { class: 'muted small' }, it.detail) : null,
        h('ul', {}, ...it.where.map((w) => h('li', {},
          h('a', { href: '/a/' + w.area_id }, '📍 ', w.area_name, w.area_location ? h('span', { class: 'muted small' }, ' · ' + w.area_location) : null),
          h('span', { class: 'qty-pill' + (w.quantity === 0 ? ' zero' : '') }, '×' + w.quantity))))))));
  }
  if (!out.length) out.push(h('p', { class: 'muted' }, `Nothing found for “${q}”.`));
  box.replaceChildren(...out);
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
$('#add-area').onclick = () => areaForm(null, (id) => { location.href = '/a/' + id; });

qIn.value = new URLSearchParams(location.search).get('q') || '';
loadAreas().catch((e) => toast(e.message));
loadActivity().catch(() => {});
if (qIn.value) doSearch();
