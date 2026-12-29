import type { ArrangementOptions, NoteEvent, ScorePart, ScoreProject } from './types';
import type { JazzSlot } from './jazzComping';
import { parseChord, withoutSlashBass } from './chordSymbols';
import { hasPitch } from './vocalDelivery';
import { awkwardVocalLeap } from './vocalBreathing';
import { currentPhrases, distributePhrases, handOffPhrases } from './sungPhrases';

const keys = ['S', 'A', 'T'] as const;
type Key = (typeof keys)[number];
type Pitched = NoteEvent & { midi: number };
const end = (n: NoteEvent) => n.start + n.duration;
const within = (n: NoteEvent, a: number, b: number) => n.start < b - 1e-6 && end(n) > a + 1e-6;
const pc = (n: number) => ((n % 12) + 12) % 12;
const ranges: Record<Key, [number, number]> = { S: [60, 76], A: [55, 69], T: [48, 64] };
const center = { S: 68, A: 62, T: 56 };
type Cue = { at: number; until: number; pitches: number[]; lead?: number };
type Line = { key: Key; high: boolean; cost: number; notes: Pitched[] };

// A repeated upper answer can open out in octaves. Give the whole strum
// to the resting singer, so the first singer can anticipate the landing.
// Keep pairs of related calls only: an isolated hand-off costs a new cue.
function relayLandings(
  spans: JazzSlot[],
  backing: ScorePart[],
  parts: Record<Key, NoteEvent[]>,
  high: Pitched[],
  lead: Pitched[],
  options: ArrangementOptions,
  tempo: number,
) {
  if (options.difficulty !== 'advanced' || !options.divisi?.includes('T')) return 0;
  const tenor = backing[2];
  const phrase = tenor.notes.filter(hasPitch);
  const limit = options.ensemble?.ranges?.T;
  const [lo, hi] = limit ?? tenor.range ?? ranges.T;
  const [lo2, hi2] = limit ?? ranges.T;
  const occupied = [...backing[0].notes, ...backing[1].notes, ...parts.S, ...parts.A].filter(hasPitch);
  const tied = new Set(phrase.map((n) => n.tieTo));
  const turns = spans.flatMap((slot) => {
    const a = slot.start,
      b = slot.end;
    if (
      slot.section.kind !== 'chorus' ||
      slot.section.energy < 4 ||
      b - a !== 4 ||
      parts.T.some((n) => within(n, a, b))
    )
      return [];
    const call = high.filter((n) => n.start >= a && end(n) <= b);
    const last = call.at(-1);
    if (call.length < 2 || !last || last.midi === call[0].midi) return [];
    const midi = last.midi - 12;
    const start = call[0].start,
      stop = Math.min(b, Math.round(end(last) * 2) / 2);
    if (
      midi < lo ||
      midi > hi ||
      stop - start < 1 ||
      last.start - start > 1 ||
      ![...slot.pitches, ...(parseChord(slot.symbol)?.pitches ?? [])].some((p) => pc(p) === pc(midi))
    )
      return [];
    const pulse = phrase.filter((n) => within(n, a, b));
    if (
      pulse.length < 4 ||
      new Set(pulse.map((n) => n.midi)).size !== 1 ||
      pulse.some(
        (n) =>
          n.start < a ||
          end(n) > b ||
          n.tieTo ||
          tied.has(n.id) ||
          n.midi < lo2 ||
          n.midi > hi2 ||
          midi - n.midi < 2 ||
          midi - n.midi > 7,
      )
    )
      return [];
    if (
      occupied.some((n) => within(n, start, stop) && n.midi < midi + 2) ||
      lead.some((n) => within(n, start, stop) && [1, 13].includes(Math.abs(n.midi - midi)))
    )
      return [];
    const note: Pitched = {
      ...last,
      id: 'relay-' + start,
      midi,
      start,
      duration: stop - start,
      velocity: last.velocity * 0.82,
      lyric: 'Ooh',
    };
    return [{ slot, pulse, note }];
  });
  const safe = (notes: NoteEvent[]) =>
    notes.every((n, i) => {
      if (!i) return true;
      const gap = n.start - end(notes[i - 1]);
      return gap >= 0 && !awkwardVocalLeap(tenor, notes[i - 1], n, gap, (gap * 60) / tempo, 4);
    });
  let pairs = 0;
  for (let i = 1; i < turns.length; i++) {
    const left = turns[i - 1],
      right = turns[i];
    if (
      left.slot.section.id !== right.slot.section.id ||
      left.slot.end !== right.slot.start ||
      Math.abs(left.note.midi - right.note.midi) > 5 ||
      Math.abs(right.note.start - left.note.start - 4) > 0.5
    )
      continue;
    const moving = new Set<NoteEvent>([...left.pulse, ...right.pulse]);
    const sort = (a: NoteEvent, b: NoteEvent) => a.start - b.start;
    const first = tenor.notes
      .filter((n) => !moving.has(n))
      .concat(left.note, right.note)
      .sort(sort);
    const second = [...parts.T, ...moving].sort(sort);
    if (!safe(first) || !safe(second)) continue;
    tenor.notes = first;
    parts.T = second;
    pairs++;
    i++;
  }
  return pairs;
}

