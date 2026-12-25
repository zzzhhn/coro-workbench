import { parseChord, withoutSlashBass } from './chordSymbols';
import type { JazzSlot } from './jazzComping';
import type { readPhraseGroove } from './phraseGroove';
import type { ArrangementOptions, ChoirVoice, NoteEvent, ScorePart, ScoreProject } from './types';
import { hasPitch } from './vocalDelivery';
import { scoreClock } from './scoreClock';
import { MIN_BREATH_SECONDS, planVocalBreaths } from './vocalBreathing';
import { writeVocalReplies } from './vocalReplies';

type Groove = NonNullable<ReturnType<typeof readPhraseGroove>>;
type Lines = Record<ChoirVoice, NoteEvent[]>;
const upper = ['S', 'A', 'T'] as const;
const pc = (n: number) => ((n % 12) + 12) % 12;
const end = (n: NoteEvent) => n.start + n.duration;
const within = (n: NoteEvent, a: number, b: number) => n.start < b && end(n) > a;
const register = (pitch: number, low: number) => low + pc(pitch - low);
const natural = (
  midi: number,
  start: number,
  until: number,
  lyric: string,
  velocity: number,
  voice: string,
): NoteEvent => ({
  id: 'layer-' + voice + '-' + start,
  origin: 'arranged',
  start,
  duration: until - start,
  midi,
  lyric,
  velocity,
});

// Keep the guitar's actual top three colours when they fit together. A
// shell voicing can carry a ninth even when a chart only labels the sixth.
function shell(slot: JazzSlot, strokes: number[], groove: Groove, transpose: number) {
  const pitchClasses = new Set(slot.pitches.map(pc));
  const shapes = strokes
    .map((at) =>
      [...new Set(groove.chords.get(at))]
        .map((p) => p + transpose)
        .filter((p) => pitchClasses.has(pc(p)))
        .sort((a, b) => b - a)
        .slice(0, 3),
    )
    .filter((shape) => new Set(shape.map(pc)).size === 3);
  if (shapes.length < 2) return;
  const [s, a, t] = shapes[0];
  if (shapes.filter((x) => x.join() === shapes[0].join()).length * 2 < strokes.length || s - t > 16) return;
  const d = register(s, 64) - s;
  if (a + d < 56 || a + d > 71 || t + d < 53 || t + d > 64 || pc(t) === slot.bassPc) return;
  return [s + d, a + d, t + d];
}

function colourNote(
  slot: JazzSlot,
  bass: number,
  ceiling: number,
  previous: number | undefined,
  singing: number[],
) {
  const fifth = pc(slot.root + 7);
  const degrees = new Set(slot.pitches.map(pc));
  if (parseChord(slot.symbol)?.pitches.some((m) => pc(m) === fifth)) degrees.add(fifth);
  const tones = Array.from({ length: 14 }, (_, i) => i + 47).filter(
    (m) => m >= bass + 3 && m <= ceiling - 2 && degrees.has(pc(m)),
  );
  const cost = (m: number) =>
    Math.abs(m - (previous ?? 53)) * 0.7 +
    Math.abs(m - 53) * 0.4 +
    (pc(m) === pc(bass) ? 3 : 0) -
    (pc(m) === slot.root ? 2 : 0) -
    (pc(m) === fifth ? 2 : 0);
  return tones
    .filter((m) => !singing.some((x) => Math.abs(x - m) === 13))
    .sort((a, b) => cost(a) - cost(b))[0];
}

/** Re-orchestrate a recurring strum only. When the chart leaves the figure
 * (breaks, sparse chords or another meter), keep the phrase writer's music. */
