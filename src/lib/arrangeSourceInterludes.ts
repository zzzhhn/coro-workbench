import { inspectArrangement } from './arrange';
import { applyFormCuts, mapArrangementBeat, proposeInterludeCuts, remapFormSections, type FormCut } from './arrangementForm';
import { backingLines } from './instrumentalWriting';
import { beatsPerBar } from './music';
import type { NoteEvent, ScorePart, ScoreProject } from './types';
import { MIN_BREATH_SECONDS } from './vocalBreathing';

const EPS = 1e-6;
const endOf = (note: NoteEvent) => note.start + note.duration;
const sounded = (note: NoteEvent) => note.midi !== null && note.velocity > 0;
const covers = (note: NoteEvent, from: number, to: number) =>
  sounded(note) && note.start < to - EPS && endOf(note) > from + EPS;
const intersects = (a: FormCut, b: FormCut) => a.start < b.end - EPS && a.end > b.start + EPS;
const pc = (midi: number) => ((midi % 12) + 12) % 12;

type WritingLine = ReturnType<typeof backingLines>[number] & { keyboard: boolean; lowStaff: boolean };
const nearestClass = (a: number, b: number) => Math.min(pc(a - b), pc(b - a));

function independentPitches(line: WritingLine, from: number, to: number, minimum: number) {
  return line.notes.filter(note => note.start >= from - EPS && note.start < to - EPS &&
    Math.min(to, endOf(note)) - note.start >= minimum - EPS);
}

/** The line is sung on an open vowel. Other singers sustain the original harmonic floor. */
function vocalLine(
  lines: WritingLine[], project: ScoreProject, soprano: ScorePart, choir: ScorePart[],
  sourceFrom: number, from: number, until: number, minimum: number, prior: number | undefined, pickup?: number,
) {
  const offset = from - sourceFrom;
  const start = sourceFrom;
  const end = until - offset;
  const range = soprano.range ?? [60, 77];
  const transpose = project.arrangement!.options.transpose;
  const lower = choir.flatMap(part => part.notes.filter(note => covers(note, from, until)));
  const chords = project.chords.filter(chord => chord.start < until && chord.start + chord.duration > from).reverse();
  const candidates = lines.filter(line => !line.lowStaff).map(line => {
    const notes = independentPitches(line, start, end, minimum);
    const motion = new Set(notes.map(note => pc(note.midi!))).size;
    return { line, notes, strength: (line.keyboard ? 0 : 4) + line.clarity * 3 + motion };
  }).filter(({ notes }) => new Set(notes.map(note => pc(note.midi!))).size >= 2)
    .sort((a, b) => b.strength - a.strength);
  const bar = beatsPerBar(project);
  const density = Math.ceil((until - from) / Math.max(minimum, bar / 4));
  for (const { notes } of candidates) {
    const verse: NoteEvent[] = [];
    for (const [index, note] of notes.entries()) {
      if (verse.length >= density) break;
      const attack = note.start + offset;
      const release = Math.min(until, endOf(note) + offset, (notes[index + 1]?.start ?? Infinity) + offset);
      const last = verse.at(-1);
      if (release - attack < minimum - EPS || (last && attack - last.start < bar / 6 - EPS)) continue;
      const harmony = lower.filter(n => covers(n, attack, release));
      const chord = chords.find(c => c.start <= attack + EPS && c.start + c.duration > attack + EPS);
      const target = last?.midi ?? prior ?? (range[0] + range[1]) / 2;
      const tone = pc(note.midi! + transpose);
      const pitch = Array.from({ length: range[1] - range[0] + 1 }, (_, i) => range[0] + i)
        .filter(midi => pc(midi) === tone && (!last || Math.abs(midi - target) <= 7)
          && harmony.every(n => midi >= n.midi! && ![1, 11].includes(pc(midi - n.midi!)))
          && (harmony.length > 0 || chord?.pitches.some(p => pc(p) === tone)))
        .sort((a, b) => {
          const resolutionCost = (midi: number) =>
            pickup === undefined || release < until - bar * 0.4 ? 0
              : nearestClass(midi, pickup) * 0.35;
          return Math.abs(a - target) + resolutionCost(a) - Math.abs(b - target) - resolutionCost(b);
        })[0];
      if (pitch === undefined) continue;
      verse.push({
        id: `interlude-${soprano.id}-${note.id}`, start: attack, duration: release - attack, midi: pitch,
        velocity: 0.68, origin: 'arranged', lyric: !last || attack - endOf(last) >= minimum ? 'Doo' : undefined,
        ...(note.sourceRef ? { sourceRef: note.sourceRef } : {}),
      });
    }
    if (new Set(verse.map(note => note.midi)).size >= 2) return verse;
  }
  return [];
}

