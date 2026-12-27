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
    expect(part.symbols).toEqual([{ staff: 1, tool: 'diminuendo', beat: 46, endBeat: 47.5 }]);
  }
  expect(next.parts[0]).toEqual(p.parts[0]);
  expect(p).toEqual(snapshot);
  expect(next.arrangement?.measureMap).toEqual(p.arrangement?.measureMap);
});
it('maps a carried vowel to its protected source phrase even after an intro cut', () => {
  const p = ending();
  expect(closeBeforeNarration(p, [{ start: 47, end: 48 }])).toBe(p);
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
