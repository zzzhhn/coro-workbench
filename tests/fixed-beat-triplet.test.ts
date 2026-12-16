import { expect, it } from 'vitest';
import { createBlankProject } from '../src/lib/demo';
import { fitOneBeatTriplet, makeTuplet, tripletAuditionScore } from '../src/lib/tuplets';
import { fromMusicXml, toAbc, toMusicXml, validateProject } from '../src/lib/music';
import { scoreClock } from '../src/lib/scoreClock';
import { performanceNotes } from '../src/lib/performance';
import { markRejectedLeadRange } from '../src/lib/leadOwnership';

function fixture() {
  const p = createBlankProject();
  p.source.kind = 'audio';
  p.key = 'C';
  p.tempo = 105;
  p.timeSignature = [3, 4];
  p.parts = p.parts.slice(0, 1);
  const part = p.parts[0];
  part.id = 'game-vocals';
  part.role = 'lead';
  part.notes = [
    [-1, 1, 60],
    [0, 0.25, 71],
    [0.25, 0.5, 72],
    [0.75, 0.25, 74],
    [1, 1, 72],
  ].map(([at, duration, midi], i) => ({
    id: `n${i}`,
    midi,
    start: at + 3,
    duration,
    velocity: 0.7,
    origin: 'transcribed' as const,
    ...(i === 1 ? { lyric: 'pre' } : {}),
  }));
  const targets = part.notes.slice(1, 4).map((n) => ({ partId: part.id, noteId: n.id }));
  return { p, part, targets };
}
it('splits the selected quarter beat into three without shortening the phrase or moving the landing', () => {
  const { p, part, targets } = fixture(),
    old = structuredClone(p);
  expect(
    makeTuplet(p, targets).project.parts[0].notes[3].start +
      makeTuplet(p, targets).project.parts[0].notes[3].duration,
  ).toBeCloseTo(3.5);
  const { project, changed } = fitOneBeatTriplet(p, targets),
    out = project.parts[0];
  expect(changed).toBe(3);
  expect(out.notes[0]).toEqual(part.notes[0]);
  expect(out.notes[4]).toEqual(part.notes[4]);
  expect(out.notes.map((n) => [n.id, n.midi, n.lyric, n.velocity])).toEqual(
    part.notes.map((n) => [n.id, n.midi, n.lyric, n.velocity]),
  );
  out.notes.slice(1, 4).forEach((n, i) => {
    expect(n.start).toBeCloseTo(3 + i / 3, 10);
    expect(n.duration).toBeCloseTo(1 / 3, 10);
  });
  expect(project.tempo).toBe(p.tempo);
  expect(project.measures).toBe(p.measures);
  expect(p).toEqual(old);
  expect(validateProject(project)).toEqual([]);
  expect(toAbc(project).abc).toContain('(3:2:3');
  const xml = toMusicXml(project);
  expect(xml).toContain('<actual-notes>3</actual-notes><normal-notes>2</normal-notes>');
  const parsed = fromMusicXml(xml);
  expect(parsed.parts[0].notes.filter((n) => n.midi !== null).map((n) => n.midi)).toEqual(
    part.notes.map((n) => n.midi),
  );
  expect(
    performanceNotes(out, 105).filter((n) => n.midi !== null && n.start >= 3 && n.start < 4),
  ).toHaveLength(3);
});
it('keeps a local quarter beat even when the bar starts halfway through a global quarter', () => {
  const { p, part, targets } = fixture();
  p.timeSignature = [3, 8];
  part.notes = part.notes.slice(1, 4);
  const positions = [1.5, 1.5 + 1 / 7, 1.5 + 3 / 5, 2.5];
  part.notes.forEach((n, i) => {
    n.start = positions[i];
    n.duration = positions[i + 1] - n.start;
  });
  const result = fitOneBeatTriplet(p, targets);
  expect(result.project.parts[0].notes.map((n) => n.start)).toEqual([1.5, 1.5 + 1 / 3, 1.5 + 2 / 3]);
  expect(fitOneBeatTriplet(result.project, targets).project).toBe(result.project);
  part.notes.forEach((n) => {
    n.start += 0.5;
  });
  expect(() => fitOneBeatTriplet(p, targets)).toThrow(/四分拍/);
});
it('does not mark an unchanged attack as hand-edited or clear its model evidence', () => {
  const { p, part, targets } = fixture(),
    [a, b, c] = part.notes.slice(1, 4);
  a.duration = 1 / 3;
  a.confidence = 0.94;
  b.start = 3 + 1 / 3;
  b.duration = c.start - b.start;
  const result = fitOneBeatTriplet(p, targets);
  expect(result.changed).toBe(2);
  expect(result.project.parts[0].notes[1]).toEqual(a);
});
it('auditions only the selected staff and voice, retaining the tempo marks on silent parts', () => {
  const { p, part, targets } = fixture();
  part.staves = [
    { number: 1, clef: 'treble' },
    { number: 2, clef: 'bass' },
  ];
  part.notes.forEach((n) => {
    n.staff = 2;
    n.voice = '2';
  });
  part.volume = 0;
  part.muted = true;
  part.notes.push({ ...part.notes[1], id: 'high', staff: 1 }, { ...part.notes[1], id: 'divisi', voice: '1' });
  p.parts.push({
    ...part,
    id: 'other',
    solo: true,
    notes: [{ ...part.notes[1], id: 'foreign' }],
    symbols: [{ tool: 'tempo-rit', staff: 1, beat: 2, endBeat: 4 }],
  });
  const old = structuredClone(p),
    heard = tripletAuditionScore(p, targets[0]);
  expect(heard.parts.flatMap((s) => s.notes.map((n) => n.id))).toEqual(['n0', 'n1', 'n2', 'n3', 'n4']);
  expect(heard.parts[0].staves).toEqual([{ number: 2, clef: 'bass' }]);
  expect(heard.parts[0].muted).toBe(false);
  expect(heard.parts[0].volume).toBeGreaterThan(0);
  expect(scoreClock(heard).seconds(4)).toEqual(scoreClock(p).seconds(4));
  expect(validateProject(heard)).toEqual([]);
  expect(p).toEqual(old);
});
it('does not rewrite a locked arrangement bar or cross an unprinted sustain pedal', () => {
  const { p, part, targets } = fixture();
  part.pedalSustain = [{ start: 3.1, end: 3.6 }];
  expect(() => fitOneBeatTriplet(p, targets)).toThrow(/受保护/);
  delete part.pedalSustain;
  p.arrangement = {
    options: { preset: 'satb', style: 'pop', difficulty: 'easy', percussion: false, transpose: 0 },
    report: { changes: [], warnings: [], ranges: [] },
    locks: [{ first: 2, last: 2 }],
  };
  expect(() => fitOneBeatTriplet(p, targets)).toThrow(/受保护/);
});
it.each([
  'rest-gap',
  'intervening',
  'chord',
  'incoming-tie',
  'outgoing-slur',
  'written-grace',
  'silenced',
  'wrong-count',
  'rejected',
  'branch-choice',
  'time-mark',
] as const)('does not repurpose an unsafe or incomplete group: %s', (problem) => {
  const f = fixture();
  let p = f.p;
  const a = f.part.notes[1],
    b = f.part.notes[2];
  let targets = f.targets;
  if (problem === 'rest-gap') a.duration -= 0.125;
  if (problem === 'intervening') f.part.notes.push({ ...a, id: 'other', start: 3.05, duration: 0.05 });
  if (problem === 'chord') f.part.notes.push({ ...b, id: 'harmony', midi: 67 });
  if (problem === 'incoming-tie') f.part.notes[0].tieTo = a.id;
  if (problem === 'outgoing-slur') b.slurTo = f.part.notes[4].id;
  if (problem === 'written-grace') b.graceBefore = [{ midi: 71, slash: true }];
  if (problem === 'silenced') b.velocity = 0;
  if (problem === 'wrong-count') targets = f.targets.slice(0, 2);
  if (problem === 'rejected') p = markRejectedLeadRange(p, 2, 2);
  if (problem === 'branch-choice')
    p.source.analysis = {
      transforms: [],
      confirmedBranchPhrases: {
        version: 'listener-branch-phrases-1',
        phrases: [
          {
            firstBar: 2,
            lastBar: 2,
            branch: 'x',
            uploadSha256: 'a'.repeat(64),
            sourceSnapshot: 'test',
            branchSnapshot: 'test',
          },
        ],
      },
    };
  if (problem === 'time-mark') f.part.symbols = [{ beat: 3.25, staff: 1, tool: 'tempo-rit' }];
  const untouched = structuredClone(p);
  expect(() => fitOneBeatTriplet(p, targets)).toThrow(/选择|请选择|请选|保留一拍|所选段|受保护/);
  expect(p).toEqual(untouched);
});
