import { beatsPerBar } from './music';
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

export function vocalPercussionPart(source: ScoreProject, arrangement: ScoreProject, sourceId: string, difficulty: ArrangementOptions['difficulty']): ScorePart {
  const sourcePart = vpSources(source).find(part => part.id === sourceId);
  if (!sourcePart) throw new Error('请选择含有可演奏鼓点的原谱打击乐声部。');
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
  const solo = arrangement.parts.find(part => part.role === 'lead')?.notes.filter(n => n.midi !== null && n.velocity > 0) ?? [];
  const candidates = sourcePart.notes.flatMap(note => {
    const gesture = byKey.get(note.midi ?? -1);
    return gesture && note.velocity > 0 && note.start >= 0 && note.start < total ? [{ note, gesture }] : [];
  }).sort((a, b) => a.note.start - b.note.start);
  const selected: typeof candidates = [];
  const minimumSeconds = { easy: 0.22, medium: 0.13, advanced: 0.085 }[difficulty];
  for (const candidate of candidates) {
    const { note, gesture } = candidate;
    // A weak closed-hat subdivision under a held vocal chord can yield to the
    // singer. Keep punctuations, open hats and instrumental fills on their source beat.
    const pos = note.start / (pulse / 2);
    if (difficulty !== 'advanced' && gesture.midi === 42 && Math.abs(pos - Math.round(pos)) > 0.03
      && note.articulation !== 'accent' && (attacks.get(Math.floor(note.start / measure))?.size ?? 0) <= 3
      && solo.some(n => n.start <= note.start && n.start + n.duration > note.start)) continue;
    const previous = selected.at(-1);
    if (!previous || (candidate.note.start - previous.note.start) * beatSeconds >= minimumSeconds) {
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
    const stroke = note.duration < pulse / 8 ? pulse / 2 : Math.min(pulse, note.duration);
    return {
      id: `vp-hit-${i + 1}`, start: note.start, duration: Math.min(until, stroke),
      midi: gesture.midi, lyric: gesture.lyric, velocity: note.velocity, origin: 'arranged',
      sourceRef: note.sourceRef ?? note.id,
      ...(note.articulation === 'accent' ? { articulation: note.articulation } : {}),
    };
  });
  return { id: 'voice-vp', sourceId, name: 'Vocal Percussion', shortName: 'VP', role: 'percussion',
    clef: 'percussion', instrument: 'vocal_percussion', program: 0, volume: 0.64, pan: 0,
    muted: false, solo: false, color: '#847083', notes };
}
