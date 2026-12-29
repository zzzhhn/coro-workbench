import { expect, it } from 'vitest';
import { recording } from './fixtures/vocalRecording';
import { recommendDraft, smallChoir } from '../src/lib/arrangementAdvisor';
import { generateArrangementVersion } from '../src/lib/arrangementVersions';
import { mapArrangementBeat } from '../src/lib/arrangementForm';
import type { Colour } from '../src/lib/recordingColours';
import { validateProject } from '../src/lib/music';
import { pianoVoicing, interludeTones } from '../src/lib/keyboardHarmony';
import { pianoGround, sungBassSteps } from '../src/lib/keyboardBass';
import { resolveVamp } from '../src/lib/keyboardCadence';

const group = { ...smallChoir, Solo: 2 as const, S: 2, A: 2 };

function ground(pitches: number[], notes: [number, number, number][]) {
  const s = ballad();
  const p = generateArrangementVersion(s, {
    ...recommendDraft(s, s.parts[0], group),
    sourceInterludes: 'preserve',
  }).project;
  const bass = p.parts.find((v) => v.role === 'bass')!;
  const bar = s.source.analysis!.ensembleColours!.bars[0];
  bar.chords = [{ ...bar.chords[0], pitches }];
  bar.piano!.keys = Array.from({ length: 8 }, () => []);
  bass.notes = notes.map(([start, duration, midi]) => ({
    id: 'part-' + start,
    start,
    duration,
    midi,
    origin: 'arranged',
    velocity: 0.6,
  }));
  bar.bass = bass.notes.map((n) => ({ ...n, origin: 'transcribed', id: 'bass-' + n.start }));
  const play = () => {
    pianoGround(p, bass, new Map([[0, bar]]));
    return bass.notes.map((n) => [n.start, n.midi]);
  };
  return { p, bar, keys: bar.piano!.keys, bass, play };
}

it.each(['altered', 'plain', 'third', 'not struck', 'manual'])(
  'revoices a flat ninth suspension with its lower guide tone (%s)',
  (mode) => {
    const { bar, keys, play, bass } = ground([48, 53, 55, 58], [[0, 4, 48]]);
    if (mode === 'third') bar.chords[0].pitches.push(52);
    if (mode === 'manual') bass.notes[0].origin = 'manual';
    for (let i = 0; i < 8; i++) {
      keys[i] = [
        [53, 100, i ? null : 0],
        [58, 75, i || mode === 'not struck' ? null : 0],
        [60, 55, null],
      ];
      if (mode !== 'plain') keys[i].push([61, 52, i ? null : 0]);
    }
    expect(play()).toEqual([[0, mode === 'altered' ? 46 : 48]]);
  },
);

it.each(['answer', 'long pedal', 'single attack', 'different ending', 'tied over', 'breath', 'edit'])(
  'answers a broken pedal with a struck fifth (%s)',
  (mode) => {
    const { bar, keys, play, bass } = ground(
      [48, 52, 55, 59],
      [[0, mode === 'tied over' ? 6 : mode === 'breath' ? 3.5 : 4, 48]],
    );
    if (mode === 'edit') bass.notes[0].origin = 'manual';
    const before = structuredClone(bass.notes);
    if (mode !== 'long pedal') {
      const n = bar.bass[0];
      n.duration = 1.5;
      bar.bass.push(
        ...[2, 2.5, 3, 3.75].map((start, i) => ({
          ...n,
          id: 'ghost-' + i,
          start,
          duration: 0.25,
          midi: i < 3 ? 36 : mode === 'different ending' ? 45 : 43,
        })),
      );
    }
    keys[2] = [
      [55, 80, 800],
      [48, 50, null],
    ];
    keys[3] = [[55, 60, null]];
    keys[4] = [[55, 35, null]];
    keys[6] = [[48, 95, mode === 'single attack' ? null : 2550]];
    const result = play();
    if (mode === 'answer') expect(result.map((row) => row[0])).toEqual([0, 1, 3, 3.5]);
    else expect(bass.notes).toEqual(before);
  },
);