function replaceWindow(part: ScorePart, start: number, end: number, line: NoteEvent[]) {
  part.notes = part.notes.flatMap(note => {
    if (!intersects({ start: note.start, end: endOf(note) }, { start, end })) return [note];
    const a = note.start < start - EPS ? [{ ...note, duration: start - note.start }] : [];
    const b = endOf(note) > end + EPS
      ? [{ ...note, id: `${note.id}-resume-${end}`, start: end, duration: endOf(note) - end, lyric: undefined }] : [];
    return [...a, ...b];
  }).concat(line).sort((a, b) => a.start - b.start);
}

function settleBeforePickup(carrier: ScorePart, lower: ScorePart[], release: number, minimum: number, bar: number, pickup: number) {
  const recent = carrier.notes.filter(note => covers(note, release - bar / 2, release)).at(-1);
  if (recent && nearestClass(recent.midi!, pickup) <= 2) return;
  const harmony = lower.flatMap(part => part.notes.filter(note => covers(note, release - minimum, release)));
  const floor = harmony.filter(note => endOf(note) >= release - EPS);
  const from = Math.max(release - bar / 2, ...floor.map(note => note.start));
  if (!floor.length || release - from < minimum - EPS) return;
  const range = carrier.range ?? [60, 77];
  const target = recent?.midi ?? (range[0] + range[1]) / 2;
  const options = Array.from({ length: range[1] - range[0] + 1 }, (_, i) => range[0] + i)
    .filter(midi => nearestClass(midi, pickup) <= 2 && Math.abs(midi - target) <= 7 &&
      floor.some(note => pc(midi) === pc(note.midi!)) &&
      harmony.every(note => midi >= note.midi! && ![1, 11].includes(pc(midi - note.midi!))))
    .sort((a, b) => nearestClass(a, pickup) - nearestClass(b, pickup) || Math.abs(a - target) - Math.abs(b - target));
  if (!options.length) return;
  replaceWindow(carrier, from, release, [{
    id: `interlude-landing-${release}`, start: from, duration: release - from, midi: options[0],
    velocity: 0.57, origin: 'arranged', lyric: 'Oo',
  }]);
}

export interface InterludeContext {
  protectedSpans?: FormCut[];
  priorMap?: Array<number | null>;
}

