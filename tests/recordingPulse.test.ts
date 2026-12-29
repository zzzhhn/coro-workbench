import { expect, it } from 'vitest';
import { recording } from './fixtures/vocalRecording';
import { recordingChoir } from '../src/lib/recordingChoir';
import { recommendDraft } from '../src/lib/arrangementAdvisor';
import { generateArrangementVersion, generateRecommendedVersion } from '../src/lib/arrangementVersions';
import { validateProject } from '../src/lib/music';
import { backingPickup, repeatedHarmony, stackedHarmony } from '../src/lib/recordingFigure';
import { pulsePass, releaseTurn, sustainedUnison, writePulseChoir } from '../src/lib/recordingPulse';
import { inspectArrangement } from '../src/lib/arrange';

it('assigns a measured turnaround only while the same backing anchor and lead gap survive', () => {
  const p = recording(120);
  const [lead, guide] = p.parts;
  const g = { ...guide.notes[0], id: 'ending', start: 2, duration: 0.5, midi: 70 };
  guide.notes.splice(1, 0, g);
  const turn = {
    guide: { ...g },
    pickup: 2.5,
    notes: [
      { start: 2.75, duration: 0.5, midi: 73, sourceStartMs: 1375, sourceEndMs: 1575, supportFrames: 14 },
      { start: 3.25, duration: 0.25, midi: 68, sourceStartMs: 1625, sourceEndMs: 1740, supportFrames: 9 },
    ],
  };
  const match = () => releaseTurn(p, lead, guide, g);
  expect(match()).toBeUndefined();
  p.source.analysis!.independentVocals!.releaseTurns = [turn];
  expect(match()).toEqual(turn);
  turn.notes[1].supportFrames = 3;
  expect(match()).toBeUndefined();
  turn.notes[1].supportFrames = 9;
  turn.notes[1].midi = 74;
  expect(match()).toBeUndefined();
  turn.notes[1].midi = 68;
  turn.pickup = 2.25;
  expect(match()).toBeUndefined();
  turn.pickup = 2.5;
  p.tempo = 124;
  expect(match()).toBeUndefined();
  p.tempo = 120;
  lead.notes.splice(3, 0, { ...lead.notes[2], start: 3 });
  expect(match()).toBeUndefined();
  lead.notes.splice(3, 1);
  expect(match()).toEqual(turn);
  g.duration += 0.25;
  expect(match()).toBeUndefined();
});

it('requires a locally supported, moving harmony against two statements of a sung line', () => {
  const [lead, guide] = recording().parts;
  delete lead.notes[0].lyric;
  guide.notes = [0, 8].flatMap((at) =>
    lead.notes.slice(0, 3).map((n, i) => ({
      ...n,
      id: 'response-' + at + '-' + i,
      start: at + n.start,
      midi: [65, 69, 71][i],
    })),
  );
  const before = structuredClone(guide);
  const find = (root = 0) =>
    repeatedHarmony(
      lead,
      guide,
      new Map([
        [0, 0],
        [8, root],
      ]),
    );
  expect([...find().keys()]).toEqual([0, 8]);
  expect(find().get(8)).toEqual(guide.notes.slice(3));
  expect(guide).toEqual(before);
  expect(find(2).size).toBe(0);
  guide.notes[4].origin = 'manual';
  expect(find().size).toBe(0);
  guide.notes[4].origin = 'transcribed';
  guide.notes[4].midi = 64;
  expect(find().size).toBe(0);
});

