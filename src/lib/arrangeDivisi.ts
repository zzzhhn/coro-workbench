import { inspectArrangement } from './arrange';
import { parseChord } from './chordSymbols';
import { beatsPerBar } from './music';
import type { NoteEvent, ScorePart, ScoreProject } from './types';
import { MIN_BREATH_SECONDS, planVocalBreaths } from './vocalBreathing';
import { splitWrittenVocals } from './writtenVocalSplit';
import { sopranoRelays } from './sopranoRelay';
import { hasPitch } from './vocalDelivery';
import { ensembleCues } from './ensembleCues';

export type DivisiVoice = 'S' | 'A' | 'T' | 'B';

const EPS = 1e-6;
const VOICES: Record<DivisiVoice, { name: string; range: [number, number]; center: number }> = {
  S: { name: 'Soprano II', range: [60, 76], center: 67 },
  A: { name: 'Alto II', range: [55, 69], center: 61 },
  T: { name: 'Tenor II', range: [48, 64], center: 55 },
  B: { name: 'Bass II', range: [43, 58], center: 51 },
};
const PRIMARY = ['voice-s', 'voice-a', 'voice-t', 'voice-b'];
// Keeping Bass II above the existing bass retains the written harmonic inversion.
const ORDER = ['voice-s', 'voice-s2', 'voice-a', 'voice-a2', 'voice-t', 'voice-t2', 'voice-b2', 'voice-b'];
const pc = (pitch: number) => pitch % 12;
type Span = { start: number; end: number };
type Sound = Span & { pitch: number };
type Slot = Span & { pitchClasses: number[] };
type Window = Span & { emphasis: number; slots: Slot[] };
type Candidate = Sound & { quality: number };

function sounds(part?: ScorePart): Sound[] {
  return (part?.notes ?? []).filter(hasPitch)
    .flatMap(({ midi, velocity, start, duration }) =>
      midi === null || velocity <= 0 ? [] : [{ pitch: midi, start, end: start + duration }],
    )
    .sort((a, b) => a.start - b.start);
}

function within(notes: Sound[], { start, end }: Span): Sound[] {
  return notes.filter((note) => note.start < end - EPS && note.end > start + EPS);
}

function coverage(notes: Sound[], { start, end }: Span): number {
  let reached = start;
  let used = 0;
  for (const note of notes) {
    const next = Math.min(end, note.end);
    used += Math.max(0, next - Math.max(reached, note.start));
    reached = Math.max(reached, next);
  }
  return used;
}

function phraseWindows(project: ScoreProject, bar: number): Window[] {
  const windowBars = Math.max(1, Math.min(4, Math.round((5 * project.tempo) / (60 * bar))));
  const sections = project.arrangement?.plan?.sections ?? project.source.arrangementSections ?? [];
  const chordSpans = [...project.chords].sort((a, b) => a.start - b.start).flatMap((chord, i, sorted) => {
    const parsed = parseChord(chord.symbol);
    if (parsed?.noChord) return [];
    const pitches = chord.pitches.length ? chord.pitches : parsed?.pitches ?? [];
    const pitchClasses = [...new Set(pitches.map(pc))];
    return pitchClasses.length < 2 ? [] : [{
      start: chord.start,
      end: Math.min(chord.start + chord.duration, sorted[i + 1]?.start ?? Infinity),
      pitchClasses,
    }];
  });
  const grid = Math.min(0.25, bar / 4);
  const windows: Window[] = [];
  for (let first = 0; first < project.measures;) {
    const section = sections.find(({ startBar, bars }) => first >= startBar - 1 && first < startBar - 1 + bars);
    const nextSection = sections.reduce((next, { startBar }) => startBar - 1 > first ? Math.min(next, startBar - 1) : next, project.measures);
    const last = Math.min(project.measures, first + windowBars, nextSection);
    const start = first * bar;
    const end = last * bar;
    const emphasis = !section ? 0 : (section.energy - 3) * 0.8 + Number(section.kind === 'chorus') * 1.5 - Number(section.texture === 'sparse');
    const slots = chordSpans.flatMap((chord) => {
      if (chord.end <= start + EPS || chord.start >= end - EPS) return [];
      // Keep entrances and releases on a readable grid inside the evidenced chord.
      const from = Math.ceil((Math.max(start, chord.start) - EPS) / grid) * grid;
      const to = Math.floor((Math.min(end, chord.end) + EPS) / grid) * grid;
      return to > from + EPS ? [{ start: from, end: to, pitchClasses: chord.pitchClasses }] : [];
    });
    if (slots.length) windows.push({ start, end, emphasis, slots });
    first = last;
  }
  return windows;
}

