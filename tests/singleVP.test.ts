import { describe, expect, it } from 'vitest';
import { singleVP } from '../src/lib/singleVP';
import type { NoteEvent } from '../src/lib/types';

function hit(id: string, start: number, midi: number | null, lyric?: string): NoteEvent {
  return { id, start, midi, lyric, duration: 0.5, velocity: 0.6 };
}

function fill(k: number) {
  return [hit('open', k, 46, 'ch'), hit('tap', k + 1 / 3, 42, 't'), hit('click', k + 2 / 3, 37, 'ka')].map(
    (n, index) => ({
      ...n,
      duration: 1 / 3,
      sourceTuplet: { group: 'triple', index, count: 3, actual: 3, normal: 2, type: 'eighth', dots: 0 },
    }),
  );
}

describe('a percussion line for one singer', () => {
  it('keeps an offbeat hat across the pulse only if the next written gesture leaves room', () => {
    const pickup = { ...hit('pickup', 0.5, 46, 'psh'), duration: 1 };
    const next = hit('snare', 1.5, 38, 'pf');
    expect(singleVP([next], [pickup], 116)).toEqual([pickup, next]);
    for (const midi of [36, null]) {
      const occupied = hit('next', 1, midi);
      expect(singleVP([occupied], [pickup], 116)).toEqual([occupied]);
    }
    const near = { ...hit('fast', 0.875, 42), duration: 0.15 };
    const anchor = hit('anchor', 1.0625, 38);
    expect(singleVP([anchor], [near], 136)).toEqual([anchor]);
  });
  it('fits a complete tongue roll around the backbeat, never a second grid', () => {
    const snare = hit('anchor', 1, 38, 'pf');
    const a = [snare, hit('hat', 1.5, 42, 'ts')];
    const b = fill(1);
    const combined = singleVP(a, b, 105);
    expect(combined.map((n) => n.lyric)).toEqual(['pf', 't', 'ka']);
    expect(combined.map((n) => n.sourceTuplet)).toEqual(b.map((n) => n.sourceTuplet));
    expect(combined[0].id).toBe(snare.id);
    expect(snare.duration).toBe(0.5);
    expect(b[0].lyric).toBe('ch');
  });
  it('can replace a printed triplet rest with the kick without losing its bracket', () => {
    const air: NoteEvent[] = fill(0);
    air[0] = { ...air[0], midi: null, lyric: undefined };
    const out = singleVP([hit('kick', 0, 36, 'b')], air, 105);
    expect(out.map((n) => n.id)).toEqual(['kick', 'tap', 'click']);
    expect(out[0].sourceTuplet).toEqual(air[0].sourceTuplet);
  });
  it('retains a syncopated kick and declines a conflicting triplet or a too-fast roll', () => {
    const pattern = [hit('b', 0, 36), hit('b2', 0.5, 36)];
    expect(singleVP(pattern, fill(0), 105)).toEqual(pattern);
    expect(singleVP(pattern.slice(0, 1), fill(0), 168)).toEqual(pattern.slice(0, 1));
    expect(singleVP(pattern, fill(0).slice(0, 2), 105)).toEqual(pattern);
  });
  it('keeps bright hats in the available slots without changing hard hits or adding a flam', () => {
    const main = [hit('hh', 0.5, 42, 'ts'), hit('low', 1, 36, 'b'), hit('sn', 2, 38, 'pf')];
    const light = [0.5, 1, 1.5, 1.83].map((t, i) => ({
      ...hit('air' + i, t, 46, 'tsi'),
      duration: i === 2 ? 0.33 : 0.16,
    }));
    expect(singleVP(main, light, 105).map((n) => n.lyric)).toEqual(['tsi', 'b', 'tsi', 'pf']);
  });
  it('leaves a sustained stroke and existing tuplets alone, including the next beat', () => {
    const main = [{ ...hit('psh', 0.5, 46), duration: 1 }, ...fill(2)];
    expect(singleVP(main, [hit('air', 1, 42), hit('air2', 2, 46)], 105)).toEqual(main);
  });
  it('rejects a polyphonic starting part or an invalid tempo', () => {
    expect(() => singleVP([hit('h', 1, 42), hit('s', 1, 38)], [], 100)).toThrow();
    expect(() => singleVP([], [], 0)).toThrow();
  });
  it('checks sounding neighbours even across very short written rests', () => {
    const short = (id: string, start: number, midi: number | null) => ({
      ...hit(id, start, midi),
      duration: 0.0625,
    });
    const previous = [short('previous', 0.875, 36), short('breath', 0.9375, null)];
    const next = [short('breath', 1, null), short('next', 1.0625, 38)];
    expect(singleVP(previous, [short('h', 1, 42)], 105)).toEqual(previous);
    expect(singleVP(next, [short('h', 0.9375, 42)], 105)).toEqual(next);
  });
  it('does not erase a main stroke just because a second part reuses its ID', () => {
    const main = Array.from({ length: 28 }, (_, i) => hit('anchor' + i, i / 2, i % 2 ? 38 : 36));
    const extras = main.map((n) => hit(n.id, n.start, 46));
    expect(singleVP(main, extras, 105)).toEqual(main);
  });
  it('makes breathing space in a continuous passage without changing a kick or an existing solo', () => {
    const anchors = Array.from({ length: 16 }, (_, i) => hit('b' + i, i, 36));
    const brushes = anchors.map((_, i) => hit('a' + i, i + 0.5, 46, 'tsi'));
    const out = singleVP(anchors, brushes, 100);
    expect(out.filter((n) => n.midi === 36)).toEqual(anchors);
    expect(out.filter((n) => n.midi === 46).length).toBeLessThan(16);
    expect(out.filter((n) => n.midi === 46).length).toBeGreaterThan(12);
    expect(out.some((n, i) => i > 0 && n.start - out[i - 1].start >= 1)).toBe(true);
    expect(singleVP(out, [], 100)).toEqual(out);
  });
  it('protects a written primary swing cell at a breath boundary and avoids a short grace flam', () => {
    const intro = Array.from({ length: 20 }, (_, i) => hit('b' + i, i / 2, i % 2 ? 42 : 36));
    const base = [...intro, ...fill(10)];
    const colour = intro.filter((_, i) => i % 2).map((n) => hit('a' + n.id, n.start, 46, 'tsi'));
    expect(singleVP(base, colour, 100).slice(-3)).toEqual(base.slice(-3));
    const close = [{ ...hit('last', 0.83, 42), duration: 0.16 }];
    expect(singleVP([hit('down', 1, 38)], close, 105).map((n) => n.id)).toEqual(['down']);
  });
});
