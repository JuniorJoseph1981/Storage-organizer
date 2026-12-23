// Turns a spoken sentence into a command, and finds which item in the box it means.
// Pure functions (no DOM), so it can be tested in Node.

const NUM = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  a: 1, an: 1, couple: 2, pair: 2, dozen: 12,
};

// Reads a number from the front of the word list: "twenty five", "3", "a dozen". Returns [n, wordsUsed] or null.
function takeNumber(w) {
  if (!w.length) return null;
  const first = w[0].replace(/^x(?=\d)|x$/g, '');
  if (/^\d+$/.test(first)) return [Math.min(parseInt(first, 10), 99999), 1];
  if (!(first in NUM)) return null;
  if ((first === 'a' || first === 'an') && ['dozen', 'couple', 'pair'].includes(w[1])) return [NUM[w[1]], w[2] === 'of' ? 3 : 2];
  let n = NUM[first];
  let used = 1;
  if (n >= 20 && n % 10 === 0 && w[1] in NUM && NUM[w[1]] > 0 && NUM[w[1]] < 10 && w[1] !== 'a' && w[1] !== 'an') { n += NUM[w[1]]; used = 2; }
  if (w[used] === 'of' && (first === 'couple' || first === 'pair' || first === 'dozen')) used++;
  return [n, used];
}

const ADD = ['put in', 'put into', 'add', 'adding', 'added', 'put', 'plus', 'insert', 'store', 'stored', 'bought', 'got in', 'got', 'place', 'placed', 'restock', 'restocked', 'deposit'];
const REMOVE = ['take out', 'took out', 'taken out', 'pull out', 'pulled out', 'get rid of', 'got rid of', 'throw away', 'threw away', 'remove', 'removed', 'take', 'took', 'taken', 'minus', 'subtract', 'used', 'use', 'withdraw', 'delete', 'drop', 'grab', 'grabbed'];
const SET = ['set'];
const UNDO = /^(undo|cancel that|scratch that|oops|never mind|nevermind|go back)$/;
const STOP = /^(stop|stop listening|done|finish|finished|that's all|thats all|exit|close|quit)$/;

const lead = (words, list) => {
  const joined = words.join(' ');
  for (const v of list.slice().sort((a, b) => b.length - a.length)) {
    if (joined === v || joined.startsWith(v + ' ')) return v.split(' ').length;
  }
  return 0;
};

// -> { intent: 'add'|'remove'|'set'|'undo'|'stop'|'unknown', qty, phrase, text }
export function parseCommand(raw) {
  let text = String(raw || '').toLowerCase().replace(/[.,!?;:"]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text) return { intent: 'unknown', text };
  if (UNDO.test(text)) return { intent: 'undo', text };
  if (STOP.test(text)) return { intent: 'stop', text };

  // trailing filler: "... into the box", "... please"
  text = text
    .replace(/\b(in|into|to|from|out of|inside|on)\s+(the|this|that|my)?\s*(box|area|container|shelf|cupboard|drawer|tub|bin|crate|tote|fridge)\b.*$/, '')
    .replace(/\b(please|thanks|thank you)\b/g, '')
    .replace(/\s+/g, ' ').trim();
  let w = text.split(' ');

  // "two more batteries", "one less torch", "another battery"
  let m = text.match(/^(.+?)\s+(more|less|fewer)(?:\s+(.*))?$/);
  if (m) {
    const n = takeNumber(m[1].split(' '));
    if (n && n[1] === m[1].split(' ').length) return { intent: m[2] === 'more' ? 'add' : 'remove', qty: n[0], phrase: (m[3] || '').replace(/^of\s+/, '').trim(), text };
  }
  if (w[0] === 'another') return { intent: 'add', qty: 1, phrase: w.slice(1).join(' ').trim(), text };

  let intent = null;
  let k = lead(w, SET);
  if (k) intent = 'set';
  if (!intent && (k = lead(w, ADD))) intent = 'add';
  if (!intent && (k = lead(w, REMOVE))) intent = 'remove';
  if (!intent) return { intent: 'unknown', text };
  w = w.slice(k);
  if (w[0] === 'in' || w[0] === 'into' || w[0] === 'out' || w[0] === 'up') w = w.slice(1);

  if (intent === 'set') {
    // "set batteries to 5"
    const idx = w.lastIndexOf('to');
    if (idx < 1) return { intent: 'unknown', text };
    const n = takeNumber(w.slice(idx + 1));
    if (!n) return { intent: 'unknown', text };
    return { intent, qty: n[0], phrase: w.slice(0, idx).join(' ').replace(/^the\s+/, ''), text };
  }

  let qty = 1;
  const n = takeNumber(w);
  if (n) { qty = n[0]; w = w.slice(n[1]); }
  w = w.filter((x, i) => !(i === 0 && (x === 'of' || x === 'the' || x === 'some' || x === 'x')));
  if (w[0] === 'of') w = w.slice(1);
  if (w[0] === 'the') w = w.slice(1);
  return { intent, qty, phrase: w.join(' ').replace(/^(bottles?|cans?) of /, '').trim(), text };
}

// ---- matching a spoken name to an item in the box ----
const strip = (s) => s.replace(/[^a-z0-9]/g, '');
function norm(s) {
  return String(s || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean).map((t) => {
    if (t.length > 3 && t.endsWith('ies')) return t.slice(0, -3) + 'y';
    if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss')) return t.slice(0, -1);
    return t;
  });
}

export function scoreItem(phrase, item) {
  const p = norm(phrase);
  if (!p.length) return 0;
  const name = norm(item.name);
  const pS = strip(p.join(''));
  const nS = strip(name.join(''));
  if (!pS || !nS) return 0;
  if (pS === nS) return 100;
  if (nS.includes(pS) || pS.includes(nS)) return 80 - Math.min(20, Math.abs(nS.length - pS.length));
  const all = new Set([...name, ...norm(item.detail), ...norm(item.category), ...norm(item.tags)]);
  const nameSet = new Set(name);
  const hit = p.filter((t) => all.has(t) || [...all].some((a) => strip(a) === strip(t)));
  const coverage = hit.length / p.length;
  if (coverage < 0.66) return 0;
  const nameHit = p.filter((t) => nameSet.has(t)).length / p.length;
  return 45 * coverage + 15 * nameHit;
}

export function matchItem(phrase, items, threshold = 40) {
  let best = null;
  let bestScore = 0;
  for (const it of items) {
    const s = scoreItem(phrase, it);
    if (s > bestScore || (s === bestScore && best && it.name.length < best.name.length)) { best = it; bestScore = s; }
  }
  return bestScore >= threshold ? best : null;
}

export const titleCase = (s) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
