import type { NoteEvent, ScorePart, ScoreProject } from './types';
import { ends, byStart, includesTone, near } from './recordingColours';
import { hasPitch } from './vocalDelivery';
import { touching, type Span } from './choirGesture';

type Pitch = NoteEvent & { midi: number };
const plain = (n: NoteEvent): n is Pitch => hasPitch(n) && n.velocity > 0 &&
  n.origin === 'transcribed' && !n.lyric && !n.tieTo && !n.slurTo && !n.sourceTuplet &&
  !n.ornament && !n.graceBefore?.length;

// A repeated contour on two separation outputs may just be bleed. It can
// guide the consonants of a new harmony, never prove a second singer.
function sharedRhythms(lead: ScorePart, guide: ScorePart) {
  const attacks = new Map(guide.notes.filter(plain).map(n => [n.start, n]));
  const runs: Pitch[][] = [];
  let run: Pitch[] = [];
  for (const n of lead.notes.filter(plain).sort(byStart)) {
    const cue = attacks.get(n.start);
    if (!cue || n.duration < .5 || cue.duration < n.duration * .75 ||
        (cue.midi - n.midi) % 12 || !Number.isInteger(n.start * 4)) continue;
    const prev = run.at(-1);
    if (!prev || ends(prev) !== n.start || Math.abs(prev.midi - n.midi) > 7) {
      run = [];
      runs.push(run);
    }
    run.push(n);
  }
  return runs.filter(r => new Set(r.map(n => n.midi)).size > 1 && r.some(n => n.duration >= 1));
}
type Pair = { upper: Pitch; lower: Pitch };

// Once the two contours diverge, a repeated pulse can still pass from
// the melody to an already-seated response. Only use actual attacks on
// both the guide and the sung score, never interpolate through a gap.
function replies(lead: ScorePart, guide: ScorePart, p: ScoreProject) {
  const attacks = new Map(lead.notes.filter(plain).map(n => [n.start, n]));
  const solo = p.parts.filter(v => v.role === 'lead').flatMap(v => v.notes.filter(hasPitch));
  const replies = p.parts.filter(v => v.role === 'harmony').flatMap(v =>
    v.notes.filter(n => n.vocalTask === 'recorded-harmony'));
  const phrases: Pitch[][] = [];
  let phrase: Pitch[] = [];
  for (const n of guide.notes.filter(plain).sort(byStart)) {
    if (n.duration < .5 || n.duration > 1 || !Number.isInteger(n.start * 4)) continue;
    const anchor = attacks.get(n.start);
    const sung = anchor && solo.some(s => s.start === n.start && s.midi === anchor.midi + p.arrangement!.options.transpose &&
      s.duration === anchor.duration && !s.vocalTask);
    if (!sung && !replies.some(s => s.sourceRef === n.id && s.start === n.start && s.duration === n.duration &&
        hasPitch(s) && includesTone([s.midi], n.midi + p.arrangement!.options.transpose))) continue;
    const prev = phrase.at(-1);
    if (!prev || ends(prev) !== n.start || prev.duration !== n.duration) {
      phrase = [];
      phrases.push(phrase);
    }
    phrase.push(n);
  }
  return phrases.filter(r => r.length >= 3 && r.length <= 16 && r.filter(n => attacks.has(n.start)).length >= 2 &&
    replies.some(s => s.sourceRef === r.at(-1)!.id) && new Set(r.map(n => n.midi % 12)).size > 1);
}

// Let S1 sustain the vowel through S2's reply. If an attack straddles a
// chord boundary only a common tone can be sung over the entire syllable.
function singBelow(p: ScoreProject, phrase: Pitch[], top: ScorePart, second: ScorePart) {
  const { ensemble, transpose } = p.arrangement!.options;
  const range = ensemble?.ranges?.S ?? second.range;
  if (!range || second.notes.some(n => touching(n, phrase[0].start, ends(phrase.at(-1)!)))) return;
  let paths: { cost: number; notes: Pitch[] }[] = [{ cost: 0, notes: [] }];
  for (const n of phrase) {
    const sounding = (m: NoteEvent) => touching(m, n.start, ends(n)) && m.velocity > 0;
    const pads = top.notes.filter(sounding).filter(hasPitch).sort(byStart);
    const chords = p.chords.filter(c => c.start < ends(n) && ends(c) > n.start);
    if (![pads, chords].every(line => line.length && line[0].start <= n.start && ends(line.at(-1)!) >= ends(n) &&
      line.every((m, i) => !i || ends(line[i-1]) === m.start))) return;
    const below = p.parts.filter(v => v !== top && (v.role === 'harmony' || v.role === 'bass'))
      .flatMap(v => v.notes.filter(sounding).filter(hasPitch));
    const solo = p.parts.filter(v => v.role === 'lead').flatMap(v => v.notes.filter(sounding).filter(hasPitch));
    const next: typeof paths = [];
    for (let midi = range[0]; midi <= range[1]; midi++) {
      if (chords.some(c => !includesTone(c.pitches, midi)) || pads.some(m => m.midi - midi < 3 || m.midi - midi > 9) ||
          below.some(m => midi < m.midi + 2 || midi === m.midi + 13) ||
          solo.some(m => Math.abs(m.midi - midi) < 2 || Math.abs(m.midi - midi) === 13)) continue;
      const note: Pitch = { id: 'under-' + n.id, start: n.start, duration: n.duration, midi,
        velocity: pads[0].velocity * .8, origin: 'arranged', lyric: 'Ah', vocalTask: 'upper-answer' };
      let best: typeof paths[number] | undefined;
      for (const path of paths) {
        const prev = path.notes.at(-1), jump = prev ? Math.abs(prev.midi - midi) : 0;
        if (jump > 7) continue;
        const cost = path.cost + .22 * jump + (prev && !jump ? 2 : 0) +
          (below.some(m => (midi - m.midi) % 12 === 0) ? .7 : 0) - (includesTone([n.midi + transpose], midi) ? 1 : 0);
        if (!best || cost < best.cost) best = { cost, notes: [...path.notes, note] };
      }
      if (best) next.push(best);
    }
    if (!next.length) return;
    paths = next;
  }
  const line = paths.sort((a, b) => a.cost - b.cost)[0].notes;
  if (new Set(line.map(n => n.midi)).size > 1) return second.notes.concat(line).sort(byStart);
}

