import { h, $, api, header, toast, pickSite } from './common.js';
import qrcode from '/static/vendor/qrcode.mjs';

header({ back: '/' });

// A4 with 10 mm page margin leaves 190 x 277 mm of labels.
const LAYOUTS = [
  { id: '1x2', cols: 1, rows: 2, fs: 9, name: '2 per page: 1 × 2 (extra large, ~190 × 138 mm)' },
  { id: '2x3', cols: 2, rows: 3, fs: 5.5, name: '6 per page: 2 × 3 (large, ~95 × 92 mm)' },
  { id: '3x4', cols: 3, rows: 4, fs: 4.2, name: '12 per page: 3 × 4 (medium, ~63 × 69 mm)' },
  { id: '4x6', cols: 4, rows: 6, fs: 3.4, name: '24 per page: 4 × 6 (small, ~47 × 46 mm)' },
  { id: '4x8', cols: 4, rows: 8, fs: 3, name: '32 per page: 4 × 8 (tiny, ~47 × 35 mm)' },
];
let areas = [];
const selected = new Set();

function qrSvg(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const q = 2; // quiet zone in modules
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `${-q} ${-q} ${n + 2 * q} ${n + 2 * q}`);
  svg.setAttribute('shape-rendering', 'crispEdges');
  const bg = document.createElementNS(ns, 'rect');
  for (const [k, v] of Object.entries({ x: -q, y: -q, width: n + 2 * q, height: n + 2 * q, fill: '#fff' })) bg.setAttribute(k, v);
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', '#000');
  svg.append(bg, path);
  return svg;
}

function renderSheets() {
  const L = LAYOUTS.find((l) => l.id === $('#layout').value);
  const per = L.cols * L.rows;
  const cw = 190 / L.cols, ch = 277 / L.rows;
  const nameH = L.fs * 1.15 * 2 + L.fs * 0.8 + 3; // mm, rough: two name lines + location
  const qr = Math.max(15, Math.min(cw - 4, ch - nameH - 3));
  const list = areas.filter((a) => selected.has(a.id));
  const sheets = [];
  for (let i = 0; i < list.length; i += per) {
    const sheet = h('div', { class: 'sheet' });
    sheet.style.setProperty('--cols', L.cols);
    sheet.style.setProperty('--rows', L.rows);
    sheet.style.setProperty('--qr', qr + 'mm');
    sheet.style.setProperty('--fs', L.fs + 'mm');
    for (const a of list.slice(i, i + per)) {
      sheet.append(h('div', { class: 'label' }, qrSvg(`${location.origin}/a/${a.id}`),
        h('div', { class: 'lname' }, a.name), a.location ? h('div', { class: 'lloc' }, a.location) : null));
    }
    sheets.push(sheet);
  }
  $('#sheets').classList.toggle('guides', $('#guides').checked);
  $('#sheets').replaceChildren(...(sheets.length ? sheets : [h('p', { class: 'muted' }, 'Select at least one area.')]));
  $('#sel-count').textContent = `(${selected.size} of ${areas.length})`;
}

function renderPicks() {
  $('#picks').replaceChildren(...areas.map((a) => {
    const cb = h('input', { type: 'checkbox', checked: selected.has(a.id), onchange: () => {
      cb.checked ? selected.add(a.id) : selected.delete(a.id);
      renderSheets();
    } });
    return h('label', { class: 'pick' }, cb, h('span', {}, a.name, a.location ? h('span', { class: 'muted small' }, ' · ' + a.location) : null));
  }));
}

$('#layout').replaceChildren(...LAYOUTS.map((l) => h('option', { value: l.id, selected: l.id === '3x4' }, l.name)));
$('#layout').onchange = renderSheets;
$('#guides').onchange = renderSheets;
$('#all').onclick = () => { areas.forEach((a) => selected.add(a.id)); renderPicks(); renderSheets(); };
$('#none').onclick = () => { selected.clear(); renderPicks(); renderSheets(); };
$('#print').onclick = () => window.print();

api('/api/sites').then(async (d) => {
  const site = pickSite(d.sites);
  if (!site) throw new Error('Join or create a site first');
  $('#site-name').textContent = site.name;
  return api('/api/areas?site=' + site.id);
}).then((d) => {
  areas = d.areas;
  areas.forEach((a) => selected.add(a.id));
  renderPicks();
  renderSheets();
}).catch((e) => toast(e.message));
