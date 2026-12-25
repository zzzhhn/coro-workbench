import { beatsPerBar } from './music';
import { metronomeGrid } from './audio';
import { singleVP } from './singleVP';
import { steadyPocket } from './recordedPocket';
import { scoreClock } from './scoreClock';
import { MIN_BREATH_SECONDS, phraseLimitSeconds, vocalPhrases } from './vocalBreathing';
import type { ArrangementOptions, NoteEvent, ScorePart, ScoreProject } from './types';

// One mouth can articulate one onset at a time. Preserve the stronger drum
// from a stack; an isolated open hat or tom fill keeps its distinct sound.
const gestures = [
  { keys: [35,36], midi: 36, lyric: 'B', priority: 4 },
  { keys: [37,38,39,40], midi: 38, lyric: 'pf', priority: 4 },
  { keys: [41,43,45,47,48,50], midi: 45, lyric: 'du', priority: 3 },
  { keys: [46,49,52,55,57], midi: 46, lyric: 'psh', priority: 2 },
  { keys: [42,44,51,53,54,56,59,69,70,82], midi: 42, lyric: 'ts', priority: 1 },
];
const byKey = new Map(gestures.flatMap(gesture => gesture.keys.map(key => [key, gesture] as const)));
export function vpSources(source: ScoreProject) {
  return source.parts.filter(part => part.role === 'percussion' && part.notes.some(note =>
    note.velocity > 0 && note.midi !== null && byKey.has(note.midi)));
}

function measuredKit(source: ScoreProject, kit: ScorePart) {
  const version = source.source.analysis?.quality?.drumProposalVersion;
  return source.source.kind === 'audio' && (version === 'drum-stem-attacks-4' || version === 'drum-stem-attacks-5')
    && kit.sourceId === 'drums' && kit.roleSource !== 'manual';
}

