import type { NoteEvent, ScorePart, ScoreProject } from './types';
import { hasPitch } from './vocalDelivery';
import type { Colour } from './recordingColours';
import { currentPhrases } from './sungPhrases';
import { currentUpperTurns } from './independentVocals';

/** The guide can only follow one singer. A one-off upper line is useful
 * when a second measured part is already moving below the same attacks.
 * Require independent support at each step, including after a breath. */
export function stackedHarmony(source: ScoreProject, lead: ScorePart) {
  const lower = currentPhrases(source, lead).filter(p => p.kind === 'parallel');
  if (!lower.length) return [];
  return currentUpperTurns(source, lead, 'stackedTurns').flatMap(({ notes, anchors }) => {
    const sung = new Map(anchors.map(a => [a.start, a]));
    if (!notes.every(n => {
      const a = sung.get(n.start);
      return a?.midi != null && !a.vocalDelivery && a.duration === n.duration &&
        n.midi - a.midi >= 2 && n.midi - a.midi <= 9 && n.independentFrames >= 2;
    })) return [];
    const moving = lower.some(p => {
      const paired = p.notes.filter(n => {
        const a = sung.get(n.start);
        return n.observed && a?.midi != null && a.midi - n.midi >= 2 &&
          notes.some(m => m.start === n.start && m.midi - n.midi !== 12);
      });
      return paired.length >= 2 && new Set(paired.map(n => n.midi)).size >= 2;
    });
    if (!moving) return [];
    // Repeated measurements on the same vowel are one sung note.
    const line: { id: string; start: number; duration: number; midi: number }[] = [];
    for (const { id, start, duration, midi, reattack } of notes) {
      const last = line.at(-1);
      if (!reattack && last && last.midi === midi && last.start + last.duration === start) last.duration += duration;
      else line.push({ id, start, duration, midi });
    }
    return [line];
  });
}

type Gesture = { start: number; at: number; pitches: number[]; held: boolean; bass: number };

// The upper ranks of an accompaniment cell can include overtones and the
// previous release. Look for the same moving head on different basses, with
// an independently audible landing. Never fill a hole from another repeat.
export function recurringFigures(bars: Colour[]) {
  const centre = bars.flatMap((b) => b.pitches.flatMap((r) => r.slice(0, 3))).sort((a, b) => a - b);
  const floor = centre[Math.floor(centre.length / 2)] + 9;
  const groups = new Map<string, Gesture[]>();
  for (const { start, pitches, bass } of bars) {
    if (bass[0]?.midi == null) continue;
    for (let i = 0; i + 3 < pitches.length; i++) {
      const first = pitches[i][0],
        last = pitches[i + 3][0];
      if (!(first >= floor && last >= floor) || pitches[i - 1]?.[0] === first) continue;
      const mid = pitches[i + 1]
        .slice(0, 4)
        .find((m) => m >= floor && m !== first && Math.abs(m - first) <= 5);
      if (mid == null) continue;
      const turn = pitches[i + 2]
        .slice(0, 5)
        .find(
          (m) => m >= floor && m !== mid && m !== last && Math.abs(m - mid) <= 5 && Math.abs(m - last) <= 7,
        );
      if (turn == null) continue;
      const key = [i, first, mid].join('/');
      const group = groups.get(key) ?? [];
      group.push({
        start,
        at: start + i / 2,
        pitches: [first, mid, turn, last],
        held: pitches[i + 4]?.[0] === last,
        bass: bass[0].midi % 12,
      });
      groups.set(key, group);
    }
  }
  const result = new Map<number, Gesture>();
  for (const group of [...groups.values()].sort((a, b) => b.length - a.length)) {
    if (group.length < 3) continue;
    for (const g of group) {
      const nearby = group.filter((x) => Math.abs(x.start - g.start) <= 12);
      if (
        nearby.length < 3 ||
        new Set(nearby.map((x) => x.pitches[3])).size < 2 ||
        new Set(nearby.map((x) => x.bass)).size < 2 ||
        result.has(g.start)
      )
        continue;
      result.set(g.start, g);
    }
  }
  return result;
}

type Pitch = NoteEvent & { midi: number };
const end = (n: Pitch) => n.start + n.duration;

