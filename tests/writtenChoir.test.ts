import { describe, expect, it } from 'vitest';
import { createBlankProject } from '../src/lib/demo';
import { comparisonWindow } from '../src/lib/arrangementAdvisor';
import { generateArrangementVersion } from '../src/lib/arrangementVersions';
import { writtenChoirOptions, writtenChoirAnswer } from '../src/lib/writtenChoir';
import type { ScorePart, NoteEvent } from '../src/lib/types';

function choir() {
  const p = createBlankProject();
  p.measures = 3;
  p.parts = ['lead', 'harmony', 'harmony', 'bass'].map((role, i): ScorePart => {
    const notes: NoteEvent[] = [];
    for (let bar = 0; bar < 3; bar++) {
      const pair = [[60], [72, 70], [67, 65], [48]][i];
      pair.forEach((midi, j) =>
        notes.push({
          id: [i, bar, j].join('-'),
          midi,
          velocity: 0.7,
          start: bar * 4 + 2 + j,
          duration: 1,
          lyric: j ? '' : 'Hoo',
        }),
      );
    }
    return {
      ...p.parts[0],
      id: 'line' + i,
      name: 'Singer ' + i,
      shortName: 'v' + i,
      role: role as ScorePart['role'],
      roleSource: 'manual',
      program: 52,
      instrument: 'choir_aahs',
      notes,
    };
  });
  return p;
}

describe('written vocal arrangements', () => {
  it('roundtrips the score as written and moves only the two inner boundaries on request', () => {
    const p = choir(),
      original = structuredClone(p),
      opts = writtenChoirOptions(p)!;
    const a = generateArrangementVersion(p, opts).project;
    expect(a.parts).toEqual(p.parts);
    const change = { ...opts, variant: 1 };
    expect(writtenChoirAnswer(p)).toMatchObject({ first: 2, last: 3 });
    const b = generateArrangementVersion(p, change, a).project;
    expect(b.arrangement?.revision).toBe(2);
    expect(b.parts[0]).toEqual(p.parts[0]);
    expect(b.parts[3]).toEqual(p.parts[3]);
    expect(b.parts.map((pt) => pt.notes.map((n) => n.midi))).toEqual(
      p.parts.map((pt) => pt.notes.map((n) => n.midi)),
    );
    expect(b.parts[1].notes.map((n) => n.start)).toEqual([2, 3, 6, 7, 10, 11.5]);
    expect(b.parts[2].notes.map((n) => n.start)).toEqual([2, 3, 6, 6.5, 10, 11]);
    expect(b.parts[1].notes.map((n) => n.duration)).toEqual([1, 1, 1, 1, 1.5, 0.5]);
    expect(b.parts[2].notes.map((n) => n.duration)).toEqual([1, 1, 0.5, 1.5, 1, 1]);
    expect(generateArrangementVersion(p, change, b).identical).toBe(true);
    expect(generateArrangementVersion(p, opts, b).project.parts).toEqual(original.parts);
    expect(p).toEqual(original);
    a.arrangement!.locks = [{ first: 2, last: 2 }];
    expect(() => generateArrangementVersion(p, change, a)).toThrow(/锁定/);
    a.arrangement!.locks = [{ first: 1, last: 1 }];
    expect(generateArrangementVersion(p, change, a).project.parts[1].notes.at(-1)?.start).toBe(11.5);
  });
  it('does not infer an authored choir from accompaniment, guessed parts or unconfirmed stems', () => {
    const p = choir();
    p.parts[1].roleSource = 'model';
    expect(writtenChoirOptions(p)).toBeUndefined();
    p.parts[1].roleSource = undefined;
    expect(writtenChoirOptions(p)).toBeUndefined();
    p.parts[1].roleSource = 'manual';
    p.parts[3].role = 'instrument';
    expect(writtenChoirOptions(p)).toBeUndefined();
    p.parts[3].role = 'bass';
    p.source.kind = 'audio';
    expect(writtenChoirOptions(p)).toBeUndefined();
  });
  it('previews the same passage in both directions, even at a fast tempo', () => {
    const p = choir();
    p.measures = 16;
    p.tempo = 144;
    const opts = writtenChoirOptions(p)!;
    const a = generateArrangementVersion(p, opts).project;
    const b = generateArrangementVersion(p, { ...opts, variant: 1 }, a).project;
    expect(comparisonWindow(b, a)).toEqual({ first: 1, last: 4 });
    expect(comparisonWindow(a, b)).toEqual(comparisonWindow(b, a));
  });
  it('preserves distinct words, connected notes, simultaneous lines and exposed semitones', () => {
    for (const change of ['word', 'tie', 'slur', 'polyphony', 'collision']) {
      const p = choir(),
        line = p.parts[2].notes;
      if (change === 'word') line[3].lyric = 'you';
      if (change === 'tie') line[1].tieTo = line[2].id;
      if (change === 'slur') line[2].slurTo = line[3].id;
      if (change === 'polyphony') line.push({ ...line[2], id: 'split', midi: 60 });
      if (change === 'collision') p.parts[0].notes[1].midi = 66;
      expect(writtenChoirAnswer(p), change).toBeUndefined();
    }
  });
});