// Only rearticulate unlinked, generated pads. Keep both the lead and
// the original entry and release of the top line around the shared text.
function singTogether(p: ScoreProject, run: Pitch[], top: ScorePart, second: ScorePart,
  free: ReadonlyMap<NoteEvent, number>, reply = false) {
  const { ensemble, transpose } = p.arrangement!.options;
  const hi = ensemble?.ranges?.S ?? top.range, lo = ensemble?.ranges?.S ?? second.range;
  const start = run[0].start, stop = ends(run.at(-1)!);
  if (!hi || !lo || second.notes.some(n => touching(n, start, stop))) return;
  const pads = top.notes.filter(n => touching(n, start, stop));
  if (!pads.length || pads[0].start > start || ends(pads.at(-1)!) < stop ||
      pads.some((n, i) => !free.has(n) || n.vocalTask || n.writtenPitch || !hasPitch(n) ||
        (i && ends(pads[i-1]) !== n.start))) return;
  // Don't cut a tiny extra syllable into the start of a held vowel.
  // If the guide anticipates a chord, both voices must find common tones.
  const early = start - pads[0].start < .5;
  const solos = p.parts.filter(v => v.role === 'lead').flatMap(v => v.notes.filter(hasPitch));
  const others = p.parts.filter(v => v !== top && v !== second && (v.role === 'harmony' || v.role === 'bass'))
    .flatMap(v => v.notes.filter(hasPitch));
  let paths: { notes: Pair[]; cost: number }[] = [{ notes: [], cost: 0 }];
  for (const [i, n] of run.entries()) {
    const pad = pads.find(m => m.start <= n.start && ends(m) > n.start)!;
    const entry = !i && early ? pad.start : n.start;
    const end = i === run.length - 1 ? ends(pads.at(-1)!) : ends(n);
    const chords = p.chords.filter(c => c.start < end && ends(c) > entry);
    const melody = n.midi + transpose;
    if (!chords.length || chords[0].start > entry || ends(chords.at(-1)!) < end ||
        chords.some((c, k) => new Set(c.pitches.map(m => m % 12)).size < 3 ||
          (k && ends(chords[k-1]) !== c.start))) return;
    const heard = solos.filter(m => touching(m, n.start, ends(n)));
    if (!reply && (heard.length !== 1 || heard[0].start !== n.start || heard[0].midi !== melody || ends(heard[0]) !== ends(n))) return;
    const options = (range: [number,number], onset: number, release: number) => {
      const fixed = others.filter(m => touching(m, onset, release));
      const voices = solos.filter(m => touching(m, onset, release));
      const pitches: number[] = [];
      for (let m = range[0]; m <= range[1]; ++m) {
        if (onset < start && m !== pad.midi) continue;
        if (chords.some(c => c.start < release && ends(c) > onset && !includesTone(c.pitches, m))) continue;
        if (fixed.some(t => m < t.midi + 2 || m - t.midi === 13)) continue;
        if (voices.some(t => Math.abs(t.midi - m) < 2 || Math.abs(t.midi - m) === 13)) continue;
        pitches.push(m);
      }
      return pitches;
    };
    const next: typeof paths = [];
    const upper = options(hi, entry, end), lower = options(lo, n.start, ends(n));
    const inner = others.filter(m => touching(m, n.start, ends(n))).map(m => m.midi);
    const turn = reply && i ? near(n.midi, run[i - 1].midi) - run[i - 1].midi : 0;
    for (const u of upper) for (const l of lower) {
      if (u - l < 3 || u - l > 9) continue;
      const local = .5 * Math.abs(pad.midi! - u) + .2 * Math.abs(l - (lo[0] + lo[1]) / 2)
        + .9 * (Number(includesTone(inner, u)) + Number(includesTone(inner, l)))
        - (reply && includesTone([u, l], melody) ? 2 : 0);
      const pair = {
        upper: { ...pad, id: pad.start === entry ? pad.id : pad.id + '-together-' + i,
          midi: u, start: entry, duration: end - entry, lyric: 'Ah', vocalTask: 'upper-answer' as const },
        lower: { id: 'together-' + n.id, start: n.start, duration: n.duration, midi: l,
          velocity: pad.velocity * .85, origin: 'arranged' as const, lyric: 'Ah', vocalTask: 'upper-answer' as const },
      };
      let best: typeof paths[number] | undefined;
      for (const path of paths) {
        const prev = path.notes.at(-1);
        const a = prev ? Math.abs(u - prev.upper.midi) : 0, b = prev ? Math.abs(l - prev.lower.midi) : 0;
        if (Math.max(a, b) > 7) continue;
        // A repeated pulse alone can turn the answer into a chant on one
        // pitch. Follow the guide's small turns in at least one voice,
        // allowing octave swaps in the guide without asking anyone to leap.
        const motion = prev && turn && Math.abs(turn) < 6
          ? Math.min(Math.abs(u - prev.upper.midi - turn), Math.abs(l - prev.lower.midi - turn)) : 0;
        const cost = path.cost + local + .4 * (a + b) + (prev && !a && !b ? 2 : 0) + motion;
        if (!best || cost < best.cost) best = { cost, notes: [...path.notes, pair] };
      }
      if (best) next.push(best);
    }
    if (!next.length) return;
    paths = next;
  }
  const notes = paths.sort((a, b) => a.cost - b.cost)[0].notes;
  const before = pads[0];
  if (reply && new Set(notes.map(n => n.lower.midi)).size < 2) return;
  const pickups = early ? [] : [{ ...before, duration: start - before.start }];
  return {
    high: top.notes.filter(n => !pads.includes(n)).concat(pickups, notes.map(a => a.upper)).sort(byStart),
    low: second.notes.concat(notes.map(a => a.lower)).sort(byStart),
  };
}

