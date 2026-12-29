import { insertFormBars, sourceMeasureNumbers, type FormCut } from './arrangementForm';
import { beatsPerBar } from './music';
import { includesTone } from './recordingColours';
import { phraseLimitSeconds, vocalPhrases } from './vocalBreathing';
import { hasPitch } from './vocalDelivery';
import { scoreClock } from './scoreClock';
import type { NoteEvent, ScoreProject } from './types';

const end = (n: Pick<NoteEvent, 'start' | 'duration'>) => n.start + n.duration;
const writable = (n: NoteEvent) =>
  n.origin === 'arranged' &&
  !n.tieTo &&
  !n.slurTo &&
  !n.writtenPitch &&
  !n.sourceTuplet &&
  !n.graceBefore &&
  !n.ornament &&
  !n.vocalTask &&
  !n.retainedLeadEvent;

/** A cut before speech can leave a rhythm section playing a pickup to
 * nowhere. Close on a real band arrival. Never change the source clock,
 * supply a chord, or extend the singers beyond their breathing budget. */
export function closeBeforeNarration(p: ScoreProject, protectedSpans: FormCut[] = [], allowCoda = false) {
  const meta = p.arrangement;
  const boundary = meta?.options.omitNarrationAfter;
  if (
    !meta ||
    !boundary ||
    p.timeSignature.join('/') !== '4/4' ||
    meta.locks?.length ||
    sourceMeasureNumbers(p).at(-1) !== boundary ||
    p.parts.some((v) => v.symbols?.length)
  )
    return p;
  const bar = beatsPerBar(p);
  const stop = p.measures * bar;
  const from = stop - bar;
  const release = stop - 0.5;
  const bass = p.parts.filter((v) => v.role === 'bass');
  const kit = p.parts.filter((v) => v.role === 'percussion');
  if (
    bass.length !== 1 ||
    kit.length > 1 ||
    p.parts.some((v) => v.role === 'lead' && v.notes.some((n) => n.midi !== null && end(n) > from))
  )
    return p;
  const line = bass[0].notes.filter((n) => hasPitch(n) && end(n) > from).sort((a, b) => a.start - b.start);
  const anchor = line.filter((n) => n.start >= from && n.start <= release - 1.5 && n.duration >= 1).at(-1);
  if (
    !anchor ||
    !hasPitch(anchor) ||
    anchor.sourceRef ||
    !writable(anchor) ||
    !anchor.id.startsWith('riff-b-') ||
    end(anchor) < release - 1
  )
    return p;
  const at = anchor.start;
  const pickups = line.filter((n) => n.start > at);
  if (
    !pickups.length ||
    pickups.some(
      (n) =>
        !writable(n) ||
        n.sourceRef ||
        !n.id.startsWith('riff-b-') ||
        n.start < end(anchor) ||
        n.duration > 1 ||
        n.velocity >= anchor.velocity,
    )
  )
    return p;
  const band = p.parts.filter(
    (v) => v.role === 'harmony' && v.notes.some((n) => n.midi !== null && end(n) > at),
  );
  const held = band.flatMap((v) => v.notes.filter((n) => n.midi !== null && end(n) > at));
  if (
    held.length < 2 ||
    held.length !== band.length ||
    held.some(
      (n) =>
        n.start > at || end(n) < release || !writable(n) || n.sourceRef || !n.id.startsWith('section-chord-'),
    ) ||
    !held.some((n) => n.start === at) ||
    !p.chords.some(
      (c) =>
        c.start <= at + 0.5 &&
        end(c) >= release &&
        includesTone(c.pitches, anchor.midi!) &&
        held.some((n) => includesTone(c.pitches, n.midi!)),
    )
  )
    return p;
  const earliest = Math.min(at, ...held.map((n) => n.start));
  const sourceStop = bar * boundary;
  if (
    protectedSpans.some((s) => s.start < sourceStop && s.end > sourceStop - (stop - earliest)) ||
    p.parts.some((v) => v.notes.some((n) => (n.tieTo || n.slurTo) && end(n) >= earliest))
  )
    return p;
  const last = vocalPhrases(bass[0].notes, p.tempo).find((r) => r.start <= at && r.end > at);
  if (!last || ((release - last.start) * 60) / p.tempo > phraseLimitSeconds(meta.options.difficulty))
    return p;
  if (
    kit.some((v) =>
      v.notes.some((n) => n.start > at && (!writable(n) || !n.id.startsWith('vp-hit-') || n.duration > 1)),
    )
  )
    return p;

  const parts = p.parts.map((v) => {
    if (kit.includes(v)) return { ...v, notes: v.notes.filter((n) => n.start <= at) };
    if (v !== bass[0] && !band.includes(v)) return v;
    const notes = v.notes
      .filter((n) => !pickups.includes(n))
      .map((n) => (n === anchor || held.includes(n) ? { ...n, duration: release - n.start } : n));
    return { ...v, notes, symbols: [{ tool: 'diminuendo', staff: 1, beat: at, endBeat: release }] };
  });
  // Give the last vowel time to decay. The source clock stays untouched.
  // A held note entering the rit. must still fit the singer's breath.
  const upper = parts.find((v) => v.role === 'harmony' && v.symbols?.length);
  const slowing = { tool: 'tempo-rit' as const, staff: 1 as const, beat: from, endBeat: release };
  const clock = scoreClock({ ...p, parts: [{ ...bass[0], symbols: [slowing] }] });
  const space = Math.ceil(((0.3 * p.tempo) / 60) * 4) / 4;
  const fits = (notes: NoteEvent[]) =>
    vocalPhrases(notes, p.tempo).every(
      (phrase) =>
        phrase.end <= from ||
        clock.seconds(phrase.end) - clock.seconds(phrase.start) <=
          phraseLimitSeconds(meta.options.difficulty),
    );
  const breaths = new Map<(typeof parts)[number], NoteEvent[]>();
  const safe =
    upper &&
    !protectedSpans.some((s) => s.start < sourceStop && s.end > sourceStop - bar) &&
    parts
      .filter((v) => v.role === 'harmony' || v.role === 'bass')
      .every((v) => {
        if (fits(v.notes)) return true;
        const before = v.notes.find(
          (n) =>
            end(n) === at &&
            n.start >= from &&
            writable(n) &&
            !n.sourceRef &&
            n.id.startsWith('section-chord-') &&
            n.duration >= space + 0.5,
        );
        if (!before || !v.notes.some((n) => n.start === at)) return false;
        const notes = v.notes.map((n) => (n === before ? { ...n, duration: n.duration - space } : n));
        breaths.set(v, notes);
        return fits(notes);
      });
  if (safe) {
    for (const [part, notes] of breaths) part.notes = notes;
    upper.symbols!.push(slowing);
  }
  const changes = [
    ...meta.report.changes,
    '旁白前在最后一次低音落点收束。打击乐先停，和声' + (safe ? '渐慢、' : '') + '渐弱后一起收音。',
  ];
  const closed = { ...p, parts, arrangement: { ...meta, report: { ...meta.report, changes } } };
  return allowCoda && safe && !protectedSpans.some((s) => s.end > sourceStop - bar)
    ? releaseNinth(closed)
    : closed;
}

