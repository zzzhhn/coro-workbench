import { arrangeForVoices, inspectArrangement } from './arrange';
import { sourceMeasureNumbers } from './arrangementForm';
import { beatsPerBar, newId, validateProject } from './music';
import type { ArrangementOptions, MeasureLock, NoteEvent, ScoreProject } from './types';

interface Interval { start: number; end: number }
interface Alignment extends Interval { offset: number }

function union(intervals: Interval[]): Interval[] {
  const merged: Interval[] = [];
  for (const interval of intervals.sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && interval.start <= last.end) last.end = Math.max(last.end, interval.end);
    else merged.push({ ...interval });
  }
  return merged;
}

/** Keep complete accepted events, including an attack or release outside the
 * barline. Newly generated notes may only sound in the remaining time. */
function restoreEvents<T extends {start: number; duration: number}>(old: T[], generated: T[], ranges: Interval[],
  prepare?: (event: T, kept: T[]) => T) {
  const kept = old.filter(n => ranges.some(r => n.start < r.end && n.start + n.duration > r.start));
  const reserved = union([...ranges, ...kept.map(n => ({ start: n.start, end: n.start + n.duration }))]);
  const result = structuredClone(kept);
  for (const n of generated) {
    let from = n.start;
    const end = from + n.duration;
    const append = (to: number) => {
      if (to <= from + 1e-8) return;
      const event = { ...n, start: from, duration: from === n.start && to === end ? n.duration : to - from };
      result.push(prepare ? prepare(event, kept) : event);
    };
    for (const r of reserved) {
      if (r.end <= from) continue;
      if (r.start >= end) break;
      append(r.start);
      from = Math.max(from, r.end);
      if (from >= end) break;
    }
    append(end);
  }
  return result.sort((a, b) => a.start - b.start);
}

function restoreNotes(old: NoteEvent[], generated: NoteEvent[], ranges: Interval[]) {
  let ids: Set<string> | undefined;
  return restoreEvents(old, generated, ranges, (event, kept) => {
    ids ??= new Set(kept.map(n => n.id));
    if (ids.has(event.id)) event.id = newId('note');
    ids.add(event.id);
    return event;
  });
}

function musicalContent(project: ScoreProject) {
  return JSON.stringify(project.parts.map(p => [
    p.id, p.program, p.clef, p.notes.map(({ id: _id, ...event }) => event),
  ]));
}

/** Align only measures that refer to the same written source measure. */
function align(from: ScoreProject, to: ScoreProject): Alignment[] {
  const left = sourceMeasureNumbers(from), right = sourceMeasureNumbers(to);
  const bar = beatsPerBar(from);
  const target = new Map(right.flatMap((measure, i) => measure === null ? [] : [[measure, i] as const]));
  if (left.length === right.length && left.every((measure, i) => measure === right[i])) {
    return [{ start: 0, end: left.length * bar, offset: 0 }];
  }
  const result: Alignment[] = [];
  left.forEach((measure, i) => {
    const index = measure === null ? undefined : target.get(measure);
    if (index === undefined) return;
    const start = i * bar, end = start + bar, offset = (index - i) * bar;
    const last = result.at(-1);
    if (last && last.offset === offset && last.end === start) last.end = end;
    else result.push({ start, end, offset });
  });
  return result;
}

function projectEvents<T extends { start: number; duration: number }>(events: T[], alignment: Alignment[]): T[] {
  return events.flatMap(event => alignment.flatMap(({ start, end, offset }, i) => {
    const from = Math.max(start, event.start);
    const to = Math.min(end, event.start + event.duration);
    if (to <= from + 1e-8) return [];
    const complete = from === event.start && to === event.start + event.duration;
    const result = { ...event, start: from + offset, duration: complete ? event.duration : to - from };
    if (!complete && 'id' in result) {
      result.id = `${result.id}-mapped-${i}`;
      if (from > event.start && 'lyric' in result) delete result.lyric;
    }
    return [result];
  }));
}

