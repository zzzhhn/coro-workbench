import type {
  ArrangementOptions,
  BackingPhrase,
  InstrumentalFigure,
  NoteEvent,
  ScorePart,
  ScoreProject,
} from './types';
import type { JazzSlot } from './jazzComping';
import { hasPitch } from './vocalDelivery';
import { awkwardVocalLeap } from './vocalBreathing';
import { parseChord, withoutSlashBass } from './chordSymbols';

type Singer = 'S' | 'A' | 'T';
type Pitched = NoteEvent & { midi: number };
type Line = {
  key: Singer;
  kind: BackingPhrase['kind'] | 'lift' | InstrumentalFigure['kind'];
  notes: Pitched[];
  inferred: number;
  handoff?: MusicalTime;
  support?: Pitched[];
};
type MusicalTime = Pick<NoteEvent, 'start' | 'duration'>;
const end = (n: MusicalTime) => n.start + n.duration;
const overlap = (a: MusicalTime, b: MusicalTime) => Math.min(end(a), end(b)) - Math.max(a.start, b.start);
const eps = 1e-5;

function trace(source: ScoreProject, lead: ScorePart) {
  const data = source.source.analysis?.backingPhrases;
  if (
    data?.version !== 'sung-phrases-1' ||
    data.partId !== lead.id ||
    !Array.isArray(data.phrases) ||
    data.phrases.length > source.measures * 4 ||
    source.timeSignature.join('/') !== '4/4'
  )
    return;
  const written = source.parts
    .filter((p) => p.role === 'harmony')
    .flatMap((p) => p.notes.filter((n) => n.origin === 'manual'));
  const sung = lead.notes.filter((n) => n.midi !== null).sort((a, b) => a.start - b.start);
  // Check the complete local performance, not the project revision. A
  // lyric correction keeps the timing, a new attack or spoken edit does not.
  function aligned(anchors: BackingPhrase['anchors'], a: number, b: number) {
    const touches = (n: NoteEvent) => n.start < b - eps && end(n) > a + eps;
    if (!Array.isArray(anchors) || !anchors.length || written.some(touches)) return;
    const now = sung.filter(touches);
    if (
      now.length === anchors.length &&
      now.every((n, i) => {
        const old = anchors[i];
        return (
          hasPitch(n) &&
          n.velocity > 0 &&
          n.id === old?.id &&
          n.midi === old.midi &&
          n.start === old.start &&
          n.duration === old.duration
        );
      })
    )
      return now;
  }
  return { data, aligned };
}

export function currentPhrases(source: ScoreProject, lead: ScorePart): BackingPhrase[] {
  const window = trace(source, lead);
  if (!window) return [];
  return window.data.phrases
    .filter((p) => {
      if (
        !p ||
        !['parallel', 'turn', 'swell'].includes(p.kind) ||
        !Array.isArray(p.notes) ||
        p.notes.length < (p.kind === 'swell' ? 1 : 3) ||
        p.notes.length > 256 ||
        !p.notes.every(
          (n, i) =>
            n &&
            Number.isInteger(n.midi) &&
            n.midi >= 48 &&
            n.midi <= 76 &&
            typeof n.observed === 'boolean' &&
            Number.isFinite(n.start) &&
            n.start >= 0 &&
            n.duration > 0 &&
            Number.isFinite(n.duration) &&
            end(n) <= source.measures * 4 + eps &&
            (!i || end(p.notes[i - 1]) <= n.start + eps),
        ) ||
        p.notes.filter((n) => n.observed).length < (p.kind === 'parallel' ? 2 : p.notes.length)
      )
        return false;
      const a = p.notes[0].start,
        b = end(p.notes.at(-1)!);
      const now = window.aligned(p.anchors, a, b);
      return (
        now &&
        (p.kind !== 'parallel' || p.notes.every((n) => now.some((s) => Math.abs(s.start - n.start) < eps)))
      );
    })
    .sort((a, b) => a.notes[0].start - b.notes[0].start);
}

