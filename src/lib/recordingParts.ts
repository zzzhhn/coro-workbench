import { hasSyllablePhrasing, relayLead } from './leadRelay';
import { currentUpperTurns, currentVocalLayers, octaveLeads, vocalAnchorsMatch } from './independentVocals';
import { recordingBasis } from './recordingArrangement';
import { currentBars, writeDetachedChords } from './recordingComping';
import { currentColours, includesTone, type Colour } from './recordingColours';
import { singOpening } from './sungOpening';
import { ensemblePhrasing } from './ensemblePhrasing';
import { spreadUnderMelody } from './recordingVoicing';
import { shareAttacks } from './recordingRefrain';
import { scoreClock } from './scoreClock';
import type { NoteEvent, ScorePart, ScoreProject } from './types';
import { awkwardVocalLeap, MIN_BREATH_SECONDS, phraseLimitSeconds, vocalPhrases } from './vocalBreathing';
import { hasPitch } from './vocalDelivery';

type Pitch = NoteEvent & { midi: number };
type Span = { start: number; end: number };
const eps = 1e-6;
const end = (n: { start: number; duration: number }) => n.start + n.duration;
const intersects = (n: NoteEvent, r: Span) => n.start < r.end - eps && end(n) > r.start + eps;
const order = (l: NoteEvent, r: NoteEvent) => l.start - r.start;
const pitched = (n: NoteEvent): n is Pitch => hasPitch(n) && n.velocity > 0;
const plain = (n: NoteEvent) => !n.tieTo && !n.slurTo && !n.sourceTuplet && !n.ornament && !n.graceBefore?.length;
const inRange = (part: ScorePart, pitch: number) => !!part.range && pitch >= part.range[0] && pitch <= part.range[1];
const rub = (a: number, b: number) => [1, 11].includes(Math.abs(a - b) % 12);

// Only new, unconnected filler written by the groove engine can yield to a
// call. Keep complete written answers, incoming links and locked tails.
function pads(part: ScorePart, protectedSpans: Span[], includeReturns = false) {
  const fixed = new Set(part.notes.flatMap(n => [n.tieTo, n.slurTo]));
  return new Set(part.notes.filter(n => n.origin === 'arranged' && pitched(n) && plain(n) &&
    !n.sourceRef && !n.retainedLeadEvent && !n.vocalTask && !fixed.has(n.id) &&
    (/^(groove-[sat]-(?:ensemble-)?(?:breath-)?[0-9]|voice-[sat]2-|lyrical-(?:breath-)?[SAT]-)/.test(n.id) ||
      (includeReturns && /^groove-s-answer-(?:at-[0-9.]+-)?[0-9]+-return$/.test(n.id))) &&
    !protectedSpans.some(r => intersects(n, r))));
}

// Clip only generated, unattached vowels. A single recorded, edited or
// linked event takes precedence over the entire proposed line.
function roomInPads(part: ScorePart, room: Span, protectedSpans: Span[]) {
  if (protectedSpans.some(r => r.start < room.end && r.end > room.start)) return;
  const replaceable = pads(part, protectedSpans);
  if (part.notes.some(n => intersects(n, room) && !replaceable.has(n))) return;
  return part.notes.flatMap(n => {
    if (!intersects(n, room)) return [n];
    return [
      ...(room.start - n.start >= .5 ? [{ ...n, duration: room.start - n.start }] : []),
      ...(end(n) - room.end >= .5 ? [{ ...n, id: n.id + '-resume', start: room.end, duration: end(n) - room.end, lyric: 'oo' }] : []),
    ];
  });
}

function singable(p: ScoreProject, part: ScorePart, line: NoteEvent[], window: Span) {
  const { seconds } = scoreClock(p);
  const limit = phraseLimitSeconds(p.arrangement!.options.difficulty);
  for (let i = 1; i < line.length; i++) {
    const prev = line[i-1], next = line[i];
    if (next.start < window.start || end(prev) > window.end) continue;
    const rest = next.start - end(prev);
    if (rest < -eps || awkwardVocalLeap(part, prev, next, rest, seconds(next.start) - seconds(end(prev)), 4)) return false;
  }
  return !vocalPhrases(line, seconds).some(r => r.start < window.end && r.end > window.start &&
    seconds(r.end) - seconds(r.start) > limit + eps);
}

// The recurring upper figure is a measured voice, not permission to
// manufacture a descant. Seat it whole, at the recorded octave, with a
// breath on either side. If it doesn't fit it stays on the source staff.
function openingLine(source: ScoreProject, p: ScoreProject, first: number, protectedSpans: Span[]) {
  const { options, report } = p.arrangement!;
  const track = source.parts.find(v => v.id === 'vocal-opening' && v.role === 'harmony');
  if (!track?.notes.length || track.roleSource === 'manual' || track.notes.length !== source.source.analysis?.quality?.openingNotes ||
      track.notes.some(n => !pitched(n) || !plain(n) || n.origin !== 'transcribed' || n.lyric || end(n) > first)) return;
  const notes = [...track.notes].sort(order);
  const start = notes[0].start, stop = end(notes.at(-1)!);
  const air = Math.ceil(MIN_BREATH_SECONDS * p.tempo / 15) / 4;
  const room = { start: start - air, end: stop + air };
  for (const singer of p.parts.filter(v => v.role === 'harmony' && /^voice-s2?$/.test(v.id))) {
    const range = options.ensemble?.ranges?.S ?? singer.range;
    if (!range || notes.some(n => n.midi! + options.transpose < range[0] || n.midi! + options.transpose > range[1])) continue;
    const kept = roomInPads(singer, room, protectedSpans);
    if (!kept) continue;
    const line = notes.map((n, i): NoteEvent => ({ id: 'opening-' + n.id, sourceRef: n.id, origin: 'arranged',
      vocalTask: 'recorded-harmony', midi: n.midi! + options.transpose, start: n.start, duration: n.duration,
      velocity: n.velocity * (n.duration >= 1 ? .94 : .83), lyric: !i || n.duration >= 1 ? 'Wu' : 'u' }));
    const joined = kept.concat(line).sort(order);
    if (!singable(p, singer, joined, room)) continue;
    singer.notes = joined;
    report.changes.push(singer.shortName + ' 接唱前奏里反复出现的高声线，保留 ' + line.length + ' 个原声起音和时值。');
    return line;
  }
  report.warnings.push('前奏的高声线不适合当前分工，已保留在原谱供试听。');
}