// Invented two-bar vamp, short chords first, then a continuous keyboard bed.
// Change the key and the actual offbeats without changing the instrumentation.
function vamp(shift = 0, slots = [1, 4]) {
  const p = recording(108);
  const [, , bass, drums] = p.parts;
  drums.notes = drums.notes.filter((n) => n.start % 4 === 0);
  for (const [i, chord] of p.chords.entries()) {
    const root = (i % 2 ? 43 : 40) + shift;
    for (const n of bass.notes.slice(2 * i, 2 * i + 2)) {
      n.midi = root + (n.start % 4 ? 5 : 0);
    }
    chord.pitches = [12, 16, 19].map((step) => root + step);
    chord.symbol = i % 2 ? 'G' : 'E';
  }
  const a = p.source.analysis!;
  a.quality!.syllableVersion = 'vocal-syllables-1';
  a.ensembleColours = {
    version: 'ensemble-colours-1',
    partId: bass.id,
    bpm: p.tempo,
    offsetSeconds: 0,
    bars: p.chords.map((chord, i) => ({
      start: chord.start,
      chords: [structuredClone(chord)],
      bass: structuredClone(bass.notes.slice(i * 2, i * 2 + 2)) as {
        id: string;
        midi: number;
        start: number;
        duration: number;
        velocity: number;
      }[],
      pitches: Array.from({ length: 8 }, (_, j) => (i >= 4 || slots.includes(j) ? [...chord.pitches] : [])),
    })),
  };
  return p;
}

it.each([0, 2])('reserves a one-off descant only for a measured lower line and a current lead (%i)', (shift) => {
  const p = vamp(shift);
  const [lead, guide] = p.parts;
  const cell = lead.notes.filter(n => n.start >= 24 && n.start < 28);
  cell.forEach((n, i) => n.midi = [61, 63, 65][i] + shift);
  const a = p.source.analysis!;
  const lower = cell.map(({ start, duration }, i) => ({
    start, duration, midi: [58, 59, 60][i] + shift, observed: true,
  }));
  a.backingPhrases = { version: 'sung-phrases-1', partId: lead.id,
    phrases: [{ kind: 'parallel', anchors: structuredClone(cell), notes: lower }] };
  const notes = cell.map(({ start, duration, id }, i) => ({
    start, duration, id: 'stack-' + id, midi: [65, 67, 67][i] + shift,
    sourceStartMs: Math.round(start*60000/p.tempo), sourceEndMs: Math.round((start+duration)*60000/p.tempo),
    supportFrames: 4, independentFrames: 3,
  }));
  a.independentVocals!.stackedTurns = [{ notes, anchors: structuredClone(cell), backingAnchors: [] }];
  const read = () => stackedHarmony(p, lead);
  const arrange = () => generateRecommendedVersion(p, recommendDraft(p, lead)).project.parts
    .find(v => v.id === 'voice-s2')!.notes.filter(n => n.id.startsWith('pulse-stack-'));
  const before = structuredClone(p);
  expect(read()[0].map(n => n.duration)).toEqual([.5, 1.5]);
  expect(arrange().map(n => n.midi)).toEqual([65 + shift, 67 + shift]);
  expect(p).toEqual(before);
  const repeated = a.independentVocals!.stackedTurns[0].notes[2];
  repeated.reattack = true;
  expect(arrange().map(n => n.midi)).toEqual([65 + shift, 67 + shift, 67 + shift]);
  delete repeated.reattack;
  lower[0].observed = lower[1].observed = false;
  expect(read()).toEqual([]);
  lower[0].observed = lower[1].observed = true;
  notes[0].independentFrames = 0;
  expect(read()).toEqual([]);
  notes[0].independentFrames = 3;
  guide.muted = true;
  expect(arrange()).toEqual([]);
  guide.muted = false;
  cell[0].midi = 63 + shift;
  expect(read()).toEqual([]);
});

it('sustains across the last barline from the measured accent only under a continuing chord', () => {
  const p = vamp();
  p.measures++;
  const chord = p.chords.at(-1)!;
  const last = p.source.analysis!.ensembleColours!.bars.at(-1)!;
  p.parts[0].notes.at(-1)!.duration = 3.5;
  const tails = (duration: number) => {
    chord.duration = duration;
    last.chords = [structuredClone(chord)];
    const { project } = generateRecommendedVersion(p, recommendDraft(p, p.parts[0]));
    expect(validateProject(project)).toEqual([]);
    return project.parts
      .filter((v) => v.role === 'harmony')
      .flatMap((v) => v.notes.filter((n) => n.start < 48 && n.start + n.duration === 52));
  };
  const notes = tails(8);
  expect(notes.length).toBeGreaterThanOrEqual(2);
  expect(notes.every((n) => n.start === 46)).toBe(true);
  expect(tails(4)).toEqual([]);
});

