import { describe, expect, it } from 'vitest';
import { createBlankProject } from '../src/lib/demo';
import { notePlaybackLevel, notesWithActiveDynamics } from '../src/lib/dynamics';
import { insertMeasures, deleteMeasures } from '../src/lib/measures';
import { performanceNotes } from '../src/lib/performance';
import { toMidi } from '../src/lib/music';
import { Midi } from '@tonejs/midi';
import { symbolPerformance, symbolPedalSpans } from '../src/lib/symbolPerformance';
import type { NoteEvent, StaffSymbol } from '../src/lib/types';

const note = (id: string, start: number, extra: Partial<NoteEvent> = {}): NoteEvent =>
  ({ id, start, midi: 60, duration: .5, velocity: .75, ...extra });
const fixture = (notes: NoteEvent[], symbols: StaffSymbol[] = []) => {
  const project = createBlankProject();
  project.measures = 4;
  project.parts[0].notes = notes;
  project.parts[0].symbols = symbols;
  return project;
};
const levels = (project: ReturnType<typeof fixture>) => performanceNotes(project.parts[0], project.tempo).map(notePlaybackLevel);

describe('staff expression playback', () => {
  it('keeps the old pipeline unchanged when only non-sounding symbols are added', () => {
    const project = fixture([note('a', 0, { dynamic: 'p' }), note('b', 1), note('c', 2, { dynamic: 'f' })],
      [{ tool: 'text', beat: 1, staff: 1, text: 'dolce' }]);
    const resolved = notesWithActiveDynamics(project.parts[0]);
    expect(symbolPerformance(project.parts[0], resolved)).toBe(resolved);
    expect(levels(project)).toEqual([.75 * .52, .75 * .52, .75 * .93]);
  });

  it('lets a native persistent dynamic replace the old one and yields to a later source mark', () => {
    const project = fixture([note('a', 0, { dynamic: 'p' }), note('b', 1), note('c', 2), note('d', 3, { dynamic: 'mf' })],
      [{ tool: 'dynamic-f', beat: 1, staff: 1 }]);
    const output = levels(project);
    expect(output[0]).toBeCloseTo(.75 * .52);
    expect(output[1]).toBeCloseTo(.75 * .93);
    expect(output[2]).toBeCloseTo(.75 * .93);
    expect(output[3]).toBeCloseTo(.75 * .8);
  });

  it.each(['sfz', 'sf', 'fz', 'rf'])('returns to the persistent p after a one-shot %s', accent => {
    const project = fixture([note('a', 0), note('b', 1), note('c', 2)],
      [{ tool: 'dynamic-p', beat: 0, staff: 1 }, { tool: `dynamic-${accent}`, beat: 1, staff: 1 }]);
    const output = levels(project);
    expect(output[0]).toBeCloseTo(.75 * .52);
    expect(output[1]).toBeGreaterThan(output[0]);
    expect(output[2]).toBeCloseTo(output[0]);
  });

  it('makes fp a forte attack followed by persistent piano, until a later source mark', () => {
    const project = fixture([note('a', 0, { dynamic: 'f' }), note('b', 1), note('c', 2), note('d', 3, { dynamic: 'mf' })],
      [{ tool: 'dynamic-fp', beat: 1, staff: 1 }]);
    const output = levels(project);
    expect(output[1]).toBeCloseTo(.75 * .98);
    expect(output[2]).toBeCloseTo(.75 * .52);
    expect(output[3]).toBeCloseTo(.75 * .8);
  });

  it('respects source voice scope, native staff scope and independent other staves', () => {
    const project = fixture([
      note('a1', 0, { dynamic: 'p', voice: '1' }), note('a2', 0, { voice: '2' }),
      note('b1', 1, { dynamic: 'f', dynamicScope: 'voice', voice: '1' }), note('b2', 1, { voice: '2' }),
      note('c1', 2, { voice: '1' }), note('c2', 2, { voice: '2' }),
      note('lower', 2, { staff: 2, dynamic: 'pp' }),
    ], [{ tool: 'dynamic-mf', beat: 2, staff: 1 }]);
    const output = levels(project);
    [.52, .52, .93, .52, .8, .8, .4].forEach((level, index) => expect(output[index]).toBeCloseTo(.75 * level));
  });

  it('ramps from the current level without an onset dip and holds the arrival until the next dynamic', () => {
    const project = fixture(Array.from({ length: 6 }, (_, i) => note(`n${i}`, i)), [
      { tool: 'dynamic-p', beat: 0, staff: 1 }, { tool: 'crescendo', beat: 1, endBeat: 3, staff: 1 },
      { tool: 'dynamic-mf', beat: 5, staff: 1 },
    ]);
    const output = levels(project);
    expect(output[1]).toBeCloseTo(output[0]);
    expect(output[2]).toBeGreaterThan(output[1]);
    expect(output[3]).toBeGreaterThan(output[2]);
    expect(output[4]).toBeCloseTo(output[3]);
    expect(output[5]).toBeCloseTo(.75 * .8);
  });

  it('restores the outer octave span after a nested one and stops exactly at the endpoint', () => {
    const project = fixture(Array.from({ length: 5 }, (_, i) => note(`n${i}`, i)), [
      { tool: 'octave-8va', beat: 0, endBeat: 4, staff: 1 }, { tool: 'octave-15mb', beat: 1, endBeat: 2, staff: 1 },
    ]);
    expect(performanceNotes(project.parts[0], 100).map(n => n.midi)).toEqual([72, 36, 72, 72, 60]);
    expect(project.parts[0].notes.every(n => n.midi === 60)).toBe(true);
  });
});