const limits: Record<Singer, [number, number]> = { S: [60, 76], A: [55, 69], T: [48, 64] };
const center = { S: 68, A: 62, T: 56 };
const rub = (a: number, b: number) => [1, 13].includes(Math.abs(a - b));

// Make space only in the automatic comping. A brief neighbour tone is
// idiomatic; holding it next to the new tune for most of a syllable is not.
function voiceAround(
  tune: Pitched[],
  lead: Pitched[],
  slots: JazzSlot[],
  backing: ScorePart[],
  baritone: Pitched[],
  options: ArrangementOptions,
) {
  const [s, a, t, bass] = backing.map((p) => p.notes.filter(hasPitch));
  const lines = [s, a, t, baritone, bass];
  const keys = ['S', 'A', 'T', 'B'] as const;
  for (const [i, key] of keys.entries()) {
    const notes = lines[i];
    const [low, high] =
      options.ensemble?.ranges?.[key] ?? (key === 'B' ? [47, 60] : (backing[i].range ?? limits[key]));
    for (const [j, n] of notes.entries()) {
      if (
        n.origin !== 'arranged' ||
        n.tieTo ||
        notes[j - 1]?.tieTo === n.id ||
        !tune.some((m) => rub(n.midi, m.midi) && overlap(m, n) >= 0.375 - eps)
      )
        continue;
      const slot = slots.find((c) => c.start <= n.start + eps && c.end >= end(n) - eps);
      if (!slot) continue;
      const pcs = new Set([...slot.pitches, ...(parseChord(slot.symbol)?.pitches ?? [])].map((m) => m % 12));
      const above = lines
        .slice(0, i)
        .flat()
        .filter((m) => overlap(m, n) > eps);
      const below = lines
        .slice(i + 1)
        .flat()
        .filter((m) => overlap(m, n) > eps);
      const others = [...above, ...below, ...lead, ...tune].filter((m) => overlap(m, n) > eps);
      const near = [notes[j - 1], notes[j + 1]].filter((m) => m && overlap(m, n) >= -1);
      let best = Infinity,
        pitch = n.midi;
      for (let m = Math.max(low, n.midi - 5); m <= Math.min(high, n.midi + 5); m++) {
        if (
          !pcs.has(m % 12) ||
          above.some((o) => o.midi < m) ||
          below.some((o) => o.midi > m) ||
          others.some((o) => rub(m, o.midi) && overlap(o, n) >= 0.375 - eps) ||
          near.some((o) => Math.abs(m - o.midi) > 7)
        )
          continue;
        const cost =
          Math.abs(m - n.midi) +
          near.reduce((sum, o) => sum + 0.35 * Math.abs(m - o.midi), 0) +
          others.reduce((sum, o) => sum + overlap(o, n) * (m === o.midi ? 3 : rub(m, o.midi) ? 6 : 0), 0);
        if (cost < best) {
          best = cost;
          pitch = m;
        }
      }
      n.midi = pitch;
    }
  }
}

