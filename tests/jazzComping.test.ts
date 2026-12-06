import { describe, expect, it } from 'vitest';
import { createBlankProject } from '../src/lib/demo';
import { recommendDraft, smallChoir } from '../src/lib/arrangementAdvisor';
import { generateArrangementVersion, generateRecommendedVersion } from '../src/lib/arrangementVersions';
import type { NoteEvent, ScoreProject } from '../src/lib/types';

function score(sync = true, program = 25) {
  const p = createBlankProject();
  p.title = 'Untitled';
  p.tempo = 76;
  p.measures = 8;
  let id = 0;
  const note = (midi: number, start: number, duration: number): NoteEvent => ({
    id: String(++id),
    midi,
    start,
    duration,
    velocity: 0.7,
  });
  const solo = p.parts[0];
  solo.notes = [];
  const keys = { ...solo, id: 'keys', role: 'instrument' as const, program, notes: [] as NoteEvent[] };
  p.parts = [solo, keys];
  p.chords = [];
  for (let i = 0; i < 8; i++) {
    const start = i * 4;
    const [symbol, pitches] = (
      [
        ['Dm9', [50, 53, 60, 64]],
        ['G13', [43, 53, 59, 64]],
        ['Cmaj7', [48, 55, 59, 64]],
        ['C#dim7', [49, 55, 58, 64]],
      ] as const
    )[i % 4];
    p.chords.push({ start, duration: i === 3 ? 3 : 4, symbol, pitches: [...pitches] });
    solo.notes.push(note(67, start, 1), note(69, start + 1, i % 4 === 3 ? 2 : 1), note(67, start + 3, 0.75));
    for (const x of sync ? [0, 0.5, 1.25, 2.25, 2.75, 3.5] : [0, 1, 2, 3])
      for (const tone of pitches.slice(1)) keys.notes.push(note(tone, start + x, 0.5));
    for (const x of [0, 1, 2, 3]) keys.notes.push(note(pitches[0], start + x, 0.75));
  }
  p.source.arrangementSections = ([0, 4] as const).map((i) => ({
    startBar: i + 1,
    bars: 4,
    id: String(i),
    label: 'Music',
    kind: i ? 'chorus' : 'verse',
    energy: i ? 4 : 2,
    texture: 'rhythm',
    bass: 'pulse',
  }));
  return p;
}
const suggest = (s: ScoreProject) => recommendDraft(s, s.parts[0], smallChoir);
const gen = (s: ScoreProject) => generateRecommendedVersion(s, suggest(s)).project;
const music = (s: ScoreProject) =>
  s.parts.map((p) => p.notes.map((n) => [n.start, n.duration, n.midi, n.lyric]));

describe('syncopated ballad ensemble', () => {
  it('requires actual offbeat chord attacks, independent of title or guitar patch', () => {
    expect(suggest(score()).balladPhrasing).toBe('comping');
    expect(suggest(score(true, 0)).balladPhrasing).toBe('comping');
    expect(suggest(score(false)).balladPhrasing).toBe('source-phrases');
    const odd = score();
    odd.timeSignature = [3, 4];
    expect(suggest(odd).balladPhrasing).not.toBe('comping');
  });
  it('keeps the lead and written silences, sounds the guide tones together and varies a return', () => {
    const s = score(),
      p = gen(s);
    expect(p.arrangement!.options.balladPhrasing).toBe('comping');
    expect(music(p)[0]).toEqual(music(s)[0]);
    expect(p.chords).toEqual(s.chords);
    for (const voice of p.parts.slice(1)) {
      expect(voice.notes.some((n) => n.start < 16)).toBe(true);
      expect(voice.notes.every((n) => n.start >= 16 || n.start + n.duration <= 15)).toBe(true);
      expect(voice.notes.every((n) => n.duration >= 1 / 3 - 1e-6)).toBe(true);
    }
    const stacks = p.parts[1].notes.map((n) =>
      p.parts
        .slice(1)
        .flatMap((v) =>
          v.notes
            .filter((m) => m.start <= n.start && m.start + m.duration > n.start)
            .map((m) => m.midi! % 12),
        ),
    );
    expect(stacks.some((row) => [5, 0, 4].every((pc) => row.includes(pc)))).toBe(true);
    expect(stacks.some((row) => [5, 11, 4].every((pc) => row.includes(pc)))).toBe(true);
    const attacks = (beat: number) =>
      p.parts
        .slice(1)
        .map((v) => v.notes.filter((n) => n.start >= beat && n.start < beat + 4).map((n) => n.start - beat));
    expect(attacks(0)).not.toEqual(attacks(16));
    expect(generateArrangementVersion(s, p.arrangement!.options, p).identical).toBe(true);
  });
  it('hands off two complete triplets only under a sustained lead at a cadence', () => {
    const s = score();
    const [solo, keys] = s.parts;
    const held = solo.notes.find((n) => n.start === 12)!;
    solo.notes = solo.notes.filter((n) => n.start <= 12 || n.start >= 16);
    held.duration = 3;
    keys.notes = keys.notes.filter((n) => n.start <= 12 || n.start >= 16);
    const o = suggest(s);
    const p = generateArrangementVersion(s, o).project;
    for (const [i, voice] of p.parts.slice(1, 3).entries()) {
      const run = voice.notes.filter((n) => n.sourceTuplet);
      expect(run.map((n) => n.sourceTuplet!.index)).toEqual([0, 1, 2]);
      expect(new Set(run.map((n) => n.sourceTuplet!.group)).size).toBe(1);
      run.forEach((n, j) => {
        expect(n.start).toBeCloseTo(12 + i + j / 3);
        expect(n.duration).toBeCloseTo(1 / 3);
        expect(s.chords[3].pitches.map((m) => m % 12)).toContain(n.midi! % 12);
      });
    }
    const simple = generateArrangementVersion(s, { ...o, difficulty: 'easy' }).project;
    expect(simple.parts.some((v) => v.notes.some((n) => n.sourceTuplet))).toBe(false);
    held.duration = 1;
    expect(gen(s).parts.some((v) => v.notes.some((n) => n.sourceTuplet))).toBe(false);
  });
  it('gives a slash bass its own attack without making the choir repeat the chord', () => {
    const s = score();
    const chord = s.chords[1];
    chord.duration = 3;
    s.chords.splice(2, 0, {
      ...chord,
      symbol: 'G13/C',
      start: 7,
      duration: 1,
      pitches: [36, ...chord.pitches],
    });
    const p = gen(s);
    const pickup = p.parts[4].notes.find((n) => n.start === 7);
    expect(pickup?.midi! % 12).toBe(0);
    for (const v of p.parts.slice(1, 4)) expect(v.notes.some((n) => n.start === 7)).toBe(false);
  });
  it('moves with the accompaniment, preserves an earlier take and respects a locked line', () => {
    const s = score(),
      o = suggest(s);
    const old = generateArrangementVersion(s, { ...o, balladPhrasing: 'source-phrases' }).project;
    old.arrangement!.locks = [{ first: 2, last: 2 }];
    const locked = generateRecommendedVersion(s, o, old).project;
    const inBar = (p: ScoreProject) =>
      music(p).map((row) => row.filter(([b]) => Number(b) >= 4 && Number(b) < 8));
    expect(inBar(locked)).toEqual(inBar(old));
    const p = gen(s);
    for (const n of s.parts[1].notes) if (n.start === 0.5) n.start = 0.75;
    const q = gen(s);
    expect(p.parts[2].notes[0].start).toBe(0.5);
    expect(q.parts[2].notes[0].start).toBe(0.75);
    expect(music(p)[0]).toEqual(music(q)[0]);
  });
});
