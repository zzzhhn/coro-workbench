import { describe, expect, it } from 'vitest';
import { createBlankProject } from '../src/lib/demo';
import { recommendDraft, smallChoir } from '../src/lib/arrangementAdvisor';
import { generateArrangementVersion, generateRecommendedVersion } from '../src/lib/arrangementVersions';
import { validateProject } from '../src/lib/music';
import { readPhraseGroove } from '../src/lib/phraseGroove';
import { currentPhrases, handOffPhrases } from '../src/lib/sungPhrases';
import { hasVocalReplies } from '../src/lib/vocalReplies';
import type { ArrangementOptions, NoteEvent, ScorePart, ScoreProject } from '../src/lib/types';

const quartet: ArrangementOptions = {
  preset: 'solo-satb',
  style: 'jazz',
  difficulty: 'medium',
  percussion: false,
  transpose: 0,
  engine: 'jazz-ballad',
  balladPhrasing: 'vocal-layers',
  sectionUnison: false,
};
const split: ArrangementOptions = {
  ...quartet,
  divisi: ['S', 'A', 'T', 'B'],
  ensemble: { Solo: 1, S: 2, A: 2, T: 2, B: 2, VP: 0 },
};
function chart() {
  const s = createBlankProject();
  s.tempo = 74;
  s.measures = 8;
  s.chords = [];
  const solo = s.parts[0];
  solo.notes = [];
  solo.role = 'lead';
  let id = 0;
  function part(role: ScorePart['role'], program: number): ScorePart {
    return { ...solo, id: String(++id), name: role, role, program, notes: [] };
  }
  const guitar = part('instrument', 25),
    bass = part('bass', 32),
    singer = part('harmony', 52);
  s.parts = [solo, guitar, bass, singer];
  function play(p: ScorePart, start: number, duration: number, midi: number): NoteEvent {
    const note = { id: 'n' + ++id, start, duration, midi, velocity: 0.7 };
    p.notes.push(note);
    return note;
  }
  for (let i = 0; i < 8; i++) {
    const a = i * 4;
    const [symbol, pitches] = (
      [
        ['Dm9', [50, 53, 60, 64]],
        ['G13', [43, 53, 59, 64]],
        ['Cmaj7', [48, 55, 59, 64]],
        ['Cmaj7', [48, 55, 59, 64]],
      ] as const
    )[i % 4];
    s.chords.push({ symbol, pitches: [...pitches], start: a, duration: 4 });
    play(solo, a, 0.75, 67);
    play(solo, a + 1, 1.5, 69);
    play(solo, a + 3, 0.75, 67);
    for (const t of [0, 1, 2, 3]) play(guitar, a + t, 0.5, pitches[0]);
    for (const t of [0.5, 1.25, 1.75, 2.25, 2.75, 3.5])
      for (const m of pitches.slice(1)) play(guitar, a + t, 0.25, m);
    if (i >= 4) for (const t of [1, 3]) play(bass, a + t, 0.75, pitches[0]);
  }
  const first = play(singer, 8, 1, 72),
    next = play(singer, 9, 1, 72);
  first.tieTo = next.id;
  play(singer, 10, 1.5, 71);
  s.source.arrangementSections = ([0, 4] as const).map((i) => ({
    startBar: i + 1,
    bars: 4,
    id: String(i),
    label: 'Music',
    kind: i ? 'chorus' : 'verse',
    energy: i ? 4 : 2,
    texture: 'rhythm',
    bass: 'pulse',
  }));
  return s;
}
const run = (s: ScoreProject, opts = split) =>
  generateArrangementVersion(s, { ...opts, leadPartId: s.parts[0].id }).project;
const signature = (p: ScorePart) =>
  p.notes.map((n) => [n.start, n.duration, n.midi, n.lyric, n.vocalDelivery]);
const answers = (p: ScoreProject) =>
  p.parts.flatMap((x) => x.notes).filter((n) => n.id.startsWith('answer-'));
const starts = (p: ScoreProject, bar: number) =>
  p.parts
    .find((t) => t.role === 'bass')!
    .notes.filter((n) => n.start >= bar && n.start < bar + 4)
    .map((n) => n.start - bar);

