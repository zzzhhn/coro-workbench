import { it, describe, expect } from 'vitest';
import { recording } from './fixtures/vocalRecording';
import { generateArrangementVersion } from '../src/lib/arrangementVersions';
import { recommendDraft, smallChoir } from '../src/lib/arrangementAdvisor';
import { inspectArrangement } from '../src/lib/arrange';
import { currentColours, type Colour } from '../src/lib/recordingColours';
import { ensemblePhrasing } from '../src/lib/ensemblePhrasing';
import { choirGesture } from '../src/lib/choirGesture';
import { answerMotifs } from '../src/lib/recordingMotif';
import type { ScoreProject, NoteEvent } from '../src/lib/types';

const profile = { ...smallChoir, S: 2, A: 2, Solo: 2, VP: 1 } as const;
const note = (start: number, midi: number, duration: number): NoteEvent => ({
  id: 'n-' + start + '-' + midi,
  start,
  midi,
  duration,
  velocity: 0.7,
  origin: 'transcribed',
});
function changes(tempo: number, root: number) {
  const source = recording(tempo),
    [lead, guide, bass] = source.parts;
  lead.notes = [];
  guide.notes = [];
  bass.notes = [];
  source.chords = [];
  const data = source.source.analysis!;
  data.independentVocals!.phrases = [];
  const bars: Colour[] = [];
  const pitches = (r: number) => [r + 24, r + 28, r + 31, r + 35, r + 26];
  for (const start of [4, 24]) {
    lead.notes.push(note(start, root + 28, 6));
    bass.notes.push(note(start, root, 2), note(start + 2, root + 2, 1.5), note(start + 3.5, root + 4, 4.5));
    const chords = [0, 2, 4].map((d) => ({
      start: start + d,
      symbol: 'maj7',
      duration: d === 4 ? 4 : 2,
      pitches: pitches(root + d),
    }));
    source.chords.push(...chords);
    for (const at of [start, start + 4]) {
      const inside = (n: { start: number; duration: number }) =>
        n.start < at + 4 && n.start + n.duration > at;
      bars.push({
        start: at,
        bass: structuredClone(bass.notes.filter(inside)),
        chords: structuredClone(chords.filter(inside)),
        pitches: Array.from({ length: 8 }, (_, i) =>
          pitches(root + (at !== start || i === 7 ? 4 : i >= 4 ? 2 : 0)),
        ),
      });
    }
  }
  data.ensembleColours = {
    version: 'ensemble-colours-1',
    partId: bass.id,
    bpm: tempo,
    offsetSeconds: 0,
    bars,
  };
  return source;
}
function desks(tempo: number, transpose = 0) {
  const example = recording(tempo);
  const p = generateArrangementVersion(example, {
    ...recommendDraft(example, example.parts[0], profile),
    transpose,
  }).project;
  for (const v of p.parts) v.notes = [];
  return p;
}
function apply(source: ScoreProject, project: ScoreProject) {
  ensemblePhrasing(source, project, source.parts[0], source.parts[2], []);
  return project.parts.flatMap((v) => v.notes);
}

// The chord label omits C. Only a repeated, ringing fourth above G can
// give the second soprano a turn here, between sustained G4 and D5.
function syncopation(tempo = 108, shift = 0) {
  const p = desks(tempo, shift), stage = choirGesture(p, []);
  const bars: Colour[] = [4, 16, 32].map(start => ({
    start,
    chords: [{ start, symbol: 'Gm', duration: 4, pitches: [55, 58, 62] }],
    bass: [1, 1.5, 2].map(t => note(start + t, 41, .5)),
    pitches: Array.from({ length: 8 }, (_, i) => [55, 58, 62, ...([3, 4].includes(i) ? [72] : [])]),
  }));
  p.parts.find(v => v.role === 'lead')!.notes = [note(4, 62 + shift, 1)];
  stage.parts.s.notes = [note(4, 74 + shift, 3)];
  stage.parts.a.notes = [note(4, 67 + shift, 3)];
  const play = () => {
    answerMotifs(p, stage, bars);
    return stage.parts.s2.notes;
  };
  return { bars, p, stage, play };
}

it.each([[84, -2], [110, 0], [141, 2]])('uses a recurring colour to answer a real bass figure at %i bpm', (tempo, shift) => {
  const { bars, stage, play } = syncopation(tempo, shift);
  const before = structuredClone([bars, stage.parts.s.notes, stage.parts.a.notes]);
  const line = play();
  expect(line.map(n => n.start)).toEqual([5, 5.5, 6]);
  expect(line.some(n => n.midi === 72 + shift)).toBe(true);
  expect(line.every(n => n.origin === 'arranged' && !n.sourceRef && n.vocalTask === 'upper-answer')).toBe(true);
  expect([bars, stage.parts.s.notes, stage.parts.a.notes]).toEqual(before);
});