it('breathes before the returning bass pickup when a fresh downbeat follows', () => {
  const { bar, keys, bass, play } = ground(
    [48, 52, 55, 59],
    [
      [0, 3.5, 48],
      [4, 1, 48],
    ],
  );
  const n = bar.bass[0];
  n.duration = 1.5;
  bar.bass = [
    n,
    ...[2, 2.5, 3, 3.75].map((start, i) => ({
      ...n,
      id: 'stroke-' + i,
      start,
      duration: 0.25,
      midi: i < 3 ? 36 : 43,
    })),
  ];
  keys[2] = [
    [55, 80, 800],
    [48, 50, null],
  ];
  keys[4] = [[55, 35, null]];
  keys[6] = [[48, 95, 2550]];
  expect(play().map((row) => row[0])).toEqual([0, 1, 3, 3.5, 4]);
  expect(bass.notes[1].duration).toBe(1.5);
  expect(bass.notes[3].duration).toBe(0.5);
});

it.each([0, 2, 5])('hears a piano major third moving to a minor third over a weaker low key at +%i', (t) => {
  const { bar, keys, play } = ground(
    [48, 53, 55, 58],
    [
      [0, 1, 48 + t],
      [1, 1, 46 + t],
      [2, 1, 43 + t],
      [3, 1, 44 + t],
    ],
  );
  bar.chords.push({ start: 2, duration: 2, symbol: 'm', pitches: [53 + t, 56 + t, 60 + t] });
  keys[4] = [
    [53 + t, 100, 1650],
    [60 + t, 85, 1650],
    [57 + t, 64, 1650],
    [43 + t, 45, 1650],
  ];
  keys[5] = [
    [53 + t, 100, null],
    [57 + t, 47, null],
  ];
  keys[6] = [
    [53 + t, 100, 2500],
    [44 + t, 90, 2500],
  ];
  bar.bass.forEach((n) => (n.id = 'low-piano-' + n.start));
  const original = structuredClone(bar);
  expect(play().map((pair) => pair[1])).toEqual([48 + t, 46 + t, 45 + t, 44 + t]);
  expect(bar).toEqual(original);
});

it.each([
  'complete',
  'more music',
  'single turn',
  'minor key',
  'held response',
  'manual',
  'later lyric',
  'second bass',
])('offers an octave release for a repeated borrowed subdominant: %s', (variant) => {
  const s = ballad();
  const p = generateArrangementVersion(s, {
    ...recommendDraft(s, s.parts[0], group),
    sourceInterludes: 'preserve',
  }).project;
  p.key = variant === 'minor key' ? 'Cm' : 'C';
  p.chords = [0, 4, 8, 12].map((start) =>
    start % 8 === 0
      ? { start, duration: 4, pitches: [48, 52, 55], symbol: 'C' }
      : { start, duration: start === 12 ? 6 : 4, pitches: [53, 56, 60], symbol: 'Fm' },
  );
  if (variant === 'single turn') p.chords = p.chords.slice(2);
  const n = { origin: 'arranged' as const, start: 12, duration: 6, velocity: 0.6 };
  const bass = p.parts.find((v) => v.role === 'bass')!,
    upper = p.parts.find((v) => v.role === 'harmony')!;
  for (const v of p.parts) v.notes = [];
  bass.notes = [{ ...n, id: 'first', midi: 41 }];
  upper.notes = [{ ...n, id: 'octave', midi: 72 }];
  if (variant === 'held response') upper.notes[0].sourceRef = 'answer';
  if (variant === 'later lyric')
    upper.notes.push({ ...n, start: 18, lyric: 'love', id: 'next', duration: 2, midi: 69 });
  if (variant === 'second bass')
    p.parts.push({ ...bass, id: 'extra', notes: [{ ...n, id: 'low', midi: 43 }] });
  if (variant === 'manual') bass.notes[0].origin = 'manual';
  const copy = structuredClone(p);
  resolveVamp(p, variant === 'more music' ? 17 : 12);
  if (variant === 'complete') {
    expect(bass.notes.at(-1)).toMatchObject({ start: 16, midi: 48, origin: 'arranged' });
    expect(p.chords.at(-1)).toMatchObject({ start: 16, symbol: 'C' });
    expect(upper.notes.at(-1)!.start + upper.notes.at(-1)!.duration).toBeLessThanOrEqual(20);
    expect(validateProject(p)).toEqual([]);
  } else expect(p).toEqual(copy);
});

