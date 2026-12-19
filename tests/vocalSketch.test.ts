import { expect, it } from 'vitest';
import { createBlankProject } from '../src/lib/demo';
import { recommendDraft, smallChoir } from '../src/lib/arrangementAdvisor';
import { generateRecommendedVersion } from '../src/lib/arrangementVersions';
import { writtenChoirOptions } from '../src/lib/writtenChoir';
import { beatsPerBar, transposeKey, validateProject } from '../src/lib/music';
import { sketchHarmony } from '../src/lib/vocalSketch';
import type { EnsembleProfile, NoteEvent, ScorePart, ScoreProject } from '../src/lib/types';

const lineup: EnsembleProfile = { ...smallChoir, S: 2, A: 2, Solo: 2, VP: 1 };
it('refuses to invent a backing key from a guide consisting solely of spoken syllables', () => {
  const s = sketch();
  for (const part of s.parts) for (const note of part.notes) note.vocalDelivery = 'spoken';
  const opts = recommendDraft(s, s.parts[0], lineup);
  expect(() => generateRecommendedVersion(s, opts)).toThrow(/只有念白/);
});
function sketch(timeSignature: ScoreProject['timeSignature'] = [4, 4]) {
  const p = createBlankProject();
  p.timeSignature = timeSignature;
  p.measures = 12;
  const bar = beatsPerBar(p);
  const part = (
    id: string,
    role: ScorePart['role'],
    base: number,
    offset: number,
    word: string,
  ): ScorePart => ({
    ...p.parts[0],
    id,
    name: id,
    shortName: id,
    role,
    roleSource: 'manual',
    program: 54,
    instrument: 'pop_voice',
    notes: Array.from({ length: 12 }, (_, i) =>
      [0, 0.5, 1].map((d, j): NoteEvent => ({
        id: id + '-' + i + '-' + j,
        start: i * bar + d + offset,
        midi: base + [0, 2, 0, -1][i % 4],
        lyric: word,
        duration: j === 2 ? 0.75 : 0.5,
        velocity: 0.71,
        ...(i === 0 || (word === 'ta' && i === 4) ? { vocalDelivery: 'spoken' } : {}),
      })),
    ).flat(),
  });
  p.parts = [
    part('main', 'lead', 60, 0, 'la'),
    part('descant', 'harmony', 67, 0.5, 'hey'),
    part('response', 'harmony', 64, 0.25, 'ta'),
  ];
  return p;
}

it.each([
  [3, 4],
  [4, 4],
  [6, 8],
])('voices a %i/%i guide through the recommended path without changing its source', (num, den) => {
  const s = sketch([num, den]);
  const before = structuredClone(s);
  expect(writtenChoirOptions(s)?.engine).toBe('written-choir');
  const options = recommendDraft(s, s.parts[0], lineup);
  expect(options.vocalWriting).toBe('ensemble-1');
  const p = generateRecommendedVersion(s, options).project;
  expect(validateProject(p)).toEqual([]);
  expect(s).toEqual(before);
  expect(p.parts.filter((v) => v.role === 'lead')).toHaveLength(2);
  expect(p.title).toContain('Solo A/B+SSAATB+VP');
  expect(p.parts.filter((v) => v.role === 'percussion')).toHaveLength(1);
  expect(p.parts.every((v) => v.notes.length)).toBe(true);
  const vp = p.parts.find((v) => v.role === 'percussion')!;
  expect(vp.sourceId).toBeUndefined();
  expect(vp.instrument).toBe('pop_vp');
  expect(
    vp.notes.every((n, i) => !i || n.start >= vp.notes[i - 1].start + vp.notes[i - 1].duration - 1e-6),
  ).toBe(true);
  const answers = p.parts
    .filter((v) => v.role === 'harmony')
    .flatMap((v) => v.notes.filter((n) => n.id.startsWith('cue-')));
  expect(answers.map((n) => n.sourceRef).sort()).toEqual(
    s.parts
      .slice(1)
      .flatMap((v) => v.notes.map((n) => n.id))
      .sort(),
  );
  expect(answers.filter((n) => n.vocalDelivery).length).toBe(9);
  expect(p.chords[0].start).toBe(beatsPerBar(s));
  expect(p.arrangement!.report.changes.join('')).toContain('推断');
  expect(p.arrangement!.report.changes.join('')).toContain('交接');
  const copy = generateRecommendedVersion(s, options).project;
  const events = (q: ScoreProject) =>
    q.parts.map((v) => v.notes.map((n) => [n.midi, n.start, n.duration, n.lyric, n.vocalDelivery]));
  expect(events(p)).toEqual(events(copy));
});
it('a spoken pitch proposal cannot supply a harmony, even after transposition', () => {
  const s = sketch();
  const before = sketchHarmony(s, s.parts[0]);
  for (const v of s.parts) for (const n of v.notes) if (n.vocalDelivery) n.midi = 104;
  expect(sketchHarmony(s, s.parts[0])).toEqual(before);
  s.key = transposeKey(s.key, 5);
  for (const v of s.parts) for (const n of v.notes) if (!n.vocalDelivery) n.midi! += 5;
  const shifted = sketchHarmony(s, s.parts[0]);
  expect(shifted.map((c) => c.pitches.map((m) => m % 12))).toEqual(
    before.map((c) => c.pitches.map((m) => (m + 5) % 12)),
  );
  s.chords = [{ start: 0, duration: 4, pitches: [], symbol: 'N.C.' }];
  expect(sketchHarmony(s, s.parts[0])).toEqual([]);
});
it('does not treat a raw harmony candidate as an authored phrase, or silently add a percussionist', () => {
  const s = sketch();
  s.source.kind = 'audio';
  s.parts[1].roleSource = 'model';
  s.parts[2].roleSource = 'model';
  expect(sketchHarmony(s, s.parts[0])).toEqual([]);
  expect(recommendDraft(s, s.parts[0], smallChoir).vocalWriting).toBeUndefined();
  const raw = sketch();
  const options = recommendDraft(raw, raw.parts[0], { ...lineup, VP: 0 });
  const p = generateRecommendedVersion(raw, options).project;
  expect(p.parts.some((v) => v.role === 'percussion')).toBe(false);
});