it.each(['only overtones', 'interrupted', 'different chord', 'missing attack', 'lock', 'lead rub', 'low ceiling', 'occupied'])(
  'leaves the whole answer out with %s', mode => {
    const { bars, p, stage, play } = syncopation();
    if (mode === 'only overtones') for (const b of bars) for (const row of b.pitches) {
      if (row.includes(72)) row[row.indexOf(72)] = 84;
    }
    if (mode === 'interrupted') {
      // Two peaks before a gap must not certify the isolated one at beat 2.5.
      bars[0].pitches[4].pop();
      for (const i of [0, 1]) bars[0].pitches[i].push(72);
    }
    if (mode === 'different chord') bars[2].chords[0].pitches[1]++;
    if (mode === 'missing attack') bars[0].bass.splice(1, 1);
    if (mode === 'lock') p.arrangement!.locks = [{ first: 2, last: 2 }];
    if (mode === 'lead rub') p.parts.find(v => v.role === 'lead')!.notes.push(note(5.5, 71, 1));
    if (mode === 'low ceiling') stage.parts.s2.range = [60, 71];
    if (mode === 'occupied') stage.parts.s2.notes.push({ ...note(5.5, 70, .5), origin: 'manual' });
    const saved = structuredClone(p.parts);
    play();
    expect(p.parts).toEqual(saved);
  },
);

describe('recorded colour and a singable chorus', () => {
  it.each([
    [90, 29, 1],
    [116, 31, -1],
    [145, 30, 0],
  ])('answers on a bass anticipation in different keys at %i bpm', (bpm, root, shift) => {
    const source = changes(bpm, root),
      p = desks(bpm, shift),
      before = structuredClone(source);
    const out = apply(source, p);
    expect(source).toEqual(before);
    for (const t of [7.5, 27.5]) {
      const onset = out.filter((n) => n.start === t);
      expect(onset.length).toBeGreaterThanOrEqual(3);
      expect(onset.some((n) => n.id.startsWith('landing-') && (n.midi! - shift - root - 4) % 12 === 0)).toBe(
        true,
      );
      expect(onset.every((n) => n.origin === 'arranged' && !n.sourceRef)).toBe(true);
    }
    const choir = p.parts.filter(v => v.role === 'harmony' || v.role === 'bass');
    expect(inspectArrangement({...p,parts:choir}).warnings).toEqual([]);
  });
  it.each([
    'chord',
    'tie',
    'manual',
    'moved',
    'stale grid',
    'unstable',
    'duplicate bar',
    'rest',
    'silence',
    'guide edit',
  ])('rejects unsupported repetitions: %s', (change) => {
    const s = changes(104, 29),
      p = desks(104),
      bass = s.parts[2],
      data = s.source.analysis!.ensembleColours!;
    if (change === 'chord') s.chords[0].pitches[1]++;
    if (change === 'tie') bass.notes[0].tieTo = bass.notes[1].id;
    if (change === 'manual') bass.notes[0].origin = 'manual';
    if (change === 'moved') bass.notes[2].start += 0.25;
    if (change === 'stale grid') data.offsetSeconds = 0.2;
    if (change === 'unstable') data.bars[0].pitches[0].push(NaN);
    if (change === 'duplicate bar') data.bars[1].start = data.bars[0].start;
    if (change === 'rest') bass.notes.splice(2, 1);
    if (change === 'silence') data.bars[0].pitches.fill([]);
    if (change === 'guide edit') s.parts[1].roleSource = 'manual';
    expect(apply(s, p)).toEqual([]);
    if (change === 'moved') expect([...currentColours(s, bass).keys()]).toEqual([24, 28]);
  });
  it('keeps a bound high pickup, defers one answer to the free singer and protects a reserved interval', () => {
    const p = desks(112);
    const stage = choirGesture(p, [{ start: 12, end: 15 }]);
    const held = { ...note(7.75, 76, 0.5), sourceRef: 'mic', origin: 'arranged' as const };
    stage.parts.s2.notes = [held];
    expect(stage.phrase(10, 4, 'busy')).toBeUndefined();
    const line = stage.phrase(8, 4, 'answer')!;
    expect(line.put('s2', 0, 65, 0.5)).toBe(false);
    expect(line.put('s', 0, 65, 0.5)).toBe(false);
    expect(line.put('s', 0.75, 62, 0.75)).toBe(true);
    expect(line.commit(1)).toBe(true);
    expect(stage.parts.s2.notes).toEqual([held]);
    const before = structuredClone(p);
    const bad = stage.phrase(8, 4, 'bad')!;
    expect(bad.put('s2', 0.5, 60, 0.5)).toBe(true);
    expect(bad.commit(1)).toBe(false);
    expect(p).toEqual(before);
  });
});
