import { hasPitch, vocalPitchRange } from './vocalDelivery';
import { metronomeGrid } from './audio';
import { frozenFormPlan } from './auditionPlan';
import { phrasePlan } from './arrangementBrief';
import { validWrittenSections } from './arrangementEngines';
import { ensembleSoprano } from './ensembleSoprano';
import { refineGrooveBlocks } from './grooveWrittenBlocks';
import { sourcePlanChords } from './grooveSourcePlan';
import { inferChords, inspectArrangement, recommendLeadPart } from './arrange';
import { beatsPerBar, newId, transposeChordSymbol, transposeKey, validateProject } from './music';
import type { ArrangementOptions, ArrangementSectionPlan, ChordEvent, NoteEvent, ScorePart, ScoreProject } from './types';
import { releaseBassPulses } from './bassBreaths';
import { MIN_BREATH_SECONDS, phraseLimitSeconds, planVocalBreaths } from './vocalBreathing';
import { recordingBasis } from './recordingArrangement';
import { pedalGroove, strummedAttacks, strummedPulse, voicePedal } from './recordingBass';
import { singRiff } from './recordingRiff';
import { strumBass } from './strumSection';
import { hasSyllablePhrasing } from './leadRelay';
import { currentVocalLayers, layerNotes } from './independentVocals';
import { applyRecordedPhrasing, sungBass } from './arrangeRecording';

const EPS = 1e-6;
const UPPER = [
  { id: 's', name: 'Soprano', range: [60, 77], center: 71, clef: 'treble', color: '#a85969', volume: .57, pan: -.24 },
  { id: 'a', name: 'Alto', range: [55, 69], center: 64, clef: 'treble', color: '#8063a5', volume: .51, pan: .19 },
  { id: 't', name: 'Tenor', range: [53, 65], center: 61, clef: 'treble8', color: '#477c8a', volume: .55, pan: -.11 },
] as const;
const BASS = { id: 'b', name: 'Bass', range: [40, 55], center: 46, clef: 'bass', color: '#426e57', volume: .72, pan: .10 } as const;
const NAMES: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
type Voice = typeof UPPER[number] | typeof BASS;
type Pitched = NoteEvent & { midi: number };
type Span = { start: number; end: number };
type Task = Span & { strength: number; lyric?: string };

const pc = (n: number) => (n % 12 + 12) % 12;
const pitchNameClass = (name: string) =>
  pc(NAMES[name.charAt(0)] + (name.charAt(1) === '#' ? 1 : name.charAt(1) === 'b' ? -1 : 0));
const endOf = (n: Pick<NoteEvent, 'start' | 'duration'>) => n.start + n.duration;
const overlap = (n: NoteEvent, span: Span) => Math.max(0, Math.min(span.end, endOf(n)) - Math.max(span.start, n.start));
const sounding = (notes: NoteEvent[]): Pitched[] =>
  notes.filter((n): n is Pitched => n.midi !== null && n.velocity > 0).sort((a, b) => a.start - b.start);
const asPitched = (notes: NoteEvent[]) => sounding(notes).filter(hasPitch);

function pitchesIn(classes: number[], [low, high]: readonly [number, number]) {
  return Array.from({ length: high - low + 1 }, (_, i) => low + i).filter((midi) => classes.includes(pc(midi)));
}

