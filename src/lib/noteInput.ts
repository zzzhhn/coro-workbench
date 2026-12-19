// Keyboard-first note entry and correction primitives.
//
// Interaction model studied from Crescendo 11.30 (menus, toolbox tooltips,
// official shortcut page and hands-on use; see docs/CRESCENDO_INTERACTION_MAP.md).
// Everything here is an independent Coro implementation over Coro's own
// ScoreProject model; no Crescendo code, assets or file formats are used.
import type { NoteEvent, OmrBox, ScorePart, ScoreProject } from './types';
import { beatsPerBar, keyPitchAlter, normalizeKey, notePitchSpelling, writtenPitchMidi } from './music';
import { editId, replaceNotePitch, type Selection } from './editor';
import { markLeadAwareEdit } from './leadEventIdentity';
import { pruneNoteConnections } from './editAssociations';
import { omrReviewOf, sourceRefOf, type OmrIssueKind } from './omrReview';
import { scoreMeasureOf } from './sourceMap';
import { unreadableChords } from './chordSymbols';
import { lookupSymbol, signatureAt } from './staffSymbols';
import { dotMultiplier, roundWrittenBeat, writtenDurationBases, writtenDurationValue, type DotCount } from './writtenDuration';

/** Crescendo's number-key ladder: 1 whole ... 7 sixty-fourth (in quarter beats). */
export const DURATION_KEYS: Record<string, number> = {
  '1': 4,
  '2': 2,
  '3': 1,
  '4': 0.5,
  '5': 0.25,
  '6': 0.125,
  '7': 0.0625,
};

const EPS = 1e-6;
const round = (beat: number) => Math.round(beat * 960) / 960;
const NAMES: Record<string, number> = {
  C: 0,
  'C#': 1,
  Db: 1,
  D: 2,
  'D#': 3,
  Eb: 3,
  E: 4,
  F: 5,
  'F#': 6,
  Gb: 6,
  G: 7,
  'G#': 8,
  Ab: 8,
  A: 9,
  'A#': 10,
  Bb: 10,
  B: 11,
  Cb: 11,
};
const LETTERS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

const isFlatKey = (key: string) => /^(F|Bb|Eb|Ab|Db|Gb|Cb|Dm|Gm|Cm|Fm|Bbm|Ebm|Abm)$/.test(normalizeKey(key));

/** Pitch classes of the project's key (natural minor for minor keys). */
export function scalePitchClasses(key: string): number[] {
  const normalized = normalizeKey(key);
  const minor = normalized.endsWith('m');
  const tonic = NAMES[normalized.replace(/m$/, '')] ?? 0;
  const steps = minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
  return steps.map((step) => (tonic + step) % 12);
}

const nearest = (pc: number, reference: number) => {
  const base = Math.floor(reference / 12) * 12 + pc;
  const options = [base - 12, base, base + 12].filter((m) => m >= 0 && m <= 127);
  // Ties go upward, so a tritone away is deterministic.
  return options.reduce((best, m) =>
    Math.abs(m - reference) < Math.abs(best - reference) ||
    (Math.abs(m - reference) === Math.abs(best - reference) && m > best)
      ? m
      : best,
  );
};

/**
 * Letter name -> pitch inside the key signature, in the octave nearest the
 * reference pitch. Typing F in G major gives F#, as the printed key implies.
 */
export function letterPitch(letter: string, key: string, reference: number): number {
  const natural = LETTERS[letter.toUpperCase()];
  if (natural === undefined) throw new Error(`未知音名：${letter}`);
  // A letter can only be altered in the key's own direction (F# in G, Bb in F,
  // E# in C#), never respelled as a neighbouring letter.
  const scale = scalePitchClasses(key);
  const altered = (natural + (isFlatKey(key) ? -1 : 1) + 12) % 12;
  const pc = scale.includes(natural) ? natural : scale.includes(altered) ? altered : natural;
  return nearest(pc, reference);
}

/** Move to the next scale degree up or down (Crescendo's Shift+arrow nudge is diatonic). */
export function diatonicStep(midi: number, key: string, direction: 1 | -1): number {
  const scale = scalePitchClasses(key);
  let next = midi;
  do next += direction;
  while (next >= 0 && next <= 127 && !scale.includes(((next % 12) + 12) % 12));
  return Math.max(0, Math.min(127, next));
}