export function distributeGroove(
  groove: Groove,
  lines: Lines,
  slots: JazzSlot[],
  lead: NoteEvent[],
  options: ArrangementOptions,
  guide: NoteEvent[],
) {
  const matched = new Set<number>();
  let pickups = 0,
    colourBars = 0;
  const baritone: NoteEvent[] = [];
  const lowPair = options.divisi?.includes('B');
  const result: Lines = { S: [], A: [], T: [], B: [] };
  const played = lead.filter(hasPitch);
  const cues = guide
    .filter(hasPitch)
    .filter((n) => n.duration >= 0.5 && n.velocity > 0 && (n.confidence ?? 1) >= 0.7);
  const bassCues = Array.from(groove.bass).filter((n) => groove.bassLengths.has(n.beat));
  const maxBeat = slots.at(-1)!.end;
  const limits = options.ensemble?.ranges;
  const bassRange = limits?.B ?? [40, 54];
  for (let a = 0; a < maxBeat; a += 4) {
    const b = a + 4;
    const local = slots.filter((s) => s.start < b && s.end > a),
      slot = local[0];
    if (
      !slot ||
      local.some((s) => withoutSlashBass(s.symbol) !== withoutSlashBass(slot.symbol)) ||
      slot.start > a ||
      local.at(-1)!.end < b ||
      local.some((s, i) => s.root !== slot.root || (i && s.start !== local[i - 1].end))
    )
      continue;
    const section = slot.section;
    const pedal = section.bass === 'sustain' && local.length === 1
      ? lines.B.find((n) => n.start === a && end(n) === b && hasPitch(n) && pc(n.midi) === slot.bassPc)
      : undefined;
    const group = groove.plan(
      a,
      b,
      played,
      options.difficulty === 'easy',
      (section.startBar - 1) * 4,
      (section.startBar - 1 + section.bars) * 4,
      !!pedal,
    );
    if (!group.lowHits || !group.hits.length) continue;
    const top = shell(slot, group.hits, groove, options.transpose);
    if (!top || upper.some((k, i) => limits?.[k] && (top[i] < limits[k]![0] || top[i] > limits[k]![1])))
      continue;
    // Use the written strokes and actual low attacks for a short answer in
    // the inner voices. Require time to pronounce it and a stable downbeat.
    const detail = 15 / groove.tempo >= (options.difficulty === 'advanced' ? 0.17 : 0.2);
    matched.add(a);
    colourBars++;
    const hasLow = groove.bassBars.has(a / 4);
    const open = section.kind === 'chorus' || section.energy >= 4;
    const front = section.kind === 'intro' || section.kind === 'outro';
    const vowels = played.filter((n) => within(n, a, b));
    const rested = !result.T.some((n) => n.start >= a - 8 && n.start % 4 === 0);
    const lift =
      open &&
      (rested || a === (section.startBar - 1) * 4) &&
      groove.chords.has(a) &&
      group.hits[0] - a >= 0.5;
    const opening = section.kind === 'intro' && a === (section.startBar - 1) * 4 && vowels.length === 0;
    const closing = section.kind === 'outro' && b >= maxBeat - 4;
    const strokes = lift ? [a, ...group.hits] : group.hits;
    const beatLevel = 0.44 + section.energy * 0.046;
    const moving = detail && !opening && !closing && !front && group.lowHits.length >= 3;
    const brush = moving
      ? group.lowHits.filter(
          (t) =>
            (strokes.includes(t - 0.5) && strokes.includes(t + 0.25)) ||
            (strokes.includes(t - 0.25) && strokes.includes(t + 0.5)),
        )
      : [];
    const lastTurn = section.kind === 'outro' && b >= maxBeat - 8 && vowels.length === 0;
    const softLanding = lastTurn && section.bars >= 3;
    for (const [i, t] of strokes.entries()) {
      const until = strokes[i + 1] ?? b;
      const first = i === 0,
        last = i === strokes.length - 1;
      const exposed = vowels.some((n) => n.start === t && n.lyric);
      const gain = beatLevel * (exposed ? 0.83 : first ? 1.07 : last ? 0.88 : 1);
      for (const [rank, key] of upper.entries()) {
        // Introduce the shell from the bottom up. At the last turn,
        // let the high guide ring across the plucked rhythm below it.
        if (opening && i < 2 - rank) continue;
        // As the rhythm recedes, release one pulse at a time. Let the
        // top register float over it; all singers can still join the tie.
        if (softLanding && rank === 0 && i > 0 && !last) continue;
        if (closing && !vowels.length && rank === 1 && i > 0 && i < strokes.length - 2) continue;
        const p = top[rank];
        // A passing semitone in the *same* register is exposed on a
        // sustained vowel. Let that one singer breathe; retain the others.
        const rub = vowels.find(
          (n) =>
            Math.abs(n.midi - p) === 1 &&
            within(n, t, until) &&
            Math.min(end(n), until) - Math.max(n.start, t) >= 0.375,
        );
        const ring =
          softLanding && rank === 0 && first
            ? strokes.at(-1)!
            : closing && !vowels.length && rank === 1 && first
              ? strokes.at(-2)!
              : until;
        const stop = rub ? Math.min(until, rub.start) : ring;
        if (stop - t < 0.5) continue;
        const attack =
          last && closing
            ? 'Ooh'
            : opening && i === 2 - rank
              ? 'Hmm'
              : first
                ? 'Doo'
                : last
                  ? 'dm'
                  : until - t >= 0.75
                    ? 'doo'
                    : 'da';
        const touch = brush.find((x) => x - t >= 0.25 && stop - x >= 0.25);
        const shade = softLanding ? 1 - (0.32 * (t - a)) / 4 : 1;
        if (
          touch !== undefined &&
          (rank === 2 || (rank === 1 && open)) &&
          !vowels.some((n) => n.lyric && Math.abs(n.start - touch) < 0.2)
        ) {
          result[key].push(
            natural(p, t, touch, attack, gain, key),
            natural(p, touch, stop, 'dn', gain * 0.78, key),
          );
        } else
          result[key].push(natural(p, t, stop, softLanding && first ? 'Ooh' : attack, gain * shade, key));
      }
    }
    // Keep the bass pedal intact. A divided lower section can cue the
    // return on a real low pluck, releasing at the last upper offbeat.
    if (pedal && hasPitch(pedal) && group.lowHits.length === 1) {
      result.B.push(pedal);
      const on = group.lowHits[0], pickup = group.lastPluck;
      if (lowPair && pickup !== undefined) {
        const singing = vowels.filter((n) => within(n, on, b)).map((n) => n.midi);
        const tone = colourNote(slot, pedal.midi, top[2], baritone.at(-1)?.midi ?? undefined, singing);
        if (tone !== undefined)
          baritone.push(
            natural(tone, on, pickup, 'Dum', beatLevel, 'Bar'),
            natural(tone, pickup, strokes.at(-1)!, 'dm', beatLevel * 0.84, 'Bar'),
          );
      }
      continue;
    }
    // The stroke omitted from a dense run by the high voices is often
    // just before a low beat. Pass it down *once*, to the baritone when
    // the bassist already has a line. Never anticipate a change of root.
    // A recording with a complete bass pattern is allowed to rest on
    // beat one. Only a written inversion may insert another attack.
    const changes = local.slice(1).map((s) => s.start);
    const pulse = [...new Set([...(hasLow ? [] : [a]), ...group.lowHits, ...changes])]
      .filter((t) => changes.includes(t) || !changes.some((c) => Math.abs(c - t) < 0.5))
      .sort((x, y) => x - y);
    const chordAt = (t: number) => local.find((s) => s.start <= t && s.end > t)!;
    const approach = pulse.map((t, i) => {
      const cue = t - 0.25;
      if (
        !i ||
        cue - pulse[i - 1] < 0.5 ||
        !groove.chords.has(cue) ||
        strokes.includes(cue) ||
        chordAt(t) !== chordAt(cue) ||
        !strokes.includes(cue - 0.5) ||
        !strokes.includes(cue + 0.5)
      )
        return t;
      if (hasLow && !lowPair) return t;
      pickups++;
      return cue;
    });
    // When a separate track states an inversion, keep it. A short pickup
    // belongs to just one singer, never both halves of the bass section.
    const ground = hasLow ? pulse : approach;
    const barGrid = hasLow ? approach : pulse;
    for (const [i, t] of ground.entries()) {
      const on = pulse[i],
        ch = chordAt(on);
      const next = ground[i + 1] ?? b;
      const root = register(ch.bassPc, bassRange[0]);
      const alt = register(ch.root + 7, bassRange[0]);
      const pedal = ch.bassPc === ch.root && parseChord(ch.symbol)?.pitches.some((m) => pc(m) === pc(alt));
      const fifth = pedal && Math.abs(root - alt) <= 7 && alt <= Math.min(top[2] - 3, bassRange[1]);
      const written = bassCues.find((n) => n.beat === on)?.pitches[0];
      const alternate =
        fifth &&
        (hasLow
          ? written !== undefined && pc(written + options.transpose) === pc(alt)
          : !closing && on !== t);
      const priorBar = baritone.at(-1);
      const covered = priorBar && hasPitch(priorBar) && end(priorBar) > t && priorBar.midi < alt + 3;
      const bass = alternate && !covered ? alt : root;
      const gain = (0.485 + section.energy * 0.045) * (softLanding ? 1 - (0.25 * (t - a)) / 4 : 1);
      const length = groove.bassLengths.get(on);
      const release =
        length !== undefined && length >= 0.5 ? Math.min(next, t + Math.round(length * 4) / 4) : next;
      if (release - t >= 0.5)
        result.B.push(
          natural(
            bass,
            t,
            release,
            i ? (t !== on ? 'dum' : 'dm') : 'Dum',
            gain * (i && t === on ? 0.84 : 1),
            'B',
          ),
        );
      if (!lowPair) continue;
      const pickup = barGrid[i];
      const leadIn = pickup !== on && detail && !front;
      for (const start of leadIn ? [pickup, on] : [pickup]) {
        const stop = leadIn && start === pickup ? on : (barGrid[i + 1] ?? b),
          prior = baritone.at(-1);
        const settle = closing && i === ground.length - 1 && fifth && alt >= Math.max(47, bass + 3);
        const singing = vowels
          .filter((n) => Math.min(end(n), stop) - Math.max(n.start, start) >= 0.375)
          .map((n) => n.midi);
        // Keep both room and the root for a supported moving extension.
        singing.push(
          ...cues
            .filter(
              (n) =>
                within(n, start, stop) &&
                vowels.some(
                  (v) =>
                    within(v, start, stop) && [3, 4, 8, 9].includes(pc(v.midi - n.midi - options.transpose)),
                ),
            )
            .map((n) => n.midi + options.transpose),
        );
        const pitch = settle ? alt : colourNote(ch, bass, top[2], prior?.midi ?? undefined, singing);
        if (pitch === undefined || stop - start < (detail ? 0.25 : 0.5)) continue;
        const held =
          prior &&
          end(prior) === start &&
          prior.midi === pitch &&
          !front &&
          i &&
          on === start &&
          pickup === on &&
          !open &&
          stop - prior.start <= 2;
        if (held) prior.duration = stop - prior.start;
        else
          baritone.push(
            natural(
              pitch,
              start,
              stop,
              start !== on ? 'ba' : i ? 'dm' : 'Dum',
              beatLevel * (start !== on ? 0.77 : i ? 0.9 : 1.04),
              'Bar',
            ),
          );
      }
    }
  }
  // A fallback phrase can cross into a revoiced measure. Retain only its
  // original, uncovered span so a singer never sounds twice at once.
  for (const key of [...upper, 'B'] as const) {
    for (const note of lines[key]) {
      let start = note.start,
        idx = 0;
      for (let t = Math.floor(start / 4) * 4; t < end(note); t += 4) {
        if (!matched.has(t)) continue;
        if (t - start >= 0.5)
          result[key].push({ ...note, start, duration: t - start, id: note.id + '-left-' + idx++ });
        start = t + 4;
      }
      if (start < end(note)) result[key].push({ ...note, start, duration: end(note) - start });
    }
    lines[key] = result[key].sort((x, y) => x.start - y.start);
  }
  // A register chosen for a sparse break may be an octave away
  // from a newly voiced low pulse. Preserve its class on re-entry.
  for (let i = 1; i < lines.B.length; i++) {
    const n = lines.B[i],
      prev = lines.B[i - 1];
    if (!hasPitch(n) || !hasPitch(prev) || n.start - end(prev) >= 4 || Math.abs(n.midi - prev.midi) <= 12)
      continue;
    const alternate = n.midi + 12 * Math.sign(prev.midi - n.midi);
    if (alternate >= bassRange[0] && alternate <= bassRange[1] && alternate < n.midi) n.midi = alternate;
    else if (prev.midi - 12 >= bassRange[0] && prev.midi - 12 <= bassRange[1]) prev.midi -= 12;
  }
  return { baritone, colourBars, pickups };
}

