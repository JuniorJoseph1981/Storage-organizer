import { openVoice } from './voice.js';
import { h, $, api, header, areaForm, photoPicker, savePhoto, sheet, photoUrl, toast, kiosk, link, itemChips, rememberSite } from './common.js';

const FLAVOURS = ['fruity', 'citrus', 'berry', 'tropical', 'crisp', 'dry', 'sweet', 'light', 'full-bodied', 'oaky', 'spicy', 'floral', 'earthy', 'buttery', 'mineral', 'smoky'];
if (kiosk) document.body.classList.add('kiosk');

const areaId = location.pathname.split('/').pop();
header({ back: '/' });
if (kiosk) $('.fab-bar').hidden = true;  // the wall display has no editing or voice

let area = null;
let items = [];
const pending = new Map(); // item id -> number of in-flight +/- requests

async function load() {
  try {
    ({ area, items } = await api('/api/areas/' + areaId));
  } catch (e) {
    $('#top').replaceChildren(h('h1', {}, 'Area not found'), h('p', { class: 'muted' }, e.message), h('a', { class: 'btn', href: '/' }, 'Go home'));
    $('.fab-bar').hidden = true;
    return;
  }
  document.title = area.name + ' · Storage';
  if (!kiosk) rememberSite(area.site_id);
  render();
}

function render() {
  $('#top').replaceChildren(...[
    area.photo ? h('img', { class: 'hero', src: photoUrl(area.photo), alt: 'Photo of ' + area.name }) : null,
    h('div', { class: 'muted small' }, area.site_name),
    h('h1', {}, area.name),
    h('div', { class: 'muted' }, area.location ? '📍 ' + area.location : 'No location set'),
    area.notes ? h('p', {}, area.notes) : null,
    kiosk ? null : h('button', { type: 'button', class: 'link', onclick: () => areaForm(area, load) }, '✏️ Edit area'),
  ].filter(Boolean));

  const list = [];
  if (!items.length) list.push(h('p', { class: 'muted' }, 'Nothing stored here yet. Tap “Add item”.'));
  let lastCat = null;
  for (const it of items) {
    const cat = it.category || 'Other';
    if (cat.toLowerCase() !== lastCat) { list.push(h('div', { class: 'cat-head' }, cat)); lastCat = cat.toLowerCase(); }
    list.push(itemCard(it));
  }
  $('#items').replaceChildren(...list);

  $('#bottom').replaceChildren(items.length || kiosk ? '' : h('button', { class: 'danger', type: 'button', onclick: removeArea }, 'Delete this area'));
}

function itemCard(it) {
  const q = h('div', { class: 'q' + (it.quantity === 0 ? ' zero' : ''), 'aria-live': 'polite' }, it.quantity);
  const bump = (d) => async () => {
    if (d < 0 && it.quantity === 0) return;
    it.quantity = Math.max(0, it.quantity + d);
    q.textContent = it.quantity;
    q.classList.toggle('zero', it.quantity === 0);
    pending.set(it.id, (pending.get(it.id) || 0) + 1);
    try {
      const r = await api(`/api/items/${it.id}/quantity`, { method: 'POST', body: { delta: d } });
      if (pending.get(it.id) === 1) { it.quantity = r.quantity; q.textContent = r.quantity; q.classList.toggle('zero', r.quantity === 0); }
    } catch (e) { toast(e.message); load(); }
    finally { pending.set(it.id, pending.get(it.id) - 1); }
  };
  return h('div', { class: 'card item' },
    it.photo ? h('img', { class: 'thumb', src: photoUrl(it.photo), alt: '', loading: 'lazy' }) : null,
    h('div', { class: 'info', onclick: kiosk ? null : () => itemForm(it) },
      h('div', { class: 'nm' }, it.name),
      it.detail ? h('div', {}, it.detail) : null,
      (it.vintage || it.tags || it.drink_by) ? h('div', { class: 'chips' }, ...itemChips(it)) : null,
      it.notes ? h('div', { class: 'muted small' }, it.notes) : null),
    h('div', { class: 'stepper' },
      h('button', { type: 'button', 'aria-label': 'Remove one ' + it.name, onclick: bump(-1) }, '−'), q,
      h('button', { type: 'button', class: 'plus', 'aria-label': 'Add one ' + it.name, onclick: bump(1) }, '+')));
}

