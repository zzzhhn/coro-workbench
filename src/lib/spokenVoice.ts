import { mouthAttack, popVowel, vowelShape } from './popVoice';
import type { NoteEvent } from './types';

export const SPEECH_RATE = 16000;

// Broad vowel colours, deliberately independent of the score's pitch and key.
const bands: Record<string, number[]> = {
  a: [820, 1430, 2750],
  e: [570, 2040, 2980],
  i: [390, 2320, 3000],
  o: [550, 1020, 2620],
  u: [360, 970, 2450],
  eo: [680, 1290, 2700],
  eu: [410, 1550, 2610],
};

// A vowel plus a written semivowel on one rhythm note (e.g. ah-yah).
// The singer moves the mouth through /w/ or /j/ on the same breath.
// Ordinary word hyphens and separate notes still have their own attacks.
function joinedVowels(text: string) {
  const pair = /^([aeiou]h?|ee|oo)-([wy])([aeiou]h?|ee|oo)$/.exec(text.trim().toLowerCase());
  if (!pair) return;
  const formants = (s: string) => bands[s === 'ee' ? 'i' : s === 'oo' ? 'u' : s[0]];
  return [formants(pair[1]), pair[2] === 'w' ? bands.u : bands.i, formants(pair[3])];
}

// The sung bank has only five vowels. Here we can also distinguish a rounded
// vowel from 어 and give 여 an audible glide. Do not retune the sung samples.
function mouth(note: NoteEvent) {
  const text = note.lyric?.trim().normalize('NFC') ?? '';
  const { open, close } = vowelShape(note);
  const initial = text.charCodeAt(0) - 0xac00;
  const medial = initial >= 0 && initial < 11172 ? Math.floor(initial / 28) % 21 : -1;
  const key = medial === 4 || medial === 6 ? 'eo' : medial === 18 ? 'eu' : medial === 13 ? 'u' : popVowel(text);
  const from = medial === 6 || medial === 2 ? bands.i : open ? bands.u : undefined;
  return { from, to: bands[key], open, close: close || (medial >= 0 && initial % 28 === 8) };
}

/** A mouth-rhythm guide, not intelligible text-to-speech. Excite short
 * resonances with breath and irregular pulses, never a held musical note.
 * Fixed-rate generation also keeps real-time and offline renders in sync. */
export function speakRhythm(note: NoteEvent, gate: number): Float32Array {
  const joined = joinedVowels(note.lyric ?? '');
  const air = note.vocalDelivery === 'spoken' && note.unvoicedPickup === true;
  const length = Math.max(0, Math.floor(Math.min(air ? .18 : joined ? .78 : .42, gate * .985) * SPEECH_RATE));
  const wave = new Float32Array(length);
  if (length < 3) return wave;
  const { from, to, open, close } = mouth(note);
  const onset = mouthAttack({ ...note, vocalDelivery: undefined });
  let seed = (0xa17 + Math.round(note.start * 960)) >>> 0;
  function random() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2147483648 - 1;
  }

  const body = new Float32Array(length);
  let phase = 0, speed = 1;
  const upward = random() > .4;
  const step = (218 + 18 * random()) / SPEECH_RATE;
  const consonant = onset ? Math.min(onset.length * SPEECH_RATE, length * .35) : 0;
  for (let i = 0; i < length; i++) {
    const u = i / length;
    phase += speed * step * (upward ? .88 + .25 * u : 1.15 - .36 * u);
    if (phase >= 1) {
      speed = 1 + .096 * random();
      phase--;
    }
    const pulse = phase < .5 ? Math.sin(phase * 4 * Math.PI) : 0;
    body[i] = air ? random() * (.45 - .3 * u) : pulse * (.51 - .32 * u) + random() * (.15 + .23 * u * u);
  }
  function resonance(frequency: number, width: number, gain: number, start?: number, band?: number) {
    const burst = start === undefined;
    const radius = Math.exp(-Math.PI * width / SPEECH_RATE);
    const coefficient = (hz: number) => 2 * radius * Math.cos(2 * Math.PI * hz / SPEECH_RATE);
    const a = coefficient(frequency);
    const glide = burst ? 0 : coefficient(start) - a;
    const path = joined && band !== undefined ? joined.map(f => coefficient(f[band])) : undefined;
    const b = radius * radius;
    let prev = 0, older = 0;
    for (let i = 0; i < length; i++) {
      const t = i / (length - 1);
      const source = burst ? random() * Math.max(0, 1 - i / consonant) : body[i];
      let center = a + glide * Math.max(0, 1 - t * 3);
      if (path) {
        const k = t < .42 ? 0 : 1;
        const u = k === 0 ? Math.max(0, (t - .2) / .22) : Math.min(1, (t - .42) / .24);
        center = path[k] + (path[k + 1] - path[k]) * u * u * (3 - 2 * u);
      }
      const next = source + center * prev - b * older;
      older = prev;
      prev = next;
      const clarity = burst ? 1 : Math.min(1, i / (consonant + 1),
        open ? .33 + 3 * t : 1, close ? .21 + 2.4 * (1 - t) : 1);
      wave[i] += gain * next * clarity;
    }
  }
  const start = (i: number) => from?.[i] ?? to[i] * 1.075;
  resonance(to[0], 145, .6, start(0), 0);
  resonance(to[1], 200, 1.56, start(1), 1);
  resonance(to[2], 290, 1.88, start(2), 2);
  if (onset) resonance(onset.frequency, 2050, onset.level * 13);
  let power = 0;
  for (let i = 0; i < length; i++) {
    const t = i / (length - 1);
    wave[i] *= Math.min(1, i / 108, t * 16, 4.6 * (1 - t)) * (1 - .43 * t);
    power += wave[i] * wave[i];
  }
  const scale = (air ? .025 : .05) / Math.sqrt(Math.max(power / length, 1e-8));
  for (let i = 0; i < length; i++) wave[i] *= scale;
  return wave;
}
