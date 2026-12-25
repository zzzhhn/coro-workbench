import { followLine, movingLine, type SingingChord } from './lyricalBass';
import { hasPitch } from './vocalDelivery';
import { frozenFormPlan } from './auditionPlan';
import { validWrittenSections } from './arrangementEngines';
import { inspectArrangement } from './arrange';
import { arrangeV2, defaultArrangementPlan } from './arrangeV2';
import { currentVocalLayers } from './independentVocals';
import { breathLength, leadClearings, leadShelter, leaveSpace } from './balladPhraseWindows';
import { projectArrangementNotation } from './midiNotation';
import { beatsPerBar, newId, validateProject } from './music';
import type {
  ArrangementOptions,
  ArrangementSectionPlan,
  ChordEvent,
  NoteEvent,
  ScoreProject,
} from './types';
import { planVocalBreaths, vocalPhrases } from './vocalBreathing';

const EPS = 1e-6;
const VOICES = [
  { name: 'S', low: 62, high: 79, center: 69, volume: 0.62 },
  { name: 'A', low: 55, high: 72, center: 63, volume: 0.57 },
  { name: 'T', low: 50, high: 67, center: 57, volume: 0.62 },
  { name: 'B', low: 40, high: 58, center: 47, volume: 0.68 },
] as const;
const ROOTS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const DYNAMICS = ['p', 'mp', 'mp', 'mf', 'f'] as const;
const pc = (pitch: number) => ((pitch % 12) + 12) % 12;
const endOf = (note: Pick<NoteEvent, 'start' | 'duration'>) => note.start + note.duration;
const overlaps = (note: NoteEvent, start: number, end: number) =>
  note.start < end - EPS && endOf(note) > start + EPS;
const enterAfter = (beat: number) => Math.ceil((beat - EPS) * 4) / 4;
const leaveBefore = (beat: number) => Math.floor((beat + EPS) * 4) / 4;

function pitchClass(name?: string) {
  if (!name || !(name[0] in ROOTS)) return undefined;
  const alteration = name[1] === '#' ? 1 : name[1] === 'b' ? -1 : 0;
  return pc(ROOTS[name[0]] + alteration);
}

