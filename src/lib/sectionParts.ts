import { beatsPerBar } from './music';
import { scoreClock } from './scoreClock';
import type { ChoirVoice, NoteEvent, ScoreProject } from './types';
import { awkwardVocalLeap, MIN_BREATH_SECONDS, phraseLimitSeconds, vocalPhrases } from './vocalBreathing';
import { hasPitch, supportingSolo } from './vocalDelivery';

type Seat = 'S' | 'A';
type Span = { start: number; duration: number };
type Slot = Span & { direction: number; strength: number };
type Pitched = NoteEvent & { midi: number };
const eps = 1e-5;
const end = (n: Span) => n.start + n.duration;
const order = (a: Span, b: Span) => a.start - b.start;
const touches = (a: Span, b: Span) => Math.min(end(a), end(b)) - Math.max(a.start, b.start) > eps;
const direction = (a: number, b: number) => Math.sign(b - a);

/** Short replies take their rhythm and direction from the actual sung turn.
 * A held vowel opens space too, but leave its consonant and the next pickup clear. */
function answer(caller: Pitched[], until: number, minimum: number, bar: number): Slot[] {
  const last = caller.at(-1)!;
  const start = last.duration >= bar / 2 ? last.start + bar / 4 : end(last);
  const room = Math.min(until - start, bar);
  const turn = caller.slice(-4);
  let first = turn.length - 2;
  while (first > 0 && last.start - turn[first - 1].start + minimum <= room + eps) first--;
  const source = turn.slice(first);
  if (last.start - source[0].start + minimum > room + eps || new Set(source.map((n) => n.midi)).size < 2)
    return [];
  return source.map((n, i) => {
    const time = start + n.start - source[0].start;
    const duration = Math.min((source[i + 1]?.start ?? n.start + n.duration) - n.start, start + room - time);
    return {
      start: time,
      duration,
      direction: i ? direction(source[i - 1].midi, n.midi) : 0,
      strength: i === 0 ? 0.56 : 0.49,
    };
  });
}

/** Select a small group of real syncopations. Straight pulses and unbroken
 * grid ticks contain no evidence for a contrasting inner rhythm. */
function innerPulse(
  accents: Map<number, number>,
  melody: NoteEvent[],
  from: number,
  to: number,
  unit: number,
  minimum: number,
): Slot[] {
  const strikes = [...accents]
    .filter(([t]) => t >= from - eps && t < to - minimum + eps)
    .sort(([a], [b]) => a - b);
  const off = (t: number) => Math.abs(t / unit - Math.round(t / unit)) > 0.1;
  const free = (t: number) => !melody.some((n) => Math.abs(n.start - t) < minimum * 0.45);
  const groups: Array<{ score: number; slots: Slot[] }> = [];
  for (const [i, [start]] of strikes.entries()) {
    if (!off(start) || !free(start)) continue;
    const slots: Slot[] = [];
    let score = 0;
    for (const [t, velocity] of strikes.slice(i)) {
      const prior = slots.at(-1);
      if (prior && t - prior.start < minimum - eps) continue;
      if (prior && t - prior.start > 1.5 * unit + eps) break;
      if (prior) prior.duration = Math.min(prior.duration, t - prior.start);
      slots.push({
        start: t,
        duration: Math.min(to - t, unit / 2),
        direction: 0,
        strength: 0.35 + 0.25 * velocity,
      });
      score += velocity + Number(free(t)) * 0.75 + Number(off(t)) * 0.5;
      if (slots.length === 4) break;
    }
    if (slots.length >= 2) groups.push({ score, slots });
  }
  return groups.sort((a, b) => b.score - a.score)[0]?.slots ?? [];
}

/** Choose the path for an entire gesture. No greedy re-attacks of the
 * nearest chord root, no invented pitches across a harmony change. */
