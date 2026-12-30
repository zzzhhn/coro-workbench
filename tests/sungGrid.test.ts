import { expect, it } from 'vitest';
import { recording } from './fixtures/vocalRecording';
import { rhythmWarnings, singableGrid, writtenGroove } from '../src/lib/sungGrid';
import { vocalPhrases } from '../src/lib/vocalBreathing';
import { toAbc, toMidi, toMusicXml } from '../src/lib/music';
import { parseMidi } from 'midi-file';
import { scoreEvents } from '../src/lib/performance';
import type { ScorePart } from '../src/lib/types';

function line(values: number[][]): ScorePart {
  const p = recording(112).parts[2];
  return {
    ...p,
    notes: values.map(([start, duration], i) => ({
      id: 'hit' + i,
      origin: 'arranged',
      start,
      duration,
      midi: 45 + i,
      lyric: 'dum',
      velocity: 0.6,
    })),
  };
}
it('quantizes boundaries together and never merges attacks, steals a breath or snaps triplets', () => {
  const a = line([
    [0, 0.375],
    [0.375, 0.25],
    [0.625, 0.375],
    [1, 0.125],
    [1.125, 0.375],
    [2, 1 / 3],
    [2 + 1 / 3, 2 / 3],
    [3, 0.375],
    [4, 0.25],
    [4.875, 0.125],
    [6, 1],
  ]);
  const b = singableGrid(a, 8, 112);
  expect(b.notes.map((n) => [n.id, n.midi, n.lyric])).toEqual(a.notes.map((n) => [n.id, n.midi, n.lyric]));
  expect(b.notes.slice(5, 7)).toEqual(a.notes.slice(5, 7));
  expect(b.notes.every((n) => n.duration >= 0.25)).toBe(true);
  expect(b.notes[7].duration).toBe(0.25);
  expect(b.notes[9].start).toBe(4.75);
  expect(vocalPhrases(b.notes, 112).some((r) => r.start === 4)).toBe(true);
  expect(singableGrid(b, 8, 112)).toEqual(b);
});
it('protects infeasible runs, explicit notation and edited attacks', () => {
  const a = line([
    [0, 0.125],
    [0.125, 0.125],
    [1, 0.125],
    [1.125, 0.375],
    [2, 0.375],
    [2.375, 0.625],
  ]);
  a.notes[2].tieTo = a.notes[3].id;
  a.notes[4].origin = 'manual';
  expect(singableGrid(a, 6, 110)).toEqual(a);
});
it('preserves lead performance timing while projecting the written attacks', () => {
  const p = recording(110),
    v = line([
      [0, 0.125],
      [0.125, 0.375],
    ]);
  v.role = 'lead';
  for (const n of v.notes) n.origin = 'transcribed';
  p.parts = [v];
  p.arrangement = {
    sungGrid: 'straight-sixteenth',
    options: { style: 'pop', difficulty: 'medium', percussion: false, preset: 'solo-satb', transpose: 0 },
    report: { warnings: [], changes: [], ranges: [] },
  };
  expect(writtenGroove(p).parts[0].notes.map((n) => n.duration)).toEqual([0.25, 0.25]);
  expect(p.parts[0].notes[0].duration).toBe(0.125);
});

it('plays a projected vocal line on its written beats and retains the measured source', () => {
  const p = recording(110);
  const lead = p.parts[0];
  lead.notes = line([
    [0, 0.125],
    [0.125, 0.375],
    [0.5, 0.5],
  ]).notes.map((n) => ({ ...n, origin: 'transcribed' }));
  p.parts = [lead];
  p.arrangement = {
    sungGrid: 'straight-sixteenth',
    options: { style: 'pop', difficulty: 'medium', percussion: false, preset: 'solo-satb', transpose: 0 },
    report: { warnings: [], changes: [], ranges: [] },
  };
  const original = structuredClone(p);
  const notes = scoreEvents(p, lead);
  expect(notes.map((n) => n.start)).toEqual([0, 0.25, 0.5]);
  const glyphs = Object.values(toAbc(p).noteSegments!);
  for (const note of notes) {
    const span = glyphs.find((g) => g.noteIds.includes(note.id))!;
    expect(span.measured ?? span).toMatchObject({ start: note.start, duration: note.duration });
  }
  const midi = parseMidi(toMidi(p));
  const attacks = midi.tracks.flatMap((track) => {
    let t = 0;
    return track.flatMap((e) => {
      t += e.deltaTime;
      return e.type === 'noteOn' && e.velocity ? [t / midi.header.ticksPerBeat!] : [];
    });
  });
  expect(attacks).toEqual([0, 0.25, 0.5]);
  expect(p).toEqual(original);
  delete p.arrangement;
  expect(scoreEvents(p, lead)[1].start).toBe(0.125);
});

