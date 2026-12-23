// Hands-free box control: "add 3 AA batteries", "remove two light bulbs", "undo".
// Uses the browser's built-in speech recognition (no extra service in this app) with a typed/dictated fallback.
import { h, $, api, toast } from './common.js';
import { parseCommand, matchItem, titleCase } from './voice-parse.js';

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
export const voiceSupported = !!SR;

// ctx: { areaId, getItems(), reload(), canCreate }
export function openVoice(ctx) {
  if (document.getElementById('voice')) return;
  let active = false;       // listening mode on
  let speakOn = true;
  let speaking = false;
  let recog = null;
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
  const micBtn = h('button', { type: 'button', class: 'primary', onclick: () => (active && recog ? pause() : resume()) }, '⏸ Pause');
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

  function say(msg, { speak = true, bad = false } = {}) {
    log.prepend(h('li', { class: bad ? 'bad' : '' }, (bad ? '✗ ' : '✓ ') + msg));
    while (log.children.length > 6) log.lastChild.remove();
    if (speak && speakOn && window.speechSynthesis) {
      try {
        try { recog && recog.abort(); } catch {}
        speaking = true;
        speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(msg);
        u.lang = navigator.language || 'en-GB';
        u.onend = u.onerror = () => { speaking = false; if (active) startRecog(); };
        speechSynthesis.speak(u);
        // some browsers never fire onend; don't stay deaf
        setTimeout(() => { if (speaking) { speaking = false; if (active && !recog) startRecog(); } }, 6000);
      } catch { speaking = false; }
    }
  }

  const qtyWord = (n) => (n === 1 ? '' : n + ' ');

  async function handle(raw) {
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
    if (cmd.intent === 'unknown') return say(`Sorry, I didn’t get “${raw.trim()}”. Try: add 3 batteries`, { bad: true });

    let target = cmd.phrase ? matchItem(cmd.phrase, items) : last && items.find((i) => i.id === last.id);
    if (!cmd.phrase && !target) return say('Which item? Say, for example, add 2 batteries', { bad: true });

    if (cmd.intent === 'add') {
      if (!target) {
        if (!ctx.canCreate) return say(`I can’t find ${cmd.phrase} in this box`, { bad: true });
        const name = titleCase(cmd.phrase);
        const r = await api(`/api/areas/${ctx.areaId}/items`, { method: 'POST', body: { name, quantity: cmd.qty } });
        undo.push({ type: 'create', id: r.id, name });
        await ctx.reload();
        last = ctx.getItems().find((i) => i.id === r.id) || null;
        return say(`Added new item ${name}, ${cmd.qty}`);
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
    chain = chain.then(() => handle(raw)).catch((e) => { try { say(e.message || 'Something went wrong', { bad: true }); } catch {} });
  }

  function setState(msg, listening) { state.textContent = msg; panel.classList.toggle('listening', !!listening); }

  function startRecog() {
    if (!active || speaking || !SR) return;
    try {
      recog = new SR();
      recog.lang = navigator.language || 'en-GB';
      recog.continuous = true;
      recog.interimResults = false;
      recog.maxAlternatives = 1;
      recog.onstart = () => setState('Listening…', true);
      recog.onresult = (e) => {
        for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) enqueue(e.results[i][0].transcript);
      };
      recog.onerror = (e) => {
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
          active = false;
          setState('Microphone blocked', false);
          heard.textContent = 'Allow the microphone for this site (browser settings), or type commands below. On iPhone, voice may not work in the installed home-screen app; open the site in Safari instead.';
        } else if (e.error === 'audio-capture') { active = false; setState('No microphone found', false); }
        else if (e.error === 'network') { active = false; setState('Speech service unreachable. Type commands instead.', false); }
      };
      recog.onend = () => { recog = null; if (active && !speaking) setTimeout(startRecog, 250); else if (!active) setState('Paused', false); };
      recog.start();
    } catch (e) { setState('Could not start the microphone', false); }
  }

  function pause() { active = false; micBtn.textContent = '🎤 Resume'; setState('Paused', false); try { recog && recog.abort(); } catch {} speechSynthesis?.cancel(); }
  function resume() { active = true; micBtn.textContent = '⏸ Pause'; startRecog(); }
  function close() {
    active = false;
    try { recog && recog.abort(); } catch {}
    speechSynthesis?.cancel();
    panel.remove();
    document.body.classList.remove('voicing');
  }

  if (SR) resume();
  else { setState('Voice not supported in this browser', false); micBtn.hidden = true; heard.textContent = 'Type or use your keyboard’s microphone button to dictate a command.'; toast('This browser has no speech recognition'); }
  return { close };
}