async function itemForm(it) {
  const editing = !!it;
  const [{ categories }, { areas }, { tags: known }] = await Promise.all([
    api('/api/categories?site=' + area.site_id), editing ? api('/api/areas?site=' + area.site_id) : { areas: [] }, api('/api/tags?site=' + area.site_id),
  ]).catch(() => [{ categories: [] }, { areas: [] }, { tags: [] }]);
  const nameIn = h('input', { type: 'text', value: it?.name || '', maxLength: 100, required: true, autocomplete: 'off' });
  const catIn = h('input', { type: 'text', value: it?.category || '', maxLength: 60, list: 'cat-list', placeholder: area.drinks ? 'e.g. Red wine, Champagne' : 'e.g. Light bulbs', autocomplete: 'off' });
  const detailIn = h('input', { type: 'text', value: it?.detail || '', maxLength: 200, placeholder: area.drinks ? 'e.g. Merlot, Bordeaux' : 'e.g. E27, Wi-Fi, colour changing', autocomplete: 'off' });
  const vintageIn = h('input', { type: 'text', value: it?.vintage || '', maxLength: 10, placeholder: 'e.g. 2019 or NV', autocomplete: 'off' });
  const drinkIn = h('input', { type: 'number', value: it?.drink_by ?? '', min: 1900, max: 2200, step: 1, inputMode: 'numeric', placeholder: 'year' });
  const tagsIn = h('input', { type: 'text', value: it?.tags ? it.tags.split(',').join(', ') : '', maxLength: 400, placeholder: 'e.g. cherry, oak, dry', autocomplete: 'off' });
  const current = () => tagsIn.value.split(/[,;]/).map((t) => t.trim().toLowerCase()).filter(Boolean);
  const suggestions = [...new Set([...known, ...FLAVOURS])].slice(0, 28);
  const chipBtns = suggestions.map((t) => {
    const b = h('button', { type: 'button', class: 'chip', onclick: () => {
      const now = current();
      tagsIn.value = (now.includes(t) ? now.filter((x) => x !== t) : [...now, t]).join(', ');
      sync();
    } }, t);
    return b;
  });
  const sync = () => { const now = current(); chipBtns.forEach((b, i) => b.classList.toggle('on', now.includes(suggestions[i]))); };
  tagsIn.addEventListener('input', sync);
  sync();
  const qtyIn = h('input', { type: 'number', value: it ? it.quantity : 1, min: 0, max: 99999, step: 1, inputMode: 'numeric', required: true });
  const notesIn = h('textarea', { maxLength: 1000 });
  notesIn.value = it?.notes || '';
  const areaSel = editing ? h('select', {}, ...areas.map((a) => h('option', { value: a.id, selected: a.id === area.id }, a.name))) : null;
  // Offered once a photo is chosen: read the label and fill in whatever is still empty.
  const fillNote = h('div', { class: 'small muted', 'aria-live': 'polite' });
  const fillBtn = h('button', { type: 'button', class: 'mt', hidden: true, onclick: fillFromPhoto }, '✨ Fill in details from photo');
  const picker = photoPicker({ current: photoUrl(it?.photo), onChange: () => { fillBtn.hidden = false; fillNote.textContent = ''; } });
  async function fillFromPhoto() {
    const blob = picker.state.blob;
    if (!blob) return;
    fillBtn.disabled = true;
    fillNote.textContent = 'Reading the label…';
    try {
      const image = await new Promise((ok, fail) => {
        const r = new FileReader();
        r.onload = () => ok(String(r.result).split(',')[1]);
        r.onerror = () => fail(new Error('Could not read that photo'));
        r.readAsDataURL(blob);
      });
      const { suggestion: s } = await api('/api/identify', { method: 'POST', body: { image, area_id: areaId } });
      for (const [input, value] of [[nameIn, s.name], [catIn, s.category], [detailIn, s.detail], [vintageIn, s.vintage], [tagsIn, s.flavours.join(', ')], [notesIn, s.notes]]) {
        if (!input.value.trim() && value) input.value = value;
      }
      sync();
      fillNote.textContent = 'Filled in by AI: please check it before saving.';
    } catch (e) { fillNote.textContent = e.message; }
    fillBtn.disabled = false;
  }
  const photoField = [h('label', {}, 'Photo ', h('small', {}, '(optional; a clear shot of the front label can fill in the details)')), picker.el, fillBtn, fillNote];
  const err = h('div', { class: 'err', role: 'alert' });
  const save = h('button', { class: 'primary', type: 'submit' }, 'Save');
  // Wine-only fields: shown on drinks sites, or where an item already has something in them.
  const drinks = area.drinks || !!(it && (it.tags || it.vintage || it.drink_by));
  const wine = (...els) => (drinks ? els : []);
  const form = h('form', {},
    ...(editing || !drinks ? [] : photoField),
    h('label', {}, 'Name'), nameIn,
    h('label', {}, 'Category ', h('small', {}, '(groups search results)')), catIn,
    h('datalist', { id: 'cat-list' }, ...categories.map((c) => h('option', { value: c }))),
    h('label', {}, 'Detail ', h('small', {}, '(size, colour, type…)')), detailIn,
    ...wine(
      h('label', {}, 'Vintage ', h('small', {}, '(optional)')), vintageIn,
      h('label', {}, 'Flavours ', h('small', {}, '(tap to add, searchable)')), tagsIn, h('div', { class: 'suggest' }, ...chipBtns),
      h('label', {}, 'Drink / use by year ', h('small', {}, '(optional)')), drinkIn),
    h('label', {}, 'Quantity'), qtyIn,
    areaSel ? [h('label', {}, 'Area'), areaSel] : null,
    h('label', {}, 'Notes ', h('small', {}, '(optional)')), notesIn,
    ...(editing && drinks ? photoField : []),
    ...(drinks ? [] : [h('label', {}, 'Photo ', h('small', {}, '(optional)')), picker.el]), err,
    h('div', { class: 'row mt' }, h('button', { type: 'button', onclick: () => dlg.close() }, 'Cancel'), save),
    editing ? h('div', { class: 'row mt' }, h('button', { type: 'button', class: 'danger', onclick: async () => {
      if (!confirm(`Delete “${it.name}”?`)) return;
      try { await api('/api/items/' + it.id, { method: 'DELETE' }); dlg.close(); toast('Deleted'); load(); } catch (e) { err.textContent = e.message; }
    } }, 'Delete item')) : null);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.textContent = '';
    save.disabled = true;
    try {
      const body = { name: nameIn.value, category: catIn.value, detail: detailIn.value, quantity: qtyIn.value, notes: notesIn.value, tags: tagsIn.value, vintage: vintageIn.value, drink_by: drinkIn.value };
      let id = it?.id;
      if (editing) {
        if (areaSel.value !== area.id) body.area_id = areaSel.value;
        await api('/api/items/' + id, { method: 'PUT', body });
      } else id = (await api(`/api/areas/${areaId}/items`, { method: 'POST', body })).id;
      await savePhoto(`/api/items/${id}/photo`, picker);
      dlg.close();
      load();
    } catch (ex) { err.textContent = ex.message; save.disabled = false; }
  });
  const dlg = sheet(editing ? 'Edit item' : 'Add item', form);
}

async function removeArea() {
  if (!confirm(`Delete the area “${area.name}”? Its printed QR code will stop working.`)) return;
  try { await api('/api/areas/' + areaId, { method: 'DELETE' }); location.href = '/'; } catch (e) { toast(e.message); }
}

$('#add-item').onclick = () => itemForm(null);
$('#voice-btn').onclick = () => openVoice({ areaId, getItems: () => items, reload: load, canCreate: true });
if (new URLSearchParams(location.search).get('voice') === '1' && !kiosk) setTimeout(() => $('#voice-btn').click(), 600);
load();