export type Accidental = 'sharp' | 'flat' | 'natural' | 'double-sharp' | 'double-flat';
const ALTER = {
  sharp: 1,
  flat: -1,
  natural: 0,
  'double-sharp': 2,
  'double-flat': -2,
} as const satisfies Record<Accidental, number>;
const accidentalAtAlter = (alter: number) => (Object.keys(ALTER) as Accidental[]).find(value => ALTER[value] === alter) ?? 'key';

/**
 * Re-apply an accidental to the written letter of a pitch. The letter is the
 * key-signature spelling Coro already uses for engraving (flat keys spell
 * black keys as flats), so G# in C becomes G after "natural" and Gb after "flat".
 */
export function applyAccidental(midi: number, key: string, accidental: Accidental): number {
  const flatKey = isFlatKey(key);
  const pc = ((midi % 12) + 12) % 12;
  const naturals = Object.values(LETTERS);
  let letterPc = pc;
  if (!naturals.includes(pc)) letterPc = flatKey ? pc + 1 : pc - 1;
  const base = midi - pc + letterPc;
  return Math.max(0, Math.min(127, base + ALTER[accidental]));
}

export function noteAccidental(note?: NoteEvent): Accidental | 'key' {
  const pitch = note?.writtenPitch;
  if (!pitch?.explicit || writtenPitchMidi(pitch) !== note?.midi) return 'key';
  return accidentalAtAlter(pitch.alter);
}

const effectiveNoteKey = (project: ScoreProject, part: ScorePart, note: NoteEvent): string => {
  const signature = signatureAt(part, note.staff ?? part.staves?.[0]?.number ?? 1, note.start, 'key-signatures');
  return (signature && lookupSymbol(signature.tool)?.notation) ?? project.key;
};

/** Current wheel value. Existing scores may imply an accidental without having saved an explicit mark. */
export function selectedNoteAccidental(project: ScoreProject, selection?: Selection): Accidental | 'key' {
  if (!selection) return 'key';
  const part = project.parts.find(item => item.id === selection.partId);
  const note = part?.notes.find(item => item.id === selection.noteId);
  if (!part || !note || note.midi === null || part.role === 'percussion') return 'key';
  const key = effectiveNoteKey(project, part, note);
  const pitch = notePitchSpelling(note, key)!;
  return pitch.explicit || pitch.alter !== keyPitchAlter(key, pitch.step)
    ? accidentalAtAlter(pitch.alter)
    : 'key';
}

/** Change the accidental on the selected written letter and octave. */
export function setNoteAccidental(project: ScoreProject, selection: Selection, value: Accidental | 'key'): ScoreProject {
  const part = project.parts.find(item => item.id === selection.partId);
  const note = part?.notes.find(item => item.id === selection.noteId);
  if (!part || !note || note.midi === null || part.role === 'percussion') return project;
  const key = effectiveNoteKey(project, part, note);
  const spelling = notePitchSpelling(note, key)!;
  const alter = value === 'key' ? keyPitchAlter(key, spelling.step) : ALTER[value];
  const writtenPitch = { step: spelling.step, octave: spelling.octave, alter, ...(value === 'key' ? {} : { explicit: true }) };
  const midi = writtenPitchMidi(writtenPitch);
  if (midi < 0 || midi > 127) throw new Error('变音记号会超出 MIDI 音高范围。');
  if (midi === note.midi && noteAccidental(note) === value) return project;
  return editNote(project, selection, edited => {
    replaceNotePitch(edited, midi);
    edited.writtenPitch = writtenPitch;
    delete edited.confidence;
  })?.next ?? project;
}

const laneOf = (note: NoteEvent) => `${note.staff ?? 1}:${note.voice ?? '1'}`;

