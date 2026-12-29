import { describe, expect, it } from 'vitest';
import { speakRhythm, SPEECH_RATE } from '../src/lib/spokenVoice';

const note = { id: 'word', start: .75, midi: 58, lyric: 'hey', duration: .5, velocity: .8, vocalDelivery: 'spoken' as const };
const rms = (samples: Float32Array) =>
  Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length);

describe('pop rhythm cues', () => {
  it('keeps an unvoiced consonant short and soft without suppressing ordinary speech', () => {
    const pickup = { ...note, unvoicedPickup: true };
    const air = speakRhythm(pickup, .35);
    expect(air.length).toBeLessThan(.2 * SPEECH_RATE);
    expect(rms(air)).toBeGreaterThan(.01);
    expect(rms(air)).toBeLessThan(.65 * rms(speakRhythm(note, .35)));
    expect(air).toEqual(speakRhythm({ ...pickup, midi: 73 }, .35));
    expect(speakRhythm({ ...pickup, vocalDelivery: undefined }, .35)).toEqual(speakRhythm(note, .35));
  });
  it('moves through the glide of a joined vowel in one unpitched breath, without a second attack', () => {
    for (const [start, lyric] of [['eh', 'eh-weh'], ['ah', 'ah-yah'], ['oh', 'oh-wa']]) {
      const single = speakRhythm({ ...note, lyric: start }, .28);
      const linked = speakRhythm({ ...note, lyric }, .28);
      expect(linked.length).toEqual(single.length);
      expect(rms(linked.map((x,i)=>x-single[i]))).toBeGreaterThan(.014);
      expect(linked).toEqual(speakRhythm({ ...note, lyric, midi: 80 }, .28));
      for (let ms=60; ms<=190; ms+=15) {
        const pos = Math.floor(ms*SPEECH_RATE/1000);
        expect(rms(linked.subarray(pos,pos+320))).toBeGreaterThan(.006);
      }
      expect(linked[0]).toBeCloseTo(0);
      expect(linked.at(-1)).toBeCloseTo(0);
      expect(Math.max(...linked.map(Math.abs))).toBeLessThan(.8);
    }
    expect(speakRhythm({ ...note, lyric:'eh-weh' }, .6).length).toBeGreaterThan(.55*SPEECH_RATE);
    expect(speakRhythm({ ...note, lyric:'one-way' }, .6).length).toBeLessThan(.5*SPEECH_RATE);
  });

  it('does not turn the recoverable MIDI candidate into a melody or randomize repeated playback', () => {
    const high = { ...note, midi: 84 };
    expect(speakRhythm(note, .19)).toEqual(speakRhythm(high, .19));
    expect(speakRhythm(note, .19)).not.toEqual(speakRhythm({ ...note, lyric: 'we' }, .19));
  });

  it('keeps a rounded vowel, a more open vowel and a glide distinct without reading a pitch', () => {
    const words = ['우', '어', '여', '오'];
    const cues = words.map(lyric => speakRhythm({ ...note, lyric }, .14));
    for (let i = 0; i < cues.length; i++) {
      for (const other of cues.slice(i + 1)) {
        const difference = rms(cues[i].map((x, j) => x - other[j]));
        expect(difference).toBeGreaterThan(.005);
      }
    }
  });

  it('has a bounded attack, a useful vowel and a clean release inside even a short gate', () => {
    for (const lyric of ['어', '한', '말', '바', '시', 'one', 'two', 'eh', 'weh', 'ts', undefined]) {
      for (const duration of [.055, .142, .31, 4]) {
        const pcm = speakRhythm({ ...note, start: 2.25, lyric }, duration);
        expect(pcm.length).toBeLessThanOrEqual(Math.min(duration, .5) * SPEECH_RATE);
        expect(pcm[0]).toBeCloseTo(0);
        expect(pcm.at(-1)).toBeCloseTo(0);
        expect(rms(pcm.subarray(0, SPEECH_RATE * .04))).toBeGreaterThan(.015);
        expect(rms(pcm)).toBeGreaterThan(.038);
        expect(rms(pcm)).toBeLessThan(.095);
        expect(Math.max(...pcm.map(Math.abs))).toBeLessThan(.72);
      }
    }
  });
});