function lockedEvents<T extends { start: number; duration: number }>(events: T[], ranges: Interval[]) {
  return events.filter(event => ranges.some(range => event.start < range.end && event.start + event.duration > range.start));
}

function projectRanges(ranges: Interval[], alignment: Alignment[]) {
  return projectEvents(ranges.map(({ start, end }) => ({ start, duration: end - start })), alignment)
    .map(({ start, duration }) => ({ start, end: start + duration }));
}

export function generateArrangementVersion(source: ScoreProject, options: ArrangementOptions, current?: ScoreProject, other?: ScoreProject) {
  const previous = current?.arrangement;
  const locks: MeasureLock[] = previous?.locks ?? [];
  const bar = beatsPerBar(source);
  const ranges = locks.map(lock => ({ start: (lock.first - 1) * bar, end: lock.last * bar }));
  const toSource = current && locks.length ? align(current, source) : undefined;
  const accepted = toSource && current ? lockedEvents([...current.chords, ...current.parts.flatMap(part =>
    part.notes.filter(note => note.midi !== null))], ranges) : [];
  const reserved = toSource ? projectRanges(union([...ranges, ...accepted.map(event =>
    ({ start: event.start, end: event.start + event.duration }))]), toSource) : [];
  const next = arrangeForVoices(source, options, toSource
    ? { protectedSpans: reserved, priorMap: previous?.options.sourceInterludes === 'compact' ? previous.measureMap : undefined }
    : undefined);
  const meta = next.arrangement!;
  if (current && previous && locks.length) {
    if (current.key !== next.key || current.tempo !== next.tempo ||
        String(current.timeSignature) !== String(next.timeSignature) || previous.options.preset !== options.preset ||
        previous.options.transpose !== options.transpose || previous.options.leadPartId !== meta.options.leadPartId ||
        next.parts.length !== current.parts.length || next.parts.some(p => !current.parts.some(old => old.id === p.id)) ||
        (!previous.measureMap && current.measures !== source.measures))
      throw new Error('原谱的调、速度、小节或声部已改变。请先解除段落锁定，再用新设置编配。');
    const alignment = align(current, next);
    const mappedRanges = projectRanges(ranges, alignment);
    const covered = mappedRanges.reduce((sum, range) => sum + range.end - range.start, 0);
    if (Math.abs(covered - ranges.reduce((sum, range) => sum + range.end - range.start, 0)) > 1e-6)
      throw new Error('锁定小节包含与原谱无对应的手动小节。此锁定内容无法在重新编配后对齐。');
    const transfer = <T extends { start: number; duration: number }>(events: T[]) =>
      projectEvents(lockedEvents(events, ranges), alignment);
    next.chords = restoreEvents(transfer(current.chords), next.chords, mappedRanges);
    for (const part of next.parts) {
      const old = current.parts.find(p => p.id === part.id)!;
      part.notes = restoreNotes(transfer(old.notes), part.notes, mappedRanges);
    }
    meta.locks = mappedRanges.map(({ start, end }) => ({ first: Math.round(start / bar) + 1, last: Math.round(end / bar) }));
    const report = inspectArrangement(next);
    meta.report = { ...report, changes: meta.report.changes };
  }
  const identical = !!current && musicalContent(next) === musicalContent(current) &&
    next.tempo === current.tempo && next.key === current.key && next.measures === current.measures &&
    JSON.stringify(next.arrangement?.measureMap) === JSON.stringify(previous?.measureMap) &&
    String(next.timeSignature) === String(current.timeSignature) && JSON.stringify(next.chords) === JSON.stringify(current.chords);
  meta.revision = identical ? previous?.revision ?? 1 : 1 + Math.max(current ? previous?.revision ?? 1 : 0, other?.arrangement?.revision ?? 0);
  if (identical && current) next.id = current.id;
  const errors = validateProject(next);
  if (errors.length) throw new Error(errors.join('；'));
  return { project: next, identical };
}
