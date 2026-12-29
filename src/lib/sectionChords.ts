import { phraseTurns, deskReplies } from './sectionTurns';
import { seatSectionReplies } from './sectionReplies';
import type { NoteEvent, ScorePart, ScoreProject } from './types';
import { ends, pc, byStart } from './recordingColours';
import { awkwardVocalLeap, MIN_BREATH_SECONDS, planVocalBreaths, phraseLimitSeconds } from './vocalBreathing';
import { hasPitch } from './vocalDelivery';
import { dividedSections, sectionOf } from './sectionUnison';

// Absolute sounding pitch classes in order of importance, after transposition.
// Syllables are authored accompaniment. A measured answer owns its desk.
export type SectionChord = {
  start: number;
  end: number;
  tones: number[];
  rhythm?: number[];
  downstroke?: number[];
  dynamic?: number;
  treble?: number;
  /** Adjacent desks can sing one quiet chord attack together. */
  paired?: boolean;
  /** Ranked instrumental pitch classes in each eighth of a recorded riff. */
  band?: number[][];
  /** Leave space under the tenors for a separate low pulse. */
  baritone?: number;
  release?: number;
};

type Span = { start: number; end: number };
type Pitch = NoteEvent & { midi: number };
const inside = (n: NoteEvent, r: Span) => n.start < r.end - 1e-6 && ends(n) > r.start + 1e-6;
// The earlier groove pass writes provisional turns and section divisi.
// They can yield to a measured gesture. Independent responses (including
// contour-derived lines without a note reference) must still sing through.
const provisional = (n: NoteEvent) =>
  (n.vocalTask === 'inner-pulse' || n.vocalTask === 'upper-answer') &&
  (/^section-[SA]-/.test(n.id) || /^groove-[at]-.*-turn-/.test(n.id) || n.id.startsWith('motif-s2-'));
const fixed = (n: NoteEvent) =>
  n.sourceRef ||
  n.origin !== 'arranged' ||
  (n.vocalTask && !provisional(n)) ||
  n.retainedLeadEvent ||
  n.id.startsWith('cue-') ||
  n.id.startsWith('answer-line-') ||
  n.tieTo ||
  n.slurTo ||
  n.sourceTuplet ||
  n.graceBefore ||
  n.writtenPitch;

type Voice = { v: ScorePart; events: Pitch[]; prev?: Pitch };
type Shape = { cost: number; pitches: (number | null)[]; top: number; heard: number };
const bit = (m: number) => 1 << pc(m);