function melodyPath(
  p: ScoreProject,
  slots: Slot[],
  section: Seat,
  range: [number, number],
  busy: Pitched[],
  parent: Pitched[],
  held: Pitched[] = [],
) {
  type Path = { cost: number; pitches: number[] };
  // A newly written inner line must not sing over the upper voice in
  // the recording. Real descants have already been seated separately.
  const top = held.length ? Math.max(...held.map((n) => n.midi)) - 1 : range[1];
  let paths: Path[] = [{ cost: 0, pitches: [] }];
  for (const slot of slots) {
    const chords = p.chords.filter((c) => c.pitches.length && touches(slot, c));
    if (
      !chords.length ||
      chords[0].start > slot.start + eps ||
      end(chords.at(-1)!) < end(slot) - eps ||
      chords.some((c, i) => i && end(chords[i - 1]) < c.start - eps)
    )
      return [];
    const sounding = busy.filter((n) => touches(n, slot));
    const peers = parent.filter((n) => touches(n, slot));
    const next: Path[] = [];
    for (let pitch = range[0]; pitch <= Math.min(top, range[1]); pitch++) {
      if (
        !chords.every((c) => c.pitches.some((m) => (m - pitch) % 12 === 0)) ||
        sounding.some((n) => Math.abs(n.midi - pitch) % 12 === 1 || Math.abs(n.midi - pitch) % 12 === 11) ||
        held.some((n) => (n.midi - pitch) % 12 === 0) ||
        peers.some((n) => n.midi === pitch)
      )
        continue;
      const centre = (range[0] + range[1]) / 2;
      const tone =
        0.16 * Math.abs(pitch - centre) +
        Number(sounding.some((n) => n.midi === pitch)) * 2 +
        Number(peers.some((n) => n.midi < pitch)) * 0.8 +
        Number(sounding.some((n) => (n.midi - pitch) % 12 === 0)) * 0.55;
      const choices: Path[] = [];
      for (const path of paths) {
        const previous = path.pitches.at(-1);
        const step = previous === undefined ? 0 : Math.abs(previous - pitch);
        if (step > (held.length ? 5 : 7)) continue;
        const missesTurn =
          previous !== undefined && slot.direction && direction(previous, pitch) !== slot.direction;
        const repeats = previous === pitch;
        // Resolve the moving voice by step under a longer vowel. A
        // temporary unison with a block chord may open out when the
        // section takes its final positions, after the counterline.
        const resolution = held.length && slot === slots.at(-1) && step > 0 && step <= 2;
        const cost = tone + step * 0.27 + Number(missesTurn) * 2 +
          Number(repeats) * (section === 'S' ? 2 : 0.7) - Number(resolution) * 2;
        choices.push({ cost: path.cost + cost, pitches: [...path.pitches, pitch] });
      }
      if (choices.length) next.push(choices.sort((a, b) => a.cost - b.cost)[0]);
    }
    paths = next;
    if (!paths.length) return [];
  }
  const path = paths
    .filter((r) => section === 'A' || new Set(r.pitches).size > 1)
    .sort((a, b) => a.cost - b.cost)[0];
  if (
    !path ||
    slots.every((s, i) =>
      busy.some((n) => n.midi === path.pitches[i] && n.start <= s.start + eps && end(n) >= end(s) - eps),
    )
  )
    return [];
  return path.pitches;
}

/** Let the harmony move under two sustained vowels. Never use a new
 * syllable, a chord gap or an extra octave as a substitute for a line. */