function projectedRecording() {
  const p = recording(120);
  p.arrangement = {
    sungGrid: 'vocal-sixteenth',
    options: { style: 'pop', difficulty: 'medium', percussion: true, preset: 'solo-satb', transpose: 0 },
    report: { warnings: [], changes: [], ranges: [] },
  };
  return p;
}

it('cleans up bass releases, short gaps and bar ties even when VP is already straight', () => {
  const p = projectedRecording();
  const bass = line([
    [0, 1.0625],
    [1.125, 0.875],
    [2.125, 0.875],
    [3.125, 0.9375],
    [4.0625, 0.5],
  ]);
  bass.role = 'bass';
  const drums = p.parts.find((v) => v.role === 'percussion')!;
  p.parts = [bass, drums];
  const before = structuredClone(p);
  const written = writtenGroove(p);
  expect(written.parts[1]).toEqual(drums);
  const played = scoreEvents(p, bass);
  expect(played.map((n) => n.start)).toEqual([0, 1, 2, 3, 4]);
  expect(played.map((n) => n.duration)).toEqual([1, 1, 1, 1, 0.5]);
  expect(played.map((n) => n.id)).toEqual(bass.notes.map((n) => n.id));
  expect(toMusicXml(p)).not.toMatch(/<type>(32nd|64th|128th|256th)<\/type>/);
  expect(writtenGroove(written)).toEqual(written);
  expect(p).toEqual(before);
  p.arrangement!.locks = [{ first: 1, last: 2 }];
  expect(scoreEvents(p, bass)).toEqual(played);
});

it('fits connected pickups, spoken attacks and short rests without moving hand edits or triplets', () => {
  const p = projectedRecording();
  const lead = p.parts[0];
  lead.notes = line([
    [0, 0.125],
    [0.125, 0.125],
    [0.25, 0.75],
    [1.0625, 0.5],
    [2, 1 / 3],
    [2 + 1 / 3, 1 / 3],
    [2 + 2 / 3, 1 / 3],
    [3, 0.5],
    [4.125, 0.625],
    [5.125, 0.875],
  ]).notes.map((n) => ({ ...n, origin: 'transcribed' }));
  lead.notes[0].vocalDelivery = 'spoken';
  lead.notes[7].origin = 'manual';
  lead.notes[8].origin = 'manual';
  const notes = writtenGroove(p).parts[0].notes;
  expect(notes.slice(0, 3).map((n) => n.start)).toEqual([0, 0.25, 0.5]);
  expect(notes[0]).toMatchObject({ duration: 0.25, vocalDelivery: 'spoken' });
  expect(notes.slice(4, 9)).toEqual(lead.notes.slice(4, 9));
  expect(rhythmWarnings(p)).toEqual([]);
  expect(notes.map((n) => n.id)).toEqual(lead.notes.map((n) => n.id));
  expect(notes[9].start * 4).toBeCloseTo(Math.round(notes[9].start * 4));
  expect(lead.notes[0].duration).toBe(0.125);
});

it('isolates an overlapping chord and an unspellable burst from the surrounding phrases', () => {
  const p = projectedRecording();
  const bass = line([
    [0, 0.9375],
    [1.0625, 0.875],
    [3, 1],
    [3, 0.5],
    [3.75, 0.25],
    [4.0625, 0.9375],
    ...Array.from({ length: 10 }, (_, i) => [8 + i / 16, 1 / 16]),
    [12.0625, 0.875],
    [13.0625, 1],
  ]);
  p.parts = [bass];
  const result = writtenGroove(p).parts[0];
  expect(result.notes.map((n) => n.id)).toEqual(bass.notes.map((n) => n.id));
  expect(result.notes.slice(2, 5)).toEqual(bass.notes.slice(2, 5));
  expect(result.notes.slice(6, 16)).toEqual(bass.notes.slice(6, 16));
  expect(rhythmWarnings(p)).toEqual([expect.stringContaining('第 3 小节')]);
  for (const i of [0, 1, 5, 16, 17]) {
    expect(result.notes[i].start % 0.25).toBe(0);
    expect(result.notes[i].duration % 0.25).toBe(0);
  }
});