function withVocalEvidence() {
  const source = chart(),
    solo = source.parts[0];
  source.parts[3].notes = [];
  source.source.analysis = {
    transforms: [],
    backingPhrases: {
      version: 'sung-phrases-1',
      partId: solo.id,
      phrases: [0, 3].map((i) => {
        const anchors = solo.notes.slice(i, i + 3);
        return {
          kind: 'parallel',
          anchors: structuredClone(anchors),
          notes: anchors.map(({ start, duration }, j) => ({
            start,
            duration,
            midi: [64, 65, 64][j],
            observed: j !== 1,
          })),
        };
      }),
    },
  };
  return source;
}
const line = (s: ScoreProject) =>
  answers(s)
    .filter((n) => n.id.startsWith('answer-line-'))
    .sort((a, b) => a.start - b.start);

describe('phrase evidence in a split jazz choir', () => {
  it('relays two complete triplets only when both singers can cover the full arpeggio', () => {
    const s = withVocalEvidence();
    const cue = {
      kind: 'roll' as const,
      start: 8,
      anchors: structuredClone(s.parts[0].notes.slice(6, 8)),
      pitches: [88, 84, 79, 76, 72, 67],
    };
    s.source.analysis!.backingPhrases!.figures = [cue];
    const rolls = (a: ScoreProject) =>
      answers(a)
        .filter((n) => n.id.startsWith('answer-roll-'))
        .sort((a, b) => a.start - b.start);
    // C4 rubs against the sustained B3 of Cmaj7. Keep the whole
    // gesture out rather than losing just the offending note.
    expect(rolls(run(s))).toEqual([]);
    s.chords[2] = { ...s.chords[2], symbol: 'C6', pitches: [48, 55, 57, 64] };
    for (const n of s.parts[1].notes) if (n.start >= 8 && n.start < 12 && n.midi === 59) n.midi = 57;
    const a = run(s);
    expect(rolls(a).map((n) => n.midi)).toEqual([76, 72, 67, 64, 60, 55]);
    expect(rolls(a).map((n) => n.sourceTuplet?.index)).toEqual([0, 1, 2, 0, 1, 2]);
    expect(new Set(rolls(a).map((n) => n.sourceTuplet!.group)).size).toBe(2);
    expect(a.parts.filter((p) => p.notes.some((n) => n.id.startsWith('answer-roll-')))).toHaveLength(2);
    expect(validateProject(a)).toEqual([]);
    expect(
      rolls(run(s, { ...split, divisi: ['S'], ensemble: { Solo: 1, S: 2, A: 1, T: 1, B: 1, VP: 0 } })),
    ).toHaveLength(0);
    expect(rolls(run(s, { ...split, difficulty: 'easy' }))).toHaveLength(0);
    expect(rolls(run(s, { ...split, transpose: -1 })).map((n) => n.midi)).toEqual([75, 71, 66, 63, 59, 54]);
    cue.pitches[3] = 75;
    expect(rolls(run(s))).toHaveLength(0);
  });
  it('uses the recorded opening for a soft answer, never overriding an edited or sung line', () => {
    const s = withVocalEvidence();
    const data = s.source.analysis!.backingPhrases!;
    const cue = {
      kind: 'answer' as const,
      start: 8,
      anchors: structuredClone(s.parts[0].notes.slice(6, 8)),
      colours: [
        [4, 0],
        [0, 11],
      ],
    };
    data.figures = [cue];
    const scores = (p: ScoreProject) => answers(p).filter((n) => n.id.startsWith('answer-colour-'));
    const a = run(s);
    expect(scores(a).map((n) => n.start)).toEqual([8, 9]);
    expect(scores(a).filter((n) => n.lyric)).toHaveLength(1);
    expect(validateProject(a)).toEqual([]);
    const copy = structuredClone(s);
    copy.parts[0].notes[6].vocalDelivery = 'spoken';
    expect(scores(run(copy))).toHaveLength(0);
    s.parts[0].notes[6].lyric = 'Sun';
    expect(scores(run(s))).toEqual(scores(a));
    data.phrases.push({
      kind: 'swell',
      anchors: cue.anchors,
      notes: [{ start: 8, duration: 2, midi: 72, observed: true }],
    });
    const priority = run(s);
    expect(scores(priority)).toHaveLength(0);
    expect(line(priority).some((n) => n.midi === 72 && n.start === 8)).toBe(true);
  });
  it('anticipates a measured crest on one vowel and invalidates it when the pickup is edited', () => {
    const s = withVocalEvidence();
    s.parts[0].notes[7].midi = 65;
    const data = s.source.analysis!.backingPhrases!;
    data.figures = [
      {
        kind: 'answer',
        start: 10,
        approach: 11,
        anchors: structuredClone(s.parts[0].notes.slice(7, 9)),
        colours: [
          [4, 7],
          [11, 7],
        ],
      },
    ];
    const colour = () => answers(run(s)).filter((n) => n.id.startsWith('answer-colour-'));
    expect(colour().map((n) => [n.start, n.midi, n.duration])).toEqual([
      [9, 71, 0.5],
      [9.5, 76, 1.5],
      [11, 71, 1],
    ]);
    expect(colour().filter((n) => n.lyric)).toHaveLength(1);
    s.parts[0].notes[7].duration = 0.5;
    expect(colour()).toEqual([]);
  });
  it('uses sustained colours for a duet only with an available second alto', () => {
    const s = withVocalEvidence();
    const lead = s.parts[0].notes;
    lead[13].midi = 65;
    lead[14].midi = 64;
    const cue = {
      kind: 'answer' as const,
      start: 18,
      anchors: structuredClone(lead.slice(13, 15)),
      colours: [
        [2, 9],
        [0, 7],
      ],
      sustained: [
        [2, 9],
        [0, 7],
      ],
    };
    s.source.analysis!.backingPhrases!.figures = [cue];
    const lower = (p: ScoreProject) => answers(p).filter((n) => n.id.endsWith('-inner'));
    const duet = run(s);
    expect(lower(duet).map((n) => n.midi)).toEqual([69, 67]);
    expect(validateProject(duet)).toEqual([]);
    const restricted = run(s, { ...split, ensemble: { ...split.ensemble!, ranges: { A: [56, 65] } } });
    expect(lower(restricted)).toEqual([]);
    const solo = run(s, { ...split, divisi: ['S'], ensemble: { Solo: 1, S: 2, A: 1, T: 1, B: 1, VP: 0 } });
    expect(lower(solo)).toEqual([]);
    cue.sustained = [];
    const single = run(s);
    expect(lower(single)).toEqual([]);
    const pulse = (p: ScoreProject) =>
      p.parts
        .flatMap((part) => part.notes)
        .filter((n) => !n.id.startsWith('answer-'))
        .map((n) => [n.id, n.start, n.duration, n.midi])
        .sort();
    expect(pulse(duet)).toEqual(pulse(single));
  });
  it('retains the solo, pulse, lyrics and the full line, once in the requested key', () => {
    const s = withVocalEvidence(),
      solo = s.parts[0];
    solo.notes[0].lyric = '春';
    solo.notes[0].lyricReading = 'chūn';
    expect(hasVocalReplies(s, solo)).toBe(true);
    const baseline = run(chart()),
      out = run(s);
    expect(line(out).map((n) => n.midi)).toEqual([64, 65, 64, 64, 65, 64]);
    expect(line(out)[0]).toMatchObject({ lyric: '春', lyricReading: 'chūn' });
    expect(signature(out.parts[0])).toEqual(signature(solo));
    expect(signature(out.parts.at(-1)!)).toEqual(signature(baseline.parts.at(-1)!));
    expect(validateProject(out)).toEqual([]);
    expect(line(run(s, { ...split, transpose: 1 })).map((n) => n.midi)).toEqual([65, 66, 65, 65, 66, 65]);
    expect(line(run(s, quartet))).toEqual([]);
    expect(line(run(s, { ...split, difficulty: 'easy' }))).toEqual([]);
    expect(run(s).parts.map(signature)).toEqual(out.parts.map(signature));
    const voice = out.parts.find((p) => p.notes.some((n) => n.id === line(out)[0].id))!;
    out.arrangement!.locks = [{ first: 1, last: 1 }];
    line(out)[0].lyric = 'Cue';
    const again = generateArrangementVersion(s, out.arrangement!.options, out).project;
    expect(again.parts.find((p) => p.id === voice.id)!.notes.find((n) => n.start === 0)?.lyric).toBe('Cue');
  });
  it('drops only the stale phrase after editing attacks, speech or a written harmony', () => {
    for (const edit of ['spoken', 'pitch', 'extra', 'written', 'unsupported', 'shifted']) {
      const s = withVocalEvidence(),
        solo = s.parts[0];
      const notes = s.source.analysis!.backingPhrases!.phrases[0].notes;
      if (edit === 'spoken') solo.notes[1].vocalDelivery = 'spoken';
      if (edit === 'pitch') solo.notes[0].midi = 68;
      if (edit === 'shifted') notes[0].start = 0.125;
      if (edit === 'unsupported') notes.forEach((n) => (n.observed = false));
      if (edit === 'extra' || edit === 'written')
        s.parts[edit === 'extra' ? 0 : 3].notes.push({
          id: 'overdub',
          midi: 65,
          start: 0.75,
          duration: 0.25,
          velocity: 0.72,
          origin: 'manual',
        });
      expect(
        currentPhrases(s, solo).map((p) => p.notes[0].start),
        edit,
      ).toEqual([4]);
      expect(hasVocalReplies(s, solo), edit).toBe(false);
    }
  });
  it('allows a separate triplet on one vowel without quantizing its lead', () => {
    const s = withVocalEvidence(),
      phrase = s.source.analysis!.backingPhrases!.phrases[0];
    phrase.kind = 'turn';
    phrase.anchors = [phrase.anchors[1]];
    phrase.notes = [76, 74, 72, 71].map((midi, i) => ({
      midi,
      start: 1 + i / 3,
      duration: i === 3 ? 0.5 : 1 / 3,
      observed: true,
    }));
    const out = run(s),
      turn = line(out).filter((n) => n.start < 4);
    expect(turn.map((n) => n.midi)).toEqual([76, 74, 72, 71]);
    expect(turn.map((n) => n.sourceTuplet?.index)).toEqual([0, 1, 2, undefined]);
    expect(turn.filter((n) => n.lyric)).toHaveLength(1);
    expect(signature(out.parts[0])).toEqual(signature(s.parts[0]));
    expect(validateProject(out)).toEqual([]);
  });
  it('hands over the entire strum or keeps both assignments intact at a tie or an impossible join', () => {
    for (const mode of ['safe', 'tie', 'clash', 'range', 'breath', 'leap']) {
      const top = chart().parts[0];
      const note = (midi: number, start: number, id: string) => ({
        start,
        duration: 0.5,
        midi,
        id,
        velocity: 0.68,
        origin: 'arranged' as const,
      });
      const tune = [note(70, 1, 'w'), note(72, 1.5, 'x'), note(74, 2, 'y')];
      top.notes = [
        note(64, 0, 'a'),
        note(64, 0.5, 'b'),
        note(65, 1, 'c'),
        note(67, 1.5, 'd'),
        note(65, 2, 'e'),
      ];
      if (mode === 'tie') top.notes[0].tieTo = 'b';
      if (mode === 'leap' || mode === 'breath') top.notes[0].midi = 60;
      if (mode === 'leap') tune[0].midi = 74;
      top.range = [60, mode === 'range' ? 72 : 76];
      const second: NoteEvent[] = mode === 'clash' ? [note(66, 0.5, 'z')] : [];
      const parts = { S: second, A: [], T: [] };
      handOffPhrases(
        [{ key: 'S', kind: 'lift', notes: tune, inferred: 0, handoff: { start: 0.5, duration: 2 } }],
        [top],
        parts,
        split,
        75,
      );
      const allowed = mode === 'safe' || mode === 'breath';
      expect(
        top.notes.map((n) => n.id),
        mode,
      ).toEqual(allowed ? ['a', 'w', 'x', 'y'] : ['a', 'b', 'c', 'd', 'e']);
      expect(
        parts.S.map((n) => n.id),
        mode,
      ).toEqual(allowed ? ['b', 'c', 'd', 'e'] : mode === 'clash' ? ['z', 'w', 'x', 'y'] : ['w', 'x', 'y']);
    }
  });
});