// Before the bass enters, the only arrangement cue may be a pitched vocal
// chop with a corresponding drum stroke. Use the repeated rhythm as a call
// and response. No new chord is inferred and no invented note gets a source ID.
function pickup(source: ScoreProject, p: ScoreProject, cue: NoteEvent[], protectedSpans: Span[]) {
  const { options, report } = p.arrangement!;
  const backing = source.source.analysis?.independentVocals?.backingPartId;
  const part = source.parts.find(v => v.id === backing && v.role === 'harmony');
  const singers = ['voice-a2', 'voice-t'].map(id => p.parts.find(v => v.id === id));
  if (!part || part.roleSource === 'manual' || !singers[0] || !singers[1]) return;
  const ceiling = Math.min(cue[0].start, ...p.parts.filter(v => v.role === 'bass').flatMap(v => v.notes.map(n => n.start)),
    ...p.chords.map(c => c.start));
  const voiced = part.notes.filter(n => pitched(n) && n.origin === 'transcribed' && n.start < ceiling &&
    n.duration >= .25 && !n.lyric && plain(n)).sort(order);
  const hits = p.parts.find(v => v.role === 'percussion')?.notes.filter(n => n.start < ceiling && n.velocity >= .4) ?? [];
  if (voiced.length < 6 || hits.length < 4 || ceiling - voiced[0].start < 7) return;
  const window = { start: voiced[0].start, end: ceiling };
  if (singers.some(v => v!.notes.some(n => intersects(n, window))) ||
      protectedSpans.some(r => r.start < ceiling && r.end > window.start)) return;
  const rhythm = new Set(voiced.map(n => n.start));
  const motif = voiced.filter(n => Number.isInteger(n.start * 2) &&
    [-8,-4,4,8].some(d => rhythm.has(n.start + d)) && hits.some(h => Math.abs(h.start - n.start) < .1));
  if (new Set(motif.map(n => Math.floor(n.start / 4))).size < 2 || motif.length < 4) return;
  // Prefer two distinct colours heard in BOTH the cue and the preceding
  // backing. Reject a semitone and keep them independent of the bass register.
  const classes = new Map<number, number>();
  for (const n of voiced) {
    const pc = (n.midi! + options.transpose) % 12;
    if (cue.some(m => m.midi! % 12 === pc)) classes.set(pc, (classes.get(pc) ?? 0) + n.duration);
  }
  const pitches = (singer: ScorePart) => Array.from({length: 128}, (_, i) => i).filter(m =>
    inRange(singer, m) && classes.has(m % 12));
  const choices = pitches(singers[0]).flatMap(high => pitches(singers[1]!).filter(m => high - m >= 3 && high - m <= 8)
    .map(low => ({ high, low, weight: classes.get(high%12)! + classes.get(low%12)! -
      .15 * (Math.abs(high-65) + Math.abs(low-59)) })));
  if (!choices.length) return;
  const { high, low } = choices.sort((a,b) => b.weight - a.weight)[0];
  const answers: NoteEvent[][] = [[], []];
  let last = -Infinity;
  for (const n of motif) {
    if (n.start - last < .75) continue;
    const i = Number(n.start % 4 >= 2);
    const voice = answers[i];
    const call = !voice.length || n.start - end(voice.at(-1)!) >= 1;
    if (i && !answers[0].length) continue;
    const duration = Math.min(ceiling - n.start, call ? .75 : .5);
    if (duration < .5) continue;
    const rise = (n.start - window.start) / (window.end - window.start);
    voice.push({ id: 'pickup-' + n.id, start: n.start, duration, midi: i ? low : high,
      origin: 'arranged', vocalTask: 'inner-pulse', velocity: .39 + .15*rise + (call ? .07 : 0),
      lyric: i ? (call ? 'Dom' : 'dm') : (call ? 'Du' : 'ba') });
    last = n.start;
  }
  if (answers.some((line,i) => line.length < 2 || !singable(p, singers[i]!, [...line, ...singers[i]!.notes], window))) return;
  answers.forEach((line,i) => singers[i]!.notes.unshift(...line));
  report.changes.push('低音进来前，按伴唱和鼓共同出现的节奏为中声部写了轮答。');
}

// Re-check the rests as well as both measured lines before assigning
// unpitched calls. Only the attack times come from the recording.
export function currentOpeningPulses(source: ScoreProject, first: number) {
  const data = source.source.analysis?.openingRhythm, grid = source.source.analysis?.rhythm;
  const opening = source.parts.find(v => v.id === 'vocal-opening');
  const guide = source.parts.find(v => v.id === data?.backingPartId && v.role === 'harmony');
  if (!opening?.notes.length || opening.roleSource === 'manual' || !guide?.notes.length || guide.roleSource === 'manual' ||
      data?.version !== 'opening-rhythm-1' || !grid || data.bpm !== grid.bpm || data.bpm !== source.tempo ||
      data.offsetSeconds !== grid.offsetSeconds || !Number.isFinite(data.offsetSeconds) || data.until !== first ||
      !Array.isArray(data.pulses) || data.pulses.length < 6 || data.pulses.length > 128 ||
      !vocalAnchorsMatch(opening.notes, data.opening, 0, first) ||
      !vocalAnchorsMatch(guide.notes, data.backing, 0, first)) return;
  const start = Math.min(...opening.notes.map(n => n.start));
  if ([...opening.notes, ...guide.notes].some(n => n.start < first && (n.origin !== 'transcribed' || n.lyric || !plain(n)))) return;
  const pulses: { start: number; duration: number; accent: boolean }[] = [];
  for (const pulse of data.pulses) {
    if (!pulse || !Number.isInteger(pulse.start * 4) || pulse.start <= start || pulse.start >= first ||
        !Number.isInteger(pulse.sourceStartMs) || pulse.sourceStartMs < 0 || typeof pulse.accent !== 'boolean' ||
        !(pulse.distance >= 0 && pulse.distance <= 7) ||
        Math.abs(pulse.sourceStartMs / 1000 - (grid.offsetSeconds + pulse.start * 60 / grid.bpm)) > .08 ||
        (pulses.length && pulse.start - pulses.at(-1)!.start < 1)) return;
    const duration = Math.min(first - pulse.start, pulse.accent ? .5 : .25);
    if (duration < .25) continue;
    pulses.push({ start: pulse.start, duration, accent: pulse.accent });
  }
  if (pulses.length >= 6) return { start, pulses };
}