it('keeps the same sung rhythm through both generators, a locked re-arrangement and .coro reload', async () => {
  const { arrangeForVoices } = await import('../src/lib/arrange');
  const { recommendDraft } = await import('../src/lib/arrangementAdvisor');
  const { generateRecommendedVersion, generateArrangementVersion, musicalContent } =
    await import('../src/lib/arrangementVersions');
  const { createProjectBundle, importProjectBundle } = await import('../src/lib/projectBundle');
  const source = recording(120);
  const lead = source.parts[0];
  for (const n of lead.notes) if (n.duration === 1) n.duration = 0.9375;
  const options = recommendDraft(source, lead);
  const before = structuredClone(source);
  const { project } = generateRecommendedVersion(source, options);
  const direct = arrangeForVoices(source, options);
  expect(direct.arrangement?.sungGrid).toBe('vocal-sixteenth');
  expect(project.arrangement?.sungGrid).toBe('vocal-sixteenth');
  const solo = project.parts.find((v) => v.role === 'lead')!;
  expect(solo.notes.some((n) => n.duration === 0.9375)).toBe(true);
  const legacy = structuredClone(project);
  delete legacy.arrangement!.sungGrid;
  expect(musicalContent(legacy)).not.toBe(musicalContent(project));
  project.arrangement!.locks = [{ first: 2, last: 3 }];
  const revised = generateArrangementVersion(source, project.arrangement!.options, project).project;
  expect(revised.arrangement?.sungGrid).toBe('vocal-sixteenth');
  const data = await createProjectBundle(
    { source, arrangement: revised, active: 'arrangement', savedAt: 'test' },
    false,
  );
  const saved = await importProjectBundle(new File([Uint8Array.from(data)], 'rhythm.coro'));
  for (const draft of [project, direct, revised, saved.arrangement!]) {
    expect(toMusicXml(draft)).not.toMatch(/<type>(32nd|64th|128th|256th)<\/type>/);
    const hits = scoreEvents(
      draft,
      draft.parts.find((v) => v.role === 'lead')!,
    );
    expect(hits.map((n) => [n.start, n.duration])).toEqual(
      scoreEvents(project, solo).map((n) => [n.start, n.duration]),
    );
  }
  legacy.arrangement!.locks = project.arrangement!.locks;
  expect(
    generateArrangementVersion(source, legacy.arrangement!.options, legacy).project.arrangement?.sungGrid,
  ).toBeUndefined();
  expect(source).toEqual(before);
});

it('treats generated rest events like implicit gaps, including breaths and clipped releases', () => {
  const p = projectedRecording();
  const implicit = line([
    [0, 0.9375],
    [1.0625, 0.9375],
    [2.625, 0.375],
  ]);
  implicit.role = 'bass';
  const explicit = structuredClone(implicit);
  explicit.notes.push(
    ...[
      [0.9375, 0.125],
      [2, 0.625],
    ].map(([start, duration], i) => ({
      id: 'rest' + i,
      midi: null,
      start,
      duration,
      origin: 'arranged' as const,
      velocity: 0,
    })),
  );
  explicit.notes.sort((a, b) => a.start - b.start);
  p.parts = [implicit, explicit];
  const [a, b] = writtenGroove(p).parts;
  expect(b.notes.filter((n) => n.midi !== null)).toEqual(a.notes);
  expect(b.notes.filter((n) => n.midi === null)).toMatchObject([{ id: 'rest1', start: 2, duration: 0.75 }]);
  expect(explicit.notes).toHaveLength(5);
});

it.each(['satb', 'ssaa', 'ttbb'] as const)(
  'applies the same minimum to audio without a Solo in %s',
  async (preset) => {
    const { arrangeForVoices } = await import('../src/lib/arrange');
    const p = recording(120);
    p.parts[0].notes[0].duration = 0.4375;
    const draft = arrangeForVoices(p, {
      style: 'pop',
      difficulty: 'medium',
      preset,
      transpose: 0,
      percussion: false,
      leadPartId: p.parts[0].id,
    });
    expect(draft.arrangement?.sungGrid).toBe('vocal-sixteenth');
    expect(toMusicXml(draft)).not.toMatch(/<type>(32nd|64th|128th|256th)<\/type>/);
  },
);
