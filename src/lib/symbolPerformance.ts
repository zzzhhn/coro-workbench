import type { NoteEvent, ScorePart, StaffSymbol } from './types';

const EPS = 1e-6;
const LEVELS: Record<string, number> = { ppp: .3, pp: .4, p: .52, mp: .67, mf: .8, f: .93, ff: 1, fff: 1.12, sfz: 1.12, sf: 1.06, fz: 1.06, fp: .98, rf: 1.03 };
const ACCENTS = new Set(['sfz', 'sf', 'fz', 'rf', 'fp']);
type Dynamic = { time: number; level: number; native: boolean; priority: number };
type Curve = { start: number; end: number; from: number; to: number };
type Event = { beat: number; priority: number; mark?: StaffSymbol; note?: NoteEvent; octaveEnd?: number; index?: number };

function curveAt(curves: Curve[], time: number): number {
  let lo = 0, hi = curves.length;
  while (lo < hi) {
    const middle = (lo + hi) >>> 1;
    if (curves[middle].start <= time + EPS) lo = middle + 1;
    else hi = middle;
  }
  const curve = curves[lo - 1];
  if (!curve) return 1;
  const fraction = curve.end > curve.start ? Math.min(1, Math.max(0, (time - curve.start) / (curve.end - curve.start))) : 1;
  return curve.from + (curve.to - curve.from) * fraction;
}

/** Sample expression at each attack. Source dynamics and native symbols share
 * a clock; one-shot accents never replace the persistent dynamic underneath. */
export function symbolPerformance(part: ScorePart, notes: NoteEvent[]): NoteEvent[] {
  const expressive = (part.symbols ?? []).filter(m => m.tool.startsWith('dynamic-') || m.tool.startsWith('octave-')
    || m.tool === 'crescendo' || m.tool === 'diminuendo');
  if (!expressive.length) return notes;
  const events = new Map<number, Event[]>();
  const add = (staff: number, event: Event) => {
    const list = events.get(staff) ?? [];
    list.push(event);
    events.set(staff, list);
  };
  for (const [index, mark] of expressive.entries()) {
    add(mark.staff, { beat: mark.beat, priority: mark.tool.startsWith('dynamic-') ? 2 : 3, mark, index });
    if (mark.tool.startsWith('octave-') && mark.endBeat !== undefined)
      add(mark.staff, { beat: mark.endBeat, priority: -1, octaveEnd: index });
  }
  for (const note of part.notes)
    if (note.dynamic && events.has(note.staff ?? 1))
      add(note.staff ?? 1, { beat: note.start, priority: note.dynamicScope === 'voice' ? 1 : 0, note });
  const byStaff = new Map<number, Array<{ note: NoteEvent; index: number }>>();
  notes.forEach((note, index) => {
    const staff = note.staff ?? 1;
    if (note.midi === null || !events.has(staff)) return;
    const list = byStaff.get(staff) ?? [];
    list.push({ note, index });
    byStaff.set(staff, list);
  });
  const output = [...notes];
  for (const [staff, sortedNotes] of byStaff) {
    const timeline = events.get(staff)!.sort((a, b) => a.beat - b.beat || a.priority - b.priority);
    sortedNotes.sort((a, b) => a.note.start - b.note.start);
    let cursor = 0;
    let staffDynamic: Dynamic | undefined;
    let accent: { time: number; level: number } | undefined;
    const voiceDynamics = new Map<string, Dynamic>();
    const curves: Curve[] = [];
    const octaveStack: Array<{ index: number; shift: number }> = [];
    const activeOctaves = new Set<number>();
    for (const { note, index } of sortedNotes) {
      while (cursor < timeline.length && timeline[cursor].beat <= note.start + EPS) {
        const event = timeline[cursor++];
        if (event.octaveEnd !== undefined) {
          activeOctaves.delete(event.octaveEnd);
          continue;
        }
        if (event.note) {
          const source = event.note;
          const state: Dynamic = { time: event.beat, level: LEVELS[source.dynamic!], native: false, priority: event.priority };
          if (source.dynamicScope === 'voice') voiceDynamics.set(source.voice ?? '1', state);
          else {
            staffDynamic = state;
            curves.push({ start: event.beat, end: event.beat, from: 1, to: 1 });
          }
          continue;
        }
        const mark = event.mark!;
        if (mark.tool.startsWith('dynamic-')) {
          const name = mark.tool.slice(8);
          if (ACCENTS.has(name)) accent = { time: mark.beat, level: LEVELS[name] };
          if (!ACCENTS.has(name) || name === 'fp') {
            staffDynamic = { time: mark.beat, level: name === 'fp' ? LEVELS.p : LEVELS[name], native: true, priority: 2 };
            curves.push({ start: event.beat, end: event.beat, from: 1, to: 1 });
          }
        } else if (mark.tool.startsWith('octave-') && mark.endBeat !== undefined) {
          activeOctaves.add(event.index!);
          octaveStack.push({ index: event.index!, shift: (mark.tool.includes('15') ? 24 : 12) * (mark.tool.endsWith('b') ? -1 : 1) });
        } else if (mark.endBeat !== undefined) {
          const from = curveAt(curves, mark.beat);
          curves.push({ start: mark.beat, end: mark.endBeat, from, to: from * (mark.tool === 'crescendo' ? 1.35 : .65) });
        }
      }
      const voice = voiceDynamics.get(note.voice ?? '1');
      const dynamic = voice && (!staffDynamic || voice.time > staffDynamic.time + EPS
        || (Math.abs(voice.time - staffDynamic.time) <= EPS && voice.priority >= staffDynamic.priority)) ? voice : staffDynamic;
      const isAccent = accent && Math.abs(accent.time - note.start) < EPS;
      const replaceDynamic = Boolean(isAccent || dynamic?.native);
      const level = isAccent ? accent!.level : dynamic?.level;
      const baseCurve = voice && dynamic === voice ? curveAt(curves, voice.time) : 1;
      const expression = curveAt(curves, note.start) / baseCurve;
      const gain = (replaceDynamic ? (level ?? .85) / .85 : 1) * expression;
      while (octaveStack.length && !activeOctaves.has(octaveStack.at(-1)!.index)) octaveStack.pop();
      const shift = octaveStack.at(-1)?.shift ?? 0;
      if (replaceDynamic || Math.abs(gain - 1) > EPS || shift)
        output[index] = { ...note, midi: Math.min(127, Math.max(0, note.midi! + shift)),
          velocity: Math.min(1, Math.max(0, note.velocity * gain)), ...(replaceDynamic ? { dynamic: undefined } : {}) };
    }
  }
  return output;
}