function openingRhythm(source: ScoreProject, p: ScoreProject, first: number, protectedSpans: Span[]) {
  const guide = currentOpeningPulses(source, first);
  if (!guide) return;
  const { start, pulses } = guide;
  const window = { start, end: first };
  const { options, report } = p.arrangement!;
  const { seconds } = scoreClock(p);
  // A long response can become the other half of a spoken pickup. Let
  // one singer answer the high figure and the partner take the downbeat.
  const pickup = p.parts.filter(v => v.role === 'lead').flatMap(v => v.notes)
    .filter(n => n.start >= first && n.start < first+4 && n.velocity > 0).sort(order);
  const relay = options.ensemble?.Solo === 2 && !options.trimIntroBars && first-start >= 8 && first-pulses.at(-1)!.start <= 2 &&
    pickup.length >= 2 && pickup[0].start === first && pickup.slice(0, 2).every(n => n.vocalDelivery === 'spoken');
  // With no measured duets the relay would otherwise run only after
  // writing the sections. Do not force a split in a one-phrase tune.
  if (relay) relayLead(p);
  const solos = p.parts.filter(v => v.role === 'lead');
  const answer = relay && solos.length === 2 && solos.find(v => v.notes.every(n =>
    seconds(n.start) - seconds(first) >= MIN_BREATH_SECONDS));
  const section = p.parts.find(v => v.id === 'voice-s2' && v.role === 'harmony');
  for (const part of [answer, section]) {
    if (!part) continue;
    const solo = part.role === 'lead';
    const range = options.ensemble?.ranges?.[solo ? 'Solo' : 'S'] ?? part.range;
    const kept = roomInPads(part, window, protectedSpans);
    if (!range || !kept) continue;
    const line = pulses.map(({start, duration, accent}, i): NoteEvent => ({
      id: 'opening-pulse-' + i, origin: 'arranged', vocalTask: solo ? 'opening-call' : 'inner-pulse',
      midi: Math.round((range[0] + range[1]) / 2), start, duration,
      velocity: accent ? .53 : .43, lyric: accent ? 'Eh-weh' : 'Eh', vocalDelivery: 'spoken',
    }));
    const joined = kept.concat(line).sort(order);
    if (!singable(p, part, joined, window)) continue;
    part.notes = joined;
    report.changes.push(part.shortName + ' 在前奏高声线下接过反拍。' + line.length +
      ' 个起音来自伴唱分轨，衬词和长短可按排练调整。');
    return;
  }
}

// Divisi can fit a short measured response an octave down before the
// whole upper contour is known. If both passes heard the same consonants,
// carry the original events into the longer line instead of singing twice.
function sharedAnswer(p: ScoreProject, turn: ReturnType<typeof currentUpperTurns>[number],
  layers: ReturnType<typeof currentVocalLayers>, line: Pitch[], room: Span) {
  const ids = new Set(turn.notes.map(n => n.id));
  const matches = p.parts.flatMap(part => part.notes.filter(n => n.sourceRef && ids.has(n.sourceRef))
    .map(note => ({ part, note })));
  if (!matches.length) return { line };
  const donor = matches[0].part;
  const layer = layers.find(l => l.branch === 'lead' && l.notes.length === matches.length &&
    l.notes.every((n,i) => n.id === matches[i].note.sourceRef));
  if (!layer || donor.role !== 'harmony' || donor.roleSource === 'manual') return;
  const moved = new Set<NoteEvent>();
  for (const [i, {part,note}] of matches.entries()) {
    const src = layer.notes[i];
    const j = turn.notes.findIndex(n => n.id === src.id);
    const item = turn.notes[j];
    if (part !== donor || note.vocalTask !== 'recorded-harmony' || note.origin !== 'arranged' ||
        !pitched(note) || !plain(note) || note.retainedLeadEvent || note.writtenPitch ||
        note.midi + 12 !== line[j].midi || src.midi !== item.midi || src.start !== item.start ||
        src.sourceStartMs !== item.sourceStartMs || src.sourceEndMs !== item.sourceEndMs ||
        note.start !== src.start || note.duration !== src.duration || end(note) > room.end + eps ||
        donor.notes.some(n => n.tieTo === note.id || n.slurTo === note.id)) return;
    line[j] = { ...note, midi: line[j].midi };
    moved.add(note);
  }
  // Only a proposed vowel can yield to the recorded release.
  for (let i = 1; i < line.length; i++) {
    const at = end(line[i-1]), n = line[i];
    if (at <= n.start + eps) continue;
    if (n.sourceRef || end(n) - at < .25 - eps) return;
    line[i] = { ...n, start: at, duration: end(n) - at };
  }
  const remaining = donor.notes.filter(n => !moved.has(n));
  if (!singable(p, donor, remaining, room)) return;
  return { line, donor, remaining, moved };
}

// A short bend heard over an independent line can suggest a section
// answer, but cannot identify another soloist. Keep the whole contour in
// one register. A real singer's line takes priority over the proposal.
function upperAnswers(source: ScoreProject, p: ScoreProject, lead: ScorePart, protectedSpans: Span[]) {
  const { options, report } = p.arrangement!;
  const turns = currentUpperTurns(source, lead);
  if (!turns.length) return;
  const layers = currentVocalLayers(source, lead);
  let written = 0;
  for (const [k, turn] of turns.entries()) {
    const room = { start: turn.notes[0].start, end: end(turn.notes.at(-1)!) };
    if (protectedSpans.some(r => r.start < room.end && r.end > room.start)) continue;
    const proposed = turn.notes.map((n,i): Pitch => ({
      id: 'upper-turn-' + k + '-' + i, midi: n.midi + options.transpose, start: n.start, duration: n.duration,
      velocity: i && n.start === end(turn.notes[i-1]) ? .55 : .64,
      lyric: !i || n.start > end(turn.notes[i-1]) ? 'Ooh' : 'oo', origin: 'arranged', vocalTask: 'upper-answer',
    }));
    const answer = sharedAnswer(p, turn, layers, proposed, room);
    if (!answer) continue;
    const { line, donor, remaining, moved } = answer;
    const fixed = p.parts.flatMap((v,j) => {
      if (v.role === 'percussion') return [];
      const free = v.role === 'harmony' ? pads(v, protectedSpans) : new Set();
      return v.notes.filter(pitched).filter(n => intersects(n, room) && !free.has(n) && !moved?.has(n))
        .map(note => ({note, rank: v.role === 'lead' ? -1 : j}));
    });
    if (line.some(n => fixed.some(({note}) => Math.abs(n.midi-note.midi) === 1 &&
      n.start < end(note) - eps && end(n) > note.start + eps))) continue;
    if (line.filter(n => fixed.some(({note}) => n.midi === note.midi &&
      Math.min(end(n),end(note)) - Math.max(n.start,note.start) >= n.duration/2)).length >= line.length/2) continue;
    const seats = p.parts.flatMap((v,rank) => {
      if (v.role !== 'harmony' || !/^voice-[sa]2?$/.test(v.id)) return [];
      const which = v.id.startsWith('voice-s') ? 'S' : 'A';
      const range = options.ensemble?.ranges?.[which] ?? v.range;
      if (!range || line.some(n => n.midi < range[0] || n.midi > range[1] ||
          fixed.some(f => f.rank >= 0 && (f.rank-rank)*(f.note.midi-n.midi) > 0 &&
            f.note.start < end(n)-eps && end(f.note) > n.start+eps))) return [];
      const kept = roomInPads(v, room, protectedSpans);
      if (!kept) return [];
      const notes = kept.concat(line).sort(order);
      if (!singable(p, v, notes, room)) return [];
      const centre = (range[0]+range[1])/2;
      const cost = line.reduce((s,n) => s+Math.abs(n.midi-centre), 0)/line.length;
      return [{v, notes, cost}];
    });
    const best = seats.sort((a,b) => a.cost-b.cost)[0];
    if (best) {
      best.v.notes = best.notes;
      if (donor && remaining) {
        donor.notes = remaining;
        report.changes.push(best.v.shortName + ' 在原音区接完整句，' + donor.shortName + ' 不再重复同一组起音。');
      }
      written++;
    }
  }
  if (written) report.changes.push('参考人声里的高音转折，给分部写了 ' + written + ' 句答唱。');
}