export function layerBacking(
  source: ScoreProject,
  options: ArrangementOptions,
  leadId: string,
  solo: ScorePart,
  backing: ScorePart[],
  slots: JazzSlot[],
  rhythm: ReturnType<typeof distributeGroove>,
  breathStats: Record<string, ReturnType<typeof planVocalBreaths>>,
) {
  const [s, a, t, b] = backing;
  const ordered: ScorePart[] = [];
  const changes: string[] = [];
  const split = options.divisi ?? [];
  const level = options.difficulty === 'advanced' ? 11 : 9;
  const prepare = (p: ScorePart) => {
    let index = 0;
    const plan = planVocalBreaths(p.notes, source.tempo, 4, level, () => p.id + '-rest-' + ++index, 0.2);
    p.notes = plan.notes;
    breathStats[p.id] = plan;
    ordered.push(p);
  };
  if (rhythm.colourBars)
    changes.push(
      `按原谱上方和弦保留 ${rhythm.colourBars} 小节的实奏色彩，低声部接过 ${rhythm.pickups} 个切分。`,
    );
  const { parts, description, tieReplies } = writeVocalReplies(
    source,
    options,
    leadId,
    solo,
    backing,
    slots,
    rhythm.baritone,
  );
  if (description) changes.push(description);
  for (const [i, p] of [s, a, t].entries()) {
    prepare(p);
    const key = upper[i];
    if (!split.includes(key) || !parts[key].length) continue;
    p.shortName = key + '1';
    prepare({
      ...p,
      id: p.id + '2',
      shortName: key + '2',
      name: p.name.split(' ·')[0] + ' II',
      range: ({ S: [60, 76], A: [55, 69], T: [48, 64] } as const)[key].slice() as [number, number],
      volume: p.volume * 0.85,
      pan: (p.pan ?? 0) * 0.55,
      notes: parts[key],
    });
  }
  if (rhythm.baritone.length)
    prepare({
      ...b,
      id: 'voice-b2',
      shortName: 'Bar.',
      name: 'Baritone · 男中',
      range: [47, 60],
      role: 'harmony',
      pan: 0.07,
      volume: 0.56,
      notes: rhythm.baritone,
    });
  prepare(b);
  if (tieReplies) for (const part of ordered) tieReplies(part.notes);
  if (carryRelease(source, ordered, slots, solo, options.transpose))
    changes.push('保留谱上共同延续的尾和弦和收束记号，跨线不重新起音。');
  return { ordered, changes };
}