/** An opt-in form and writing pass for source-based arrangements. */
export function compactSourceInterludes(source: ScoreProject, draft: ScoreProject, context?: InterludeContext): ScoreProject {
  const meta = draft.arrangement!;
  if (meta.options.sourceInterludes !== 'compact' ||
    (meta.options.engine !== 'source-chant' && meta.options.engine !== 'open-chant')) return draft;
  const solo = draft.parts.find(part => part.id === 'solo');
  const sourceLead = source.parts.find(part => part.id === meta.options.leadPartId);
  const soprano = draft.parts.find(part => part.id === 'voice-s');
  if (!solo || !soprano || !sourceLead) return draft;
  const bar = beatsPerBar(draft);
  const minimum = Math.max(0.42 * draft.tempo / 60, bar / 10);
  const lines = backingLines(source, sourceLead).map(line => {
    const part = source.parts.find(p => p.id === line.partId)!;
    const keyboard = part.program >= 0 && part.program <= 7;
    const staff = line.notes[0]?.staff;
    const lowStaff = keyboard && (part.staves?.find(spec => spec.number === staff)?.clef === 'bass' || (staff ?? 1) > 1);
    return { ...line, keyboard, lowStaff };
  });
  if (!lines.length) return draft;
  const protectedSpans = [...(context?.protectedSpans ?? []),
    ...draft.parts.filter(part => part.role === 'lead' && part !== solo)
      .flatMap(part => part.notes.filter(sounded).map(note => ({ start: note.start, end: endOf(note) }))),
    ...source.parts.filter(part => part !== sourceLead).flatMap(part => part.notes
      .filter(note => sounded(note) && (part.role === 'lead' || !!note.lyric?.trim()))
      .map(note => ({ start: note.start, end: endOf(note) })))];
  const retainedBars = Math.max(3, Math.min(5, Math.round((14 * draft.tempo) / (bar * 60))));
  const map = context?.priorMap;
  const priorMap = map?.every((measure): measure is number => measure !== null) ? map : undefined;
  const previousCuts = new Map<number, number>();
  for (let i = 1; priorMap && i < priorMap.length; i++) {
    if (priorMap[i] > priorMap[i - 1] + 1) previousCuts.set(priorMap[i - 1] * bar, (priorMap[i] - 1) * bar);
  }
  const proposals = proposeInterludeCuts(draft, {
    leadPartId: solo.id, minimumSilentBars: Math.max(6, retainedBars + 2), retainedBars, protectedSpans,
    cutCost(cut, span) {
      const pickup = solo.notes.find(note => sounded(note) && note.start >= span.start);
      if (!pickup || (pickup.start - span.start) * 60 / draft.tempo < 15 ||
        sourceLead.notes.some(note => covers(note, cut.start, cut.end))) return Infinity;
      let populated = 0;
      let lostHook = 0;
      for (let from = span.start; from < Math.min(span.end, Math.floor(pickup.start / bar) * bar); from += bar) {
        const to = from + bar;
        if (lines.some(line => line.notes.some(note => covers(note, from, to)))) populated++;
        if (from < cut.start || from >= cut.end) continue;
        // Keep a singable line from a dedicated instrument ahead of short
        // arpeggio notes. Sustained unison alone does not constitute a hook.
        for (const line of lines.filter(line => !line.keyboard && line.clarity >= 0.72)) {
          const pitches = independentPitches(line, from, to, minimum);
          const motion = new Set(pitches.map(note => pc(note.midi!))).size;
          // Count a hook-bearing bar once, even when several instruments
          // double it. A fast run shouldn't outweigh several severed voices.
          if (motion >= 2) {
            lostHook += 12;
            break;
          }
        }
      }
      if (populated * 2 < (Math.floor(pickup.start / bar) * bar - span.start) / bar) return Infinity;
      // Keep an existing compact comparison's joins when regenerating with
      // locks, as long as that seam is still valid on the current source.
      return lostHook - (previousCuts.get(cut.start) === cut.end ? 10_000 : 0);
    },
  });
  if (!proposals.length) return draft;
  const cuts = proposals.map(proposal => proposal.cut);
  const { project, segments } = applyFormCuts(draft, cuts, { leadPartId: solo.id, protectedSpans });
  const result = structuredClone(meta);
  result.measureMap = segments.flatMap(segment => Array.from({ length: (segment.sourceEnd - segment.sourceStart) / bar },
    (_, index) => 1 + segment.sourceStart / bar + index));
  if (result.plan) result.plan.sections = remapFormSections(result.plan.sections, segments, bar);
  project.arrangement = result;
  project.source.warnings = [...draft.source.warnings];

  const carrier = project.parts.find(part => part.id === soprano.id)!;
  const backing = project.parts.filter(part => part.role !== 'lead');
  const lower = backing.filter(part => part !== carrier && part.role !== 'percussion');
  const breath = Math.max(MIN_BREATH_SECONDS * project.tempo / 60, bar / 8);
  // Leave a notatable release before a pickup, including in compound meter.
  const grid = Math.min(0.25, 2 / project.timeSignature[1]);
  let sungBars = 0;
  for (const gap of proposals) {
    const entry = solo.notes.find(note => sounded(note) && note.start >= gap.start)!;
    const targetStart = mapArrangementBeat(draft, project, gap.start);
    const pickup = mapArrangementBeat(draft, project, entry.start);
    const release = Math.floor((pickup - breath + EPS) / grid) * grid;
    const boundary = { start: release, end: pickup };
    const clearAtReturn = !protectedSpans.some(span => intersects(span,
      { start: entry.start - (pickup - release + bar / 2), end: entry.start }));
    if (clearAtReturn)
      for (const part of backing) replaceWindow(part, boundary.start, boundary.end, []);
    const approaching = (beat: number) => pickup - beat <= bar * 1.5 + EPS ? entry.midi! : undefined;
    for (let at = targetStart; at < release - EPS; at += bar) {
      const raw = (result.measureMap[Math.round(at / bar)]! - 1) * bar;
      const until = Math.min(at + bar, release);
      if (protectedSpans.some(span => intersects(span, { start: raw, end: raw + (until - at) }))) continue;
      const prior = carrier.notes.filter(note => sounded(note) && note.start < at - EPS).at(-1)?.midi ?? undefined;
      const line = vocalLine(lines, project, carrier, lower, raw, at, until, minimum, prior, approaching(at));
      if (!line.length) continue;
      replaceWindow(carrier, at, until, line);
      sungBars++;
    }
    if (clearAtReturn) settleBeforePickup(carrier, lower, release, minimum, bar, entry.midi!);
  }
  const cutsText = cuts.map(cut => `${1 + cut.start / bar}–${cut.end / bar}`).join('、');
  const changes = [...meta.report.changes, `间奏缩短 ${draft.measures - project.measures} 小节（原谱第 ${cutsText} 小节），主唱弱起前留出换气。`,
    ...(sungBars ? [`从伴奏选取可唱旋律，交给女高音领唱 ${sungBars} 小节，其他声部保留原和声支撑。`] : [])];
  const report = inspectArrangement(project);
  result.report = { ...report, changes };
  return project;
}