it('divides short chords from held vowels on a measured vamp and follows its actual offbeats', () => {
  for (const [shift, slots] of [
    [0, [1, 4]],
    [2, [0, 3, 6]],
  ] as const) {
    const p = vamp(shift, [...slots]);
    const untouched = structuredClone(p);
    const opts = recommendDraft(p, p.parts[0]);
    expect(opts.ensemble).toEqual({ Solo: 1, S: 2, A: 2, T: 2, B: 1, VP: 0 });
    const { project } = generateRecommendedVersion(p, opts);
    expect(validateProject(project)).toEqual([]);
    const part = (id: string) => project.parts.find((v) => v.id === id)!;
    expect(
      part('voice-t')
        .notes.filter((n) => n.start < 4)
        .map((n) => n.start),
    ).toEqual(slots.map((j) => j / 2));
    expect(part('voice-t2').notes.some((n) => n.start >= 16 && n.duration >= 2)).toBe(true);
    expect(part('solo').notes.map((n) => [n.start, n.midi, n.duration])).toEqual(
      p.parts[0].notes.map((n) => [n.start, n.midi, n.duration]),
    );
    expect(p).toEqual(untouched);
  }
});
it('keeps the chosen kit and roster, and rejects stale, loud, or non-repeating evidence', () => {
  const p = vamp();
  const chosen = { Solo: 1, S: 2, A: 1, T: 1, B: 1, VP: 1 } as const;
  const { project } = generateRecommendedVersion(p, recommendDraft(p, p.parts[0], chosen));
  expect(project.parts).toHaveLength(7);
  expect(project.parts.some((v) => v.role === 'percussion')).toBe(true);
  const noSplit = () => expect(recordingChoir(p, p.parts[0])?.profile.T).toBe(1);
  p.parts[3].notes = recording(108).parts[3].notes;
  noSplit();
  p.parts[3].notes = [];
  p.source.analysis!.ensembleColours!.bpm++;
  noSplit();
  p.source.analysis!.ensembleColours!.bpm--;
  p.parts[2].notes.forEach((n, i) => {
    n.midi = 40 + (i % 11);
  });
  noSplit();
});

it('answers from the local guide only with repeated evidence on the current lead clock', () => {
  const p = vamp();
  const [lead, guide] = p.parts;
  // A short rising figure sung twice, one of those also heard in the backing.
  lead.notes = lead.notes.filter((n) => n.start < 8 || n.start >= 12);
  for (const n of lead.notes) if (n.start < 8) n.midi = [67, 69, 72][(n.start % 4) * 2];
  guide.notes = [0, 8].flatMap((at) =>
    lead.notes.slice(0, 3).map((n) => ({
      ...n,
      start: n.start + at,
      id: 'reply-' + at + n.id,
      lyric: undefined,
    })),
  );
  const run = () =>
    generateRecommendedVersion(p, recommendDraft(p, lead))
      .project.parts.find((v) => v.id === 'voice-s')!
      .notes.filter((n) => n.id.startsWith('pulse-answer-'));
  const line = run();
  expect(line.map((n) => n.start)).toEqual([8, 8.5, 9]);
  expect(line.every((n) => n.origin === 'arranged' && !n.sourceRef)).toBe(true);
  p.source.analysis!.independentVocals!.bpm++;
  expect(run()).toEqual([]);
  p.source.analysis!.independentVocals!.bpm--;
  guide.notes.pop();
  expect(run()).toEqual([]);
});

it('preserves a locked manual revision and keeps the other bars on the same voicing plan', () => {
  const p = vamp();
  const opts = recommendDraft(p, p.parts[0]);
  const draft = generateRecommendedVersion(p, opts).project;
  const line = (s: typeof draft) => s.parts.find((v) => v.id === 'voice-t2')!.notes;
  const note = line(draft).find((n) => n.start === 16)!;
  note.lyric = 'Ah';
  note.origin = 'manual';
  draft.arrangement!.locks = [{ first: 5, last: 5 }];
  const again = generateArrangementVersion(p, opts, draft).project;
  expect(line(again).find((n) => n.start === 16)).toMatchObject({ origin: 'manual', lyric: 'Ah' });
  expect(line(again).filter((n) => n.start >= 24)).toEqual(line(draft).filter((n) => n.start >= 24));
});