// Build each bar from its own kit and bass attacks. Recurrence and a
// sustained lead determine how much room there is for an answer. A bar
// with no evidence never borrows the drum pattern of a neighbouring bar.
function bandPhrases(source: ScoreProject, p: ScoreProject, bass: ScorePart) {
  // A moving bass does not imply that the upper harmony is detached.
  // Prefer the short-chord writer when we have its aligned attack/release
  // evidence. Otherwise listen for a chord still sounding between attacks.
  const sustained = new Map<number, Colour>();
  if (!currentBars(source, bass).length) {
    for (const [at, bar] of currentColours(source, bass)) {
      const ringing = bar.pitches.filter((row, i) => {
        const beat = at + i / 2;
        const c = bar.chords.find(c => c.start <= beat && end(c) > beat);
        return c && new Set(c.pitches.filter(m => includesTone(row, m)).map(m => m % 12)).size >= 2;
      });
      if (ringing.length >= 6) sustained.set(at, bar);
    }
  }
  const drums = source.parts.find(v => v.id === p.arrangement!.options.vpSourceId && v.role === 'percussion');
  const lead = p.parts.filter(v => v.role === 'lead').flatMap(v => v.notes.filter(n => n.velocity > 0));
  const pulses = new Map<number, { low: number; drum: number }>();
  const add = (line: NoteEvent[], type: 'low' | 'drum') => {
    for (const n of line) {
      if (!pitched(n) || n.velocity < .44 || n.sourceTuplet || n.origin === 'manual' ||
          (type === 'drum' && (n.midi < 35 || n.midi > 40))) continue;
      // Only comp to notated subdivisions. Leave a late pickup and a
      // swung subdivision on the original beat in the bass and VP.
      if (!Number.isInteger(n.start * 8)) continue;
      const at = pulses.get(n.start) ?? { low: 0, drum: 0 };
      at[type] = Math.max(at[type], n.velocity);
      pulses.set(n.start, at);
    }
  };
  add(bass.notes, 'low');
  add(drums?.notes ?? [], 'drum');
  const entries = [...pulses].sort(([a],[b]) => a-b);
  // With a second treble line and an active rhythm section, assigning a
  // different syncopation to every vowel makes even a held chord sound busy.
  const split = !p.arrangement!.options.recordingFeel && drums && p.parts.some(v => v.id === 'voice-s2') &&
    p.parts.filter(v => v.role === 'lead').length === 1;
  const replies = p.parts.filter(v => v.role === 'harmony').flatMap(v =>
    v.notes.filter(n => n.vocalTask || n.sourceRef));
  return Array.from({length: p.measures}, (_, i) => {
    const start = i * 4, stop = start + 4;
    const here = lead.filter(n => n.start < stop && end(n) > start);
    const around = lead.filter(n => n.start < stop + 4 && end(n) > start - 4);
    const hits = entries.filter(([x]) => x >= start && x < stop);
    const held = around.some(n => pitched(n) && n.duration >= 1.75);
    const hook = held && hits.filter(([,a]) => a.drum).length >= 3 && hits.some(([,a]) => a.low);
    const rapid = here.length >= 6 || here.some(n => n.vocalDelivery === 'spoken');
    const response = held && !rapid && here.length < 4;
    const offbeats = hits.flatMap(([x, voice]) => {
      if (Number.isInteger(x)) return [];
      const repeats = [-16,-8,-4,4,8,16].filter(d => pulses.has(x+d)).length;
      const both = voice.low && voice.drum;
      if (!both && !repeats) return [];
      const shared = here.some(n => Math.abs(n.start - x) < .1);
      const score = Math.max(voice.drum, voice.low) + .48 * Number(!!both) + .14 * Math.min(3, repeats)
        + .25 * Number(Number.isInteger(2 * x)) - (rapid && shared ? .35 : 0);
      return [{ x, score }];
    }).sort((a,b) => b.score - a.score || a.x - b.x);
    const layered = !!split && hits.filter(([,a]) => a.drum).length >= 2 &&
      hits.filter(([,a]) => a.low).length >= 2 && (here.length > 0 || around.length > 0);
    const answer = layered && replies.some(n => n.start < stop && end(n) > start);
    return { offbeats, hook, rapid, response, layered, answer, sustained: sustained.has(start), colour: sustained.get(start),
      playing: hits.length > 0, low: hits.some(([,a]) => a.low) };
  });
}

type Bar = ReturnType<typeof bandPhrases>[number];

