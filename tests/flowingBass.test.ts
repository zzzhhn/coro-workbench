import { expect, it } from 'vitest';
import { recommendDraft, smallChoir } from '../src/lib/arrangementAdvisor';
import { generateArrangementVersion } from '../src/lib/arrangementVersions';
import { voiceDividedVowels } from '../src/lib/recordingParts';
import { recording } from './fixtures/vocalRecording';
import { validateProject } from '../src/lib/music';

function source() {
  const p = recording(68);
  const [lead, , bass] = p.parts;
  p.parts = [lead, bass];
  const a = p.source.analysis!;
  delete a.independentVocals;
  bass.notes = p.chords.flatMap(({ start }) =>
    [36, 40, 43, 45].map((midi, i) => ({
      id: 'step' + (start + i),
      start: start + i + (i === 1 ? 0.0625 : 0),
      midi,
      duration: i === 1 ? 0.9375 : 1,
      velocity: 0.7,
      origin: 'transcribed' as const,
    })),
  );
  a.ensembleColours = {
    version: 'ensemble-colours-1',
    partId: bass.id,
    bpm: p.tempo,
    offsetSeconds: 0,
    bars: p.chords.map((c) => ({
      start: c.start,
      chords: [structuredClone(c)],
      bass: structuredClone(bass.notes.filter((n) => n.start >= c.start && n.start < c.start + 4)),
      pitches: Array.from({ length: 8 }, () => [48, 52, 55, 57]),
    })),
  };
  return p;
}

it('lets an inner reply through a common vowel without moving the reply', () => {
  const p = source();
  const o = recommendDraft(p, p.parts[0], { ...smallChoir, A: 2 });
  const take = generateArrangementVersion(p, o).project;
  const alto = take.parts.find((v) => v.id === 'voice-a')!;
  const key = {
    id: 'lyrical-A-held',
    start: 0,
    duration: 4,
    midi: 64,
    velocity: 0.6,
    origin: 'arranged' as const,
  };
  const reply = { ...key, id: 'cue-A-1', start: 3, midi: 67, duration: 0.75, sourceRef: 'backing' };
  alto.notes = [{ ...key }];
  alto.range = [58, 65];
  take.parts = [alto, { ...alto, id: 'voice-a2', notes: [{ ...reply }] }];
  voiceDividedVowels(take);
  expect(take.parts[1].notes).toEqual([reply]);
  expect(alto.notes[0].duration).toBe(3);
  expect(alto.notes[0].start).toBe(0);
});

it.each([-1, 3])('follows a slow moving line even inside a sustained chord (%i)', (transpose) => {
  const p = source(),
    before = structuredClone(p);
  const options = { ...recommendDraft(p, p.parts[0], smallChoir), transpose };
  expect(options.engine).toBe('lyrical');
  const take = generateArrangementVersion(p, options).project;
  const low = take.parts.find((v) => v.role === 'bass')!;
  expect(low.notes.filter((n) => n.start < 4).map((n) => [n.start, (n.midi! - transpose) % 12])).toEqual([
    [0, 0],
    [1, 4],
    [2, 7],
    [3, 9],
  ]);
  expect(validateProject(take)).toEqual([]);
  expect(p).toEqual(before);
});

it('honours revised bass, clock, mutes, harmony and older arrangements', () => {
  const p = source();
  const o = recommendDraft(p, p.parts[0], smallChoir);
  const count = (s = p, options = o) =>
    generateArrangementVersion(s, options)
      .project.parts.find((v) => v.role === 'bass')!
      .notes.filter((n) => n.start < 4).length;
  expect(count()).toBe(4);
  expect(count(p, { ...o, recordingFeel: undefined })).toBe(1);
  for (const edit of [
    (s: typeof p) => {
      s.parts[1].notes[1].midi = 42;
    },
    (s: typeof p) => {
      s.parts[1].muted = true;
    },
    (s: typeof p) => {
      s.chords[0].symbol = 'C/E';
    },
    (s: typeof p) => {
      s.source.analysis!.rhythm!.offsetSeconds = -0.3;
    },
  ]) {
    const s = structuredClone(p);
    edit(s);
    expect(count(s)).toBe(1);
  }
});