/** Next/previous attack in the same part, skipping simultaneous chord tones. */
export function neighbourNote(
  project: ScoreProject,
  selection: Selection,
  direction: 1 | -1,
): Selection | undefined {
  const part = project.parts.find((item) => item.id === selection.partId);
  const current = part?.notes.find((note) => note.id === selection.noteId);
  if (!part || !current) return undefined;
  const lane = laneOf(current);
  const sameLane = part.notes.filter((note) => laneOf(note) === lane);
  const pool = sameLane.length > 1 ? sameLane : part.notes;
  const candidates = pool
    .filter((note) => (direction > 0 ? note.start > current.start + EPS : note.start < current.start - EPS))
    .sort((a, b) => direction * (a.start - b.start) || (b.midi ?? -1) - (a.midi ?? -1));
  return candidates[0] ? { partId: part.id, noteId: candidates[0].id } : undefined;
}

/**
 * Move to the note in the part above/below at a time anchor (default: the
 * selected onset). Prefers a note attacking at the anchor, then one sounding
 * through it, then the nearest attack. Callers keep the anchor across repeated
 * vertical moves so down-then-up returns to the same note.
 */
export function crossPartNote(
  project: ScoreProject,
  selection: Selection,
  direction: 1 | -1,
  visiblePartIds?: string[],
  anchorBeat?: number,
): Selection | undefined {
  const parts = project.parts.filter((part) => !visiblePartIds || visiblePartIds.includes(part.id));
  const index = parts.findIndex((part) => part.id === selection.partId);
  const current = parts[index]?.notes.find((note) => note.id === selection.noteId);
  if (index < 0 || !current) return undefined;
  const beat = anchorBeat ?? current.start;
  const highest = (notes: NoteEvent[]) => [...notes].sort((a, b) => (b.midi ?? -1) - (a.midi ?? -1))[0];
  for (let i = index + direction; i >= 0 && i < parts.length; i += direction) {
    const notes = parts[i].notes;
    if (!notes.length) continue;
    const choice =
      highest(notes.filter((note) => Math.abs(note.start - beat) < EPS)) ??
      highest(notes.filter((note) => note.start < beat && note.start + note.duration > beat + EPS)) ??
      [...notes].sort((a, b) => Math.abs(a.start - beat) - Math.abs(b.start - beat))[0];
    return { partId: parts[i].id, noteId: choice.id };
  }
  return undefined;
}

export interface DurationChange {
  project: ScoreProject;
  /** Selection after a written rest becomes a saved event. */
  selection?: Selection;
  /** Following attacks in the same lane that the new length now overlaps. */
  overlaps: number;
}

function editNote(
  project: ScoreProject,
  selection: Selection,
  edit: (note: NoteEvent) => void,
): { next: ScoreProject; note: NoteEvent } | undefined {
  const partIndex = project.parts.findIndex(item => item.id === selection.partId);
  const current = project.parts[partIndex];
  const noteIndex = current?.notes.findIndex(item => item.id === selection.noteId);
  if (noteIndex === undefined || noteIndex < 0) return undefined;
  // Connection pruning can change other events in this part. Reuse untouched
  // parts and project metadata so a speculative edit does not copy every track.
  const part = { ...current, notes: current.notes.map(item => ({ ...item })) };
  const next = { ...project, parts: project.parts.slice() };
  next.parts[partIndex] = part;
  const note = part.notes[noteIndex];
  edit(note);
  const before = current.notes[noteIndex];
  markLeadAwareEdit(project, part.id, before, note,
    before.midi === note.midi && before.start === note.start && before.duration === note.duration);
  next.measures = Math.max(next.measures, Math.ceil((note.start + note.duration - EPS) / beatsPerBar(next)));
  if (next.measures > 2048) throw new Error('工程最多支持 2048 小节。');
  part.notes.sort((a, b) => a.start - b.start || (a.midi ?? 0) - (b.midi ?? 0));
  pruneNoteConnections(part.notes);
  next.updatedAt = new Date().toISOString();
  return { next, note };
}

const overlapCount = (project: ScoreProject, selection: Selection) => {
  const part = project.parts.find((item) => item.id === selection.partId)!;
  const note = part.notes.find((item) => item.id === selection.noteId)!;
  const end = note.start + note.duration;
  return part.notes.filter(
    (other) =>
      other.id !== note.id &&
      laneOf(other) === laneOf(note) &&
      other.start > note.start + EPS &&
      other.start < end - EPS,
  ).length;
};