// Search a vertical slice together. A divisi chair may rest or sing a missing
// colour. Prefer small steps and one of each pitch class to a louder unison.
function choose(slot: SectionChord, voices: Voice[], lead: Pitch[], bass: Pitch[], oneLead: boolean) {
  const melody = lead.filter((n) => inside(n, slot));
  // A sustained pad has to sit behind a single lead for the whole vowel.
  // A heard treble line may leave the middle register to carry the tune.
  const pad = oneLead && !slot.rhythm;
  const support = pad && slot.treble == null;
  const register = slot.paired ? 1 : support ? 0.6 : 0.16;
  const masking = slot.paired ? 24 : slot.band && pad ? 26 : pad ? 9 : 3;
  const leap = pad || slot.paired ? 0.75 : 0.4;
  const restCost = slot.paired ? 12 : pad ? 8 : 6;
  const low = Math.max(0, ...bass.filter((n) => inside(n, slot)).map((n) => n.midi));
  const present = voices.map((s) => s.events.filter((n) => inside(n, slot)));
  const taken = present.flat().reduce((a, n) => a | bit(n.midi), 0);
  let states: Shape[] = [{ cost: 0, pitches: [], top: 128, heard: taken }];
  for (const [i, { v, prev }] of voices.entries()) {
    const [lo, hi] = v.range!;
    const extra = v.id.endsWith('2');
    const centre = (lo + hi) / 2 + (extra ? -1 : 1) - (slot.paired ? 3 : support && slot.dynamic ? 2 : 0);
    const floor = Math.max(
      slot.band ? low + 2 : low,
      slot.baritone == null ? 0 : slot.baritone + 2,
      ...present
        .slice(i + 1)
        .flat()
        .map((n) => n.midi + (slot.band || n.id.startsWith('response-') ? 2 : 0)),
    );
    const pinned = present[i];
    const choices: { midi: number; cost: number }[] = [];
    if (!pinned.length)
      for (let m = Math.max(lo, floor); m <= hi; m++) {
        if (!slot.tones.includes(pc(m)) || m === low + 1 || melody.some((n) => Math.abs(m - n.midi) === 1))
          continue;
        const step = prev && slot.start - ends(prev) < 4 ? Math.abs(prev.midi - m) : 0;
        if (step > 12 || (prev && step > (support ? 7 : 9) && slot.start - ends(prev) < 0.75)) continue;
        const shadow = melody.reduce(
          (s, n) =>
            s +
            Math.max(0, Math.min(slot.end, ends(n)) - Math.max(slot.start, n.start)) *
              (m === n.midi ? masking : Math.abs(m - n.midi) === 13 ? (pad || slot.paired ? 2 : 1) : 0),
          0,
        );
        const topLine = !i && slot.treble != null ? Math.min(10, Math.abs(slot.treble - m)) : 0;
        choices.push({
          midi: m,
          cost:
            register * Math.abs(m - centre) +
            0.33 * step +
            leap * Math.max(0, step - 5) ** 2 +
            shadow +
            topLine,
        });
      }
    const next: Shape[] = [];
    for (const s of states) {
      const top = Math.min(s.top, ...pinned.map((n) => n.midi));
      // In paired writing prefer one pitch per section before spending
      // two singers on two notes in the same section. A half beat on the
      // lead's exact pitch costs as much as leaving this desk out.
      const rest = pinned.length || extra ? 0 : i === 0 && slot.treble != null ? 20 : restCost;
      next.push({ cost: s.cost + rest, top, pitches: [...s.pitches, null], heard: s.heard });
      for (const { midi, cost } of choices) {
        const gap = top - midi;
        // The adjacent singer is not the only one who can produce a rub.
        // A low added tone one semitone below an upper pitch class makes
        // a minor ninth even with another singer between the two notes.
        // Preserve major sevenths, written voices and passing attacks.
        if (
          gap < 2 ||
          (pad &&
            slot.end - slot.start >= 1 &&
            (s.pitches.some((upper) => upper != null && upper - midi >= 13 && pc(upper - midi) === 1) ||
              present.some((row) =>
                row.some((n) => Math.abs(n.midi - midi) >= 13 && pc(Math.abs(n.midi - midi)) === 1),
              )))
        )
          continue;
        const repeat = s.heard & bit(midi);
        const add = repeat ? 6 : -12 + slot.tones.indexOf(pc(midi));
        next.push({
          cost:
            s.cost +
            cost +
            add +
            (top === 128 ? 0 : pad ? 0.65 * Math.max(0, gap - 7) : 0.3 * Math.max(0, gap - 9)),
          top: midi,
          pitches: [...s.pitches, midi],
          heard: s.heard | bit(midi),
        });
      }
    }
    states = next.sort((a, b) => a.cost - b.cost).slice(0, 64);
  }
  return states[0].pitches;
}

function leaveRooms(line: Pitch[], runs: Span[]) {
  return line.flatMap((n) => {
    if (fixed(n)) return [n];
    let pieces = [n];
    for (const r of runs) {
      if (!inside(n, r)) continue;
      pieces = pieces.flatMap((a) => {
        if (!inside(a, r)) return [a];
        const tail = ends(a) - r.end;
        return [
          ...(r.start - a.start >= 0.5 ? [{ ...a, duration: r.start - a.start }] : []),
          ...(tail >= 0.5
            ? [{ ...a, id: a.id + '-after-' + r.end, start: r.end, duration: tail, lyric: 'Oo' }]
            : []),
        ];
      });
    }
    return pieces;
  });
}

// When one chord has fewer colours than singers, let the other desk
// answer on the lifted part of the gesture. Move, never double, a complete
// group of attacks; a recorded response or held vowel has first claim.
function passStrokes(voices: Voice[], slot: SectionChord, added: Set<string>) {
  if (!slot.rhythm || slot.rhythm.length < 3) return;
  for (const recipient of voices) {
    const section = sectionOf(recipient.v);
    if (!section || section.rank !== 2 || recipient.events.some((n) => inside(n, slot))) continue;
    const donor = voices.find(({ v }) => {
      const other = sectionOf(v);
      return other?.group === section.group && other.rank === 1;
    });
    if (!donor) continue;
    const played = donor.events.filter((n) => inside(n, slot));
    if (played.length < 3 || played.some((n) => !added.has(n.id))) continue;
    const reply = played.slice(Math.floor(played.length / 2));
    const [lo, hi] = recipient.v.range!;
    if (reply.some((n) => n.midi < lo || n.midi > hi)) continue;
    const line = [...recipient.events, ...reply].sort(byStart);
    if (
      line.some((n, i) => {
        const last = line[i - 1];
        return (
          last &&
          (reply.includes(n) || reply.includes(last)) &&
          n.start - ends(last) < 4 &&
          Math.abs(n.midi - last.midi) > (n.start - ends(last) < 1 ? 7 : 12)
        );
      })
    )
      continue;
    donor.events = donor.events.filter((n) => !reply.includes(n));
    recipient.events = line;
    reply[0].lyric = 'Dm';
  }
}