// An arranged upper third is a writing decision, never a detected singer.
// Anchor both ends to the actual harmony. An intervening passing third
// must connect by step and make a complete, unbroken word group.
function liftRefrains(
  placed: Line[],
  lead: Pitched[],
  slots: JazzSlot[],
  options: ArrangementOptions,
  backing: ScorePart[],
  tempo: number,
) {
  const [lo, hi] = options.ensemble?.ranges?.S ?? limits.S;
  const top = backing[0];
  const lifts: Line[] = [];
  for (const line of placed) {
    if (line.kind !== 'parallel' || line.key === 'S') continue;
    const pairs = line.notes.map((n) => ({
      n,
      solo: lead.find(
        (m) => Math.abs(n.start - m.start) < eps && m.lyric && [3, 4].includes(m.midi - n.midi),
      ),
      slot: slots.find((s) => s.start <= n.start && n.start < s.end),
    }));
    for (let i = 2; i < pairs.length; i++) {
      const cell = pairs.slice(i - 2, i + 1);
      const section = cell[0].slot?.section;
      if (
        section?.kind !== 'chorus' ||
        section.energy < 3 ||
        cell.some(
          ({ n, solo, slot }, j) =>
            !solo ||
            slot?.section.id !== section.id ||
            n.duration < 0.75 ||
            n.duration > 1.5 ||
            (j > 0 &&
              (Math.abs(n.start - end(cell[j - 1].n)) > eps ||
                ![1, 2].includes(n.midi - cell[j - 1].n.midi) ||
                ![1, 2].includes(solo.midi - (cell[j - 1].solo?.midi ?? 0)))),
        ) ||
        cell[0].n.lyric?.startsWith('-') ||
        cell[2].n.lyric?.endsWith('-')
      )
        continue;
      const window = { start: cell[0].n.start, duration: end(cell[2].n) - cell[0].n.start };
      const others = [...placed, ...lifts].filter((p) => p.key === 'S').flatMap((p) => p.notes);
      if (others.some((n) => overlap(n, window) > eps)) continue;
      const notesInBed = backing.flatMap((p) => p.notes.filter(hasPitch));
      const optionsByNote = cell.map(({ n, solo, slot }, j) => {
        const chord = new Set(
          [...slot!.pitches, ...(parseChord(slot!.symbol)?.pitches ?? [])].map((m) => m % 12),
        );
        return [solo!.midi + 3, solo!.midi + 4].filter(
          (m) =>
            m >= lo &&
            m <= hi &&
            (j === 1 || chord.has(m % 12)) &&
            !notesInBed.some((o) => rub(o.midi, m) && overlap(n, o) >= 0.375 - eps) &&
            ![...lead, ...placed.flatMap((p) => p.notes)].some(
              (o) => overlap(n, o) > eps && (o.midi === m || rub(o.midi, m)),
            ),
        );
      });
      const choices = optionsByNote[0].flatMap((a) =>
        optionsByNote[1].flatMap((b) =>
          optionsByNote[2]
            .filter((c) => [1, 2].includes(b - a) && [1, 2].includes(c - b))
            .map((c) => [a, b, c]),
        ),
      );
      const pitches =
        choices.find((ns) => ns[1] - ns[0] === cell[1].solo!.midi - cell[0].solo!.midi) ?? choices[0];
      if (!pitches) continue;
      const notes = cell.map(({ n }, j) => ({
        ...n,
        midi: pitches[j],
        velocity: n.velocity * 0.86,
        id: 'answer-lift-S-' + n.start,
      }));
      const neighbours = [...others, ...notes].sort((a, b) => a.start - b.start);
      if (
        neighbours.some((n, j) => {
          const last = neighbours[j - 1];
          if (!last || !(notes.includes(n) || notes.includes(last))) return false;
          const gap = n.start - end(last);
          return awkwardVocalLeap(top, last, n, gap, (gap * 60) / tempo, 4);
        })
      )
        continue;
      // Take over the groove at a real word-group boundary and keep it
      // until the answering line breathes. No extra attacks are invented.
      let left = i - 2,
        right = i;
      const connected = (j: number) =>
        ((line.notes[j].start - end(line.notes[j - 1])) * 60) / tempo < 0.3 - eps;
      while (left > 0 && connected(left)) left--;
      while (right + 1 < line.notes.length && connected(right + 1)) right++;
      const start = line.notes[left].start;
      const handoff = { start, duration: end(line.notes[right]) - start };
      lifts.push({ kind: 'lift', key: 'S', notes, inferred: 0, handoff });
      break;
    }
  }
  return lifts;
}

/** Keep one singer on a whole response. A higher line can take the
 * first desk, handing off *all* adjacent comping attacks, never half a tie. */