// Look backwards from an existing backing line. A pickup must be on this
// recording, on the same desk, with a distinct, changing lead below it.
// Never extend from a template at a different occurrence.
export function backingPickup(source: ScoreProject, lead: ScorePart, guide: ScorePart, anchor: Pitch) {
  const notes = guide.notes.filter((n) => n.start >= anchor.start - 2 && n.start < anchor.start);
  if (notes.length < 2 || anchor.start % 4 !== 0 || !notes.every(plain)) return;
  if (
    notes.some(
      (n, i) =>
        n.midi !== anchor.midi ||
        n.duration < 0.5 ||
        !Number.isInteger(n.start * 4) ||
        end(n) !== (notes[i + 1] ?? anchor).start,
    )
  )
    return;
  const start = notes[0].start;
  const line = lead.notes.filter((n) => n.start < anchor.start && n.start + n.duration > start);
  if (
    !line.every(plain) ||
    new Set(line.map((n) => n.midi)).size < 2 ||
    line.some((n) => anchor.midi - n.midi < 2 || anchor.midi - n.midi > 9) ||
    notes.some((n) => !line.some((m) => m.start <= n.start && end(m) > n.start))
  )
    return;
  const held = { start, duration: anchor.start - start, midi: anchor.midi };
  // A syllabic approach is optional. The parallel-voice trace must
  // independently agree with both the pickup and the following attack.
  for (const p of currentPhrases(source, lead)) {
    const since = p.notes[0].start;
    if (
      p.kind !== 'parallel' ||
      since < anchor.start - 4 ||
      since >= start ||
      ![...notes, anchor].every((n) =>
        p.notes.some((m) => m.observed && n.start === m.start && m.midi === n.midi),
      )
    )
      continue;
    const head = p.notes.filter((n) => n.observed && n.start < start);
    if (head.length < 3 || new Set(head.map((n) => n.midi)).size < 2) continue;
    if (
      head.some((n, i) => {
        const next = head[i + 1] ?? held;
        const m = p.anchors.find((x) => x.start === n.start);
        return (
          m?.midi == null ||
          n.midi - m.midi < 2 ||
          n.midi - m.midi > 9 ||
          n.duration < 0.25 ||
          !Number.isInteger(n.start * 4) ||
          !Number.isInteger(n.duration * 4) ||
          Math.abs(n.midi - next.midi) > 5 ||
          next.start < n.start + n.duration ||
          next.start - (n.start + n.duration) > 0.5
        );
      })
    )
      continue;
    return [...head, held];
  }
  return [held];
}

const plain = (n: NoteEvent): n is Pitch =>
  hasPitch(n) &&
  n.origin === 'transcribed' &&
  n.velocity > 0 &&
  !n.vocalDelivery &&
  !n.tieTo &&
  !n.slurTo &&
  !n.lyric &&
  !n.ornament &&
  !n.sourceTuplet;

// A separation artefact is often in step with the lead. Require an upper
// contour at two distinct occurrences of the same sung phrase and against
// the same harmony. The second occurrence is evidence, never a note source.
export function repeatedHarmony(lead: ScorePart, guide: ScorePart, roots: Map<number, number>) {
  const leadNotes = lead.notes.filter(plain);
  const groups = new Map<number, { at: number; notes: Pitch[]; leads: number[] }[]>();
  for (const [at, root] of roots) {
    const notes = guide.notes.filter((n) => n.start >= at && n.start < at + 4);
    if (notes.length < 3 || notes.length > 12 || !notes.every(plain)) continue;
    // Stop at a break, a register jump, a unison or a change of speaker.
    const phrase: Pitch[] = [],
      leads: number[] = [];
    for (const n of notes) {
      if (n.duration < 0.25 || !Number.isInteger(n.start * 4) || !Number.isInteger(n.duration * 4)) break;
      const prev = phrase.at(-1);
      if (prev && (end(prev) !== n.start || Math.abs(n.midi - prev.midi) > 5)) break;
      const focus = leadNotes.find((m) => n.start >= m.start && n.start < end(m));
      if (!focus || n.midi - focus.midi < 2 || n.midi - focus.midi > 9) break;
      if (prev?.midi === n.midi && !leadNotes.some((m) => m.start === n.start)) prev.duration += n.duration;
      else {
        phrase.push({ ...n });
        leads.push(focus.midi);
      }
    }
    if (
      phrase.length < 3 ||
      end(phrase.at(-1)!) - phrase[0].start < 2 ||
      new Set(phrase.map((n) => n.midi)).size < 2 ||
      new Set(phrase.map((n, i) => n.midi - leads[i])).size < 2
    )
      continue;
    const g = groups.get(root) ?? [];
    g.push({ at, notes: phrase, leads });
    groups.set(root, g);
  }
  const found = new Map<number, Pitch[]>();
  for (const g of groups.values())
    for (const a of g) {
      const match = g.some((b) => {
        if (Math.abs(b.at - a.at) < 8) return false;
        const paired = new Set<number>();
        for (const [i, n] of a.notes.entries()) {
          const j = b.notes.findIndex(
            (m, h) =>
              !paired.has(h) &&
              m.midi === n.midi &&
              Math.abs(m.start - b.at - (n.start - a.at)) <= 0.25 &&
              Math.abs(a.leads[i] - b.leads[h]) <= 2,
          );
          if (j >= 0) paired.add(j);
        }
        return paired.size >= 3 && paired.size >= 0.7 * Math.max(a.notes.length, b.notes.length);
      });
      if (match) found.set(a.at, a.notes);
    }
  return found;
}