describe('staff pedal playback', () => {
  it('lets an unclosed pedal-down sustain through trailing empty bars to the score end', () => {
    const project = fixture([note('a', 0)], [{ tool: 'pedal-start', beat: 0, staff: 1 }]);
    expect(performanceNotes(project.parts[0], 100, 16)[0].duration).toBe(16);
    const midi = new Midi(toMidi(project));
    expect(midi.tracks[0].notes[0].durationTicks / midi.header.ppq).toBe(16);
  });
  it.each(['pedal-mark', 'pedal-bracket'])('uses the %s range for real sustain and ends at a same-pitch restrike', tool => {
    const project = fixture([note('a', 0), note('b', 2), note('other', 1, { midi: 64 })],
      [{ tool, beat: 0, endBeat: 4, staff: 1 }]);
    const original = structuredClone(project);
    const audible = performanceNotes(project.parts[0], project.tempo);
    expect(audible.map(n => [n.id, n.duration])).toEqual([['a', 2], ['b', 2], ['other', 3]]);
    expect(project).toEqual(original);
  });

  it('makes repeated down, change and up marks one physical pedal with a damping boundary', () => {
    const project = fixture([note('a', 0), note('b', 1.5, { midi: 64 }), note('c', 2.5, { midi: 67 })], [
      { tool: 'pedal-start', beat: 0, staff: 1 }, { tool: 'pedal-start', beat: .25, staff: 2 },
      { tool: 'pedal-change', beat: 1, staff: 1 }, { tool: 'pedal-end', beat: 3, staff: 1 },
    ]);
    expect(symbolPedalSpans(project.parts[0])).toEqual([{ start: 0, end: 1 }, { start: 1, end: 3 }]);
    expect(performanceNotes(project.parts[0], project.tempo).map(n => n.duration)).toEqual([1, 1.5, .5]);
  });

  it('deduplicates existing pedal intervals while preserving their repedal boundary and explicit release', () => {
    const project = fixture([note('a', 0), note('b', 3, { midi: 64 })], [
      { tool: 'pedal-bracket', beat: 0, endBeat: 4, staff: 1 }, { tool: 'pedal-change', beat: 1, staff: 1 },
      { tool: 'pedal-end', beat: 3, staff: 1 },
    ]);
    project.parts[0].pedals = [{ start: 0, end: 2 }, { start: 2, end: 4 }];
    const original = structuredClone(project);
    expect(symbolPedalSpans(project.parts[0])).toEqual([{ start: 0, end: 1 }, { start: 1, end: 2 }, { start: 2, end: 3 }]);
    expect(project).toEqual(original);
  });

  it('keeps pedal timing aligned after inserting and deleting whole measures', () => {
    const project = fixture([note('a', 4), note('b', 7, { midi: 64 })],
      [{ tool: 'pedal-bracket', beat: 4, endBeat: 8, staff: 1 }]);
    const inserted = insertMeasures(project, 2).project;
    expect(symbolPedalSpans(inserted.parts[0])).toEqual([{ start: 8, end: 12 }]);
    expect(performanceNotes(inserted.parts[0], inserted.tempo).map(n => [n.start, n.duration])).toEqual([[8, 4], [11, 1]]);
    const restored = deleteMeasures(inserted, 2).project;
    expect(symbolPedalSpans(restored.parts[0])).toEqual([{ start: 4, end: 8 }]);
    expect(performanceNotes(restored.parts[0], restored.tempo).map(n => [n.start, n.duration])).toEqual([[4, 4], [7, 1]]);
  });
});