// A sustained vowel can span several changes. Trade whole phrases at real
// attacks, even when the chord starts halfway into a bar. Keep enough air
// on both sides and never move the second desk's recorded answer.
export function sharePads(p: ScoreProject, added: ReadonlySet<string>) {
  const { tempo } = p;
  const limit = phraseLimitSeconds(p.arrangement?.options.difficulty);
  for (const section of dividedSections(p.parts.filter((v) => v.role === 'harmony'))) {
    if (section.length !== 2) continue;
    const donor = section.find((s) => s.rank === 1)?.part;
    const partner = section.find((s) => s.rank === 2)?.part;
    if (!donor?.notes.length || !partner?.range) continue;
    const [lo, hi] = partner.range;
    const rests = partner.notes.slice(1).map((n, i) => ({ start: ends(partner.notes[i]), end: n.start }));
    const first = donor.notes[0].start,
      last = ends(donor.notes.at(-1)!);
    // An opening can be a whole verse. Include it and the tail, but
    // don't count bars in which both singers are off.
    rests.push({ start: first, end: partner.notes[0]?.start ?? last });
    if (partner.notes.length) rests.push({ start: ends(partner.notes.at(-1)!), end: last });
    for (const gap of rests) {
      if (((gap.end - gap.start) * 60) / tempo < limit) continue;
      const phrases: { line: NoteEvent[]; rest: number }[] = [];
      const prev = partner.notes.find((n) => ends(n) === gap.start);
      const next = partner.notes.find((n) => n.start === gap.end);
      const leap = (part: ScorePart, a?: NoteEvent, b?: NoteEvent) => {
        if (!a || !b) return false;
        const rest = b.start - ends(a);
        return awkwardVocalLeap(part, a, b, rest, (rest * 60) / tempo, 4);
      };
      for (const [i, head] of donor.notes.entries()) {
        if (head.start % 2 || head.start < gap.start + 2 || head.start >= gap.end - 2) continue;
        for (const beats of [2, 4, 6, 8]) {
          const end = head.start + beats;
          if (end > gap.end - 2 || (beats * 60) / tempo > limit) break;
          const line = donor.notes.filter((n) => inside(n, { start: head.start, end }));
          if (
            line.some(
              (n) =>
                !hasPitch(n) ||
                !added.has(n.id) ||
                fixed(n) ||
                n.midi < lo ||
                n.midi > hi ||
                n.duration < 0.5 ||
                ends(n) > end,
            ) ||
            end - ends(line.at(-1)!) > (MIN_BREATH_SECONDS * tempo) / 60 + 0.25
          )
            continue;
          const lastNote = line.at(-1)!;
          const left = donor.notes[i - 1],
            right = donor.notes[i + line.length];
          if (
            leap(donor, left, right) ||
            leap(partner, prev, head) ||
            leap(partner, lastNote, next) ||
            line.some((n, j) => j && n.start - ends(line[j - 1]) >= 1)
          )
            continue;
          // Don't move a long silence from one desk to the other.
          const off = left && right ? right.start - ends(left) : 0;
          if (off >= gap.end - gap.start) continue;
          const rest = Math.max(head.start - gap.start, gap.end - ends(lastNote), off);
          phrases.push({ line, rest });
        }
      }
      const phrase = phrases.sort((a, b) => a.rest - b.rest)[0]?.line;
      if (!phrase) continue;
      donor.notes = donor.notes.filter((n) => !phrase.includes(n));
      phrase[0].lyric = 'Oo';
      partner.notes = partner.notes.concat(phrase).sort(byStart);
      rests.push({ start: gap.start, end: phrase[0].start }, { start: ends(phrase.at(-1)!), end: gap.end });
    }
  }
}

// Divide a heard down-up pair across the section. A maximum of two
// guide tones can start with the low string; keep a separate upstroke.
// A fixed answer or an exposed singer takes priority over this new part.
function downstrokeVoices(
  slot: SectionChord,
  pitches: (number | null)[],
  voices: Voice[],
  lead: Pitch[],
  bass: Pitch[],
) {
  const down = new Set<number>();
  if (!slot.downstroke?.length || slot.rhythm?.[0] !== slot.start + 0.5) return down;
  const span = { start: slot.start, end: slot.rhythm[0] };
  if (voices.some(({ events }) => events.some((n) => inside(n, span)))) return down;
  const melody = lead.filter((n) => inside(n, span));
  const low = bass.filter((n) => inside(n, span));
  if (!melody.length || !low.length) return down;
  const limit = Math.min(2, pitches.filter((m) => m != null).length - 1);
  for (let i = pitches.length - 1; i >= 0 && down.size < limit; --i) {
    const midi = pitches[i];
    if (midi == null || !slot.downstroke.includes(pc(midi))) continue;
    if (melody.some((n) => Math.abs(n.midi - midi) <= 1) || low.some((n) => n.midi >= midi - 1)) continue;
    // The bass owns the attack; favour a common tone or a short approach.
    const prev = voices[i].prev;
    if (prev && span.start - ends(prev) < 4 && Math.abs(prev.midi - midi) > 5) continue;
    down.add(i);
  }
  return down;
}

