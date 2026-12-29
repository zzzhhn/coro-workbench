import { beatsPerBar } from './music';
import { notePlaybackLevel, notesWithActiveDynamics } from './dynamics';
import { scoreClock } from './scoreClock';
import { awkwardVocalLeap, MIN_BREATH_SECONDS, phraseLimitSeconds } from './vocalBreathing';
import { hasPitch } from './vocalDelivery';
import { octaveLeads } from './independentVocals';
import type { ArrangementOptions, NoteEvent, ScorePart, ScoreProject } from './types';

const EPS = 1e-6;
type Singer = { part: ScorePart; rank: number };
type Run = { from: number; to: number; donor: ScorePart };
type Edge = { note: NoteEvent; start: number; end: number };
type Timing = { seconds: (beat: number) => number; length: number; limit: number };

// Earlier vocal-layer scores used the second bass identifier for a baritone.
export function isBaritone(part: ScorePart) {
  return part.role === 'harmony' && (part.id === 'voice-bar' || [part.name, part.shortName].some(label =>
    /^(bar(?:itone)?[.]?|男中音?)(?:$|[ ·])/i.test(label.trim())));
}

// Never infer membership from a storage ID. A lead taken from an old S2
// track can still be called "voice-s2" internally.
export function sectionOf(part: ScorePart) {
  if (isBaritone(part)) return;
  if (part.role !== 'harmony' && part.role !== 'bass') return;
  if (/solo|lead|主唱|领唱|独唱|主音|^vp\b/i.test(part.name + ' ' + part.shortName)) return;
  let primary: { group: string; rank: number } | undefined;
  for (const label of [part.name, part.shortName]) {
    const key = label.normalize('NFKC').replace(/[\s.\-·_]/g, '').toUpperCase();
    const match = /^(SOPRANO|ALTO|TENOR|BASS|女高音?|女低音?|男高音?|男低音?|[SATB])([1-9]|IV|I{1,3}|一|二|三|四)?$/.exec(key);
    if (!match) continue;
    const group = ({ 女高: 'S', 女低: 'A', 男高: 'T', 男低: 'B' } as Record<string, string>)[match[1].slice(0, 2)] ?? match[1][0];
    const rank = ({ I: 1, II: 2, III: 3, IV: 4, 一: 1, 二: 2, 三: 3, 四: 4 } as Record<string, number>)[match[2]] ?? Number(match[2] || 1);
    if (primary && primary.group !== group) return; // ambiguous staff labels
    if (match[2]) return { group, rank };
    primary = { group, rank };
  }
  return primary;
}

export function dividedSections(parts: ScorePart[]): Singer[][] {
  const sections = new Map<string, Singer[]>();
  for (const part of parts) {
    const member = sectionOf(part);
    if (!member) continue;
    const group = sections.get(member.group) ?? [];
    group.push({ part, rank: member.rank });
    sections.set(member.group, group);
  }
  return [...sections.values()].filter(group => group.length > 1 && new Set(group.map(p => p.rank)).size === group.length);
}

function byBar(part: ScorePart, length: number, count: number) {
  const bars: NoteEvent[][] = Array.from({ length: count }, () => []);
  for (const note of part.notes) {
    const last = Math.min(count, Math.ceil((note.start + note.duration - EPS) / length));
    for (let i = Math.max(0, Math.floor((note.start + EPS) / length)); i < last; i++) bars[i].push(note);
  }
  return bars;
}

function breath(t: Timing, end: number, start: number) {
  return t.seconds(start) - t.seconds(end) >= MIN_BREATH_SECONDS - EPS;
}

// A syllable may span several attacks or a barline. Only the start of a
// complete gesture is a possible delayed entrance or early release.
function entrances(notes: NoteEvent[], t: Timing) {
  const line = notes.filter(n => n.midi !== null).sort((a, b) => a.start - b.start);
  const starts = new Set<NoteEvent>();
  const indices = new Map(line.map((n, i) => [n.id, i]));
  let through = -1;
  let hasText = false;
  for (const [i, n] of line.entries()) {
    const prev = line[i - 1];
    const fresh = !prev || breath(t, prev.start + prev.duration, n.start);
    if (fresh) hasText = false;
    if (i > through && !n.sourceTuplet?.index && (n.lyric?.trim() || !hasText)) starts.add(n);
    if (n.lyric?.trim()) hasText = true;
    for (const id of [n.tieTo, n.slurTo]) if (id) through = Math.max(through, indices.get(id) ?? -1);
  }
  return starts;
}

