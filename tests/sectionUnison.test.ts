import { describe, expect, it } from 'vitest';
import { createBlankProject, createDemoProject } from '../src/lib/demo';
import { applySectionUnison, inspectArrangement, reuniteDivisi } from '../src/lib/arrange';
import { generateArrangementVersion } from '../src/lib/arrangementVersions';
import { fillSectionUnisons, dividedSections } from '../src/lib/sectionUnison';
import { validateProject } from '../src/lib/music';
import { notePlaybackLevel, notesWithActiveDynamics } from '../src/lib/dynamics';
import type { ArrangementOptions, NoteEvent, ScorePart } from '../src/lib/types';

it('defaults to the same unisons as applying the edit once to an existing Blue Hour score', () => {
  const source = createDemoProject();
  const options: ArrangementOptions = {
    preset: 'solo-satb', style: 'pop', difficulty: 'medium', engine: 'groove',
    transpose: 0, percussion: true, leadPartId: 'flute', bassPartId: 'cello',
    divisi: ['S', 'A', 'T', 'B'],
  };
  const separate = generateArrangementVersion(source, { ...options, sectionUnison: false }).project;
  const joined = generateArrangementVersion(source, options).project;
  const edit = reuniteDivisi(separate);
  const changed = new Set(edit.additions.map(a => a.partId));
  expect(changed).toEqual(new Set(['voice-s2', 'voice-a2', 'voice-t2', 'voice-b2']));
  expect(joined.parts).toEqual(edit.project.parts);
  expect(joined.parts.filter(p => p.role === 'lead' || p.role === 'percussion'))
    .toEqual(separate.parts.filter(p => p.role === 'lead' || p.role === 'percussion'));
  expect(reuniteDivisi(joined).project).toBe(joined);
  expect(validateProject(joined)).toEqual([]);
});

it('regenerates against the actual locked phrase, never reattacking a missed sustain on the next barline', () => {
  const source = createDemoProject();
  const options: ArrangementOptions = {
    preset: 'solo-satb', style: 'pop', difficulty: 'medium', engine: 'groove',
    transpose: 0, percussion: true, leadPartId: 'flute', bassPartId: 'cello', divisi: ['S'],
  };
  const current = generateArrangementVersion(source, options).project;
  const s2 = current.parts.find(p => p.id === 'voice-s2')!;
  expect(s2.notes[1]).toMatchObject({ start: 4, midi: 72, duration: 7.5 });
  const accepted = { ...s2.notes[0], midi: 60, origin: 'manual' as const };
  s2.notes[0] = accepted;
  current.arrangement!.locks = [{ first: 1, last: 1 }];
  const next = generateArrangementVersion(source, options, current).project;
  const line = next.parts.find(p => p.id === 'voice-s2')!;
  expect(line.notes.filter(n => n.start < 12)).toEqual([accepted]);
  expect(line.notes[1]).toMatchObject({ start: 12, midi: 69 });
  expect(next.arrangement!.locks).toEqual(current.arrangement!.locks);
  expect(validateProject(next)).toEqual([]);
});

function note(start: number, duration = 1, midi: number | null = 62, extra: Partial<NoteEvent> = {}): NoteEvent {
  return { id: 'line-' + start, start, duration, midi, velocity: .7, ...extra };
}
function score(...lines: NoteEvent[][]) {
  const base = createBlankProject();
  base.measures = 6;
  base.parts = lines.map((notes, i): ScorePart => ({
    ...base.parts[0], name: 'Soprano ' + (i + 1), shortName: 'S' + (i + 1), role: 'harmony', notes, id: 'track-' + i,
  }));
  return base;
}

