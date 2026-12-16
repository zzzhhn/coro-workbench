import { beatsPerBar, newId, validateProject } from './music';
import { inspectArrangement } from './arrange';
import { applyFormCuts, type FormCut } from './arrangementForm';
import { projectMeasuredLeadPart } from './midiNotation';
import { planVocalBreaths } from './vocalBreathing';
import type { NoteEvent, ScorePart, ScoreProject } from './types';

const eps = 1e-6;
const sounding = (n: NoteEvent) => n.midi !== null && n.velocity > 0;
const crosses = (n: NoteEvent, a: number, b: number) =>
  sounding(n) && n.start < b - eps && n.start + n.duration > a + eps;
const semitoneClash = (a: number, b: number) => [1, 11].includes(Math.abs(a - b) % 12);
const activeNotes = (part: ScorePart) => part.notes.filter(sounding);
const MIDI_ATTACK_TOLERANCE = 1 / 240 + eps;

function writtenMidiLine(notes: NoteEvent[]): NoteEvent[] | undefined {
  const nearest = (beat: number, grid: number) => Math.round(beat * grid) / grid;
  const onGrid = (beat: number, grid: number) => Math.abs(beat - nearest(beat, grid)) < eps;
  const attacks = notes.map(({ start }) => {
    const straight = nearest(start, 16), triplet = nearest(start, 12);
    return Math.abs(start - straight) <= Math.abs(start - triplet) ? straight : triplet;
  });
  // An independent line can corroborate its attack clock even when adjacent
  // notes overlap because it came from a piano or an expressive MIDI gate.
  if (notes.some((note, i) => Math.abs(note.start - attacks[i]) > MIDI_ATTACK_TOLERANCE ||
    (i > 0 && attacks[i] <= attacks[i - 1] + eps))) return;

  // A raw note-off landing near a triplet grid is insufficient evidence. A
  // distinct attack in the beat must establish that rhythm before using it.
  const straight = attacks.map((start, i) => !attacks.slice(Math.max(0, i - 1), i + 2).some(beat =>
    Math.floor(beat + eps) === Math.floor(start + eps) && !onGrid(beat, 16)));
  const alreadyWritten = notes.every((note, i) => onGrid(note.duration, straight[i] ? 16 : 12));
  return notes.map((note, i) => {
    const start = attacks[i];
    if (alreadyWritten) return { ...note, start };
    const grid = straight[i] ? (note.duration < 0.125 ? 16 : 8) : 12;
    const gate = nearest(note.duration, grid);
    const maximumExtension = Math.min(note.duration * 0.15, 1 / 24);
    const writtenGate = gate > note.duration + maximumExtension
      ? Math.floor((note.duration + eps) * grid) / grid : gate;
    // Round supported written releases without filling the gap to the next
    // attack. Leave an extremely short, unresolved gate as source evidence.
    const duration = writtenGate <= eps ? note.duration : writtenGate;
    return { ...note, start, duration };
  });
}
interface Span {
  from: number;
  to: number;
  sung: boolean;
}
interface Gesture extends Span {
  source: string;
  carrier: string;
  attacks: number;
}
function spansOf(source: ScoreProject, lead: ScorePart): Span[] {
  const bar = beatsPerBar(source);
  const spans: Span[] = [];
  const notes = activeNotes(lead);
  for (let i = 0; i < source.measures; i++) {
    const from = i * bar,
      to = from + bar;
    const sung = notes.some((n) => crosses(n, from, to));
    const last = spans.at(-1);
    if (last && last.sung === sung) last.to = to;
    else spans.push({ from, to, sung });
  }
  return spans;
}

// A written staff/voice is stronger evidence than the top note of a mixed keyboard part.
export function backingLines(source: ScoreProject, lead: ScorePart) {
  const bar = beatsPerBar(source);
  return source.parts
    .filter((p) => p.id !== lead.id && !['percussion', 'bass'].includes(p.role))
    .flatMap((p) => {
      const written = source.source.kind === 'midi' ? projectMeasuredLeadPart(p, bar, bar * source.measures) : p;
      const groups = new Map<string, NoteEvent[]>();
      for (const [i, note] of p.notes.entries()) {
        if (!sounding(note)) continue;
        const start = written.notes[i].start;
        const n = start === note.start ? note : { ...note, start };
        const key = [n.staff ?? '', n.voice ?? ''].join('/');
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(n);
      }
      return [...groups.values()].map((notes) => {
        const attacks = new Map<number, NoteEvent>();
        for (const n of notes) {
          const t = Math.round(n.start * 192) / 192;
          if ((attacks.get(t)?.midi ?? -1) < n.midi!) attacks.set(t, n);
        }
        return {
          source: p.name,
          partId: p.id,
          clarity: attacks.size / notes.length,
          notes: [...attacks.values()].sort((a, b) => a.start - b.start),
        };
      });
    });
}