export function shareAttacks(
  source: ScoreProject, lead: ScorePart, p: ScoreProject, bars: { sustained: boolean }[],
  flexible: ReadonlyMap<NoteEvent, number>, reserved: Span[],
  fits: (p: ScoreProject, part: ScorePart, line: NoteEvent[], span: Span) => boolean,
) {
  const receipt = source.source.analysis?.independentVocals;
  const grid = source.source.analysis?.rhythm;
  if (receipt?.version !== 'independent-vocals-1' || receipt.partId !== lead.id ||
      !grid || receipt.bpm !== p.tempo || receipt.bpm !== grid.bpm || !Number.isFinite(grid.offsetSeconds) ||
      receipt.offsetSeconds !== grid.offsetSeconds) return;
  const guide = source.parts.find(v => v.role === 'harmony' && v.id === receipt.backingPartId);
  const top = p.parts.find(v => v.id === 'voice-s'), second = p.parts.find(v => v.id === 'voice-s2');
  if (!guide || !top || !second || [lead, guide].some(v => v.roleSource === 'manual') ||
      source.parts.some(v => v.symbols?.some(s => s.tool.startsWith('tempo-')))) return;
  let count = 0, responses = 0;
  const phrases = [...sharedRhythms(lead, guide).map(run => ({ run, reply: false })),
    ...replies(lead, guide, p).map(run => ({ run, reply: true }))];
  for (const { run, reply } of phrases) {
    const span = { start: run[0].start, end: ends(run.at(-1)!) };
    if (p.arrangement?.locks?.some(r => (r.first - 1) * 4 < span.end && r.last * 4 > span.start) ||
        reserved.some(r => r.end > span.start && r.start < span.end) || [lead, guide].some(v =>
        v.notes.some(n => touching(n, span.start, span.end) && !plain(n))) ||
        !run.every(n => bars[Math.floor(n.start / 4)]?.sustained && bars[Math.ceil(ends(n) / 4) - 1]?.sustained)) continue;
    const pair = singTogether(p, run, top, second, flexible, reply);
    if (pair && fits(p, top, pair.high, span) && fits(p, second, pair.low, span)) {
      top.notes = pair.high;
      second.notes = pair.low;
      count++;
      continue;
    }
    if (!reply) continue;
    const line = singBelow(p, run, top, second);
    if (!line || !fits(p, second, line, span)) continue;
    second.notes = line;
    responses++;
  }
  if (count) p.arrangement!.report.changes.push('参考主唱和伴唱共同的起音，给两条女高新写了 ' + count + ' 句和声。');
  if (responses) p.arrangement!.report.changes.push('沿用录音里的咬字节奏，在女高长音下新写了 ' + responses + ' 句回答。');
}
