import { afterEach, expect, it, vi } from 'vitest';
import { createBlankProject } from '../src/lib/demo';
import {
  analyzeSong,
  choirFor,
  comparisonWindow,
  recommendDraft,
  rememberChoir,
  smallChoir,
  upperMelody,
} from '../src/lib/arrangementAdvisor';
import { preferredArrangementLead } from '../src/lib/arrangementDefaults';
import { generateArrangementVersion, generateRecommendedVersion } from '../src/lib/arrangementVersions';
import { reviseArrangement } from '../src/lib/arrangementFeedback';
import { phrasePlan } from '../src/lib/arrangementBrief';
import { validWrittenSections } from '../src/lib/arrangementEngines';
import { validateProject } from '../src/lib/music';
import type { ArrangementFeedback, NoteEvent, ScorePart } from '../src/lib/types';

let id = 0;
function note(start: number, midi: number, duration = 1): NoteEvent {
  return { id: 'n' + ++id, start, midi, duration, velocity: 0.7 };
}

function band() {
  const source = createBlankProject();
  source.measures = 16;
  const track = (id: string, role: ScorePart['role'], notes: NoteEvent[]): ScorePart => ({
    ...source.parts[0],
    id,
    name: id,
    role,
    notes,
  });
  const bars = Array.from({ length: 12 }, (_, i) => i * 4);
  source.parts = [
    track(
      'keys',
      'instrument',
      bars.flatMap((t) => [note(t, 60, 4), note(t, 64, 4), note(t, 67, 4)]),
    ),
    track(
      'Voice',
      'instrument',
      bars.slice(1, -1).flatMap((t) => [note(t, 60, 2), note(t, 72, 2), note(t + 2, 71), note(t + 3, 67)]),
    ),
    track(
      'electric',
      'bass',
      bars.flatMap((t) => [note(t, 48, 1.5), note(t + 1.5, 43, 1), note(t + 3, 48)]),
    ),
    track(
      'kit',
      'percussion',
      bars.flatMap((t) => [note(t, 36), note(t + 1, 38), note(t + 2, 36), note(t + 3, 42)]),
    ),
  ];
  return source;
}
afterEach(() => vi.unstubAllGlobals());
it('remembers only a confirmed roster while historical projects retain their own lineup', () => {
  const data = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k),
    setItem: (k: string, v: string) => data.set(k, v),
  });
  rememberChoir({ ...smallChoir, S: 4, VP: 1, ranges: { S: [62, 73] } });
  expect(choirFor()).toEqual({ ...smallChoir, S: 4, VP: 1 });
  expect(
    choirFor({ ...recommendDraft(band(), band().parts[1], smallChoir), ensemble: undefined, divisi: ['A'] }),
  ).toEqual({ ...smallChoir, A: 2 });
  rememberChoir({ ...smallChoir, T: 0 });
  expect(choirFor()).toEqual(smallChoir);
});

it('derives the groove, vocal split and end from the music, with identical deterministic re-generation', () => {
  const s = band(),
    before = structuredClone(s);
  const lead = preferredArrangementLead(s)!;
  expect(lead.name).toBe('Voice');
  const opts = recommendDraft(s, lead, { ...smallChoir, S: 2, VP: 1 });
  expect(opts).toMatchObject({
    engine: 'groove',
    vocalSplit: 'upper',
    vpSourceId: 'kit',
    bassDevelopment: 'phrase',
    grooveHarmony: 'source-plan',
    grooveEndBar: 12,
    divisi: ['S'],
  });
  const p = generateRecommendedVersion(s, opts).project;
  expect(p.parts).toHaveLength(7);
  expect(p.parts[0].notes).toHaveLength(30);
  expect(p.measures).toBe(12);
  expect(p.arrangement!.decision!.considered).toBeLessThanOrEqual(3);
  expect(generateArrangementVersion(s, p.arrangement!.options, p).identical).toBe(true);
  expect(s).toEqual(before);
  const five = generateRecommendedVersion(s, {
    ...recommendDraft(s, lead, smallChoir),
    grooveEndBar: undefined,
  }).project;
  expect(five.measures).toBe(16);
  expect(five.parts).toHaveLength(5);
  expect(five.parts[0].notes.map((n) => n.midi)).toEqual(p.parts[0].notes.map((n) => n.midi));
  expect(() => generateRecommendedVersion(s, { ...opts, ensemble: smallChoir })).toThrow(/人数/);
  lead.notes.push(note(48, 68));
  expect(analyzeSong(s, lead).tailEnd).toBeUndefined();
  expect(() => generateRecommendedVersion(s, opts)).toThrow(/主唱/);
});

it('keeps the high held line intact, follows actual re-entries, and never invents an eight-bar chorus', () => {
  const s = band(),
    part = s.parts[1];
  part.notes = [
    note(4, 72, 6),
    note(5, 65),
    note(10, 71),
    note(11, 67),
    note(24, 72, 6),
    note(30, 71),
    note(31, 67),
  ];
  part.notes = upperMelody(part);
  expect(part.notes[0].duration).toBe(6);
  const sections = phrasePlan(s, part.id)!.sections;
  expect(validWrittenSections(sections, 16)).toBe(true);
  expect(sections.map((x) => x.kind)).toEqual(['intro', 'verse', 'interlude', 'verse', 'outro']);
  expect(sections[2]).toMatchObject({ startBar: 4, bars: 3 });
  expect(sections[3].label).toBe('旋律再现');
});