// Honor a written, tied terminal sonority. Repeated chord *symbols* alone
// are not evidence for suppressing an attack, nor is a trailing blank bar.
function carryRelease(
  source: ScoreProject,
  backing: ScorePart[],
  slots: JazzSlot[],
  solo: ScorePart,
  transpose: number,
) {
  const total = source.measures * 4,
    at = total - 4;
  const last = slots.at(-1);
  if (!last || last.end !== total || last.start > at || solo.notes.some((n) => within(n, at, total)))
    return false;
  if (slots.some((s) => s !== last && s.start < total && s.end > at)) return false;
  const instrument = source.parts.find((p) => {
    if (p.role !== 'instrument') return false;
    const tied = new Map(
      p.notes
        .filter((n) => end(n) === at && hasPitch(n) && n.velocity > 0 && n.tieTo)
        .map((n) => [n.tieTo, n.midi]),
    );
    const coda = p.notes.filter((n) => within(n, at, total) && hasPitch(n) && n.velocity > 0);
    return (
      coda.length >= 2 && coda.every((n) => n.start === at && end(n) === total && tied.get(n.id) === n.midi)
    );
  });
  if (!instrument) return false;
  const sounding = new Set(
    instrument.notes.filter((n) => within(n, at, total) && hasPitch(n)).map((n) => pc(n.midi! + transpose)),
  );
  const fifth = pc(last.root + 7);
  if (parseChord(last.symbol)?.pitches.some((n) => pc(n) === fifth)) sounding.add(fifth);
  const tempo = instrument.symbols?.filter((n) => n.tool.startsWith('tempo-') && n.beat < total) ?? [];
  const dim = instrument.symbols?.find((n) => n.tool === 'diminuendo' && n.endBeat === at);
  // A single retained pitch must not leave a new, unrelated chord
  // sounding alongside it, or silence a different written final note.
  const eligible = backing.map((p) => p.notes.filter((n) => n.start < at && hasPitch(n)).at(-1));
  if (
    eligible.filter((n) => n && hasPitch(n) && end(n) >= at - 0.5 && end(n) <= at && sounding.has(pc(n.midi)))
      .length < 2
  )
    return false;
  let carried = 0;
  for (const [i, p] of backing.entries()) {
    const n = eligible[i];
    if (!n || !hasPitch(n) || end(n) < at - 0.5 || end(n) > at || !sounding.has(pc(n.midi))) continue;
    p.notes = p.notes.filter((e) => e.start < at);
    n.duration = at - n.start;
    n.tieTo = n.id + '-held';
    p.notes.push({
      id: n.tieTo,
      start: at,
      duration: total - at,
      midi: n.midi,
      velocity: n.velocity,
      origin: 'arranged',
    });
    if (dim) (p.symbols ??= []).push({ ...dim, staff: 1 });
    if (!carried++ && !solo.symbols?.some((m) => m.tool.startsWith('tempo-')) && tempo.length)
      (p.symbols ??= []).push(...tempo.map((m) => ({ ...m, staff: 1 })));
  }
  // Plan the intake *before* the tied onset. The last breath found by
  // the fixed-tempo writer may disappear when the tie is restored.
  const { seconds } = scoreClock({ ...source, parts: [solo, ...backing] });
  for (const part of backing) {
    const tail = part.notes.at(-1);
    if (!tail || tail.start !== at || part.notes.at(-2)?.tieTo !== tail.id) continue;
    const minimum = MIN_BREATH_SECONDS;
    for (let i = part.notes.length - 3; i >= 0; i--) {
      const before = part.notes[i],
        next = part.notes[i + 1];
      if (seconds(next.start) - seconds(end(before)) >= minimum) break;
      if (seconds(total) - seconds(next.start) > 9.5) break;
      const stop = next.start - 0.5;
      if (before.tieTo || stop - before.start < 0.5 || seconds(next.start) - seconds(stop) < minimum)
        continue;
      before.duration = stop - before.start;
      break;
    }
  }
  return carried > 0;
}