export function handOffPhrases(
  placed: Line[],
  backing: ScorePart[],
  parts: Record<Singer, NoteEvent[]>,
  options: ArrangementOptions,
  tempo: number,
) {
  for (const { key, notes } of placed) parts[key].push(...notes);
  // Try extra colours last. The first alto may take a high answering
  // line only if the other alto can actually inherit the whole strum.
  const extra: Line[] = placed.flatMap(({ support }) =>
    support ? [{ key: 'A', notes: support, kind: 'answer', inferred: 0 }] : [],
  );
  let duets = 0;
  for (const line of [...placed, ...extra]) {
    const { key, notes, handoff } = line;
    const first = backing[['S', 'A', 'T'].indexOf(key)];
    const [lo, hi] = options.ensemble?.ranges?.[key] ?? first.range ?? limits[key];
    const [low, high] = options.ensemble?.ranges?.[key] ?? limits[key];
    if (notes.some((n) => n.midi < lo || n.midi > hi)) continue;
    const span = handoff ?? { start: notes[0].start, duration: end(notes.at(-1)!) - notes[0].start };
    const pulse = first.notes.filter(hasPitch).filter((n) => overlap(span, n) > eps);
    if (
      !pulse.length ||
      pulse.some(
        (n) =>
          n.midi < low ||
          n.midi > high ||
          n.tieTo ||
          n.origin !== 'arranged' ||
          n.id.startsWith('answer-') ||
          first.notes.some((m) => m.tieTo === n.id),
      )
    )
      continue;
    const higher = notes.filter((n) => pulse.some((m) => overlap(n, m) > eps && n.midi > m.midi));
    if (higher.length * 2 < notes.length) continue;
    const exchange = (track: NoteEvent[], out: Pitched[], into: Pitched[]) => {
      const moving = new Set<NoteEvent>(out);
      const result = track
        .filter((n) => !moving.has(n))
        .concat(into)
        .sort((a, b) => a.start - b.start);
      const pitched = result.filter(hasPitch);
      for (let j = 1; j < pitched.length; j++) {
        const left = pitched[j - 1],
          right = pitched[j],
          gap = right.start - end(left);
        if (gap < -eps || awkwardVocalLeap(first, left, right, gap, (gap * 60) / tempo, 4)) return;
      }
      return result;
    };
    const main = exchange(first.notes, pulse, notes);
    const split = exchange(parts[key], notes, pulse);
    if (main && split) {
      first.notes = main;
      parts[key] = split;
      if (extra.includes(line)) duets++;
    }
  }
  return duets;
}

export function singPhrase(phrase: BackingPhrase, key: Singer, solo: Pitched[], shift: number, energy: number) {
  const turn = phrase.kind === 'turn';
  const underlay = phrase.notes.map((n) =>
    phrase.kind !== 'parallel' ? undefined : solo.find((s) => Math.abs(s.start - n.start) < eps),
  );
  const triplet = turn && phrase.notes.slice(0, 3).every((n) => Math.abs(n.duration - 1 / 3) < eps);
  return phrase.notes.map((n, i): Pitched => {
    const prev = phrase.notes[i - 1];
    const attack = !prev || n.start - end(prev) > 0.35;
    const word = underlay[i]?.lyric;
    const partial = (attack && word?.startsWith('-')) || (word?.endsWith('-') && !underlay[i + 1]?.lyric);
    const lyric = partial ? 'Ooh' : word || (attack ? (phrase.kind === 'swell' ? 'Ah' : 'Ooh') : undefined);
    // A choral answer sits in front of the plucked attacks. Let the
    // leading consonant speak and let the tail fall away as a phrase.
    const gesture = attack ? 0.04 : i === phrase.notes.length - 1 ? -0.045 : 0;
    const velocity = Math.min(0.92, (0.63 + energy * 0.042 + gesture) * (turn ? 1.16 : n.observed ? 1 : 0.9));
    const note: Pitched = {
      id: 'answer-line-' + key + '-' + n.start,
      start: n.start,
      duration: n.duration,
      midi: n.midi + shift,
      origin: 'arranged',
      velocity,
      lyric,
    };
    if (word && word === lyric && underlay[i]?.lyricReading) note.lyricReading = underlay[i]?.lyricReading;
    if (triplet && i < 3)
      note.sourceTuplet = {
        group: 'turn-' + key + '-' + phrase.notes[0].start,
        index: i,
        count: 3,
        actual: 3,
        normal: 2,
        type: 'eighth',
        dots: 0,
      };
    return note;
  });
}

