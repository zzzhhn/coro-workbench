import type { ArrangementOptions, ArrangementSectionPlan, NoteEvent, ScorePart, ScoreProject } from './types';
import { currentPhrases, singPhrase } from './sungPhrases';
import { currentVocalLayers, overlapsVocalLayer } from './independentVocals';
import { planVocalBreaths } from './vocalBreathing';
import { hasPitch } from './vocalDelivery';
import type { RecordingBasis } from './recordingArrangement';

type Pitch = NoteEvent & { midi: number };
const end = (n: Pick<NoteEvent, 'start' | 'duration'>) => n.start + n.duration;
const overlapping = (a: NoteEvent, b: NoteEvent) => Math.min(end(a), end(b)) - Math.max(a.start, b.start);
const eps = 1e-5;

// One singer takes the bass. Preserve its pitch classes and choose the
// octaves as a line, so a register decision anticipates the following note.
function singableRegister(line: Pitch[], [low, high]: readonly [number, number], tempo: number, melody: Pitch[],
  strums?: ReadonlyMap<number, number>) {
  const costs: { midi: number; cost: number; parent: number }[][] = [];
  for (const [i, n] of line.entries()) {
    const gap = i ? n.start - end(line[i - 1]) : Infinity;
    const adjacent = gap * 60 / tempo < 0.6;
    // A rest needn't move a pedal to a different octave. Keep this a
    // preference: a neighbouring solo pitch can still force a change.
    const pedal = gap <= 4 && (n.midi - line[i - 1].midi) % 12 === 0;
    const sung = melody.filter(v => overlapping(v, n) > eps);
    // A long pedal can settle below the tenor. Let short walking notes
    // stay near the middle, and price both joins before choosing an octave.
    const sustain = Math.min(1, Math.max(0, n.duration * 60 / tempo - 1));
    // Several short re-articulations of the same low string are still a
    // pedal. Leave headroom for its fifth, subject to both neighbours.
    const centre = low + (high - low) * (strums?.get(n.start) === 0 ? .28 : .5 - .15 * sustain);
    const row = [];
    for (let m = low; m <= high; m++) {
      if ((m - n.midi) % 12) continue;
      let parent = 0,
        cost = Infinity;
      for (const [j, prev] of (costs[i - 1] ?? [{ midi: m, cost: 0 }]).entries()) {
        const jump = Math.abs(m - prev.midi);
        const price = prev.cost + (adjacent ? 0.44 * jump + 2 * Math.max(0, jump - 7) ** 2 : pedal ? 0.28 * jump : 0);
        if (price < cost) {
          cost = price;
          parent = j;
        }
      }
      // Check the actual gate after aligning to the kick. A low passing
      // solo can still sound across the next pluck. Prefer its other
      // octave, but never change the rhythm, pitch class or singer's range.
      const rub = sung.some(v => Math.abs(v.midi - m) === 1);
      row.push({ midi: m, cost: cost + 0.26 * Math.abs(m - centre) + (rub ? 16 : 0), parent });
    }
    if (!row.length) return; // leave narrow custom ranges to the normal fit and review
    costs.push(row);
  }
  if (!line.length) return;
  const last = costs.at(-1)!;
  let index = last.reduce((a, n, i) => (n.cost < last[a].cost ? i : a), 0);
  for (let i = line.length - 1; i >= 0; i--) {
    const point = costs[i][index];
    line[i].midi = point.midi;
    index = point.parent;
  }
}

