import { parseCommand as P, findItems as F, sameName as S } from '../public/static/voice-parse.js';
let bad = 0;
const eq = (got, want, label) => { const g = JSON.stringify(got), w = JSON.stringify(want); if (g !== w) { bad++; console.log('FAIL', label, '\n  got ', g, '\n  want', w); } };
const c = (t) => { const r = P(t); return [r.intent, r.qty ?? null, r.phrase ?? null]; };
eq(c('add 3 AA batteries'), ['add', 3, 'aa batteries'], 'add 3');
eq(c('Add three AA batteries to the box'), ['add', 3, 'aa batteries'], 'add three to box');
eq(c('put in two light bulbs'), ['add', 2, 'light bulbs'], 'put in');
eq(c('remove 2 light bulbs'), ['remove', 2, 'light bulbs'], 'remove');
eq(c('take out one torch'), ['remove', 1, 'torch'], 'take out');
eq(c('take a torch out of the box'), ['remove', 1, 'torch'], 'take a');
eq(c('add a dozen screws'), ['add', 12, 'screws'], 'dozen');
eq(c('add twenty five screws'), ['add', 25, 'screws'], '25');
eq(c('add 2 of the tape measures'), ['add', 2, 'tape measures'], 'of the');
eq(c('add torch'), ['add', 1, 'torch'], 'default 1');
eq(c('plus two'), ['add', 2, ''], 'bare plus');
eq(c('two more batteries'), ['add', 2, 'batteries'], 'two more X');
eq(c('one less'), ['remove', 1, ''], 'one less');
eq(c('another battery'), ['add', 1, 'battery'], 'another');
eq(c('used 3 batteries'), ['remove', 3, 'batteries'], 'used');
eq(c('set batteries to 10'), ['set', 10, 'batteries'], 'set');
eq(c('undo')[0], 'undo', 'undo'); eq(c('stop listening')[0], 'stop', 'stop'); eq(c('hello there')[0], 'unknown', 'unknown');
eq(c('add 2 batteries please'), ['add', 2, 'batteries'], 'please');
const items = [
  { name: 'AA batteries', detail: 'Duracell', category: 'Batteries', tags: '' },
  { name: 'AAA batteries', detail: '', category: 'Batteries', tags: '' },
  { name: 'GU10 bulb', detail: 'warm white', category: 'Light bulbs', tags: '' },
  { name: 'E27 bulb', detail: '', category: 'Light bulbs', tags: '' },
  { name: 'Torch', detail: 'wind-up', category: 'Tools', tags: '' },
  { name: 'Tape measure', detail: '5m', category: 'Tools', tags: '' },
];
const m = (p) => F(p, items).map((i) => i.name);
eq(m('aa batteries'), ['AA batteries'], 'exact'); eq(m('aaa battery'), ['AAA batteries'], 'aaa singular');
eq(m('g u 10 bulbs'), ['GU10 bulb'], 'spaced letters'); eq(m('gu10'), ['GU10 bulb'], 'partial');
eq(m('light bulbs'), ['GU10 bulb', 'E27 bulb'], 'category words are ambiguous');
eq(m('torches'), ['Torch'], 'plural'); eq(m('tape measures'), ['Tape measure'], 'plural 2');
eq(m('hammer'), [], 'no match'); eq(m('warm white bulb'), ['GU10 bulb'], 'detail words');
const bulbs = [{ name: 'Bulbs' }, { name: 'Zigbee Bulbs' }, { name: 'Wi-Fi Color Changing E27 Bulbs' }, { name: 'E27 Bulbs' }];
const same = (p) => bulbs.filter((i) => S(p, i)).map((i) => i.name);
eq(same('bulbs'), ['Bulbs'], 'plain bulbs only');
eq(same('zigbee bulb'), ['Zigbee Bulbs'], 'zigbee');
eq(same('wifi colour changing e 27 bulbs'), ['Wi-Fi Color Changing E27 Bulbs'], 'wifi spelled differently');
eq(same('wifi bulbs'), [], 'a new kind is not merged');
eq(F('e27 bulbs', bulbs).map((i) => i.name), ['E27 Bulbs'], 'exact wins');
eq(F('e27', bulbs).map((i) => i.name), ['Wi-Fi Color Changing E27 Bulbs', 'E27 Bulbs'], 'both E27');
eq(F('zigbee bulbs', [{ name: 'Bulbs' }]), [], 'more specific than what is there');
const sh = (t) => { const r = P(t); return [r.intent, r.qty, r.phrase, r.shelf ?? null]; };
eq(sh('add 2 PTFE tubes to shelf 3'), ['add', 2, 'ptfe tubes', 3], 'to shelf');
eq(sh('Remove one bulb from shelf two.'), ['remove', 1, 'bulb', 2], 'from shelf');
eq(sh('add 1 PTFE tube on top'), ['add', 1, 'ptfe tube', 0], 'on top');
eq(sh('add 4 shelf brackets'), ['add', 4, 'shelf brackets', null], 'shelf as a word');
console.log(bad ? bad + ' FAILED' : 'voice parser OK'); process.exit(bad ? 1 : 0);