function harmonicEvidence(source: ScoreProject, leadId: string, lead: Pitched[], transpose: number) {
  const minimum = Math.max(0.375, (0.23 * source.tempo) / 60);
  return source.parts
    .filter((p) => p.role === 'harmony' && p.id !== leadId)
    .flatMap((part) => {
      const notes = new Map(part.notes.map((n) => [n.id, n]));
      const tied = new Set(part.notes.map((n) => n.tieTo));
      const sustain = (n: Pitched) => {
        let last = n;
        while (last.tieTo) {
          const next = notes.get(last.tieTo);
          if (
            !next ||
            !hasPitch(next) ||
            next.midi !== n.midi ||
            next.start !== end(last) ||
            next.duration <= 0
          )
            break;
          last = next;
        }
        return { ...n, duration: end(last) - n.start };
      };
      return part.notes
        .filter(hasPitch)
        .filter((n) => !tied.has(n.id))
        .map(sustain)
        .filter(
          (n) =>
            n.duration >= minimum &&
            n.velocity > 0 &&
            (n.origin !== 'transcribed' || (n.confidence ?? 1) >= 0.58),
        )
        .map((n) => ({ ...n, midi: n.midi + transpose }))
        .filter((n) => {
          const shadow = lead.filter((l) => pc(l.midi) === pc(n.midi) && within(l, n.start, end(n)));
          return (
            shadow.reduce((s, l) => s + Math.min(end(n), end(l)) - Math.max(n.start, l.start), 0) <
            n.duration * 0.55
          );
        });
    })
    .sort((a, b) => a.start - b.start || b.duration - a.duration);
}

// The advisor and the writer must agree about what counts as an independent
// voice. One held note across a barline is only one observation.
export function hasVocalReplies(source: ScoreProject, lead: ScorePart) {
  const guide = harmonicEvidence(source, lead.id, lead.notes.filter(hasPitch), 0);
  const written = currentPhrases(source, lead).flatMap(p => p.notes.filter(n => n.observed));
  return new Set([...guide, ...written].map((n) => Math.floor(n.start / 4))).size >= 2;
}

// Independent vocal evidence can be polyphonic. Derive a common set of
// syllable boundaries; do not make each singer chase each analysis frame.
function cuesFor(slot: JazzSlot, guide: Pitched[], lead: Pitched[], easy: boolean): Cue[] {
  const at = slot.start,
    until = slot.end;
  const nearby = guide.filter((n) => within(n, at, until));
  const singer = lead.filter((n) => within(n, at, until));
  const refrain = slot.section.kind === 'chorus' || slot.section.kind === 'interlude';
  const targets = singer.filter((n) => n.duration >= 0.5 && n.start >= at && n.start < until);
  const measured = nearby.length > 0;
  const arrival = targets.map((n) => n.duration >= 1 && n.start < until - 0.75).lastIndexOf(true);
  // Answer into the long vowel, not on the next line's pickup. The
  // first refrain leaves its opening exposed. Later entries can bloom.
  const open = slot.section.energy >= 4;
  const pair = arrival > 0 ? targets.slice(arrival - 1, arrival + 1) : [];
  // In an unrecorded refrain answer a held syllable or its release, not
  // every lead onset. Leave ordinary unmarked verses to the rhythm group.
  if (
    !measured &&
    (!refrain ||
      pair.length < 2 ||
      pair[0].midi === pair[1].midi ||
      (!open && at < slot.section.startBar * 4) ||
      pair[1].start - end(pair[0]) > 0.25)
  )
    return [];
  const step = easy ? 1 : 0.5;
  const onset = measured ? nearby.map((n) => Math.max(n.start, at)) : pair.map((n) => n.start);
  const beats: number[] = [];
  for (const t of onset) {
    const snapped = Math.max(at, Math.round(t * 4) / 4);
    if (until - snapped >= step && (!beats.length || snapped - beats.at(-1)! >= step)) beats.push(snapped);
  }
  return beats.flatMap((t, i) => {
    const atTime = nearby.filter((n) => within(n, t, t + step) && end(n) > t + 0.2);
    if (measured && !atTime.length) return [];
    const singerHere = singer.find((n) => within(n, t, t + 0.25));
    const limit = Math.min(
      beats[i + 1] ?? until,
      measured ? Math.max(...atTime.map(end)) : Math.min(until, end(pair[1])),
    );
    if (limit - t < step) return [];
    return [{ at: t, until: limit, pitches: atTime.map((n) => n.midi), lead: singerHere?.midi }];
  });
}

