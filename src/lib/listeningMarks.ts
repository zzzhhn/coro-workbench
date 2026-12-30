import { beatsPerBar } from './music';
import { isBaritone, sectionOf } from './sectionUnison';
import { sourceMeasureNumbers } from './arrangementForm';
import { scoreClock } from './scoreClock';
import { writtenVoice } from './sungGrid';
import { assetDigest } from './projectBundle';
import type { ScorePart, ScoreProject } from './types';

export const listeningKeys = { S: '女高', A: '女低', T: '男高', M: '男中', B: '男低', O: '主唱', V: 'VP' } as const;
export type ListeningKey = keyof typeof listeningKeys;
export const sections = Object.keys(listeningKeys) as ListeningKey[];

export function listeningSection(part: ScorePart): ListeningKey | undefined {
  if (part.role === 'lead') return 'O';
  if (part.role === 'percussion') return 'V';
  if (part.role === 'bass') return 'B';
  if (isBaritone(part)) return 'M';
  const group = sectionOf(part)?.group;
  if (group && Object.hasOwn(listeningKeys, group)) return group as ListeningKey;
}

export interface ListeningPoint {
  section: ListeningKey;
  partIds: string[];
  noteId?: string;
  beat: number; // exact zero-based score position in quarters
  bar: number;
  beatInBar: number; // one-based written beat
  sourceBar: number | null;
  referenceBar: number | null;
  sourceSeconds: number | null;
  scoreSeconds: number;
  from: number;
  to: number;
  audible: string[];
  playing: boolean;
  tempo: number;
  memo: string;
}

export interface ListeningChange {
  id: string;
  created: number;
  updated: number;
  point: ListeningPoint | null; // deletion, including during offline use
}
export type ListeningMark = ListeningChange & { point: ListeningPoint };

function sheet(p: ScoreProject) {
  return JSON.stringify([
    p.id,
    p.timeSignature,
    p.tempo,
    p.measures,
    p.key,
    sourceMeasureNumbers(p),
    p.parts.map(({ id, name, role, notes, symbols }) => [id, name, role, notes, symbols]),
  ]);
}

/** Fader, solo and mute edits replace the project without changing the notes.
 * An edited pitch, changed lyric or cut, in contrast, needs its own journal. */
export function sameListeningScore(p: ScoreProject, initial?: ScoreProject) {
  return !!initial && (p === initial || (p.id === initial.id && sheet(p) === sheet(initial)));
}

/** Audition imports randomize project IDs. Use their verified pack digest;
 * personal/edited scores get a separate identity, independent of faders. */
export async function listeningKey(p: ScoreProject, pack?: string) {
  if (pack) return pack;
  return assetDigest(new TextEncoder().encode(sheet(p)));
}

