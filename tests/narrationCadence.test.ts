import { expect, it } from 'vitest';
import { recommendDraft } from '../src/lib/arrangementAdvisor';
import { generateRecommendedVersion } from '../src/lib/arrangementVersions';
import { closeBeforeNarration } from '../src/lib/narrationCadence';
import { recording } from './fixtures/vocalRecording';

function ending() {
  const s = recording(110);
  const p = generateRecommendedVersion(s, recommendDraft(s, s.parts[0])).project;
  p.arrangement!.options.omitNarrationAfter = 13;
  p.arrangement!.measureMap = Array.from({ length: 12 }, (_, i) => i + 2);
  const [lead, a, b] = p.parts;
  const bass = p.parts.find((v) => v.role === 'bass')!;
  const vp = { ...s.parts[3], id: 'vp' };
  const event = (id: string, start: number, duration: number, midi: number, velocity = 0.7) => ({
    id,
    start,
    duration,
    midi,
    origin: 'arranged' as const,
    velocity,
  });
  lead.notes = lead.notes.filter((n) => n.start < 42);
  a.notes = [event('section-chord-treble', 43, 5, 67)];
  b.notes = [event('section-chord-middle', 46, 2, 64)];
  bass.notes = [
    event('riff-b-down', 44, 2, 41),
    event('riff-b-settle', 46, 1, 48),
    event('riff-b-pickup', 47, 1, 52, 0.5),
  ];
  vp.notes = [event('vp-hit-land', 46, 0.25, 36), event('vp-hit-pickup', 47, 0.25, 38)];
  p.parts = [lead, a, b, bass, vp];
  p.chords = s.chords;
  return p;
}

it('closes a loop on a supported bass arrival, keeping the note across the barline and the original clock', () => {
  const p = ending();
  const snapshot = structuredClone(p);
  const next = closeBeforeNarration(p);
  expect(next.parts.map((v) => v.notes.at(-1)?.id)).toEqual([
    p.parts[0].notes.at(-1)?.id,
    'section-chord-treble',
    'section-chord-middle',
    'riff-b-settle',
    'vp-hit-land',
  ]);
  for (const part of next.parts.slice(1, 4)) {
    const n = part.notes.at(-1)!;
    expect(n.start + n.duration).toBe(47.5);
    expect(part.symbols).toEqual([{ staff: 1, tool: 'diminuendo', beat: 46, endBeat: 47.5 },
      ...(part === next.parts[1] ? [{ staff: 1, tool: 'tempo-rit', beat: 44, endBeat: 47.5 }] : [])]);
  }
  expect(next.parts[0]).toEqual(p.parts[0]);
  expect(p).toEqual(snapshot);
  expect(next.arrangement?.measureMap).toEqual(p.arrangement?.measureMap);
});
it('maps a carried vowel to its protected source phrase even after an intro cut', () => {
  const p = ending();
  expect(closeBeforeNarration(p, [{ start: 47, end: 48 }])).toBe(p);
});

it('lets a sustained ninth resolve across the radio cut with a four-bar vocal ending', () => {
  const p = ending();
  const [, s, a, b] = p.parts;
  s.range = [60, 78];
  a.range = [55, 70];
  b.range = [36, 53];
  b.notes[1].midi = 43;
  s.notes[0].midi = 67;
  a.notes[0].midi = 62;
  const t = {
    ...a,
    id: 'tenor',
    range: [50, 65] as [number, number],
    notes: [{ ...a.notes[0], id: 'section-chord-tenor', midi: 59 }],
  };
  p.parts.splice(3, 0, t);
  p.chords.at(-1)!.pitches = [48, 52, 55, 59, 62];
  const copy = structuredClone(p);
  const next = closeBeforeNarration(p, [], true);
  expect(p).toEqual(copy);
  expect(next.measures).toBe(15);
  expect(next.arrangement!.measureMap!.slice(-4)).toEqual([13, null, null, null]);
  expect(next.parts[0]).toEqual(p.parts[0]);
  expect(next.parts.at(-1)!.notes.at(-1)!.start).toBe(46);
  expect(next.parts[1].notes.slice(-2).map((n) => n.midi)).toEqual([62, 60]);
  expect(next.parts[1].symbols!.at(-1)).toMatchObject({ tool: 'tempo-rit', beat: 56, endBeat: 59.5 });
  // The dry vocal stops one bar earlier than its echo but the kit is still
  // playing a full bar. The release must keep its original length.
  const dry = structuredClone(p);
  dry.parts[0].notes = [{ ...dry.parts[0].notes[0], id: 'dry-vowel', start: 39, duration: 1, midi: 66 }];
  const kit = dry.parts.at(-1)!;
  const beat = kit.notes[0];
  kit.notes.unshift(...[40, 41, 42, 43].map((start) => ({ ...beat, id: 'vp-hit-' + start, start })));
  expect(closeBeforeNarration(dry, [], true).measures).toBe(next.measures);
  kit.notes.splice(0, 4);
  expect(closeBeforeNarration(dry, [], true).measures).toBe(14);
  expect(closeBeforeNarration(p, [{ start: 48, end: 52 }], true)).toBe(p);
  s.range = [69, 78];
  expect(closeBeforeNarration(p, [], true).measures).toBe(12);
});
it.each([
  'lead',
  'tie',
  'manual',
  'different chord',
  'no breath',
  'not speech',
  'measured reply',
  'locked',
  'written VP',
])('leaves %s alone', (kind) => {
  const p = ending();
  const [lead, upper, , b, kit] = p.parts;
  if (kind === 'lead') lead.notes.push({ ...lead.notes[0], start: 44 });
  if (kind === 'tie') upper.notes[0].tieTo = 'next';
  if (kind === 'manual') b.notes.at(-1)!.origin = 'manual';
  if (kind === 'measured reply') upper.notes[0].sourceRef = 'singer';
  if (kind === 'different chord') p.chords.at(-1)!.pitches = [46, 50, 53];
  if (kind === 'no breath') b.notes.unshift({ ...b.notes[0], start: 20, duration: 24 });
  if (kind === 'not speech') delete p.arrangement!.options.omitNarrationAfter;
  if (kind === 'locked') p.arrangement!.locks = [{ first: 11, last: 12 }];
  if (kind === 'written VP') kit.notes.at(-1)!.id = 'own';
  expect(closeBeforeNarration(p)).toBe(p);
});