// Separate a cushion of vowels, an inner syncopation and a response to the
// soloist. Cut the original generated vowel at the next breath or barline.
// Never push an attack beyond the chord, the pad or the next singer's turn.
function articulate(n: Pitch, id: string, bars: Bar[], busy: Set<number>, edges: number[]) {
  const high = id === 'voice-s', tenor = id === 'voice-t';
  const result: NoteEvent[] = [];
  const stop = end(n);
  const put = (at: number, duration: number, lyric: string, strength: number, answer = false) => {
    result.push({ ...n, id: result.length ? n.id + '-turn-' + result.length : n.id, start: at, duration,
      lyric, velocity: Math.min(.79, n.velocity * strength),
      ...(answer ? { vocalTask: high ? 'upper-answer' : 'inner-pulse' } : {}) });
  };
  for (let t = n.start; t < stop - eps;) {
    const i = Math.floor(t / 4), bar = bars[i];
    const to = edges.find(x => x >= t + .5 && x <= stop - .5) ?? stop;
    const { rapid, hook, response } = bar;
    const moving = bar.layered ? !bar.answer && !rapid && (response ? high : tenor)
      : high ? response : tenor ? bar.low : hook || !bar.low || !rapid;
    const accents: number[] = [];
    if (moving) {
      for (const {x} of bar.offbeats) {
        if (bar.layered && (!Number.isInteger(x*2) || bar.offbeats.some(o => busy.has(o.x)))) continue;
        if (x < t + .5 || x > to - .5 || busy.has(x) || accents.some(a => Math.abs(a-x) < 1)) continue;
        accents.push(x);
        if (accents.length === (response && !high && !bar.layered ? 2 : 1)) break;
      }
    }
    accents.sort((a,b) => a-b);
    // One singer carries through a change while the others get off the
    // vowel early. Keep the last, unsupported chord as a soft release.
    const hold = bar.sustained || (bar.layered && (!tenor || rapid || bar.answer)) ||
      !bar.playing || (high && hook) || (!high && !tenor && rapid) || (tenor && !bar.low);
    const span = to - t;
    const first = accents[0] ?? to;
    const gate = hold ? span : high ? (rapid ? 1 : 1.5) : tenor ? 1 : 1.5;
    const duration = Math.min(gate, first - t - (!bar.sustained && accents.length && first - t >= .75 ? .25 : 0));
    put(t, duration, hold ? (hook ? 'Ah' : 'Oo') : tenor ? 'Dum' : high ? 'Oh' : 'Du',
      (bar.layered && (rapid || bar.answer) ? .78 : hook ? 1.08 : rapid ? .82 : .94) * (bar.playing ? 1 : .8));
    for (let j = 0; j < accents.length; j++) {
      const x = accents[j];
      const length = Math.min((accents[j+1] ?? to) - x, bar.sustained ? span : high ? 1.25 : tenor ? .625 : .75);
      put(x, length, high ? 'Wa' : tenor ? 'dm' : 'Da', hook ? 1.22 : 1.03, true);
      busy.add(x);
    }
    t = to;
  }
  return result;
}

// The divisi pass hears sustained blocks, before the final breaths and
// offbeats. Recheck a short measured answer over a held lead on the real
// gaps. Move only a complete section cue, never a solo or a linked note.
function seatReplies(source: ScoreProject, lead: ScorePart, p: ScoreProject, protectedSpans: Span[]) {
  const layers = currentVocalLayers(source, lead);
  const featured = new Set(octaveLeads(p, layers));
  const { options, report } = p.arrangement!;
  if (!featured.size) return featured;
  const voices = p.parts.filter(v => v.role !== 'percussion');
  const held = [...featured];
  for (const l of layers) {
    if (l.branch === 'stereo' || l.register || l.notes.length !== 1) continue;
    const [target] = l.notes;
    if (target.duration > 1) continue;
    for (const [i, v] of voices.entries()) {
      if (v.role !== 'harmony' || v.roleSource === 'manual') continue;
      const note = v.notes.find(n => n.sourceRef === target.id && n.vocalTask === 'recorded-harmony');
      if (!note || !pitched(note) || note.midi !== target.midi + options.transpose ||
          note.start !== target.start || note.duration !== target.duration || !plain(note) ||
          note.origin !== 'arranged' || note.writtenPitch || note.retainedLeadEvent ||
          v.notes.some(n => n.tieTo === note.id || n.slurTo === note.id) ||
          protectedSpans.some(r => intersects(note, r))) continue;
      const room = {start: note.start, end: end(note)};
      if (!held.some(n => intersects(n, room) && n.midi <= note.midi)) continue;
      const trial = { ...note, midi: note.midi - 12 };
      const range = options.ensemble?.ranges?.[v.id.startsWith('voice-s') ? 'S' : 'A'] ?? v.range;
      if (!range || trial.midi < range[0] || trial.midi > range[1] ||
          voices.some((other,j) => j !== i && other.notes.some(n => pitched(n) && intersects(n, room) &&
            (Math.abs(n.midi - trial.midi) <= 1 || (other.role !== 'lead' && (j-i)*(n.midi-trial.midi)>0)))) ||
          !singable(p, v, v.notes.map(n => n === note ? trial : n), room)) continue;
      note.midi = trial.midi;
      report.changes.push(v.shortName + ' 在主唱长音下低八度接唱录音短答句，保持原起音和收音。');
    }
  }
  return featured;
}

// Work outwards from the fixed lines. A chord tone has to be available
// throughout the note, not just at the attack. Two passes let a low answer
// free space for the neighbouring pad without ever retuning the answer.
function voicingEvents(p: ScoreProject, flexible: ReadonlyMap<NoteEvent, number>, bars?: Bar[]) {
  const voices = p.parts.filter(v => v.role !== 'percussion');
  const active = voices.flatMap((part,i) => part.notes.filter(pitched).map(note =>
    ({ note, index: part.role === 'lead' ? -1 : i, bass: part.role === 'bass' })));
  const events = voices.flatMap((part,i) => part.role !== 'harmony' ? [] : part.notes.flatMap((n,j) => {
    if (!flexible.has(n) || !pitched(n)) return [];
    const register = part.id.startsWith('voice-s') ? 'S' : part.id.startsWith('voice-a') ? 'A' : 'T';
    const range = p.arrangement!.options.ensemble?.ranges?.[register] ?? part.range;
    const chords = p.chords.filter(c => c.start < end(n) - eps && end(c) > n.start + eps);
    if (!range || !chords.length || chords[0].start > n.start + eps || end(chords.at(-1)!) < end(n)-eps ||
        chords.some((c,k) => k && c.start > end(chords[k-1]) + eps)) return [];
    const choices: number[] = [];
    for (let m = range[0]; m <= range[1]; m++) {
      if (chords.every(c => c.pitches.some(t => (m-t)%12 === 0))) choices.push(m);
    }
    const peers = active.filter(r => r.index !== i && r.note.start < end(n) - eps && end(r.note) > n.start + eps);
    const prev = part.notes[j-1], next = part.notes[j+1];
    const root = chords[0].pitches[0];
    const seventh = chords.every(c => c.pitches[0] === root && c.pitches.includes(root + 11))
      ? (root + 11) % 12 : undefined;
    const bar = bars?.[Math.floor(n.start / 4)];
    return [{ n, i, part, choices, peers, prev, next, seventh,
      sustained: bar?.sustained || bar?.layered, legato: bar?.layered }];
  }));
  return { voices, active, events };
}

