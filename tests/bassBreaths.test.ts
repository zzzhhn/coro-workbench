import { expect, it } from 'vitest';
import { releaseBassPulses } from '../src/lib/bassBreaths';
import { vocalPhrases } from '../src/lib/vocalBreathing';
import { recording } from './fixtures/vocalRecording';

function passage(durations = [0.5, 0.5, 0.5, 0.5, 0.875, 0.625, 0.5], repeats = 9) {
  const p = recording(110).parts[2];
  let start = 0;
  p.notes = Array.from({ length: repeats }, () => durations)
    .flat()
    .map((duration, i) => {
      const n = {
        id: 'attack-' + i,
        start,
        duration,
        midi: i % 2 ? 43 : 45,
        velocity: 0.72,
        origin: 'arranged' as const,
        lyric: 'dn',
      };
      start += duration;
      return n;
    });
  return p;
}

it.each([106, 110, 116])('allows real time to inhale in a fast bass line at %i BPM', (tempo) => {
  const p = tempo > 115 ? passage([0.5, 0.5, 0.5, 0.5, 1.125, 0.375, 0.5]) : passage();
  const old = structuredClone(p);
  expect(vocalPhrases(p.notes, tempo)).toHaveLength(1);
  const edits = releaseBassPulses(p, tempo, 10);
  expect(edits).toBeGreaterThanOrEqual(1);
  const phrases = vocalPhrases(p.notes, tempo);
  expect(phrases.length).toBe(edits + 1);
  expect(Math.max(...phrases.map((r) => ((r.end - r.start) * 60) / tempo))).toBeLessThanOrEqual(10);
  expect(p.notes).toHaveLength(old.notes.length);
  p.notes.forEach((n, i) => {
    expect({ ...n, duration: old.notes[i].duration }).toEqual(old.notes[i]);
    expect(n.duration).toBeLessThanOrEqual(old.notes[i].duration);
    expect((n.duration * 60) / tempo).toBeGreaterThanOrEqual(0.13);
  });
  expect(releaseBassPulses(p, tempo, 10)).toBe(0);
});
it.each([
  'lead',
  'lyric',
  'evidence',
  'manual',
  'tie',
  'speech',
  'rests already adequate',
  'all short',
  'overlap',
  'no way through',
])('leaves %s untouched', (reason) => {
  const p = reason === 'all short' ? passage([0.5, 0.25, 0.25], 30) : passage();
  const n = p.notes[4];
  if (reason === 'lead') p.role = 'lead';
  if (reason === 'lyric') n.lyric = 'beyond';
  if (reason === 'evidence') n.sourceRef = 'part-1';
  if (reason === 'manual') n.origin = 'manual';
  if (reason === 'tie') n.tieTo = p.notes[5].id;
  if (reason === 'speech') n.vocalDelivery = 'spoken';
  if (reason === 'rests already adequate') p.notes = p.notes.filter((_, i) => i % 10 !== 3 && i % 10 !== 4);
  if (reason === 'overlap') n.duration = 3;
  if (reason === 'no way through')
    p.notes = p.notes.map((m, i) => (i > 6 ? { ...m, start: 4 + (i - 7) * 0.5, duration: 0.5 } : m));
  const old = structuredClone(p);
  expect(releaseBassPulses(p, 110, 10)).toBe(0);
  expect(p).toEqual(old);
});

it('leaves a passage unresolved when the only available release would leave less than 130 ms', () => {
  const p = passage(),
    before = structuredClone(p);
  expect(releaseBassPulses(p, 116, 10)).toBe(0);
  expect(p).toEqual(before);
});
