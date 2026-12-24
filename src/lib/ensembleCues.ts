import { beatsPerBar } from './music';
import { scoreClock } from './scoreClock';
import { currentPhrases, singPhrase } from './sungPhrases';
import type { ChoirVoice, NoteEvent, ScorePart, ScoreProject } from './types';
import { awkwardVocalLeap, MIN_BREATH_SECONDS, vocalPhrases } from './vocalBreathing';
import { additionalSolo, hasPitch, supportingSolo } from './vocalDelivery';
import { writtenAnswers } from './vocalSketch';
import { currentVocalLayers, harmonyAlternative, layerNotes, octaveLeads, unclaimedPhrases } from './independentVocals';
import { hasSyllablePhrasing } from './leadRelay';
import { writeSectionParts } from './sectionParts';

const end = (n: NoteEvent) => n.start + n.duration;
const overlap = (a: NoteEvent, b: NoteEvent) => Math.min(end(a), end(b)) - Math.max(a.start, b.start);
const byTime = (a: NoteEvent, b: NoteEvent) => a.start - b.start;
type Upper = Exclude<ChoirVoice, 'B'>;
type Cue = { notes: NoteEvent[]; kind: 'written' | 'recorded' | 'heard' | 'composed' };
const eps = 1e-5;

/** The full written phrase owns its consonants, connections and rhythm.
 * Break only at a breath which is outside every printed connection. */
function answers(part: ScorePart, seconds: (beat: number) => number): Cue[] {
  const line = part.notes.filter((n) => n.midi !== null && n.velocity > 0).sort(byTime);
  const index = new Map(line.map((n, i) => [n.id, i]));
  const result: Cue[] = [];
  let through = -1;
  for (const [i, n] of line.entries()) {
    const prev = line[i - 1];
    if (
      !prev ||
      (i > through && !n.sourceTuplet?.index && seconds(n.start) - seconds(end(prev)) >= MIN_BREATH_SECONDS)
    )
      result.push({ kind: 'written', notes: [] });
    result.at(-1)!.notes.push(n);
    for (const id of [n.slurTo, n.tieTo]) if (id) through = Math.max(through, index.get(id) ?? -1);
  }
  return result;
}

// Give a sung cadence a partner only on an established return or lift.
// Every proposed pitch must be supported by the current chord throughout.
// There is no arbitrary third in a gap and no harmony on spoken syllables.
function cadences(p: ScoreProject, solo: NoteEvent[]): Cue[] {
  const bar = beatsPerBar(p);
  const clock = scoreClock(p);
  const phrases = vocalPhrases(solo, clock.seconds);
  const seen = new Set<string>();
  const result: Cue[] = [];
  for (const phrase of phrases) {
    const line = solo.slice(phrase.first, phrase.last + 1);
    if (line.length < 3 || line.at(-1)!.duration < Math.min(0.5, bar / 4)) continue;
    const tail = line.slice(-4);
    if (
      !tail.every(hasPitch) ||
      tail.some((n) => n.sourceTuplet || n.tieTo || n.slurTo || (n.duration * 60) / p.tempo < 0.14)
    )
      continue;
    const key = tail
      .map((n) => [n.midi - tail[0].midi, Math.round(12 * (n.start - tail[0].start))].join('/'))
      .join(',');
    const returnHere = seen.has(key);
    seen.add(key);
    const section = p.arrangement?.plan?.sections.find(
      (s) => tail[0].start >= (s.startBar - 1) * bar && tail[0].start < (s.startBar - 1 + s.bars) * bar,
    );
    if (!returnHere && section?.kind !== 'chorus' && (section?.energy ?? 0) < 4) continue;
    // Look up a complete contour on the same side of the melody.
    for (const sign of [1, -1]) {
      const line: NoteEvent[] = [];
      for (const n of tail) {
        const c = p.chords.find((c) => c.start <= n.start + eps && c.start + c.duration >= end(n) - eps);
        const pitch = [3, 4, 8, 9]
          .map((d) => n.midi + sign * d)
          .find(
            (m) =>
              c?.pitches.some((x) => (x - m) % 12 === 0) &&
              (!line.length || Math.abs(m - line.at(-1)!.midi!) <= 5),
          );
        if (pitch === undefined) break;
        line.push({
          id: 'cadence-' + n.start,
          midi: pitch,
          start: n.start,
          duration: n.duration,
          origin: 'arranged',
          lyric: n.lyric || (!line.length ? 'Ooh' : undefined),
          lyricReading: n.lyricReading,
          velocity: 0.57,
        });
      }
      if (line.length === tail.length && new Set(line.map((n) => n.midi)).size > 1) {
        result.push({ notes: line, kind: 'composed' });
        break;
      }
    }
  }
  return result;
}