function bassClass(chord: ChordEvent) {
  const name = chord.symbol.match(/\/([A-G][b#]?)$/)?.[1] ?? chord.symbol.match(/^([A-G][b#]?)/)?.[1];
  return name ? pitchNameClass(name) : pc(Math.min(...chord.pitches));
}

function voicedPart(voice: Voice, notes: NoteEvent[]): ScorePart {
  return {
    id: `voice-${voice.id}`, name: voice.name, shortName: voice.id.toUpperCase(), role: voice.id === 'b' ? 'bass' : 'harmony',
    roleSource: 'manual', clef: voice.clef, program: 52, instrument: 'choir_aahs',
    color: voice.color, range: [...voice.range], volume: voice.volume, pan: voice.pan, muted: false, solo: false, notes,
  };
}

function scoreNote(voice: Voice, notes: NoteEvent[], midi: number, task: Task) {
  notes.push({
    id: `groove-${voice.id}-${notes.length + 1}`, midi, start: task.start, duration: task.end - task.start,
    velocity: task.strength, ...(task.lyric ? { lyric: task.lyric } : {}), origin: 'arranged',
  });
}

function scoreForm(source: ScoreProject, lead: Pitched[], bar: number): ArrangementSectionPlan[] {
  const given = source.source.arrangementSections;
  if (validWrittenSections(given, source.measures)) return structuredClone(given);
  const intro = Math.min(source.measures - 1, Math.floor(lead[0].start / bar));
  const last = Math.min(source.measures, Math.max(intro + 1, Math.ceil(lead.reduce((end, n) => Math.max(end, endOf(n)), 0) / bar)));
  return [
    ...(intro ? [{ id: 'intro', kind: 'intro', label: '前奏', startBar: 1, bars: intro, energy: 2, texture: 'rhythm', bass: 'groove' } as const] : []),
    { id: 'vocal', kind: 'verse', label: '演唱段', startBar: intro + 1, bars: last - intro, energy: 3, texture: 'pad', bass: 'groove' },
    ...(last < source.measures ? [{ id: 'outro', kind: 'outro', label: '尾声', startBar: last + 1, bars: source.measures - last,
      energy: 2, texture: 'pad', bass: 'groove' } as const] : []),
  ];
}

/** Group simultaneous pitches, preserve each recorded attack and avoid voice overlap. */
function mono(events: Pitched[], bass: boolean): Pitched[] {
  const selected: Pitched[] = [];
  for (const n of events) {
    const last = selected.at(-1);
    if (last && Math.abs(last.start - n.start) < EPS) {
      if (bass ? n.midi < last.midi : n.midi > last.midi) selected[selected.length - 1] = n;
    } else selected.push(n);
  }
  return selected.map((n, i) => ({ ...n, duration: Math.min(n.duration, (selected[i + 1]?.start ?? Infinity) - n.start) }))
    .filter(n => n.duration > EPS);
}

function fitMonody(input: Pitched[], voice: Voice, transpose: number, lyric: string, strength: number) {
  const notes: Pitched[] = [];
  for (const n of input) {
    const previous = notes.at(-1);
    const cost = (midi: number) => Math.abs(midi - voice.center) + (previous ? Math.abs(midi - previous.midi) * .7 : 0)
      + (voice.id === 's' ? Math.abs(midi - (n.midi + transpose)) * 1.65 : 0);
    const midi = pitchesIn([pc(n.midi + transpose)], voice.range).sort((a, b) => cost(a) - cost(b))[0];
    if (midi === undefined) continue;
    const task = { start: n.start, end: endOf(n), strength: strength + (n.velocity - .65) * .25,
      lyric: notes.length === 0 ? lyric : n.lyric };
    scoreNote(voice, notes, midi, task);
  }
  return notes;
}

/** Register relative to this singer, averaged across adjacent bars. This still
 * supplies local contrast when the plan describes a whole verse as one span. */
function phraseLift(lead: Pitched[], sections: ArrangementSectionPlan[], measures: number, bar: number) {
  const weights = Array.from({ length: measures }, () => ({ pitch: 0, beats: 0 }));
  for (const note of lead) {
    for (let i = Math.max(0, Math.floor(note.start / bar)); i < Math.min(measures, Math.ceil(endOf(note) / bar)); i++) {
      const beats = overlap(note, { start: i * bar, end: (i + 1) * bar });
      weights[i].pitch += beats * note.midi;
      weights[i].beats += beats;
    }
  }
  const sung = weights.filter(w => w.beats > 0).map(w => w.pitch / w.beats).sort((a, b) => a - b);
  const low = sung[Math.floor(sung.length * .2)] ?? 0;
  const high = sung[Math.floor(sung.length * .8)] ?? low;
  const levels = sections.flatMap(section => Array<number>(section.bars).fill((section.energy - 1) / 4));
  return weights.map((w, i) => {
    const neighbours = [weights[i - 1], w, w, weights[i + 1]].filter(Boolean);
    const beats = neighbours.reduce((sum, n) => sum + n.beats, 0);
    if (!w.beats || !beats || high - low < 2) return levels[i];
    const register = neighbours.reduce((sum, n) => sum + n.pitch, 0) / beats;
    const relative = Math.max(0, Math.min(1, (register - low) / (high - low)));
    return .7 * relative + .3 * levels[i];
  });
}

/** Keep downbeats, changes of harmony and their source timing. In quieter
 * phrases let the bass breathe instead of singing every ghost or octave echo. */
function phraseBass(source: Pitched[], chords: ChordEvent[], sections: ArrangementSectionPlan[], levels: number[], bar: number, transpose: number,
  accents?: ReadonlyMap<number, number>, recordingTempo?: number, localAttacks?: ReadonlySet<number>) {
  const notes: Pitched[] = [];
  const attacks = accents && new Set(source.map(n => n.start));
  let chord = -1, section = 0;
  for (const [i, n] of source.entries()) {
    const bi = Math.floor(n.start / bar);
    const lift = levels[bi] ?? .5;
    while (section + 1 < sections.length && bi >= sections[section + 1].startBar - 1) section++;
    const mode = sections[section].bass;
    const previousChord = chord;
    while (chord + 1 < chords.length && chords[chord + 1].start <= n.start + EPS) chord++;
    const prev = source[i - 1], next = source[i + 1];
    const anchor = !prev || Math.floor(prev.start / bar) !== bi || previousChord !== chord;
    const echo = prev && pc(prev.midi) === pc(n.midi);
    const returning = next && prev && pc(prev.midi) === pc(next.midi) && next.start - n.start <= 1;
    // A strum supports only its own onset. It cannot enable the recurring
    // pickup rule for the rest of the song without a separate accent track.
    const pulse = localAttacks?.has(n.start) || accents?.has(n.start) || (attacks && n.velocity >= .6 &&
      !Number.isInteger(n.start) && [-4, -2, -1, 1, 2, 4].some(k => attacks.has(n.start + k * bar)));
    const last = notes.at(-1);
    if (!anchor && !pulse && (mode === 'sustain' || lift < .46) && n.duration <= 1 && (echo || returning)) {
      // Suppress the repeated consonant, not the rest of a ringing string.
      // A real breath, a turn or a detached ghost note ends the vowel.
      if (recordingTempo && last && prev.midi === n.midi && pc(last.midi) === pc(n.midi + transpose) &&
          n.origin === 'transcribed' && prev.origin === 'transcribed' && !n.lyric && !n.sourceTuplet &&
          (n.start - Math.min(endOf(last), endOf(prev))) * 60 / recordingTempo < MIN_BREATH_SECONDS - EPS) {
        last.duration = Math.max(last.duration, endOf(n) - last.start);
      }
      continue;
    }
    const sourceMotion = prev ? n.midi - prev.midi : 0;
    const desired = last ? last.midi + Math.max(-12, Math.min(12, sourceMotion)) : BASS.center;
    const contour = !anchor && mode === 'groove' ? .35 + lift * .95 : .28;
    const cost = (m: number) => Math.abs(m - BASS.center) * .65 + Math.abs(m - desired) * contour
      + (last ? Math.max(0, Math.abs(m - last.midi) - 7) * .9 : 0);
    const midi = pitchesIn([pc(n.midi + transpose)], BASS.range).sort((a,b) => cost(a) - cost(b))[0];
    const strength = .52 + .16 * lift + (anchor ? .08 : 0) + (n.velocity - .65) * .25;
    // Support the chord under isolated short notes. For two clipped plucks
    // answering the drum, let sungBass give the first syllable only the
    // time the singer needs so the separation between strokes survives.
    const nextStart = next?.start ?? Infinity;
    const nextChord = chords[chord + 1]?.start ?? Infinity;
    const paired = next && accents?.has(next.start) && next.midi === n.midi && next.start - n.start <= .75 &&
      next.start - endOf(n) >= .25 && [n, next].every(x => x.duration <= .25 && x.origin === 'transcribed' &&
        !x.lyric && !x.tieTo && !x.slurTo && !x.sourceTuplet);
    const floor = paired ? endOf(n) : Math.min(nextStart, nextChord, n.start + Math.max(n.duration, bar / 8));
    const end = Math.max(endOf(n), Math.min(floor, n.start + bar / 2));
    scoreNote(BASS, notes, midi, { start: n.start, end, strength, lyric: !last || n.start - endOf(last) >= bar / 2 ? 'dum' : n.lyric });
  }
  return notes;
}

/** Enter underneath an established vowel or into the space after a line.
 * Keep strong phrases connected, leaving the Solo's exposed attacks clear. */
function sopranoResponse(span: Span, lead: Pitched[], motif: Pitched[], lift: number, section: ArrangementSectionPlan, bar: number): Task | null {
  if (motif.length) return null;
  const min = Math.min(.75, bar / 3);
  const strength = .55 + lift * .17;
  const task = (start: number, end: number) => end - start >= min - EPS ? { start, end, strength } : null;
  if ((section.kind === 'chorus' || lift >= .62) && section.texture !== 'answer') return task(span.start, span.end);
  // A repeated pitch can be several short syllables on one stable melodic tone.
  // Join it from the second syllable so the first consonant remains exposed.
  const repeated = lead.find((n, i) => i > 0 && n.midi === lead[i - 1].midi &&
    n.start - endOf(lead[i - 1]) <= .5 && endOf(n) - lead[i - 1].start >= 1 &&
    span.end - n.start >= min);
  if (repeated && section.texture !== 'answer') return task(Math.max(span.start, repeated.start), span.end);
  const spaces: Span[] = [];
  let t = span.start;
  for (const n of lead) {
    if (n.start > t) spaces.push({ start: t, end: Math.min(n.start, span.end) });
    t = Math.max(t, endOf(n));
  }
  if (t < span.end) spaces.push({ start: t, end: span.end });
  const gap = spaces.sort((a,b) => (b.end-b.start) - (a.end-a.start))[0];
  if (gap && gap.end - gap.start >= min) return task(gap.start, gap.end);
  const anchor = lead.filter(n => n.duration >= Math.min(1, bar / 3))
    .sort((a,b) => overlap(b, span) - overlap(a, span))[0];
  if (anchor) return task(Math.max(span.start, anchor.start + .5), span.end);
  if (lift >= .4 && lead.length) return task(Math.max(span.start, endOf(lead[0])), span.end);
  // A sung bar with no breath at all (a run of short repeated syllables) used
  // to leave the top voice out entirely, so the choir sounded thin right where
  // the harmony is fullest. Enter after the lead's quietest opening instead;
  // the vowel is chosen below to avoid a semitone against the lead.
  const quietest = lead
    .map((n, i) => ({ at: endOf(n), weight: (lead[i + 1]?.start ?? endOf(n)) - endOf(n) }))
    .sort((a, b) => b.weight - a.weight)[0];
  if (quietest && span.end - quietest.at >= min) return task(quietest.at, span.end);
  return null;
}

function clash(a: number, b: number) {
  const distance = Math.abs(a - b);
  if (distance === 1 || distance === 13) return 34;
  if (distance === 2 || distance === 11) return .9;
  return 0;
}

/** A harmony vowel can enter on the shared pulse even when the lead
 * anticipates it. Preserve written chord accents and the space for a reply. */
function pulseEntry(task: Task, slot: Span, pulse: number, midi: number, lead: Pitched[], bass: Pitched[],
                    previous: NoteEvent | undefined): Task {
  const before = Math.floor(task.start / pulse) * pulse;
  const candidates = [slot.start, before, before + pulse]
    .filter(t => t >= slot.start - EPS && Math.abs(t - task.start) <= pulse / 2 + EPS &&
      task.end - t >= Math.min(pulse, task.end - task.start) - EPS);
  const answering = !lead.some(n => overlap(n, task) > EPS);
  const safe = candidates.filter(t => {
    if (t >= task.start) return true;
    const extra = { start: t, end: task.start };
    return !lead.some(n => overlap(n, extra) > EPS && (answering || clash(midi, n.midi) >= 34)) &&
      !bass.some(n => overlap(n, extra) > EPS && clash(midi, n.midi) >= 34);
  });
  // A common tone may continue over the barline. Otherwise enter after the
  // solo consonant when two equally close pulses would both work.
  const common = previous?.midi === midi ? endOf(previous) : -Infinity;
  const rank = (t: number) => Math.abs(t - task.start) / pulse
    - (Math.abs(t - common) < EPS ? .51 : 0)
    + (t < task.start && lead.some(n => Math.abs(n.start - t) < EPS) ? .1 : 0);
  safe.sort((a, b) => rank(a) - rank(b));
  return safe.length ? { ...task, start: safe[0] } : task;
}

function chooseVoicing(chord: ChordEvent, tasks: (Task | null)[], lead: Pitched[], bass: Pitched[],
                       motif: Pitched[], previous: number[], style: ArrangementOptions['style'],
                       refresh = false, printedColours: false | 'printed' | 'open' = false, longVowels = false) {
  const classes = [...new Set(chord.pitches.map(pc))];
  const rootName = chord.symbol.match(/^([A-G][b#]?)/)?.[1];
  const root = rootName ? pitchNameClass(rootName) : bassClass(chord);
  const has = (interval: number) => classes.find((p) => p === pc(root + interval));
  const third = has(3) ?? has(4) ?? has(5);
  const seventh = has(10) ?? has(11);
  // With the source-plan option a chord carries only colours the band holds.
  // An added ninth or sixth is then part of the written sound, not decoration.
  // 'open' leaves out a colour a semitone from the third (minor add9: D on
  // E-flat); three upper voices cannot sing both without a seventh or ninth
  // rubbing against each other.
  const written = printedColours && seventh === undefined ? has(2) ?? has(9) : undefined;
  const colour = written !== undefined && printedColours === 'open' && third !== undefined &&
    [1, 11].includes(pc(written - third)) ? undefined : written;
  // Compute note/voice costs once per slot. The joint loop only weighs spacing and coverage.
  const ranked = UPPER.map((voice, vi) => pitchesIn(classes, voice.range).map(midi => {
    const task = tasks[vi];
    const motion = Math.abs(midi - previous[vi]);
    let cost = Math.abs(midi - voice.center) * (voice.id === 't' ? 1.15 : .45) + motion * .43 + Math.max(0, motion - 5) * 1.1;
    if (task) {
      for (const note of lead) {
        // A generated pad covering an entire partner attack masks the
        // second entrance before the two soloists are assigned.
        const covered = note.vocalTask === 'countervoice' && midi === note.midi;
        cost += overlap(note, task) * (covered ? 12 : clash(midi, note.midi));
      }
      for (const note of bass) {
        if (note.midi > midi && overlap(note, task) > EPS) cost += 60;
        if (overlap(note, task) >= .25) cost += overlap(note, task) * clash(midi, note.midi) * .67;
      }
      for (const note of motif) {
        if (note.midi < midi && overlap(note, task) > EPS) cost += 60;
        cost += overlap(note, task) * clash(midi, note.midi) * .7;
      }
    }
    return { midi, cost };
  }));
  let best = previous, bestCost = Infinity;
  for (const s of ranked[0]) for (const a of ranked[1]) for (const t of ranked[2]) {
    if (s.midi < a.midi || a.midi < t.midi) continue;
    const candidate = [s.midi, a.midi, t.midi];
    // A silent upper voice is not heard: the chord must be complete and its
    // quality audible in the voices that actually sing this slot.
    const heard = candidate.filter((_, vi) => tasks[vi]);
    const members = new Set([bassClass(chord), ...heard.map(pc)]);
    let total = s.cost + a.cost + t.cost + (s.midi === a.midi ? 6 : 0) + (a.midi === t.midi ? 6 : 0);
    // A chord change that keeps the same vowels must still state the new
    // chord's quality: the third and seventh outrank smoothness.
    const weight = refresh ? 2.2 : 1;
    if (third !== undefined && !members.has(third)) total += 8 * weight;
    if (seventh !== undefined && !members.has(seventh)) total += (style === 'jazz' ? 3 : 1.6) * weight * (refresh ? 4 : 1);
    // Same weight as a missing seventh: a doubled root or fifth gives way to
    // the written colour, while third, spacing and the lead still come first.
    if (colour !== undefined && !members.has(colour)) total += 1.6 * weight * (refresh ? 4 : 1);
    // On a refresh, repeating the whole upper voicing is not a voicing change.
    if (refresh && candidate.every((midi, vi) => midi === previous[vi])) total += 2;
    // Re-voicing is not the only way to colour a chord: a singer holding
    // through the change should also not sit still when a fresh entry exists.
    if (refresh && candidate.filter((midi, vi) => midi === previous[vi]).length >= 3) total += 1.5;
    // A semitone under the melody is the one interval the ear rejects at any
    // dynamic; at a change of harmony choose another chord tone instead.
    if (refresh) candidate.forEach((midi, vi) => {
      if (!tasks[vi]) return;
      for (const note of lead) if ([1, 13].includes(Math.abs(note.midi - midi))) total += 40 * overlap(note, tasks[vi]!);
    });
    // Long, unbroken vowels expose octave doubling much longer than
    // a short consonant. Give a missing chord tone the weight of a third.
    total += (Math.min(3, heard.length) - new Set(heard.map(pc)).size) * (longVowels ? 8 : 3.1);
    for (const [vi, vj] of [[0, 1], [1, 2], [0, 2]]) {
      const distance = candidate[vi] - candidate[vj];
      total += (vi + 1 === vj ? Math.max(0, distance - 12) * 1.6 : 0);
      if (tasks[vi] && tasks[vj]) total += clash(candidate[vi], candidate[vj]);
    }
    if (total < bestCost) { best = candidate; bestCost = total; }
  }
  return Number.isFinite(bestCost) ? best : null;
}

function upperTasks(section: ArrangementSectionPlan, span: Span, lead: Pitched[], motif: Pitched[], bar: number, introStart: number,
                    style: ArrangementOptions['style'], lift = .5, sustaining = false): (Task | null)[] {
  const length = span.end - span.start;
  const vocalCoverage = lead.reduce((sum, n) => sum + overlap(n, span), 0) / length;
  const firstBar = section.kind === 'intro' && span.start < introStart + bar - EPS;
  const strength = section.kind === 'chorus' ? .66 : section.kind === 'prechorus' ? .59 : .49;
  // A bar of two short chords (Gm7 for a dotted quarter, Cm7 for the rest of
  // the bar) used to be too short for any vowel, so the whole bar went silent
  // in every voice but the Alto and Tenor's existing notes. A short slot still
  // gets one syllable when it can hold half a pulse.
  const minimum = length < .43 ? Math.min(.5, bar / 8) : .43;
  return UPPER.map(({ id }): Task | null => {
    if (length < minimum - EPS) return null;
    if (id === 's' && motif.some(n => overlap(n, span) > EPS)) {
      // An instrumental cue answers in the lead's space, but it does not own
      // the whole chord: the Soprano still sings the part of the slot the cue
      // leaves free, instead of sitting out and thinning the harmony.
      const busy = motif.filter(n => overlap(n, span) > EPS).sort((a, b) => a.start - b.start);
      const rest = busy.at(-1)!.start + busy.at(-1)!.duration;
      if (span.end - rest < Math.min(.75, bar / 3)) return null;
      return { start: Math.max(span.start, rest), end: span.end, strength: strength - .04 };
    }
    if (firstBar && (id === 'a' || id === 't') && motif.length) return null;
    // The Soprano's harmony vowel is a response, not a shadow of every lead
    // syllable: it waits while the lead sings. A sung verse is not a reason to
    // leave the top voice out for the whole section where a chord sits under it.
    // A verse where the lead sings most of the bar does not need a harmony
    // vowel under every syllable — but a Soprano that is already sounding must
    // not vanish at the next chord change, which left whole bars with only
    // Alto and Tenor. The rule only keeps a *new* entry out.
    if (id === 's' && section.kind === 'verse' && vocalCoverage >= .45 && lift < .5 && !sustaining) return null;
    const offset = id === 's' && style !== 'choral' && ['chorus', 'prechorus'].includes(section.kind) && length >= 1.5 ? .5 : 0;
    if (id === 's' && length < 1) return { start: span.start, end: span.end, strength };
    if (id === 's' && offset && length - offset < minimum - EPS) return { start: span.start, end: span.end, strength };
    return { start: span.start + offset, end: span.end, strength: strength - (id === 'a' ? .04 : 0) };
  });
}

/** Develop a returning riff only after the opening. The original attacks at
 * changes of harmony and the first attack of every bar are never moved. */
function developBass(project: ScoreProject, lead: Pitched[], sections: ArrangementSectionPlan[], bar: number, pulse: number) {
  const part = project.parts.find(p => p.id === 'voice-b')!;
  const original = asPitched(part.notes);
  const top = mono(lead, false);
  const lift = phraseLift(top, sections, project.measures, bar);
  const choir = project.parts.filter(p => p.role !== 'bass').flatMap(p => asPitched(p.notes));
  const first = Math.floor(top[0].start / bar);
  const heard = new Set<string>();
  const line: Pitched[] = [];
  const changed = new Set<number>();
  const byBar = Array.from({ length: project.measures }, () => [] as Pitched[]);
  for (const n of original) byBar[Math.floor(n.start / bar)]?.push(n);
  for (const [i, riff] of byBar.entries()) {
    if (!riff.length) continue;
    const start = i * bar, end = start + bar;
    const key = riff.map(n => [n.start - start, n.duration, n.midi].join('/')).join(',');
    const returning = heard.has(key);
    heard.add(key);
    if (!returning || i < first) { line.push(...riff); continue; }
    const section = sections.find(s => i >= s.startBar - 1 && i < s.startBar - 1 + s.bars);
    const sung = top.filter(n => overlap(n, { start, end }) > EPS);
    if (!sung.length || section?.kind === 'intro') { line.push(...riff); continue; }
    const busy = sung.length > bar / pulse * 1.5;
    const open = lift[i] >= .6 && !busy && section?.bass !== 'sustain';
    const release = endOf(sung.at(-1)!) <= end - pulse / 2 + EPS;
    const chords = project.chords.filter(c => c.start < end && c.start + c.duration > start);
    const approach = (from: number, to: number, span: Span, avoid: number) => {
      const chord = chords.find(c => c.start <= span.start + EPS && c.start + c.duration >= span.end - EPS);
      if (!chord) return;
      const sounding = choir.filter(other => overlap(other, span) > EPS);
      const choices = pitchesIn(chord.pitches.map(pc), BASS.range).filter(m =>
        m !== avoid && m !== from && m !== to && Math.abs(m - from) <= 7 && Math.abs(m - to) <= 5 &&
        sounding.every(other => m < other.midi && ![1,11].includes(pc(other.midi - m))));
      const cost = (m: number) => Math.abs(m - to) * 2 + Math.abs(m - from);
      return choices.sort((a,b) => cost(a) - cost(b))[0];
    };
    for (const [j, n] of riff.entries()) {
      const prev = line.at(-1);
      const next = riff[j + 1] ?? byBar[i + 1]?.[0];
      // When the lead sustains or releases over a wide bass descent, take
      // one step toward the landing *before* the written breath, not in it.
      const turn = endOf(n) - pulse / 2;
      if (next && !riff[j + 1] && Math.abs(next.start - end) < EPS && section?.bass !== 'sustain' &&
          n.duration >= pulse * 1.5 && next.start - endOf(n) >= pulse / 2 - EPS &&
          Math.abs(next.midi - n.midi) >= 5 && !busy &&
          (release || sung.some(v => v.start < turn - EPS && endOf(v) >= endOf(n) - EPS && v.duration >= pulse))) {
        const pitch = approach(n.midi, next.midi, { start: turn, end: endOf(n) }, n.midi);
        if (pitch !== undefined && Math.abs(pitch - next.midi) < Math.abs(n.midi - next.midi)) {
          line.push({ ...n, duration: turn - n.start },
            { ...n, id: n.id + '-turn', start: turn, duration: pulse / 2, midi: pitch, velocity: n.velocity * .9, lyric: 'du' });
          changed.add(i);
          continue;
        }
      }
      const chord = chords.find(c => c.start <= n.start + EPS && c.start + c.duration > n.start + EPS);
      const anchor = !j || !prev || !chord || chord.start > prev.start + EPS;
      if (anchor || !next || n.duration > pulse || n.lyric || n.start + n.duration > end + EPS) {
        line.push(n);
        continue;
      }
      const echo = n.midi === prev.midi && Math.abs(endOf(prev) - n.start) < EPS;
      // Under rapid syllables tie the little octave echoes back into their
      // anchor. In lifted phrases give the final echo a path to the next bass.
      if (echo && (!open || next.start - n.start < pulse / 2 || next.midi === n.midi)) {
        line[line.length - 1] = { ...prev, duration: endOf(n) - prev.start };
        changed.add(i);
        continue;
      }
      const pickup = !riff[j + 1] && (open || release) && Math.abs(next.start - endOf(n)) < EPS;
      if (!(echo || pickup)) { line.push(n); continue; }
      const pitch = approach(prev.midi, next.midi, { start: n.start, end: endOf(n) }, n.midi);
      if (pitch === undefined) { line.push(n); continue; }
      line.push({ ...n, midi: pitch, velocity: n.velocity * .91, lyric: 'du' });
      changed.add(i);
    }
  }
  part.notes = line;
  return changed.size;
}

function connect(notes: NoteEvent[], voice: Voice, source: ScoreProject, bar: number, seconds: number) {
  let count = 0;
  return planVocalBreaths(notes, source.tempo, bar, seconds, () => `groove-${voice.id}-breath-${++count}`, .2).notes;
}

/** Keep the opening gesture. Let a breath in the lead invite an answering
 * line, choosing its pitches together so the last chord has a destination. */
function shapeSopranoPhrase(project: ScoreProject, span: Span, lead: Pitched[], pulse: number, maxSeconds: number,
                            extend = false) {
  const [, soprano, alto, tenor, bass] = project.parts;
  const original = asPitched(soprano.notes).filter(n => overlap(n, span) > EPS);
  if (original.length < 3 || original.some(n => n.start < span.start - EPS || endOf(n) > span.end + EPS ||
    n.id.startsWith('groove-s-cue-'))) return;
  const length = span.end - span.start;
  const sung = mono(lead.filter(n => overlap(n, span) > EPS), false);
  const breaths = sung.slice(1).map((n, i) => ({ start: endOf(sung[i]), end: n.start }))
    .filter(g => g.end - g.start >= pulse / 2 && g.start >= original[1].start + pulse &&
      g.start <= span.start + length * .65);
  const pivot = span.start + length / 2;
  const breath = breaths.sort((a,b) => Math.abs(a.end - pivot) - Math.abs(b.end - pivot))[0];
  if (!breath) return;
  const onPulse = Math.ceil((breath.start - EPS) / pulse) * pulse;
  const existingEntry = original.find(n => n.start >= breath.start - EPS && n.start < breath.end - EPS);
  const entry = existingEntry?.start ?? (onPulse < breath.end - EPS ? onPulse : breath.start);
  const opening = original.filter(n => n.start < entry - EPS);
  const last = opening.at(-1)!;
  const end = span.end - pulse / 2;
  const changes = project.chords.map((chord, i) => ({
    chord, start: Math.max(entry, chord.start), end: Math.min(end, chord.start + chord.duration,
      project.chords[i + 1]?.start ?? end),
  })).filter(c => c.end > c.start + EPS);
  if (changes.length < 2 || changes.some((c,i) => c.end - c.start < pulse / 2 - EPS ||
    Math.abs(c.start - (i ? changes[i-1].end : entry)) > EPS) || Math.abs(changes.at(-1)!.end - end) > EPS) return;

  const backing = [alto, tenor, bass].flatMap(p => asPitched(p.notes));
  // If the lead climbs through this phrase, let the answer approach from
  // below. Keep the selected pilot's contour reproducible.
  const rising = extend && sung.at(-1)!.midi - sung[0].midi >= 3;
  const crest = rising ? Math.max(UPPER[0].range[0], last.midi - 2) : Math.min(UPPER[0].range[1], last.midi + 2);
  const landing = rising ? Math.min(UPPER[0].range[1], Math.max(original[0].midi, crest + 3))
    : Math.max(UPPER[0].range[0], Math.min(original[0].midi, crest - 3));
  const prefix = extend ? `groove-s-answer-at-${span.start}-` : 'groove-s-answer-';
  let paths = [{ pitch: last.midi, cost: 0, line: [] as number[] }];
  for (const [i, c] of changes.entries()) {
    const final = i === changes.length - 1;
    const rootName = c.chord.symbol.match(/^([A-G][b#]?)/)?.[1];
    const target = crest + (landing - crest) * (c.start - entry) / (changes.at(-1)!.start - entry);
    const pitches = pitchesIn(c.chord.pitches.map(pc), UPPER[0].range);
    const others = backing.filter(n => overlap(n, c) > EPS);
    const singers = sung.filter(n => overlap(n, c) > EPS);
    paths = pitches.filter(m => others.every(n => m >= n.midi)).map(m => {
      const tension = [...singers, ...others].reduce((sum,n) => sum + clash(m,n.midi) * overlap(n,c), 0);
      const interval = rootName ? pc(m - pitchNameClass(rootName)) : 0;
      const local = Math.abs(m - target) + tension + (final && ![0,3,4,7].includes(interval) ? 6 : 0);
      const options = paths.map(p => {
        const step = Math.abs(m - p.pitch);
        return { pitch: m, line: [...p.line,m], cost: p.cost + local + step * .36 + Math.max(0,step - 5) * 2 };
      });
      return options.sort((a,b) => a.cost - b.cost)[0];
    });
    if (!paths.length) return;
  }
  const pitches = paths.sort((a,b) => a.cost - b.cost)[0].line;
  const answer: NoteEvent[] = [];
  for (const [i,c] of changes.entries()) {
    const previous = answer.at(-1);
    if (previous && previous.midi === pitches[i]) previous.duration = c.end - previous.start;
    else answer.push({ ...last, id: prefix + i, midi: pitches[i], start: c.start, duration: c.end - c.start,
      lyric: i === 0 ? 'oo' : undefined, velocity: last.velocity * (1 - .1 * i / (changes.length - 1)) });
  }
  const keep = soprano.notes.filter(n => n.start < entry - EPS || n.start >= span.end - EPS)
    .map(n => n.start < entry && endOf(n) > entry ? { ...n, duration: entry - n.start } : n);
  const joined = [...keep, ...answer].sort((a,b) => a.start - b.start);
  // Include neighbouring bars in the breath check, but only replace events
  // inside the requested phrase. A boundary conflict keeps the previous take.
  let cut = 0;
  const breathed = planVocalBreaths(joined, project.tempo, beatsPerBar(project), maxSeconds,
    () => prefix + 'breath-' + ++cut, .2).notes;
  const outside = (ns: NoteEvent[]) => ns.filter(n => overlap(n, span) < EPS);
  if (JSON.stringify(outside(breathed)) !== JSON.stringify(outside(soprano.notes))) return;
  soprano.notes = breathed;
  return true;
}

/** Leave a beat to breathe before a new downbeat pitch when a vowel
 * already carried into and through the entire preceding bar. */
function releaseCarriedAnswers(notes: NoteEvent[], span: Span, bar: number, pulse: number) {
  for (const [i,n] of notes.entries()) {
    const next = notes[i+1];
    if (!next || !n.id.startsWith('groove-s-answer-') || n.start < span.start || next.start >= span.end ||
      next.midi === n.midi || n.duration <= bar + EPS || Math.abs(endOf(n) - next.start) > EPS ||
      Math.abs(next.start - Math.round(next.start / bar) * bar) > EPS) continue;
    n.duration -= pulse;
  }
}

function extendSopranoPhrases(project: ScoreProject, sections: ArrangementSectionPlan[], selected: Span | undefined,
                              lead: Pitched[], bar: number, pulse: number, maxSeconds: number) {
  // Prefer a barline with audible space between lead lines. Skip silence,
  // instrumental cues and unsupported spans instead of forcing a reply.
  const sung = mono(lead, false);
  const reserved: Span[] = selected ? [selected] : [];
  if (selected && sung.filter(n => overlap(n, selected) > EPS).length >= 3) {
    // An exact return of the lead phrase is stronger phrasing evidence than
    // a nearby breath. Revoice it against the harmony of this occurrence.
    const signature = (span: Span) => JSON.stringify(sung.filter(n => overlap(n, span) > EPS)
      .map(n => [n.start - span.start, n.duration, n.midi]));
    const reference = signature(selected);
    for (const section of sections) {
      if (section.kind === 'intro' || section.kind === 'outro') continue;
      const limit = (section.startBar - 1 + section.bars) * bar;
      for (let start = (section.startBar - 1) * bar; start + selected.end - selected.start <= limit + EPS; start += bar) {
        const span = { start, end: start + (selected.end - selected.start) };
        if (reserved.some(r => span.start < r.end && span.end > r.start) || signature(span) !== reference) continue;
        if (shapeSopranoPhrase(project, span, sung, pulse, maxSeconds, true)) {
          releaseCarriedAnswers(project.parts[1].notes, span, bar, pulse);
          reserved.push(span);
        }
      }
    }
    reserved.sort((a,b) => a.start - b.start);
  }
  const boundaryGap = (beat: number) => {
    const index = sung.findIndex(n => n.start >= beat);
    const before = sung[index - 1], after = sung[index];
    return before && after && endOf(before) <= beat + EPS ? Math.min(bar, after.start - endOf(before)) : 0;
  };
  for (const section of sections) {
    if (section.kind === 'intro' || section.kind === 'outro') continue;
    const sectionEnd = (section.startBar - 1 + section.bars) * bar;
    for (let start = (section.startBar - 1) * bar; start < sectionEnd - EPS;) {
      const next = reserved.find(r => r.end > start + EPS);
      if (next && start >= next.start) { start = next.end; continue; }
      const limit = Math.min(sectionEnd, next?.start ?? sectionEnd);
      const ends = [2,3,4].map(bars => start + bars * bar).filter(end => end <= limit + EPS)
        .map(end => ({ end, gap: boundaryGap(end) }))
        .filter(c => c.gap >= pulse / 2 || Math.abs(c.end - limit) < EPS)
        .sort((a,b) => b.gap - a.gap || b.end - a.end);
      const chosen = ends.find(({end}) => shapeSopranoPhrase(project, { start, end }, sung, pulse, maxSeconds, true));
      if (chosen) releaseCarriedAnswers(project.parts[1].notes, { start, end: chosen.end }, bar, pulse);
      start = chosen?.end ?? start + bar;
    }
  }
}

export function arrangeGroove(source: ScoreProject, options: ArrangementOptions): ScoreProject {
  const errors = validateProject(source);
  if (errors.length) throw new Error(errors.join('；'));
  if (options.preset !== 'solo-satb' || !Number.isInteger(options.transpose) || Math.abs(options.transpose) > 24)
    throw new Error('律动编配需要 Solo + SATB；移调范围为上下 24 个半音。');
  const leadPart = source.parts.find(p => p.id === options.leadPartId) ?? recommendLeadPart(source);
  const lead = leadPart && sounding(leadPart.notes);
  if (!leadPart || !lead?.length) throw new Error('没有可保留的主旋律音符。');
  if (lead.some(n => n.midi + options.transpose < 0 || n.midi + options.transpose > 127))
    throw new Error('主旋律移调后超出 MIDI 音域。');

  const project = structuredClone(source);
  const bar = beatsPerBar(source);
  const total = bar * source.measures;
  const transpose = options.transpose;
  const frozen = frozenFormPlan(options, source.measures);
  const inferred = !frozen && options.policy && options.groovePhrasing &&
    !validWrittenSections(source.source.arrangementSections,source.measures) ? phrasePlan(source,leadPart.id) : undefined;
  const sections = frozen?.sections ?? inferred?.sections ?? scoreForm(source, lead, bar);
  const leadNotes = lead.map(n => ({ ...n, midi: n.midi + transpose }));
  const sung = leadNotes.filter(hasPitch);
  const writtenChords = source.chords.filter(chord => chord.pitches.length);
  if (!writtenChords.length && source.source.analysis?.quality?.['harmony.preserveGaps'] === true && options.grooveHarmony)
    throw new Error('源谱只标了 N.C.（无和弦）。请先确认和弦，不会用键盘推断覆盖它。');
  const bassPart = source.parts.find(p => p.id === options.bassPartId && p.id !== leadPart.id) ??
    source.parts.find(p => p.role === 'bass' && p.id !== leadPart.id);
  const harmony = writtenChords.length ? writtenChords : inferChords(source);
  const inferredSource = !source.chords.length && source.source.kind !== 'audio';
  const useBlocks = inferredSource && options.grooveHarmony === 'written-blocks';
  const useSourcePlan = inferredSource && options.grooveHarmony === 'source-plan';
  const groovesHarmony = useSourcePlan ? sourcePlanChords(source, harmony, leadPart.id)
    : useBlocks ? refineGrooveBlocks(source, harmony, leadPart.id, bassPart) : harmony;
  project.chords = groovesHarmony.map(chord => ({
    ...chord, symbol: transposeChordSymbol(chord.symbol, transpose),
    pitches: chord.pitches.map(n => n + transpose).filter(n => n >= 0 && n <= 127),
  })).filter(chord => chord.pitches.length && chord.start < total - EPS).sort((a, b) => a.start - b.start);
  if (!project.chords.length) throw new Error('律动编配需要可读的和弦或可推断和声的伴奏。');
  const sourceBass = bassPart ? mono(asPitched(bassPart.notes), true) : [];
  const selected = new Set(options.accompanimentIds);
  const cueParts = source.parts.filter(p => selected.has(p.id) && p.role === 'instrument' && p.id !== bassPart?.id && p.id !== leadPart.id);
  const cueSource = mono(asPitched(cueParts.flatMap(p => p.notes)), false);
  const sopranoCues = fitMonody(cueSource, UPPER[0], transpose, 'du', .61);

  const chordSpans = project.chords.map((chord, i) => ({
    chord, start: chord.start,
    end: Math.min(chord.start + chord.duration, project.chords[i + 1]?.start ?? total, total),
  })).filter(slot => slot.end > slot.start + EPS);
  const pulse = metronomeGrid(source).step;
  const levels = options.groovePhrasing ? phraseLift(sung, sections, source.measures, bar) : undefined;
  // One written chord can sustain through a phrase or section boundary.
  // Reconsider assignments at a barline; common tones still connect below.
  const slots = levels ? chordSpans.flatMap(slot => {
    const chunks = [];
    for (let start = slot.start; start < slot.end - EPS;) {
      const end = Math.min(slot.end, (Math.floor((start + EPS) / bar) + 1) * bar);
      chunks.push({ ...slot, start, end });
      start = end;
    }
    return chunks;
  }) : chordSpans;
  const basis = options.groovePhrasing === 'pulse' && !options.accompanimentIds?.length ?
    recordingBasis(source, leadPart) : undefined;
  const band = basis?.driven && bassPart && basis.bass?.id === bassPart.id ? basis : undefined;
  const syllables = hasSyllablePhrasing(source, options);
  const accents = syllables && options.difficulty !== 'easy' ? band?.accents : undefined;
  const longVowels = !!band && !syllables && options.vocalWriting === 'ensemble-2' && !!options.divisi?.length;
  // The single-note staff may carry the lower answer. Reserve the heard
  // melody when choosing chord tones, before a pad can bridge changes
  // and make assigning the actual duet impossible. This adds no notes.
  const [soloLow, soloHigh] = options.ensemble?.ranges?.Solo ?? [48, 79];
  // With no syllable grid, the section writer cannot move these vowels
  // later. Give independent, in-range duet entries space in the first pass.
  const recovered = band && options.vocalWriting === 'ensemble-2' && !options.vocalSplit
    ? currentVocalLayers(source, leadPart).flatMap(l => {
        const duet = l.kind === 'duet' && options.ensemble?.Solo === 2;
        if (syllables ? !accents || !duet || l.branch !== 'stereo'
          : !duet && !(l.kind === 'harmony' && options.divisi?.length)) return [];
        const notes = layerNotes(l, transpose, duet ? 'countervoice' : 'recorded-harmony').filter(hasPitch);
        if (duet && notes.some(n => n.midi < soloLow || n.midi > soloHigh)) return [];
        if (!syllables && notes.some((n, i) => l.notes[i].pairedFrames < 2 || sung.some(m =>
          overlap(m, { start: n.start, end: endOf(n) }) > EPS && Math.abs(m.midi - n.midi) <= 1))) return [];
        return notes;
      })
    : [];
  const strums = band && bassPart && options.vocalWriting === 'ensemble-2' && options.recordingFeel === 'strummed'
    && !options.bassDevelopment && options.difficulty !== 'easy' ? strummedPulse(source, bassPart) : undefined;
  const localAttacks = strums?.size && bassPart && band ? strummedAttacks(source, bassPart, strums, band.accents) : undefined;
  const line = levels ? phraseBass(sourceBass, project.chords, sections, levels, bar, transpose, accents,
    band && options.vocalWriting === 'ensemble-2' ? source.tempo : undefined, localAttacks)
    : fitMonody(sourceBass, BASS, transpose, 'dum', .69);
  let fifths = 0;
  if (strums?.size) for (const n of line) {
    const interval = strums.get(n.start);
    if (!interval) continue;
    const range = options.ensemble?.ranges?.B ?? BASS.range;
    if (!pitchesIn([pc(n.midi + interval)], range).length) continue;
    n.midi += interval;
    fifths++;
  }
  const picked = strums?.size && bassPart ? strumBass(source,bassPart,line,transpose,options.ensemble?.ranges?.B ?? BASS.range,strums) : 0;
  const pedals = band && bassPart && options.vocalWriting === 'ensemble-2' && options.recordingFeel === 'pedal'
    && !options.bassDevelopment && options.difficulty !== 'easy'
    ? voicePedal(line, pedalGroove(source, bassPart), transpose, options.ensemble?.ranges?.B ?? BASS.range) : 0;
  const riff = pedals && bassPart ? singRiff(source, bassPart, line, transpose, options.ensemble?.ranges?.B ?? BASS.range, sung) : 0;
  const bass = band ? sungBass(line, band, source.tempo, total, options.ensemble?.ranges?.B ?? BASS.range,
    accents || strums?.size ? sung.concat(recovered) : undefined, strums) : line;
  // A sparse bass may need support between attacks, but silence before its
  // first entrance is orchestration. A chord symbol is not an entrance cue.
  // The source-plan option changes what the upper voices sing. Filling bass
  // holes at every planned beat-level change would also rewrite the Bass
  // groove, so its gaps are still judged against the bar-level harmony.
  const bassSlots = useSourcePlan ? harmony.map(chord => ({
    chord: { ...chord, symbol: transposeChordSymbol(chord.symbol, transpose), pitches: chord.pitches.map(n => n + transpose) },
    start: chord.start, end: Math.min(chord.start + chord.duration, total),
  })).filter(slot => slot.end > slot.start + EPS) : slots;
  if (options.bassContinuity !== 'source') {
    const entrance = sourceBass[0]?.start ?? 0;
    for (const { chord, start, end } of bassSlots) {
      if (start < entrance - EPS) continue;
      const sounding = bass.find(n => n.start < end - EPS && endOf(n) > start + EPS);
      if (sounding) continue;
      const root = pitchesIn([bassClass(chord)], BASS.range)
        .sort((a, b) => Math.abs(a - BASS.center) - Math.abs(b - BASS.center))[0];
      if (root === undefined) continue;
      const next = bass.filter(n => n.start >= end - EPS).sort((a, b) => a.start - b.start)[0];
      scoreNote(BASS, bass, root, { start, end: Math.min(next?.start ?? end, end), strength: .6,
        lyric: bass.length ? undefined : 'dum' });
    }
    bass.sort((a, b) => a.start - b.start);
  }
  if (!bass.length) for (const { chord, start, end } of slots) {
    const notes = pitchesIn([bassClass(chord)], BASS.range);
    const midi = notes.sort((a, b) => Math.abs(a - BASS.center) - Math.abs(b - BASS.center))[0];
    if (midi !== undefined) scoreNote(BASS, bass, midi, { start, end, strength: .63, lyric: bass.length ? undefined : 'dum' });
  }

  const drafts: NoteEvent[][] = [[], [], []];
  const motifAt = (span: Span) => sopranoCues.filter(n => overlap(n, span) > EPS);
  const colored = options.harmonyTexture === 'colored';
  let voicing: number[] = UPPER.map(v => v.center);
  let sectionIndex = 0;
  let previousChord: string | undefined;
  for (const slot of slots) {
    // A chord already sounding at the slot's first beat is not a change.
    const refresh = colored && previousChord !== undefined && previousChord !== slot.chord.symbol;
    previousChord = slot.chord.symbol;
    while (sectionIndex < sections.length - 1 && slot.start >= (sections[sectionIndex + 1].startBar - 1) * bar - EPS) sectionIndex++;
    const section = sections[sectionIndex];
    // Speech still occupies a singer's time, even though it cannot clash by pitch.
    const vocalHere = leadNotes.filter(n => overlap(n, slot) > EPS);
    const leadHere = vocalHere.filter(hasPitch);
    const bassHere = bass.filter(n => overlap(n, slot) > EPS);
    const motif = motifAt(slot);
    // `slots` are cut at barlines, so the previous note of the same slot still
    // ends exactly on this one's start. Only a note that began before and
    // rings through the slot's first beat is "already sounding".
    const held = drafts[0].at(-1);
    const sustaining = !!held && held.start < slot.start - EPS && endOf(held) > slot.start + EPS;
    const tasks = upperTasks(section, slot, vocalHere, motif, bar, (section.startBar - 1) * bar, options.style,
      levels?.[Math.floor(slot.start / bar)], sustaining);
    if (levels && leadHere.length && section.kind !== 'intro') {
      // The answer replaces the plain vowel only when it finds a place to
      // breathe; a bar with no room keeps the slot's own task instead of
      // losing the top voice altogether.
      tasks[0] = sopranoResponse(slot, leadHere, motif, levels[Math.floor(slot.start / bar)], section, bar) ?? tasks[0];
    }
    const melody = leadHere.concat(recovered.filter(n => overlap(n, slot) > EPS));
    const next = chooseVoicing(slot.chord, tasks, melody, bassHere, motif, voicing, options.style, refresh,
      useSourcePlan && options.harmonyColours ? options.harmonyColours : false, longVowels);
    if (!next) continue;
    voicing = next;
    if (options.groovePhrasing === 'pulse' && tasks[0] && leadHere.length && section.kind !== 'intro' && !motif.length) {
      tasks[0] = pulseEntry(tasks[0], slot, pulse, voicing[0], leadHere, bassHere, drafts[0].at(-1));
    }
    for (const [vi, task0] of tasks.entries()) {
      if (!task0) continue;
      const notes = drafts[vi];
      const previous = notes.at(-1);
      const midi = voicing[vi];
      // Leave the chord change available for the joint vocal pass. If
      // merged here, only common tones would be legal over both chords.
      const rearticulate = longVowels && refresh;
      // A new vowel after a rest restates the chord, so a singer with a gap
      // here may enter with it rather than wait for the next slot.
      const entry = refresh && vi > 0 && (!previous || task0.start > endOf(previous) + EPS) && task0.start > slot.start + EPS
        ? { ...task0, start: slot.start } : task0;
      if (previous?.midi === midi && Math.abs(endOf(previous) - entry.start) < EPS && !rearticulate) {
        previous.duration = entry.end - previous.start;
      } else {
        scoreNote(UPPER[vi], notes, midi, {
          ...entry,
          lyric: !previous || entry.start - endOf(previous) >= 2 ? (vi === 2 ? 'du' : 'oo') : undefined,
        });
        // If every chord tone at this change would sit a semitone from the
        // moving lead, the singer rests through it instead of colliding.
        if (refresh && vi > 0 && leadHere.some(n => [1, 13].includes(Math.abs(n.midi - midi)))) notes.pop();
      }
    }
  }

  drafts[0].push(...sopranoCues.map((note, i) => ({ ...note, id: `groove-s-cue-${i+1}` })));
  const { stemUrl: _stem, sourceId: _sourceId, pedals: _pedals, pedalSustain: _pedalSustain, staves: _staves, ...solo } = leadPart;
  const phraseSeconds = options.difficulty === 'easy' ? 8 : options.difficulty === 'advanced' ? 11 : 9;
  project.parts = [{
    ...solo, id: 'solo', name: 'Solo · 主唱', shortName: 'Solo', instrument: 'choir_aahs', role: 'lead', roleSource: 'manual',
    program: 52, clef: leadPart.clef === 'percussion' ? 'treble' : leadPart.clef, notes: leadNotes, volume: .92, pan: 0,
    muted: false, solo: false, range: vocalPitchRange(leadNotes),
  }, ...UPPER.map((voice, i) => voicedPart(voice, connect(drafts[i], voice, source, bar, phraseSeconds))), voicedPart(BASS, connect(bass, BASS, source, bar, phraseSeconds))];
  const phrase = options.sopranoPhrase;
  let selectedSpan: Span | undefined;
  if (options.groovePhrasing === 'pulse' && phrase && phrase.first >= 1 && phrase.last <= project.measures) {
    selectedSpan = { start: (phrase.first - 1) * bar, end: phrase.last * bar };
    shapeSopranoPhrase(project, selectedSpan, sung, pulse, phraseSeconds);
  }
  if (options.groovePhrasing === 'pulse' && options.sopranoDevelopment === 'whole-song') {
    if (selectedSpan) releaseCarriedAnswers(project.parts[1].notes, selectedSpan, bar, pulse);
    extendSopranoPhrases(project, sections, selectedSpan, sung, bar, pulse, phraseSeconds);
  }
  project.id = newId('arrangement');
  project.title = `${source.title.replace(/ · Solo\+SATB$/, '')} · Solo+SATB`;
  project.key = transposeKey(source.key, transpose);
  project.updatedAt = new Date().toISOString();
  project.arrangement = {
    options: { ...options, engine: 'groove', percussion: false, leadPartId: leadPart.id },
    plan: frozen ?? { version: 2, planner: validWrittenSections(source.source.arrangementSections, source.measures) ? 'manual' : 'rule', ensemble: 'solo+satb', sections },
    revision: 1,
    report: { warnings: [], changes: [], ranges: [] },
  };
  // A harmony vowel can cover the section unless it clashes, instead of only
  // answering between solo syllables: answering alone left the soprano silent
  // 29% of the sung bars and four-part sonority in under half of the chords.
  // This is opt-in; the answer-only texture stays the default for other songs.
  const choirSoprano = options.sopranoEnsemble === 'choir';
  if (choirSoprano) project.parts[1].notes = ensembleSoprano(project).parts[1].notes;
  const developed = options.bassDevelopment && sourceBass.length && sung.length
    ? developBass(project, sung, sections, bar, pulse) : 0;
  const recorded = band && applyRecordedPhrasing(source, leadPart, options, project, band, sections, phraseSeconds);
  const pulseBass = band && options.vocalWriting === 'ensemble-2' && options.policy === 'local-1'
    ? project.parts.find(v => v.role === 'bass') : undefined;
  const releases = pulseBass ? releaseBassPulses(pulseBass, source.tempo, phraseLimitSeconds(options.difficulty)) : 0;
  const report = inspectArrangement(project);
  if (!sourceBass.length) report.warnings.push('没有可用的独立低音轨，Bass 由可用和弦的根音或转位低音支撑。');
  if (!writtenChords.length) report.warnings.push('源谱没有可用的和弦标记，伴唱使用推断和弦，请对照原曲。');
  report.changes = [
    ...(releases ? ['Bass 在连续短音中留了 ' + releases + ' 次换气，原有起拍不动。'] : []),
    ...(picked ? ['Bass 在 ' + picked + ' 小节与拨弦分担正拍和提前的弱起。'] : []),
    ...(riff ? ['Bass 在 ' + riff + ' 小节以反复听到的低音落点分句，保留提前换和弦的切分和回到踏音的弱起。'] : []),
    ...(pedals ? ['Bass 在 ' + pedals + ' 处反复音型上换气或接唱和弦共同音，保留后面的弱拍。'] : []),
    ...(fifths ? ['保留连续拨弦的节拍，Bass 在 ' + fifths + ' 处用五度回应根音。五度是新写的声部。'] : []),
    `Solo 保留已选主旋律的 ${leadNotes.length} 个发声音符、起拍和时值。`,
    ...(recorded?.articulations ? [`按分轨低音安排可唱的八度，内声部接住 ${recorded.articulations} 处伴奏重音。`] : []),
    ...(recorded?.replies ? [`合唱声部接唱了 ${recorded.replies} 句与主唱对齐的和声候选。`] : []),
    ...(useBlocks ? [`键盘与低音共同支持 ${project.chords.filter(c => c.start % bar > EPS).length} 次小节内换和弦；其余沿用整小节推断。`] : []),
    ...(useSourcePlan ? [`伴唱和声改用原谱伴奏的逐拍和声计划，共 ${project.chords.length} 段；证据不足处沿用整小节推断。`] : []),
    ...(choirSoprano ? ['女高在和声不冲撞主唱时补满铺底，答句仍保留在主唱换气处。'] : []),
    ...(developed ? [`Bass 在 ${developed} 个重复小节按主唱密度、音区和换气调整弱拍，保留前奏及换和弦的支点。`] : []),
    ...(colored ? ['内声部在每次换和弦时重新落字；换和弦后仍空闲的声部从和弦起点进入，谐音不和主唱相撞。'] : []),
    sourceBass.length ? (levels ? 'Bass 依乐句保留源轨支点，在收束处留出空间。' : 'Bass 保留独立源轨的起音与音级，移入可唱音区。') : 'Bass 按和弦到点支撑。',
    '上三部沿和声变化连接共同音，空拍和乐句换气分开处理。',
  ];
  project.arrangement.report = report;
  const finalErrors = validateProject(project);
  if (finalErrors.length) throw new Error(finalErrors.join('；'));
  return project;
}
