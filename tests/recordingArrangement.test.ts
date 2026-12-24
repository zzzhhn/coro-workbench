import { describe, expect, it } from 'vitest';
import { createBlankProject } from '../src/lib/demo';
import { analyzeSong, recommendDraft, smallChoir } from '../src/lib/arrangementAdvisor';
import { generateRecommendedVersion } from '../src/lib/arrangementVersions';
import { initialArrangementOptions } from '../src/lib/arrangementDefaults';
import { roomForAnswer, sungBass } from '../src/lib/arrangeRecording';
import { recordingBasis } from '../src/lib/recordingArrangement';
import { validateProject } from '../src/lib/music';
import type { EnsembleProfile, NoteEvent, ScorePart, ScoreProject } from '../src/lib/types';

function recording(offset = 1.5, bpm = 104) {
  const p = createBlankProject();
  p.tempo = bpm;
  p.measures = 8;
  let id = 0;
  const note = (start: number, midi: number, duration: number, velocity = 0.78): NoteEvent => ({
    id: 'source' + ++id,
    start,
    midi,
    duration,
    velocity,
  });
  const starts = Array.from({ length: p.measures }, (_, i) => 4 * i);
  const track = (key: string, role: ScorePart['role'], events: (t: number) => NoteEvent[]): ScorePart => ({
    ...p.parts[0],
    role,
    id: key,
    name: key,
    notes: starts.flatMap(events),
  });
  p.source = {
    ...p.source,
    kind: 'audio',
    analysis: {
      transforms: [],
      quality: {
        accompanimentHarmonyVersion: 'accompaniment-segments-1',
        harmonyCoverage: 1,
        bassLineVersion: 'periodic-bass-1',
        bassPeriodicShare: 0.9,
        drumHitVersion: 'stem-kit-hits-1',
      },
    },
  };
  p.chords = starts.map((start, i) => ({
    start,
    duration: 4,
    ...(i % 2 ? { symbol: 'F', pitches: [53, 57, 60] } : { symbol: 'C', pitches: [48, 52, 55] }),
  }));
  p.parts = [
    track('voice', 'lead', (t) => [note(t, 67, 0.5), note(t + 1, 72, 2)]),
    track('picked', 'bass', (t) => [note(t, t % 8 ? 29 : 36, 1), note(t + 2, t % 8 ? 36 : 31, 1.5)]),
    track('band', 'instrument', (t) => [note(t, 60, 1), note(t, t % 8 ? 65 : 64, 1)]),
    track('drum', 'percussion', (t) => [
      note(t, 36, 0.25),
      note(t + offset, 38, 0.25),
      note(t + 2, 36, 0.25),
      note(t + 3, 38, 0.25),
    ]),
  ];
  return p;
}

const write = (p: ScoreProject) =>
  generateRecommendedVersion(
    p,
    recommendDraft(
      p,
      p.parts.find((v) => v.role === 'lead')!,
      smallChoir,
    ),
  ).project;
const pitchTime = (v: ScorePart) => v.notes.map((n) => [n.start, n.duration, n.midi]);
const at = (p: ScoreProject, offset: number) =>
  p.parts
    .filter((v) => v.role === 'harmony')
    .flatMap((v) => v.notes)
    .filter((n) => n.start % 4 === offset && n.midi !== null).length;