export function ensembleCues(
  source: ScoreProject,
  p: ScoreProject,
  ranges: Record<ChoirVoice, { range: [number, number] }>,
  protectedSpans: { start: number; end: number }[] = [],
) {
  const reserved: Record<ChoirVoice, NoteEvent[]> = { S: [], A: [], T: [], B: [] };
  const meta = p.arrangement!;
  const o = meta.options;
  const lead = source.parts.find((v) => v.id === o.leadPartId);
  const solo = p.parts.find((v) => v.role === 'lead');
  const seats = (o.divisi ?? []).filter(
    (v): v is Upper =>
      v !== 'B' &&
      !(v === 'S' && o.vocalSplit) &&
      !p.parts.some((part) => part.id === 'voice-' + v.toLowerCase() + '2'),
  );
  if (!o.vocalWriting || !lead || !solo || !seats.length) return reserved;
  const { seconds } = scoreClock(p);
  const meter = beatsPerBar(p);
  const soloists = p.parts
    .filter((v) => v.role === 'lead')
    .flatMap((v) => v.notes)
    .sort(byTime);
  const melody = soloists.filter((n) => !supportingSolo(n));
  const sung = soloists.filter(hasPitch);
  const claimed = new Set(soloists.filter(additionalSolo).map((n) => n.sourceRef));
  const measured = o.vocalWriting === 'ensemble-2' ? currentVocalLayers(source, lead) : [];
  const featured = octaveLeads(p, measured);
  const recorded: Cue[] = measured
    .filter((l) => l.branch !== 'stereo' && !l.notes.some((n) => claimed.has(n.id)))
    .map((l) => ({
      kind: 'recorded',
      notes: layerNotes(l, o.transpose, 'recorded-harmony'),
    }));
  const written = writtenAnswers(source, lead.id).flatMap((v) => answers(v, seconds));
  const heard: Cue[] = unclaimedPhrases(currentPhrases(source, lead), measured).flatMap((phrase) => {
    const line = singPhrase(phrase, 'S', sung, o.transpose, 3);
    if (
      !line.length ||
      line.some(
        (n) =>
          (n.duration * 60) / p.tempo < 0.14 ||
          !p.chords.some((c) => c.pitches.length && c.start <= n.start && c.start + c.duration > n.start),
      )
    )
      return [];
    if (
      p.parts.some(
        (v) =>
          v.role === 'harmony' &&
          line.every((n) => v.notes.some((m) => m.start === n.start && m.midi === n.midi)),
      )
    )
      return [];
    return [{ kind: 'heard' as const, notes: line }];
  });
  const counts = { written: 0, recorded: 0, heard: 0, composed: 0 };
  const placed: NoteEvent[] = [];
  const backing = p.parts
    .filter((v) => v.role === 'harmony' || v.role === 'bass')
    .flatMap((v) => v.notes.filter(hasPitch));
  const observed = [...written, ...recorded, ...heard];
  // Without a reliable text grid there is no later pulse pass to clear a
  // crossing. Prefer the free desk between two sounding section leaders,
  // even when the singer below is nearer the centre of their own range.
  const sustained = o.vocalWriting === 'ensemble-2' && !hasSyllablePhrasing(p) && source.source.kind === 'audio';
  const fallback = cadences(p, melody);
  let moved = 0;
  function place(cue: Cue, k: number) {
    const line = cue.notes;
    if (
      cue.kind === 'recorded' &&
      line.every((n) => backing.some((m) => m.midi === n.midi && overlap(n, m) >= n.duration - eps))
    )
      return;
    if (line.some((n, i) => i > 0 && n.start < end(line[i - 1]) - eps)) return;
    const from = line[0].start,
      to = end(line.at(-1)!);
    if (
      cue.kind === 'composed' &&
      (placed.some((n) => n.start < to + eps && end(n) > from - eps) ||
        soloists.some((n) => supportingSolo(n) && n.start < to - eps && end(n) > from + eps))
    )
      return;
    const audition = seats.flatMap((v) => {
      const existing = reserved[v];
      if (existing.some((n) => n.start < to - eps && end(n) > from + eps)) return [];
      const [lo, hi] = o.ensemble?.ranges?.[v] ?? ranges[v].range;
      const before = existing.filter((n) => n.start < from).at(-1);
      const after = existing.find((n) => n.start >= to - eps);
      const neighbour = p.parts.find((part) => part.id === 'voice-' + v.toLowerCase())!;
      const below = sustained && cue.kind !== 'written'
        ? p.parts.find(part => part.id === (v === 'S' ? 'voice-a' : v === 'A' ? 'voice-t' : 'voice-b'))
        : undefined;
      const shift = cue.kind === 'written' ? o.transpose : 0;
      return [0, -12, 12].flatMap((octave) => {
        const mapped = line.map((n) => ({ ...n, midi: n.midi! + shift + (hasPitch(n) ? octave : 0) }));
        let cost = Math.abs(octave) * 0.36;
        const badJoin = (a: NoteEvent, b: NoteEvent) =>
          awkwardVocalLeap(neighbour, a, b, b.start - end(a), seconds(b.start) - seconds(end(a)), meter);
        if ((before && badJoin(before, mapped[0])) || (after && badJoin(mapped.at(-1)!, after))) return [];
        let double = 0;
        const conflicts = new Set<NoteEvent>();
        for (const [i, n] of mapped.entries()) {
          if (!hasPitch(n)) continue;
          if (n.midi < lo || n.midi > hi || (i && badJoin(mapped[i - 1], n))) return [];
          const rub = (s: NoteEvent) => hasPitch(s) && s.velocity > 0 &&
            ((Math.abs(s.midi - n.midi) === 1 && overlap(s, n) > eps) ||
             (Math.abs(s.midi - n.midi) === 13 && overlap(s, n) > 0.17));
          if (cue.kind !== 'written') {
            if (sung.some(rub) || placed.some(rub)) return [];
            // Try the complete answer in a lower register before placing
            // a section singer in front of an already assigned melody.
            if (featured.some(s => n.midi >= s.midi && overlap(s, n) > eps)) cost += 16;
            for (const other of backing) if (rub(other)) conflicts.add(other);
          }
          if (neighbour.notes.some((m) => hasPitch(m) && m.midi === n.midi && overlap(n, m) > eps)) double++;
          // Compare seats, not octaves: a passing crossing need not send
          // an entire recorded phrase up or down an octave.
          if (below && (octave ||
              neighbour.notes.some(m => hasPitch(m) && m.velocity > 0 && m.midi < n.midi && overlap(n, m) > eps) ||
              below.notes.some(m => hasPitch(m) && m.velocity > 0 && m.midi > n.midi && overlap(n, m) > eps))) {
            cost += 8 / line.length;
          }
          cost +=
            (Math.abs(n.midi - (lo + hi) / 2) +
              Number(neighbour.notes.some((m) => hasPitch(m) && m.midi < n.midi && overlap(n, m) > 0.15)) *
                1.2) /
            line.length;
        }
        if (double === line.length && cue.kind !== 'written') return [];
        // Try the recorded register before folding a high answer onto a
        // lower singer. A proposal must be safe across the entire pad,
        // including any earlier reserved cue that extends into the vowel.
        let proposal: ReturnType<typeof harmonyAlternative>;
        if (conflicts.size) {
          if (conflicts.size !== 1 || octave || cue.kind !== 'recorded' || !hasSyllablePhrasing(p)) return [];
          const [pad] = conflicts;
          if (placed.some((n) => overlap(n, pad) > eps)) return [];
          proposal = harmonyAlternative(p, pad, mapped, seconds, protectedSpans, neighbour);
          if (!proposal) return [];
          cost += 0.25 * Math.abs(proposal.midi - pad.midi!);
        }
        cost += (double * 1.5) / line.length + existing.length * 0.018;
        return [{ v, cost, mapped, proposal }];
      });
    });
    const best = audition.sort((a, b) => a.cost - b.cost)[0];
    if (!best) return;
    if (best.proposal) {
      best.proposal.event.midi = best.proposal.midi;
      moved++;
    }
    const ids = new Map(best.mapped.map((n, i) => [n.id, `cue-${best.v}-${k}-${i}`]));
    for (const [i, n] of best.mapped.entries()) {
      const item: NoteEvent = {
        ...n,
        id: ids.get(n.id)!,
        staff: 1,
        voice: '1',
        origin: 'arranged',
        tieTo: ids.get(n.tieTo ?? ''),
        slurTo: ids.get(n.slurTo ?? ''),
      };
      if (cue.kind === 'written') item.sourceRef = n.sourceRef ?? n.id;
      if (item.midi !== line[i].midi) delete item.writtenPitch;
      reserved[best.v].push(item);
      placed.push(item);
    }
    reserved[best.v].sort(byTime);
    counts[cue.kind]++;
  }
  observed.forEach(place);
  // Reserve actual singers before filling spare space with parallel harmony.
  // Otherwise a returning tune claims every inner syncopation as a cadence.
  if (o.vocalWriting === 'ensemble-2') {
    writeSectionParts(source, p, seats, ranges, reserved);
    placed.push(
      ...Object.values(reserved)
        .flat()
        .filter((n) => n.vocalTask === 'upper-answer' || n.vocalTask === 'inner-pulse'),
    );
  }
  fallback.forEach((cue, k) => place(cue, observed.length + k));
  if (moved) meta.report.changes.push(`保留录音答句的音区，${moved} 个伴唱长音改唱同一和弦内的邻音。`);
  if (observed.length || fallback.length)
    meta.report.changes.push(
      `分部接唱了 ${counts.written} 句谱上人声、${counts.heard + counts.recorded} 句录音提示和 ${counts.composed} 句新写的句尾和声。`,
    );
  if (counts.written < written.length)
    meta.report.warnings.push(
      `有 ${written.length - counts.written} 句原有人声无法完整分给当前阵容，仍在原谱中。`,
    );
  return reserved;
}