export function vocalPercussionPart(source: ScoreProject, arrangement: ScoreProject, sourceId: string, difficulty: ArrangementOptions['difficulty']): ScorePart {
  const sourcePart = vpSources(source).find(part => part.id === sourceId);
  if (!sourcePart) throw new Error('请选择含有可演奏鼓点的原谱打击乐声部。');
  const measured = measuredKit(source, sourcePart);
  const measure = beatsPerBar(source);
  if (String(arrangement.timeSignature) !== String(source.timeSignature) || arrangement.measures !== source.measures)
    throw new Error('请先将原谱鼓轨与编配的小节对齐。');
  const total = source.measures * measure;
  const beatSeconds = 60 / arrangement.tempo;
  const pulse = 4 / source.timeSignature[1];
  const accompaniment = arrangement.parts.filter(part => /^voice-[satb]$/.test(part.id));
  const attacks = new Map<number, Set<number>>();
  for (const part of accompaniment) for (const note of part.notes) {
    if (note.midi === null || note.velocity <= 0) continue;
    const bar = Math.floor(note.start / measure);
    if (!attacks.has(bar)) attacks.set(bar, new Set());
    attacks.get(bar)!.add(Math.round(note.start * 96));
  }
  const solo = arrangement.parts.filter(part => part.role === 'lead').flatMap(v=>v.notes).filter(n => n.midi !== null && n.velocity > 0);
  const candidates = sourcePart.notes.flatMap(note => {
    const heard = measured && note.origin === 'transcribed';
    const gesture = heard && note.midi === 37 ? { midi: 37, lyric: 'ka', priority: 2 }
      : heard && note.midi === 46 ? { midi: 46, lyric: 'tsi', priority: 2 } : byKey.get(note.midi ?? -1);
    return gesture && note.velocity > 0 && note.start >= 0 && note.start < total ? [{ note, gesture }] : [];
  }).sort((a, b) => a.note.start - b.note.start);
  const selected: typeof candidates = [];
  const minimumSeconds = { easy: 0.22, medium: 0.13, advanced: 0.085 }[difficulty];
  const ghost = (note: NoteEvent) => measured && note.origin === 'transcribed' && note.midi === 38 && note.velocity < .3;
  for (const candidate of candidates) {
    const { note, gesture } = candidate;
    // A weak closed-hat subdivision under a held vocal chord can yield to the
    // singer. Keep punctuations, open hats and instrumental fills on their source beat.
    const pos = note.start / (pulse / 2);
    if (difficulty !== 'advanced' && gesture.midi === 42 && Math.abs(pos - Math.round(pos)) > 0.03
      && note.articulation !== 'accent' && (attacks.get(Math.floor(note.start / measure))?.size ?? 0) <= 3
      && solo.some(n => n.start <= note.start && n.start + n.duration > note.start)) continue;
    const previous = selected.at(-1);
    const gap = difficulty === 'medium' && previous && (ghost(note) || ghost(previous.note)) ? .165 : minimumSeconds;
    if (!previous || (candidate.note.start - previous.note.start) * beatSeconds >= gap) {
      selected.push(candidate);
    } else if (candidate.gesture.priority > previous.gesture.priority ||
        (candidate.gesture.priority === previous.gesture.priority && candidate.note.velocity > previous.note.velocity)) {
      selected[selected.length - 1] = candidate;
    }
  }
  const notes: NoteEvent[] = selected.map(({ note, gesture }, i) => {
    const barEnd = (Math.floor(note.start / measure) + 1) * measure;
    const until = Math.min(selected[i + 1]?.note.start ?? total, barEnd) - note.start;
    // MIDI percussion gates can be one tick long. Spell the vocal stroke to
    // the next attack or an eighth note when the source carries only that gate.
    // The recognizer holds an isolated drum to the next attack. Release
    // the syllable early for air, but retain the long part of a triplet.
    const gate = measured && note.origin === 'transcribed' && !note.sourceTuplet && note.duration > 2*pulse/3 + 1e-6
      ? pulse / 2 : pulse;
    const stroke = note.duration < pulse / 8 ? pulse / 2 : Math.min(gate, note.duration);
    // The short click and hiss samples have no resonant drum body.
    // Compress their range gently without boosting the actual backbeat.
    const colour = gesture.lyric === 'ka' || gesture.lyric === 'tsi';
    const velocity = colour ? Math.min(.75, .9 * Math.sqrt(note.velocity)) : note.velocity;
    return {
      id: `vp-hit-${i + 1}`, start: note.start, duration: Math.min(until, stroke),
      midi: gesture.midi, lyric: gesture.lyric, velocity, origin: 'arranged',
      sourceRef: note.sourceRef ?? note.id,
      ...(note.articulation === 'accent' ? { articulation: note.articulation } : {}),
    };
  });
  return { id: 'voice-vp', sourceId, name: 'Vocal Percussion', shortName: 'VP', role: 'percussion',
    clef: 'percussion', instrument: 'vocal_percussion', program: 0, volume: 0.64, pan: 0,
    muted: false, solo: false, color: '#847083', notes };
}

// A half-beat rest after reducing the hats can be too short at the
// actual tempo. Shorten a single gate at the last usable gap, keeping the
// attack, the following backbeat and complete swing cells intact.
function releaseStrokes(p: ScoreProject, kit: ScorePart, line: NoteEvent[], difficulty: ArrangementOptions['difficulty']) {
  const { seconds } = scoreClock(p);
  const limit = phraseLimitSeconds(difficulty);
  const eligible = new Set(kit.notes.filter(n => n.origin === 'transcribed' && !n.sourceTuplet &&
    !n.tieTo && !n.slurTo && !n.articulation && !n.graceBefore?.length).map(n => n.id));
  let shortened = 0, unresolved = 0;
  for (const phrase of vocalPhrases(line, seconds)) {
    let first = phrase.first;
    while (seconds(phrase.end) - seconds(line[first].start) > limit + 1e-6) {
      const deadline = seconds(line[first].start) + limit;
      let cut = -1;
      for (let i = first; i < phrase.last; i++) {
        const n = line[i];
        if (seconds(n.start + .25) > deadline + 1e-6) break;
        if (eligible.has(n.sourceRef ?? '') && n.duration > .25 && Number.isInteger(n.start * 4) &&
            Number.isInteger(line[i+1].start * 4) &&
            seconds(line[i+1].start) - seconds(n.start + .25) >= MIN_BREATH_SECONDS - 1e-6) cut = i;
      }
      if (cut < 0) { unresolved++; break; }
      line[cut].duration = .25;
      shortened++;
      first = cut + 1;
    }
  }
  if (shortened) p.arrangement?.report.changes.push('VP 在 ' + shortened + ' 处提前收音换气，鼓点位置不变。');
  if (unresolved) p.arrangement?.report.warnings.push('VP 有 ' + unresolved + ' 段连续鼓点需核对换气。');
}