it.each([-2, 0, 3])('retains all four ringing keys rather than doubling the bass (%i)', (transpose) => {
  const p = source();
  const [lead, bass] = p.parts;
  const bar = p.source.analysis!.ensembleColours!.bars[1];
  const { start } = bar;
  // A quiet open add-nine between vocal phrases, with all three upper
  // voices available. The 9th rings through the octave in the piano.
  p.chords[1] = { start, duration: 4, symbol: 'Cadd9', pitches: [48, 52, 55, 62] };
  lead.notes = lead.notes.filter((n) => n.start < start || n.start >= start + 4);
  const key = { ...bass.notes[4], duration: 4 };
  bass.notes.splice(4, 4, key);
  bar.bass = [{ ...key }];
  bar.chords = [structuredClone(p.chords[1])];
  bar.pitches = Array.from({ length: 8 }, () => [60, 67, 62, 64, 72]);
  const o = { ...recommendDraft(p, lead, smallChoir), transpose };
  const take = generateArrangementVersion(p, o).project;
  const pitches = take.parts
    .filter((v) => v.role === 'harmony' || v.role === 'bass')
    .flatMap((v) =>
      v.notes
        .filter((n) => n.start <= start + 1 && n.start + n.duration > start + 1)
        .map((n) => (n.midi! - transpose) % 12),
    );
  expect(pitches.sort((a, b) => a - b)).toEqual([0, 2, 4, 7]);
});

it.each([false, true])('only re-attacks a pedal on a real second stroke (struck: %s)', (struck) => {
  const p = source();
  const [lead, bass] = p.parts;
  p.source.arrangementSections = [
    {
      id: 's',
      startBar: 1,
      bars: p.measures,
      label: 'verse',
      kind: 'verse',
      energy: 3,
      texture: 'pad',
      bass: 'pulse',
    },
  ];
  const bar = p.source.analysis!.ensembleColours!.bars[1];
  const changes = [
    { ...p.chords[1], duration: 2 },
    { start: 6, duration: 2, symbol: 'Cm7', pitches: [48, 51, 55, 58] },
  ];
  p.chords.splice(1, 1, ...changes);
  const pedal = { ...bass.notes[4], duration: struck ? 2 : 3.75 };
  const low = struck ? [pedal, { ...pedal, id: 'again', start: 6, duration: 1.75 }] : [pedal];
  bass.notes.splice(4, 4, ...low);
  bar.bass = structuredClone(low);
  bar.chords = structuredClone(changes);
  const take = generateArrangementVersion(p, recommendDraft(p, lead, smallChoir)).project;
  const line = take.parts.find((v) => v.role === 'bass')!.notes;
  expect(line.filter((n) => n.start >= 4 && n.start < 8).map((n) => n.start)).toEqual(struck ? [4, 6] : [4]);
});

it.each([false, true])('leaves space before a late low entry after a rest or passing slide (%s)', (slide) => {
  const p = source();
  const [lead, bass] = p.parts;
  const late = { ...bass.notes[4], start: 4.375, duration: 0.625, midi: 40 };
  const passing = { ...late, id: 'glide', start: 4, duration: 0.375, midi: 39 };
  const line = [...(slide ? [passing] : []), late, { ...late, id: 'turn', start: 5, duration: 1, midi: 43 }];
  bass.notes.splice(4, 2, ...line);
  p.source.analysis!.ensembleColours!.bars[1].bass = structuredClone(
    bass.notes.filter((n) => n.start >= 4 && n.start < 8),
  );
  const take = generateArrangementVersion(p, recommendDraft(p, lead, smallChoir)).project;
  const low = take.parts.find((v) => v.role === 'bass')!.notes.filter((n) => n.start >= 4 && n.start < 5);
  expect(low.map((n) => [n.start, n.midi! % 12])).toEqual([[late.start, 4]]);
});