const entryPitch = (clef: string) => clef === 'bass' ? 48 : clef === 'percussion' ? 36 : 60;

/**
 * Change written length in place. Like Crescendo, neighbours never move:
 * shortening leaves an implied rest; lengthening is allowed but reported,
 * so an OMR rhythm error is not silently pushed into later bars.
 */
export function setNoteDuration(
  project: ScoreProject,
  selection: Selection,
  duration: number,
): DurationChange {
  if (!(duration > 0)) throw new Error('时值必须大于 0。');
  const result = editNote(project, selection, (note) => {
    note.duration = roundWrittenBeat(duration);
    delete note.confidence;
  });
  if (!result) return { project, overlaps: 0 };
  return { project: result.next, overlaps: overlapCount(result.next, selection) };
}

/** Change the selected event's note/rest value in one edit, retaining its onset and lane. */
export function setNoteEntryValue(
  project: ScoreProject,
  selection: Selection,
  duration: number,
  rest: boolean,
  writtenRestPitch?: number,
): DurationChange {
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('时值必须大于 0。');
  const part = project.parts.find((item) => item.id === selection.partId);
  const note = part?.notes.find((item) => item.id === selection.noteId);
  if (!part) return { project, overlaps: 0 };
  const length = roundWrittenBeat(duration);
  if (!note && selection.writtenRest) {
    const { start, clef, staff, voice } = selection.writtenRest;
    const result = insertNote(project, part.id, {
      id: editId(),
      midi: rest ? null : writtenRestPitch ?? entryPitch(clef),
      start,
      duration: length,
      velocity: 0.75,
      origin: 'manual',
      ...(staff !== undefined ? { staff } : {}),
      ...(voice !== undefined ? { voice } : {}),
      // An inferred lower staff uses the pitch to keep an explicit rest in the same hand.
      ...(rest && clef === 'bass' && staff === undefined ? { restMidi: entryPitch(clef) } : {}),
    }, true);
    return { ...result, overlaps: overlapCount(result.project, result.selection) };
  }
  if (!note) return { project, overlaps: 0 };
  if (note.duration === length && (note.midi === null) === rest) return { project, overlaps: 0 };
  const result = editNote(project, selection, (edited) => {
    edited.duration = length;
    if (rest) replaceNotePitch(edited, null);
    else if (edited.midi === null) {
      const staff = part.staves?.find(item => item.number === (note.staff ?? part.staves?.[0]?.number));
      const clefMark = signatureAt(part, note.staff ?? staff?.number ?? 1, note.start, 'clefs');
      const clef = (clefMark && lookupSymbol(clefMark.tool)?.notation) ?? staff?.clef ?? part.clef;
      replaceNotePitch(edited, edited.restMidi ?? entryPitch(clef));
    }
    delete edited.confidence;
  });
  if (!result) return { project, overlaps: 0 };
  return { project: result.next, overlaps: overlapCount(result.next, selection) };
}

export function writtenDotCount(duration: number): DotCount {
  return writtenDurationValue(duration)?.dots ?? 0;
}

/** Set the number of augmentation dots, reusing the underlying plain written value. */
export function setNoteDots(project: ScoreProject, selection: Selection, count: DotCount): DurationChange {
  if (!Number.isInteger(count) || count < 0 || count > 3) throw new Error('附点数量必须在 0 到 3 之间。');
  const note = project.parts
    .find((item) => item.id === selection.partId)
    ?.notes.find((item) => item.id === selection.noteId) ?? selection.writtenRest;
  if (!note) return { project, overlaps: 0 };
  const value = writtenDurationValue(note.duration);
  if ((value?.dots ?? 0) === count) return { project, overlaps: 0 };
  const base = value?.base ?? writtenDurationBases.reduce((best, candidate) =>
    Math.abs(candidate[0] - note.duration) < Math.abs(best[0] - note.duration) ? candidate : best,
  )[0];
  const duration = base * dotMultiplier(count);
  return selection.writtenRest
    ? setNoteEntryValue(project, selection, duration, true)
    : setNoteDuration(project, selection, duration);
}