// A pitched bass can become periodic a few frames after the percussion
// attack. Require a matching hit here, not a wobble in another bar.
// Never pull a pickup forward to the next hit or straighten a swung third.
function bassPlacement(band: RecordingBasis, tempo: number) {
  const hits = band.accents;
  return (n: Pitch, next?: Pitch) => {
    if (n.sourceTuplet || hits.has(n.start) || !Number.isInteger(n.start * 16)) return n;
    for (const lag of [0.0625, 0.125]) {
      if ((lag * 60) / tempo > 0.075) break;
      const start = n.start - lag;
      if (start < 0 || !Number.isInteger(start * 4)) continue;
      if (!hits.has(start)) continue;
      // Connected syllables share a boundary. A later attack can still
      // shorten this note, but moving an onset must not cut a new hole.
      const connected = next && next.start - end(n) < eps;
      const duration = connected || !Number.isInteger(n.duration * 4) ? end(n) - start : n.duration;
      return { ...n, start, duration };
    }
    return n;
  };
}

export function sungBass(
  line: Pitch[],
  band: RecordingBasis,
  tempo: number,
  total: number,
  range: readonly [number, number],
  melody: Pitch[] = [],
  strums?: ReadonlyMap<number, number>,
) {
  const minBeats = (0.17 * tempo) / 60;
  // The singing threshold is physical time. Engrave the shortest usable
  // thirty-second subdivision, still bounded by the next attack below.
  const writtenMinimum = Math.ceil(minBeats * 8 - eps) / 8;
  const place = bassPlacement(band, tempo);
  const notes: Pitch[] = [];
  for (const [i, input] of line.entries()) {
    const last = notes.at(-1);
    const candidate = place(input, line[i + 1]);
    // Never let the notation correction itself swallow a real attack.
    const n =
      last && input.start - last.start >= minBeats && candidate.start - last.start < minBeats
        ? input
        : candidate;
    const start = n.start;
    if (last && start - last.start < minBeats - eps) {
      if (last.midi % 12 === n.midi % 12) {
        last.duration = Math.max(last.duration, end(n) - last.start);
        continue;
      }
      // When two distinct attacks cannot be sung, give the stronger,
      // supported attack the syllable. The score itself is never edited.
      if (band.accents.has(last.start) || (!band.accents.has(start) && last.velocity >= n.velocity)) continue;
      notes.pop();
    }
    const placed = notes.at(-1);
    if (placed) placed.duration = Math.min(placed.duration, start - placed.start);
    notes.push({
      ...n,
      start,
      duration: Math.min(total - start, Math.max(end(n) - start, writtenMinimum)),
      lyric: !placed || start - end(placed) >= 0.5 ? 'Dum' : 'dn',
    });
  }
  singableRegister(notes, range, tempo, melody, strums);
  return notes;
}

// A sustained vowel can enter just after a pickup, or release for the
// cadence. Keep the answer intact. Veto the *whole* placement for any
// other conflict, and don't touch another singer until a placement wins.
export function roomForAnswer(parts: ScorePart[], singer: number, line: Pitch[], minimum: number) {
  if (!line.length || singer < 0 || singer > 2 || !parts[singer]) return;
  let breath: { part: ScorePart; note: Pitch; replacement: Pitch } | undefined;
  for (const [j, part] of parts.entries()) {
    if (j === singer) continue;
    for (const note of part.notes.filter(hasPitch)) {
      if (end(note) <= line[0].start || note.start >= end(line.at(-1)!)) continue;
      for (const n of line) {
        if (overlapping(n, note) <= eps) continue;
        const distance = j > singer ? n.midi - note.midi : note.midi - n.midi;
        if (distance >= 2 && distance !== 13) continue;
        if (
          breath ||
          j >= 3 ||
          note.origin !== 'arranged' ||
          note.tieTo ||
          note.slurTo ||
          note.sourceTuplet ||
          note.id.startsWith('answer-line-') ||
          part.notes.some((prev) => prev.tieTo === note.id || prev.slurTo === note.id)
        )
          return;
        const enter = n === line[0] && note.start >= n.start - eps;
        const release = n === line.at(-1) && end(note) <= end(n) + eps;
        if (!enter && !release) return;
        const start = enter ? end(n) : note.start;
        const duration = (enter ? end(note) : n.start) - start;
        if (duration < minimum || note.duration - duration > 0.5 + eps) return;
        breath = { part, note, replacement: { ...note, start, duration } };
      }
    }
  }
  return { breath };
}

