import { expect, it } from 'vitest';
import { recommendDraft, smallChoir } from '../src/lib/arrangementAdvisor';
import { generateArrangementVersion } from '../src/lib/arrangementVersions';
import { voiceDividedVowels } from '../src/lib/recordingParts';
import { recording } from './fixtures/vocalRecording';
import { validateProject } from '../src/lib/music';

function source() {
  const p = recording(68);
  const [lead, , bass] = p.parts;
  p.parts = [lead, bass];
  const a = p.source.analysis!;
  delete a.independentVocals;
  bass.notes = p.chords.flatMap(({ start }) =>
    [36, 40, 43, 45].map((midi, i) => ({
      id: 'step' + (start + i),
      start: start + i + (i === 1 ? 0.0625 : 0),
      midi,
      duration: i === 1 ? 0.9375 : 1,
      velocity: 0.7,
      origin: 'transcribed' as const,
    })),
  );
  a.ensembleColours = {
    version: 'ensemble-colours-1',
    partId: bass.id,
    bpm: p.tempo,
    offsetSeconds: 0,
    bars: p.chords.map((c) => ({
      start: c.start,
      chords: [structuredClone(c)],
      bass: structuredClone(bass.notes.filter((n) => n.start >= c.start && n.start < c.start + 4)),
      pitches: Array.from({ length: 8 }, () => [48, 52, 55, 57]),
    })),
  };
  return p;
}

it('lets an inner reply through a common vowel without moving the reply', () => {
  const p = source();
  const o = recommendDraft(p, p.parts[0], { ...smallChoir, A: 2 });
  const take = generateArrangementVersion(p, o).project;
  const alto = take.parts.find((v) => v.id === 'voice-a')!;
  const key = {
    id: 'lyrical-A-held',
    start: 0,
    duration: 4,
    midi: 64,
    velocity: 0.6,
    origin: 'arranged' as const,
  };
  const reply = { ...key, id: 'cue-A-1', start: 3, midi: 67, duration: 0.75, sourceRef: 'backing' };
  alto.notes = [{ ...key }];
  alto.range = [58, 65];
  take.parts = [alto, { ...alto, id: 'voice-a2', notes: [{ ...reply }] }];
  voiceDividedVowels(take);
  expect(take.parts[1].notes).toEqual([reply]);
  expect(alto.notes[0].duration).toBe(3);
  expect(alto.notes[0].start).toBe(0);
});

it.each([-1, 3])('follows a slow moving line even inside a sustained chord (%i)', (transpose) => {
  const p = source(),
    before = structuredClone(p);
  const options = { ...recommendDraft(p, p.parts[0], smallChoir), transpose };
  expect(options.engine).toBe('lyrical');
  const take = generateArrangementVersion(p, options).project;
  const low = take.parts.find((v) => v.role === 'bass')!;
  expect(low.notes.filter((n) => n.start < 4).map((n) => [n.start, (n.midi! - transpose) % 12])).toEqual([
    [0, 0],
    [1, 4],
    [2, 7],
    [3, 9],
  ]);
  expect(validateProject(take)).toEqual([]);
  expect(p).toEqual(before);
});

it('honours revised bass, clock, mutes, harmony and older arrangements', () => {
  const p = source();
  const o = recommendDraft(p, p.parts[0], smallChoir);
  const count = (s = p, options = o) =>
    generateArrangementVersion(s, options)
      .project.parts.find((v) => v.role === 'bass')!
      .notes.filter((n) => n.start < 4).length;
  expect(count()).toBe(4);
  expect(count(p, { ...o, recordingFeel: undefined })).toBe(1);
  for (const edit of [
    (s: typeof p) => {
      s.parts[1].notes[1].midi = 42;
    },
    (s: typeof p) => {
      s.parts[1].muted = true;
    },
    (s: typeof p) => {
      s.chords[0].symbol = 'C/E';
    },
    (s: typeof p) => {
      s.source.analysis!.rhythm!.offsetSeconds = -0.3;
    },
  ]) {
    const s = structuredClone(p);
    edit(s);
    expect(count(s)).toBe(1);
  }
});