describe('recordings in the ordinary first-draft path', () => {
  it('gives a recorded phrase an edge breath without overwriting a singer or moving the bass', () => {
    const v = recording().parts[0];
    const tone = (start: number, duration: number, midi: number) => ({
      id: 'v' + midi,
      start,
      duration,
      midi,
      velocity: 0.65,
      origin: 'arranged' as const,
    });
    const held = tone(0, 3, 66);
    const parts: ScorePart[] = [tone(0, 4, 72), held, tone(0, 3, 54), tone(0, 4, 46)].map((n) => ({ ...v, notes: [n] }));
    const before = structuredClone(parts);
    const line = [tone(0, 0.5, 65), tone(0.5, 1, 62), tone(1.5, 1.5, 60)];
    const space = roomForAnswer(parts, 2, line, 0.5);
    expect(space?.breath?.replacement).toEqual({ ...held, start: 0.5, duration: 2.5 });
    expect(parts).toEqual(before);
    // Also allow a clean release, but never punch a hole in the middle.
    expect(
      roomForAnswer(parts, 2, [tone(0, 2.5, 62), tone(2.5, 0.5, 65)], 0.5)?.breath?.replacement.duration,
    ).toBe(2.5);
    expect(
      roomForAnswer(parts, 2, [tone(0, 1, 62), tone(1, 0.25, 65), tone(1.25, 1, 62)], 0.5),
    ).toBeUndefined();
    expect(roomForAnswer(parts, 2, [tone(0, 0.5, 47), tone(0.5, 1, 60)], 0.5)).toBeUndefined();
    for (const extra of [
      { id: 'answer-line-A-1' },
      { tieTo: 'next' },
      { origin: undefined },
      { duration: 0.75 },
    ]) {
      parts[1].notes = [{ ...held, ...extra }];
      expect(roomForAnswer(parts, 2, line, 0.5)).toBeUndefined();
    }
  });

  it('only aligns a late attack with a local kit hit and preserves a pickup, a triplet and a distant phrase', () => {
    const p = recording();
    const band = recordingBasis(p, p.parts[0])!;
    const hits = [0, 4, 8, 12, 20, 24, 28];
    band.accents = new Map(hits.map((t) => [t, 0.8]));
    const entry = (start: number, i: number) => ({
      id: 'attack' + i,
      start,
      duration: 0.5,
      midi: 43 + (i % 3),
      velocity: 0.81,
    });
    const line = [0.125, 4.125, 8.125, 10.625, 12.125, 19.875, 23 + 2 / 3, 27.875, 48.625].map(entry);
    const original = structuredClone(line);
    const sung = sungBass(line, band, 110, 56, [40, 55]);
    expect(sung.map((n) => n.start)).toEqual([0, 4, 8, 10.625, 12, 19.875, 23 + 2 / 3, 27.875, 48.625]);
    expect(sung[3].duration).toBe(0.5);
    expect(line).toEqual(original);
    // A single stray hit does not justify moving a whole phrase.
    band.accents = new Map([[8, 0.8]]);
    expect(sungBass(line, band, 110, 56, [40, 55])[3].start).toBe(10.625);
    const joined = sungBass([entry(8.125, 0), entry(8.625, 1)], band, 110, 12, [40, 55]);
    expect(joined[0].start).toBe(8);
    expect(joined[0].start + joined[0].duration).toBe(joined[1].start);
    // A more specific attack always overrides a neighbouring beat.
    band.accents = new Map([...hits, 10.5, 10.625].map((t) => [t, 0.8]));
    expect(sungBass(line, band, 110, 56, [40, 55])[3].start).toBe(10.625);
  });

  it.each([92, 113.6, 149])('keeps short bass syllables printable at %s BPM', (tempo) => {
    const p = recording(1.5, tempo);
    const line = [0, 0.5, 2].map((start, i) => ({
      id: 'n' + i,
      start,
      duration: 0.25,
      midi: 41 + i,
      velocity: 0.8,
    }));
    const b = sungBass(line, recordingBasis(p, p.parts[0])!, tempo, 4 * p.measures, [40, 55]);
    expect(b.map((n) => n.start)).toEqual(line.map((n) => n.start));
    for (const [i, n] of b.entries()) {
      expect(n.duration * 8).toBeCloseTo(Math.round(n.duration * 8), 6);
      expect((60 * n.duration) / tempo).toBeGreaterThanOrEqual(0.17);
      expect(n.start + n.duration).toBeLessThanOrEqual(b[i + 1]?.start ?? 4 * p.measures);
    }
  });

  it('keeps a pedal in register across breaths without bridging a rest or crowding the solo', () => {
    const p = recording(1.5, 80);
    const band = recordingBasis(p, p.parts[0])!;
    const pedal = [0, 4, 8].map((start, i) => ({
      id: 'pedal-' + i, start, duration: i === 1 ? 1 : 3, midi: 53, velocity: .7,
    }));
    const bass = sungBass(pedal, band, 80, 16, [40, 55]);
    expect(bass.map(n => [n.start, n.duration, n.midi])).toEqual([[0, 3, 41], [4, 1, 41], [8, 3, 41]]);
    const lead = [{ ...pedal[1], midi: 42 }];
    expect(sungBass(pedal, band, 80, 16, [40, 55], lead)[1].midi).toBe(53);
  });

  it('sings the connected body of a soft repeating low string, releasing at the real break', () => {
    const p = recording(1.5, 80);
    p.source.analysis!.quality!.arrangementDraftVersion = 'recording-arrangement-draft-1';
    const bass = p.parts[1];
    bass.notes = [0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11].map((start) => ({
      id: 'string-' + start, start, duration: .875, midi: start < 4 ? 48 : 53,
      velocity: .7, origin: 'transcribed',
    }));
    const original = structuredClone(p);
    const sung = write(p).parts.find((v) => v.role === 'bass')!.notes;
    expect(sung[0]).toMatchObject({ start: 0, duration: 3.875, midi: 48 });
    expect(sung[1]).toMatchObject({ start: 4, duration: 1.875 });
    expect(sung.some(n => n.start < 7 && n.start + n.duration > 6)).toBe(false);
    // A long pedal has room in the lower octave after the rest. The tenor
    // should not have to sing above an upper-register bass for four beats.
    expect(sung.find(n => n.start === 8)?.midi).toBe(41);
    expect(sung.at(-1)!.start + sung.at(-1)!.duration).toBeLessThanOrEqual(11.875);
    expect(p).toEqual(original);
  });

  it('uses real accents, even without a VP, preserving the entire lead and the source', () => {
    const p = recording(),
      before = structuredClone(p);
    expect(analyzeSong(p, p.parts[0]).uncertain).toBe(true);
    expect(initialArrangementOptions(p, p.parts[0])).toMatchObject({
      engine: 'groove',
      bassPartId: 'picked',
    });
    const g = write(p);
    expect(g.parts.map((v) => v.role)).toEqual(['lead', 'harmony', 'harmony', 'harmony', 'bass']);
    expect(pitchTime(g.parts[0])).toEqual(pitchTime(p.parts[0]));
    expect(at(g, 1.5)).toBeGreaterThanOrEqual(4);
    expect(at(g, 2.75)).toBe(0);
    const moved = write(recording(2.75));
    expect(at(moved, 2.75)).toBeGreaterThanOrEqual(4);
    expect(at(moved, 1.5)).toBe(0);
    expect(p).toEqual(before);
    expect(validateProject(g)).toEqual([]);
    expect(validateProject(moved)).toEqual([]);
  });

  it('rejects stale metadata, cymbal spill, and unsupported harmony without opting old projects in', () => {
    for (const reason of ['hats', 'empty', 'weak', 'missing bass', 'other meter', 'old']) {
      const p = recording();
      if (reason === 'hats') p.parts[3].notes.forEach((n) => (n.midi = 42));
      if (reason === 'empty') p.chords = [];
      if (reason === 'weak') p.parts[3].notes.forEach((n) => (n.velocity = 0.15));
      if (reason === 'missing bass') p.parts.splice(1, 1);
      if (reason === 'other meter') p.timeSignature = [3, 4];
      if (reason === 'old') delete p.source.analysis!.quality;
      expect(recommendDraft(p, p.parts[0], smallChoir).engine, reason).not.toBe('groove');
    }
  });

  it('ignores song identities and instrument order, leaves keys and performance decisions reproducible', () => {
    const a = recording(2.5, 128),
      b = structuredClone(a);
    b.title = 'renamed';
    b.parts.reverse().forEach((v, i) => {
      v.id = 'other' + i;
      v.name = 'player' + i;
    });
    expect(write(a).parts.map(pitchTime)).toEqual(write(b).parts.map(pitchTime));
  });

  it('lets measured comping or a sustained texture carry the same solo when drums go away', () => {
    const ballad = recording(1.5, 84);
    ballad.parts.pop();
    const guitar = structuredClone(ballad);
    guitar.parts[2].notes.forEach((n) => (n.start += 1.5));
    const strummed = recommendDraft(guitar, guitar.parts[0], smallChoir);
    expect(strummed).toMatchObject({ engine: 'jazz-ballad', balladPhrasing: 'phrase-groups' });
    expect(recommendDraft(ballad, ballad.parts[0], smallChoir)).toMatchObject({
      engine: 'lyrical',
      balladPhrasing: 'source-phrases',
    });
    for (const score of [guitar, ballad]) {
      const p = write(score);
      expect(validateProject(p)).toEqual([]);
      expect(pitchTime(p.parts[0])).toEqual(pitchTime(score.parts[0]));
      expect(p.parts.some((v) => v.role === 'percussion')).toBe(false);
    }
  });

  it('protects a locked pickup and silence during regeneration of a recording draft', () => {
    const p = recording(),
      first = write(p);
    first.arrangement!.locks = [{ first: 2, last: 3 }];
    const held = { id: 'pickup', start: 3.75, duration: 8.5, midi: 64, velocity: 0.7, lyric: 'Hmm' };
    first.parts[1].notes = [held];
    first.parts[2].notes = [];
    const previous = structuredClone(first);
    const r = generateRecommendedVersion(p, recommendDraft(p, p.parts[0], smallChoir), first).project;
    expect(first).toEqual(previous);
    expect(r.parts[1].notes.filter((n) => n.start < 12.25 && n.start + n.duration > 3.75)).toEqual([held]);
    expect(r.parts[2].notes.filter((n) => n.start < 12 && n.start + n.duration > 4)).toEqual([]);
  });

  it('only assigns a VP if the group asks for one, and keeps one lead either way', () => {
    const p = recording();
    const choir: EnsembleProfile = { ...smallChoir, VP: 1 };
    const draft = recommendDraft(p, p.parts[0], choir);
    expect(draft).toMatchObject({ percussion: true, vpSourceId: 'drum' });
    const g = generateRecommendedVersion(p, draft).project;
    expect(g.parts.filter((v) => v.role === 'percussion')).toHaveLength(1);
    expect(g.parts.filter((v) => v.role === 'lead')).toHaveLength(1);
    expect(validateProject(g)).toEqual([]);
  });
});
