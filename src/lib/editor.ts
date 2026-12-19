import type { NoteEvent, ScorePart, ScoreProject, WrittenRest } from './types';
import { beatsPerBar, transposeChordSymbol, transposeKey } from './music';
import { shiftLayout } from './layout';
import { insertFormBars } from './arrangementForm';
import { copyNoteAssociations, copyPedalSpans, copyStaffSymbols, pruneNoteConnections } from './editAssociations';
import { roundWrittenBeat } from './writtenDuration';
import { gracePitch } from './graceNotes';
import { markLeadAwareEdit } from './leadEventIdentity';
import { canSpeak } from './vocalDelivery';

export interface Selection {
  partId: string;
  noteId: string;
  writtenRest?: WrittenRest;
}
export const editId = () => crypto.randomUUID();

export function replaceNotePitch(note: NoteEvent, midi: number | null): void {
  if (midi !== note.midi) delete note.vocalDelivery;
  if (midi !== null && (note.midi ?? note.restMidi) !== midi) delete note.writtenPitch;
  if ((note.midi === null) !== (midi === null)) {
    delete note.articulation;
    delete note.ornament;
    delete note.graceBefore;
    delete note.arpeggio;
    delete note.arpeggioDirection;
    delete note.arpeggioNumber;
    delete note.arpeggioAttackDuration;
    delete note.arpeggioOffset;
  }
  if (midi === null) {
    if (note.midi !== null) note.restMidi = note.midi;
  } else {
    delete note.restMidi;
  }
  note.midi = midi;
}

const safeBeat = (value: number, minimum: number) =>
  Number.isFinite(value) ? Math.max(minimum, roundWrittenBeat(value)) : minimum;

function checkLength(project: ScoreProject): void {
  if (project.measures > 2048) throw new Error('工程最多支持 2048 小节。请缩短音符位置或时值。');
}

/** Edit a phrase atomically so undo and ties work across the whole selection. */
export function setVocalDelivery(project: ScoreProject, targets: Selection[],
  delivery: NoteEvent['vocalDelivery']): ScoreProject {
  const next = structuredClone(project);
  const ids = new Set(targets.map(t => t.noteId));
  const part = next.parts.find(p => p.id === targets[0]?.partId);
  if (!part || part.role === 'percussion' || targets.some(t => t.partId !== part.id)) return project;
  let changed = false;
  for (const note of part.notes) {
    if (!ids.has(note.id) || note.midi === null || note.vocalDelivery === delivery) continue;
    if (delivery && !canSpeak(note)) throw Error('选段含装饰音或琶音，请先分开选择。');
    const before = { ...note };
    if (delivery) note.vocalDelivery = delivery;
    else delete note.vocalDelivery;
    markLeadAwareEdit(project, part.id, before, note, true);
    changed = true;
  }
  if (!changed) return project;
  pruneNoteConnections(part.notes);
  next.updatedAt = new Date().toISOString();
  return next;
}

export function modifyNote(
  project: ScoreProject,
  selection: Selection,
  patch: Partial<NoteEvent>,
): ScoreProject {
  const next = structuredClone(project);
  const part = next.parts.find((p) => p.id === selection.partId);
  const note = part?.notes.find((n) => n.id === selection.noteId);
  if (!note) return project;
  const before = { ...note };
  const { midi, ...fields } = patch;
  Object.assign(note, fields);
  if ('lyric' in fields && fields.lyric !== before.lyric && !('lyricReading' in fields)) delete note.lyricReading;
  if (patch.midi !== undefined || patch.start !== undefined || patch.duration !== undefined)
    delete note.confidence;
  if (midi !== undefined)
    replaceNotePitch(note, midi === null ? null : Math.max(0, Math.min(127, Number.isFinite(midi) ? Math.round(midi) : 60)));
  if (patch.start !== undefined) note.start = safeBeat(note.start, 0);
  if (patch.duration !== undefined) note.duration = safeBeat(note.duration, 1 / 960);
  markLeadAwareEdit(project, selection.partId, before, note,
    before.midi === note.midi && before.start === note.start && before.duration === note.duration);
  const total = next.measures * beatsPerBar(next);
  if (note.start + note.duration > total)
    next.measures = Math.ceil((note.start + note.duration) / beatsPerBar(next));
  checkLength(next);
  part!.notes.sort((a, b) => a.start - b.start || (a.midi ?? 0) - (b.midi ?? 0));
  pruneNoteConnections(part!.notes);
  next.updatedAt = new Date().toISOString();
  return next;
}

export function insertNote(
  project: ScoreProject,
  partId: string,
  start: number,
  duration: number,
  midi: number | null,
): { project: ScoreProject; selection: Selection } {
  const next = structuredClone(project);
  const part = next.parts.find((p) => p.id === partId);
  if (!part) throw new Error('请先选择一个声部。');
  const note: NoteEvent = {
    id: editId(),
    midi: midi === null ? null : Math.max(0, Math.min(127, Number.isFinite(midi) ? Math.round(midi) : 60)),
    start: safeBeat(start, 0),
    duration: safeBeat(duration, 1 / 960),
    velocity: 0.75,
    origin: 'manual',
  };
  part.notes.push(note);
  part.notes.sort((a, b) => a.start - b.start);
  next.measures = Math.max(next.measures, Math.ceil((note.start + note.duration) / beatsPerBar(next)));
  checkLength(next);
  next.updatedAt = new Date().toISOString();
  return { project: next, selection: { partId, noteId: note.id } };
}