export function singChords(
  p: ScoreProject,
  slots: SectionChord[],
  deferredPads?: Set<string>,
  source?: ScoreProject,
) {
  const choir = p.parts.filter((v) => v.role === 'harmony');
  if (
    !slots.length ||
    !choir.length ||
    choir.some(
      (v) =>
        !v.range ||
        v.symbols?.length ||
        // A recorded tuplet is fixed by leaveRooms and the breath planner.
        // Its singer stays occupied while the other desks keep the pulse.
        v.notes.some((n) => !hasPitch(n) || n.tieTo || n.slurTo),
    )
  )
    return 0;
  const runs: Span[] = [];
  for (const s of slots) {
    const prev = runs.at(-1);
    if (prev?.end === s.start) prev.end = s.end;
    else runs.push({ start: s.start, end: s.end });
  }
  const voices: Voice[] = choir.map((v) => ({ v, events: leaveRooms(v.notes.filter(hasPitch), runs) }));
  if (source && seatSectionReplies(source, p, voices, runs))
    p.arrangement!.report.changes.push('主唱停顿时，由伴唱接回分轨中听到的重复乐句。');
  const bass = p.parts.filter((v) => v.role === 'bass').flatMap((v) => v.notes.filter(hasPitch));
  const soloists = p.parts.filter((v) => v.role === 'lead');
  const lead = soloists.flatMap((v) => v.notes.filter(hasPitch));
  const added = new Set<string>();
  for (const slot of slots) {
    const accents = slot.rhythm ?? [slot.start];
    for (const [at, time] of accents.entries()) {
      const s = { ...slot, start: time, end: accents[at + 1] ?? slot.release ?? slot.end };
      for (const row of voices)
        row.prev = row.events
          .filter((n) => ends(n) <= s.start)
          .sort(byStart)
          .at(-1);
      const pitches = choose(s, voices, lead, bass, soloists.length === 1);
      const entry =
        at === 0 && slot.downstroke?.length ? downstrokeVoices(slot, pitches, voices, lead, bass) : undefined;
      for (const [i, m] of pitches.entries()) {
        if (m == null) continue;
        const row = voices[i];
        const early = entry?.has(i);
        const start = early ? slot.start : time;
        const end = s.end;
        const prev = row.prev;
        if (
          !s.rhythm &&
          prev?.midi === m &&
          added.has(prev.id) &&
          ends(prev) === start &&
          end - prev.start <= 8
        ) {
          prev.duration = end - prev.start;
          continue;
        }
        const id = 'section-chord-' + row.v.id + '-' + start;
        row.prev = {
          id,
          start,
          duration: end - start,
          midi: m,
          velocity: (s.dynamic ?? 0.51) * (row.v.id.endsWith('2') ? 0.88 : 1),
          lyric: early ? 'Oo' : s.rhythm ? (at ? 'du' : 'Dm') : prev && ends(prev) === start ? 'oo' : 'Oo',
          origin: 'arranged',
        };
        row.events.push(row.prev);
        added.add(id);
      }
    }
    if (!slot.paired || p.arrangement?.options.sectionUnison === false) passStrokes(voices, slot, added);
  }
  // Never add a pickup to a missing downbeat at a spoken cut.
  const last = (p.arrangement?.options.omitNarrationAfter ?? Infinity) * 4 - 4;
  const bandSlots = slots.filter((s) => s.band && s.end <= last);
  const turns = phraseTurns(bandSlots, voices, lead, bass, added);
  if (deskReplies(bandSlots, voices, lead, bass, added) || turns)
    p.arrangement!.report.changes.push('主唱换气或延长时，把用伴奏里的音色变化写短答句。');
  for (const { v, events } of voices) {
    let serial = 0;
    const air = planVocalBreaths(
      events.sort(byStart),
      p.tempo,
      4,
      phraseLimitSeconds(p.arrangement?.options.difficulty),
      () => 'section-air-' + v.id + '-' + ++serial,
      0.2,
      { preferReattack: true, editable: (n) => !fixed(n) },
    );
    v.notes = air.notes;
  }
  if (!slots.some((s) => s.rhythm)) {
    if (deferredPads) for (const id of added) deferredPads.add(id);
    else sharePads(p, added);
  }
  return added.size;
}