// Try both assignments for an entire phrase. A higher answer gives the
// established pulse to the second singer, avoiding mid-syllable swaps.
export function writeVocalReplies(
  source: ScoreProject,
  options: ArrangementOptions,
  leadId: string,
  solo: ScorePart,
  backing: ScorePart[],
  slots: JazzSlot[],
  baritone: NoteEvent[],
) {
  const parts: Record<Key, NoteEvent[]> = { S: [], A: [], T: [] };
  const lead = solo.notes.filter(hasPitch);
  const evidence = harmonicEvidence(source, leadId, lead, options.transpose);
  const base = backing.map((p) => p.notes.filter(hasPitch));
  const bed = baritone.filter(hasPitch);
  let phrases = 0,
    matched = 0;
  const ready = keys.filter((k) => options.divisi?.includes(k));
  if (!ready.length) return { parts, description: '' };
  const sungPhrases = distributePhrases(source, leadId, lead, options, slots, backing, ready, bed);
  const lines = keys.map(() => [] as Pitched[]);
  let previous: Key | undefined;
  // A passing slash bass does not split a lyric or switch the singers.
  const spans: JazzSlot[] = [];
  for (const slot of slots) {
    const left = spans.at(-1);
    if (
      left &&
      left.end === slot.start &&
      left.section.id === slot.section.id &&
      Math.floor(left.start / 4) === Math.floor(slot.start / 4) &&
      withoutSlashBass(left.symbol) === withoutSlashBass(slot.symbol)
    ) {
      left.end = slot.end;
    } else spans.push({ ...slot });
  }
  for (const slot of spans) {
    const a = slot.start,
      b = slot.end;
    if (b - a < 0.5 || b - a > 8) continue;
    if (sungPhrases.some(p => p.notes.some(n => within(n, a, b)))) continue;
    const cues = cuesFor(slot, evidence, lead, options.difficulty === 'easy');
    if (!cues.length) continue;
    const guide = cues.some((c) => c.pitches.length);
    const poly = cues.some((c) => c.pitches.length > 1);
    const chord = new Set([...slot.pitches, ...(parseChord(slot.symbol)?.pitches ?? [])].map(pc));
    const busy = slot.section.energy >= 3;
    const bloom = slot.section.kind === 'chorus' && slot.section.energy >= 4;
    const count = Math.min(
      ready.length,
      options.difficulty === 'easy' ? 1 : poly ? 3 : busy && guide ? 2 : 1,
    );
    const used = new Set<Key>();
    for (let line = 0; line < count; line++) {
      const choices: Line[] = [];
      for (const k of ready) {
        if (used.has(k)) continue;
        const j = keys.indexOf(k),
          p = backing[j];
        const pulse = base[j].filter((n) => within(n, a, b));
        if (!pulse.length) continue;
        for (const high of [false, true]) {
          const [lo, hi] = options.ensemble?.ranges?.[k] ?? (high ? p.range : ranges[k]) ?? ranges[k];
          if (
            high &&
            pulse.some(
              (n) => n.start < a || end(n) > b || n.midi < ranges[k][0] || n.midi > ranges[k][1] || n.tieTo,
            )
          )
            continue;
          const candidate: Pitched[] = [];
          let cost = (previous === k ? -0.25 : 0) + (high ? 0.22 : 0) + Math.min(2.2, lines[j].length * 0.09);
          for (const [index, cue] of cues.entries()) {
            const t = cue.at,
              until = cue.until;
            const active = (ns: Pitched[]) => ns.filter((n) => within(n, t, until));
            // Silence in the neighbouring line doesn't erase the rest of
            // the choir. Include every sounding singer above and below.
            const above = active([...base.slice(0, high ? j : j + 1).flat(), ...lines.slice(0, j).flat()]);
            const below = active([
              ...base.slice(high ? j : j + 1).flat(),
              ...lines.slice(j + 1).flat(),
              ...bed,
            ]);
            const low = Math.max(lo, ...below.map((n) => n.midi + 2));
            const top = Math.min(
              hi,
              ...above.map((n) => n.midi - 2),
              k === 'S' ? Math.max(bloom ? 75 : 72, ...cue.pitches) : hi,
            );
            const sung = active(lead);
            const other = lines.flatMap(active);
            const left = parts[k].at(-1);
            const prior = sungPhrases.filter(p => p.key === k && end(p.notes.at(-1)!) <= a).at(-1)?.notes.at(-1);
            const before = candidate.at(-1) ?? (high ? base[j].filter((n) => end(n) <= a).at(-1) :
              prior && (!left || end(prior) > end(left)) ? prior : left);
            const target = before?.midi ?? center[k];
            const gesture =
              !guide && cues.length === 2 && cues[0].lead !== undefined && cues[1].lead !== undefined
                ? Math.max(-4, Math.min(4, cues[1].lead - cues[0].lead))
                : 0;
            const tones = [];
            for (let m = low; m <= top; m++) {
              const exact = cue.pitches.includes(m);
              const octave = cue.pitches.some((n) => pc(n) === pc(m));
              const parallel = sung.some((n) => [3, 4, 8, 9].includes(pc(m - n.midi)));
              if (!chord.has(pc(m)) && !(exact && parallel && (until - t <= 1 || candidate.length > 0)))
                continue;
              // A separated partial alone cannot justify a sustained
              // semitone against the active guitar voicing.
              if (!chord.has(pc(m)) && [...above, ...below].some((n) => Math.abs(n.midi - m) === 13))
                continue;
              if (
                sung.some(
                  (n) =>
                    [1, 13].includes(Math.abs(n.midi - m)) &&
                    Math.min(until, end(n)) - Math.max(t, n.start) >= 0.25,
                ) ||
                other.some((n) => Math.abs(n.midi - m) <= 1 || pc(n.midi) === pc(m))
              )
                continue;
              if (
                before &&
                awkwardVocalLeap(
                  p,
                  before,
                  { ...before, midi: m, start: t },
                  t - end(before),
                  ((t - end(before)) * 60) / source.tempo,
                  4,
                )
              )
                continue;
              const rank =
                (exact ? -4 : octave ? -1.5 : guide ? 1.25 : 0) +
                Math.abs(m - center[k]) * 0.14 +
                Math.abs(m - target) * 0.29 +
                (parallel ? -0.8 : 0) +
                (k === 'T' && m <= 60 ? -0.42 : 0) +
                (cue.lead === m ? 1.1 : 0);
              let weight = rank;
              if (gesture) {
                const dest = index === 1 ? candidate[0]?.midi : undefined;
                if (dest !== undefined) weight += Math.abs(m - dest - gesture) * 1.5;
                else {
                  const targets = Array.from({ length: top - low + 1 }, (_, i) => low + i).filter((h) =>
                    chord.has(pc(h)),
                  );
                  if (targets.length)
                    weight += Math.min(...targets.map((h) => Math.abs(h - m - gesture))) * 1.05;
                  if (bloom && k === 'S' && high) weight -= 1.15;
                }
              }
              if (guide && candidate.length) {
                const up = cues[index - 1]?.pitches?.[0];
                if (up !== undefined && cue.pitches[0] !== undefined) {
                  const contour = Math.max(-5, Math.min(5, cue.pitches[0] - up));
                  weight += 0.5 * Math.abs(m - candidate.at(-1)!.midi - contour);
                }
              }
              tones.push({ m, rank: weight });
            }
            const picked = tones.sort((l, r) => l.rank - r.rank)[0];
            if (!picked) {
              cost += 2;
              continue;
            }
            const last = candidate.at(-1);
            if (last && last.midi === picked.m && t - end(last) <= 0.25) last.duration = until - last.start;
            else
              candidate.push({
                id: 'answer-' + k + '-' + t,
                origin: 'arranged',
                midi: picked.m,
                start: t,
                duration: until - t,
                velocity: 0.61 + 0.043 * slot.section.energy,
                lyric: !last || t - end(last) >= 0.5 ? (poly ? 'Ah' : 'Ooh') : undefined,
              });
            cost += picked.rank;
          }
          if (!candidate.length) continue;
          const last = candidate.at(-1)!;
          const next = high ? base[j].find((n) => n.start >= b) :
            sungPhrases.find(p => p.key === k && p.notes[0].start >= b)?.notes[0];
          if (
            next &&
            awkwardVocalLeap(
              p,
              last,
              next,
              next.start - end(last),
              ((next.start - end(last)) * 60) / source.tempo,
              4,
            )
          )
            continue;
          const length = candidate.reduce((n, e) => n + e.duration, 0);
          if (length < 0.75 || (!guide && candidate.length < 2) || (line && length < 1)) continue;
          choices.push({ key: k, high, cost: cost / cues.length - length * 0.2, notes: candidate });
        }
      }
      const best = choices.sort((l, r) => l.cost - r.cost)[0];
      if (!best) break;
      const { key, high, notes } = best;
      const i = keys.indexOf(key);
      used.add(key);
      if (!line) previous = key;
      phrases++;
      matched += notes.filter((n) =>
        cues.some((c) => within(n, c.at, c.until) && c.pitches.includes(n.midi)),
      ).length;
      lines[i].push(...notes);
      if (high) {
        parts[key].push(...base[i].filter((n) => within(n, a, b)));
        backing[i].notes = backing[i].notes.filter((n) => !within(n, a, b)).concat(notes);
      } else parts[key].push(...notes);
    }
  }
  const relays = relayLandings(spans, backing, parts, lines[0], lead, options, source.tempo);
  const recorded = sungPhrases.filter(p => ['turn', 'swell', 'parallel'].includes(p.kind));
  const lifts = sungPhrases.filter(p => p.kind === 'lift').length;
  const rolls = sungPhrases.filter(p => p.kind === 'roll').length / 2;
  const colours = sungPhrases.filter(p => p.kind === 'answer').length;
  const observed = recorded.reduce((sum, p) => sum + p.notes.length - p.inferred, 0);
  const inferred = recorded.reduce((sum, p) => sum + p.inferred, 0);
  const summary = recorded.length
    ? `人声和声线索 ${recorded.length} 组，含 ${recorded.filter(p => p.kind === 'turn').length} 组转音。${observed} 音有分轨支持，${inferred} 音为乐句推断。` +
      (lifts ? `另配写 ${lifts} 句副歌上方和声。` : '')
    : '';
  const duets = handOffPhrases(sungPhrases, backing, parts, options, source.tempo);
  if (sungPhrases.length) for (const k of keys) parts[k].sort((a, b) => a.start - b.start);
  for (const p of backing) p.notes.sort((a, b) => a.start - b.start);
  // A chord boundary splits the writing window, not necessarily the vowel.
  // Only link the same singer's two answers, after all hand-offs and breaths.
  const replyIds = new Set(lines.flat().map((n) => n.id));
  function tieReplies(notes: NoteEvent[]) {
    for (let i = 1; i < notes.length; i++) {
      const left = notes[i - 1], right = notes[i];
      if (!replyIds.has(left.id) || !replyIds.has(right.id) || left.tieTo ||
          left.midi !== right.midi || end(left) !== right.start) continue;
      const held = evidence.filter((n) => n.midi === right.midi && n.start <= right.start && end(n) > right.start);
      if (held.some((n) => n.start === right.start) ||
          !held.some((n) => n.start <= right.start - 0.25 && end(n) >= right.start + 0.25)) continue;
      left.tieTo = right.id;
      delete right.lyric;
    }
  }
  return {
    parts,
    tieReplies,
    description: summary +
      (rolls ? `两人接唱器乐琶音 ${rolls} 组。` : '') +
      (colours ? `依器乐起伏配写 ${colours} 句回应。` : '') +
      (duets ? `其中 ${duets} 句由女高和女低一起接唱。` : '') +
      (phrases && recorded.length && !matched ? `另配写 ${phrases} 组分部接唱。` : phrases
        ? `分部接唱 ${phrases} 组，其中 ${matched} 音与原谱和声线索同高同段。其余为配写。` : '') +
      (relays ? `男高二部接过 ${relays} 组切分，一部提前唱出女高的落音。` : ''),
  };
}
