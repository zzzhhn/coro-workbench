import { expect, it } from 'vitest';
import { recommendDraft, smallChoir } from '../src/lib/arrangementAdvisor';
import { generateArrangementVersion } from '../src/lib/arrangementVersions';
import { recording } from './fixtures/vocalRecording';

function strumming(tempo = 84) {
  const p = recording(tempo);
  const bass = p.parts[2];
  bass.notes = p.chords.flatMap((c) =>
    [0, 1, 2, 3].map((i) => ({
      id: 'low-guitar-' + (c.start + i),
      start: c.start + i,
      duration: 0.875,
      midi: 48,
      velocity: 0.6,
      origin: 'transcribed' as const,
    })),
  );
  const analysis = p.source.analysis!;
  analysis.quality!.accompanimentBassVersion = 'accompaniment-low-voice-1';
  analysis.ensembleColours = {
    version: 'ensemble-colours-1',
    partId: bass.id,
    bpm: tempo,
    offsetSeconds: 0,
    bars: p.chords.map((c) => ({
      start: c.start,
      bass: structuredClone(bass.notes.filter((n) => c.start <= n.start && n.start < c.start + 4)),
      chords: [structuredClone(c)],
      pitches: Array.from({ length: 8 }, () => [48, 64, 69]),
    })),
  };
  return p;
}

it.each([
  [82, -2],
  [109, 3],
])('lets the bass answer an exposed repeated low string (%i BPM)', (tempo, transpose) => {
  const s = strumming(tempo);
  const before = structuredClone(s);
  const opts = { ...recommendDraft(s, s.parts[0], smallChoir), transpose };
  const p = generateArrangementVersion(s, opts).project;
  const bass = p.parts.find((v) => v.role === 'bass')!;
  const first = bass.notes.filter((n) => n.start < 4);
  expect(first.map((n) => n.start)).toEqual([0, 1, 2, 3]);
  expect(first.map((n) => (n.midi! - transpose) % 12)).toEqual([0, 0, 7, 0]);
  expect(first[2]).toMatchObject({ origin: 'arranged' });
  expect(first[2].sourceRef).toBeUndefined();
  expect(s).toEqual(before);
  const old = generateArrangementVersion(s, { ...opts, recordingFeel: undefined }).project;
  expect(old.parts.find((v) => v.role === 'bass')!.notes.every((n) => (n.midi! - transpose) % 12 === 0)).toBe(
    true,
  );
});

it('keeps the repeated pedal under its fifth if the section can sing both low notes', () => {
  const s = strumming();
  const opts = { ...recommendDraft(s, s.parts[0], smallChoir), transpose: 5 };
  const p = generateArrangementVersion(s, opts).project;
  const bass = p.parts.find((v) => v.role === 'bass')!;
  expect(bass.notes.slice(0, 4).map((n) => n.midi)).toEqual([41, 41, 48, 41]);
});

it.each(['manual', 'stale', 'held bass', 'inversion', 'no fifth', 'different meter'])(
  'protects the low line: %s',
  (kind) => {
    const s = strumming();
    const opts = recommendDraft(s, s.parts[0], smallChoir);
    const a = s.source.analysis!;
    if (kind === 'manual') s.parts[2].roleSource = 'manual';
    if (kind === 'stale') a.rhythm!.offsetSeconds += 0.3;
    if (kind === 'held bass') for (const n of s.parts[2].notes) n.id = 'bass-' + n.start;
    if (kind === 'different meter') s.timeSignature = [2, 2];
    if (kind === 'inversion' || kind === 'no fifth') {
      for (const [i, chord] of s.chords.entries()) {
        if (kind === 'inversion') chord.symbol = 'C6/E';
        else chord.pitches = [48, 52, 57];
        a.ensembleColours!.bars[i].chords = [structuredClone(chord)];
      }
    }
    const draft = generateArrangementVersion(s, opts).project;
    expect(draft.parts.find((v) => v.role === 'bass')!.notes.every((n) => n.midi! % 12 === 0)).toBe(true);
  },
);