it('keeps only locally heard syllables before a shared pickup, and drops them when the lead changes', () => {
  const p = recording(96);
  const [lead, guide] = p.parts;
  const cell = (start: number, midi: number, duration: number) => ({
    ...guide.notes[0],
    id: 'test-' + start + '-' + midi,
    start,
    midi,
    duration,
  });
  lead.notes = [
    cell(0, 60, 0.5),
    cell(0.5, 61, 0.5),
    cell(1, 62, 0.5),
    cell(1.5, 63, 0.5),
    cell(2, 62, 1),
    cell(3, 64, 1),
    cell(4, 63, 1),
  ];
  const anchor = cell(4, 68, 1);
  guide.notes = [cell(2, 68, 1), cell(3, 68, 1), anchor];
  const phrase = {
    kind: 'parallel' as const,
    anchors: structuredClone(lead.notes),
    notes: lead.notes.map(({ start, duration }, j) => ({
      start,
      duration,
      midi: [63, 65, 66, 67, 68, 68, 68][j],
      observed: j !== 3,
    })),
  };
  p.source.analysis!.backingPhrases = { version: 'sung-phrases-1', partId: lead.id, phrases: [phrase] };
  const before = structuredClone(p);
  const run = () => backingPickup(p, lead, guide, anchor)?.map((n) => [n.start, n.duration, n.midi]);
  expect(run()).toEqual([
    [0, 0.5, 63],
    [0.5, 0.5, 65],
    [1, 0.5, 66],
    [2, 2, 68],
  ]);
  expect(p).toEqual(before);
  lead.notes[0].midi = 62;
  expect(run()).toEqual([[2, 2, 68]]);
  guide.notes[0].duration = 0.75;
  expect(run()).toBeUndefined();
  guide.notes[0].duration = 1;
  guide.notes[0].origin = 'manual';
  expect(run()).toBeUndefined();
});

it('keeps passing responses distinct from sustained, edited and chromatic crossings', () => {
  const source = vamp();
  const p = generateRecommendedVersion(source, recommendDraft(source, source.parts[0])).project;
  const [, upper, lower] = p.parts;
  const pad = {
    ...upper.notes[0],
    id: 'pulse-voice-s-0',
    midi: 68,
    start: 0,
    duration: 3,
    vocalTask: undefined,
  };
  const moving = {
    ...pad,
    id: 'test-moving',
    midi: 71,
    start: 1,
    duration: 0.5,
    vocalTask: 'upper-answer' as const,
  };
  const resolution = { ...moving, id: 'test-resolve', midi: 66, start: 1.5, duration: 1 };
  upper.notes = [pad];
  lower.notes = [moving, resolution];
  const pass = () => pulsePass(pad, moving, upper, lower, source.tempo);
  const issues = () =>
    inspectArrangement(p).warnings.filter((w) => w.startsWith(upper.shortName + ' / ' + lower.shortName));
  expect(pass()).toBe(true);
  expect(issues()).toEqual([]);
  lower.notes.pop();
  expect(pass()).toBe(false);
  expect(issues()).toHaveLength(1);
  lower.notes.push(resolution);
  moving.midi = 69;
  expect(pass()).toBe(false);
  moving.midi = 71;
  moving.duration = 2;
  expect(pass()).toBe(false);
  moving.duration = 0.5;
  moving.origin = 'manual';
  expect(issues()).toHaveLength(1);
});

it('keeps a pad through separate passing tones but yields to a continuous unison', () => {
  const tone = (start: number) => ({ id: 't-' + start, midi: 64, start, duration: .5, velocity: .7 });
  const pair = [tone(2), tone(1)];
  expect(sustainedUnison(pair, 64, 0, 4)).toBeUndefined();
  expect(sustainedUnison([...pair, { ...tone(1.5), vocalDelivery: 'spoken' }], 64, 0, 4)).toBeUndefined();
  expect(sustainedUnison([...pair, tone(1.5)], 64, 0, 4)).toEqual({ start: 1, end: 2.5 });
  expect(sustainedUnison([...pair, tone(1.5)], 64, 2, 3)).toBeUndefined();
  expect(sustainedUnison([tone(4), tone(4.5), ...pair], 64, 0, 4.75)).toEqual({ start: 4, end: 4.75 });
  expect(pair[0].start).toBe(2);
});