function writePart(
  project: ScoreProject, voice: DivisiVoice, parts: Map<string, ScorePart>, windows: Window[], bar: number,
  reserved: NoteEvent[] = [],
  source?: ScoreProject,
): { part: ScorePart; relays: ReturnType<typeof sopranoRelays> } | undefined {
  const primaryId = `voice-${voice.toLowerCase()}`;
  const primary = parts.get(primaryId);
  if (!primary) return undefined;
  const id = `${primaryId}2`;
  const place = ORDER.indexOf(id);
  const { name, range, center } = VOICES[voice];
  const splits = ORDER.map((partId) => sounds(parts.get(partId)));
  const lead = project.parts.filter(part => part.role === 'lead').flatMap(sounds).sort((a,b) => a.start-b.start);
  const parent = sounds(primary);
  const minimum = Math.max(Math.min(0.75, bar / 2), project.tempo * 0.38 / 60);
  const step = Math.min(0.25, bar / 4);
  const breath = Math.ceil((project.tempo * MIN_BREATH_SECONDS / 60 - EPS) / step) * step;

  function fit(span: Slot, previous?: Candidate): Candidate | undefined {
    const duration = span.end - span.start;
    if (duration < minimum - EPS) return undefined;
    const primaryHere = within(parent, span);
    if (coverage(primaryHere, span) < duration * 0.4 - EPS) return undefined;
    const upper = splits.slice(0, place).flatMap((notes) => within(notes, span));
    const lower = splits.slice(place + 1).flatMap((notes) => within(notes, span));
    const choir = [...upper, ...lower];
    const melody = within(lead, span);
    // Keep the whole sustained note in order, including attacks underneath it.
    const low = Math.max(range[0], ...lower.map(({ pitch }) => pitch + 2));
    const high = Math.min(range[1], ...upper.map(({ pitch }) => pitch - 2));
    const room = 1 - coverage(melody, span) / duration;
    let best: Candidate | undefined;
    for (let pitch = low; pitch <= high; pitch++) {
      const tone = pc(pitch);
      if (!span.pitchClasses.includes(tone) || primaryHere.some((note) => pc(note.pitch) === tone)) continue;
      if (melody.some((note) => Math.abs(note.pitch - pitch) <= 1)) continue;
      const motion = previous ? Math.abs(pitch - previous.pitch) : 0;
      if (previous && span.start - previous.end < breath - EPS && motion > 7) continue;
      const duplicate = choir.some((note) => pc(note.pitch) === tone);
      const quality = 3 + room * 1.3 - Math.abs(pitch - center) * 0.18 - motion * 0.25 - Number(duplicate) * 0.9;
      if (!best || quality > best.quality) best = { start: span.start, end: span.end, pitch, quality };
    }
    return best;
  }

  const phrases = windows.flatMap((window) => {
    if (reserved.some(n => n.start < window.end + breath - EPS && n.start + n.duration > window.start - breath + EPS)) return [];
    const notes: Candidate[] = [];
    for (const slot of window.slots) {
      const full = fit(slot, notes.at(-1));
      if (full) {
        notes.push(full);
        continue;
      }
      const middle = Math.round((slot.start + slot.end) / (2 * step)) * step;
      const left = fit({ ...slot, end: middle }, notes.at(-1));
      if (left) notes.push(left);
      const right = fit({ ...slot, start: middle }, notes.at(-1));
      if (right) notes.push(right);
    }
    const length = notes.reduce((sum, note) => sum + note.end - note.start, 0);
    if (length < minimum - EPS) return [];
    const quality = notes.reduce((sum, note) => sum + note.quality * (note.end - note.start), 0) / length;
    return [{ window, notes, rank: window.emphasis + quality + 2.5 * length / (window.end - window.start) }];
  });

  // Pick short, separated entries. Favor well-supported, fuller sections and clear Solo space.
  const selected: typeof phrases = [];
  const limit = Math.max(1, Math.ceil(windows.length / 4));
  for (const phrase of phrases.sort((a, b) => b.rank - a.rank || a.window.start - b.window.start)) {
    if (selected.length >= limit) break;
    const spaced = selected.every(({ window }) => phrase.window.start - window.end >= bar - EPS || window.start - phrase.window.end >= bar - EPS);
    if (spaced) selected.push(phrase);
  }
  const line: NoteEvent[] = [];
  for (const { window, notes } of selected.sort((a, b) => a.window.start - b.window.start)) {
    for (const { start, end, pitch } of notes) {
      const previous = line.at(-1);
      const gap = previous ? start - previous.start - previous.duration : Infinity;
      if (previous?.midi === pitch && Math.abs(gap) < EPS) {
        previous.duration = end - previous.start;
        continue;
      }
      line.push({
        id: `${id}-${line.length + 1}`, midi: pitch, start, duration: end - start, origin: 'arranged',
        velocity: window.emphasis >= 1 ? 0.5 : 0.42,
        ...(gap >= breath - EPS ? { lyric: 'oo' } : {}),
      });
    }
  }
  let breathId = 0;
  const notes = planVocalBreaths(line, project.tempo, bar, 7, () => `${id}-breath-${++breathId}`, 0.38).notes;
  if (reserved.length) notes.push(...reserved);
  const relays = voice === 'S' && source ? sopranoRelays(source, project, notes) : [];
  notes.push(...relays.flatMap(phrase => phrase.notes));
  if (!notes.length) return undefined;
  notes.sort((a,b) => a.start - b.start);
  const { instrument, clef, program, color, pan, volume } = primary;
  return { relays, part: { id, name, shortName: `${voice}2`, role: primary.role, instrument, clef, program, color, pan, range,
    volume: volume * 0.8, notes, muted: false, solo: false } };
}