function replaceSpan(part: ScorePart, from: number, to: number, notes: NoteEvent[]) {
  const kept = part.notes.flatMap((n) => {
    if (n.start + n.duration <= from + eps || n.start >= to - eps) return [n];
    const pieces: NoteEvent[] = [];
    if (n.start < from - eps) pieces.push({ ...n, duration: from - n.start });
    if (n.start + n.duration > to + eps)
      pieces.push({ ...n, id: newId('resumed'), start: to, duration: n.start + n.duration - to });
    return pieces;
  });
  part.notes = kept.concat(notes).sort((a, b) => a.start - b.start);
}

function singLine(notes: NoteEvent[], from: number, to: number, range: number[]) {
  const center = (range[0] + range[1]) / 2;
  const placements = [-36, -24, -12, 0, 12, 24, 36].map((shift) => ({
    shift,
    cost: notes.reduce((cost, n) => {
      const pitch = n.midi! + shift;
      return cost + Math.abs(pitch - center) * 0.04 + Math.max(0, range[0] - pitch, pitch - range[1]) * 5;
    }, 0),
  }));
  const shift = placements.sort((a, b) => a.cost - b.cost)[0].shift;
  const events: NoteEvent[] = [];
  for (const note of notes) {
    const pitch = note.midi! + shift;
    if (pitch < range[0] || pitch > range[1]) continue;
    const start = Math.max(from, note.start);
    const duration = Math.min(to, note.start + note.duration) - start;
    if (duration <= eps) continue;
    const last = events.at(-1);
    // A real repeated attack remains an attack. Only shorten an overlapping
    // tail to make the selected line monophonic for its new singer.
    if (last) last.duration = Math.min(last.duration, start - last.start);
    events.push({
      id: newId('backing-line'),
      start,
      duration,
      midi: pitch,
      origin: 'arranged',
      lyric: !last || start - last.start - last.duration > 0.5 ? 'Doo' : 'oo',
      velocity: Math.min(0.82, Math.max(0.48, note.velocity)),
      ...(note.articulation ? { articulation: note.articulation } : {}),
    });
  }
  return events;
}

