import { afterEach, expect, it, vi } from 'vitest';
import { createBlankProject } from '../src/lib/demo';
import { choirFor, recommendDraft, rememberChoir, smallChoir } from '../src/lib/arrangementAdvisor';
import { validEnsemble } from '../src/lib/arrangementEngines';
import { generateRecommendedVersion } from '../src/lib/arrangementVersions';
import { validateProject } from '../src/lib/music';
import type { NoteEvent, ScoreProject } from '../src/lib/types';

const pair = { ...smallChoir, Solo: 2 as const };
const score = () => {
  const p = createBlankProject();
  p.tempo = 96;
  p.measures = 16;
  p.timeSignature = [3, 4];
  p.parts = [
    {
      ...p.parts[0],
      id: 'voice',
      role: 'lead',
      roleSource: 'manual',
      notes: Array.from({ length: p.measures }, (_, i) =>
        [0, 0.5, 1].map((beat, j): NoteEvent => ({
          id: `n${i}-${j}`,
          start: i * 3 + beat,
          midi: 60 + [0, 4, 7][(i + j) % 3],
          duration: j === 2 ? 1 : 0.5,
          velocity: 0.68,
          lyric: ['sing', 'with', 'me'][j],
          ...(i === 3 ? { vocalDelivery: 'spoken' } : {}),
        })),
      ).flat(),
    },
  ];
  p.chords = Array.from({ length: p.measures }, (_, i) => ({
    start: i * 3,
    duration: 3,
    symbol: 'C',
    pitches: [48, 52, 55],
  }));
  return p;
};
const leads = (p: ScoreProject) => p.parts.filter((v) => v.role === 'lead');
const melody = (p: ScoreProject) =>
  leads(p)
    .flatMap((v) => v.notes)
    .sort((a, b) => a.start - b.start)
    .map((n) => [n.start, n.duration, n.midi, n.vocalDelivery, n.lyric]);

afterEach(() => vi.unstubAllGlobals());
it('saves two available leads without changing historical lineups', () => {
  const store = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k),
    setItem: (k: string, v: string) => store.set(k, v),
  });
  rememberChoir(pair);
  expect(choirFor()).toEqual(pair);
  expect(validEnsemble({ ...pair, Solo: 3 })).toBe(false);
  expect(validEnsemble({ ...pair, Solo: 0 })).toBe(false);
});

it('the two singers conserve one line including speech and cross-bar connections, on re-open and re-arrange', () => {
  const s = score();
  const line = s.parts[0].notes;
  for (let i = 2; i < 20; i += 3) line[i].slurTo = line[i + 1].id;
  const before = JSON.stringify(s);
  const opts = recommendDraft(s, s.parts[0], { ...pair, ranges: { Solo: [55, 72] } });
  const p = generateRecommendedVersion(s, opts).project;
  expect(leads(p).map((v) => v.shortName)).toEqual(['Solo A', 'Solo B']);
  expect(melody(p)).toEqual(melody(s));
  for (const v of leads(p)) {
    expect(v.range).toEqual([55, 72]);
    expect(v.notes.length).toBeGreaterThan(2);
    for (const n of v.notes) if (n.slurTo) expect(v.notes.some((x) => x.id === n.slurTo)).toBe(true);
  }
  expect(JSON.stringify(s)).toBe(before);
  expect(validateProject(p)).toEqual([]);
  const again = generateRecommendedVersion(s, p.arrangement!.options, JSON.parse(JSON.stringify(p)));
  expect(again.identical).toBe(true);
  expect(again.project.id).toBe(p.id);
  const noConnection = structuredClone(p);
  delete leads(noConnection)
    .flatMap((v) => v.notes)
    .find((n) => n.slurTo)!.slurTo;
  expect(generateRecommendedVersion(s, opts, noConnection).identical).toBe(false);
  expect(leads(again.project).map((v) => v.notes.map((n) => n.start))).toEqual(
    leads(p).map((v) => v.notes.map((n) => n.start)),
  );
  const n = leads(p)[1].notes[1];
  n.lyric = 'ours';
  const first = Math.floor(n.start / 3) + 1;
  p.arrangement!.locks = [{ first, last: first }];
  const next = generateRecommendedVersion(s, opts, p).project;
  expect(leads(next)[1].notes.some((x) => x.lyric === 'ours')).toBe(true);
  expect(melody(next)).toEqual(melody(p));
});
it('does not invent a cue in the middle of an unbroken sentence', () => {
  const s = score();
  for (const n of s.parts[0].notes) if (n.duration === 1) n.duration = 2;
  const p = generateRecommendedVersion(s, recommendDraft(s, s.parts[0], pair)).project;
  expect(leads(p)).toHaveLength(1);
  expect(melody(p)).toEqual(melody(s));
  expect(p.arrangement!.report.warnings.join('')).toContain('交接');
});
