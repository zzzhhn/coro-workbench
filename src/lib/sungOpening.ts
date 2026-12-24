import { parseChord } from './chordSymbols';
import { vocalAnchorsMatch } from './independentVocals';
import { scoreClock } from './scoreClock';
import type { NoteEvent, ScorePart, ScoreProject } from './types';
import { awkwardVocalLeap, phraseLimitSeconds, vocalPhrases } from './vocalBreathing';

type Span = { start: number; end: number };
const end = (n: NoteEvent) => n.start + n.duration;
const plain = (n: NoteEvent) =>
  n.midi !== null &&
  n.velocity > 0 &&
  n.origin === 'transcribed' &&
  !n.lyric &&
  !n.vocalDelivery &&
  !n.sourceTuplet &&
  !n.slurTo &&
  !n.tieTo &&
  !n.ornament &&
  !n.graceBefore?.length;

/** Score a new two-bar call and response before the first pitched cue.
 * The recording supplies a pulse and a colour change, not the singer's
 * notes. Keep a silent count-in silent. An edited pickup always wins. */
export function singOpening(source: ScoreProject, p: ScoreProject, stop: number, protectedSpans: Span[]) {
  const data = source.source.analysis?.openingTexture,
    grid = source.source.analysis?.rhythm;
  const { options, report } = p.arrangement!;
  if (
    !grid ||
    data?.version !== 'exposed-loop-1' ||
    data.bpm !== grid.bpm ||
    grid.bpm !== p.tempo ||
    !Number.isFinite(data.offsetSeconds) ||
    data.offsetSeconds !== grid.offsetSeconds ||
    (source.originalAudio && data.offsetSeconds !== source.originalAudio.offsetSeconds) ||
    data.end !== stop ||
    !Number.isInteger(data.start / 4) ||
    data.start < 0 ||
    !(data.leadShare >= 0 && data.leadShare <= 0.15 && data.pitchedShare >= 0 && data.pitchedShare <= 0.55) ||
    !(data.repeatDistance >= 0 && data.repeatDistance < Math.min(4, 0.65 * data.contrast)) ||
    !Array.isArray(data.attacks) ||
    data.attacks.length < 6 ||
    data.attacks.length > 80 ||
    options.trimIntroBars
  )
    return false;
  const { start, attacks } = data,
    length = stop - start;
  const bars = Math.ceil(length / 4);
  if (
    bars < 2 ||
    bars > 16 ||
    4 * bars - length > 1 ||
    protectedSpans.some((r) => r.start < stop && r.end > start) ||
    attacks.length < length * 0.6 ||
    attacks.some(
      (t, i) =>
        !Number.isInteger(t * 4) ||
        t < start ||
        t >= stop ||
        (i > 0 && (t <= attacks[i - 1] || !Number.isInteger(t - attacks[0]))),
    )
  )
    return false;
  const guide = source.parts.find((v) => v.id === data.backingPartId && v.role === 'harmony');
  if (!guide || guide.roleSource === 'manual' || !vocalAnchorsMatch(guide.notes, data.backing, 0, stop))
    return false;
  const backing = guide.notes.filter((n) => n.start < stop);
  if (
    !backing.length ||
    !backing.every(plain) ||
    !backing.some((n) => n.start === start) ||
    attacks.filter((t) => backing.some((n) => Math.abs(n.start - t) < 0.15)).length < attacks.length * 0.6 ||
    source.parts.some(
      (v) => v !== guide && v.role !== 'percussion' && v.notes.some((n) => n.start < stop && n.midi !== null),
    ) ||
    p.parts.some((v) => v.role !== 'percussion' && v.notes.some((n) => n.start < stop)) ||
    p.chords.some((c) => c.start < stop) ||
    source.chords.some((c) => c.start < stop)
  )
    return false;
  const triad = parseChord(p.key)?.pitches;
  if (!triad || triad.length !== 3) return false;
  const { seconds } = scoreClock(p);
  const limit = phraseLimitSeconds(options.difficulty);
  const find = (id: string) => p.parts.find((v) => v.id === 'voice-' + id);
  const s = find('s'),
    a = find('a'),
    t = find('t'),
    b = find('b'),
    high = find('s2'),
    low = find('a2');
  if (!s || !a || !t) return false;
  const root = triad[0] + 12 * Math.round((69 - triad[0]) / 12);
  const third = triad[1] - triad[0];
  const pitch = (degree: number) => root + degree;
  const drafts = new Map<ScorePart, NoteEvent[]>();
  const put = (
    v: ScorePart | undefined,
    at: number,
    degree: number,
    duration: number,
    lyric: string,
    accent = 0.5,
  ) => {
    if (!v || start + at >= stop) return;
    const partStart = v.notes[0]?.start ?? Infinity;
    const join =
      partStart - stop < 0.6 && (v === s || v.role !== 'bass')
        ? partStart - Math.ceil((0.3 * p.tempo) / 15) / 4
        : stop;
    const gate = Math.min(duration, Math.min(join, stop) - start - at);
    if (gate < 0.5) return;
    const line = drafts.get(v) ?? [];
    line.push({
      id: 'bloom-' + v.id + '-' + line.length,
      midi: pitch(degree),
      start: start + at,
      duration: gate,
      velocity: accent * (0.87 + (0.18 * at) / length),
      origin: 'arranged',
      lyric,
      vocalTask: 'inner-pulse',
    });
    drafts.set(v, line);
  };
  // Use the measured weak-beat phase for the answering half. Pass the
  // opening third down an octave on its return, then open into a fifth.
  const phase = attacks[0] % 1 || 0.5;
  const reverse = p.chords.some(
    (c) => c.pitches.some((m) => m % 12 === root % 12) && c.pitches.some((m) => m % 12 === (root + 4) % 12),
  );
  const sixth = third === 3 && !reverse ? -4 : -3;
  const fall = third === 3 ? -2 : -1;
  const question = (singer: ScorePart, base: number, octave: number) => {
    put(singer, base, octave, 0.75, 'Mm', 0.62);
    put(singer, base + 1, octave + third, 0.5, 'da', 0.55);
    put(singer, base + 1.75, octave, 1.25, 'oo', 0.6);
  };
  for (let i = 0; i < bars; i++) {
    const at = i * 4;
    if (i === bars - 1) {
      put(s, at + 1, 0, 0.75, 'Ah', 0.6);
      put(s, at + 1.75, fall, 0.5, 'u', 0.5);
      put(s, at + 2.25, third, 0.5, 'Wa', 0.62);
      put(high, at + 1, -5, 3, 'Ooh', 0.44);
      put(a, at + 1, third - 12, 3, 'Ooh');
      put(low, at + 1 + phase, -12, 0.75, 'du', 0.38);
      put(t, at + 1, -17, 1.25, 'Mm');
      put(t, at + 2 + phase, -12, 2, 'Ah');
      if (b && b.notes[0] && b.notes[0].start <= start + bars * 4 + 0.5)
        put(b, at + 2 + phase, -24, 2, 'Dum', 0.58);
    } else if (i % 2 === 0) {
      const echo = i > 0 && low;
      question(echo || s, at, echo ? -12 : 0);
      if (!echo) {
        put(a, at + phase, third - 12, 0.75, 'Wu', 0.4);
        put(a, at + 1 + phase, third - 12, 0.75, 'wu', 0.42);
      }
      const response = (v: ScorePart | undefined, x: number, y: number, d: number) => {
        put(v, at + 2 + phase, x, d, 'Du', 0.5);
        put(v, at + 3 + phase, y, d, 'oo', 0.42);
      };
      response(high, -5, -7, echo ? 0.5 : 1);
      if (echo) {
        response(s, -5, -7, 0.5);
        response(a, third - 12, -10, 0.5);
      }
      response(t, -17, -14, 0.5);
    } else {
      put(s, at + phase, fall, 0.75, 'Wu');
      put(s, at + 1 + phase, sixth, 1.5, 'ah');
      put(a, at, third - 12, 1, 'Mm');
      put(a, at + 1, -7, 0.5, 'da');
      put(a, at + 1.75, -10, 1.25, 'oo');
      put(t, at, -12, 1.5, 'Mm');
      put(t, at + 1.5, -14, 1.5, 'oo');
    }
  }
  const lines = new Map<ScorePart, NoteEvent[]>();
  for (const [part, events] of drafts) {
    const partKey = part.id.slice(6, 7).toUpperCase() as 'S' | 'A' | 'T' | 'B';
    const range = options.ensemble?.ranges?.[partKey] ?? part.range;
    if (!range) return false;
    // Select the register of a whole call. Never fold individual steps
    // through an octave or take time from the following sung material.
    const fit = [0, -12, 12]
      .map((shift) => events.map((n) => ({ ...n, midi: n.midi! + shift })))
      .find((sequence) => sequence.every((n) => n.midi >= range[0] && n.midi <= range[1]));
    if (!fit) return false;
    const joined: NoteEvent[] = [...fit, ...part.notes];
    for (let i = 1; i < joined.length && i <= fit.length; i++) {
      const x = joined[i - 1],
        y = joined[i],
        rest = y.start - end(x);
      if (rest < -1e-6 || awkwardVocalLeap(part, x, y, rest, seconds(y.start) - seconds(end(x)), 4))
        return false;
    }
    if (
      vocalPhrases(joined, seconds).some(
        (r) => r.start < stop && seconds(r.end) - seconds(r.start) > limit + 1e-6,
      )
    )
      return false;
    lines.set(part, joined);
  }
  const ordered = [s, high, a, low, t, b].flatMap((v) =>
    v && lines.has(v) ? [lines.get(v)!.filter((n) => n.start < stop)] : [],
  );
  for (const [i, line] of ordered.entries())
    for (const n of line) {
      if (
        ordered
          .slice(i + 1)
          .some((group) =>
            group.some(
              (m) => m.start < end(n) && end(m) > n.start && (m.midi! > n.midi! || n.midi! - m.midi! === 1),
            ),
          )
      )
        return false;
    }
  for (const [part, notes] of lines) part.notes = notes;
  report.changes.push(
    '开头的循环声响没有稳定主旋律。按原曲重音新写了 ' + bars + ' 小节哼鸣与元音轮答，保留下一句的原始入口。',
  );
  return true;
}