/** A real drum stem owns the attacks. For an explicitly requested VP on
 * a vocal-only sketch, propose a line from the choir's own pulse instead. */
export function ensembleVP(
  source: ScoreProject,
  p: ScoreProject,
  options: ArrangementOptions,
  sketch: boolean,
) {
  const { step, measure } = metronomeGrid(p);
  const performance = options.vpSourceId
    ? vocalPercussionPart(source, p, options.vpSourceId, options.difficulty)
    : undefined;
  const strokes: NoteEvent[] = [];
  if (!performance && (!sketch || !options.percussion || !options.ensemble?.VP)) return;
  if (!performance) {
    const bass = p.parts.find((v) => v.role === 'bass')?.notes ?? [];
    const voice = source.parts
      .filter((v) => v.role === 'lead' || v.role === 'harmony')
      .flatMap((v) => v.notes)
      .filter((n) => n.midi !== null && n.velocity > 0);
    const slots = measure / step;
    const unit = step === 1.5 ? 0.5 : step / 2;
    const strike = (start: number, midi: number, velocity: number) => {
      strokes.push({
        id: 'stroke-' + strokes.length,
        start,
        duration: unit,
        midi,
        origin: 'arranged',
        velocity,
        lyric: byKey.get(midi)!.lyric,
      });
    };
    for (let i = 0; i < p.measures; i++) {
      const t = i * measure;
      const attacks = voice.filter((n) => n.start >= t && n.start < t + measure);
      const anchors = bass.filter((n) => n.midi !== null && n.start >= t && n.start < t + measure);
      if (!attacks.length && !anchors.length) continue;
      const section = p.arrangement?.plan?.sections.find(
        (s) => s.startBar <= i + 1 && i + 1 < s.startBar + s.bars,
      );
      const light = section?.kind === 'intro' || section?.kind === 'outro' || attacks.length < 2;
      const density = Math.min(1, attacks.length / (slots * 2));
      for (let j = 0; j < measure / unit; j++) {
        const at = t + j * unit;
        const onBass = anchors.some((n) => Math.abs(n.start - at) < 0.04);
        const consonant = attacks.some((n) => Math.abs(n.start - at) < 0.04);
        const pulse = (j * unit) / step;
        if (!onBass && !consonant && !attacks.some((n) => n.start <= at && n.start + n.duration > at))
          continue;
        if (onBass || (pulse === 0 && !light)) strike(at, 36, light ? 0.54 : 0.73);
        else if (Number.isInteger(pulse) && pulse % 2 === 1 && (!light || consonant))
          strike(at, 38, light ? 0.45 : 0.57 + density * 0.12);
        else if (consonant && (Number.isInteger(pulse) || (!light && density > 0.4)))
          strike(at, 42, 0.33 + density * 0.1);
      }
    }
    if (!strokes.length) return;
  }
  const vp: ScorePart = performance ?? {
    id: 'voice-vp',
    name: 'Vocal Percussion',
    shortName: 'VP',
    role: 'percussion',
    clef: 'percussion',
    instrument: 'pop_vp',
    program: 0,
    volume: 0.64,
    pan: 0,
    muted: false,
    solo: false,
    color: '#847083',
    notes: strokes,
  };
  const ornament = (n: NoteEvent) => n.midi === 42 || n.midi === 46 || n.midi === 37;
  const core = vp.notes.filter((n) => !ornament(n));
  const colour = vp.notes.filter(ornament);
  const min = { easy: 210, medium: 165, advanced: 115 }[options.difficulty];
  vp.notes = singleVP(core, colour, p.tempo, min);
  const kit = source.parts.find(v => v.id === options.vpSourceId);
  if (kit && measuredKit(source, kit)) {
    vp.notes = steadyPocket(p, kit, vp.notes);
    releaseStrokes(p, kit, vp.notes, options.difficulty);
  }
  vp.instrument = 'pop_vp';
  return vp;
}