// The interval is between the two adjacent attacks. The breath cost, on the
// other hand, includes the entire unbroken phrase on both sides of the join.
function canJoin(left: Edge, right: Edge, part: ScorePart, t: Timing) {
  const gap = t.seconds(right.start) - t.seconds(left.end);
  if (gap < MIN_BREATH_SECONDS - EPS && t.seconds(right.end) - t.seconds(left.start) > t.limit + EPS) return false;
  return !awkwardVocalLeap(part, left.note, right.note, right.start - left.end, gap, t.length);
}

function append(left: Edge | undefined, n: Edge, t: Timing): Edge {
  return left && !breath(t, left.end, n.start) ? { ...n, start: left.start } : n;
}

function writtenPhrases(part: ScorePart, t: Timing) {
  const line = part.notes.filter(n => n.midi !== null && n.velocity > 0)
    .sort((a, b) => a.start - b.start).map(note => ({ note, start: note.start, end: note.start + note.duration }));
  const heads = line.slice();
  for (let i = heads.length - 2; i >= 0; --i) {
    if (!breath(t, heads[i].end, heads[i + 1].start))
      heads[i] = { ...heads[i], end: Math.max(heads[i].end, heads[i + 1].end) };
  }
  return { line, heads };
}

/** Prefer the original line in full. If a join fails, keep the longest
 * singable stretch between real attacks, without moving or repitching notes. */
function fitBar(notes: NoteEvent[], starts: Set<NoteEvent>, part: ScorePart, t: Timing,
  from: number, previous: Edge | undefined, next: Edge | undefined, continuing: boolean) {
  const to = from + t.length;
  const line = notes.filter(n => n.midi !== null).sort((a, b) => a.start - b.start);
  if (!line.length || line.some((n, i) => n.velocity <= 0 ||
    (i && line[i - 1].start + line[i - 1].duration > n.start + EPS) ||
    (part.range && hasPitch(n) && (n.midi < part.range[0] || n.midi > part.range[1])))) return;
  let best: { from: number; to: number; tail: Edge; whole: boolean; sung: number } | undefined;
  for (let i = 0; i < line.length; ++i) {
    // Coming straight out of an independent bar, a singer can take over a
    // held tone on the downbeat. Once we pass on an entrance, never retry
    // that same syllable just because it crossed a barline.
    const handoff = i === 0 && line[i].start < from - EPS && previous && previous.end > from - t.length + EPS;
    if (!(i === 0 && continuing) && !handoff && (line[i].start < from - EPS || !starts.has(line[i]))) continue;
    let tail = previous, sung = 0;
    for (let j = i; j < line.length; ++j) {
      const note = line[j];
      const edge = { note, start: Math.max(from, note.start), end: Math.min(to, note.start + note.duration) };
      if (t.seconds(edge.end) - t.seconds(edge.start) > t.limit + EPS || (tail && !canJoin(tail, edge, part, t))) break;
      tail = append(tail, edge, t);
      sung += edge.end - edge.start;
      const last = j === line.length - 1;
      // Don't give a resting partner a fresh attack just for the tail of
      // someone else's vowel. A continuing singer still holds to the release.
      if (handoff && !continuing && j === 0 && edge.end < to - EPS) continue;
      if ((!last && !starts.has(line[j + 1])) || (next && !canJoin(tail, next, part, t))) continue;
      if (best && best.sung >= sung - EPS) continue;
      best = { from: i ? line[i].start : from, to: last ? to : edge.end, tail, whole: !i && last, sung };
      if (last) return best;
    }
  }
  return best;
}