/** Toggle the single-dot shortcut from any currently selected number of dots. */
export function toggleDot(project: ScoreProject, selection: Selection): DurationChange {
  const note = project.parts
    .find((item) => item.id === selection.partId)
    ?.notes.find((item) => item.id === selection.noteId) ?? selection.writtenRest;
  return note ? setNoteDots(project, selection, writtenDotCount(note.duration) === 1 ? 0 : 1) : { project, overlaps: 0 };
}

/** Toggle a 3:2 triplet value (x2/3) on the written value. */
export function toggleTriplet(project: ScoreProject, selection: Selection): DurationChange {
  const note = project.parts
    .find((item) => item.id === selection.partId)
    ?.notes.find((item) => item.id === selection.noteId) ?? selection.writtenRest;
  if (!note) return { project, overlaps: 0 };
  const plain = [4, 2, 1, 0.5, 0.25, 0.125, 0.0625];
  const triplet = plain.find((value) => Math.abs((value * 2) / 3 - note.duration) < EPS);
  const duration = triplet ?? (note.duration * 2) / 3;
  return selection.writtenRest
    ? setNoteEntryValue(project, selection, duration, true)
    : setNoteDuration(project, selection, duration);
}

/** Replace pitch (or make a rest) while keeping onset, length, lyric and lane. */
export function setNotePitch(project: ScoreProject, selection: Selection, midi: number | null): ScoreProject {
  const result = editNote(project, selection, (note) => {
    replaceNotePitch(note, midi === null ? null : Math.max(0, Math.min(127, Math.round(midi))));
    delete note.confidence;
  });
  return result?.next ?? project;
}

/**
 * Append after the selected note (or at a beat) in the same staff/voice lane:
 * the step-entry caret. Returns the new selection so typing can continue.
 */
export function appendNote(
  project: ScoreProject,
  partId: string,
  start: number,
  duration: number,
  midi: number | null,
  lane?: Pick<NoteEvent, 'staff' | 'voice'>,
): { project: ScoreProject; selection: Selection } {
  return insertNote(project, partId, {
    id: editId(),
    midi: midi === null ? null : Math.max(0, Math.min(127, Math.round(midi))),
    start: round(Math.max(0, start)),
    duration: round(duration),
    velocity: 0.75,
    origin: 'manual',
    ...(lane?.staff !== undefined ? { staff: lane.staff } : {}),
    ...(lane?.voice !== undefined ? { voice: lane.voice } : {}),
  });
}

function insertNote(
  project: ScoreProject,
  partId: string,
  note: NoteEvent,
  preserveExistingOrder = false,
): { project: ScoreProject; selection: Selection } {
  const index = project.parts.findIndex((item) => item.id === partId);
  if (index < 0) throw new Error('请先选择一个声部。');
  const part = project.parts[index];
  const notes = [...part.notes];
  if (preserveExistingOrder) {
    const nextAttack = notes.findIndex(item => item.start > note.start);
    notes.splice(nextAttack < 0 ? notes.length : nextAttack, 0, note);
  } else {
    notes.push(note);
    notes.sort((a, b) => a.start - b.start || (a.midi ?? 0) - (b.midi ?? 0));
  }
  const next = { ...project, parts: project.parts.slice() };
  next.parts[index] = { ...part, notes };
  next.measures = Math.max(next.measures, Math.ceil((note.start + note.duration - EPS) / beatsPerBar(next)));
  if (next.measures > 2048) throw new Error('工程最多支持 2048 小节。');
  next.updatedAt = new Date().toISOString();
  return { project: next, selection: { partId, noteId: note.id } };
}

export interface LyricStep {
  project: ScoreProject;
  /** Next pitched note to receive a syllable; undefined at the end of the part. */
  next?: Selection;
}

/**
 * Commit one syllable and advance, as Crescendo's lyric tool does with
 * Space/Tab (next note) and '-' (hyphenated syllable, next note).
 */