/** Use the less prominent, sustained colours for a second moving line.
 * This is a voicing decision, never an extra detected vocal part. */
function answerPartner(
  descant: Pitched[],
  tones: Set<number>,
  root: number,
  voices: Pitched[],
  lead: Pitched[],
  support: number[][],
  transpose: number,
): Pitched[] | undefined {
  const candidates = descant.map((n, i) => {
    const pcs = support[i].map((p) => (p + transpose + 120) % 12);
    return [3, 4, 5, 2].flatMap((distance) => {
      const midi = n.midi - distance;
      const pc = midi % 12;
      const rank = pcs.indexOf(pc);
      if (rank < 0 || (!tones.has(pc) && ![2, 5].includes((midi - root + 120) % 12))) return [];
      if (
        voices.some((m) => overlap(n, m) > 0.16 && rub(m.midi, midi)) ||
        lead.some((m) => overlap(n, m) > 0.3 && m.midi === midi)
      )
        return [];
      return [{ midi, cost: rank * 0.3 + Math.abs(3.5 - distance) }];
    });
  });
  const paths = candidates[0].flatMap((left) =>
    candidates[1]
      .filter((right) => {
        const delta = right.midi - left.midi;
        return (
          Math.abs(delta) <= 5 &&
          delta * (descant[1].midi - descant[0].midi) > 0 &&
          (tones.has(left.midi % 12) || tones.has(right.midi % 12))
        );
      })
      .map((right) => ({ cost: left.cost + right.cost, pitches: [left.midi, right.midi] })),
  );
  const best = paths.sort((a, b) => a.cost - b.cost)[0];
  return (
    best &&
    descant.map((n, i) => ({
      ...n,
      id: n.id + '-inner',
      midi: best.pitches[i],
      velocity: n.velocity * 0.82,
    }))
  );
}