/** Source-driven writing candidate. With no independent musical material, keep the current draft. */
export function writeInstrumentalLines(source: ScoreProject, previous: ScoreProject) {
  const meta = previous.arrangement;
  if (!meta || meta.options.preset !== 'solo-satb' || meta.options.transpose || meta.locks?.length)
    throw Error('此实验需要一份同调、未锁段的 Solo + SATB 草稿。');
  const lead = source.parts.find((p) => p.id === meta.options.leadPartId);
  if (!lead) throw Error('找不到源谱主旋律。');
  if (source.measures !== previous.measures || source.tempo !== previous.tempo ||
      source.timeSignature.some((value, i) => value !== previous.timeSignature[i]))
    throw Error('源谱与试听草稿的小节、拍号或速度不一致。');
  const project = structuredClone(previous);
  project.id = newId('arrangement');
  project.arrangement!.revision = (meta.revision ?? 0) + 1;
  const upper = project.parts.slice(1, 4),
    lines = backingLines(source, lead),
    bar = beatsPerBar(source);
  const gestures: Gesture[] = [];
  let skippedUnmeasuredLine = false;
  const solo = activeNotes(lead);
  for (const span of spansOf(source, lead)) {
    // Check instrumental answers during sung phrases locally; sustained instrumental statements stay intact.
    const window = span.sung ? bar * 2 : span.to - span.from;
    for (let from = span.from; from < span.to; from += window) {
      const to = Math.min(span.to, from + window);
      const localLead = solo.filter((n) => crosses(n, from, to));
      const choices = lines
        .map((line) => {
          const ns = line.notes.filter((n) => n.start >= from - eps && n.start < to - eps);
          const motion = new Set(ns.map((n) => n.midi)).size;
          const independent = ns.filter(
            (n) => !localLead.some((l) => Math.abs(l.start - n.start) < 0.11),
          ).length;
          return {
            line,
            ns,
            motion,
            independent,
            score: line.clarity * Math.sqrt(ns.length) * Math.min(4, motion),
          };
        })
        .filter(
          (c) =>
            c.ns.length >= 3 &&
            c.motion >= 2 &&
            (!span.sung || (c.line.clarity >= 0.82 && c.independent >= c.ns.length * 0.65)),
        )
        .sort((a, b) => b.score - a.score);
      const [choice] = choices.flatMap(({ line, ns }) => {
        const written = source.source.kind === 'midi' ? writtenMidiLine(ns) : ns;
        return written ? [{ line, ns: written }] : [];
      });
      if (!choice) {
        if (choices.length) skippedUnmeasuredLine = true;
        continue;
      }
      const { line, ns } = choice;
      // Keep at most one answering line under singing. Occupied, dense vocal passages retain the draft.
      if (span.sung && localLead.length / (to - from) > 1.25) continue;
      const carrier = span.sung ? upper[1] : upper[0];
      const range = span.sung ? [55, 67] : [60, 76];
      const notes = singLine(ns, from, to, range).filter((n) => {
        if (!span.sung) return true;
        // Protect the sustained sung pitch and surrounding voices from a new semitone rub.
        return ![...localLead, ...upper.filter((p) => p !== carrier).flatMap((p) => p.notes)].some(
          (l) =>
            crosses(l, n.start, n.start + n.duration) &&
            (semitoneClash(l.midi!, n.midi!) ||
              (upper[0].notes.includes(l) && n.midi! > l.midi!) ||
              (upper[2].notes.includes(l) && n.midi! < l.midi!)),
        );
      });
      if (notes.length < 3 || notes.length < ns.length * 0.28) continue;
      replaceSpan(carrier, from, to, notes);
      if (!span.sung) {
        // One featured line, an inner sustained harmonic guide and the existing bass.
        replaceSpan(upper[1], from, to, []);
        const guide: NoteEvent[] = [];
        for (const chord of project.chords.filter((c) => c.start < to && c.start + c.duration > from)) {
          const start = Math.max(from, chord.start, notes[0].start);
          const end = Math.min(to, chord.start + chord.duration);
          if (end <= start + eps) continue;
          const choices = chord.pitches
            .flatMap((p) => [p - 24, p - 12, p, p + 12])
            .filter(
              (p) =>
                p >= 50 &&
                p <= 60 &&
                !notes.some((n) => crosses(n, start, end) && (p >= n.midi! || semitoneClash(n.midi!, p))),
            );
          if (!choices.length) continue;
          const last = guide.at(-1),
            target = last?.midi ?? 55;
          const pitch = choices.sort((a, b) => Math.abs(a - target) - Math.abs(b - target))[0];
          if (last && last.midi === pitch && Math.abs(last.start + last.duration - start) < eps)
            last.duration = end - last.start;
          else
            guide.push({
              id: newId('guide'),
              start,
              duration: end - start,
              midi: pitch,
              origin: 'arranged',
              velocity: 0.49,
              lyric: 'Hmm',
            });
        }
        replaceSpan(upper[2], from, to, guide);
      }
      gestures.push({
        from,
        to,
        sung: span.sung,
        carrier: carrier.id,
        source: line.source,
        attacks: notes.length,
      });
    }
  }
  for (const p of upper.filter((p) =>
    gestures.some((g) => g.carrier === p.id || (!g.sung && p === upper[2])),
  )) {
    p.notes = planVocalBreaths(p.notes, source.tempo, bar, 10, () => newId('breath'), 0.2).notes;
  }
  project.arrangement!.report = inspectArrangement(project);
  project.arrangement!.report.changes.push(
    '伴奏独立动机候选；有可用的原谱声线时交给歌手，合唱配平与换气待听评。',
  );
  if (skippedUnmeasuredLine)
    project.arrangement!.report.changes.push('MIDI 伴奏未能确认书面起止的位置保留原编配。');
  const errors = validateProject(project);
  if (errors.length) throw Error(errors.join('；'));
  return { project, gestures };
}