function sustainedTurn(p: ScoreProject, note: Pitched, pad: Pitched, unit: number, minimum: number): Slot[] {
  const onset = Math.max(note.start, pad.start);
  const until = Math.min(end(note), end(pad)) - unit / 4;
  const chords = p.chords.filter((c) => c.start < until && end(c) > onset + unit);
  if (chords.length < 2 || chords.some((c) => !c.pitches.length)) return [];
  // Adjacent spellings of the same harmony are one vowel, even across
  // a barline. Do not re-attack a fraction of a beat after a chord change.
  const moving: Slot[] = [];
  let previous = '';
  for (const c of chords) {
    const colour = [...new Set(c.pitches.map((m) => m % 12))].sort().join(',');
    const last = moving.at(-1);
    if (last && Math.abs(end(last) - c.start) > eps) return [];
    const stop = Math.min(until, end(c));
    if (last && colour === previous) last.duration = stop - last.start;
    else {
      const start = c.start >= onset + minimum - eps ? c.start : onset + unit;
      moving.push({ start, duration: stop - start, direction: 0, strength: 0.41 });
    }
    previous = colour;
  }
  if (moving[0].duration < minimum - eps) moving.shift();
  if (moving.length && moving.at(-1)!.duration < minimum - eps) moving.pop();
  const turn = moving.slice(-3);
  if (turn.length < 2 || turn.some((n) => n.duration < minimum - eps)) return [];
  turn[0].strength = 0.48;
  return turn;
}