describe('whole-bar section unison', () => {
  it('keeps a divided recording open under either lead, including pickups and held releases', () => {
    const p = score([note(0), note(4), note(8), note(12), note(16)], []);
    const lead = { ...p.parts[0], role: 'lead' as const, id: 'a', notes: [note(3.75, 1)] };
    p.parts.push(lead, { ...lead, id: 'b', notes: [note(13.5, 1)] });
    const options: ArrangementOptions = { preset: 'solo-satb', style: 'pop', difficulty: 'medium',
      engine: 'groove', transpose: 0, percussion: false, vocalWriting: 'ensemble-2', divisi: ['S'] };
    const saved = structuredClone(p);
    const joined = applySectionUnison(p, options);
    expect(joined.parts[1].notes.map(n => n.start)).toEqual([8, 16]);
    expect(applySectionUnison(p, { ...options, sectionUnison: false })).toBe(p);
    expect(reuniteDivisi(joined).project.parts[1].notes.map(n => n.start)).toEqual([0, 4, 8, 12, 16]);
    expect(p).toEqual(saved);
  });

  it('works both ways without filling holes within a phrase or copying the new material twice', () => {
    const p = score([note(0), note(2), note(8, 3)], [note(4, 1), note(11.75, .25)]);
    const original = structuredClone(p);
    const { project, additions } = fillSectionUnisons(p);
    expect(p).toEqual(original);
    expect(additions).toHaveLength(2);
    expect(project.parts.map(part => part.notes.map(n => n.start))).toEqual([[0, 2, 4, 8], [0, 2, 4, 11.75]]);
    expect(fillSectionUnisons(project).project).toBe(project);
    expect(validateProject(project)).toEqual([]);
  });

  it('counts held notes, melody-free speech and hand-edited rests, and respects locks', () => {
    const p = score([note(0), note(4), note(8), note(12), note(16), note(20)],
      [note(3, 2), note(8, 1, 71, { vocalDelivery: 'spoken' }), note(12, 4, null, { origin: 'manual' }), note(20, 4, null)]);
    p.arrangement = { options: { preset: 'solo-satb', style: 'pop', difficulty: 'medium', transpose: 0, percussion: false },
      locks: [{ first: 5, last: 5 }], report: { changes: [], warnings: [], ranges: [] } };
    const { project, additions } = reuniteDivisi(p);
    expect(additions).toMatchObject([{ first: 6, last: 6 }]);
    expect(project.parts[1].notes.slice(0, 3)).toEqual(p.parts[1].notes.slice(0, 3));
    expect(project.parts[1].notes[3]).toMatchObject({ start:20, midi:62, origin:'arranged' });
    expect(p.arrangement.report.changes).toEqual([]);
    expect(project.arrangement!.report.ranges).toHaveLength(2);
  });

  it('keeps ties within a contiguous run, clips at the next independent bar and strips source references', () => {
    const p = score([note(0, 3, 64, { lyric:'君', lyricReading:'kimi', sourceRef:'orig', tieTo:'line-3' }),
      note(3, 5, 64, { slurTo:'line-9' }), note(9,1)], [note(7, 1)]);
    p.timeSignature = [6, 8];
    const { project } = fillSectionUnisons(p);
    const [a, b, c] = project.parts[1].notes;
    expect(a).toMatchObject({ start:0, duration:3, midi:64, lyric:'君', lyricReading:'kimi', tieTo:b.id });
    expect(a.sourceRef).toBeUndefined();
    expect(b).toMatchObject({ start:3, duration:3 });
    expect(b.slurTo).toBeUndefined();
    expect(c).toEqual(p.parts[1].notes[0]);
    expect(validateProject(project)).toEqual([]);
  });

  it('recognizes localized SATB and Roman numerals, even with misleading staff IDs', () => {
    for (const [one,two] of [['Soprano','Soprano II'],['女低音一','女低音二'],['Tenor I','Tenor II'],['B.','B2']]) {
      const p = score([note(0)], []);
      for (const [i,part] of p.parts.entries()) {
        part.shortName = part.name = [one,two][i];
        if (one === 'B.') part.role = 'bass';
      }
      expect(fillSectionUnisons(p).additions).toHaveLength(1);
    }
    const p = score([note(0)], [], [], [], []);
    Object.assign(p.parts[1], { id: 'voice-s2', role: 'lead', name:'领唱 B' });
    Object.assign(p.parts[2], { role: 'percussion' });
    Object.assign(p.parts[3], { role: 'instrument' });
    Object.assign(p.parts[4], { name: 'Solo 2' });
    expect(dividedSections(p.parts)).toEqual([]);
    expect(fillSectionUnisons(p).project).toBe(p);
  });

  it('accepts an unnumbered principal with a custom abbreviation, but never guesses across sections', () => {
    const p = score([note(0)], []);
    Object.assign(p.parts[0], {name:'Alto', shortName:'Amy'});
    Object.assign(p.parts[1], {name:'Alto', shortName:'A2'});
    expect(fillSectionUnisons(p).additions).toHaveLength(1);
    p.parts[1].shortName='T2';
    expect(dividedSections(p.parts)).toEqual([]);
  });

  it('uses the nearest compatible singer and refuses to stack a chord onto one singer', () => {
    const p = score([note(0, 1, 72), note(4,3), note(5)], [note(0, 1, 64)], []);
    p.parts[2].range = [60, 68];
    expect(fillSectionUnisons(p).project.parts[2].notes.map(n => n.midi)).toEqual([64]);
    p.parts[2].range = [54, 59];
    expect(fillSectionUnisons(p).project.parts[2].notes).toEqual([]);
  });

  it('waits for a singable syllable, never a melisma or the middle of a held note', () => {
    const p = score([
      note(4, .75, 79, { lyric: 'woo' }), note(4.75, .75, 70),
      note(5.5, 3, 79, { lyric: 'woo' }), note(8.5, .5, 78),
      note(9, 1, 69, { lyric: 'la' }), note(10, 1, 67),
    ], [note(3, .75, 64)]);
    const { project, additions } = fillSectionUnisons(p);
    expect(project.parts[1].notes.map(n => n.start)).toEqual([3, 9, 10]);
    expect(additions.filter(x => x.partId === p.parts[1].id)).toMatchObject([{ first: 3, last: 3, notes: 2 }]);
    expect(fillSectionUnisons(project).project).toBe(project);
  });

  it('checks the return to the written phrase and prefers a safe full line over a risky neighbour', () => {
    const p = score([note(3, 1, 60), note(8, 2, 62)],
      [note(4, 2, 62, { lyric: 'doo' }), note(6, 2, 78, { lyric: 'bah' })],
      [note(4, 2, 65), note(6, 2, 64)]);
    const next = fillSectionUnisons(p);
    expect(next.project.parts[0].notes.map(n => n.midi)).toEqual([60, 65, 64, 62]);
    expect(next.additions.find(a => a.partId === 'track-0')?.donorId).toBe('track-2');
    const pair = score([note(8, 2, 55)], [note(4, 2, 65, { lyric: 'a' }), note(6, 2, 70, { lyric: 'b' })]);
    expect(fillSectionUnisons(pair).project.parts[0].notes.map(n => n.midi)).toEqual([65, 55]);
  });

  it('keeps an unsingable bar silent without eating its rest or clipping a tied group', () => {
    const p = score([note(4, 1, 77, { slurTo:'line-5' }), note(5, 1, 62, { lyric:'ah', tieTo:'line-6' }), note(6)],
      [note(3, 1, 61), note(4, 4, null)]);
    expect(fillSectionUnisons(p).project.parts[1]).toBe(p.parts[1]);
  });

  it('times a breath using the performance clock and does not treat speech candidates as pitches', () => {
    const p = score([note(4, 1, 72)], [note(3, .5, 60)]);
    p.tempo = 120; // 250 ms at the written tempo
    expect(fillSectionUnisons(p).project.parts[1]).toBe(p.parts[1]);
    p.parts[0].symbols = [{ tool: 'tempo-rit', staff: 1, beat: 0, endBeat: 3 }];
    expect(fillSectionUnisons(p).project.parts[1].notes.map(n => n.midi)).toEqual([60, 72]);
    delete p.parts[0].symbols;
    Object.assign(p.parts[1].notes[0], { midi: 41, vocalDelivery: 'spoken' });
    expect(fillSectionUnisons(p).project.parts[1].notes.map(n => n.midi)).toEqual([41, 72]);
  });

  it('keeps a breathing window when joining otherwise continuous lines on either side', () => {
    const p = score([note(4, 4)], [note(0, 4), note(8, 4)]);
    p.tempo = 60;
    expect(fillSectionUnisons(p).project.parts[1]).toBe(p.parts[1]);
    p.tempo = 120;
    expect(fillSectionUnisons(p).project.parts[1].notes.map(n => n.start)).toEqual([0, 4, 8]);
  });

  it('allows a smooth held-vowel handoff right after a written line', () => {
    const p = score([note(2, 4, 63, { lyric: 'oo' }), note(6, 2, 64)], [note(2.5, 1.5, 61)]);
    const next = fillSectionUnisons(p);
    expect(next.project.parts[1].notes.map(n => [n.start, n.duration, n.midi]))
      .toEqual([[2.5, 1.5, 61], [4, 2, 63], [6, 2, 64]]);
  });

  it('does not reattack the last fragment of a vowel just because it spilled into a rest bar', () => {
    const p = score([note(0, 5, 56, { lyric: 'Ooh' })], [note(3, 1, 60)]);
    expect(fillSectionUnisons(p).project.parts[1]).toBe(p.parts[1]);
    // A singer already sharing the vowel keeps its complete duration.
    p.parts[1].notes = [];
    expect(fillSectionUnisons(p).project.parts[1].notes).toMatchObject([{ start: 0, duration: 5 }]);
  });

  it('carries the final diminuendo with the shared ending but never into another solo line', () => {
    const p = score([note(16, 3), note(19, 1, 62, { tieTo: 'line-20' }), note(20, 4)], []);
    const dim = { tool: 'diminuendo', staff: 1, beat: 16, endBeat: 20 };
    p.parts[0].symbols = [dim, { ...dim, tool: 'tempo-rit' }];
    const copy = fillSectionUnisons(p).project.parts[1];
    expect(copy.symbols).toEqual([dim]);
    expect(copy.notes[1].tieTo).toBe(copy.notes[2].id);
    p.parts[1].notes = [note(20, 1, 60, { id: 'own-ending' })];
    expect(fillSectionUnisons(p).project.parts[1].symbols).toBeUndefined();
    p.parts[1].notes = [];
    p.parts[1].symbols = [{ ...dim, tool: 'crescendo' }];
    expect(fillSectionUnisons(p).project.parts[1].symbols).toEqual(p.parts[1].symbols);
  });

  it('does not let a shared piano dynamic suppress the next independent answer', () => {
    const p = score([note(0, 1, 65, { dynamic: 'p' }), note(4), note(8, 1, 64, { dynamic: 'pp' })],
      [note(2, 1, 63, { dynamic: 'mf' }), note(12)]);
    const before = notesWithActiveDynamics(p.parts[1]).map(notePlaybackLevel);
    const [first, second] = fillSectionUnisons(p).project.parts.map(notesWithActiveDynamics);
    expect(second.map(n => n.start)).toEqual([2, 4, 8, 12]);
    expect(second.filter(n => !n.id.startsWith('unison-')).map(notePlaybackLevel)).toEqual(before);
    for (const i of [1, 2]) expect(notePlaybackLevel(second[i])).toBeCloseTo(.67 * notePlaybackLevel(first[i]));
  });

  it('reports connected leaps but treats a new cue after a full rest as a fresh entry', () => {
    const p = score([note(0, 1, 55), note(1, 1, 68), note(6, 1, 53)], []);
    expect(inspectArrangement(p).warnings.filter(x => x.includes('跳进'))).toEqual([expect.stringContaining('有 1 次')]);
    p.tempo = 120;
    p.parts[0].symbols = [{ tool: 'tempo-rit', staff: 1, beat: 0, endBeat: 1 }];
    p.parts[0].notes = [note(1, 1, 59), note(2.5, 1, 71)];
    const report = inspectArrangement(p);
    expect(report.warnings.join('')).not.toContain('跳进');
    expect(report.breathing?.[0].longestPhraseSeconds).toBeCloseTo(.5 / .72);
  });

  it('checks adjacent additions across a change of donor in three-part divisi', () => {
    const p = score([note(3, 1, 57)], [note(4, 4, 59)], [note(8, 2, 74), note(10, 2, 64)]);
    const { project } = fillSectionUnisons(p);
    expect(project.parts[0].notes.map(n => n.midi)).toEqual([57, 59, 64]);
    expect(fillSectionUnisons(project).project).toBe(project);
  });
});