// A sustained ninth at a radio cut can resolve after the rhythm section
// stops. Use only the final recorded chord. The new bars have no recording
// counterpart, especially not the following speech.
function releaseNinth(p: ScoreProject) {
  const meta = p.arrangement!;
  const stop = p.measures * 4;
  const last = Math.max(
    ...p.parts.filter((v) => v.role === 'lead').flatMap((v) => v.notes.filter(hasPitch).map(end)),
  );
  // A removed vocal delay can expose a whole bar of the groove. Count
  // the release from the band arrival, not from the end of that delay.
  const groove = p.parts.some((v) => v.role === 'percussion' &&
    v.notes.filter((n) => n.midi !== null && n.start >= stop - 8 && n.start < stop - 4).length >= 4);
  const leadTail = p.measures - Math.ceil(last / 4);
  const count = leadTail === 2 && groove ? 3 : 4 - leadTail;
  const chord = p.chords.at(-1);
  if (
    count < 2 ||
    count > 3 ||
    !chord ||
    end(chord) !== stop ||
    chord.pitches.length !== 5 ||
    p.tempo < 72 ||
    p.tempo > 132 ||
    meta.options.transpose ||
    !meta.measureMap
  )
    return p;
  const [root, third, fifth, seventh, ninth] = chord.pitches;
  if (
    ![3, 4].includes(third - root) ||
    fifth - root !== 7 ||
    ![10, 11].includes(seventh - root) ||
    ninth - root !== 14
  )
    return p;
  const voices = p.parts.filter((v) => v.role === 'harmony' && v.symbols?.length);
  const bass = p.parts.find((v) => v.role === 'bass')!;
  if (voices.length !== 3) return p;
  const target = voices[0].notes.at(-1)!.midi!;
  const tonic = root + Math.round((target - third) / 12) * 12;
  const low = tonic - 24;
  const at = stop + (count - 1) * 4;
  const release = at + 3.5;
  const entry = stop + 4;
  const breath = Math.ceil(((0.3 * p.tempo) / 60) * 4) / 4;
  const parts = structuredClone(p.parts);
  const slowing = { tool: 'tempo-rit' as const, staff: 1 as const, beat: at, endBeat: release };
  const clock = scoreClock({ ...p, measures: p.measures + count, parts: [{ ...bass, symbols: [slowing] }] });
  for (const [i, old] of [...voices, bass].entries()) {
    const voice = parts.find((v) => v.id === old.id)!;
    const previous = voice.notes.at(-1)!;
    const first = [third + tonic - root, seventh + tonic - root - 12, tonic - 5, low][i];
    const second = [tonic + 2, tonic - 5, third + tonic - root - 12, low][i];
    if (
      !voice.range ||
      Math.abs(previous.midi! - first) > 7 ||
      [first, second, ...(i === 0 ? [tonic] : [])].some((m) => m < voice.range![0] || m > voice.range![1])
    )
      return p;
    const add = (start: number, until: number, midi: number, velocity: number) => {
      voice.notes.push({
        id: `coda-${voice.id}-${start}`,
        origin: 'arranged',
        midi,
        start,
        duration: until - start,
        velocity,
        lyric: 'oo',
      });
    };
    // Stagger the lower breaths so the ninth does not restart the entire chord.
    const turn = entry - (i === 3 ? 1 : i === 2 ? 0.5 : 0);
    // A common tone must cross the old cut. Otherwise everyone releases
    // together and the remaining measures sound like a second ending.
    if (previous.midi === first && end(previous) === stop - 0.5) {
      previous.duration = turn - breath - previous.start;
    } else add(stop, turn - breath, first, 0.48);
    const resolve = at + (count === 2 ? 1.5 : 0);
    add(turn, i === 0 ? resolve : release - (i === 3 ? 0.5 : 0), second, 0.38);
    if (i === 0) add(resolve, release, tonic, 0.31);
    voice.symbols = [
      { tool: 'diminuendo', staff: 1, beat: entry, endBeat: release },
      ...(i === 0 ? [slowing] : []),
    ];
    if (
      vocalPhrases(voice.notes, p.tempo).some(
        (r) =>
          r.end > stop &&
          clock.seconds(r.end) - clock.seconds(r.start) > phraseLimitSeconds(meta.options.difficulty),
      )
    )
      return p;
  }
  const next = {
    ...p,
    parts,
    source: { ...p.source },
    arrangement: structuredClone(meta),
    chords: p.chords.map((c) => (c === chord ? { ...c, duration: c.duration + count * 4 } : c)),
  };
  insertFormBars(next, p.measures + 1, count, p.measures);
  next.measures += count;
  const sections = next.arrangement.plan?.sections;
  const owner = sections?.at(-1);
  if (sections && owner && owner.startBar + owner.bars === next.measures + 1 && owner.bars >= 4) {
    const startBar = next.measures - 3;
    if (owner.bars === 4) sections.pop();
    else owner.bars -= 4;
    sections.push({
      ...owner,
      startBar,
      bars: 4,
      id: 'coda-' + startBar,
      label: '尾声',
      kind: 'outro',
      energy: 1,
      texture: 'pad',
      bass: 'sustain',
    });
  }
  const changes = next.arrangement.report.changes;
  changes[changes.length - 1] =
    '省去片尾旁白。最后四小节打击乐先停，内声部交替换气，女高从九音回到根音，渐慢渐弱。';
  return next;
}