describe('jazz vocal layers', () => {
  it('hands a complete recurring figure to the other tenor only when a pair of landings fits', () => {
    const s = chart();
    s.parts[3].notes = [];
    for (const n of s.parts[0].notes) if (n.start >= 16 && n.start < 24) n.midi = n.start % 4 === 0 ? 67 : 64;
    const advanced = { ...split, difficulty: 'advanced' as const };
    const plain = run(s),
      joined = run(s, advanced);
    const inside = (p: ScoreProject, id: string) =>
      p.parts.find((v) => v.id === id)!.notes.filter((n) => n.start >= 16 && n.start < 24);
    expect(inside(joined, 'voice-t2')).toEqual(inside(plain, 'voice-t'));
    expect(inside(joined, 'voice-t').map((n) => n.midi)).toEqual([57, 55]);
    expect(signature(joined.parts[0])).toEqual(signature(s.parts[0]));
    expect(validateProject(joined)).toEqual([]);
    // A single call is not a phrase. Do not move half of the figure.
    for (const n of s.parts[0].notes) if (n.start >= 20 && n.start < 24) n.midi = 67;
    expect(
      run(s, advanced)
        .parts.flatMap((p) => p.notes)
        .filter((n) => n.id.startsWith('relay-')),
    ).toEqual([]);
  });
  it('keeps the same evidence-backed writing from first recommendation through regeneration', () => {
    const s = chart(),
      solo = s.parts[0],
      guide = s.parts.at(-1)!;
    const recommend = () => recommendDraft(s, solo, split.ensemble!);
    expect(recommend().balladPhrasing).toBe('comping');
    guide.notes.push({ ...guide.notes[2], id: 'second', start: 26 });
    const o = recommend();
    expect(o.balladPhrasing).toBe('vocal-layers');
    const draft = generateRecommendedVersion(s, o).project;
    expect(draft.arrangement!.options.balladPhrasing).toBe('vocal-layers');
    expect(answers(draft).length).toBeGreaterThan(0);
    const separate = generateArrangementVersion(s, { ...o, sectionUnison: false }).project;
    const added = (n: NoteEvent) => n.id.startsWith('unison-');
    expect(draft.parts.flatMap(p => p.notes).some(added)).toBe(true);
    expect(draft.parts.map(p => p.notes.filter(n => !added(n)))).toEqual(separate.parts.map(p => p.notes));
    expect(draft.parts[0]).toEqual(separate.parts[0]);
    expect(generateArrangementVersion(s, o, draft).identical).toBe(true);
    expect(recommendDraft(s, solo, smallChoir).balladPhrasing).toBe('comping');
    guide.notes.at(-1)!.vocalDelivery = 'spoken';
    expect(recommend().balladPhrasing).toBe('comping');
    delete guide.notes.at(-1)!.vocalDelivery;
    s.parts[2].notes = [];
    s.parts[1].notes = s.parts[1].notes.filter((n) => !Number.isInteger(n.start));
    expect(recommend().balladPhrasing).toBe('comping');
  });
  it('separates a late-entering bass from the low guitar string and does not invent beat one', () => {
    const s = chart();
    const plan = readPhraseGroove(s, s.parts[0].id, true)!;
    expect(plan.bass.filter((n) => n.beat < 4).map((n) => n.beat)).toEqual([0, 1, 2, 3]);
    expect(plan.bass.filter((n) => n.beat >= 16 && n.beat < 20).map((n) => n.beat)).toEqual([17, 19]);
    const score = run(s);
    expect(starts(score, 0)).toEqual([0, 1, 1.75, 3]);
    expect(starts(score, 16)).toEqual([1, 3]);
    expect(score.parts.find((p) => p.id === 'voice-b2')?.notes.length).toBeGreaterThan(1);
    expect(score.parts.find((p) => p.id === 'voice-b')!.notes.find((n) => n.start === 17)?.duration).toBe(
      0.75,
    );
  });
  it('keeps a continuous strum over one bass cue and hands the last low pluck to the baritone', () => {
    const s = chart();
    const [solo, guitar, bass] = s.parts;
    const section = s.source.arrangementSections![1];
    Object.assign(section, { kind: 'bridge', energy: 1, texture: 'pad', bass: 'sustain', bars: 2 });
    s.source.arrangementSections!.push({ ...section, id: 'return', startBar: 7, kind: 'outro', bass: 'pulse' });
    bass.notes = bass.notes.filter((n) => n.start !== 23);
    solo.notes = solo.notes.filter((n) => n.start <= 20);
    solo.notes.at(-1)!.duration = 3;
    const local = (p: ScoreProject, id: string) =>
      p.parts.find((v) => v.id === id)!.notes.filter((n) => n.start >= 20 && n.start < 24);
    const out = run(s);
    expect(validateProject(out)).toEqual([]);
    expect(signature(out.parts[0])).toEqual(signature(solo));
    for (const [id, pitch] of [['voice-s', 64], ['voice-a', 59], ['voice-t', 53]] as const) {
      const notes = local(out, id);
      expect(notes.map((n) => n.start)).toEqual([20.5, 21.25, 22.25, 22.75, 23.5]);
      expect(notes.every((n) => n.midi === pitch)).toBe(true);
    }
    expect(local(out, 'voice-b').map((n) => [n.start, n.duration])).toEqual([[20, 4]]);
    const replies = (p: ScoreProject) => local(p, 'voice-b2').map((n) => [n.start, n.duration]);
    expect(replies(out)).toEqual([[21, 2], [23, 0.5]]);
    expect(generateArrangementVersion(s, out.arrangement!.options, out).identical).toBe(true);

    // The same low pitch on an unrelated track is not a guitar pickup.
    const pluck = guitar.notes.find((n) => n.start === 23)!;
    guitar.notes = guitar.notes.filter((n) => n !== pluck);
    s.parts.push({ ...guitar, id: 'another', notes: [pluck] });
    expect(replies(run(s))).toEqual([]);
    guitar.notes.push(pluck);
    s.parts.pop();

    // No continuation when the instrument drops out or another one takes over.
    const following = guitar.notes.filter((n) => n.start >= 24);
    guitar.notes = guitar.notes.filter((n) => n.start < 24);
    const silent = run(s);
    expect(local(silent, 'voice-s').some((n) => n.id.startsWith('layer-'))).toBe(false);
    s.parts.push({ ...guitar, id: 'other', notes: following });
    expect(replies(run(s))).toEqual([]);
    expect(local(run(s), 'voice-s')).toEqual(local(silent, 'voice-s'));
  });
  it('uses real split capacity for a held answer, separating it from the repeated pulse', () => {
    const s = chart(),
      snapshot = structuredClone(s),
      p = run(s);
    expect(s).toEqual(snapshot);
    expect(validateProject(p)).toEqual([]);
    expect(signature(p.parts[0])).toEqual(signature(s.parts[0]));
    const phrase = answers(p).filter((n) => n.start >= 8 && n.start < 12);
    expect(phrase.map((n) => [n.start, n.midi])).toEqual([
      [8, 72],
      [10, 71],
    ]);
    expect(phrase[0].duration).toBe(2);
    expect(
      p.parts.find((t) => t.id === 'voice-s2')?.notes.filter((n) => n.start >= 8 && n.start < 12).length,
    ).toBeGreaterThan(2);
    for (const part of p.parts.slice(1))
      for (const [i, n] of part.notes.entries()) {
        expect(n.duration).toBeGreaterThanOrEqual(0.25);
        if (i) expect(part.notes[i - 1].start + part.notes[i - 1].duration).toBeLessThanOrEqual(n.start);
      }
    expect(run(s).parts.map(signature)).toEqual(p.parts.map(signature));
    const five = run(s, quartet);
    expect(five.parts.length).toBe(5);
    expect(answers(five)).toEqual([]);
  });
  it('retains one answering vowel across a chord boundary but honours two separate attacks', () => {
    const s = chart();
    const [note] = s.parts.at(-1)!.notes;
    const left: NoteEvent = { ...note, start: 10, duration: 2, tieTo: 'second' };
    const right = { ...note, id: 'second', start: 12, duration: 2, tieTo: undefined };
    s.parts.at(-1)!.notes = [left, right];
    const pair = (score: ScoreProject) =>
      answers(score).filter((n) => n.start >= 10 && n.start < 14 && n.midi === 72);
    const held = pair(run(s));
    expect(held.map((n) => n.start)).toEqual([10, 12]);
    expect(held[0].tieTo).toBe(held[1].id);
    expect(held[1].lyric).toBeUndefined();
    delete left.tieTo;
    const repeated = pair(run(s));
    expect(repeated).toHaveLength(2);
    expect(repeated[0].tieTo).toBeUndefined();
    expect(repeated[1].lyric).toBeTruthy();
  });
  it('keeps spoken and weak pitch proposals out of harmony and suppresses lead leakage', () => {
    const s = chart(),
      guide = s.parts.at(-1)!;
    guide.notes.forEach((n) => {
      n.vocalDelivery = 'spoken';
    });
    const verse = (p: ScoreProject) => answers(p).filter((n) => n.start < 16);
    expect(verse(run(s))).toEqual([]);
    guide.notes.forEach((n) => {
      delete n.vocalDelivery;
      n.origin = 'transcribed';
      n.confidence = 0.25;
    });
    expect(verse(run(s))).toEqual([]);
    guide.notes = s.parts[0].notes.map((n) => ({ ...n, midi: n.midi! + 12, id: 'bleed' + n.id }));
    expect(verse(run(s))).toEqual([]);
    const speech = s.parts[0].notes[1];
    speech.vocalDelivery = 'spoken';
    speech.lyric = 'shh';
    expect(signature(run(s).parts[0])).toEqual(signature(s.parts[0]));
  });
  it('restores the performed terminal tie only with a complete written continuation', () => {
    const s = chart();
    s.parts[0].notes = s.parts[0].notes.filter((n) => n.start < 28);
    const g = s.parts[1];
    g.notes = g.notes.filter((n) => n.start < 28);
    s.parts[2].notes = s.parts[2].notes.filter((n) => n.start < 28);
    const last = g.notes.filter((n) => n.start === 27.5);
    for (const n of last) {
      n.duration = 0.5;
      const t = { ...n, id: n.id + 'end', start: 28, duration: 4 };
      g.notes.push(t);
      n.tieTo = t.id;
    }
    const carries = (p: ScoreProject) =>
      p.parts
        .slice(1)
        .filter((t) =>
          t.notes.some(
            (n) =>
              n.start === 28 &&
              n.duration === 4 &&
              t.notes.some(
                (prev) => prev.tieTo === n.id && prev.midi === n.midi && prev.start + prev.duration === 28,
              ),
          ),
        );
    const held = run(s);
    expect(carries(held).length).toBeGreaterThanOrEqual(2);
    expect(validateProject(held)).toEqual([]);
    for (const n of last) delete n.tieTo;
    expect(carries(run(s))).toHaveLength(0);
  });
  it('transposes the lead and its evidence once, retains locks and leaves other meters to the existing writer', () => {
    const s = chart(),
      lift = run(s, { ...split, transpose: 1 });
    expect(lift.parts[0].notes.map((n) => n.midi)).toEqual(s.parts[0].notes.map((n) => n.midi! + 1));
    expect(
      answers(lift)
        .filter((n) => n.start < 16)
        .map((n) => n.midi),
    ).toEqual([73, 72]);
    const p = run(s);
    p.arrangement!.locks = [{ first: 3, last: 3 }];
    const edit = p.parts[1].notes.find((n) => n.start === 8)!;
    edit.lyric = 'ah';
    const kept = generateArrangementVersion(s, p.arrangement!.options, p).project;
    expect(kept.parts[1].notes.find((n) => n.start === 8)?.lyric).toBe('ah');
    s.timeSignature = [3, 4];
    expect(readPhraseGroove(s, s.parts[0].id, true)).toBeUndefined();
  });
});