// After vocal lines have their seats, borrow only the remaining singers.
// An arpeggio must transfer intact. A high instrumental swell gives the
// choir an entry and colour, not a warrant to transcribe another singer.
function interpretFigures(
  source: ScoreProject,
  original: ScorePart,
  lead: Pitched[],
  options: ArrangementOptions,
  slots: JazzSlot[],
  backing: ScorePart[],
  ready: Singer[],
  baritone: Pitched[],
  placed: Line[],
) {
  const window = trace(source, original);
  const figures = window?.data.figures;
  if (!window || !Array.isArray(figures) || figures.length > source.measures * 2) return;
  const fixed = [...lead, ...baritone, ...backing.flatMap((p) => p.notes.filter(hasPitch))];
  const occupied = (k: Singer) => placed.filter((p) => p.key === k).flatMap((p) => p.notes);
  function fits(key: Singer, notes: Pitched[]) {
    if (!ready.includes(key)) return false;
    const [lo, hi] = options.ensemble?.ranges?.[key] ?? limits[key];
    const part = backing[['S', 'A', 'T'].indexOf(key)];
    if (notes.some((n) => n.midi < lo || n.midi > hi)) return false;
    const track = [...occupied(key), ...notes].sort((a, b) => a.start - b.start);
    return track.every((n, i) => {
      const left = track[i - 1];
      if (!left || (!notes.includes(n) && !notes.includes(left))) return true;
      const gap = n.start - end(left);
      return gap >= -eps && !awkwardVocalLeap(part, left, n, gap, (gap * 60) / source.tempo, 4);
    });
  }
  for (const f of figures) {
    const approach = f?.kind === 'answer' ? f.approach : undefined;
    if (
      !f ||
      !Number.isInteger(f.start) ||
      f.start < 0 ||
      f.start % 4 > 2 ||
      f.start + 2 > source.measures * 4 ||
      (approach !== undefined &&
        (!Number.isInteger(approach) || approach < 0 || approach > 11 || f.start % 4 < 1))
    )
      continue;
    const { start } = f;
    const entry = approach === undefined ? start : start - 1;
    if (!window.aligned(f.anchors, entry, start + 2)) continue;
    const range = { start: entry, duration: start + 2 - entry };
    const spans = slots.filter((c) => c.start < start + 2 && c.end > entry);
    if (
      !spans.length ||
      spans[0].start > entry ||
      spans.at(-1)!.end < start + 2 ||
      spans.some((c) => withoutSlashBass(c.symbol) !== withoutSlashBass(spans[0].symbol))
    )
      continue;
    const chord = parseChord(withoutSlashBass(spans[0].symbol));
    if (!chord?.pitches.length) continue;
    const tones = new Set(chord.pitches.map((p) => p % 12));
    const voices = [...fixed, ...placed.flatMap((p) => p.notes)].filter((n) => overlap(n, range) > eps);
    if (f.kind === 'roll') {
      if (
        !Array.isArray(f.pitches) ||
        f.pitches.length !== 6 ||
        20 / source.tempo < 0.14 ||
        !f.pitches.every((m) => Number.isInteger(m) && m >= 0 && m <= 127)
      )
        continue;
      const direction = Math.sign(f.pitches[1] - f.pitches[0]);
      if (
        !f.pitches.every(
          (p, i) =>
            tones.has((p + options.transpose + 120) % 12) &&
            (!i || [3, 4, 5].includes(direction * (p - f.pitches[i - 1]))),
        )
      )
        continue;
      const pairs = ready.flatMap((a) =>
        ready.filter((b) => direction * (center[b] - center[a]) > 0).map((b) => [a, b]),
      );
      const paths = [-24, -12, 0, 12].flatMap((octave) => {
        const notes = f.pitches.map((pitch, i): Pitched => ({
          id: 'answer-roll-' + start + '-' + i,
          start: start + i / 3,
          duration: 1 / 3,
          midi: pitch + options.transpose + octave,
          origin: 'arranged',
          velocity: 0.76 - i * 0.035,
          lyric: i % 3 === 0 ? 'Ooh' : undefined,
          sourceTuplet: {
            group: 'roll-' + (start + Math.floor(i / 3)),
            index: i % 3,
            count: 3,
            actual: 3,
            normal: 2,
            type: 'eighth',
            dots: 0,
          },
        }));
        if (notes.some((n) => voices.some((m) => overlap(m, n) > 0.16 && rub(m.midi, n.midi)))) return [];
        const first = notes.slice(0, 3),
          second = notes.slice(3);
        return pairs
          .filter(([a, b]) => fits(a, first) && fits(b, second))
          .map(([a, b]) => ({
            cost: Math.abs(first[1].midi - center[a]) + Math.abs(second[1].midi - center[b]),
            first,
            second,
            a,
            b,
          }));
      });
      const best = paths.sort((a, b) => a.cost - b.cost)[0];
      if (best)
        placed.push(
          { key: best.a, notes: best.first, kind: f.kind, inferred: 0 },
          { key: best.b, notes: best.second, kind: f.kind, inferred: 0 },
        );
      continue;
    }
    if (
      f.kind !== 'answer' ||
      !ready.includes('S') ||
      !Array.isArray(f.colours) ||
      f.colours.length !== 2 ||
      f.colours.some(
        (row) =>
          !Array.isArray(row) ||
          !row.length ||
          row.length > 12 ||
          row.some((pc) => !Number.isInteger(pc) || pc < 0 || pc > 11),
      )
    )
      continue;
    // Favour a soft stepwise resolution above the tune. A clearly
    // supported 9th or 11th can colour the chord, never the bass.
    const root = chord.pitches[0];
    const [lo, hi] = options.ensemble?.ranges?.S ?? limits.S;
    // The sound is already rising before the peak. Keep the short
    // approach and tie the crest across the beat, with one vowel.
    // A passing slash bass can support the crest, never the outer notes.
    if (approach !== undefined && 30 / source.tempo >= 0.14) {
      const pcs = [approach, f.colours[0][0], f.colours[1][0]].map(
        (pc) => (pc + options.transpose + 120) % 12,
      );
      const [a, b, c] = pcs;
      const step = (from: number, to: number) => ((to - from + 18) % 12) - 6;
      const rise = step(a, b),
        release = step(b, c);
      const crest = spans.find((s) => s.start <= start && s.end > start);
      if (
        tones.has(a) &&
        tones.has(c) &&
        crest &&
        parseChord(crest.symbol)?.pitches.some((m) => m % 12 === b) &&
        rise * release < 0 &&
        Math.abs(rise) <= 5 &&
        Math.abs(release) <= 5
      ) {
        const paths: Pitched[][] = [];
        for (let m = lo; m <= hi; m++) {
          if (m % 12 !== a) continue;
          const ns = [m, m + rise, m + rise + release].map((midi, i): Pitched => ({
            id: 'answer-colour-' + start + '-swell-' + i,
            start: entry + [0, 0.5, 2][i],
            duration: [0.5, 1.5, 1][i],
            midi,
            origin: 'arranged',
            velocity: [0.58, 0.7, 0.56][i],
            lyric: i === 0 ? 'Ooh' : undefined,
          }));
          if (
            fits('S', ns) &&
            ns.every(
              (n) =>
                lead.every((l) => overlap(n, l) <= 0.22 || n.midi >= l.midi + 2) &&
                voices.every((v) => overlap(n, v) <= 0.16 || !rub(n.midi, v.midi)),
            )
          )
            paths.push(ns);
        }
        const cost = (ns: Pitched[]) => Math.abs(ns[1].midi - center.S - 3);
        const notes = paths.sort((x, y) => cost(x) - cost(y))[0];
        if (notes) {
          placed.push({ key: 'S', notes, kind: 'answer', inferred: 0 });
          continue;
        }
      }
    }
    const choices = f.colours.map((row, i) => {
      const beat = { start: start + i, duration: 1 };
      const heard = row.map((pc) => (pc + options.transpose + 120) % 12);
      const sounding = voices.filter((n) => overlap(n, beat) > 0.22);
      const top = lead.filter((n) => overlap(n, beat) > 0.22).reduce((m, n) => Math.max(m, n.midi), lo - 4);
      const pitches: { midi: number; cost: number }[] = [];
      for (let midi = Math.max(lo, top + 2); midi <= Math.min(hi, top + 14); midi++) {
        const rank = heard.indexOf(midi % 12);
        const extension = rank >= 0 && rank < 3 && [2, 5].includes((midi - root + 120) % 12);
        if ((!tones.has(midi % 12) && !extension) || sounding.some((n) => rub(midi, n.midi))) continue;
        const cost =
          0.35 * Math.abs(midi - center.S - 3) +
          (rank === -1 ? 2.7 : rank * 0.37) +
          (sounding.some((n) => midi === n.midi) ? 4 : 0);
        pitches.push({ midi, cost });
      }
      return pitches;
    });
    const replies = choices[0].flatMap((a) =>
      choices[1].flatMap((b) => {
        const fall = a.midi - b.midi;
        if (Math.abs(fall) < 1 || Math.abs(fall) > 5 || (!tones.has(a.midi % 12) && !tones.has(b.midi % 12)))
          return [];
        if (
          !f.colours.some((row, i) =>
            row.some((pc) => (pc + options.transpose + 120) % 12 === [a, b][i].midi % 12),
          )
        )
          return [];
        const notes = [a, b].map(({ midi }, i): Pitched => ({
          id: 'answer-colour-' + (start + i),
          start: start + i,
          duration: 1,
          midi,
          lyric: i === 0 ? 'Ooh' : undefined,
          origin: 'arranged',
          velocity: i === 0 ? 0.7 : 0.59,
        }));
        return fits('S', notes) ? [{ notes, cost: a.cost + b.cost + 0.65 * Math.abs(fall - 2) }] : [];
      }),
    );
    const best = replies.sort((a, b) => a.cost - b.cost)[0];
    if (!best) continue;
    const section = spans[0].section;
    const duet =
      section.kind === 'chorus' &&
      section.energy >= 3 &&
      ready.includes('A') &&
      !placed.some((p) => p.notes.some((n) => overlap(n, range) > eps)) &&
      Array.isArray(f.sustained) &&
      f.sustained.length === 2 &&
      f.sustained.every(
        (row, i) =>
          Array.isArray(row) &&
          row.length >= 2 &&
          row.length <= 12 &&
          row.every((pc) => f.colours[i].includes(pc)),
      );
    const support = duet
      ? answerPartner(best.notes, tones, root, voices, lead, f.sustained!, options.transpose)
      : undefined;
    placed.push({ key: 'S', notes: best.notes, kind: f.kind, inferred: 0, support });
  }
}