function copyRun(run: Run, nextId: () => string, source: NoteEvent[], written: NoteEvent[], closing: boolean) {
  const from = run.from, to = run.to;
  const notes = source.filter(n => n.midi !== null && n.start < to - EPS && n.start + n.duration > from + EPS);
  const prior = written.filter(n => n.start < from - EPS && (n.staff ?? 1) === 1).at(-1)?.dynamic;
  const keys = new Map(notes.map(n => [n.id, nextId()]));
  return notes.map((original, index) => {
    const { sourceRef, retainedLeadEvent, confidence, staff, voice, slurTo, tieTo, sourceTuplet,
      dynamic, dynamicScope, ...rest } = structuredClone(original);
    const start = Math.max(from, original.start);
    const duration = Math.min(to, original.start + original.duration) - start;
    const copy: NoteEvent = {
      ...rest, id: keys.get(original.id)!, origin: 'arranged', start, duration,
      // Identical samples add coherently. Keep the joining voice behind the leader.
      velocity: original.velocity * .67,
    };
    // A printed dynamic persists. While borrowing a phrase, follow its
    // effective level locally so the singer's own next entrance stays intact.
    if (closing && dynamic) {
      if (dynamic !== notes[index - 1]?.dynamic) copy.dynamic = dynamic;
    } else if (dynamic !== prior) {
      const level = notePlaybackLevel({ ...copy, velocity: 1, dynamic: prior });
      copy.velocity = Math.min(1, .67 * notePlaybackLevel(original) / level);
    }
    if (original.start < from - EPS) delete copy.graceBefore;
    if (slurTo && keys.has(slurTo)) copy.slurTo = keys.get(slurTo);
    if (tieTo && keys.has(tieTo)) copy.tieTo = keys.get(tieTo);
    if (sourceTuplet && Math.abs(duration - original.duration) < EPS) copy.sourceTuplet = sourceTuplet;
    return copy;
  });
}

// With three paired desks above a separate baritone, an observed strum
// can be a section gesture. A lone tenor or a sparse pad still needs relays.
export function pairedStrums(o?: ArrangementOptions) {
  return o?.vocalWriting === 'ensemble-2' && o.engine === 'groove' && o.recordingFeel === 'strummed' &&
    !!o.ensemble?.Bar && (['S', 'A', 'T'] as const).every(v => o.divisi?.includes(v));
}

/** A materialised, undoable score edit: playback, printed parts and rehearsal
 * hear/see the same events. Read every donor from the unmodified snapshot. */