function settleVoices(p: ScoreProject, flexible: Map<NoteEvent, number>, featured: Set<Pitch>, bars: Bar[]) {
  const { voices, active, events } = voicingEvents(p, flexible, bars);
  const { seconds } = scoreClock(p);
  const original = new Map([...flexible.keys()].map(n => [n, n.midi!]));
  for (const batch of [events, [...events].reverse()]) {
    for (const { n, i, part, choices, peers, prev, next } of batch) {
      const exposed = peers.filter(r => featured.has(r.note));
      let best = Infinity, pitch = n.midi;
      for (const m of choices) {
        const trial = { ...n, midi: m };
        let cost = .43 * Math.abs(m-original.get(n)!);
        if (exposed.some(r => m >= r.note.midi)) continue;
        for (const v of [prev,next]) {
          if (!v || !pitched(v)) continue;
          const [a,b] = v === prev ? [v,trial] : [trial,v];
          const gap = seconds(b.start)-seconds(end(a));
          if (awkwardVocalLeap(part,a,b,b.start-end(a),gap,4)) cost += 150;
          if (gap < .6) cost += .22 * Math.abs(v.midi-m);
        }
        for (const {note,index} of peers) {
          const duration = Math.min(end(note),end(n)) - Math.max(note.start,n.start);
          if (index !== -1 && (index-i)*(note.midi-m)>0) cost += flexible.has(note) ? 12 : 48;
          const distance = Math.abs(note.midi-m);
          const weight = Math.min(1, duration) * (duration < .24 ? .25 : 1);
          // A written major seventh two octaves above the bass is a chord colour.
          // A semitone against a fixed answer is never a way to hide a pad.
          if (rub(note.midi,m)) {
            if (distance === 1 && index < 0) cost += 64;
            const seventh = exposed.length && voices[index]?.role === 'bass' && m-note.midi >= 23 && distance%12 === 11;
            cost += weight * (distance <= 13 ? 15 : seventh ? 1 : 7);
          }
          if (distance%12 === 0) cost += weight * (distance ? 1 : exposed.length && index >= 0 ? 8 : 3);
        }
        if (cost < best) { best = cost; pitch = m; }
      }
      n.midi = pitch;
    }
  }
  const { delayed, released } = yieldToAnswer(p, flexible, { active, events }, seconds);
  spreadUnderMelody(events, featured, seconds);
  const moved = [...original].filter(([n, m]) => n.midi !== m).length;
  if (moved) p.arrangement!.report.changes.push('为给叠唱和答句留出音区，' + moved + ' 个伴唱音改用同和弦里的邻近音。');
  if (delayed || released) p.arrangement!.report.changes.push('有 ' + (delayed + released) +
    ' 处伴唱提前收音或等答句唱完再进入，避免声部交叉或半音相撞。');
}

function yieldToAnswer(p: ScoreProject, flexible: Map<NoteEvent, number>,
  { events, active }: Pick<ReturnType<typeof voicingEvents>, 'events' | 'active'>,
  seconds: (beat: number) => number, onlyCrossings = false) {
  // An answer can sit beyond every available chord tone in a singer's
  // range. Release the vowel at the answer or enter after it. Keep a
  // substantial syllable, its chord boundary and every syncopated attack.
  let delayed = 0, released = 0;
  for (const { n, i, part, choices, peers, next } of events) {
    if (n.vocalTask || !choices.includes(n.midi)) continue;
    const collides = ({ note, index }: typeof peers[number]) =>
      (index !== -1 && (index - i) * (note.midi - n.midi) > 0) || Math.abs(note.midi - n.midi) === 1;
    const hits = peers.filter(r => !flexible.has(r.note) && collides(r) &&
      (!onlyCrossings || (r.index >= 0 && (r.index - i) * (r.note.midi - n.midi) > 0)) &&
      Math.min(end(n), end(r.note)) - Math.max(n.start, r.note.start) > eps);
    if (!hits.length) continue;
    const release = Math.min(...hits.map(r => r.note.start));
    if (release - n.start >= Math.max(.5, n.duration / 3) && Number.isInteger(release * 4) &&
        seconds(release) - seconds(n.start) >= .18) {
      n.duration = release - n.start;
      released++;
      continue;
    }
    const at = Math.max(...hits.map(r => end(r.note)));
    const available = Math.min(onlyCrossings ? end(n) : flexible.get(n)!, next?.start ?? Infinity);
    const stop = Math.min(available, Math.max(end(n), at + .5));
    if (at - n.start > 1.5 || at > end(n) + eps ||
        (at < end(n) - eps && at - n.start > n.duration / 2) ||
        !Number.isInteger(at * 4) || stop - at < .5 - eps || seconds(stop) - seconds(at) < .18 ||
        (stop > end(n) + eps && !p.chords.some(c => c.start <= at && end(c) >= stop && c.pitches.some(m => (m - n.midi) % 12 === 0))) ||
        active.some(r => r.index !== i && collides(r) && r.note.start < stop - eps && end(r.note) > at + eps)) continue;
    const trial = { ...n, start: at, duration: stop - at };
    if (!singable(p, part, part.notes.map(m => m === n ? trial : m), { start: n.start, end: stop })) continue;
    Object.assign(n, trial);
    delayed++;
  }
  return { delayed, released };
}