it('shortens only an actual repeated introduction and protects its boundary and locks', () => {
  const s = band(),
    lead = s.parts[1];
  lead.notes = [note(48, 68), note(49, 72), note(50, 70)];
  const opts = recommendDraft(s, lead, smallChoir);
  expect(opts.trimIntroBars).toBe(6);
  const p = generateRecommendedVersion(s, opts).project;
  expect(p.measures).toBe(10);
  expect(p.arrangement!.measureMap?.[0]).toBe(7);
  expect(p.parts[0].notes[0].start).toBe(24);
  const full = generateArrangementVersion(s, { ...opts, trimIntroBars: undefined }).project;
  p.arrangement!.revision = 2;
  p.arrangement!.decision!.preview = { first: 3, last: 7 };
  expect(comparisonWindow(full, p)).toEqual({ first: 9, last: 13 });
  full.arrangement!.locks = [{ first: 2, last: 2 }];
  expect(() => generateRecommendedVersion(s, opts, full)).toThrow(/锁定/);
  s.parts[0].notes[15].tieTo = s.parts[0].notes[18].id;
  expect(analyzeSong(s, lead).intro).toBeUndefined();
});

function chorus() {
  const s = band();
  const p = generateRecommendedVersion(s, recommendDraft(s, s.parts[1], smallChoir)).project;
  p.chords = [0, 4, 8, 12].map((start) => ({ start, duration: 4, pitches: [48, 52, 55], symbol: 'C' }));
  p.parts.forEach((part, i) => {
    part.notes = [0, 4, 8, 12].map((start) => note(start, [72, 67, 60, 52, 48][i], 4));
  });
  p.arrangement!.locks = [{ first: 1, last: 1 }];
  return p;
}

it.each<ArrangementFeedback['kind']>(['busy', 'empty', 'fragmented', 'harmony', 'difficult', 'repeated'])(
  'applies %s only to the requested singer and bars; protects the original and the locked bar',
  (kind) => {
    const p = chorus();
    const soprano = p.parts[1];
    if (kind === 'fragmented') soprano.notes.splice(1, 1, note(4, 67, 0.5), note(4.5, 67, 3.5));
    if (kind === 'harmony') soprano.notes[1].midi = 66;
    if (kind === 'difficult') soprano.notes[1].midi = 77;
    if (kind === 'busy') soprano.notes[1].midi = 72;
    if (kind === 'empty') {
      soprano.notes.splice(1, 3);
      p.parts[2].notes.splice(1, 3);
    }
    const before = structuredClone(p);
    const { project: q } = reviseArrangement(p, { first: 1, last: 3, kind, partId: soprano.id });
    expect(validateProject(q)).toEqual([]);
    expect(p).toEqual(before);
    expect(q.parts[0]).toEqual(p.parts[0]);
    expect(q.parts.slice(2)).toEqual(p.parts.slice(2));
    expect(q.parts[1].notes).not.toEqual(soprano.notes);
    expect(q.parts[1].notes[0]).toEqual(soprano.notes[0]);
    expect(q.parts[1].notes.filter((n) => n.start >= 12)).toEqual(soprano.notes.filter((n) => n.start >= 12));
    expect(q.arrangement!.feedback).toHaveLength(1);
  },
);

it('does not manufacture an adjustment on a boundary or a written answer', () => {
  const p = chorus();
  p.parts[1].notes = [note(3, 66, 2), { ...note(5, 66), sourceRef: 'written' }, note(6, 66, 3)];
  expect(() => reviseArrangement(p, { first: 2, last: 2, kind: 'harmony', partId: 'voice-s' })).toThrow(
    /扩大选段/,
  );
});

it('reports the registered Solo range without folding the melody or losing singer preferences on export', () => {
  const s = band();
  const opt = recommendDraft(s, s.parts[1], { ...smallChoir, ranges: { Solo: [52, 69], A: [58, 65] } });
  const p = generateRecommendedVersion(s, opt).project;
  expect(p.arrangement!.report.ranges.find((r) => r.partId === 'solo')!.violations).toBeGreaterThan(0);
  expect(p.parts[0].notes[0].midi).toBe(72);
  const restored = JSON.parse(JSON.stringify(p));
  expect(generateArrangementVersion(s, restored.arrangement.options, restored).identical).toBe(true);
  expect(restored.parts.find((part: ScorePart) => part.id === 'voice-a').range).toEqual([58, 65]);
});

it('never treats an audio draft as a verified score or creates a VP part without a playable kit', () => {
  const s = band();
  s.source.kind = 'audio';
  s.parts.pop();
  const a = analyzeSong(s, s.parts[1]);
  const o = recommendDraft(s, s.parts[1], { ...smallChoir, VP: 1 }, a);
  expect(a.uncertain).toBe(true);
  expect(o.vpSourceId).toBeUndefined();
  expect(o.grooveEndBar).toBeUndefined();
  expect(o.grooveHarmony).toBeUndefined();
});
