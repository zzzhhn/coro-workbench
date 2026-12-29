import { carriesReprise, currentVocalLayers, vocalAnchorsMatch } from './independentVocals';
import { keyPitchNames, pitchName } from './music';
import { currentColours, ends, pc, type Colour } from './recordingColours';
import { backingPickup, recurringFigures, repeatedHarmony, stackedHarmony } from './recordingFigure';
import { measuredGroove } from './sungGrid';
import type { ChordEvent, NoteEvent, ScorePart, ScoreProject } from './types';
import { hasPitch } from './vocalDelivery';
import { MIN_BREATH_SECONDS, phraseLimitSeconds, planVocalBreaths } from './vocalBreathing';

type Triad = { root: number; third: number; tones: number[] };
const overlap = (n: NoteEvent, start: number, stop: number) =>
  Math.min(ends(n), stop) - Math.max(n.start, start);
const eighth = (t: number) => Math.round(t * 2);
const present = (row: number[]) => new Set(row.map(pc)).size >= 3;

// Look for both articulations *in the recording*. A repeated bass alone says
// nothing about the need for two desks, and a sustained chord has no attacks
// on which to base a syncopation.
function contrast(bars: Colour[]) {
  const counts = new Map<string, number>();
  let held = 0;
  for (const { pitches } of bars) {
    const hits = pitches.flatMap((row, i) => (present(row) ? [i] : []));
    if (hits.length >= 6) held++;
    if (hits.length < 2 || hits.length > 4 || hits.some((t, i) => i && t - hits[i - 1] < 2)) continue;
    const key = hits.join(',');
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const best = [...counts].sort((a, b) => b[1] - a[1])[0];
  if (held < bars.length / 3 || !best || best[1] < 3) return;
  return best[0].split(',').map(Number);
}

function bassPeriod(bass: ScorePart) {
  const notes = bass.notes.filter(hasPitch);
  const times = new Map(notes.map((n) => [eighth(n.start), pc(n.midi)]));
  if (times.size < 12 || times.size !== notes.length) return;
  const first = Math.min(...times.keys()),
    last = Math.max(...times.keys());
  // Prefer the shortest recurring metre. Require at least three statements.
  for (let length = 8; length <= 64 && length * 3 <= last - first + 8; length += 8) {
    const paired = [...times].filter(([t]) => t + length <= last);
    if (
      paired.length >= 6 &&
      paired.filter(([t, m]) => times.get(t + length) === m).length >= 0.75 * paired.length
    )
      return length / 2;
  }
}

// Estimate a stable upper structure by consensus at repeated attacks. A
// chromatic pickup in the bass or the last few frames of a release should
// not replace the chord under a whole line of text.
function harmony(group: Colour[], hits: number[]) {
  const votes = Array<number>(12).fill(0);
  const roots = Array<number>(12).fill(0);
  for (const b of group) {
    const first = b.bass.find((n) => n.midi != null && Math.abs(n.start - b.start) <= 0.5);
    if (first?.midi != null) roots[pc(first.midi)]++;
    for (const i of hits) {
      const row = [...new Set(b.pitches[i].map(pc))];
      for (const [j, tone] of row.slice(0, 4).entries()) votes[tone] += j === 3 ? 0.25 : 1;
    }
  }
  let best: Triad | undefined,
    score = 0;
  for (let root = 0; root < 12; root++)
    for (const third of [3, 4]) {
      const tones = [root, pc(root + third), pc(root + 7)];
      if (!tones.every((t) => votes[t] >= group.length / 2)) continue;
      const support = tones.reduce((sum, t) => sum + votes[t], roots[root]);
      if (support > score) {
        score = support;
        best = { root, third, tones };
      }
    }
  return best;
}

// A stable bass pattern can conceal a change of quality on the second
// half of the bar. Keep the common fifth, not a held third rubbing against
// its chromatic neighbour. Require the change in this bar AND its repeats.
function shiftingThird(b: Colour, chord: Triad) {
  const third = chord.tones[1];
  const early = b.pitches.slice(0, 4);
  const late = b.pitches.slice(4);
  const count = (rows: number[][], tone: number) =>
    rows.filter((row) => row.slice(0, 5).some((m) => pc(m) === tone)).length;
  return (
    count(early, third) >= 2 &&
    count(late, third) <= 1 &&
    count(late, chord.tones[2]) >= 3 &&
    count(late, pc(third + (chord.third === 3 ? 1 : -1))) >= 3
  );
}

export function vocalPulse(source: ScoreProject, lead: ScorePart, bass: ScorePart) {
  if (
    source.source.kind !== 'audio' ||
    source.source.analysis?.quality?.syllableVersion !== 'vocal-syllables-1' ||
    lead.role !== 'lead' ||
    lead.muted ||
    !lead.volume ||
    bass.muted ||
    !bass.volume ||
    bass.roleSource === 'manual' ||
    bass.notes.some(
      (n) => n.origin !== 'transcribed' || !hasPitch(n) || !n.velocity || n.lyric || n.tieTo || n.slurTo,
    )
  )
    return;
  const attacks = source.parts
    .filter((v) => v.role === 'percussion' && !v.muted && v.volume)
    .flatMap((v) => v.notes.filter((n) => hasPitch(n) && n.velocity >= 0.5 && n.midi >= 35 && n.midi <= 40));
  if (
    attacks.length > source.measures ||
    currentVocalLayers(source, lead).some(
      (l) => l.kind === 'duet' && (l.branch === 'stereo' || carriesReprise(source, lead, l)),
    )
  )
    return;
  const period = bassPeriod(bass);
  if (!period) return;
  const colours = currentColours(source, bass);
  const bars = [...colours.values()];
  if (bars.length < source.measures / 2) return;
  const hits = contrast(bars);
  if (!hits) return;
  const changes = new Map<number, Triad>();
  const open = new Set<number>();
  for (let i = 0; i < period; i += 4) {
    const group = bars.filter((b) => b.start % period === i);
    const triad = group.length >= 2 && harmony(group, hits);
    if (!triad) return;
    changes.set(i, triad);
    const turns = group.filter((b) => shiftingThird(b, triad));
    if (turns.length >= 3) for (const b of turns) open.add(b.start);
  }
  const frames = new Map<number, { chord: Triad; sustained: boolean }>();
  const sounding = bass.notes.filter(hasPitch).sort((a, b) => a.start - b.start);
  const first = Math.floor(sounding[0].start / 4) * 4;
  const last = Math.min((source.measures - 1) * 4, Math.round(sounding.at(-1)!.start / 4) * 4);
  for (let start = first; start <= last; start += 4) {
    const b = colours.get(start),
      chord = changes.get(start % period)!;
    if (!b) {
      // An unlabelled pickup can borrow the recurring harmony only if it
      // has its own matching bass entrance. Never override edited evidence.
      if (
        source.chords.some((c) => c.start < start + 4 && ends(c) > start) ||
        !sounding.some((n) => Math.abs(n.start - start) <= 0.5 && pc(n.midi) === chord.root)
      )
        continue;
    } else if (
      !hits.some((i) => chord.tones.filter((t) => b.pitches[i].some((m) => pc(m) === t)).length >= 2)
    )
      continue;
    frames.set(start, { chord, sustained: !!b && b.pitches.filter(present).length >= 6 });
  }
  if (frames.size < source.measures * 0.7) return;
  return { frames, offsets: hits.map((j) => j / 2), colours, open, period };
}

type Pitch = NoteEvent & { midi: number };

// Several passing syllables over a held chord need not break the pad.
// Only one continuous stretch of the same pitch can ask for a breath.
export function sustainedUnison(lead: NoteEvent[], midi: number, start: number, stop: number) {
  const matching = lead
    .filter(n => hasPitch(n) && n.midi === midi && overlap(n, start, stop) > 0)
    .sort((a, b) => a.start - b.start);
  let span: { start: number; end: number } | undefined;
  let longest: typeof span;
  for (const n of matching) {
    const end = Math.min(stop, ends(n));
    if (span && n.start <= span.end) span.end = Math.max(span.end, end);
    else span = { start: Math.max(n.start, start), end };
    if (!longest || span.end - span.start > longest.end - longest.start) longest = span;
  }
  return longest && longest.end - longest.start >= .75 ? longest : undefined;
}
const section = ['S', 'A', 'T'] as const;
const targets = [71, 64, 56];
const range = (p: ScoreProject, v: ScorePart, i: number) =>
  p.arrangement!.options.ensemble?.ranges?.[section[i]] ?? v.range!;
function pitches(chord: Triad, [lo, hi]: [number, number], shift: number) {
  const list: number[] = [];
  for (let m = lo; m <= hi; m++) if (chord.tones.includes(pc(m - shift))) list.push(m);
  return list;
}

// Keep the contour as a *phrase*. Folding each low note in isolation can
// turn the same descending walk into a string of upward leaps.
function ground(source: ScorePart, bass: ScorePart, p: ScoreProject) {
  const opts = p.arrangement!.options;
  const range = opts.ensemble?.ranges?.B ?? [38, 55];
  const line = bass.notes.filter(hasPitch);
  const original = source.notes.filter(hasPitch);
  if (
    line.length !== original.length ||
    line.some(
      (n, i) =>
        Math.abs(n.start - original[i].start) > 0.25 || pc(n.midi) !== pc(original[i].midi + opts.transpose),
    )
  )
    return;
  const shift = [0, 12, -12, 24, -24].find((d) =>
    original.every((n) => {
      const m = n.midi + opts.transpose + d;
      return range[0] <= m && m <= range[1];
    }),
  );
  if (shift === undefined) return;
  bass.range = [...range];
  for (const [i, n] of line.entries()) {
    n.midi = original[i].midi + opts.transpose + shift;
    const next = line[i + 1];
    // Hold the anchor through its downbeat, but release before the next
    // consonant. Do not add attacks in the silences or flatten a pickup.
    if (next && next.start - n.start >= 1.5) n.duration = Math.max(n.duration, 1);
    n.lyric = n.duration >= 0.75 ? 'Dum' : 'dm';
  }
}

function openVoicing(sets: number[][], previous: number[], spread = false) {
  const centres = spread ? [targets[0], targets[1] + 4, targets[2] - 3] : targets;
  let best: number[] | undefined,
    cost = Infinity;
  for (const s of sets[0])
    for (const a of sets[1])
      for (const t of sets[2]) {
        const line = [s, a, t];
        if (
          s - a < 3 ||
          a - t < 3 ||
          s - a > 12 ||
          a - t > (spread ? 17 : 12) ||
          new Set(line.map(pc)).size !== 3
        )
          continue;
        const distance = line.reduce(
          (d, m, i) => d + (m - centres[i]) ** 2 + 0.25 * (m - previous[i]) ** 2,
          0,
        );
        if (distance < cost) {
          cost = distance;
          best = line;
        }
      }
  return best;
}

const response = (n: NoteEvent) =>
  n.vocalTask === 'upper-answer' || n.vocalTask === 'countervoice' || n.vocalTask === 'recorded-harmony';
const passingBeats = (tempo: number) => Math.min(1.5, (1.25 * tempo) / 60);

// A crossing is intentional only between a generated chord tone and
// a short, moving answer. Keep ordinary warnings on edits and held lines.
export function pulsePass(a: Pitch, b: Pitch, upper: ScorePart, lower: ScorePart, tempo: number) {
  const [pad, reply, line] = response(a) ? [b, a, upper] : [a, b, lower];
  const gap = Math.abs(a.midi - b.midi);
  const at = Math.floor(Math.max(a.start, b.start) / 4) * 4;
  return (
    upper.role === 'harmony' &&
    lower.role === 'harmony' &&
    pad.origin === 'arranged' &&
    reply.origin === 'arranged' &&
    pad.id.startsWith('pulse-voice-') &&
    !response(pad) &&
    response(reply) &&
    gap >= 2 &&
    gap <= 7 &&
    overlap(a, b.start, ends(b)) > 0 &&
    overlap(a, b.start, ends(b)) <= passingBeats(tempo) &&
    line.notes.some(
      (n) =>
        n.origin === 'arranged' &&
        response(n) &&
        hasPitch(n) &&
        n.midi !== reply.midi &&
        overlap(n, at, at + 4) > 0,
    )
  );
}

// A measured turn must still fit the same gap in both lines. An imported
// or subsequently edited draft can invalidate just this observation.
export function releaseTurn(source: ScoreProject, lead: ScorePart, guide: ScorePart, g: Pitch) {
  const data = source.source.analysis?.independentVocals;
  if (
    !data ||
    data.version !== 'independent-vocals-1' ||
    data.partId !== lead.id ||
    data.backingPartId !== guide.id ||
    g.origin !== 'transcribed' ||
    g.vocalDelivery ||
    guide.roleSource === 'manual' ||
    data.offsetSeconds !== source.source.analysis?.rhythm?.offsetSeconds ||
    data.bpm !== source.tempo ||
    !Array.isArray(data.releaseTurns)
  )
    return;
  const turn = data.releaseTurns.find((t) => t?.guide?.id === g.id);
  if (!turn || !Array.isArray(turn.notes) || turn.notes.length !== 2) return;
  const [top, fall] = turn.notes;
  const time = (beat: number) => 1000 * (data.offsetSeconds + (beat * 60) / data.bpm);
  if (
    !turn.notes.every(
      (n) =>
        n &&
        Number.isInteger(n.start * 4) &&
        Number.isInteger(n.duration * 4) &&
        n.duration >= 0.25 &&
        Number.isInteger(n.midi) &&
        Number.isInteger(n.supportFrames) &&
        n.supportFrames >= 8 &&
        n.sourceStartMs >= 0 &&
        n.sourceEndMs > n.sourceStartMs &&
        n.sourceEndMs > time(n.start) &&
        n.sourceStartMs < time(ends(n)) &&
        Math.abs(time(n.start) - n.sourceStartMs) <= 7500 / data.bpm + 1,
    ) ||
    top.start < ends(g) ||
    top.start > ends(g) + 0.5 ||
    ends(top) !== fall.start ||
    top.sourceEndMs > fall.sourceStartMs ||
    ends(fall) > Math.min(4 * source.measures, g.start + 2.5) ||
    top.midi <= g.midi ||
    top.midi - g.midi > 4 ||
    top.midi - fall.midi < 2 ||
    top.midi - fall.midi > 7 ||
    !vocalAnchorsMatch(guide.notes, [turn.guide], g.start, ends(fall)) ||
    !vocalAnchorsMatch(lead.notes, [], g.start, ends(fall))
  )
    return;
  if ((turn.pickup !== g.start && turn.pickup !== ends(g)) || top.start - turn.pickup < 0.25) return;
  return turn;
}

// A short answer can be absent from paired vocal layers precisely because
// the lead is resting. Require a repeated foreground figure, a matching
// statement in the backing and a local attack for *every* proposed note.
// A varying approach is an arrangement choice, not a certified transcription.
function gapAnswers(
  source: ScoreProject,
  p: ScoreProject,
  lead: ScorePart,
  voices: ScorePart[],
  fixed: Pitch[][],
  melody: Pitch[],
  frames: NonNullable<ReturnType<typeof vocalPulse>>['frames'],
) {
  const top = voices[0];
  const data = source.source.analysis?.independentVocals;
  if (
    data?.version !== 'independent-vocals-1' ||
    data.partId !== lead.id ||
    data.bpm !== source.tempo ||
    data.offsetSeconds !== source.source.analysis?.rhythm?.offsetSeconds
  )
    return 0;
  const guide = source.parts.find(
    (v) => v.id === data.backingPartId && v.role === 'harmony' && v.roleSource === 'model',
  );
  if (!guide || guide.muted || !guide.volume || top.id !== 'voice-s') return 0;
  const plain = (n: NoteEvent): n is Pitch =>
    hasPitch(n) &&
    n.origin === 'transcribed' &&
    n.velocity > 0 &&
    !n.vocalDelivery &&
    !n.sourceTuplet &&
    !n.tieTo &&
    !n.slurTo;
  const figures = (line: NoteEvent[]) =>
    line.flatMap((n, i) => {
      const notes = line.slice(i, i + 3).filter(plain);
      if (
        notes.length !== 3 ||
        new Set(notes.map((x) => x.midi)).size !== 3 ||
        notes.some(
          (x, j) => j && (x.start !== ends(notes[j - 1]) || Math.abs(x.midi - notes[j - 1].midi) > 5),
        ) ||
        ends(notes[2]) - n.start < 1 ||
        notes[2].start - n.start > 2 ||
        notes.some((x) => x.duration < 0.25)
      )
        return [];
      const [a, b, c] = notes;
      return [{ notes, at: n.start, key: [n.start % 4, a.duration, b.duration, b.midi, c.midi].join('/') }];
    });
  const calls = figures(lead.notes),
    replies = figures(guide.notes);
  const [lo, hi] = range(p, top, 0),
    shift = p.arrangement!.options.transpose;
  // The paired detector ends when the lead releases. Let an already
  // sounding section finish a step onto a locally heard chord tone only
  // when the guide also stops there. The sustain is an arrangement choice.
  const used = new Map(
    fixed.flatMap((row, i) => row.filter((n) => n.sourceRef).map((n) => [n.sourceRef!, { n, i }] as const)),
  );
  const arrivals: number[] = [];
  for (const [j, g] of guide.notes.entries()) {
    if (j < 2 || !plain(g) || used.has(g.id) || g.duration < 0.25 || g.duration > 1) continue;
    const prev = used.get(guide.notes[j - 1].id),
      before = used.get(guide.notes[j - 2].id);
    if (
      !prev ||
      !before ||
      prev.i !== before.i ||
      ends(before.n) !== prev.n.start ||
      ends(prev.n) !== g.start ||
      prev.n.vocalTask !== 'recorded-harmony' ||
      before.n.vocalTask !== 'recorded-harmony'
    )
      continue;
    const t = Math.floor(g.start / 4) * 4,
      chord = frames.get(t)?.chord;
    if (!chord?.tones.includes(pc(g.midi)) || g.start + g.duration > t + 4) continue;
    const until = Math.min(t + 4, g.start + 1.5);
    const next = guide.notes[j + 1];
    if ((next && next.start < ends(g) + 1) || melody.some((n) => overlap(n, g.start, until) > 0)) continue;
    const i = prev.i,
      midi = g.midi + shift;
    const limits = range(
      p,
      voices[i],
      section.findIndex((k) => voices[i].id.startsWith('voice-' + k.toLowerCase())),
    );
    if (
      midi < limits[0] ||
      midi > limits[1] ||
      Math.abs(midi - prev.n.midi) > 4 ||
      fixed.some((row, h) =>
        row.some(
          (n) =>
            overlap(n, g.start, until) > 0 &&
            (i === h || (i - h) * (midi - n.midi) > 0 || [1, 13].includes(Math.abs(midi - n.midi))),
        ),
      )
    )
      continue;
    const turn = releaseTurn(source, lead, guide, g);
    const follow =
      turn &&
      turn.notes.every((a) => {
        const pitch = a.midi + shift;
        return (
          pitch >= limits[0] &&
          pitch <= limits[1] &&
          !fixed.some((row, h) =>
            row.some(
              (n) =>
                overlap(n, a.start, ends(a)) > 0 &&
                (i === h || (i - h) * (pitch - n.midi) > 0 || [1, 13].includes(Math.abs(pitch - n.midi))),
            ),
          )
        );
      })
        ? turn
        : undefined;
    const pickup = follow?.pickup ?? g.start;
    fixed[i].push({
      id: 'pulse-release-' + g.id,
      start: pickup,
      duration: (follow?.notes[0].start ?? until) - pickup,
      midi,
      lyric: 'oo',
      velocity: 0.51,
      origin: 'arranged',
      vocalTask: 'upper-answer',
    });
    follow?.notes.forEach((n, j) =>
      fixed[i].push({
        id: 'pulse-turn-' + g.id + '-' + j,
        start: n.start,
        duration: n.duration,
        midi: n.midi + shift,
        lyric: 'oo',
        velocity: j ? 0.61 : 0.74,
        origin: 'arranged',
        vocalTask: 'upper-answer',
      }),
    );
    arrivals.push(g.start);
  }
  let added = arrivals.length;
  for (const line of replies) {
    if (line.notes.some((n) => arrivals.includes(n.start))) continue;
    const matches = calls.filter((x) => x.key === line.key);
    const shared = matches.find((x) =>
      replies.some((y) => x.key === y.key && x.at === y.at && x.notes[0].midi === y.notes[0].midi),
    );
    if (
      !shared ||
      !matches.some((x) => Math.abs(x.at - shared.at) >= 4 && x.notes[0].midi === shared.notes[0].midi) ||
      Math.abs(line.notes[0].midi - shared.notes[0].midi) > 4
    )
      continue;
    const end = ends(line.notes[2]);
    if (melody.some((n) => overlap(n, line.at, line.notes[2].start) > 0)) continue;
    // A lower voice may already land an octave below the final syllable.
    // Keep that recorded part; never claim the octave as another detection.
    if (
      fixed.some((row) =>
        row.some((n) =>
          line.notes.some(
            (t) =>
              t.id === n.sourceRef &&
              !(t === line.notes[2] && t.start === n.start && t.midi + shift === n.midi + 12),
          ),
        ),
      )
    )
      continue;
    const notes = line.notes.map((n, i): Pitch => ({
      id: 'pulse-answer-' + n.id,
      start: n.start,
      duration: n.duration,
      midi: shared.notes[i].midi + shift,
      velocity: i === 0 ? 0.64 : 0.56,
      origin: 'arranged',
      vocalTask: 'upper-answer',
      lyric: i === 0 ? 'Ooh' : 'oo',
    }));
    if (
      fixed[0].some((n) => overlap(n, line.at, end) > 0) ||
      notes.some(
        (n) =>
          n.midi < lo ||
          n.midi > hi ||
          melody.some((m) => overlap(m, n.start, ends(n)) > 0 && Math.abs(m.midi - n.midi) <= 1) ||
          fixed
            .slice(1)
            .some((row) => row.some((m) => overlap(m, n.start, ends(n)) > 0 && m.midi > n.midi - 2)),
      )
    )
      continue;
    fixed[0].push(...notes);
    added++;
  }
  return added;
}

// A keyboard pickup is the beginning of the next vowel. Join it to
// the downbeat only when the same singer actually has the landing.
function joinPads(
  parts: Pitch[][],
  index: number,
  pickups: Set<number>,
  melody: Pitch[],
  project: ScoreProject,
  voice: ScorePart,
) {
  const written = (n: NoteEvent) => n.id.startsWith('pulse-voice-') && !n.vocalTask && !n.sourceRef;
  const line = parts[index].sort((a, b) => a.start - b.start);
  for (let i = 1; i < line.length; i++) {
    const prev = line[i - 1],
      next = line[i];
    if (
      !written(next) ||
      !pickups.has(next.start) ||
      !written(prev) ||
      prev.midi === next.midi ||
      ends(prev) !== next.start - 0.5
    )
      continue;
    const conflicts = (n: Pitch) => overlap(n, next.start - 0.5, next.start) > 0;
    if (
      melody.some((n) => conflicts(n) && [1, 13].includes(Math.abs(n.midi - next.midi))) ||
      parts.some(
        (row, h) =>
          h !== index &&
          row.some(
            (n) =>
              conflicts(n) &&
              ((index - h) * (next.midi - n.midi) > 0 || [1, 13].includes(Math.abs(n.midi - next.midi))),
          ),
      )
    )
      continue;
    next.start -= 0.5;
    next.duration += 0.5;
  }
  let serial = 0;
  return planVocalBreaths(
    line,
    project.tempo,
    4,
    phraseLimitSeconds(project.arrangement!.options.difficulty),
    () => 'pulse-breath-' + voice.id + '-' + serial++,
    0.25,
    {
      preferReattack: true,
      editable: (n) => written(n) && n.duration <= 4,
    },
  ).notes.filter(hasPitch);
}

function revoice(
  source: ScoreProject,
  lead: ScorePart,
  p: ScoreProject,
  pulse: NonNullable<ReturnType<typeof vocalPulse>>,
  voices: ScorePart[],
  bass: ScorePart,
) {
  const { frames, offsets } = pulse;
  const shift = p.arrangement!.options.transpose;
  const fixed = voices.map((v) =>
    v.notes
      .filter(
        (n) =>
          n.sourceRef ||
          n.retainedLeadEvent ||
          n.origin !== 'arranged' ||
          !frames.has(Math.floor(n.start / 4) * 4),
      )
      .filter(hasPitch),
  );
  const melody = p.parts.find((v) => v.role === 'lead')!.notes.filter(hasPitch);
  if (!melody.length) return;
  const replies = gapAnswers(source, p, lead, voices, fixed, melody, frames);
  // Let a divided soprano desk sing a repeated instrumental gesture. Fold
  // the line together and yield to every already assigned recorded answer.
  const figures = new Set<number>();
  if (voices[0].id === 'voice-s' && voices[1]?.id === 'voice-s2') {
    const [lo, hi] = range(p, voices[1], 0);
    const breath = Math.ceil(((MIN_BREATH_SECONDS * p.tempo) / 60) * 4) / 4;
    const bars = [...pulse.colours.values()].filter((b) => frames.get(b.start)?.sustained);
    for (const g of recurringFigures(bars).values()) {
      const octave = 12 * Math.round((targets[0] - g.pitches[0] - shift) / 12);
      const notes = g.pitches.map((m, i): Pitch => ({
        id: 'pulse-figure-' + g.start + '-' + i,
        start: g.at + i / 2,
        duration: i === 3 && g.held ? 1 : 0.5,
        midi: m + shift + octave,
        velocity: i === 0 || i === 3 ? 0.7 : 0.58,
        origin: 'arranged',
        lyric: i === 0 ? 'Du' : i === 3 ? 'Oo' : 'lu',
        vocalTask: 'upper-answer',
      }));
      // A keyboard riff is optional. Give the actual singer time to
      // breathe on either side of a different line, even across the barline.
      // If the preceding vocal already landed on the pickup pitch, keep
      // that attack and leave a breath instead of immediately echoing it.
      if (
        fixed[1].some(
          (n) => n.vocalTask === 'recorded-harmony' && ends(n) === g.at && n.midi === notes[0].midi,
        )
      )
        notes.shift();
      const landing = notes.at(-1)!;
      if (g.held && fixed[1].some((n) => overlap(n, landing.start + 0.5, ends(landing) + breath) > 0))
        landing.duration = 0.5;
      if (
        fixed[0].some((n) => overlap(n, g.start, g.start + 4) > 0) ||
        fixed[1].some((n) => overlap(n, notes[0].start - breath, ends(landing) + breath) > 0) ||
        notes.some(
          (n) =>
            n.midi < lo ||
            n.midi > hi ||
            melody.some(
              (m) => overlap(m, n.start, ends(n)) > 0 && [1, 13].includes(Math.abs(m.midi - n.midi)),
            ) ||
            fixed
              .slice(2)
              .some((row) => row.some((m) => overlap(m, n.start, ends(n)) > 0 && m.midi > n.midi - 2)),
        )
      )
        continue;
      fixed[1].push(...notes);
      figures.add(g.start);
    }
  }
  const guide = source.parts.find((v) => v.id === source.source.analysis?.independentVocals?.backingPartId);
  const counters = new Set<number>();
  const descants = new Set<number>();
  if (
    guide?.role === 'harmony' &&
    guide.roleSource === 'model' &&
    !guide.muted &&
    guide.volume &&
    voices[1]?.id === 'voice-s2' &&
    currentVocalLayers(source, lead).length
  ) {
    const active = new Map([...frames].filter(([, f]) => f.sustained).map(([t, f]) => [t, f.chord.root]));
    const [lo, hi] = range(p, voices[1], 0);
    for (const [at, line] of repeatedHarmony(lead, guide, active)) {
      const fits = ({ start, duration, midi }: Pick<Pitch, 'start' | 'duration' | 'midi'>) => {
        const m = midi + shift;
        const stop = start + duration;
        if (m < lo || m > hi || melody.some((n) => overlap(n, start, stop) > 0 && Math.abs(n.midi - m) < 2))
          return false;
        return fixed.every((row, h) =>
          row.every((n) => overlap(n, start, stop) <= 0 || (h > 1 && m - n.midi >= 2 && m - n.midi !== 13)),
        );
      };
      const end = ends(line.at(-1)!);
      if (
        figures.has(at) ||
        end > at + 4 ||
        fixed[1].some((n) => overlap(n, line[0].start, end) > 0) ||
        !line.every(fits)
      )
        continue;
      if (active.has(at - 4) && !figures.has(at - 4)) {
        const pickup = backingPickup(source, lead, guide, line[0]);
        // If the approach is busy keep just the common tone. Never place
        // a pickup over another job, even in a gap between syllables.
        if (pickup) {
          const safe = [pickup, pickup.slice(-1)].find(
            (notes) => notes.every(fits) && !fixed[1].some((n) => overlap(n, notes[0].start - 0.25, at) > 0),
          );
          safe?.forEach(({ start, duration, midi }, j) =>
            fixed[1].push({
              start,
              duration,
              id: 'pulse-pickup-' + line[0].id + '-' + j,
              midi: midi + shift,
              origin: 'arranged',
              vocalTask: 'countervoice',
              lyric: j ? 'oo' : 'Oo',
              velocity: 0.55,
            }),
          );
        }
      }
      fixed[1].push(
        ...line.map((n, j): Pitch => ({
          id: 'pulse-counter-' + n.id,
          start: n.start,
          duration: n.duration,
          midi: n.midi + shift,
          origin: 'arranged',
          vocalTask: 'countervoice',
          lyric: j ? 'oo' : 'Oo',
          velocity: 0.62,
        })),
      );
      counters.add(at);
    }
    // Measured lines and established recurring gestures keep their singers.
    // Yield at an existing answer rather than doubling its first syllable.
    for (const line of stackedHarmony(source, lead)) {
      const start = line[0].start;
      const stop = ends(line.at(-1)!);
      const bar = Math.floor(start / 4) * 4;
      if (!active.has(bar) || figures.has(bar) || counters.has(bar) || descants.has(bar) || stop > bar + 4 ||
          fixed.slice(0, 2).some(row => row.some(n => overlap(n, start, stop) > 0))) continue;
      const notes: Pitch[] = [];
      for (const n of line) {
        const midi = n.midi + shift;
        if (midi < lo || midi > hi) break;
        const clash = [...melody, ...fixed.slice(2).flat()].filter(m => overlap(m, n.start, ends(n)) > 0 &&
          (midi - m.midi < 2 || midi - m.midi === 13));
        const release = Math.min(ends(n), ...clash.map(m => m.start));
        if (release - n.start >= .25)
          notes.push({ id: 'pulse-' + n.id, start: n.start, duration: release - n.start,
            midi, origin: 'arranged', vocalTask: 'countervoice', lyric: notes.length ? 'oo' : 'Oo', velocity: .6 });
        if (release < ends(n)) break;
      }
      if (new Set(notes.map(n => n.midi)).size < 2) continue;
      fixed[1].push(...notes);
      descants.add(bar);
    }
  }
  const last = [...frames.keys()].at(-1)!;
  const release = last + 4;
  const ring = ends(melody.at(-1)!);
  const tail =
    ring > release &&
    ring <= release + 2 &&
    !bass.notes.some((n) => n.start >= release) &&
    !p.chords.some((c) => c.start >= release) &&
    p.chords.some((c) => c.start < release && ends(c) >= release + 4);
  if (tail)
    for (const line of fixed) {
      for (let i = line.length - 1; i >= 0; i--)
        if (
          line[i].start >= release &&
          line[i].start < release + 4 &&
          line[i].origin === 'arranged' &&
          !line[i].sourceRef &&
          !line[i].retainedLeadEvent
        )
          line.splice(i, 1);
    }
  const parts = fixed.map((notes) => [...notes]);
  const chords: ChordEvent[] = [];
  const desks = voices.map((v) => section.findIndex((k) => v.id.startsWith('voice-' + k.toLowerCase())));
  const second = voices.map((v) => v.id.endsWith('2'));
  const labels = keyPitchNames(p.key);
  const pickups = new Set<number>();
  let passing = false;
  let previous = targets;
  let previousSpread = -Infinity;
  for (const [start, { chord, sustained }] of frames) {
    const answering = fixed.map((row) =>
      sustained ? row.filter((n) => response(n) && overlap(n, start, start + 4) > 0) : [],
    );
    const responses = answering.map((row) => (new Set(row.map((n) => n.midi)).size > 1 ? row : []));
    const soloist = responses.findIndex((row, j) => desks[j] === 0 && row.length > 0);
    const divided = soloist >= 0 && desks.lastIndexOf(0) !== desks.indexOf(0);
    // Open up space when the same desk moves between a sung response
    // and a countermelody. Keep the register through hand-offs, ending
    // at a break in the actual lines or the sustained accompaniment.
    const joins =
      divided &&
      responses[soloist].some((n) => n.vocalTask === 'recorded-harmony') &&
      responses[soloist].some((n) => n.vocalTask !== 'recorded-harmony');
    const spread = joins || (start === previousSpread + 4 && answering.some((row) => row.length));
    if (spread) previousSpread = start;
    const reach = spread && !p.arrangement!.options.ensemble?.ranges?.A;
    const sets = section.map((_, i) => {
      const v = voices[spread && i === 2 ? desks.lastIndexOf(i) : desks.indexOf(i)];
      const [lo, hi] = range(p, v, i);
      return pitches(chord, [lo, i === 1 && reach ? hi + 2 : hi], shift);
    });
    // Keep the upper chord together over a low anchor when one singer
    // has a moving line. Only an actually assigned phrase changes the bed.
    const preferred = openVoicing(sets, previous, spread);
    if (!preferred) return;
    previous = preferred;
    const root = pc(chord.root + shift);
    chords.push({
      start,
      duration: start === last && tail ? 8 : 4,
      pitches: chord.tones.map((m) => pc(m + shift - root) + root + 48),
      symbol: labels[root] + (chord.third === 3 ? 'm' : ''),
    });
    const moving = frames.get(start + 4);
    const changesQuality = pulse.open.has(start);
    const pickup =
      moving &&
      moving.chord.root !== chord.root &&
      bass.notes.some(
        (n) =>
          hasPitch(n) && Math.abs(n.start - start - 3.5) < 0.2 && pc(n.midi - shift) === moving.chord.root,
      );
    if (pickup && sustained && moving?.sustained) pickups.add(start + 4);
    const closing = tail && start === last;
    const active = melody.filter((n) => overlap(n, start, start + (closing ? 8 : 4)) > 0);
    const busy = fixed.map((row) => row.some((n) => overlap(n, start, start + 4) > 0));
    const quiet = active.reduce((d, n) => d + overlap(n, start, start + 4), 0) < 1.5;
    // Reserve all recorded replies first. The second desk can sustain
    // through the short chords of the first desk or answer in the gaps.
    for (const [j, v] of voices.entries()) {
      const figure = figures.has(start) || counters.has(start) || descants.has(start);
      if ((j === 1 && figure) || (divided && j === soloist)) continue;
      const i = desks[j];
      const partner = voices.findIndex((_, h) => desks[h] === i && h !== j);
      const takeOver = partner >= 0 && busy[partner];
      // Keep one sustained singer even if the other has an answer.
      // An isolated reply no longer cancels an entire desk for the bar.
      const featured =
        takeOver &&
        fixed[partner].some(
          (n) => n.vocalTask === 'upper-answer' && n.start >= start && n.start < start + 4 && n.duration >= 1,
        );
      const carry = divided && partner === soloist && !busy[j];
      const hold =
        carry || (j === 0 && figure) || (sustained && (second[j] ? !takeOver : featured && !busy[j]));
      const [lo, hi] = range(p, v, i);
      const choices = pitches(chord, [lo, reach && i === 1 && !second[j] ? hi + 2 : hi], shift);
      const settle = start + offsets.at(-1)!;
      const clear = (h: number) => !fixed[h].some((n) => overlap(n, settle - 0.125, release + 4) > 0);
      const ringOut =
        closing &&
        ((release + 4 - settle) * 60) / p.tempo <= phraseLimitSeconds(p.arrangement!.options.difficulty) &&
        clear(j) &&
        (second[j] || partner < 0 || !clear(partner));
      const candidate = (at: number, duration: number, pad: boolean, finish = false) => {
        const target =
          carry && changesQuality && at >= start + 2 && pc(preferred[i] - shift) === chord.tones[1]
            ? (choices
                .filter((m) => pc(m - shift) === chord.root)
                .sort((a, b) => Math.abs(a - preferred[i]) - Math.abs(b - preferred[i]))[0] ?? preferred[i])
            : preferred[i];
        // A passing syllable at the release should not flip both singers
        // into a different inversion for an entire short chord.
        if (!pad) {
          for (const n of active.concat(...fixed)) {
            if (
              [1, 13].includes(Math.abs(n.midi - target)) &&
              n.start >= at + 0.5 &&
              n.start < at + duration &&
              at + duration - n.start <= 0.5
            )
              duration = Math.floor(n.start * 4) / 4 - at;
          }
        }
        if (pad && !finish && duration >= 2) {
          const stop = at + duration;
          const conflicts = active.filter(
            (n) => overlap(n, at, stop) > 0 && [1, 13].includes(Math.abs(n.midi - target)),
          );
          if (conflicts.length) {
            const last = Math.ceil(Math.max(...conflicts.map(ends)) * 4) / 4;
            const first = Math.floor(Math.min(...conflicts.map((n) => n.start)) * 4) / 4;
            if (stop - last >= 2) {
              at = last;
              duration = stop - at;
            } else if (first - at >= 2) duration = first - at;
          }
        }
        const stop = at + duration;
        if (fixed[j].some((n) => overlap(n, at - 0.125, stop + 0.125) > 0)) return;
        const peers = parts.flatMap((notes, h) =>
          h === j ? [] : notes.filter((n) => overlap(n, at, stop) > 0).map((n) => ({ n, h })),
        );
        const neighbours = parts[j].filter((n) => ends(n) > at - 2 && n.start < stop + 2);
        const prev = neighbours
          .filter((n) => ends(n) <= at)
          .sort((a, b) => ends(a) - ends(b))
          .at(-1);
        const fitsStack = (m: number) => {
          let crossed = 0;
          for (const { h, n } of peers) {
            const gap = Math.abs(m - n.midi);
            if (gap === 1 || gap === 13) return false;
            if ((j - h) * (m - n.midi) <= 0) continue;
            if (!responses[h].includes(n) || gap > 7 || (desks[h] !== i && !(i === 1 && desks[h] === 0)))
              return false;
            crossed += overlap(n, at, stop);
          }
          return crossed <= passingBeats(p.tempo);
        };
        // Only the final short accent may touch above a default alto
        // tessitura. Check both sides and leave recovery before another.
        const reachAccent =
          !pad &&
          !finish &&
          at === settle &&
          duration <= passingBeats(p.tempo) &&
          prev &&
          !parts[j].some((n) => n.midi > hi && ends(n) > at - 3 && n.start <= at);
        const candidates = choices.filter(
          (m) =>
            (m <= hi || reachAccent) &&
            !(
              changesQuality &&
              (finish || (at >= start + 2 && at < start + 3.5)) &&
              pc(m - shift) === chord.tones[1]
            ) &&
            fitsStack(m) &&
            neighbours.every((n) => Math.abs(n.midi - m) <= (n.midi > hi || m > hi ? 5 : 9)),
        );
        // An inner hold that shadows a lead attack is quite different
        // from two singers resolving together on a passing syllable.
        const exposed = pad && !finish && partner >= 0 && i > 0 && divided;
        const doubled = (m: number) => active.reduce(
          (t, n) => t + (m === n.midi ? Math.max(0, overlap(n, at, stop)) : 0), 0);
        const cost = (m: number) =>
          (exposed ? 8 * Math.max(0, doubled(m) - .5) +
            4 * Math.max(0, Math.abs(m - (prev?.midi ?? m)) - 5) : 0) +
          (finish ? 3 : 1.35) * Math.abs(m - target) +
          0.25 * Math.abs(m - (prev?.midi ?? m)) +
          // The first pad after a counterline should land within a fourth
          // when the chord offers an equally usable inversion.
          (pad && prev && response(prev) ? 3 * Math.max(0, Math.abs(prev.midi - m) - 5) : 0) +
          active.reduce(
            (a, n) =>
              a +
              Math.max(0, overlap(n, at, stop)) *
                ([1, 13].includes(Math.abs(m - n.midi)) ? 24 : m === n.midi ? 2 : 0),
            0,
          ) +
          Math.max(
            0,
            ...peers.map(({ n, h }) =>
              desks[h] !== i && !responses[h].includes(n) && pc(n.midi) === pc(m)
                ? n.midi === m
                  // With a high reply the lower alto can already be on the
                  // tenor target. Prefer another chord tone over a sustained
                  // three-singer unison. Keep pickups and the cadence free.
                  ? 4 + (divided && i === 2 && desks[h] === 1 && !finish ? 8 * Math.min(1, overlap(n, at, stop)) : 0)
                  : 2
                : 0,
            ),
          );
        const midi = candidates.sort((a, b) => cost(a) - cost(b))[0];
        if (
          midi == null ||
          active.some((n) => [1, 13].includes(Math.abs(midi - n.midi)) && overlap(n, at, stop) >= 0.5)
        )
          return;
        if (changesQuality && at < start + 2 && stop > start + 2 && pc(midi - shift) === chord.tones[1]) {
          duration = start + 2 - at;
        }
        const block = exposed && sustainedUnison(active, midi, at, at + duration);
        if (block) {
          // If the chord has no better inversion, let the moving singer
          // take over. Keep a real sung phrase on one side of the breath.
          const before = Math.floor(block.start * 4) / 4 - at;
          const resume = Math.ceil(block.end * 4) / 4;
          if (before >= 1 && before >= at + duration - resume) duration = before;
          else if (at + duration - resume >= 1) {
            duration = at + duration - resume;
            at = resume;
          }
        }
        // Don't trade the short supporting vowel before an answer for
        // a large last-moment jump. Give the answering singer a breath.
        if (exposed) {
          const next = fixed[j].find(n => n.start >= at + duration && n.start - at - duration <= 1);
          if (next && Math.abs(next.midi - midi) >= 7) {
            duration = Math.min(duration, next.start - 1.25 - at);
            if (duration < 1) return;
          }
        }
        const crossing = peers.some(
          ({ h, n }) => (j - h) * (midi - n.midi) > 0 && overlap(n, at, at + duration) > 0,
        );
        const velocity = (finish ? 0.56 : pad ? 0.54 : second[j] ? 0.47 : 0.64) * (quiet ? 1.05 : 0.94);
        const note: Pitch = {
          id: 'pulse-' + v.id + '-' + at,
          midi,
          start: at,
          duration,
          velocity,
          origin: 'arranged',
          lyric: pad ? 'Oo' : i === 2 ? 'Dm' : 'Du',
          ...(!pad && { vocalTask: 'inner-pulse' as const }),
        };
        return { note, crossing };
      };
      const put = (at: number, duration: number, pad: boolean, finish = false, prior?: Pitch) => {
        let choice = candidate(at, duration, pad, finish);
        // If the early return forces a large leap, compare the next real
        // accent. The recorded answer stays put, only its optional pad moves.
        if (prior && (!choice || Math.abs(prior.midi - choice.note.midi) >= 7)) {
          const next = offsets.map((t) => start + t).find((t) => t > at && at + duration - t >= 1);
          if (next != null) {
            const later = candidate(next, at + duration - next, pad, finish);
            if (later && Math.abs(prior.midi - later.note.midi) <= 5) choice = later;
          }
        }
        if (!choice) return;
        if (choice.crossing) passing = true;
        parts[j].push(choice.note);
      };
      if (hold) {
        // Leave a breath around the recorded reply rather than dropping
        // the entire supporting part because of one syllable in this bar.
        const answer =
          carry &&
          changesQuality &&
          responses[partner].some((n) => n.start >= settle && n.vocalTask === 'upper-answer');
        const limit = ringOut || answer ? settle - 0.5 : start + 3.5;
        // Include an answer starting right on the cutoff. Otherwise the
        // collision check rejects the whole sustain instead of releasing it.
        const line = fixed[j].filter((n) => overlap(n, start, limit + 0.5) > 0);
        const enter = line.length ? Math.max(start, ...line.map((n) => ends(n))) + 0.5 : start;
        const before = Math.min(limit, ...line.map((n) => n.start - 0.5));
        if (before - start >= 1 && before - start >= limit - enter) put(start, before - start, true);
        else if (limit - enter >= 1)
          put(
            enter,
            limit - enter,
            true,
            false,
            line.find((n) => ends(n) === enter - 0.5),
          );
        // A semitone on a pickup should not silence the pad for a whole bar.
        // Retry on a measured accent without displacing a recorded singer.
        if (!line.length && !parts[j].some((n) => overlap(n, start, limit) > 0)) {
          for (const offset of offsets) {
            if (offset <= 0 || start + offset > limit - 1) continue;
            const count = parts[j].length;
            put(start + offset, limit - start - offset, true);
            if (parts[j].length > count) break;
          }
        }
        if (answer && !ringOut) put(settle, start + 4 - settle, false);
      } else {
        for (const [k, offset] of offsets.entries()) {
          if (ringOut && start + offset >= settle) continue;
          const width = (offsets[k + 1] ?? 4) - offset;
          if (i === 0 && k > 0 && busy[j] && quiet) continue;
          if (changesQuality && offset >= 2 && busy[partner] && i === 0) continue;
          put(
            start + offset,
            changesQuality && offset >= 2 && k === offsets.length - 1 ? width : Math.min(1, width - 0.5),
            false,
          );
        }
      }
      if (ringOut) put(settle, release + 4 - settle, true, true);
    }
  }
  for (const [j] of parts.entries()) parts[j] = joinPads(parts, j, pickups, melody, p, voices[j]);
  if (parts.some((line) => !line.length)) return;
  return { parts, chords, tail, replies, passing, figures: figures.size, counters: counters.size, descants: descants.size };
}

// Run only on the new generated accompaniment. Accepted bars, range edits,
// alternate engines, hand-written attacks and linked tails keep their own path.
export function writePulseChoir(source: ScoreProject, p: ScoreProject) {
  const meta = p.arrangement!,
    opts = meta.options;
  if (
    opts.engine !== 'groove' ||
    opts.groovePhrasing !== 'pulse' ||
    opts.vocalWriting !== 'ensemble-2' ||
    opts.ensemble?.Solo !== 1 ||
    opts.ensemble.B !== 1 ||
    opts.ensemble.Bar ||
    !opts.divisi?.length ||
    opts.difficulty === 'easy' ||
    opts.recordingFeel ||
    opts.vocalSplit ||
    opts.sopranoPhrase ||
    opts.bassDevelopment ||
    opts.accompanimentIds?.length ||
    meta.locks?.length
  )
    return false;
  const lead = source.parts.find((v) => v.id === opts.leadPartId);
  const original = source.parts.find((v) => v.id === opts.bassPartId && v.role === 'bass');
  const bass = p.parts.find((v) => v.role === 'bass');
  const voices = p.parts.filter((v) => v.role === 'harmony');
  if (
    !lead ||
    !original ||
    !bass ||
    voices.some((v) => !v.range || !/^voice-[sat]2?$/.test(v.id)) ||
    section.some((k) => !voices.some((v) => v.id === 'voice-' + k.toLowerCase())) ||
    [...voices, bass].some(
      (v) =>
        v.symbols?.length ||
        v.notes.some(
          (n) =>
            n.origin !== 'arranged' ||
            n.tieTo ||
            n.slurTo ||
            n.sourceTuplet ||
            n.writtenPitch ||
            n.ornament ||
            n.graceBefore?.length ||
            !hasPitch(n),
        ),
    )
  )
    return false;
  const pulse = vocalPulse(source, lead, original);
  if (!pulse) return false;
  const plan = revoice(source, lead, p, pulse, voices, bass);
  if (!plan) return false;
  ground(original, bass, p);
  if (
    measuredGroove({
      ...p,
      parts: [bass, ...source.parts.filter((v) => v.role === 'percussion' && v.volume && !v.muted)],
    })
  )
    meta.sungGrid = 'straight-sixteenth';
  const reaches: string[] = [];
  voices.forEach((v, j) => {
    v.notes = plan.parts[j].sort((a, b) => a.start - b.start);
    if (v.id !== 'voice-a' || opts.ensemble?.ranges?.A) return;
    const high = plan.parts[j].filter((n) => n.midi > v.range![1]);
    if (!high.length || !high.every((n) => n.id.startsWith('pulse-voice-'))) return;
    const peak = Math.max(...high.map((n) => n.midi));
    v.range = [v.range![0], peak];
    reaches.push(
      `${v.shortName} 有 ${high.length} 个短重音上探到 ${pitchName(peak)}，排练时请试唱。可在编制中指定女低音域。`,
    );
  });
  const other: ChordEvent[] = [];
  for (const c of p.chords) {
    // Retain slices before/after an uncorroborated change.
    let pos = c.start;
    for (const step of plan.chords) {
      if (step.start >= ends(c) || ends(step) <= pos) continue;
      if (pos < step.start) other.push({ ...c, start: pos, duration: step.start - pos });
      pos = ends(step);
    }
    if (pos < ends(c)) other.push({ ...c, start: pos, duration: ends(c) - pos });
  }
  p.chords = [...other, ...plan.chords].sort((a, b) => a.start - b.start);
  const replies = voices.flatMap((v) => v.notes.filter((n) => n.vocalTask === 'recorded-harmony'));
  meta.report.changes = [
    '保留主唱的音高和起拍，短和弦按录音中的反复重音分句，分部在铺底段持续发声。',
    '分部保留了 ' + replies.length + ' 个录音和声候选音，其他伴唱按反复段落的和声编写。',
    ...(plan.replies ? ['女高根据录音里的短句，在主唱的空档接唱了 ' + plan.replies + ' 句。'] : []),
    ...(plan.figures ? ['女高二部在 ' + plan.figures + ' 个小节中接唱了伴奏里反复出现的高音短句。'] : []),
    ...(plan.counters ? ['女高二部在 ' + plan.counters + ' 个小节中接唱了反复出现的伴唱线条。'] : []),
    ...(plan.descants ? ['女高二部在 ' + plan.descants + ' 个小节里根据录音中主唱上方的声音编写了应答。'] : []),
    ...(plan.passing ? ['接唱时允许应答声部短暂越过和弦声部，铺底声部保持原来的音区。'] : []),
    ...reaches,
    ...(plan.tail ? ['分部从末句的最后一个重音延续到收尾。'] : []),
  ];
  return true;
}