// On a repeated syncopated riff, let the mouth close on the last quarter
// of each long syllable. The instrument can keep ringing. Work on the
// finished bass so all voicings still account for the full source gate.
function releaseBass(source: ScoreProject, p: ScoreProject, bass: ScorePart, protectedSpans: Span[]) {
  const { options, report } = p.arrangement!;
  const kit = source.parts.find(v => v.role === 'percussion' && v.id === options.vpSourceId);
  const singer = p.parts.find(v => v.id === 'voice-b' && v.role === 'bass');
  if (!kit || !singer || kit.roleSource === 'manual' || bass.roleSource === 'manual' || options.bassDevelopment) return;
  const fixed = new Set([...bass.notes, ...singer.notes].flatMap(n => [n.tieTo, n.slurTo]));
  const byBar = (part: ScorePart) => {
    const bars = Array.from({length: p.measures}, () => [] as Pitch[]);
    for (const n of part.notes.filter(pitched)) bars[Math.floor(n.start / 4)]?.push(n);
    return bars;
  };
  const drums = byBar(kit), sourceNotes = byBar(bass);
  const vocal = new Set(source.parts.find(v => v.id === options.leadPartId)?.notes.filter(pitched)
    .map(n => Math.floor(n.start / 4)));
  const patterns = new Map<string, Pitch[][]>();
  for (const [bar, notes] of byBar(singer).entries()) {
    if (!vocal.has(bar)) continue;
    const start = bar * 4;
    const strokes = drums[bar].filter(n => n.velocity >= .5 && n.origin === 'transcribed');
    if (!strokes.some(n => n.midi === 36 && n.start === start) || !strokes.some(n => n.midi === 38)) continue;
    if (notes[0]?.start !== start || notes.filter(n => n.duration >= 1.25).length < 2 ||
        !notes.some(n => Math.abs(n.start - Math.floor(n.start) - .5) <= .125)) continue;
    const origin = sourceNotes[bar];
    if (origin.length !== notes.length || origin.some((n, i) => n.origin !== 'transcribed' || n.lyric ||
        !plain(n) || fixed.has(n.id) || Math.abs(n.start - notes[i].start) > .125 ||
        (n.midi + options.transpose - notes[i].midi) % 12)) continue;
    // Use the contour and rough pulse to recognise repeats, never to
    // replace the local pitches, attacks or an existing breathing rest.
    const key = notes.map(n => Math.round((n.start - start) * 2) + ':' + (n.midi - notes[0].midi)).join(',');
    const group = patterns.get(key) ?? [];
    group.push(notes);
    patterns.set(key, group);
  }
  let count = 0;
  for (const bars of patterns.values()) {
    if (bars.length < 2) continue;
    for (const n of bars.flat()) {
      if (n.duration < 1.25 || n.duration > 3.25 || n.origin !== 'arranged' || n.vocalTask || n.sourceRef ||
          !/^groove-b-\d+$/.test(n.id) || !plain(n) || fixed.has(n.id) || n.articulation ||
          (n.lyric !== 'Dum' && n.lyric !== 'dn') ||
          !Number.isInteger(n.start * 16) || protectedSpans.some(r => intersects(n, r))) continue;
      const release = Math.round(4 * n.start + 3 * n.duration) / 4;
      if (release <= n.start || release >= end(n)) continue;
      n.duration = release - n.start;
      n.lyric = n.lyric === 'Dum' ? 'Dm' : 'dm';
      count++;
    }
  }
  if (count) report.changes.push('Bass 在重复切分里提前收住 ' + count + ' 个长音，给鼓点和下一次咬字留空。');
}

// A short answer can pass through a chord where no other register fits.
// Give the singer the gap, not the whole remainder of a long vowel. A
// resumption is new writing; the measured line keeps its own identity.
function leaveAnswerRoom(p: ScoreProject, protectedSpans: Span[]) {
  const choir = p.parts.filter(v => v.role === 'harmony');
  const fixed = choir.flatMap((v, index) => v.notes.filter(pitched)
    .filter(n => n.vocalTask || n.sourceRef || n.id.startsWith('cue-')).map(n => ({ n, index })));
  const { seconds } = scoreClock(p);
  let changes = 0;
  for (const [i, part] of choir.entries()) {
    if (part.symbols?.length) continue;
    const free = pads(part, protectedSpans);
    const ids = new Set(part.notes.map(note => note.id));
    for (const n of free) {
      if (n.writtenPitch || n.articulation || n.dynamic || n.fermata || n.lyricReading ||
          (n.lyric && !/^(oo[h]?|ah|mm)$/i.test(n.lyric))) continue;
      const hits = fixed.filter(({ n: answer, index }) => (index-i)*(answer.midi-n.midi!) > 0 &&
        answer.start < end(n)-eps && end(answer) > n.start+eps);
      if (!hits.length) continue;
      const pieces: NoteEvent[] = [];
      let serial = 0;
      let start = n.start;
      const retain = (stop: number) => {
        if (stop-start < .5 || seconds(stop)-seconds(start) < .2) return;
        const piece = { ...n, start, duration: stop - start };
        if (pieces.length) {
          do piece.id = n.id + '-resume-' + ++serial; while (ids.has(piece.id));
          ids.add(piece.id);
          piece.lyric ||= 'oo';
        }
        pieces.push(piece);
      };
      for (const { n: answer } of hits.sort((a,b) => a.n.start - b.n.start)) {
        retain(answer.start);
        start = Math.max(start, end(answer));
      }
      retain(end(n));
      if (!pieces.length) {
        // Breath planning may have left a tiny repeat before a change.
        // A separate new attack or a word never yields its entire slot.
        const j = part.notes.indexOf(n), previous = part.notes[j-1], next = part.notes[j+1];
        if (n.duration >= .5 || n.lyric || !/^groove-[sat]-breath-\d+$/.test(n.id) ||
            previous?.midi !== n.midi || seconds(n.start)-seconds(end(previous)) < MIN_BREATH_SECONDS-eps ||
            !next || Math.abs(next.start-end(n)) > eps) continue;
      }
      if (pieces.some(v => (v.start !== n.start && !Number.isInteger(v.start*4)) ||
          (end(v) !== end(n) && !Number.isInteger(end(v)*4)))) continue;
      const line = part.notes.flatMap(note => note === n ? pieces : [note]);
      if (!singable(p, part, line, {start:n.start, end:end(n)})) continue;
      part.notes = line;
      changes++;
    }
  }
  if (changes) p.arrangement!.report.changes.push('有 ' + changes + ' 处持续伴唱为答句留空，保留答句音高和节奏。');
}