export function deleteNote(project: ScoreProject, selection: Selection): ScoreProject {
  const next = structuredClone(project);
  const part = next.parts.find((p) => p.id === selection.partId);
  if (part) {
    part.notes = part.notes.filter((n) => n.id !== selection.noteId);
    pruneNoteConnections(part.notes);
  }
  next.updatedAt = new Date().toISOString();
  return next;
}

export function transposeProject(project: ScoreProject, semitones: number): ScoreProject {
  if (!Number.isInteger(semitones) || Math.abs(semitones) > 24) throw new Error('移调范围为正负 24 个半音。');
  const next = structuredClone(project);
  for (const part of next.parts)
    if (part.role !== 'percussion') {
      for (const note of part.notes) {
        if (note.graceBefore?.some(g=>gracePitch(g,note.midi)+semitones<0 || gracePitch(g,note.midi)+semitones>127))
          throw new Error('移调会让倚音超出 MIDI 音高范围。原乐谱未改变。');
        if (note.midi === null && semitones && note.graceBefore) {
          // No pitched host for these grace heads to follow.
          note.graceBefore=note.graceBefore.map(({writtenPitch:_spelling,...g})=>({...g,midi:g.midi+semitones}));
        }
        if (note.midi !== null) {
          if (note.midi + semitones < 0 || note.midi + semitones > 127)
            throw new Error('移调会超出 MIDI 音高范围。原乐谱未改变。');
          replaceNotePitch(note, note.midi + semitones);
        }
      }
    }
  next.key = transposeKey(next.key, semitones);
  for (const chord of next.chords) {
    chord.pitches = chord.pitches.map((n) => {
      if (n + semitones < 0 || n + semitones > 127)
        throw new Error('移调会让和弦超出 MIDI 音高范围。原乐谱未改变。');
      return n + semitones;
    });
    chord.symbol = transposeChordSymbol(chord.symbol, semitones);
  }
  next.updatedAt = new Date().toISOString();
  return next;
}

export function duplicateMeasure(project: ScoreProject, measure: number): ScoreProject {
  if (!Number.isInteger(measure) || measure < 1 || measure > project.measures)
    throw new Error('请选择工程中的有效小节。');
  const next = structuredClone(project);
  const length = beatsPerBar(project);
  const start = (measure - 1) * length;
  const end = measure * length;
  // Cut sustained events at the insertion point; duplicate the intersecting material,
  // including notes that entered this measure on a tie from the previous measure.
  for (const part of next.parts) {
    const result: NoteEvent[] = [];
    for (const note of part.notes) {
      const finish = note.start + note.duration;
      if (note.start >= end) result.push({ ...note, start: note.start + length });
      else if (finish > end) {
        result.push({ ...note, duration: end - note.start });
        const tail = { ...note, id: editId(), start: end + length, duration: finish - end, lyric: undefined };
        delete tail.slurTo;
        delete tail.sourceTuplet;
        result.push(tail);
      } else result.push(note);
    }
    result.push(...copyNoteAssociations(part.notes.filter(note => note.start < end && note.start + note.duration > start), note => {
      const clippedStart = Math.max(note.start, start);
      return { ...structuredClone(note), id: editId(), start: clippedStart + length,
        duration: Math.min(note.start + note.duration, end) - clippedStart,
        lyric: note.start < start ? undefined : note.lyric };
    }));
    part.notes = result.sort((a, b) => a.start - b.start);
    pruneNoteConnections(part.notes);
    if (part.symbols) part.symbols = [
      ...copyStaffSymbols(part.symbols, 0, end, 0)!,
      ...copyStaffSymbols(part.symbols, start, end, length)!,
      ...copyStaffSymbols(part.symbols, end, Infinity, length)!,
    ].sort((a, b) => a.beat - b.beat);
    for (const key of ['pedals', 'pedalSustain'] as const)
      if (part[key]) part[key] = [
        ...copyPedalSpans(part[key], 0, end, 0)!,
        ...copyPedalSpans(part[key], start, end, length)!,
        ...copyPedalSpans(part[key], end, Infinity, length)!,
      ].sort((a, b) => a.start - b.start);
  }
  const chords: ScoreProject['chords'] = [];
  for (const chord of next.chords) {
    const finish = chord.start + chord.duration;
    if (chord.start >= end) chords.push({ ...chord, start: chord.start + length });
    else if (finish > end) {
      chords.push({ ...chord, duration: end - chord.start });
      chords.push({ ...chord, start: end + length, duration: finish - end });
    } else chords.push(chord);
    if (chord.start < end && finish > start) {
      const clippedStart = Math.max(chord.start, start);
      chords.push({ ...chord, start: clippedStart + length, duration: Math.min(finish, end) - clippedStart });
    }
  }
  next.chords = chords.sort((a, b) => a.start - b.start);
  insertFormBars(next, measure + 1, 1, measure);
  next.measures++;
  checkLength(next);
  if (next.originalAudio)
    next.source.warnings = [
      ...next.source.warnings,
      '插入小节后，乐谱时间线与原音频不再逐拍对应；原音频保持不变。',
    ];
  next.updatedAt = new Date().toISOString();
  return shiftLayout(next, { at: measure + 1, inserted: 1 });
}

export function changePart(project: ScoreProject, partId: string, patch: Partial<ScorePart>): ScoreProject {
  return {
    ...project,
    parts: project.parts.map((part) =>
      part.id === partId
        ? { ...part, ...patch, ...(patch.role ? { roleSource: 'manual' as const } : {}) }
        : part,
    ),
    updatedAt: new Date().toISOString(),
  };
}