it.each([0, 1])('keeps a tenor below a low alto during a divided answer (%i)', (shift) => {
  const source = vamp(shift);
  const { project } = generateRecommendedVersion(source, recommendDraft(source, source.parts[0]));
  const notes = (id: string) => project.parts.find(v => v.id === id)!.notes;
  for (const n of project.parts.find(v => v.role === 'lead')!.notes) {
    if (n.start >= 24 && n.start < 28) n.midi = 63 + shift;
  }
  const reply = project.parts.find(v => v.id === 'voice-s2')!;
  reply.notes = [0, 1, 2.5].map((offset, j) => ({
    start: 24 + offset, duration: .5, midi: [70, 72, 70][j] + shift, velocity: .65,
    id: 'answer-' + j, sourceRef: 'test-' + j, origin: 'arranged', vocalTask: 'upper-answer',
  }));
  expect(writePulseChoir(source, project)).toBe(true);
  for (const beat of [25, 26.5]) {
    const pitch = (id: string) => notes(id).find(n => n.start <= beat && n.start + n.duration > beat)!.midi!;
    expect(pitch('voice-t2')).toBeLessThan(pitch('voice-a2'));
  }
});

it('opens space only for a real handoff and treats an explicit alto ceiling as absolute', () => {
  function write(key: number, limit?: number, handoff = true) {
    const source = vamp(key);
    const opts = recommendDraft(source, source.parts[0]);
    if (limit) opts.ensemble!.ranges = { A: [55, limit] };
    const p = generateRecommendedVersion(source, opts).project;
    const s2 = p.parts.find((v) => v.id === 'voice-s2')!;
    // Keep the lead below the responding voices in both transpositions.
    for (const n of p.parts.find((v) => v.role === 'lead')!.notes) {
      if (n.start >= 24 && n.start < 28) n.midi = 56 + key;
    }
    s2.notes = [0, 2, 2.5].map((offset, j) => ({
      start: 24 + offset,
      duration: 0.5,
      id: 'phrase-' + j,
      sourceRef: 'evidence-' + j,
      origin: 'arranged',
      velocity: 0.65,
      midi: [68, 63, 68][j] + key,
      vocalTask: j || !handoff ? 'upper-answer' : 'recorded-harmony',
    }));
    const before = structuredClone(s2.notes);
    expect(writePulseChoir(source, p)).toBe(true);
    expect(s2.notes.filter((n) => n.sourceRef)).toEqual(before);
    const a = p.parts.find((v) => v.id === 'voice-a')!;
    const here = a.notes.filter((n) => n.start >= 24 && n.start < 28);
    expect(here.length).toBeGreaterThan(0);
    for (const [i, n] of here.entries()) {
      if (n.midi! <= 69) continue;
      expect(n.duration).toBeLessThanOrEqual(1.5);
      expect(Math.abs(n.midi! - here[i - 1].midi!)).toBeLessThanOrEqual(5);
      expect(a.range![1]).toBeGreaterThanOrEqual(n.midi!);
    }
    return here.map((n) => n.midi!);
  }
  expect(write(2)).toContain(70);
  expect(Math.max(...write(2, undefined, false))).toBeLessThanOrEqual(69);
  expect(Math.max(...write(2, 69))).toBeLessThanOrEqual(69);
  for (const key of [0, 1, 2, 3, 4, 5]) expect(Math.max(...write(key, 68))).toBeLessThanOrEqual(68);
});