function takeAnswers(
  source: ScoreProject,
  lead: ScorePart,
  options: ArrangementOptions,
  p: ScoreProject,
  sectionAt: (t: number) => ArrangementSectionPlan,
) {
  if (options.difficulty === 'easy') return 0;
  const solo = p.parts[0].notes.filter(hasPitch);
  const rest = (0.2 * p.tempo) / 60;
  let taken = 0,
    until = -1;
  const available = options.ensemble?.Solo === 2 || options.divisi?.some(v => v !== 'B');
  const reserved = options.vocalWriting === 'ensemble-2' && available
    ? currentVocalLayers(source, lead).filter(layer => options.divisi?.length || layer.kind === 'duet')
    : [];
  for (const phrase of currentPhrases(source, lead)) {
    if (overlapsVocalLayer(phrase.notes, reserved)) continue;
    const start = phrase.notes[0].start,
      stop = end(phrase.notes.at(-1)!);
    if (
      start < until ||
      phrase.notes.some(
        (n) =>
          n.duration < (0.14 * p.tempo) / 60 ||
          !p.chords.some((c) => c.start <= n.start && c.start + c.duration > n.start),
      )
    )
      continue;
    const choices = (['S', 'A', 'T'] as const).flatMap((key, i) => {
      const v = p.parts[i + 1],
        [lo, hi] = options.ensemble?.ranges?.[key] ?? v.range!;
      const line = singPhrase(phrase, key, solo, options.transpose, sectionAt(start).energy);
      if (
        line.some(
          (n) =>
            n.midi < lo ||
            n.midi > hi ||
            solo.some((s) => overlapping(s, n) > 0.2 && [1, 13].includes(Math.abs(n.midi - s.midi))),
        )
      )
        return [];
      const kept = v.notes.filter(hasPitch).flatMap((n) => {
        if (end(n) <= start + eps || n.start >= stop - eps) return [n];
        return [
          ...(start - n.start >= rest ? [{ ...n, duration: start - n.start }] : []),
          ...(end(n) - stop >= rest
            ? [{ ...n, start: stop, duration: end(n) - stop, id: n.id + '-return', lyric: 'oo' }]
            : []),
        ];
      });
      const room = roomForAnswer(p.parts.slice(1), i, line, Math.max(0.5, rest));
      if (!room) return [];
      const notes = kept.concat(line).sort((a, b) => a.start - b.start);
      const leaps = notes
        .slice(1)
        .map((n, k) =>
          n.start - end(notes[k]) < 1 && (line.includes(n) || line.includes(notes[k]))
            ? Math.abs(n.midi - notes[k].midi)
            : 0,
        );
      if (leaps.some((d) => d > 7)) return [];
      return [
        {
          v,
          notes,
          breath: room.breath,
          cost:
            leaps.reduce((a, b) => a + b, 0) +
            line.reduce((a, n) => a + Math.abs(n.midi - (lo + hi) / 2), 0) / line.length,
        },
      ];
    });
    const best = choices.sort((a, b) => Number(!!a.breath) - Number(!!b.breath) || a.cost - b.cost)[0];
    if (best) {
      if (best.breath) {
        const { part, note, replacement } = best.breath;
        part.notes = part.notes.map((n) => (n === note ? replacement : n));
      }
      best.v.notes = best.notes;
      taken++;
      until = stop;
    }
  }
  return taken;
}