/** Ordinary splits are additive. Only a new recording arrangement may
 * revoice its own generated vowels to keep a measured response in register. */
export function arrangeDivisi(project: ScoreProject, divisions: readonly DivisiVoice[], source?: ScoreProject, protectedSpans: Span[] = []): ScoreProject {
  if (!divisions.length || !PRIMARY.every((id) => project.parts.some((part) => part.id === id))) return project;
  const options = project.arrangement?.options;
  const separate = options?.engine === 'groove' && options.vocalSplit === 'upper' && divisions.includes('S')
    && project.parts.some(p => p.id === 'solo') && !project.parts.some(p => p.id === 'voice-s2');
  const priorWarnings = project.arrangement?.report.warnings.length ? new Set(inspectArrangement(project).warnings) : undefined;
  if (separate || (source && options?.vocalWriting === 'ensemble-2'))
    project = { ...project, parts: structuredClone(project.parts), arrangement: structuredClone(project.arrangement) };
  const written = separate ? splitWrittenVocals(project, VOICES.S.range) : undefined;
  const cues = source && options?.vocalWriting ? ensembleCues(source, project, VOICES, protectedSpans) : undefined;
  const bar = beatsPerBar(project);
  const windows = phraseWindows(project, bar);
  const parts = new Map(project.parts.map((part) => [part.id, part]));
  const added = new Map<string, ScorePart>();
  const backing = options?.engine === 'groove' && options.sopranoRelay ? source : undefined;
  const relays: ReturnType<typeof sopranoRelays> = [];
  for (const voice of ['S', 'A', 'T', 'B'] as const) {
    if (!divisions.includes(voice) || parts.has(`voice-${voice.toLowerCase()}2`)) continue;
    const split = writePart(project, voice, parts, windows, bar, (voice === 'S' ? written?.second : undefined) ?? cues?.[voice], backing);
    if (!split) continue;
    relays.push(...split.relays);
    parts.set(split.part.id, split.part);
    added.set(split.part.id, split.part);
  }
  if (!added.size && !written?.count) return project;
  const next: ScoreProject = {
    ...project,
    parts: project.parts.flatMap((part) => {
      if (part.id === 'voice-b' && added.has('voice-b2'))
        return [added.get('voice-b2')!, part];
      const split = added.get(`${part.id}2`);
      if (split && options?.vocalWriting && part.role === 'harmony') {
        const section = split.shortName[0];
        return [{ ...part, name: split.name.replace(/ II$/, ' I'), shortName: section+'1' }, split];
      }
      return split ? [part, split] : [part];
    }),
  };
  if (project.arrangement) {
    const report = project.arrangement.report;
    const relayChanges = relays.length
      ? [`S2 接唱 ${relays.length} 句，节奏取自 ${[...new Set(relays.map(p => p.track))].join('、')}。`] : [];
    const notices = report.warnings.filter(w => !priorWarnings?.has(w));
    if (written?.count) {
      if (added.has('voice-s2')) {
        const first = parts.get('voice-s')!;
        first.name = 'Soprano I';
        first.shortName = 'S1';
      }
      const inspection = inspectArrangement(next);
      const solo = parts.get('solo')!;
      const until = (options?.grooveEndBar ?? project.measures) * bar;
      const extra = (added.get('voice-s2')?.notes.filter(n => n.start < until).length ?? 0) - written.second.length;
      if (written.unmapped) inspection.warnings.push(`原谱有 ${written.unmapped} 个叠唱音超出可用声部，请核对。`);
      const changes = [`Solo 唱上声线（${solo.notes.length} 音）。原谱叠唱分出 ${written.count} 音，S2 承接 ${written.second.length} 音，另有 ${extra} 个独立伴唱音。`,
        ...relayChanges, ...report.changes.slice(1)];
      next.arrangement = { ...project.arrangement, report: { ...inspection, changes,
        warnings: [...new Set([...inspection.warnings, ...notices])] } };
      return next;
    }
    // Inspect neighbours in score order. S2 and A2 may never be adjacent;
    // checking just the added staves invents crossings and misses real ones.
    const inspection = inspectArrangement(next);
    next.arrangement = { ...project.arrangement, report: {
      ...report,
      warnings: [...new Set([...notices, ...inspection.warnings])],
      changes: [...report.changes, ...relayChanges, `分部：${[...added.values()].map(({ shortName }) => shortName).join('、')} 在有和弦依据的段落加入。`],
      ranges: [...report.ranges, ...inspection.ranges.filter(r => added.has(r.partId))],
      breathing: [...(report.breathing ?? []), ...(inspection.breathing ?? []).filter(r => added.has(r.partId))],
    } };
  }
  return next;
}