export function fillSectionUnisons(project: ScoreProject, betweenLeads = false) {
  const length = beatsPerBar(project);
  const leads = octaveLeads(project);
  const timing = { length, seconds: scoreClock(project).seconds, limit: phraseLimitSeconds(project.arrangement?.options.difficulty) };
  const locked = new Set<number>();
  for (const { first, last } of project.arrangement?.locks ?? [])
    for (let bar = first - 1; bar < last; bar++) locked.add(bar);
  // In a recording draft a rest in the second desk can leave room for the
  // text or a reply. Protect both edges of a pickup across the barline.
  const paired = betweenLeads && pairedStrums(project.arrangement?.options);
  const melody = paired ? project.parts.filter(p => p.role === 'lead').flatMap(v => v.notes.filter(hasPitch)) : [];
  const soundingLead = new Set<number>();
  if (betweenLeads) for (const part of project.parts) {
    if (part.role !== 'lead') continue;
    byBar(part, length, project.measures).forEach((notes, i) => {
      if (notes.some(n => n.midi !== null && n.velocity > 0)) soundingLead.add(i);
    });
  }
  const additions: { partId: string; donorId: string; first: number; last: number; notes: number }[] = [];
  const changes = new Map<ScorePart, ScorePart>();
  const taken = new Set(project.parts.flatMap(part => part.notes.map(n => n.id)));
  let serial = 0;
  const nextId = () => {
    while (taken.has('unison-' + ++serial)) { /* old edit */ }
    return 'unison-' + serial;
  };
  for (const section of dividedSections(project.parts)) {
    const bars = new Map(section.map(s => [s.part, byBar(s.part, length, project.measures)]));
    const starts = new Map(section.map(s => [s.part, entrances(s.part.notes, timing)]));
    const lines = new Map(section.map(({ part }) => [part, notesWithActiveDynamics(part).sort((a, b) => a.start - b.start)]));
    for (const { part, rank } of section) {
      const others = section.filter(s => s.part !== part)
        .sort((a, b) => Math.abs(a.rank - rank) - Math.abs(b.rank - rank) || a.rank - b.rank);
      const runs: Run[] = [];
      const rests = new Set<NoteEvent>();
      const { line, heads } = writtenPhrases(part, timing);
      let previous: Edge | undefined, cursor = 0;
      bars.get(part)!.forEach((current, i) => {
        const from = i * length, to = (i + 1) * length;
        while (cursor < line.length && line[cursor].start < from - EPS)
          previous = append(previous, line[cursor++], timing);
        if (locked.has(i) || current.some(n => n.midi !== null || n.origin === 'manual' ||
          n.restMidi !== undefined || n.start < from - EPS || n.start + n.duration > to + EPS)) return;
        const prior = runs.at(-1);
        let choice: (Run & { tail: Edge; sung: number }) | undefined;
        for (const { part: donor } of others) {
          // An assigned answer is for this singer only. Do not give the
          // answer back to the caller, or undo a written exchange on replay.
          // An exposed lead already has its recorded partner. Preserve the
          // other singer's rest instead of adding another copy of the pad.
          const source = bars.get(donor)![i];
          const together = paired && source.length >= 2 && source.every(n =>
            n.origin === 'arranged' && !n.sourceRef && n.id.startsWith('section-chord-') &&
            !melody.some(m => m.midi === n.midi && m.start < n.start + n.duration && m.start + m.duration > n.start));
          if (soundingLead.has(i) && !together) continue;
          if (source.some(n => n.vocalTask || (betweenLeads && !together && n.id.startsWith('section-chord-')) || leads.some(l =>
            Math.min(to, n.start + n.duration, l.start + l.duration) > Math.max(from, n.start, l.start) + EPS))) continue;
          const fit = fitBar(source, starts.get(donor)!, part, timing, from, previous,
            heads[cursor], prior?.donor === donor && prior.to === from);
          if (!fit) continue;
          if (fit.whole || !choice || fit.sung > choice.sung + EPS) choice = { donor, ...fit };
          if (fit.whole) break;
        }
        if (!choice) return;
        previous = choice.tail;
        current.forEach(n => rests.add(n));
        if (prior?.donor === choice.donor && prior.to === choice.from) prior.to = choice.to;
        else runs.push({ from: choice.from, to: choice.to, donor: choice.donor });
      });
      if (!runs.length) continue;
      const notes = part.notes.filter(n => !rests.has(n));
      const last = runs.at(-1)!;
      const ending = last.to >= project.measures * length - EPS ? last : undefined;
      for (const run of runs) {
        const copied = copyRun(run, nextId, lines.get(run.donor)!, lines.get(part)!, run === ending);
        notes.push(...copied);
        additions.push({ partId: part.id, donorId: run.donor.id, first: Math.floor((run.from + EPS) / length) + 1,
          last: Math.ceil((run.to - EPS) / length), notes: copied.length });
      }
      const joined = { ...part, notes: notes.sort((a, b) => a.start - b.start) };
      // Hairpin levels persist beyond their end. Only share a complete
      // closing gesture, never change a later independent phrase.
      if (ending &&
          !part.symbols?.some(m => m.tool.startsWith('dynamic-') || m.tool === 'crescendo' || m.tool === 'diminuendo')) {
        const marks = ending.donor.symbols?.filter(m => m.staff === 1 &&
          (m.tool === 'crescendo' || m.tool === 'diminuendo') && m.beat >= ending.from - EPS &&
          m.endBeat !== undefined && m.endBeat <= ending.to + EPS);
        if (marks?.length) joined.symbols = [...(part.symbols ?? []), ...structuredClone(marks)];
      }
      changes.set(part, joined);
    }
  }
  const next = changes.size ? { ...project, parts: project.parts.map(p => changes.get(p) ?? p) } : project;
  return { project: next, additions };
}