// One inner voice articulates a groove, the other sustains. Only accents
// heard in this bar may be used. Neighbouring bars corroborate, never
// supply missing notes. A new turn or a sustained answer takes precedence.
export function applyRecordedPhrasing(
  source: ScoreProject,
  lead: ScorePart,
  options: ArrangementOptions,
  p: ScoreProject,
  band: RecordingBasis,
  sections: ArrangementSectionPlan[],
  breathSeconds: number,
) {
  const reversed = sections.slice().reverse();
  const sectionAt = (t: number) => reversed.find((s) => (s.startBar - 1) * 4 <= t) ?? sections[0];
  const replies = takeAnswers(source, lead, options, p, sectionAt);
  const sung = p.parts[0].notes.filter(hasPitch);
  const bass = new Set(p.parts[4].notes.map((n) => n.start));
  const pulse = band.accompaniment;
  const min = Math.max(0.5, (0.2 * p.tempo) / 60);
  const cues = new Set([...band.accents.keys(), ...(pulse?.chords.keys() ?? [])]);
  let articulations = 0;
  for (let t = 0; t < 4 * p.measures; t += 4) {
    const section = sectionAt(t);
    const here = sung.filter((n) => n.start < t + 4 && end(n) > t);
    const crowded = (here.length * p.tempo) / 240 > 2.5;
    const plan = pulse?.plan(
      t,
      t + 4,
      here,
      options.difficulty === 'easy',
      (section.startBar - 1) * 4,
      (section.startBar + section.bars - 1) * 4,
    );
    const ranked = [...cues]
      .filter((x) => x >= t && x < t + 4)
      .flatMap((x) => {
        const drum = band.accents.get(x) ?? 0;
        const backed = pulse?.chords.has(x) ?? false;
        const repeat = [-8, -4, 4, 8].filter((d) => cues.has(x + d)).length;
        const after = here.some((n) => end(n) <= x) && !here.some((n) => n.start <= x && end(n) > x);
        const comp = plan?.hits.includes(x) && plan.task !== 'hold';
        if (!repeat && !comp && !(drum && (backed || bass.has(x)))) return [];
        if (!drum && !comp && !(backed && (bass.has(x) || repeat >= 2))) return [];
        const onLead = here.some((n) => Math.abs(n.start - x) < 0.11);
        const score =
          drum +
          0.3 * repeat +
          0.5 * Number(backed) +
          0.55 * Number(comp) +
          0.65 * Number(after) +
          0.95 * Number(!Number.isInteger(x)) -
          0.7 * Number(onLead) -
          0.5 * Number(bass.has(x));
        return score >= 1 ? [{ x, score, answer: after || (comp && plan?.task === 'answer') }] : [];
      })
      .sort((a, b) => b.score - a.score || a.x - b.x);
    const limit = options.difficulty === 'easy' || crowded || section.energy < 3 ? 1 : 2;
    const used: number[] = [];
    for (const { x, answer } of ranked) {
      if (used.length >= limit) break;
      if (used.some((hit) => Math.abs(hit - x) < 1)) continue;
      const part = p.parts[answer ? 2 : 3];
      const i = part.notes.findIndex(
        (n) =>
          x - n.start >= min &&
          end(n) - x >= min &&
          !n.id.startsWith('answer-line-') &&
          !n.tieTo &&
          !n.sourceTuplet,
      );
      if (i < 0) continue;
      const n = part.notes[i];
      const gap = x - n.start >= min + 0.25 ? 0.25 : 0;
      part.notes.splice(
        i,
        1,
        { ...n, duration: x - n.start - gap },
        {
          ...n,
          start: x,
          duration: end(n) - x,
          id: 'pulse-' + part.id + '-' + x,
          velocity: Math.min(0.86, n.velocity + 0.05 * (band.accents.get(x) ?? 0.5)),
          lyric: answer ? 'doo' : 'du',
        },
      );
      used.push(x);
      articulations++;
    }
  }
  for (const v of p.parts.slice(1, 4)) {
    let serial = 0;
    v.notes = planVocalBreaths(
      v.notes,
      p.tempo,
      4,
      breathSeconds,
      () => v.id + '-air-' + ++serial,
      0.2,
    ).notes;
  }
  return { articulations, replies };
}