export function commitLyric(
  project: ScoreProject,
  selection: Selection,
  text: string,
  direction: 1 | -1 = 1,
): LyricStep {
  const clean = text
    .replace(/[\r\n\t]/g, ' ')
    .trim()
    .slice(0, 80);
  const before = project.parts
    .find((item) => item.id === selection.partId)
    ?.notes.find((item) => item.id === selection.noteId);
  let next = project;
  if (before && (before.lyric ?? '') !== clean) {
    next = structuredClone(project);
    const note = next.parts
      .find((item) => item.id === selection.partId)!
      .notes.find((item) => item.id === selection.noteId)!;
    if (clean) note.lyric = clean;
    else delete note.lyric;
    delete note.lyricReading;
    markLeadAwareEdit(project, selection.partId, before, note, true);
    next.updatedAt = new Date().toISOString();
  }
  // Lyrics belong to sung attacks: skip rests and the lower tones of a chord.
  let cursor: Selection | undefined = selection;
  do cursor = neighbourNote(next, cursor, direction);
  while (
    cursor &&
    next.parts.find((item) => item.id === cursor!.partId)!.notes.find((item) => item.id === cursor!.noteId)!
      .midi === null
  );
  return { project: next, next: cursor };
}

export type ReviewKind = 'overlap' | 'low-confidence' | 'chord-unreadable' | OmrIssueKind;

export const reviewKindLabels: Record<ReviewKind, string> = {
  overlap: '声部内重叠',
  'low-confidence': '模型低置信',
  'measure-overfull': '小节超拍',
  'measure-underfull': '小节不满拍',
  'no-anchor': '原图无定位',
  'page-part-mismatch': '各页声部数不一致',
  'text-discarded': '文字未采用',
  'text-attached': '文字已贴附',
  'engine-warning': '识谱引擎提示',
  'chord-unreadable': '和弦无法识别',
};

export interface ReviewIssue {
  kind: ReviewKind;
  /** 'info' items are listed but skipped by [ ] unless explicitly filtered to. */
  severity: 'check' | 'info';
  /** Absent for findings that only have a location on a PDF page. */
  measure?: number;
  beat?: number;
  /** Present when the issue is tied to a Coro note (overlap, low confidence, OMR note ref). */
  partId?: string;
  noteId?: string;
  message: string;
  /** OMR page/box for source-image view. */
  page?: number;
  box?: OmrBox;
  sourceIndex?: number;
  evidence?: string;
}

/**
 * One proof-reading queue in score order: notes that start before the previous
 * note of the same staff/voice has ended (the usual footprint of a misread OMR
 * duration), uncalibrated low-confidence notes, and the OMR review issues
 * (measure overfull/underfull, missing anchors, text decisions, engine notices).
 */