it.each([0, 3, 7, -5])('leaves room above a pedal in an instrumental phrase at %i', (shift) => {
  const guide = (pitches: number[], bottom: number) =>
    interludeTones(
      pitches.map((n) => n + shift),
      bottom + shift,
    )
      .map((m) => (m - shift + 12) % 12)
      .sort((a, b) => a - b);
  expect(guide([48, 51, 55, 57], 36)).toEqual([3, 9]);
  expect(guide([48, 52, 55, 58], 36)).toEqual([4, 10]);
  expect(guide([48, 53, 55, 58], 46)).toEqual([0, 5]);
  expect(guide([48, 51, 55, 58], 36)).toEqual([3, 10]);
  expect(guide([48, 52, 55], 36)).toEqual([4, 7]);
});

it('spells a fret slide on the backing attack, without moving a late independent bass', () => {
  const bar = ballad().source.analysis!.ensembleColours!.bars[0];
  const note = (start: number, midi: number, duration: number) => ({
    ...bar.bass[0],
    id: 'bass-' + start,
    midi,
    start,
    duration,
  });
  bar.bass = [
    note(0, 36, 2),
    note(2, 37, 0.375),
    note(2.375, 38, 0.625),
    note(3, 37, 0.25),
    note(3.25, 36, 0.75),
  ];
  bar.piano!.keys[4] = [
    [38, 100, 1667],
    [55, 55, 1667],
  ];
  const old = structuredClone(bar);
  expect(sungBassSteps(bar).map((n) => [n.start, n.duration, n.midi])).toEqual([
    [0, 2, 36],
    [2, 1, 38],
    [3, 1, 36],
  ]);
  expect(bar).toEqual(old);
  bar.bass.splice(1, 1);
  expect(sungBassSteps(bar)[1].start).toBe(2.375);
});
function ballad(tempo = 72) {
  const source = recording(tempo);
  const [solo, guide, bass] = source.parts;
  source.parts = [solo, guide, bass];
  guide.notes = [];
  solo.notes = solo.notes.filter((n) => n.start < 8 || n.start >= 40);
  const data = source.source.analysis!;
  data.independentVocals!.phrases = [];
  const bars: Colour[] = source.chords.map((c) => ({
    start: c.start,
    chords: [structuredClone(c)],
    pitches: Array.from({ length: 8 }, () => [48, 52, 55, 64, 67]),
    bass: structuredClone(bass.notes.filter((n) => n.start >= c.start && n.start < c.start + 4)),
    piano: {
      version: 'keyboard-gestures-1',
      keys: Array.from({ length: 8 }, (_, i) => {
        const ms = i % 2 === 0 ? Math.round(((c.start + i / 2) * 60000) / tempo) : null;
        return [
          [i < 4 ? 72 : 76, 100, ms],
          [55, 70, ms],
          [48, 60, ms],
          [64, 45, null],
        ];
      }),
    },
  }));
  data.ensembleColours = {
    version: 'ensemble-colours-1',
    partId: bass.id,
    bpm: tempo,
    offsetSeconds: 0,
    bars,
  };
  source.originalAudio = {
    name: 'test',
    url: '/test.wav',
    duration: (48 * 60) / tempo,
    tempo,
    offsetSeconds: 0,
  };
  return source;
}

it('offers the two ends of a measured keyboard break, and a reversible full take', () => {
  const source = ballad();
  const before = structuredClone(source);
  const opts = recommendDraft(source, source.parts[0], group);
  expect(opts.recordingFeel).toBe('flowing');
  expect(opts.sourceInterludes).toBe('compact');
  const kept = generateArrangementVersion(source, { ...opts, sourceInterludes: 'preserve' }).project;
  const short = generateArrangementVersion(source, opts).project;
  expect(kept.measures).toBe(12);
  expect(short.measures).toBe(8);
  expect(short.originalAudio).toBeUndefined();
  expect(mapArrangementBeat(kept, short, 40)).toBe(24);
  expect(short.arrangement!.measureMap!.slice(-3)).toEqual([10, 11, 12]);
  expect(kept.arrangement!.report.changes).toContain('间奏（3–10 小节）');
  expect(short.arrangement!.report.changes).not.toContain('间奏（3–10 小节）');
  const text = short.arrangement!.report.changes;
  expect(text.filter((line) => line.startsWith('间奏（'))).toEqual(['间奏（成谱 3–6 小节，原谱 3–4、9–10 小节）']);
  expect(text).toContainEqual(expect.stringContaining('（成谱 7–8 小节，原谱 11–12 小节）'));
  expect(validateProject(short)).toEqual([]);
  expect(source).toEqual(before);
});

