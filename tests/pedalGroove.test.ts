import { expect, it } from 'vitest';
import { recommendDraft, smallChoir } from '../src/lib/arrangementAdvisor';
import { generateRecommendedVersion } from '../src/lib/arrangementVersions';
import { recording } from './fixtures/vocalRecording';
import { pedalGroove } from '../src/lib/recordingBass';

// The same bass articulation under a moving harmony and under a static one.
// The organ starts C/G on a kick. Am shares the upper C, and D follows.
function pedal(tempo = 108) {
  const p = recording(tempo);
  const low = p.parts[2];
  const barlines = p.chords.map((c) => c.start);
  p.chords = barlines.flatMap((start, i) => {
    if (i % 2)
      return [
        { start, symbol: 'Am', pitches: [57, 60, 64], duration: 2 },
        { start: start + 2, symbol: 'D', pitches: [50, 54, 57], duration: 2 },
      ];
    if (i % 4) return [{ start, symbol: 'Em7', pitches: [52, 55, 59, 62], duration: 4 }];
    return [
      { start, symbol: 'G', pitches: [55, 59, 62], duration: 2 },
      { start: start + 2, symbol: 'C/G', pitches: [48, 52, 55], duration: 2 },
    ];
  });
  low.notes = barlines.flatMap((pos, i) => {
    const root = i % 4 ? 40 : 31;
    const cells =
      i % 2
        ? [
            [0, 33, 1],
            [1, 40, 0.5],
            [1.5, 38, 1.5],
          ]
        : [
            [0.125, root, 1.25],
            [1.5, root, 0.375],
            [1.875, root, 0.375],
            [2.75, root, 0.25],
            [3, root + 7, 0.5],
            [3.5, root, 0.5],
          ];
    return cells.map(([offset, midi, duration]) => ({
      id: 'bass' + (pos + offset),
      start: pos + offset,
      midi,
      duration,
      velocity: 0.72,
      origin: 'transcribed' as const,
    }));
  });
  p.source.analysis!.ensembleColours = {
    version: 'ensemble-colours-1',
    partId: low.id,
    bpm: tempo,
    offsetSeconds: 0,
    bars: barlines.map((start) => ({
      start,
      bass: structuredClone(low.notes.filter((n) => n.start >= start && n.start < start + 4)),
      chords: structuredClone(p.chords.filter((c) => c.start >= start && c.start < start + 4)),
      pitches: Array.from({ length: 8 }, (_, i) => [
        ...p.chords.find((c) => c.start <= start + i / 2 && c.start + c.duration > start + i / 2)!.pitches,
      ]),
    })),
  };
  return p;
}

function arrange(p: ReturnType<typeof pedal>, shift = 0) {
  const options = { ...recommendDraft(p, p.parts[0], smallChoir), transpose: shift };
  const take = generateRecommendedVersion(p, options).project;
  return take.parts.find((v) => v.role === 'bass')!.notes;
}

it('hears a fresh bass downbeat after a pickup rings over the barline', () => {
  const p = pedal();
  const low = p.parts[2];
  const pickup = { ...low.notes[0], id: 'previous', start: 15.75, midi: 38, duration: 0.375 };
  low.notes.push(pickup);
  low.notes.sort((a, b) => a.start - b.start);
  const bars = p.source.analysis!.ensembleColours!.bars;
  bars[3].bass.push({ ...pickup });
  bars[4].bass.unshift({ ...pickup });
  const line = arrange(p);
  expect(line.find((n) => n.start === 18)?.midi! % 12).toBe(0);
  expect(line.some((n) => n.start === 15.75 && n.midi! % 12 === 2)).toBe(true);
});