export function writeSectionParts(
  source: ScoreProject,
  p: ScoreProject,
  seats: Exclude<ChoirVoice, 'B'>[],
  ranges: Record<ChoirVoice, { range: [number, number] }>,
  reserved: Record<ChoirVoice, NoteEvent[]>,
) {
  const { options, report } = p.arrangement!;
  const solos = p.parts.filter((v) => v.role === 'lead');
  const singer = new Map(solos.flatMap((v) => v.notes.map((n) => [n, v.id] as const)));
  const leads = solos
    .flatMap((v) => v.notes)
    .filter((n) => n.midi !== null && n.velocity > 0)
    .sort(order);
  const tune = leads.filter((n) => !supportingSolo(n));
  const { seconds } = scoreClock(p);
  const bar = beatsPerBar(p);
  const unit = p.timeSignature[1] === 8 && p.timeSignature[0] % 3 === 0 ? 1.5 : 4 / p.timeSignature[1];
  const minimum = Math.max(Math.min(unit / 4, 0.25), (p.tempo * 0.15) / 60);
  const breath = (p.tempo * MIN_BREATH_SECONDS) / 60;
  const accents = new Map<number, number>();
  for (const part of source.parts) {
    const drums = part.id === options.vpSourceId && part.role === 'percussion';
    if (!drums && !(part.role === 'bass' && part.id === options.bassPartId)) continue;
    for (const n of part.notes) {
      if (!hasPitch(n) || n.velocity < 0.4 || (drums && ![35, 36, 37, 38, 39, 40].includes(n.midi))) continue;
      accents.set(n.start, Math.max(accents.get(n.start) ?? 0, n.velocity));
    }
  }
  const busy = [
    ...p.parts.filter((v) => v.role !== 'percussion').flatMap((part) => part.notes),
    ...Object.values(reserved).flat(),
  ].filter(hasPitch);
  const tasks = { S: 0, A: 0 };
  const cadence = { S: -Infinity, A: -Infinity };
  function reserve(v: Seat, slots: Slot[], index: number, held: Pitched[] = []) {
    const parent = p.parts.find((part) => part.id === 'voice-' + v.toLowerCase())!;
    if (slots.length < 2 || slots.some((n) => n.duration < minimum - eps)) return false;
    const from = slots[0].start,
      to = end(slots.at(-1)!);
    if (reserved[v].some((n) => n.start < to + breath - eps && end(n) > from - breath + eps)) return false;
    const interrupts = (n: NoteEvent) => (held.length ? !held.some((h) => h === n) : supportingSolo(n));
    if (leads.some((n) => interrupts(n) && n.start < to - eps && end(n) > from + eps)) return false;
    const range = options.ensemble?.ranges?.[v] ?? ranges[v].range;
    const notes = melodyPath(p, slots, v, range, busy, parent.notes.filter(hasPitch), held);
    if (!notes.length) return false;
    const line = slots.map((s, i): NoteEvent => ({
      id: 'section-' + v + '-' + index + '-' + i,
      start: s.start,
      duration: s.duration,
      midi: notes[i],
      velocity: s.strength,
      origin: 'arranged',
      vocalTask: v === 'S' ? 'upper-answer' : 'inner-pulse',
      lyric: v === 'S' ? (i ? undefined : 'Ooh') : i && !Number.isInteger(s.start / unit) ? 'dn' : 'Dm',
    }));
    const joined = [...reserved[v], ...line].sort(order);
    if (
      joined.some(
        (n, i) =>
          i &&
          (line.includes(n) || line.includes(joined[i - 1])) &&
          awkwardVocalLeap(
            parent,
            joined[i - 1],
            n,
            n.start - end(joined[i - 1]),
            seconds(n.start) - seconds(end(joined[i - 1])),
            bar,
          ),
      ) ||
      vocalPhrases(joined, seconds).some(
        (s) =>
          s.start < to &&
          s.end > from &&
          seconds(s.end) - seconds(s.start) > phraseLimitSeconds(options.difficulty),
      )
    )
      return false;
    reserved[v] = joined;
    busy.push(...line.filter(hasPitch));
    return true;
  }
  // A relay can run for dozens of seconds without a rest in the
  // combined melody. Give each singer's turn its own response window.
  const phrases = vocalPhrases(tune, seconds).flatMap(({ first, last }) => {
    const turns = [];
    for (let i = first; i <= last; i++) {
      if (i < last && singer.get(tune[i]) === singer.get(tune[i + 1])) continue;
      turns.push({ first, last: i, start: tune[first].start, end: end(tune[i]) });
      first = i + 1;
    }
    return turns;
  });
  for (const [index, phrase] of phrases.entries()) {
    const caller = tune.slice(phrase.first, phrase.last + 1);
    if (caller.length < 2) continue;
    const sung: Pitched[] = [];
    for (const n of caller.slice(-4)) {
      if (!hasPitch(n) || n.sourceTuplet || n.tieTo || n.slurTo) sung.length = 0;
      else sung.push(n);
    }
    const section = p.arrangement?.plan?.sections.find(
      (s) => phrase.start >= (s.startBar - 1) * bar && phrase.start < (s.startBar - 1 + s.bars) * bar,
    );
    for (const v of ['S', 'A'] as const) {
      if (!seats.includes(v) || phrase.start < cadence[v] - eps) continue;
      const next = phrases[index + 1]?.start;
      const slots =
        v === 'S'
          ? next !== undefined && sung.length >= 2
            ? answer(sung, next, minimum, bar)
            : []
          : // A syncopation can resolve on the attack at the singer's release.
            // Allow that short articulation without taking the next pickup.
            innerPulse(
              accents,
              leads,
              phrase.start,
              Math.min(phrase.end + unit / 2, next ?? phrase.end, p.measures * bar),
              unit,
              minimum,
            );
      if (!reserve(v, slots, index)) continue;
      cadence[v] =
        end(slots.at(-1)!) + (section?.kind === 'chorus' || (section?.energy ?? 0) >= 4 ? breath : bar / 2);
      tasks[v]++;
    }
  }
  if (seats.includes('S')) {
    const still = (n: NoteEvent): n is Pitched =>
      hasPitch(n) && !n.sourceTuplet && !n.slurTo && !n.tieTo && !n.ornament && n.duration >= 2 * unit;
    const held = leads.filter(supportingSolo).filter(still);
    for (const [k, n] of tune.entries()) {
      if (!still(n)) continue;
      const partners = held.filter((m) => touches(n, m));
      if (partners.length !== 1 || partners[0].midi === n.midi) continue;
      const pad = partners[0];
      const slots = sustainedTurn(p, n, pad, unit, Math.max(minimum, unit / 2));
      if (reserve('S', slots, phrases.length + k, [n, pad])) tasks.S++;
    }
  }
  if (tasks.S) report.changes.push('S2 顺着领唱句尾或长音下的和弦变化，新写了 ' + tasks.S + ' 句回答。');
  if (tasks.A) report.changes.push('A2 取低音和鼓的切分重音，用和弦内声新写了 ' + tasks.A + ' 句律动。');
}