it('reports the final rehearsal bars when shortening both the opening and the piano break', () => {
  const source = ballad();
  const lead = source.parts[0];
  lead.notes = lead.notes.filter((note) => note.start >= 4);
  const options = { ...recommendDraft(source, lead, group), trimIntroBars: 1 };
  const short = generateArrangementVersion(source, options).project;
  const text = short.arrangement!.report.changes;
  expect(short.measures).toBe(7);
  expect(text.some((line) => line.startsWith('前奏（'))).toBe(false);
  expect(text.filter((line) => line.startsWith('间奏（'))).toEqual(['间奏（成谱 2–5 小节，原谱 3–4、9–10 小节）']);
  expect(text).toContainEqual(expect.stringContaining('（成谱 6–7 小节，原谱 11–12 小节）'));
});

it.each([0, 3, 7])(
  'uses the sounded guide tones under the solo, not every possible extension at +%i',
  (shift) => {
    const source = ballad(),
      bar = source.source.analysis!.ensembleColours!.bars[0];
    const chord = { ...bar.chords[0], pitches: [48, 52, 55, 59, 62].map((m) => m + shift), symbol: 'maj9' };
    const local = bar.piano!.keys.slice(0, 4);
    for (const c of local) for (const k of c) k[0] += shift;
    local[3].push([62 + shift, 20, 1200]);
    const tones = () => pianoVoicing(chord, local, [48 + shift], []).map((m) => (m - shift + 12) % 12);
    expect(tones().sort()).toEqual([4, 7]);
    for (const [i, row] of local.entries()) row.push([59 + shift, 40, i ? null : 0]);
    expect(tones()).toContain(11);
    expect(tones()).not.toContain(2);
  },
);

it.each([0, 2, 5])(
  'keeps the seventh of a major ninth, releasing an inner addition when the melody is busy (+%i)',
  (shift) => {
    const root = 48 + shift;
    const chord = {
      start: 0,
      duration: 2,
      pitches: [root, root + 4, root + 7, root + 11, root + 14],
      symbol: 'maj9',
    };
    const cells: NonNullable<Colour['piano']>['keys'] = Array.from({ length: 4 }, () => [
      [root + 2, 100, 0],
      [root + 11, 80, 0],
      [root + 7, 60, null],
      [root + 4, 55, null],
    ]);
    const result = (tune: number[]) =>
      pianoVoicing(
        chord,
        cells,
        [root],
        tune.map((m) => root + m),
      ).map((m) => (m - shift + 12) % 12);
    expect(result([7, 11]).sort()).toEqual([11, 4, 7]);
    expect(result([2, 7])).toContain(2);
  },
);

it.each([0, 3, 7])(
  'lets a struck suspended dominant answer an open fifth on the same pedal (+%i)',
  (shift) => {
    const root = 48 + shift;
    const chord = { start: 0, duration: 4, pitches: [root, root + 5, root + 7], symbol: 'sus4' };
    const cells: NonNullable<Colour['piano']>['keys'] = Array.from({ length: 4 }, () => [
      [root, 100, null],
      [root + 7, 65, null],
    ]);
    const get = () =>
      pianoVoicing(chord, cells, [root], [root + 12, root + 14, root + 16])
        .map((n) => (n - shift + 12) % 12)
        .sort((a, b) => a - b);
    expect(get()).toEqual([7]);
    cells[2] = [
      [root + 5, 100, 1000],
      [root, 90, 1000],
      [root + 22, 50, 1000],
      [root + 14, 42, 1000],
      [root + 10, 28, null],
    ];
    expect(get()).not.toContain(10);
    cells[2][4][2] = 1020;
    expect(get()).toEqual([2, 5, 10]);
  },
);

