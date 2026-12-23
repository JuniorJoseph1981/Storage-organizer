// Keeps the microphone open and cuts the sound into one clip per spoken command.
// (Phone browsers' built-in recognition stops and restarts itself, which clicks and drops the first word.)

const RATE = 16000;
const PRE_ROLL = 0.5;   // seconds kept from before the voice is noticed, so the first word is whole
const HANG = 0.9;       // seconds of quiet that ends a command
const MIN_VOICE = 0.2;  // shorter noises (clinks, knocks) are ignored
const MAX_CLIP = 10;

export const micSupported = !!(navigator.mediaDevices?.getUserMedia && (window.AudioContext || window.webkitAudioContext));

// onClip(base64Wav), onSpeech(true|false). Returns { stop(), mute(bool) }.
export async function startMic({ onClip, onSpeech }) {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx(); // created before any await, while we still count as part of the tap
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 500))]);
    if (ctx.state !== 'running') throw new Error('suspended');
  } catch (e) {
    stream?.getTracks().forEach((t) => t.stop());
    ctx.close();
    throw e;
  }
  const source = ctx.createMediaStreamSource(stream);
  const node = ctx.createScriptProcessor(2048, 1, 1);
  const block = 2048 / ctx.sampleRate;
  let pre = [];
  let clip = null;
  let voiced = 0;
  let quiet = 0;
  let loudRun = 0;
  let noise = 0.005;
  let muted = false;

  const reset = () => { if (clip) onSpeech(false); clip = null; pre = []; voiced = quiet = loudRun = 0; };

  node.onaudioprocess = (e) => {
    if (muted) return;
    const data = new Float32Array(e.inputBuffer.getChannelData(0));
    let sum = 0;
    for (const v of data) sum += v * v;
    const level = Math.sqrt(sum / data.length);
    const loud = level > Math.max(0.012, noise * 3);
    if (!clip) {
      // follow the room's background level: down quickly, up slowly
      noise += (level - noise) * (level < noise ? 0.3 : 0.02);
      pre.push(data);
      if (pre.length * block > PRE_ROLL) pre.shift();
      loudRun = loud ? loudRun + 1 : 0;
      if (loudRun >= 2) { clip = pre; pre = []; voiced = loudRun * block; quiet = 0; onSpeech(true); }
      return;
    }
    clip.push(data);
    if (loud) { voiced += block; quiet = 0; } else quiet += block;
    if (quiet >= HANG || clip.length * block >= MAX_CLIP) {
      const done = clip;
      const enough = voiced >= MIN_VOICE;
      // a clip that runs to the limit is steady noise: treat it as the new background level
      if (quiet < HANG) noise = level;
      reset();
      if (enough) onClip(toWavBase64(done, ctx.sampleRate));
    }
  };
  source.connect(node);
  node.connect(ctx.destination); // required for onaudioprocess; the output stays silent

  return {
    mute(v) { muted = v; if (v) reset(); },
    stop() {
      node.onaudioprocess = null;
      source.disconnect();
      node.disconnect();
      stream.getTracks().forEach((t) => t.stop());
      ctx.close();
    },
  };
}

// Down-sample to 16 kHz mono 16-bit WAV, base64.
function toWavBase64(blocks, fromRate) {
  const input = new Float32Array(blocks.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of blocks) { input.set(b, at); at += b.length; }
  const step = fromRate / RATE;
  const length = Math.floor(input.length / step);
  const view = new DataView(new ArrayBuffer(44 + length * 2));
  const str = (o, s) => { for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); view.setUint32(4, 36 + length * 2, true); str(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true); view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  str(36, 'data'); view.setUint32(40, length * 2, true);
  for (let i = 0; i < length; i++) {
    const from = Math.floor(i * step);
    const to = Math.max(from + 1, Math.floor((i + 1) * step));
    let v = 0;
    for (let j = from; j < to; j++) v += input[j];
    v = Math.max(-1, Math.min(1, v / (to - from)));
    view.setInt16(44 + i * 2, v * 32767, true);
  }
  const bytes = new Uint8Array(view.buffer);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
