// Insert and delete whole measures across the score.
//
// Crescendo: Edit > 插入小节 / 添加栏 (⌘B append) and deleting selected bars
// (B/C-level evidence: menus and help page). Independent implementation over
// Coro's beat-based ScoreProject: every part, chord and pedal moves together
// so the score stays aligned.
import type { ChordEvent, NoteEvent, ScoreProject } from './types';
import { beatsPerBar } from './music';
import { editId } from './editor';
import { shiftLayout } from './layout';
import { insertFormBars, sourceMeasureNumbers } from './arrangementForm';
import { pruneNoteConnections } from './editAssociations';

const EPS = 1e-6;
const round = (beat: number) => Math.round(beat * 960) / 960;

export interface MeasureChange {
  project: ScoreProject;
  warnings: string[];
}

function audioWarning(project: ScoreProject, warnings: string[]) {
  if (project.originalAudio) warnings.push('增删小节后，乐谱时间线与原音频不再逐拍对应；原音频保持不变。');
}

/** Re-barring keeps absolute beats. A lock protects every new bar touched by its notes. */
export function changeMeter(project: ScoreProject, timeSignature: ScoreProject['timeSignature']): ScoreProject {
  project = { ...project, meterDisplay: undefined };
  const oldBar = beatsPerBar(project);
  const newBar = beatsPerBar({ timeSignature });
  if (oldBar === newBar) return { ...project, timeSignature };
  const measures = Math.max(1, Math.ceil(project.measures * oldBar / newBar));
  if (measures > 2048) throw new Error('改用这个拍号后，工程将超过 2048 小节。');
  const next = { ...project, timeSignature, measures,
    layout: project.layout && { ...project.layout, systemBreaks: [], pageBreaks: [] } };
  if (project.arrangement) {
    const meta = { ...project.arrangement };
    // The old printed bar numbers no longer identify whole bars on this grid.
    if (meta.measureMap) meta.measureMap = [];
    if (meta.locks) {
      const locks: typeof meta.locks = [];
      for (const lock of meta.locks) {
        const first = Math.floor((lock.first - 1) * oldBar / newBar) + 1;
        const last = Math.ceil(lock.last * oldBar / newBar);
        const prior = locks.at(-1);
        if (prior && first <= prior.last) prior.last = Math.max(prior.last, last);
        else locks.push({ first, last });
      }
      meta.locks = locks;
    }
    next.arrangement = meta;
  }
  return next;
}

/** Insert `count` empty bars before `bar` (1-based; bar = measures + 1 appends). */
export function insertMeasures(project: ScoreProject, bar: number, count = 1): MeasureChange {
  if (!Number.isInteger(bar) || bar < 1 || bar > project.measures + 1) throw new Error('插入位置无效。');
  if (!Number.isInteger(count) || count < 1) throw new Error('插入的小节数无效。');
  if (project.measures + count > 2048) throw new Error('工程最多支持 2048 小节。');
  const length = count * beatsPerBar(project);
  const at = (bar - 1) * beatsPerBar(project);
  const next = structuredClone(project);
  let split = 0;
  for (const part of next.parts) {
    const notes: NoteEvent[] = [];
    for (const note of part.notes) {
      const end = note.start + note.duration;
      if (note.start >= at - EPS) notes.push({ ...note, start: note.start + length });
      else if (end > at + EPS) {
        // A note held across the insertion point: keep the attack, continue after the new bars.
        split++;
        notes.push({ ...note, duration: at - note.start });
        // The tail keeps the sourceRef: it is the same printed note, so a click on it in the
        // source panel still finds the original bar.
        const tail: NoteEvent = {
          ...note,
          id: editId(),
          start: at + length,
          duration: end - at,
        };
        delete tail.lyric;
        delete tail.slurTo;
        delete tail.sourceTuplet;
        notes.push(tail);
      } else notes.push(note);
    }
    part.notes = notes;
    pruneNoteConnections(part.notes);
    if (part.symbols) part.symbols = part.symbols.map(m => ({ ...m,
      beat: m.beat >= at ? m.beat + length : m.beat,
      ...(m.endBeat !== undefined ? {endBeat: m.endBeat > at ? m.endBeat + length : m.endBeat} : {}) }));
    for (const key of ['pedals', 'pedalSustain'] as const)
      part[key] = part[key]?.map((span) => ({
        start: span.start >= at - EPS ? round(span.start + length) : span.start,
        end: span.end > at + EPS ? round(span.end + length) : span.end,
      }));
  }
  next.chords = next.chords.flatMap((chord): ChordEvent[] => {
    const end = chord.start + chord.duration;
    if (chord.start >= at - EPS) return [{ ...chord, start: chord.start + length }];
    if (end > at + EPS)
      return [
        { ...chord, duration: at - chord.start },
        { ...chord, start: at + length, duration: end - at },
      ];
    return [chord];
  });
  insertFormBars(next, bar, count);
  next.measures += count;
  next.updatedAt = new Date().toISOString();
  const shifted = shiftLayout(next, { at: bar, inserted: count });
  const warnings: string[] = [];
  if (split) warnings.push(`${split} 个跨插入点的长音被分成两段，新小节为空。`);
  audioWarning(project, warnings);
  return { project: shifted, warnings };
}