// Without a reliable syllable grid we cannot write syncopations. We can
// still seat a long vowel around a reply that entered during divisi. Keep
// attacks, breaths and all melodies fixed, even if no other voicing fits.
// This is part of *initial* chord selection, on the new score only. The
// versioner restores locked notes including tails separately per singer:
// a long held tenor must not reserve the soprano's next bar too.
export function voiceDividedVowels(p: ScoreProject, protectedSpans: Span[] = []) {
  const { options, locks } = p.arrangement!;
  if (locks?.length || hasSyllablePhrasing(p) || p.source.kind !== 'audio' || options.vocalWriting !== 'ensemble-2' ||
      p.timeSignature.join('/') !== '4/4' || options.vocalSplit || options.accompanimentIds?.length ||
      (options.engine !== 'lyrical' && options.engine !== 'groove') || !options.divisi?.length ||
      p.source.analysis?.quality?.arrangementDraftVersion !== 'recording-arrangement-draft-1') return;
  const flexible = new Map<NoteEvent, number>();
  for (const v of p.parts.filter(v => v.role === 'harmony')) {
    for (const n of pads(v, protectedSpans)) if (n.duration >= .5 && !n.writtenPitch) flexible.set(n, n.midi!);
  }
  const { events, active } = voicingEvents(p, flexible);
  const flowing = options.engine === 'lyrical' && options.recordingFeel === 'flowing';
  const affected = new Set<NoteEvent>();
  for (const { n, i, peers } of events) {
    if (peers.some(({ note, index, bass }) => Math.abs(note.midi - n.midi) === 1 ||
        (index >= 0 && (!bass || (flowing && Math.min(end(note), end(n)) - Math.max(note.start, n.start) >= .5)) &&
          ((index - i) * (note.midi - n.midi) > 0 || (note.midi - n.midi) % 12 === 0)))) {
      affected.add(n);
      for (const { note } of peers) affected.add(note);
    }
  }
  const vowels = events.filter(e => affected.has(e.n)).map(e => ({ ...e, sustained: true, legato: true }));
  spreadUnderMelody(vowels, new Set(), scoreClock(p).seconds);
  if (flowing) {
    const { delayed, released } = yieldToAnswer(p, flexible, { active, events }, scoreClock(p).seconds, true);
    if (delayed || released) p.arrangement!.report.changes.push('有 ' + (delayed + released) +
      ' 处伴唱在接句前收住或等接句唱完再进入。');
  }
  const count = [...flexible].filter(([n, pitch]) => n.midi !== pitch).length;
  // Chord boundaries were left open for this pass. A common tone with
  // no new consonant or dynamic is still one vowel, even across a bar.
  if (options.engine === 'groove') for (const part of p.parts) {
    if (part.role !== 'harmony' || part.symbols?.length) continue;
    const vowel = (n: NoteEvent) => flexible.has(n) && /^groove-[sat]-/.test(n.id) &&
      !n.articulation && !n.fermata && !n.dynamic && !n.lyricReading;
    const line: NoteEvent[] = [];
    for (const n of part.notes) {
      const prev = line.at(-1);
      if (prev && !n.lyric && vowel(prev) && vowel(n) && prev.midi === n.midi && prev.velocity === n.velocity &&
          prev.staff === n.staff && prev.voice === n.voice && Math.abs(end(prev) - n.start) < eps) {
        prev.duration = end(n) - prev.start;
      } else line.push(n);
    }
    part.notes = line;
  }
  if (count) p.arrangement!.report.changes.push('分部后重新配了 ' + count + ' 个和弦音，保留答句和换气位置。');
  if (options.engine === 'groove' && options.recordingFeel === 'strummed') leaveAnswerRoom(p, protectedSpans);
}

export function writeRecordingParts(source: ScoreProject, p: ScoreProject, protectedSpans: Span[] = []) {
  const { options } = p.arrangement!;
  if (!hasSyllablePhrasing(p) || options.engine !== 'groove' || options.groovePhrasing !== 'pulse' ||
      options.vocalSplit || options.accompanimentIds?.length || p.timeSignature.join('/') !== '4/4') return;
  const lead = source.parts.find(v => v.id === options.leadPartId);
  if (!lead || lead.role !== 'lead' || !lead.notes.length) return;
  const band = recordingBasis(source, lead);
  if (!band?.driven || band.bass?.id !== options.bassPartId) return;
  const first = Math.min(...lead.notes.map(n => n.start));
  const cue = openingLine(source, p, first, protectedSpans);
  if (options.difficulty === 'easy' || p.tempo < 78 || p.tempo > 156) return;
  const composed = singOpening(source, p, cue?.[0]?.start ?? first, protectedSpans);
  if (cue) {
    if (!composed) pickup(source, p, cue, protectedSpans);
    openingRhythm(source, p, first, protectedSpans);
  }
  if (!band.bass) return;
  releaseBass(source, p, band.bass, protectedSpans);
  const bars = bandPhrases(source, p, band.bass);
  if (bars.filter(b => b.offbeats.length > 0).length < 3) return;
  upperAnswers(source, p, lead, protectedSpans);
  const occupied = new Set(p.parts.filter(v => v.role === 'harmony').flatMap(v =>
    v.notes.filter(n => n.vocalTask).map(n => n.start)));
  const flexible = new Map<NoteEvent, number>();
  const edges = [...p.chords.map(c => c.start), ...bars.map((_, i) => i * 4)].sort((a,b) => a-b);
  for (const id of ['voice-s', 'voice-t', 'voice-a', 'voice-a2', 'voice-s2']) {
    const part = p.parts.find(v => v.id === id);
    if (!part) continue;
    const free = pads(part, protectedSpans, true);
    part.notes = part.notes.flatMap(n => {
      if (!free.has(n) || !pitched(n)) return [n];
      const line = id.endsWith('2') || n.duration < 1 || n.id.startsWith('groove-s-answer-')
        ? [n] : articulate(n, id, bars, occupied, edges);
      line.forEach(v => flexible.set(v, end(n)));
      return line;
    });
  }
  settleVoices(p, flexible, seatReplies(source, lead, p, protectedSpans), bars);
  shareAttacks(source, lead, p, bars, flexible, protectedSpans, singable);
  writeDetachedChords(source, p, band.bass, flexible, protectedSpans);
  ensemblePhrasing(source, p, lead, band.bass, protectedSpans, bars.flatMap(b => b.colour ?? []));
  const turns = new Set(p.parts.flatMap(v => v.notes.filter(n => flexible.has(n) && n.vocalTask).map(n => n.start)));
  if (turns.size) p.arrangement!.report.changes.push('按低音和鼓分配了 ' + turns.size +
    (bars.some(b => b.layered) ? ' 处切分。主唱密集或女高二部接唱时，内声部以连唱为主。'
      : ' 处切分，主唱密集时收短伴唱，在延长音下轮流回答。'));
}