export function listeningTimeline(
  p: ScoreProject,
  source: ScoreProject,
  origin?: number,
  through = source.measures,
) {
  const clock = scoreClock(p);
  const length = beatsPerBar(p),
    end = p.measures * length;
  const unit = 4 / p.timeSignature[1];
  const mapping = sourceMeasureNumbers(p);
  const recording = source.originalAudio;
  const sections = new Map(p.parts.map((part) => [part.id, listeningSection(part)]));
  function locate(time: number) {
    // A downbeat can return just below the barline after seconds → beats,
    // particularly across two recording maps stored in microseconds. Resolve
    // that rounding before consulting the map on either side of a cut.
    const pulse = Math.round(time / unit) * unit;
    const exact = Math.abs(clock.seconds(time) - clock.seconds(pulse)) <= 0.000002 ? pulse : time;
    const beat = Math.min(end - 1e-6, Math.max(0, exact));
    const index = Math.floor(beat / length);
    const local = beat - index * length;
    const mapped = mapping[index];
    const sourceBar = mapped && mapped > 0 && mapped <= source.measures ? mapped : null;
    const sameMeter = source.timeSignature.join() === p.timeSignature.join();
    const sourceSeconds =
      recording && sourceBar && sameMeter && sourceBar <= (recording.alignedThroughBar ?? Infinity)
        ? (recording.offsetSeconds ?? 0) +
          (((sourceBar - 1) * length + local) * 60) / (recording.tempo ?? source.tempo)
        : null;
    return {
      beat,
      bar: index + 1,
      beatInBar: 1 + local / unit,
      sourceBar,
      referenceBar:
        origin && sameMeter && sourceBar && sourceBar >= origin && sourceBar <= through
          ? sourceBar - origin + 1
          : null,
      sourceSeconds:
        sourceSeconds !== null && sourceSeconds >= 0 && sourceSeconds < (recording?.duration ?? Infinity)
          ? sourceSeconds
          : null,
      scoreSeconds: clock.seconds(beat),
      from: Math.max(0, beat - 2 * unit),
      to: Math.min(end, beat + 2 * unit),
    };
  }
  function point(
    section: ListeningKey,
    beat: number,
    playing: boolean,
    mix: ScorePart[],
    target?: { partId: string; noteId?: string },
  ): ListeningPoint | undefined {
    const partIds = p.parts
      .filter((v) => sections.get(v.id) === section && (!target || target.partId === v.id))
      .map((v) => v.id);
    if (!partIds.length) return;
    const solo = mix.some((v) => v.solo);
    const audible = mix.filter((v) => (!solo || v.solo) && !v.muted && v.volume > 0).map((v) => v.id);
    return {
      ...locate(beat),
      section,
      partIds,
      noteId: target?.noteId,
      playing,
      audible,
      tempo: p.tempo,
      memo: '',
    };
  }
  return { locate, point, length, end, unit, clock, sections };
}

export function listeningExport(project: ScoreProject, score: string, marks: ListeningMark[]) {
  return {
    version: 1,
    score,
    title: project.title,
    timeSignature: project.timeSignature,
    measures: project.measures,
    units: {
      beat: 'quarter notes from 0',
      bar: 'score measure from 1',
      beatInBar: 'written beat from 1',
      sourceBar: 'source measure from 1',
      referenceBar: 'comparison measure from 1',
      from: 'quarter notes (inclusive)',
      to: 'quarter notes (exclusive)',
    },
    parts: project.parts.map(({ id, name, role }) => ({ id, name, role })),
    marks: [...marks]
      .sort((a, b) => a.point.beat - b.point.beat || a.created - b.created)
      .map((mark) => ({ ...mark, context: contextNotes(project, mark.point) })),
  };
}

/** Keep silent windows too: a missing entrance has no note ID to select. */
export function contextNotes(project: ScoreProject, point: ListeningPoint) {
  return project.parts
    .filter((part) => point.partIds.includes(part.id))
    .map((part) => ({
      part: part.id,
      name: part.shortName,
      notes: writtenVoice(project, part).notes
        .filter((n) => n.start < point.to && n.start + n.duration > point.from)
        .map((n) => ({
          id: n.id,
          midi: n.midi,
          start: n.start,
          duration: n.duration,
          active:
            n.midi !== null && n.velocity > 0 && n.start <= point.beat && point.beat < n.start + n.duration,
          spoken: n.vocalDelivery === 'spoken',
          origin: n.origin,
          sourceRef: n.sourceRef,
          task: n.vocalTask,
        })),
    }));
}

/** Merge by event, not by section or bar. Two keys at one instant are two observations. */
export function mergeListening(old: ListeningChange[], incoming: ListeningChange[]) {
  const table = new Map(old.map((m) => [m.id, m]));
  for (const entry of incoming) {
    const prev = table.get(entry.id);
    if (!prev || entry.updated > prev.updated || (entry.updated === prev.updated && !entry.point))
      table.set(entry.id, entry);
  }
  return [...table.values()].sort((a, b) => b.created - a.created || b.id.localeCompare(a.id));
}