/** Shorten a rest only with a source-supported repetition. Keep the entrance and cadence on both sides. */
export function condenseInstrumentalRepeats(source: ScoreProject, arrangement: ScoreProject) {
  const options = arrangement.arrangement?.options;
  const lead = source.parts.find((p) => p.id === options?.leadPartId);
  if (!lead || !options || arrangement.arrangement?.locks?.length)
    throw Error('需要选定主旋律并保留已认可版本。');
  const bar = beatsPerBar(source);
  const backing = source.parts.filter((p) => p !== lead && p.role !== 'percussion');
  const cells = Array.from({ length: source.measures }, () => new Set<string>());
  for (const [partIndex, part] of backing.entries())
    for (const n of activeNotes(part)) {
      const tick = Math.round(n.start * 12),
        index = Math.floor(tick / (bar * 12));
      cells[index]?.add([partIndex, tick - index * bar * 12, n.midi! % 12].join('/'));
    }
  function similarity(first: number, second: number, bars: number) {
    let score = 0;
    for (let i = 0; i < bars; i++) {
      const left = cells[first + i],
        right = cells[second + i];
      const both = [...left].filter((k) => right.has(k)).length;
      score += both / Math.max(1, left.size + right.size - both);
    }
    return score / bars;
  }
  const cuts: FormCut[] = [];
  const overview = spansOf(source, lead);
  if (activeNotes(lead).length) {
    const starts = source.parts.flatMap((p) => activeNotes(p).map((n) => n.start));
    const first = Math.floor(starts.reduce((a, b) => Math.min(a, b), Infinity) / bar);
    if (first > 0) cuts.push({ start: 0, end: first * bar });
  }
  const previous: Span[] = [];
  for (const s of overview.filter((x) => !x.sung && x.to < source.measures * bar)) {
    const first = Math.max(s.from / bar, cuts[0]?.start === 0 ? cuts[0].end / bar : 0);
    const end = s.to / bar,
      length = end - first;
    if (length >= 6) {
      const matches: Array<{ start: number; bars: number; agreement: number }> = [];
      // A returning instrumental passage can establish its identity quickly and keep its closing cadence.
      for (const p of previous) {
        if ((p.to - p.from) / bar < length) continue;
        for (let pos = p.from / bar; pos + length <= p.to / bar; pos++) {
          const agreement = similarity(pos, first, length);
          if (agreement >= 0.7) matches.push({ start: first + 1, bars: Math.floor(length / 2), agreement });
        }
      }
      // A repeated block within one introduction: remove its interior, retaining the phrase boundaries.
      for (let bars = 2; bars * 2 <= length; bars++)
        for (let pos = first; pos + 2 * bars <= end; pos++) {
          const agreement = similarity(pos, pos + bars, bars);
          if (agreement >= 0.72) matches.push({ start: pos + 1, bars, agreement });
        }
      const best = matches.sort((a, b) => b.bars - a.bars || b.agreement - a.agreement)[0];
      if (best) cuts.push({ start: best.start * bar, end: (best.start + best.bars) * bar });
    }
    previous.push(s);
  }
  const result = applyFormCuts(arrangement, cuts, { leadPartId: arrangement.parts[0].id });
  if (cuts.length) {
    result.project.id = newId('arrangement');
    const meta = structuredClone(arrangement.arrangement!);
    meta.revision = (meta.revision ?? 0) + 1;
    if (meta.plan)
      meta.plan.sections = meta.plan.sections.flatMap((section) => {
        const start = (section.startBar - 1) * bar,
          end = start + section.bars * bar;
        const portions = result.segments
          .map((s) => ({ s, a: Math.max(s.sourceStart, start), b: Math.min(s.sourceEnd, end) }))
          .filter((x) => x.a < x.b);
        if (!portions.length) return [];
        const head = portions[0];
        return [
          {
            ...section,
            startBar: 1 + (head.a - head.s.sourceStart + head.s.targetStart) / bar,
            bars: portions.reduce((n, x) => n + x.b - x.a, 0) / bar,
          },
        ];
      });
    result.project.arrangement = meta;
    meta.report = inspectArrangement(result.project);
    meta.report.changes.push('精简完整空白小节与重复伴奏；Solo 的音高、时值、字头保留，时间按原谱小节映射。');
  }
  const errors = validateProject(result.project);
  if (errors.length) throw Error(errors.join('；'));
  return result;
}
