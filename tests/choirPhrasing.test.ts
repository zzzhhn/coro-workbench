import { it, describe, expect } from 'vitest';
import { recording } from './fixtures/vocalRecording';
import { generateArrangementVersion } from '../src/lib/arrangementVersions';
import { recommendDraft, smallChoir } from '../src/lib/arrangementAdvisor';
import { inspectArrangement } from '../src/lib/arrange';
import { currentColours, type Colour } from '../src/lib/recordingColours';
import { ensemblePhrasing } from '../src/lib/ensemblePhrasing';
import { choirGesture } from '../src/lib/choirGesture';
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