// A second singer takes a whole phrase, not individual pitches from a
// succession of chord slots. Their section's other singer keeps the strum.
export function distributePhrases(
  source: ScoreProject,
  leadId: string,
  solo: Pitched[],
  options: ArrangementOptions,
  slots: JazzSlot[],
  backing: ScorePart[],
  ready: Singer[],
  baritone: Pitched[],
) {
  const placed: Line[] = [];
  const original = source.parts.find((p) => p.id === leadId);
  if (options.difficulty === 'easy' || !original) return placed;
  for (const phrase of currentPhrases(source, original)) {
    const start = phrase.notes[0].start;
    const slot = slots.find((c) => c.start <= start && start < c.end);
    if (
      !slot ||
      phrase.notes.some(
        (n) =>
          (n.duration * 60) / source.tempo < 0.14 - eps ||
          !slots.some((c) => c.start <= n.start && n.start < c.end),
      )
    )
      continue;
    const choices = ready.flatMap((key) => {
      const [lo, hi] = options.ensemble?.ranges?.[key] ?? limits[key];
      const voice = backing[['S', 'A', 'T'].indexOf(key)];
      const notes = singPhrase(phrase, key, solo, options.transpose, slot.section.energy);
      const previous = placed.filter((p) => p.key === key).at(-1);
      // Keep the upper singer available when a lower singer can carry
      // the third under a rising refrain in their own comfortable range.
      let cost =
        key === 'S' &&
        phrase.kind === 'parallel' &&
        slot.section.kind === 'chorus' &&
        notes.every((n) => n.midi <= limits.A[1])
          ? 1
          : 0;
      for (const [i, n] of notes.entries()) {
        const left = i ? notes[i - 1] : previous?.notes.at(-1);
        if (n.midi < lo || n.midi > hi) return [];
        if (left) {
          const gap = n.start - end(left);
          if (gap < -eps || awkwardVocalLeap(voice, left, n, gap, (gap * 60) / source.tempo, 4)) return [];
          if (!i && gap < 1) cost += phrase.kind === 'turn' ? 4 : -1;
        }
        if (solo.some((l) => overlap(n, l) >= 0.375 - eps && rub(l.midi, n.midi))) return [];
        if (placed.some((p) => p.notes.some((m) => overlap(m, n) > eps && Math.abs(m.midi - n.midi) <= 1)))
          return [];
        cost += Math.abs(n.midi - center[key]) / notes.length;
      }
      return [{ key, notes, cost }];
    });
    const choice = choices.sort((a, b) => a.cost - b.cost)[0];
    if (choice)
      placed.push({
        key: choice.key,
        notes: choice.notes,
        kind: phrase.kind,
        inferred: phrase.notes.filter((n) => !n.observed).length,
      });
  }
  if (placed.length) {
    if (ready.includes('S'))
      placed.push(...liftRefrains(placed, solo, slots, options, backing, source.tempo));
    placed.sort((a, b) => a.notes[0].start - b.notes[0].start);
    voiceAround(
      placed.flatMap((p) => p.notes),
      solo,
      slots,
      backing,
      baritone,
      options,
    );
  }
  interpretFigures(source, original, solo, options, slots, backing, ready, baritone, placed);
  return placed.sort((a, b) => a.notes[0].start - b.notes[0].start);
}