export function reviewIssues(project: ScoreProject): ReviewIssue[] {
  const bar = beatsPerBar(project);
  const issues: Array<ReviewIssue & { start: number; order: number }> = [];
  project.parts.forEach((part, order) => {
    const lanes = new Map<string, NoteEvent[]>();
    for (const note of part.notes) {
      const lane = lanes.get(laneOf(note)) ?? [];
      lane.push(note);
      lanes.set(laneOf(note), lane);
    }
    for (const notes of lanes.values()) {
      const sorted = [...notes].sort((a, b) => a.start - b.start);
      let held: NoteEvent | undefined;
      for (const note of sorted) {
        if (held && note.start > held.start + EPS && note.start < held.start + held.duration - EPS)
          issues.push({
            partId: part.id,
            noteId: note.id,
            measure: Math.floor(note.start / bar) + 1,
            kind: 'overlap',
            severity: 'check',
            message: `前一音符尚未结束（重叠 ${+(held.start + held.duration - note.start).toFixed(3)} 拍）`,
            start: note.start,
            order,
          });
        if (!held || note.start + note.duration > held.start + held.duration) held = note;
      }
    }
    for (const note of part.notes)
      if (note.confidence !== undefined && note.confidence < 0.6)
        issues.push({
          partId: part.id,
          noteId: note.id,
          measure: Math.floor(note.start / bar) + 1,
          kind: 'low-confidence',
          severity: 'check',
          message: `模型低置信（${Math.round(note.confidence * 100)} 分，未校准）`,
          start: note.start,
          order,
        });
  });
  // Chord text that is not a chord (an OMR misread such as "B66") cannot be played; list it.
  for (const item of unreadableChords(project))
    issues.push({
      kind: 'chord-unreadable',
      severity: 'check',
      measure: item.measure,
      message: `和弦“${item.symbol}”无法识别，播放与编配时被忽略`,
      start: project.chords[item.index].start,
      order: -1,
    });
  const review = omrReviewOf(project);
  const anchors = new Map(review?.notes.map(anchor => [anchor.ref, anchor]));
  for (const [sourceIndex, item] of (review?.issues ?? []).entries()) {
    const anchor = item.noteRef ? anchors.get(item.noteRef) : undefined;
    const partIndex = item.partIndex ?? anchor?.partIndex;
    const part = partIndex === undefined ? undefined : project.parts[partIndex];
    const note = item.noteRef && part ? part.notes.find((candidate) => sourceRefOf(candidate) === item.noteRef) : undefined;
    const printed = item.measure ?? anchor?.measure;
    const mapped = note ? Math.floor(note.start / bar) + 1
      : printed === undefined ? undefined : scoreMeasureOf(project, partIndex ?? 0, printed);
    const measure = mapped !== undefined && mapped >= 1 && mapped <= project.measures ? mapped : undefined;
    issues.push({
      kind: item.kind,
      severity: item.severity === 'info' ? 'info' : 'check',
      measure,
      partId: part?.id,
      noteId: note?.id,
      message: item.message,
      page: item.page ?? anchor?.page,
      box: item.box,
      sourceIndex,
      evidence: item.evidence,
      start: note?.start ?? (measure === undefined ? Infinity : (measure - 1) * bar),
      order: partIndex ?? -1,
    });
  }
  const rank = (kind: ReviewKind) => (kind === 'overlap' ? 0 : kind === 'low-confidence' ? 2 : 1);
  return issues
    .sort((a, b) => a.start - b.start || a.order - b.order || rank(a.kind) - rank(b.kind))
    .map(({ start, order: _order, ...issue }) => ({ ...issue, beat: Number.isFinite(start) ? start : undefined }));
}

/**
 * Items [ ] walk through: the active filter, or by default every 'check' item
 * ('info' such as attached text is shown but not stepped through).
 */
type LocatedIssue = ReviewIssue & { measure: number };

function onScore(issue: ReviewIssue): issue is LocatedIssue {
  return issue.measure !== undefined;
}

export function navigableIssues(issues: ReviewIssue[], filter?: ReviewKind) {
  return issues.filter(onScore).filter(issue => filter ? issue.kind === filter : issue.severity === 'check');
}

export const sameIssue = (a: ReviewIssue, b: ReviewIssue) =>
  a.kind === b.kind && a.measure === b.measure && a.partId === b.partId && a.noteId === b.noteId &&
  a.sourceIndex === b.sourceIndex && a.beat === b.beat && a.message === b.message;

/**
 * Cycle to the next/previous issue. `current` is the issue last visited (so
 * measure-level items without a note can be stepped past); otherwise the
 * selected note, otherwise the playhead beat, anchors the search.
 */
export function nextIssue(
  project: ScoreProject,
  candidates: ReviewIssue[],
  selection: Selection | undefined,
  beat: number,
  direction: 1 | -1,
  current?: ReviewIssue,
): LocatedIssue | undefined {
  const issues = candidates.filter(onScore);
  if (!issues.length) return undefined;
  const bar = beatsPerBar(project);
  const startOf = (issue: LocatedIssue): number => {
    if (issue.beat !== undefined) return issue.beat;
    const note = issue.noteId
      ? project.parts.find((p) => p.id === issue.partId)?.notes.find((n) => n.id === issue.noteId)
      : undefined;
    return note ? note.start : (issue.measure - 1) * bar;
  };
  let currentIndex = current ? issues.findIndex((issue) => sameIssue(issue, current)) : -1;
  if (currentIndex < 0 && selection)
    currentIndex = issues.findIndex((issue) => issue.partId === selection.partId && issue.noteId === selection.noteId);
  if (currentIndex >= 0) return issues[(currentIndex + direction + issues.length) % issues.length];
  const ahead =
    direction > 0
      ? issues.find((issue) => startOf(issue) >= beat - EPS)
      : [...issues].reverse().find((issue) => startOf(issue) <= beat + EPS);
  return ahead ?? issues[direction > 0 ? 0 : issues.length - 1];
}