it.each([[-3,94],[0,101],[5,114]])('keeps a repeated riff on its pickup after a %i semitone change', (shift,bpm) => {
  const p=pedal(bpm);
  for (const n of p.parts[3].notes) {
    if (n.midi===38) n.start=Math.floor(n.start);
    if (n.midi===36 && n.start%8===6) n.start-=.5;
  }
  const before=structuredClone(p);
  const line=arrange(p,shift);
  const head=line.filter(n=>n.start<8 && n.id.startsWith('riff-b-'));
  expect(head.map(n=>n.start)).toEqual([0,2,3.5,4,5.5]);
  expect(head.at(-1)!.midi!%12).toBe((14+shift)%12);
  expect(head.every(n=>!n.sourceRef && n.origin==='arranged')).toBe(true);
  expect(p).toEqual(before);
  p.parts[2].notes[1].origin='manual';
  expect(arrange(p,shift).some(n=>n.start<4 && n.id.startsWith('riff-b-'))).toBe(false);
});

it('closes the vowel before the break even when two echo notes were already joined', () => {
  const p = pedal();
  const notes = p.parts[2].notes.filter((n) => n.start >= 8 && n.start < 12);
  notes[1].duration = 0.875;
  notes[2].start = 10.375;
  notes[2].duration = 0.375;
  p.source.analysis!.ensembleColours!.bars[2].bass = structuredClone(notes);
  const line = arrange(p);
  expect(line.some((n) => n.start < 11 && n.start + n.duration > 10)).toBe(false);
});

it.each([
  'muted kit',
  'silent kit',
  'unverified kit',
  'different pickup',
  'moving figure',
  'another inversion',
])('does not let unrelated attacks justify replacing a bass turn: %s', (change) => {
  const p = pedal();
  const low = p.parts[2],
    kit = p.parts[3];
  if (change === 'muted kit') kit.muted = true;
  if (change === 'silent kit') kit.volume = 0;
  if (change === 'unverified kit') delete p.source.analysis!.quality!.drumHitVersion;
  if (change === 'different pickup') low.notes[4].midi = 35;
  if (change === 'moving figure') low.notes[2].midi = 35;
  if (change === 'another inversion') low.notes[6].midi = 36;
  for (const bar of p.source.analysis!.ensembleColours!.bars)
    bar.bass = structuredClone(low.notes.filter((n) => n.start >= bar.start && n.start < bar.start + 4));
  expect(pedalGroove(p, low).some((c) => c.start === 0)).toBe(false);
});

it.each([
  [79, 0],
  [114, -3],
])('lets a re-struck pedal share a note over a change at %i bpm', (tempo, shift) => {
  const p = pedal(tempo);
  const before = structuredClone(p);
  const bass = arrange(p, shift);
  const at = (beat: number) => bass.find((n) => n.start <= beat && n.start + n.duration > beat);
  for (const t of [2.25, 4.5]) {
    const n = at(t)!;
    expect(n).toBeDefined();
    expect((n.midi! - shift) % 12).toBe(0);
    expect(n.origin).toBe('arranged');
    expect(n.sourceRef).toBeUndefined();
  }
  expect(bass.some((n) => n.start === 5.5 && (n.midi! - shift) % 12 === 2)).toBe(true);
  expect(at(10.25)).toBeUndefined();
  expect(bass.some((n) => n.start === 11 && (n.midi! - shift) % 12 === 11)).toBe(true);
  expect(p).toEqual(before);
});

it.each(['manual', 'missing colour', 'no kick', 'no return', 'stale', 'lyric', 'edited next chord'])(
  'keeps the pedal without local and returning evidence: %s',
  (kind) => {
    const s = pedal();
    const low = s.parts[2],
      bars = s.source.analysis!.ensembleColours!.bars;
    if (kind === 'manual') low.roleSource = 'manual';
    if (kind === 'missing colour') bars[0].pitches = Array.from({ length: 8 }, () => [55, 59, 62]);
    if (kind === 'no kick') s.parts[3].notes = s.parts[3].notes.filter((n) => n.start !== 2);
    if (kind === 'no return') bars.splice(2);
    if (kind === 'stale') low.notes[1].velocity = 0.27;
    if (kind === 'lyric') low.notes[2].lyric = 'down';
    if (kind === 'edited next chord') s.chords[2].symbol = 'Am/E';
    const bass = arrange(s);
    expect(bass.filter((n) => n.start >= 1.5 && n.start < 3).every((n) => n.midi! % 12 === 7)).toBe(true);
  },
);