it.each([
  'exposed',
  'pedal',
  'two lines',
  'missing',
  'stale',
  'continuous',
  'no arrival',
  'held keys',
  'breath',
  'lead',
  'unresolved',
])('distinguishes a treble pickup from the low entrance: %s', (situation) => {
  const p = source();
  const [lead, bass] = p.parts;
  const colour = p.source.analysis!.ensembleColours!.bars[1];
  p.source.arrangementSections = [
    {
      id: 'chorus',
      label: 'Chorus',
      kind: 'chorus',
      startBar: 1,
      bars: p.measures,
      energy: 3,
      texture: 'pad',
      bass: 'sustain',
    },
  ];
  if (situation !== 'breath') lead.notes = lead.notes.filter((n) => n.start < 5 || n.start > 8.5);
  if (situation === 'lead') lead.notes.push({ ...lead.notes[0], id: 'word', start: 6.5 });
  lead.notes.sort((a, b) => a.start - b.start);
  const pickup = { ...p.chords[1], start: 6, duration: 2 };
  p.chords[1] = pickup;
  colour.chords = [structuredClone(pickup)];
  const n = { ...bass.notes[8], start: 7.875, duration: 1.125, midi: 36 };
  const low = situation === 'pedal' ? [{ ...n, id: 'pedal', start: 6, duration: 1.875 }] : [bass.notes[4]];
  const arrival = situation === 'no arrival' ? [] : [n];
  bass.notes.splice(4, 5, ...low, ...arrival);
  colour.bass = structuredClone([...low, ...arrival]);
  p.source.analysis!.ensembleColours!.bars[2].bass = structuredClone(
    bass.notes.filter((note) => note.start < 12 && note.start + note.duration > 8),
  );
  colour.pitches = [[], [], [], [], [74], [76], [76, 79], [74, 76, 79]];
  if (situation === 'two lines') colour.pitches[5].push(52, 55);
  if (situation === 'missing') colour.pitches[5] = [];
  if (situation === 'continuous') colour.pitches[3] = [74];
  if (situation === 'held keys') colour.pitches.fill([74, 76, 79], 4);
  if (situation === 'unresolved') colour.pitches[7] = [74, 76, 80];
  if (situation === 'stale') p.chords[1].symbol = 'C';
  const take = generateArrangementVersion(p, recommendDraft(p, lead, smallChoir)).project;
  const notes = take.parts.find((v) => v.role === 'bass')!.notes;
  expect(notes.some((n) => n.start < 7.75 && n.start + n.duration > 6)).toBe(
    !['exposed', 'breath', 'lead', 'unresolved'].includes(situation),
  );
  expect(notes.some((n) => n.start <= 8 && n.start + n.duration > 8)).toBe(true);
  const turn = take.parts
    .filter((v) => v.role === 'harmony')
    .flatMap((v) =>
      v.notes.filter((n) => n.start < 8 && n.start + n.duration > 6).map((n) => [v.id, n.midi, n.vocalTask]),
    );
  if (situation === 'exposed') {
    expect(turn).toEqual([
      ['voice-s', 62, 'upper-answer'],
      ['voice-s', 64, 'upper-answer'],
      ['voice-s', 67, 'upper-answer'],
    ]);
    const raised = generateArrangementVersion(p, {
      ...recommendDraft(p, lead, smallChoir),
      transpose: 3,
    }).project;
    const answer = raised.parts.flatMap((v) => v.notes.filter((n) => n.vocalTask === 'upper-answer'));
    expect(answer.map((n) => [n.midi, n.start, n.duration, n.sourceRef])).toEqual([
      [65, 6, 0.5, undefined],
      [67, 6.5, 0.5, undefined],
      [70, 7, 1, undefined],
    ]);
  } else expect(turn.every(([, , task]) => task !== 'upper-answer')).toBe(true);
});

it('spreads open harmony around a reserved countermelody and bass pedal after division', () => {
  const p = source();
  const o = recommendDraft(p, p.parts[0], { ...smallChoir, S: 2 });
  const take = generateArrangementVersion(p, o).project;
  const seat = (id: string, midi: number, reserved = false) => {
    const part = take.parts.find((v) => v.id === id)!;
    const n = {
      id: 'lyrical-' + part.shortName[0] + '-vowel',
      midi,
      start: 0,
      duration: 2,
      velocity: 0.5,
      origin: 'arranged' as const,
    };
    return { ...part, notes: [reserved ? { ...n, sourceRef: 'audio-' + id } : n] };
  };
  take.parts = [seat('voice-s', 69, true), seat('voice-a', 60), seat('voice-t', 55), seat('voice-b', 48)];
  const before = structuredClone(take.parts);
  voiceDividedVowels(take);
  expect(take.parts[0]).toEqual(before[0]);
  expect(take.parts[3]).toEqual(before[3]);
  expect(take.parts.map((p) => p.notes[0].midi)).toEqual([69, 64, 55, 48]);
});