/**
 * Delete bars [startBar, endBar] in every part. Contents of those bars are
 * removed; a note held into them from earlier is cut at the deletion point;
 * everything after moves earlier. A note starting inside the cut is removed
 * with its bar. A held tail that reaches surviving locked measures is kept.
 */
export function deleteMeasures(project: ScoreProject, startBar: number, endBar = startBar): MeasureChange {
  if (
    !Number.isInteger(startBar) ||
    !Number.isInteger(endBar) ||
    startBar < 1 ||
    endBar < startBar ||
    endBar > project.measures
  )
    throw new Error('请选择工程中的有效小节。');
  const count = endBar - startBar + 1;
  if (count >= project.measures) throw new Error('不能删除全部小节；至少保留一个小节。');
  const bar = beatsPerBar(project);
  const from = (startBar - 1) * bar;
  const to = endBar * bar;
  const length = to - from;
  const next = structuredClone(project);
  // A note crossing the cut and ending beyond this beat reaches a surviving lock.
  const nextLock = next.arrangement?.locks?.find(lock => lock.last > endBar);
  const lockedTailStart = nextLock ? Math.max(to, (nextLock.first - 1) * bar) : Infinity;
  let removed = 0;
  let ringing = 0;
  let cut = 0;
  let keptTails = 0;
  for (const part of next.parts) {
    const notes: NoteEvent[] = [];
    for (const note of part.notes) {
      const end = note.start + note.duration;
      if (note.start >= to - EPS) notes.push({ ...note, start: Math.max(0, note.start - length) });
      else if (end > lockedTailStart + EPS) {
        keptTails++;
        if (note.start >= from - EPS) {
          const tail = { ...note, start: from, duration: end - to };
          delete tail.lyric;
          notes.push(tail);
        } else notes.push({ ...note, duration: note.duration - length });
      } else if (note.start >= from - EPS) {
        removed++;
        if (end > to + EPS) ringing++;
      } else if (end > from + EPS) {
        cut++;
        notes.push({ ...note, duration: from - note.start });
      } else notes.push(note);
    }
    part.notes = notes;
    pruneNoteConnections(part.notes);
    if (part.symbols) part.symbols = part.symbols.flatMap(m => {
      const clip = (beat: number) => beat < from ? beat : beat >= to ? beat - length : from;
      const beat = clip(m.beat);
      if (m.endBeat === undefined) return m.beat >= from && m.beat < to ? [] : [{ ...m, beat }];
      const endBeat = clip(m.endBeat);
      return endBeat > beat ? [{ ...m, beat, endBeat }] : [];
    });
    for (const key of ['pedals', 'pedalSustain'] as const)
      part[key] = part[key]?.flatMap((span) => {
        const clip = (beat: number) => (beat <= from ? beat : beat >= to ? beat - length : from);
        const start = round(clip(span.start));
        const end = round(clip(span.end));
        return end > start + EPS ? [{ start, end }] : [];
      });
  }
  next.chords = next.chords.flatMap((chord): ChordEvent[] => {
    const end = chord.start + chord.duration;
    if (chord.start >= to - EPS) return [{ ...chord, start: Math.max(0, chord.start - length) }];
    if (end > lockedTailStart + EPS) {
      if (chord.start >= from - EPS) return [{ ...chord, start: from, duration: end - to }];
      return [{ ...chord, duration: chord.duration - length }];
    }
    if (chord.start >= from - EPS) return [];
    if (end > from + EPS) return [{ ...chord, duration: from - chord.start }];
    return [chord];
  });
  // Map both ends of a half-open measure range, collapsing the removed bars.
  const mapped = (position: number) => position - Math.min(count, Math.max(0, position - startBar));
  if (next.arrangement?.locks) {
    next.arrangement.locks = next.arrangement.locks.flatMap(lock => {
      const first = mapped(lock.first);
      const last = mapped(lock.last + 1) - 1;
      return first <= last ? [{ first, last }] : [];
    });
  }
  if (next.arrangement?.measureMap) {
    const map = sourceMeasureNumbers(next);
    map.splice(startBar - 1, count);
    next.arrangement.measureMap = map;
  }
  const shiftSections = <T extends { startBar: number; bars: number }>(sections: T[]) =>
    sections.flatMap(section => {
      const first = mapped(section.startBar);
      const bars = mapped(section.startBar + section.bars) - first;
      return bars ? [{ ...section, startBar: first, bars }] : [];
    });
  if (next.source.arrangementSections) next.source.arrangementSections = shiftSections(next.source.arrangementSections);
  if (next.arrangement?.plan) next.arrangement.plan.sections = shiftSections(next.arrangement.plan.sections);
  next.measures -= count;
  next.updatedAt = new Date().toISOString();
  const shifted = shiftLayout(next, { from: startBar, to: endBar });
  const warnings: string[] = [];
  if (removed) warnings.push(`删除了 ${removed} 个音符/休止。`);
  if (ringing) warnings.push(`其中 ${ringing} 个从被删小节延续到后面的长音一并删除。`);
  if (cut) warnings.push(`${cut} 个延入被删小节的长音在删除处截短。`);
  if (keptTails) warnings.push(`${keptTails} 个跨越被删小节的长音保留了延入锁定小节的部分。`);
  audioWarning(project, warnings);
  return { project: shifted, warnings };
}
