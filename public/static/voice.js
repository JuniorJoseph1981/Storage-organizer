// Hands-free box control: "add 3 AA batteries", "remove two light bulbs", "undo".
// The microphone stays open; each spoken command is sent to the server to be turned into text.
// Typing (or the keyboard's dictation button) works as a fallback.
import { h, $, api, toast } from './common.js';
import { parseCommand, sameName, findItems, titleCase } from './voice-parse.js';
import { startMic, micSupported } from './voice-mic.js';

// ctx: { areaId, getItems(), reload(), canCreate }
export function openVoice(ctx) {
  if (document.getElementById('voice')) return;
  let active = false;       // listening mode on
  let speakOn = true;
  let speaking = false;
  let mic = null;
  let starting = false;
  let waiting = 0;          // clips being turned into text
  let quietTimer;
  let last = null;          // last item touched (for "one more")
  const undo = [];
  let chain = Promise.resolve();

  const state = h('span', { id: 'v-state' }, 'Starting…');
  const heard = h('div', { class: 'v-heard', 'aria-live': 'polite' }, 'Say: “add 3 AA batteries”');
  const log = h('ul', { class: 'v-log', 'aria-live': 'polite' });
  const text = h('input', { type: 'text', placeholder: 'Or type / dictate: remove 2 bulbs', autocomplete: 'off', enterKeyHint: 'go' });
  const speakBtn = h('button', { type: 'button', class: 'on', onclick: () => {
    speakOn = !speakOn; speakBtn.textContent = speakOn ? '🔊 Replies on' : '🔇 Replies off'; speakBtn.classList.toggle('on', speakOn);
    if (!speakOn) speechSynthesis?.cancel();
  } }, '🔊 Replies on');
  const micBtn = h('button', { type: 'button', class: 'primary', onclick: () => (active ? pause() : resume()) }, '⏸ Pause');
  const panel = h('div', { id: 'voice', class: 'voice', role: 'region', 'aria-label': 'Voice control' },
    h('div', { class: 'v-status' }, h('span', { class: 'dot' }), state),
    heard, log,
    h('form', { class: 'v-form', onsubmit: (e) => { e.preventDefault(); const t = text.value; text.value = ''; if (t.trim()) enqueue(t); } },
      text, h('button', { type: 'submit' }, 'Go')),
    h('div', { class: 'row' }, h('button', { type: 'button', onclick: () => enqueue('undo') }, '↩ Undo'), micBtn, speakBtn,
      h('button', { type: 'button', class: 'danger', onclick: close }, 'Close')),
    h('details', { class: 'small muted' }, h('summary', {}, 'What can I say?'),
      h('p', {}, '“Add 3 AA batteries” · “Put in two torches” · “Remove 2 light bulbs” · “Take out one tape measure” · “Used 4 screws” · “Set batteries to 10” · “One more” / “one less” (the last item) · “Undo” · “Stop listening”. Naming an item that isn’t in the box adds it as a new item.')));
  document.body.append(panel);
  document.body.classList.add('voicing');

  // Don't listen to our own spoken reply.
  function unmute() {
    clearTimeout(quietTimer);
    quietTimer = setTimeout(() => { speaking = false; mic?.mute(false); }, 300);
  }

  function say(msg, { speak = true, bad = false } = {}) {
    log.prepend(h('li', { class: bad ? 'bad' : '' }, (bad ? '✗ ' : '✓ ') + msg));
    while (log.children.length > 6) log.lastChild.remove();
    if (speak && speakOn && window.speechSynthesis) {
      try {
        speaking = true;
        clearTimeout(quietTimer);
        mic?.mute(true);
        speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(msg);
        u.lang = navigator.language || 'en-GB';
        u.onend = u.onerror = unmute;
        speechSynthesis.speak(u);
        // some browsers never fire onend; don't stay deaf
        quietTimer = setTimeout(unmute, 6000);
      } catch { unmute(); }
    }
  }

  const qtyWord = (n) => (n === 1 ? '' : n + ' ');

  async function handle(raw, spoken) {
    const cmd = parseCommand(raw);
    heard.textContent = '“' + raw.trim() + '”';
    const items = ctx.getItems();
    if (cmd.intent === 'stop') { say('Okay, stopping', { speak: false }); close(); return; }
    if (cmd.intent === 'undo') {
      const u = undo.pop();
      if (!u) return say('Nothing to undo', { bad: true });
      if (u.type === 'qty') { const r = await api(`/api/items/${u.id}/quantity`, { method: 'POST', body: { delta: -u.delta } }); say(`Undone. ${u.name} is now ${r.quantity}`); }
      else { await api('/api/items/' + u.id, { method: 'DELETE' }); say(`Undone. Removed ${u.name}`); }
      return ctx.reload();
    }
    // Chatter in the room is shown but not answered out loud.
    if (cmd.intent === 'unknown') return say(`Sorry, I didn’t get “${raw.trim()}”. Try: add 3 batteries`, { bad: true, speak: !spoken });

    // Adding only goes to an item with that very name; anything else becomes its own item.
    // Removing and setting may use a shorter name, as long as it can only mean one item.
    const shelf = cmd.shelf ?? null;
    if (shelf !== null && (!ctx.getShelves() || shelf > ctx.getShelves())) return say(`There is no shelf ${shelf} here`, { bad: true });
    const onShelf = (i) => shelf === null || i.shelf === shelf;
    const label = (i) => (i.shelf == null ? i.name : `${i.name} ${i.shelf ? 'on shelf ' + i.shelf : 'on top'}`);
    let target = null;
    if (!cmd.phrase) target = last && items.find((i) => i.id === last.id);
    else {
      const found = cmd.intent === 'add'
        ? items.filter((i) => sameName(cmd.phrase, i) && onShelf(i))
        : findItems(cmd.phrase, items.filter(onShelf));
      if (found.length > 1) return say(`Which one? ${found.slice(0, 4).map(label).join(', or ')}`, { bad: true });
      target = found[0];
    }
    if (!cmd.phrase && !target) return say('Which item? Say, for example, add 2 batteries', { bad: true });

    if (cmd.intent === 'add') {
      if (!target) {
        if (!ctx.canCreate) return say(`I can’t find ${cmd.phrase} in this box`, { bad: true });
        // The same thing on another shelf keeps the spelling and details it already has.
        const twin = items.find((i) => sameName(cmd.phrase, i));
        const name = twin ? twin.name : titleCase(cmd.phrase);
        const copy = twin ? { category: twin.category, detail: twin.detail, tags: twin.tags, vintage: twin.vintage, drink_by: twin.drink_by } : {};
        const r = await api(`/api/areas/${ctx.areaId}/items`, { method: 'POST', body: { ...copy, name, quantity: cmd.qty, shelf } });
        undo.push({ type: 'create', id: r.id, name });
        await ctx.reload();
        last = ctx.getItems().find((i) => i.id === r.id) || null;
        return say(`Added new item ${name}, ${cmd.qty}${shelf === null ? '' : shelf ? ', on shelf ' + shelf : ', on top'}`);
      }
      const r = await api(`/api/items/${target.id}/quantity`, { method: 'POST', body: { delta: cmd.qty } });
      undo.push({ type: 'qty', id: target.id, delta: cmd.qty, name: target.name });
      last = target;
      await ctx.reload();
      return say(`Added ${qtyWord(cmd.qty)}${target.name}. Now ${r.quantity}`);
    }

    if (!target) return say(`I can’t find ${cmd.phrase} in this box`, { bad: true });
    let delta;
    if (cmd.intent === 'set') delta = cmd.qty - target.quantity;
    else delta = -Math.min(cmd.qty, target.quantity);
    if (delta === 0) return say(cmd.intent === 'set' ? `${target.name} is already ${target.quantity}` : `No ${target.name} left to remove`, { bad: cmd.intent !== 'set' });
    const r = await api(`/api/items/${target.id}/quantity`, { method: 'POST', body: { delta } });
    undo.push({ type: 'qty', id: target.id, delta, name: target.name });
    last = target;
    await ctx.reload();
    const short = cmd.intent === 'remove' && cmd.qty > -delta ? ` (only had ${-delta})` : '';
    return say(cmd.intent === 'set' ? `${target.name} set to ${r.quantity}` : `Removed ${qtyWord(-delta)}${target.name}${short}. Now ${r.quantity}`);
  }

  // One command at a time, in order, even if you speak quickly.
  function enqueue(raw) {
    chain = chain.then(() => handle(raw)).catch(oops);
  }
  function oops(e) { try { say(e.message || 'Something went wrong', { bad: true }); } catch {} }

  // Spoken clips are turned into text in parallel but acted on in the order they were said.
  function hear(audio) {
    waiting++;
    showState();
    const heardText = api('/api/transcribe', { method: 'POST', body: { audio, area_id: ctx.areaId } });
    heardText.catch(() => {});
    chain = chain.then(async () => {
      try {
        const { text: said } = await heardText;
        if (said && panel.isConnected) await handle(said, true);
      } finally { waiting--; showState(); }
    }).catch(oops);
  }

  function setState(msg, listening) { state.textContent = msg; panel.classList.toggle('listening', !!listening); }
  function showState(talking) {
    if (!active) return setState('Paused', false);
    setState(talking ? 'Hearing you…' : waiting ? 'Working…' : 'Listening…', true);
  }

  function pause() {
    active = false;
    micBtn.textContent = '🎤 Resume';
    mic?.stop();
    mic = null;
    setState('Paused', false);
    speechSynthesis?.cancel();
  }

  async function resume() {
    if (starting) return;
    starting = true;
    active = true;
    micBtn.textContent = '⏸ Pause';
    setState('Starting…', false);
    try {
      const started = await startMic({ onClip: hear, onSpeech: showState });
      if (!active || !panel.isConnected) started.stop();
      else { mic = started; mic.mute(speaking); showState(); }
    } catch (e) {
      active = false;
      micBtn.textContent = '🎤 Start';
      if (e.name === 'NotAllowedError' || e.name === 'SecurityError') {
        setState('Microphone blocked', false);
        heard.textContent = 'Allow the microphone for this site (browser settings), or type commands below.';
      } else if (e.name === 'NotFoundError') setState('No microphone found', false);
      else setState('Tap Start to use the microphone', false);
    } finally { starting = false; }
  }

  function close() {
    pause();
    panel.remove();
    document.body.classList.remove('voicing');
  }

  if (micSupported) resume();
  else { setState('No microphone in this browser', false); micBtn.hidden = true; heard.textContent = 'Type or use your keyboard’s microphone button to dictate a command.'; }
  return { close };
}