/** One physical damper pedal per part. Repeated presses while down do not
 * restart it; changes damp at that exact beat and immediately press again. */
export function symbolPedalSpans(part: ScorePart, scoreEnd?: number): ScorePart['pedals'] {
  const marks = (part.symbols ?? []).filter(m => m.tool.startsWith('pedal-'));
  const original = part.pedalSustain ?? part.pedals;
  if (!marks.length) return original;
  const end = Math.max(scoreEnd ?? 0, part.notes.reduce((end, n) => Math.max(end, n.start + n.duration), 0),
    marks.reduce((end, m) => Math.max(end, m.endBeat ?? m.beat), 0));
  const spans = (original ?? []).map(span => ({ ...span }));
  const points: Array<{ beat: number; action: 'start' | 'stop' | 'change' }> = [];
  const cuts = new Set<number>((original ?? []).map(span => span.end));
  const stops: number[] = [];
  for (const mark of marks) {
    if (mark.endBeat !== undefined) {
      spans.push({ start: mark.beat, end: mark.endBeat });
      cuts.add(mark.endBeat);
    }
    else points.push({ beat: mark.beat, action: mark.tool === 'pedal-end' ? 'stop' : mark.tool === 'pedal-change' ? 'change' : 'start' });
    if (mark.tool === 'pedal-change') cuts.add(mark.beat);
    if (mark.tool === 'pedal-end') stops.push(mark.beat);
  }
  const priority = { stop: 0, change: 1, start: 2 };
  points.sort((a, b) => a.beat - b.beat || priority[a.action] - priority[b.action]);
  let opened: number | undefined;
  for (const point of points) {
    if (point.action === 'stop' || point.action === 'change') {
      if (opened !== undefined && point.beat > opened + EPS) spans.push({ start: opened, end: point.beat });
      opened = undefined;
    }
    if (point.action === 'change' || (point.action === 'start' && opened === undefined)) opened = point.beat;
  }
  if (opened !== undefined && end > opened + EPS) spans.push({ start: opened, end });
  stops.sort((a, b) => a - b);
  for (const span of spans) {
    let lo = 0, hi = stops.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (stops[mid] <= span.start + EPS) lo = mid + 1;
      else hi = mid;
    }
    if (stops[lo] !== undefined) span.end = Math.min(span.end, stops[lo]);
  }
  const union: Array<{ start: number; end: number }> = [];
  for (const span of spans.sort((a, b) => a.start - b.start || a.end - b.end)) {
    const previous = union.at(-1);
    if (previous && span.start < previous.end - EPS) previous.end = Math.max(previous.end, span.end);
    else if (span.end > span.start + EPS) union.push({ ...span });
  }
  const boundaries = [...cuts].sort((a, b) => a - b);
  const result: NonNullable<ScorePart['pedals']> = [];
  let cursor = 0;
  for (const span of union) {
    let start = span.start;
    while (cursor < boundaries.length && boundaries[cursor] <= start + EPS) cursor++;
    while (cursor < boundaries.length && boundaries[cursor] < span.end - EPS) {
      result.push({ start, end: boundaries[cursor] });
      start = boundaries[cursor++];
    }
    result.push({ start, end: span.end });
  }
  return result;
}