it.each([0, 2, 6])('hears a sus pedal instead of stacking the whole major ninth at +%i', (shift) => {
  const root = 48 + shift;
  const chord = {
    start: 0,
    duration: 6,
    pitches: [root, root + 4, root + 7, root + 11, root + 14],
    symbol: 'maj9',
  };
  const cells: NonNullable<Colour['piano']>['keys'] = [
    [
      [root + 7, 100, 0],
      [root + 4, 80, 0],
      [root + 2, 50, 0],
    ],
    [
      [root + 4, 100, null],
      [root + 7, 65, null],
    ],
    [],
    [],
  ];
  const play = (bass: number) =>
    pianoVoicing(
      chord,
      cells,
      [root + bass],
      [11, 12, 14, 19].map((d) => root + d),
    ).map((m) => (m - shift + 12) % 12);
  expect(play(0)).toContain(4);
  expect(play(2).sort()).toEqual([0, 7]);
  cells[2].push([root + 11, 100, 1000]);
  cells[3].push([root + 11, 65, null]);
  expect(play(2)).toContain(11);
});

it.each([0, 5, 7])('does not promote an unmarked second under a minor third (+%i)', (shift) => {
  const root = 48 + shift;
  const chord = { start: 0, duration: 2, pitches: [root, root + 3, root + 7, root + 9], symbol: 'm6' };
  const cells: NonNullable<Colour['piano']>['keys'] = Array.from({ length: 4 }, (_, i) => [
    [root + 3, 100, i ? null : 0],
    [root + 9, 85, i ? null : 0],
    [root + 14, 70, i ? null : 0],
  ]);
  const ninth = (root + 2) % 12;
  expect(pianoVoicing(chord, cells, [root], [])).not.toContain(ninth);
  expect(pianoVoicing(chord, cells, [root], [root + 14])).toContain(ninth);
  chord.pitches.push(root + 14);
  expect(pianoVoicing(chord, cells, [root], [])).toContain(ninth);
});

it.each([0, 3, 7])('makes room for a ringing ninth in a minor six-nine (+%i)', (shift) => {
  const root = 48 + shift;
  const chord = {
    start: 0,
    duration: 2,
    pitches: [root, root + 3, root + 7, root + 9, root + 14],
    symbol: 'm6/9',
  };
  const cells: NonNullable<Colour['piano']>['keys'] = Array.from({ length: 4 }, (_, i) => [
    [root + 3, 100, i ? null : 0],
    [root + 9, 85, i ? null : 0],
    [root + 7, 60, null],
  ]);
  const get = () =>
    pianoVoicing(chord, cells, [root], [root + 15])
      .map((n) => (n - shift + 12) % 12)
      .sort((a, b) => a - b);
  cells[1].push([root + 14, 50, 500]);
  expect(get()).toEqual([3, 9]);
  cells[2].push([root + 14, 46, null]);
  expect(get()).toEqual([2, 3, 9]);
});

it('keeps a locked break and restores the entry to the source clock', () => {
  const s = ballad(80),
    o = recommendDraft(s, s.parts[0], group);
  const full = generateArrangementVersion(s, { ...o, sourceInterludes: 'preserve' }).project;
  full.arrangement!.locks = [{ first: 6, last: 7 }];
  const redo = generateArrangementVersion(s, o, full).project;
  expect(redo.measures).toBe(12);
  expect(redo.arrangement!.locks).toEqual(full.arrangement!.locks);
});

it.each(['answer', 'silent', 'stale', 'new bass'])(
  'declines to cut when the piano evidence is unsafe (%s)',
  (mode) => {
    const s = ballad();
    const bars = s.source.analysis!.ensembleColours!.bars;
    if (mode === 'answer') s.parts[1].notes.push({ ...s.parts[0].notes[0], id: 'reply', start: 22 });
    if (mode === 'silent') bars.forEach((b) => b.piano!.keys.flat().forEach((k) => (k[2] = null)));
    if (mode === 'stale') bars[4].piano!.keys[0][0][2] = 1;
    if (mode === 'new bass') s.parts[2].notes.find((n) => n.start === 20)!.midi = 40;
    expect(recommendDraft(s, s.parts[0], group).sourceInterludes).not.toBe('compact');
  },
);