/** Keep the written bass and choose the three upper pitches jointly over each chord. */
function voicing(
  chord: SingingChord,
  section: ArrangementSectionPlan,
  solo: NoteEvent[],
  previous: number[] | undefined,
  sourceBass: number | undefined,
  sourceTop?: number,
  singing?: Window[][],
  answers: Pick<NoteEvent, 'start' | 'duration' | 'midi'>[] = [],
): number[] {
  const scale = new Set(chord.pitches.map(pc));
  const chordRoot = pitchClass(chord.symbol.match(/^[A-G][#b]?/)?.[0]) ?? pc(chord.pitches[0]);
  const inversion = pitchClass(chord.symbol.match(/\/([A-G][#b]?)$/)?.[1]);
  const bassClass = chord.movingBass ?? inversion ?? (sourceBass !== undefined && scale.has(sourceBass) ? sourceBass : chordRoot);
  const definingTone = [3, 4, 2, 5].map((n) => pc(n + chordRoot)).find((n) => scale.has(n));
  const seventh = [10, 11].map((n) => pc(n + chordRoot)).find((n) => scale.has(n));
  const ranges = VOICES.map(({ low, high }, voice) =>
    Array.from({ length: high - low + 1 }, (_, i) => low + i).filter((pitch) =>
      voice === 3 ? pc(pitch) === bassClass : scale.has(pc(pitch)),
    ),
  );
  const activeSolo = solo.filter((note) => hasPitch(note) && overlaps(note, chord.start, chord.start + chord.duration));
  const activeAnswers = answers.filter(n => n.start < endOf(chord) && endOf(n) > chord.start);
  const foreground = [...activeSolo, ...activeAnswers];
  const weight = (pitch: number, i: number) => {
    const center = VOICES[i].center + (i === 0 && section.energy >= 4 ? section.energy - 3 : 0);
    const distance = previous ? Math.abs(previous[i] - pitch) : 0;
    const lowerTenor = i === 2 ? Math.max(0, 54 - pitch) * 0.7 : 0;
    const soloCollision =
      i === 3
        ? 0
        : foreground.reduce((cost, note) => {
            const length =
              Math.min(endOf(note), chord.start + chord.duration) - Math.max(note.start, chord.start);
            const difference = Math.abs(note.midi! - pitch);
            if (singing && (difference <= 1 || difference === 13)) {
              // A succession of short syllables can beat against the same
              // sustained vowel. Only charge for the time actually sung.
              const overlap = singing[i].reduce((span, w) => span + Math.max(0,
                Math.min(endOf(note), chord.start + chord.duration, w.end) -
                Math.max(note.start, chord.start, w.start)), 0);
              if (overlap < EPS) return cost;
              // Even a short passing note can re-attack against a held
              // neighbour. Give that clash an onset cost as well as a gate.
              return cost + (difference === 1 ? 8 + 14 * overlap : overlap * (difference === 13 ? 6 : .6));
            }
            if (length < 0.375 || difference > 1) return cost;
            return cost + length * (difference ? 1.25 : 0.22);
          }, 0);
    return (
      Math.abs(pitch - center) * 0.26 +
      (i === 0 && sourceTop !== undefined && pc(pitch) !== sourceTop ? 1.5 : 0) +
      distance * 0.28 +
      Math.max(0, distance - (i === 3 ? 7 : 4)) * 0.85 +
      lowerTenor +
      soloCollision
    );
  };
  const costs = ranges.map((range, i) => new Map(range.map((pitch) => [pitch, weight(pitch, i)])));
  const local = singing?.map(windows => windows.filter(w => w.start < endOf(chord) && w.end > chord.start));
  const together = local?.[0].some(s => local[1].some(a => local[2].some(t =>
    Math.min(endOf(chord), s.end, a.end, t.end) - Math.max(chord.start, s.start, a.start, t.start) >= .5)));
  let best = { pitches: [] as number[], cost: Infinity };
  for (const s of ranges[0])
    for (const a of ranges[1])
      for (const t of ranges[2])
        for (const b of ranges[3]) {
          if (s < a || a < t || t < b) continue;
          const pitches = [s, a, t, b];
          const classes = new Set(pitches.map(pc));
          const missing = together && chord.ringing ? chord.ringing.filter(m => !classes.has(m)).length : 0;
          const cost =
            pitches.reduce((sum, pitch, i) => sum + costs[i].get(pitch)!, 0) +
            (classes.has(chordRoot) ? 0 : 1.8) +
            (definingTone === undefined || classes.has(definingTone) ? 0 : 4.6) +
            (seventh === undefined || classes.has(seventh) ? 0 : 3.2) +
            4 * missing +
            (together ? (3 - new Set([pc(s), pc(a), pc(t)]).size) * 3 : 0) +
            (4 - new Set(pitches).size) * 18 +
            Math.max(0, s - a - 12) +
            Math.max(0, a - t - 12);
          if (cost < best.cost) best = { pitches, cost };
        }
  return best.pitches;
}

type Window = { start: number; end: number };

function mergedWindows(windows: Window[]) {
  const union: Window[] = [];
  for (const w of [...windows].sort((a, b) => a.start - b.start)) {
    const last = union.at(-1);
    if (last && w.start <= last.end) last.end = Math.max(last.end, w.end);
    else union.push({ ...w });
  }
  return union;
}

// A quick succession of syllables can sit on a very slow harmony. Let the
// vowel enter on a pulse behind the singer, then follow the chord changes
// until the actual phrase release. Silence and unsupported harmony stay open.
function underText(
  phrases: Window[], solo: NoteEvent[], chords: ChordEvent[], bar: number, from: number, to: number,
): Window[] {
  const pulse = Math.min(1, bar / 4);
  return phrases.flatMap(phrase => {
    const start = Math.max(from, Math.ceil((phrase.start + pulse / 2 - EPS) / pulse) * pulse);
    const end = Math.min(to, leaveBefore(phrase.end));
    if (end - start < pulse || !solo.some(n => hasPitch(n) && overlaps(n, start, end))) return [];
    return chords.flatMap(chord => {
      if (chord.duration < bar / 2 - EPS || new Set(chord.pitches.map(pc)).size < 3) return [];
      const a = Math.max(start, chord.start), b = Math.min(end, chord.start + chord.duration);
      return b - a >= pulse - EPS ? [{ start: a, end: b }] : [];
    });
  });
}

function responseWindows(solo: NoteEvent[], phrases: Window[], sectionEnd: number, bar: number): Window[] {
  const held = solo
    .filter((n) => n.duration >= bar * 0.65)
    .map((n) => ({ start: enterAfter(n.start + 0.35), end: leaveBefore(endOf(n)) }));
  const answers = phrases.map((phrase, i) => ({
    start: enterAfter(phrase.end),
    end: leaveBefore(Math.min(phrases[i + 1]?.start ?? sectionEnd, phrase.end + bar) - 0.25),
  }));
  return [...held, ...answers].filter((w) => w.end - w.start >= 0.5 - EPS).sort((a, b) => a.start - b.start);
}

function windowsForVoice(
  voice: number,
  section: ArrangementSectionPlan,
  from: number,
  to: number,
  phrases: Window[],
  replies: Window[],
  bar: number,
): Window[] {
  if (section.kind === 'intro' || section.kind === 'interlude' || section.kind === 'outro') {
    const enable = [
      section.kind === 'outro' ? from : from + Math.min(bar, (to - from) / 2),
      from + Math.min(bar / 2, (to - from) / 3),
      from,
      from,
    ];
    const end = section.kind === 'outro' && voice < 2 ? to - Math.min(bar, (to - from) / 3) : to;
    return [{ start: enterAfter(enable[voice]), end: leaveBefore(end) }];
  }
  const whole = [{ start: from, end: to }];
  if (voice >= 2) return whole;
  if (section.texture === 'answer' && voice === 0) return replies;
  if (section.texture === 'sparse') {
    if (voice === 0) return section.energy >= 3 ? replies : [];
    if (!phrases.length) return whole;
    return [{ start: enterAfter(Math.min(to, from + bar)), end: to }];
  }
  if (!phrases.length || section.energy >= 5) return whole;
  if (voice === 0) {
    if (section.energy <= 2) return replies;
    // Lower voices establish the floor. The upper sound opens after the
    // singer's consonant and holds a vowel into the next harmony.
    return [{ start: enterAfter(Math.max(from, phrases[0].start) + 0.5), end: to }];
  }
  if (section.energy >= 3) return whole;
  return [{ start: enterAfter(Math.max(from, phrases[0].start) + 0.5), end: to }];
}

function sourceLyricalWindows(
  section: ArrangementSectionPlan, from: number, to: number, bar: number, sectionPhrases: Window[],
  clearing: Window[], shelter: Window[], breaths: Window[], handoff: boolean, breath: number,
) {
  const firstEntry = sectionPhrases.find(phrase => phrase.start >= from - EPS)?.start;
  const roleWindow = (start: number, end = to) => [{ start: enterAfter(start), end: leaveBefore(end) }];
  const whole = roleWindow(from);
  const exposed = (section.kind === 'intro' ? whole : clearing).map(window => ({
    start: Math.max(window.start, from), end: Math.min(window.end, window.start + bar * 2, to),
  }));
  let upper: Window[] = [];
  let alto: Window[] = whole;
  let tenor: Window[] = whole;
  let bass: Window[] = whole;
  if (section.kind === 'intro' || section.kind === 'interlude') {
    upper = exposed.map(window => ({ ...window, start: Math.max(window.start, from + bar / 2) }));
    alto = roleWindow(from + bar / 4);
    tenor = roleWindow(from + bar / 8);
  } else if (section.kind === 'outro') {
    upper = roleWindow(from + bar / 2, to - Math.min(bar * 2, (to - from) * 0.25));
    alto = roleWindow(from, to - Math.min(bar, (to - from) * 0.125));
    tenor = roleWindow(from, to - breath * 2);
    bass = roleWindow(from, to - breath);
  } else if (section.kind === 'bridge') {
    upper = exposed;
    alto = roleWindow(Math.max(from, firstEntry ?? from) + bar / 2);
  } else if (section.texture === 'answer') {
    upper = [...shelter, ...exposed].sort((a, b) => a.start - b.start);
    alto = roleWindow(Math.max(from, firstEntry ?? from) + bar / 4);
  } else if (section.kind === 'chorus') {
    const delay = section.energy >= 5 ? bar / 4 : bar / 2;
    upper = roleWindow(Math.max(from, firstEntry ?? from) + delay);
    alto = roleWindow(Math.max(from, firstEntry ?? from) + bar / 4);
  } else if (section.kind === 'verse') {
    alto = section.texture === 'sparse' ? shelter : roleWindow(Math.max(from, firstEntry ?? from) + bar / 2);
  }
  const release = handoff ? [{ start: leaveBefore(to - breath), end: to }] : [];
  return [
    leaveSpace(upper, [...breaths, ...release]),
    leaveSpace(alto, [...breaths, ...release]),
    leaveSpace(tenor, release),
    leaveSpace(bass, release),
  ];
}

function sustainCommonTone(notes: NoteEvent[], next: NoteEvent, reattack = false) {
  const previous = notes.at(-1);
  if (
    previous && !reattack && previous.vocalTask === next.vocalTask &&
    previous.midi === next.midi &&
    previous.lyric === next.lyric &&
    !next.dynamic &&
    Math.abs(next.start - endOf(previous)) < EPS
  ) {
    previous.duration = endOf(next) - previous.start;
  } else notes.push(next);
}

/** Write the rehearsal ranges after all cuts. A single printed phrase can
 * contain more than one run of source measures across a piano splice. */
export function lyricalSectionChanges(sections: ArrangementSectionPlan[], measureMap?: (number | null)[]) {
  const range = (first: number, last: number) => first === last ? String(first) : `${first}–${last}`;
  return sections.map(({ label, startBar, bars }) => {
    const last = startBar + bars - 1;
    const source = measureMap?.slice(startBar - 1, last);
    const printed = range(startBar, last);
    if (!source || (source.length === bars && source.every((n, i) => n === startBar + i)))
      return `${label}（${printed} 小节）`;
    const runs: { first: number; last: number }[] = [];
    for (const n of source) {
      if (n == null) continue;
      const previous = runs.at(-1);
      if (previous && n === previous.last + 1) previous.last = n;
      else runs.push({ first: n, last: n });
    }
    const original = runs.map(({ first, last }) => range(first, last)).join('、');
    return original ? `${label}（成谱 ${printed} 小节，原谱 ${original} 小节）` : `${label}（成谱 ${printed} 小节）`;
  });
}

/** A wordless Solo + SATB arrangement built from the source form, chords and breaths. */
export function arrangeLyrical(source: ScoreProject, options: ArrangementOptions): ScoreProject {
  const writtenForm = source.source.arrangementSections;
  const supplied = validWrittenSections(writtenForm, source.measures) ? writtenForm : undefined;
  const fallback = defaultArrangementPlan(source,options.policy && options.leadPartId);
  const frozen = frozenFormPlan(options, source.measures);
  const form = frozen?.sections ?? supplied ?? fallback.sections;
  const plan = frozen ?? {
    ...fallback,
    planner: supplied?.length ? ('manual' as const) : fallback.planner,
    sections: form,
  };
  // Reuse the standard Solo, transposed chord track and part names. This
  // engine writes its own voicings, including chords the standard voicer skips.
  const project = arrangeV2(source, { ...options, engine: 'lyrical' }, { ...plan, sections: [] });
  project.arrangement!.plan = plan;
  const bar = beatsPerBar(project);
  const solo = project.parts[0].notes;
  const bass =
    source.parts.find((p) => p.role === 'bass' && p.id !== project.arrangement!.options.leadPartId)?.notes ??
    [];
  const phrases = vocalPhrases(solo, project.tempo);
  const lead = source.parts.find(part => part.id === options.leadPartId);
  const divided = options.divisi?.some(v => v !== 'B');
  const recordedChoir = source.source.kind === 'audio' && options.vocalWriting === 'ensemble-2';
  const layers = lead && recordedChoir
    ? currentVocalLayers(source, lead)
      .filter(l => divided || (l.kind === 'duet' && options.ensemble?.Solo === 2))
    : [];
  const recorded = layers.map(l => ({ start: leaveBefore(l.notes[0].start), end: enterAfter(endOf(l.notes.at(-1)!)) }));
  // Keep the actual intervals clear too. A sustained alto a semitone from
  // a recorded reply can otherwise veto that entire reply at seating time.
  const answers = layers.flatMap(l => l.notes.map(n => ({
    start: n.start, duration: n.duration, midi: n.midi + options.transpose,
  })));
  const sourcePhrasing = options.balladPhrasing === 'source-phrases';
  const piano = sourcePhrasing ? source.parts.find(p => p.role === 'instrument' && p.id !== project.arrangement!.options.leadPartId && p.program <= 7)?.notes ?? [] : [];
  const phraseBreath = breathLength(project.tempo);
  const clearings = sourcePhrasing ? leadClearings(solo, project.tempo, project.measures * bar) : [];
  const shelter = sourcePhrasing ? leadShelter(solo, Math.max(0.75, bar * 0.5), bar * 0.25) : [];
  const sharedBreaths = sourcePhrasing ? phrases.slice(0, -1).flatMap((phrase, i) => {
    const start = enterAfter(phrase.end);
    const next = leaveBefore(phrases[i + 1].start);
    return next - start >= phraseBreath - EPS ? [{ start, end: start + phraseBreath }] : [];
  }) : [];
  const parts: NoteEvent[][] = VOICES.map(() => []);
  const moving = recordedChoir && sourcePhrasing && options.recordingFeel === 'flowing' ? movingLine(source) : undefined;
  const chords = project.chords.filter((chord) => chord.pitches.length > 0).sort((a, b) => a.start - b.start);
  const breathing = new Map<string, ReturnType<typeof planVocalBreaths>>();
  let previous: number[] | undefined;
  for (const [sectionIndex, section] of form.entries()) {
    const from = (section.startBar - 1) * bar;
    const to = from + section.bars * bar;
    const sectionPhrases = phrases.filter((p) => p.start < to && p.end > from);
    const replies = responseWindows(
      solo.filter((n) => overlaps(n, from, to)),
      sectionPhrases,
      to,
      bar,
    );
    const target = form[sectionIndex + 1];
    const handoff = target && (target.kind === 'verse' || (target.kind === 'chorus' && section.kind !== 'chorus'))
      && phrases.some(phrase => phrase.start >= to - EPS && phrase.start <= to + bar / 4 + EPS);
    const windows = sourcePhrasing ? sourceLyricalWindows(section, from, to, bar, sectionPhrases, clearings, shelter, sharedBreaths, !!handoff, phraseBreath)
      : VOICES.map((_, index) =>
      windowsForVoice(index, section, from, to, sectionPhrases, replies, bar),
    );
    const sectionChords = chords.filter(
      (chord) => chord.start < to - EPS && chord.start + chord.duration > from + EPS,
    );
    if (recordedChoir &&
        (section.kind === 'verse' || section.kind === 'prechorus' || section.kind === 'bridge')) {
      const release = handoff ? [{ start: leaveBefore(to - phraseBreath), end: to }] : [];
      const support = leaveSpace(underText(sectionPhrases, solo, sectionChords, bar, from, to),
        [...recorded, ...release]).filter(w => w.end - w.start >= Math.min(1, bar / 4) - EPS);
      windows[0] = [...windows[0], ...support];
      if (section.texture === 'sparse' && sourcePhrasing) windows[1] = [...windows[1], ...support];
    }
    if (moving) {
      const release = handoff ? [{ start: leaveBefore(to - phraseBreath), end: to }] : [];
      // Enter behind the lead on a piano chord that actually keeps ringing.
      const support = [...moving.values()].flatMap(b => [b.start, b.start + 2].flatMap(t => {
        if (t < from || t >= to) return [];
        const chord = sectionChords.find(c => c.start <= t && endOf(c) >= t+2);
        if (!chord || chord.pitches.length < 3) return [];
        const rows = b.pitches.slice((t-b.start)*2, (t-b.start)*2+4);
        const sustained = rows.filter(row => chord.pitches.filter(m => row.some(n => pc(n+options.transpose) === pc(m))).length >= 2);
        if (sustained.length < 3) return [];
        const delay = sectionPhrases.some(p => p.start >= t && p.start < t + .5) ? .5 : 0;
        return [{ start: t+delay, end: t+2 }];
      }));
      windows[1].push(...leaveSpace(support, [...sharedBreaths, ...release]));
      windows[0].push(...leaveSpace(support, [...recorded, ...sharedBreaths, ...release]));
    }
    const singing = recordedChoir ? windows.map(mergedWindows) : undefined;
    const first = VOICES.map(() => true);
    const voicings: SingingChord[] = moving
      ? sectionChords.flatMap(c => followLine(c, moving, options.transpose)) : sectionChords;
    for (const chord of voicings) {
      const start = Math.max(chord.start, from);
      const end = Math.min(chord.start + chord.duration, to);
      const bassAnchor = chord.movingBass === null ? undefined : bass.find(
        (n) => n.midi !== null && n.start <= start + 0.125 && endOf(n) > start + EPS,
      );
      const top = sourcePhrasing && !solo.some(n => n.midi !== null && overlaps(n, start, end))
        ? Math.max(-Infinity, ...piano.filter(n => n.midi !== null && n.start <= start + 0.125 && endOf(n) > start + EPS)
          .map(n => n.midi! + options.transpose)) : -Infinity;
      const pitches = voicing(
        { ...chord, start, duration: end - start },
        section,
        solo,
        previous,
        bassAnchor?.midi == null ? undefined : pc(bassAnchor.midi + options.transpose),
        Number.isFinite(top) && chord.pitches.some(pitch => pc(pitch) === pc(top)) ? pc(top) : undefined,
        singing,
        answers,
      );
      if (!pitches.length) continue;
      previous = pitches;
      // A high instrumental pickup in the gap between singers is a new
      // wordless answer, never another detected vocal. Respect the planned
      // breath, and only thin the other pads if the entire turn fits.
      const turn = chord.upperPickup;
      const room = turn && singing?.[0].find(w => w.start <= start + .25 && w.end >= end);
      if (turn && room && start === chord.start && end === endOf(chord) &&
          turn.every(m => m >= VOICES[0].low && m <= VOICES[0].high) &&
          (start + .5 - Math.max(start, room.start)) * 60 / project.tempo >= .2 &&
          !solo.some(n => overlaps(n, start, end)) &&
          !answers.some(n => n.start < end && endOf(n) > start)) {
        for (const [i, midi] of turn.entries()) {
          const left = Math.max(start + i * .5, room.start);
          sustainCommonTone(parts[0], {
            id: newId('lyrical-S'), midi, start: left, duration: start + (i + 1) * .5 - left,
            velocity: .37 + section.energy * .073, lyric: 'oo', origin: 'arranged', vocalTask: 'upper-answer',
            ...(first[0] ? { dynamic: DYNAMICS[section.energy - 1] } : {}),
          });
          first[0] = false;
        }
        previous[0] = turn.at(-1)!;
        continue;
      }
      (singing ?? windows).forEach((voiceWindows, voice) => {
        const syllable = voice === 3 ? 'Dm' : section.energy <= 2 ? 'Hmm' : 'Ooh';
        let previousEnd = start;
        for (const window of voiceWindows) {
          const left = Math.max(voice === 3 ? chord.bassEntry ?? start : start, window.start, previousEnd);
          const right = Math.min(end, window.end);
          if (right - left < (sourcePhrasing ? 0.5 : 0.375) - EPS) continue;
          previousEnd = right;
          // Do not put a consonant in the middle of a measured pedal just
          // because a different upper chord starts there.
          const heldAcross = chord.movingBass != null && ((bassAnchor && endOf(bassAnchor) >= end + .375)
            || voicings.some(next=>next.start===end && !next.reattack && next.movingBass===chord.movingBass));
          const accentBass = voice === 3 && !heldAcross && section.bass !== 'sustain' && right - left >= 1 - EPS
            && (!sourcePhrasing || (bassAnchor?.start === left && right === end));
          const gap = accentBass ? 0.25 : 0;
          const velocity = 0.37 + section.energy * 0.073 - (voice === 1 ? 0.045 : 0);
          sustainCommonTone(parts[voice], {
            id: newId('lyrical-' + VOICES[voice].name),
            midi: pitches[voice],
            start: left,
            duration: right - left - gap,
            velocity,
            lyric: syllable,
            origin: 'arranged',
            ...(first[voice] ? { dynamic: DYNAMICS[section.energy - 1] } : {}),
          }, voice === 3 && chord.reattack);
          first[voice] = false;
        }
      });
    }
  }
  for (const [index, voice] of VOICES.entries()) {
    const part = project.parts[index + 1];
    part.volume = voice.volume;
    part.range = [voice.low, voice.high];
    const breathPlan = planVocalBreaths(
      parts[index],
      project.tempo,
      bar,
      9.25,
      () => newId('lyrical-breath-' + voice.name),
      0.52,
      { preferReattack: !!moving && voice.name === 'B' },
    );
    breathing.set(part.id, breathPlan);
    part.notes = breathPlan.notes;
  }
  project.parts = [project.parts[0], ...projectArrangementNotation(project).parts.slice(1)];
  const report = inspectArrangement(project);
  project.arrangement!.report = {
    ...report,
    changes: [
      '独唱保持源谱，和声沿用源谱和弦及可确认的低音。',
      sourcePhrasing ? '钢琴低音先行，内声延续共同音；上声部在词尾或留白回应，转段时四部留同一气口再进入。'
        : '低声先立，女高随乐句进入。相邻和弦的共同音延留，背景声部独立安排换气。',
    ],
    breathing: report.breathing?.map((item) => {
      const planned = breathing.get(item.partId);
      return planned ? { ...item, targetSeconds: planned.maxPhraseSeconds, plannedGaps: planned.cuts } : item;
    }),
  };
  const errors = validateProject(project);
  if (errors.length) throw new Error(errors.join('；'));
  return project;
}