/** Automation relative to the level already resolved at the attack.
 * Interpolate on the performed clock so seeking into a held vowel or
 * stopping a loop mid-hairpin does not restart or compress the gesture. */
export function heldExpression(
  part: ScorePart,
  n: NoteEvent,
  clock: { seconds(beat: number): number },
  offsetSeconds: number,
  playingSeconds: number,
) {
  if (!part.symbols?.length || playingSeconds <= 0) return [];
  const staff = n.staff ?? 1;
  const changes = part.symbols
    .filter(
      (m) =>
        m.staff === staff &&
        (m.tool === 'diminuendo' || m.tool === 'crescendo') &&
        m.endBeat !== undefined &&
        m.endBeat > m.beat &&
        m.endBeat > n.start &&
        m.beat < n.start + n.duration,
    )
    .sort((a, b) => a.beat - b.beat);
  if (!changes.length) return [];
  const attack = clock.seconds(n.start);
  const start = attack + offsetSeconds;
  const stop = start + playingSeconds;
  const points: { time: number; factor: number }[] = [];
  let factor = 1;
  let prior = -Infinity;
  for (const m of changes) {
    const a = clock.seconds(m.beat);
    const b = clock.seconds(m.endBeat!);
    if (a < prior || b <= a) continue;
    prior = b;
    if (a >= stop) break;
    const slope = m.tool === 'crescendo' ? 0.35 : -0.35;
    const level = (t: number) => 1 + slope * Math.min(1, Math.max(0, (t - a) / (b - a)));
    const baseline = level(attack);
    if (b <= start) {
      factor *= level(b) / baseline;
      continue;
    }
    const first = Math.max(a, start);
    if (!points.length && first > start) points.push({ time: 0, factor });
    points.push({ time: first - start, factor: (factor * level(first)) / baseline });
    const last = Math.min(stop, b);
    factor *= level(last) / baseline;
    points.push({ time: last - start, factor });
  }
  return !points.length && factor !== 1 ? [{ time: 0, factor }] : points;
}

/** A final diminuendo has a single written cut-off. Otherwise the default
 * sampler gate releases singers earlier simply because they entered first.
 * Only apply this on the last, unarticulated tone, never a clipped loop. */
export function closingRelease(
  part: ScorePart,
  n: NoteEvent,
  clock: { seconds(beat: number): number },
  offsetSeconds: number,
  playingSeconds: number,
) {
  const end = n.start + n.duration;
  if (
    n.articulation ||
    !part.symbols?.some(
      (m) => m.tool === 'diminuendo' && m.staff === (n.staff ?? 1) && m.endBeat === end && m.beat < end,
    ) ||
    part.notes.some((v) => v.midi != null && v.start >= end && (v.staff ?? 1) === (n.staff ?? 1))
  )
    return 0;
  const full = clock.seconds(end) - clock.seconds(n.start);
  if (full < 0.5 || playingSeconds + offsetSeconds < full - 0.002) return 0;
  return Math.min(0.25, full * 0.25, playingSeconds * 0.6);
}