it('releases a sustained vowel ahead of a late cue instead of losing the entire bar', () => {
  const source = vamp();
  const p = generateRecommendedVersion(source, recommendDraft(source, source.parts[0])).project;
  const line = p.parts.find((v) => v.id === 'voice-a2')!;
  const cue = {
    id: 'late',
    sourceRef: 'source-late',
    origin: 'arranged' as const,
    vocalTask: 'recorded-harmony' as const,
    start: 27.5,
    duration: 0.5,
    midi: 64,
    velocity: 0.6,
  };
  line.notes = [structuredClone(cue)];
  expect(writePulseChoir(source, p)).toBe(true);
  const pad = line.notes.find((n) => n.start <= 24 && n.start + n.duration >= 26);
  expect(pad).toBeDefined();
  expect(pad!.start + pad!.duration).toBeLessThanOrEqual(27);
  expect(line.notes.find((n) => n.id === 'late')).toEqual(cue);
});

it('never widens the assigned bass range to fit a repeated loop', () => {
  const p = vamp();
  const opts = recommendDraft(p, p.parts[0]);
  opts.ensemble!.ranges = { B: [43, 57] };
  const { project } = generateRecommendedVersion(p, opts);
  const bass = project.parts.find((v) => v.role === 'bass')!;
  expect(bass.range).toEqual([43, 57]);
  expect(bass.notes.every((n) => n.midi != null && n.midi >= 43 && n.midi <= 57)).toBe(true);
});

it('hands a repeated high instrumental line to the free singer, retaining the held chord and the source', () => {
  for (const [key, pickup] of [
    [0, 2],
    [2, 3],
  ]) {
    const p = vamp(key);
    const bars = p.source.analysis!.ensembleColours!.bars;
    for (const [i, bar] of bars.entries()) {
      if (i < 6) continue;
      const landing = i % 2 ? 79 : 78;
      for (const [j, note] of [81, 77, 76, landing, landing].entries()) {
        bar.pitches[pickup + j].unshift(note + key);
      }
    }
    const generate = () => generateRecommendedVersion(p, recommendDraft(p, p.parts[0])).project;
    const figures = () =>
      generate().parts.flatMap((v) => v.notes.filter((n) => n.id.startsWith('pulse-figure-')));
    const current = structuredClone(p);
    const result = generate();
    const voice = (id: string) => result.parts.find((v) => v.id === id)!.notes;
    const first = voice('voice-s2')
      .filter((n) => n.id.startsWith('pulse-figure-'))
      .slice(0, 4);
    expect(first.map((n) => n.midi)).toEqual([69, 65, 64, 66].map((m) => m + key));
    expect(first.map((n) => n.start)).toEqual([0, 0.5, 1, 1.5].map((t) => 24 + pickup / 2 + t));
    expect(first.at(-1)?.duration).toBe(1);
    expect(first.every((n) => n.origin === 'arranged' && !n.sourceRef)).toBe(true);
    // At the raised key the downbeat would clash with the singer, so the
    // held line enters on the next observed accent instead.
    expect(voice('voice-s').some((n) => n.start === (key ? 24.5 : 24) && n.duration >= 2)).toBe(true);
    expect(p).toEqual(current);
    expect(validateProject(result)).toEqual([]);
    bars[7].pitches[pickup + 2].shift();
    expect(figures().some((n) => n.start >= 28 && n.start < 32)).toBe(false);
    for (const b of bars.slice(8)) b.pitches[pickup].shift();
    expect(figures()).toEqual([]);
  }
});

it('releases a disputed third only with a corroborated turn, keeping the stable note of the chord', () => {
  const p = vamp();
  const bars = p.source.analysis!.ensembleColours!.bars;
  const trigger = (n: number) => {
    for (const row of bars[n].pitches.slice(4)) row[1]--;
  };
  const run = () =>
    generateRecommendedVersion(p, recommendDraft(p, p.parts[0]))
      .project.parts.filter((v) => v.role === 'harmony')
      .flatMap((v) => v.notes.filter((n) => n.start < 28 && n.start + n.duration > 26));
  trigger(6);
  expect(run().some((n) => n.midi! % 12 === 8)).toBe(true);
  trigger(8);
  trigger(10);
  const notes = run();
  expect(notes.some((n) => n.midi! % 12 === 8)).toBe(false);
  expect(notes.some((n) => n.midi! % 12 === 11)).toBe(true);
});
