import { hasSyllablePhrasing, relayLead } from './leadRelay';
import { beatsPerBar } from './music';
import { scoreClock } from './scoreClock';
import type { BackingPhrase, NoteEvent, ScorePart, ScoreProject, VocalLayer } from './types';
import { awkwardVocalLeap, phraseLimitSeconds, vocalPhrases } from './vocalBreathing';
import { additionalSolo, hasPitch, supportingSolo, vocalPitchRange } from './vocalDelivery';

const eps = 1e-5;
const end = (n: { start: number; duration: number }) => n.start + n.duration;
const sounding = (n: NoteEvent) => n.midi !== null && n.velocity > 0;
const byStart = (a: NoteEvent, b: NoteEvent) => a.start - b.start;

export function vocalAnchorsMatch(notes: NoteEvent[], anchors: VocalLayer['anchors'], a: number, b: number) {
  if (!Array.isArray(anchors)) return false;
  const now = notes.filter((n) => n.start < b - eps && end(n) > a + eps);
  return (
    now.length === anchors.length &&
    now.every((n, i) => {
      const ref = anchors[i];
      return (
        ref?.id === n.id &&
        ref.midi === n.midi &&
        ref.start === n.start &&
        ref.duration === n.duration &&
        ref.vocalDelivery === n.vocalDelivery
      );
    })
  );
}

// A coincident entrance is not normally proof of a second soloist. For
// contrary motion both onset clocks and all the original anchors must
// survive. The backing decoder supplies rhythm, not the corrected pitch.
function pairedGuides(p: VocalLayer, bpm: number, origin: number) {
  if (p.register || p.kind !== 'duet' || p.notes.length < 4 || p.notes.length > 32 ||
      p.anchors.length !== p.notes.length) return;
  const ids: string[] = [];
  let contrary = 0;
  for (const [i, n] of p.notes.entries()) {
    const m = p.anchors[i];
    const guide = p.backingAnchors.find(g => 'contrary-' + g.id === n.id);
    if (!guide || guide.vocalDelivery || guide.start !== n.start || guide.duration !== n.duration ||
        m.vocalDelivery || m.midi === null || m.start !== n.start || m.duration < n.duration ||
        Math.abs(n.midi - m.midi) < 2 || Math.abs(n.midi - m.midi) > 10 ||
        n.pairedFrames < 2 || n.supportFrames > Math.ceil((n.sourceEndMs - n.sourceStartMs) / 40) ||
        Math.abs(n.sourceStartMs / 1000 - origin - n.start * 60 / bpm) > .065 + eps) return;
    if (i) {
      const prior = p.notes[i-1];
      const a = m.midi - p.anchors[i-1].midi!, b = n.midi - prior.midi;
      if (prior.sourceEndMs > n.sourceStartMs || (n.start - end(prior)) * 60 / bpm > .45 + eps ||
          Math.max(Math.abs(a), Math.abs(b)) > 5 || a*b > 0) return;
      if (a*b < 0) contrary++;
    }
    ids.push(guide.id);
  }
  return contrary >= 2 ? ids : undefined;
}

/** An edit to either line retires only the affected observation. Check the
 * empty space too. Inserted notes in a former rest change an answer's role. */
export function currentVocalLayers(source: ScoreProject, lead: ScorePart): VocalLayer[] {
  const analysis = source.source.analysis;
  const data = analysis?.independentVocals;
  const grid = analysis?.rhythm;
  if (
    source.source.kind !== 'audio' ||
    data?.version !== 'independent-vocals-1' ||
    lead.id !== data.partId ||
    !grid ||
    data.bpm !== grid.bpm ||
    data.offsetSeconds !== grid.offsetSeconds ||
    !Number.isFinite(grid.bpm) ||
    grid.bpm <= 0 ||
    !Number.isFinite(grid.offsetSeconds) ||
    !Array.isArray(data.phrases) ||
    data.phrases.length > source.measures * 16
  )
    return [];
  const backing = source.parts.find((p) => p.id === data.backingPartId && p.role === 'harmony');
  if (!backing || backing.roleSource === 'manual') return [];
  const guide = backing.notes.filter(sounding).sort(byStart);
  const melody = lead.notes.filter(sounding).sort(byStart);
  const written = source.parts
    .filter((v) => v.role === 'harmony')
    .flatMap((v) =>
      v.notes.filter((n) => sounding(n) && (v.roleSource === 'manual' || n.origin === 'manual')),
    );
  const total = source.measures * beatsPerBar(source);
  const used = new Set<string>();
  const accepted: VocalLayer[] = [];
  for (const p of data.phrases) {
    if (
      !p ||
      !['duet', 'response', 'harmony'].includes(p.kind) ||
      !['lead', 'backing', 'stereo', 'paired'].includes(p.branch) ||
      !Array.isArray(p.notes) ||
      !p.notes.length ||
      p.notes.length > 64
    )
      continue;
    if (
      !p.notes.every(
        (n, i) =>
          n &&
          typeof n.id === 'string' &&
          n.id &&
          !used.has(n.id) &&
          Number.isInteger(n.midi) &&
          n.midi >= 36 &&
          n.midi <= 88 &&
          Number.isFinite(n.start) &&
          n.start >= 0 &&
          Number.isFinite(n.duration) &&
          n.duration > 0 &&
          end(n) <= total + eps &&
          (!i || n.start >= end(p.notes[i - 1]) - eps) &&
          Number.isInteger(n.supportFrames) &&
          n.supportFrames >= 3 &&
          Number.isInteger(n.pairedFrames) &&
          n.pairedFrames >= 0 &&
          n.pairedFrames <= n.supportFrames &&
          Number.isFinite(n.sourceStartMs) &&
          Number.isFinite(n.sourceEndMs) &&
          n.sourceStartMs >= 0 &&
          n.sourceStartMs < n.sourceEndMs &&
          Math.min(n.sourceEndMs / 1000, grid.offsetSeconds + (end(n) * 60) / grid.bpm) >
            Math.max(n.sourceStartMs / 1000, grid.offsetSeconds + (n.start * 60) / grid.bpm),
      )
    )
      continue;
    const a = p.notes[0].start,
      b = end(p.notes.at(-1)!);
    if (
      written.some((n) => n.start < b - eps && end(n) > a + eps) ||
      !vocalAnchorsMatch(melody, p.anchors, a, b) ||
      !vocalAnchorsMatch(guide, p.backingAnchors, a, b) ||
      (p.kind === 'response') !== !p.anchors.length ||
      new Set(p.notes.map((n) => n.id)).size !== p.notes.length
    )
      continue;
    if (
      p.kind !== 'response' &&
      !p.notes.some(
        (n) =>
          n.pairedFrames > 0 &&
          p.anchors.some(
            (m) =>
              m.start < end(n) - eps &&
              end(m) > n.start + eps &&
              (m.vocalDelivery === 'spoken' || (m.midi !== null && Math.abs(n.midi - m.midi) > 1)),
          ),
      )
    )
      continue;
    if (p.branch === 'paired') {
      const ids = pairedGuides(p, grid.bpm, grid.offsetSeconds);
      if (!ids || ids.some(id => used.has(id)) ||
          melody.some(m => m.start < b - eps && end(m) > a + eps && (m.origin !== 'transcribed' || m.lyric))) continue;
      ids.forEach(id => used.add(id));
    } else if (p.branch === 'stereo') {
      const r = p.register;
      const n = p.notes[0];
      const shared = r?.sharedFrames !== undefined;
      const frames = shared ? r.sharedFrames : r?.contourFrames;
      if (
        !r ||
        p.kind !== 'duet' ||
        p.notes.length !== 1 ||
        !r.guideId ||
        used.has(r.guideId) ||
        n.id !== 'stereo-' + r.guideId ||
        n.midi !== r.main ||
        !Number.isInteger(r.distinctFrames) ||
        r.distinctFrames < 4 ||
        r.distinctFrames > n.pairedFrames ||
        frames === undefined ||
        !Number.isInteger(frames) ||
        frames < (shared ? 17 : 5) ||
        frames > Math.ceil((n.sourceEndMs - n.sourceStartMs) / 40) + 1 ||
        (shared &&
          (r.contourFrames !== undefined ||
            p.backingAnchors.length !== 1 ||
            n.sourceEndMs - n.sourceStartMs < 1000 ||
            n.supportFrames < 22 ||
            n.supportFrames > Math.ceil((n.sourceEndMs - n.sourceStartMs) / 40) ||
            n.sourceStartMs > 1000 * (grid.offsetSeconds + (a * 60) / grid.bpm) + 1 ||
            n.sourceEndMs < 1000 * (grid.offsetSeconds + (b * 60) / grid.bpm) - 1 ||
            n.pairedFrames > frames ||
            frames > n.supportFrames ||
            !p.anchors.some((m) => m.midi === p.backingAnchors[0].midi))) ||
        p.anchors.some(
          (m) => m.midi === null || Math.abs(m.midi - n.midi) <= 1 || m.vocalDelivery === 'spoken',
        ) ||
        melody.some(
          (m) => m.start < b - eps && end(m) > a + eps && (m.origin !== 'transcribed' || m.lyric),
        ) ||
        !p.backingAnchors.some(
          (m) =>
            m.id === r.guideId &&
            m.midi !== null &&
            Math.abs(m.midi - n.midi) === 12 &&
            m.start <= a + eps &&
            end(m) >= b - eps &&
            m.vocalDelivery !== 'spoken',
        )
      )
        continue;
      used.add(r.guideId);
    } else if (p.register !== undefined) {
      const n = p.notes[0];
      if (
        !p.register ||
        p.kind !== 'duet' ||
        p.branch !== 'backing' ||
        p.register.sharedFrames !== undefined ||
        p.notes.length !== 1 ||
        !Number.isInteger(p.register.distinctFrames) ||
        p.register.distinctFrames < 3 ||
        p.register.distinctFrames > n.pairedFrames ||
        Math.abs(p.register.main - n.midi) !== 12 ||
        p.anchors.some((m) => m.midi !== p.register!.main || m.vocalDelivery === 'spoken') ||
        !p.backingAnchors.some(
          (m) =>
            m.id === n.id &&
            m.midi === n.midi &&
            m.start <= n.start + eps &&
            end(m) >= end(n) - eps &&
            m.vocalDelivery !== 'spoken',
        )
      )
        continue;
    } else if (
      p.branch === 'backing' &&
      !p.notes.every((n) =>
        p.backingAnchors.some(
          (m) =>
            m.id === n.id &&
            m.midi === n.midi &&
            m.start === n.start &&
            m.duration === n.duration &&
            m.vocalDelivery !== 'spoken',
        ),
      )
    )
      continue;
    for (const n of p.notes) used.add(n.id);
    accepted.push(p);
  }
  return accepted.sort((a, b) => a.notes[0].start - b.notes[0].start);
}

/** These contours are not additional duet events. Keep a complete current
 * pair of source staves, including the rests underneath the proposed turn. */
export function currentUpperTurns(source: ScoreProject, lead: ScorePart, field: 'upperTurns' | 'stackedTurns' = 'upperTurns') {
  const data = source.source.analysis?.independentVocals, grid = source.source.analysis?.rhythm;
  if (source.source.kind !== 'audio' || !grid || data?.version !== 'independent-vocals-1' ||
      !Array.isArray(data[field]) || data[field].length > source.measures * 4 ||
      data.partId !== lead.id || lead.roleSource === 'manual' || data.bpm !== grid.bpm || data.bpm !== source.tempo ||
      !Number.isFinite(data.offsetSeconds) || data.offsetSeconds !== grid.offsetSeconds) return [];
  const guide = source.parts.find(v => v.id === data.backingPartId && v.role === 'harmony');
  if (!guide || guide.roleSource === 'manual') return [];
  const melody = lead.notes.filter(sounding).sort(byStart), backing = guide.notes.filter(sounding).sort(byStart);
  const manual = source.parts.filter(v => v.role === 'harmony' || v.role === 'lead')
    .flatMap(v => v.notes.filter(n => v.roleSource === 'manual' || n.origin === 'manual'));
  const seconds = (b: number) => data.offsetSeconds + b*60/data.bpm;
  return data[field].filter(t => {
    if (!t || !Array.isArray(t.notes) || t.notes.length < 3 || t.notes.length > 32) return false;
    if (!t.notes.every((n, i) => n && typeof n.id === 'string' && !!n.id && Number.isInteger(n.start*4) &&
        n.start >= 0 && n.duration >= .25 && n.duration <= 2.25 && Number.isInteger(n.duration*4) &&
        Number.isInteger(n.midi) && n.midi >= 36 && n.midi <= 88 && n.sourceStartMs >= 0 &&
        Number.isInteger(n.sourceStartMs) && Number.isInteger(n.sourceEndMs) &&
        Math.min(seconds(end(n)), n.sourceEndMs/1000) > Math.max(seconds(n.start), n.sourceStartMs/1000) &&
        Number.isInteger(n.supportFrames) && n.supportFrames >= 2 &&
        n.supportFrames <= Math.ceil((n.sourceEndMs-n.sourceStartMs)/40) &&
        Number.isInteger(n.independentFrames) && n.independentFrames >= 0 && n.independentFrames <= n.supportFrames &&
        (!i || (n.start >= end(t.notes[i-1]) && n.start-end(t.notes[i-1]) <= .5 &&
          Math.abs(n.midi-t.notes[i-1].midi) <= 5)))) return false;
    const a = t.notes[0].start, b = end(t.notes.at(-1)!);
    return b <= source.measures*4 && b-a <= 8 && new Set(t.notes.map(n => n.id)).size === t.notes.length &&
      new Set(t.notes.filter(n => n.independentFrames).map(n => n.midi)).size >= 2 &&
      t.notes.reduce((sum, n) => sum+n.independentFrames, 0) >= 6 &&
      !manual.some(n => n.start < b && end(n) > a) && Array.isArray(t.anchors) && t.anchors.length > 0 &&
      vocalAnchorsMatch(melody, t.anchors, a, b) && vocalAnchorsMatch(backing, t.backingAnchors, a, b);
  });
}

/** The older spectral pass and the separated lines can hear the same singer.
 * Keep a single owner for a measured line even when its estimate is octave shifted. */
export function overlapsVocalLayer(
  notes: { start: number; duration: number; midi: number }[],
  layers: VocalLayer[],
) {
  return layers.some((layer) =>
    notes.some((n) =>
      layer.notes.some(
        (m) => (n.midi - m.midi) % 12 === 0 && Math.min(end(n), end(m)) - Math.max(n.start, m.start) > eps,
      ),
    ),
  );
}

/** Both recognizers can agree on a single syllable and hear different
 * continuations. Only keep intact observed lines after that shared syllable.
 * Never break ornamental turns or let an inferred bridge become an entry. */
export function unclaimedPhrases(phrases: BackingPhrase[], layers: VocalLayer[]): BackingPhrase[] {
  if (!layers.length) return phrases;
  const result: BackingPhrase[] = [];
  for (const phrase of phrases) {
    if (!overlapsVocalLayer(phrase.notes, layers)) {
      result.push(phrase);
      continue;
    }
    if (phrase.kind !== 'parallel') continue;
    let run: BackingPhrase['notes'] = [];
    function finish() {
      const notes = run;
      run = [];
      if (notes.length < 3 || notes.every((n) => n.midi === notes[0].midi)) return;
      const a = notes[0].start,
        b = end(notes.at(-1)!);
      const anchors = phrase.anchors.filter((n) => n.start < b - eps && end(n) > a + eps);
      result.push({ ...phrase, notes, anchors });
    }
    for (const n of phrase.notes) {
      if (!n.observed || overlapsVocalLayer([n], layers)) finish();
      else run.push(n);
    }
    finish();
  }
  return result.sort((a, b) => a.notes[0].start - b.notes[0].start);
}

export function layerNotes(
  layer: VocalLayer,
  transpose: number,
  task: 'countervoice' | 'recorded-harmony',
): NoteEvent[] {
  return layer.notes.map((n, i) => ({
    id: 'vocal-' + layer.branch + '-' + n.id,
    sourceRef: n.id,
    vocalTask: layer.branch === 'stereo' ? 'recorded-lead' : task,
    start: n.start,
    duration: n.duration,
    midi: n.midi + transpose,
    origin: 'arranged',
    velocity: layer.branch === 'stereo' ? 0.8 : layer.register ? 0.46 : task === 'countervoice' ? 0.66 : 0.55,
    lyric: i === 0 ? 'Ooh' : undefined,
  }));
}

// Only an octave pair that was actually assigned can reserve the upper
// register. The measured note can be the pad OR the recovered melody.
export function octaveLeads(p: ScoreProject, layers = p.source.analysis?.independentVocals?.phrases) {
  const options = p.arrangement?.options;
  if (!hasSyllablePhrasing(p) || !options || !Array.isArray(layers)) return [];
  const solos = p.parts.filter(v => v.role === 'lead').flatMap(v => v.notes.filter(hasPitch)).filter(sounding);
  const support = solos.filter(supportingSolo);
  const evidence = new Map<string, VocalLayer>();
  for (const layer of layers) {
    if (layer?.kind !== 'duet' || !Array.isArray(layer.notes)) continue;
    for (const note of layer.notes) if (note?.id) evidence.set(note.id, layer);
  }
  return solos.filter(n => !supportingSolo(n) && n.duration >= 2 && support.some(m => {
    if (n.midi !== m.midi + 12 || together(n, m) < 1 - eps) return false;
    const recovered = n.vocalTask === 'recorded-lead';
    const measured = recovered ? n : m;
    const layer = measured.sourceRef && evidence.get(measured.sourceRef);
    if (!layer || !layer.notes.some(t => t?.id === measured.sourceRef && t.midi + options.transpose === measured.midi)) return false;
    if (recovered) return layer.branch === 'stereo' && m.vocalTask === 'lead-response';
    // A moving harmony may arrive at an octave without a register receipt
    // for the entire phrase. Check the assigned partner AND this anchor.
    return layer.branch === 'backing' && m.vocalTask === 'countervoice' && Array.isArray(layer.anchors) &&
      layer.anchors.some(a => a?.id === n.id && a.midi !== null && a.midi + options.transpose === n.midi);
  }));
}

/** Avoid singing a unison spill as a new solo. Preserve the observed register,
 * word boundaries and release rather than shifting a difficult note in isolation. */
function fits(part: ScorePart, line: NoteEvent[], p: ScoreProject, seconds: (beat: number) => number) {
  const from = line[0].start,
    to = end(line.at(-1)!);
  const options = p.arrangement!.options;
  const [low, high] = options.ensemble?.ranges?.Solo ?? [48, 79];
  if (part.notes.some((n) => sounding(n) && n.start < to - eps && end(n) > from + eps)) return false;
  const before = part.notes.filter((n) => sounding(n) && end(n) <= from + eps).at(-1);
  const after = part.notes.find((n) => sounding(n) && n.start >= to - eps);
  const bar = beatsPerBar(p);
  for (const [i, n] of line.entries()) {
    if (n.midi === null || n.midi < low || n.midi > high || seconds(end(n)) - seconds(n.start) < 0.12)
      return false;
    const prior = i ? line[i - 1] : before;
    if (
      prior &&
      awkwardVocalLeap(part, prior, n, n.start - end(prior), seconds(n.start) - seconds(end(prior)), bar)
    )
      return false;
  }
  if (
    after &&
    awkwardVocalLeap(part, line.at(-1)!, after, after.start - to, seconds(after.start) - seconds(to), bar)
  )
    return false;
  return !vocalPhrases([...part.notes, ...line].sort(byStart), seconds).some(
    (phrase) =>
      phrase.start < to - eps &&
      phrase.end > from + eps &&
      seconds(phrase.end) - seconds(phrase.start) > phraseLimitSeconds(options.difficulty),
  );
}

/** If a held upper/lower line emerges over another singer's last pitch,
 * hand the foreground to a free singer instead of jumping registers mid-word.
 * Both options keep the same two pitches, attacks and releases. */
function continueRegister(
  leads: ScorePart[],
  pad: NoteEvent[],
  p: ScoreProject,
  seconds: (beat: number) => number,
) {
  const start = pad[0].start,
    stop = end(pad[0]);
  const current = leads.find((v) =>
    v.notes.some((m) => sounding(m) && !m.vocalTask && m.start < stop - eps && end(m) > start + eps),
  );
  if (!current) return false;
  const other = leads.find((v) => v !== current)!;
  // One sustained vowel may have been decoded as several attacks. A
  // shorter pad does not tell us to swap singers halfway through it.
  const soundingNotes = current.notes.filter(sounding);
  const joins = (a: NoteEvent, b: NoteEvent) =>
    Math.abs(end(a) - b.start) < eps &&
    hasPitch(a) &&
    hasPitch(b) &&
    a.midi === b.midi &&
    !a.lyric &&
    !b.lyric &&
    !a.vocalTask &&
    !b.vocalTask;
  let first = soundingNotes.findIndex((m) => m.start < stop - eps && end(m) > start + eps);
  if (first < 0) return false;
  let last = first;
  while (last + 1 < soundingNotes.length && soundingNotes[last + 1].start < stop - eps) last++;
  while (first > 0 && joins(soundingNotes[first - 1], soundingNotes[first])) first--;
  while (last + 1 < soundingNotes.length && joins(soundingNotes[last], soundingNotes[last + 1])) last++;
  const main = soundingNotes.slice(first, last + 1);
  const keep = current.notes.filter((n) => !main.includes(n));
  const prior = keep.filter((n) => sounding(n) && end(n) <= main[0].start + eps).at(-1);
  const ids = new Set(main.map((m) => m.id));
  if (
    !prior ||
    !hasPitch(prior) ||
    prior.lyric?.trim().endsWith('-') ||
    !awkwardVocalLeap(
      current,
      prior,
      main[0],
      main[0].start - end(prior),
      seconds(main[0].start) - seconds(end(prior)),
      beatsPerBar(p),
    ) ||
    Math.abs(prior.midi - pad[0].midi!) > 3 ||
    main.some(
      (n) =>
        n.origin === 'manual' ||
        n.vocalTask ||
        !hasPitch(n) ||
        n.tieTo ||
        n.slurTo ||
        n.sourceTuplet ||
        n.lyric?.trim().endsWith('-'),
    ) ||
    keep.some((n) => (n.tieTo && ids.has(n.tieTo)) || (n.slurTo && ids.has(n.slurTo))) ||
    !fits(other, main, p, seconds) ||
    !fits({ ...current, notes: keep }, pad, p, seconds)
  )
    return false;
  current.notes = [...keep, ...pad].sort(byStart);
  other.notes = [...other.notes, ...main].sort(byStart);
  for (const v of leads) v.range = vocalPitchRange(v.notes);
  return true;
}

type ProtectedSpan = { start: number; end: number };
const together = (a: NoteEvent, b: NoteEvent) => Math.min(end(a), end(b)) - Math.max(a.start, b.start);
const rub = (a: number, b: number) => [1, 13].includes(Math.abs(a - b));
// Even a passing tone inside a sustained vowel belongs to the singer.
// A compound ninth has room to pass; an actual minor second does not.
const clashesWith = (line: NoteEvent[], m: NoteEvent) =>
  sounding(m) && hasPitch(m) && line.some((n) => {
    const distance = Math.abs(n.midi! - m.midi);
    return distance === 1 ? together(n, m) > eps :
      distance === 13 && together(n, m) > Math.min(0.25, n.duration * 0.4);
  });
const harmonySeats = new Map<string, 'S' | 'A' | 'T'>([
  ['voice-s', 'S'],
  ['voice-a', 'A'],
  ['voice-t', 'T'],
]);

// The harmony engine initially saw a single melody. If an independently
// measured lead emerges later, audition one alternative backing chord tone.
// Reserve the entire syllable, including the part outside the overlap.
// This is a proposal only. Never alter the choir for an unsingable duet.
export function harmonyAlternative(
  p: ScoreProject,
  event: NoteEvent,
  incoming: NoteEvent[],
  seconds: (beat: number) => number,
  protectedSpans: ProtectedSpan[],
  below?: ScorePart,
) {
  const { options } = p.arrangement!;
  const voice = p.parts.find((part) => part.notes.includes(event));
  const seat = voice && harmonySeats.get(voice.id);
  if (
    !voice ||
    !seat ||
    voice.role !== 'harmony' ||
    !voice.range ||
    !['groove', 'lyrical', 'jazz-ballad', 'v2'].includes(options.engine ?? 'v2') ||
    !hasPitch(event) ||
    event.origin !== 'arranged' ||
    (event.lyric && !/^(?:ooh?|hoo|hmm)$/i.test(event.lyric)) ||
    event.lyricReading ||
    event.sourceRef ||
    event.retainedLeadEvent ||
    event.sourceTuplet ||
    event.graceBefore?.length ||
    event.vocalTask ||
    event.tieTo ||
    event.slurTo ||
    event.articulation ||
    event.writtenPitch ||
    event.ornament ||
    voice.notes.some((n) => n.tieTo === event.id || n.slurTo === event.id) ||
    protectedSpans.some((r) => event.start < r.end - eps && end(event) > r.start + eps)
  )
    return;
  const chords = p.chords.filter(
    (c) => c.start < end(event) - eps && c.start + c.duration > event.start + eps,
  );
  const [chord] = chords;
  if (
    chords.length !== 1 ||
    chord.start > event.start + eps ||
    chord.start + chord.duration < end(event) - eps ||
    !chord.pitches.some((m) => (m - event.midi) % 12 === 0)
  )
    return;
  const [lo, hi] = options.ensemble?.ranges?.[seat] ?? voice.range;
  const neighbours = voice.notes.filter((n) => sounding(n) && hasPitch(n)).sort(byStart);
  const pos = neighbours.indexOf(event);
  const prev = neighbours[pos - 1],
    next = neighbours[pos + 1];
  const singers = p.parts.filter((part) => part.role !== 'percussion');
  const index = singers.indexOf(voice);
  const other = singers.flatMap((part, i) =>
    part.notes
      .filter((n) => n !== event && sounding(n) && hasPitch(n) && together(n, event) > eps)
      .map((n) => ({ pitch: n.midi!, order: part.role === 'lead' ? 0 : Math.sign(i - index) })),
  );
  // An inner response sits immediately below its section leader. A lead
  // has no fixed vertical order. Test the entire vowel against every turn.
  const order = below ? (singers.indexOf(below) < index ? -1 : 1) : 0;
  for (const n of incoming) {
    if (hasPitch(n) && together(n, event) > eps) other.push({ pitch: n.midi, order });
  }
  const bar = beatsPerBar(p);
  function leap(a: NoteEvent, b: NoteEvent) {
    return awkwardVocalLeap(voice!, a, b, b.start - end(a), seconds(b.start) - seconds(end(a)), bar);
  }
  const choices: { midi: number; cost: number }[] = [];
  for (let midi = Math.max(lo, event.midi - 5); midi <= Math.min(hi, event.midi + 5); midi++) {
    if (
      midi === event.midi ||
      !chord.pitches.some((m) => (m - midi) % 12 === 0) ||
      other.some((s) => rub(midi, s.pitch) || s.pitch === midi || s.order * (s.pitch - midi) > 0)
    )
      continue;
    const candidate = { ...event, midi };
    if ((prev && leap(prev, candidate)) || (next && leap(candidate, next))) continue;
    const motion = Math.abs((prev?.midi ?? midi) - midi) + Math.abs((next?.midi ?? midi) - midi);
    choices.push({ midi, cost: motion + Math.abs(midi - event.midi) });
  }
  const best = choices.sort((a, b) => a.cost - b.cost)[0];
  if (best) return { event, midi: best.midi };
}

/** A sustained chord note can cover every pitch of a rhythmic reply.
 * Keep the reply only if the recording also supports the new attacks.
 * An exposed continuation by itself must never force another singer. */
function hasSeparateAttacks(layer: VocalLayer, line: NoteEvent[], choir: NoteEvent[]) {
  return line.some((note, i) => {
    if (!i || note.midi !== line[i - 1].midi) return false;
    const current = layer.notes[i],
      prior = layer.notes[i - 1];
    return (
      current.pairedFrames >= 2 &&
      prior.pairedFrames >= 2 &&
      current.sourceStartMs - prior.sourceStartMs >= 120 &&
      current.sourceStartMs >= prior.sourceEndMs - 40 &&
      !choir.some((m) => m.midi === note.midi && Math.abs(m.start - note.start) < eps) &&
      choir.some((m) => m.midi === note.midi && m.start < note.start - eps && end(m) >= end(note) - eps)
    );
  });
}

// A real second pitch can still be a section part. Leave a short harmonised
// turn for ensembleCues unless it has a distinct rhythm, carries the tune
// under speech, or is a separately measured register of a long vowel.
function independentTurn(layer: VocalLayer, bar: number) {
  if (layer.register || layer.branch === 'paired' || layer.anchors.some((n) => n.vocalDelivery === 'spoken')) return true;
  if (layer.notes.some((n) => n.duration >= bar / 2)) return true;
  const separate = layer.notes.filter((n) => n.pairedFrames >= 2 &&
    !layer.anchors.some((m) => Math.abs(n.start - m.start) < .12));
  return separate.length >= 2 && new Set(layer.notes.map((n) => n.midi)).size >= 2;
}

/** The separator can follow a new fill instead of the returning tune. Both
 * entrances must already be independently supported in this performance.
 * Use the other statement for role only, never for its pitches or gates. */
export function carriesReprise(source: ScoreProject, lead: ScorePart, layer: VocalLayer) {
  const { notes, anchors } = layer;
  if (layer.branch !== 'backing' || layer.kind !== 'duet' || layer.register ||
      notes.length < 4 || new Set(notes.map(n => n.midi)).size < 3 || !anchors.length ||
      anchors.some(a => a.vocalDelivery) || notes.some((n, i) => n.pairedFrames < 2 ||
        (i && (n.start - end(notes[i-1]) > .25 || n.sourceStartMs < notes[i-1].sourceEndMs - 40)))) return false;
  const bar = beatsPerBar(source);
  const at = notes[0].start, until = end(notes.at(-1)!);
  if (until-at < bar/2 || anchors.some(n => n.start < at-.25 || end(n) > until+.25)) return false;
  const backing = source.parts.find(v => v.id === source.source.analysis?.independentVocals?.backingPartId);
  if (!backing || backing.muted || !backing.volume || source.tempo !== source.source.analysis?.rhythm?.bpm) return false;
  const original = (n: NoteEvent) => sounding(n) && n.origin === 'transcribed' && !n.vocalDelivery &&
    !n.lyric && !n.tieTo && !n.slurTo && !n.sourceTuplet;
  const melody = lead.notes.filter(sounding).sort(byStart);
  const guide = backing.notes.filter(original);
  if (anchors.some(a => !melody.some(n => n.id === a.id && original(n))) ||
      notes.some(a => !guide.some(n => n.id === a.id))) return false;
  return melody.some((first, j) => {
    const delta = first.start - at;
    if (Math.abs(delta) < Math.max(2*bar, until-at) || delta % bar || first.midi !== notes[0].midi) return false;
    return notes.every((n, i) => {
      const other = melody[j+i];
      return other && original(other) && other.start === n.start + delta && other.midi === n.midi &&
        Math.abs(other.duration - n.duration) <= .25 &&
        guide.some(m => m.start === other.start && m.midi === other.midi);
    });
  });
}

export function assignDuets(source: ScoreProject, p: ScoreProject, protectedSpans: ProtectedSpan[] = []) {
  const { options, report } = p.arrangement!;
  const lead = source.parts.find((v) => v.id === options.leadPartId);
  if (options.vocalWriting !== 'ensemble-2' || options.ensemble?.Solo !== 2 || !lead || options.vocalSplit)
    return;
  const shareTurns = hasSyllablePhrasing(p) && options.divisi?.some((v) => v !== 'B');
  const duets = currentVocalLayers(source, lead).filter((l) => l.kind === 'duet' &&
    (!shareTurns || independentTurn(l, beatsPerBar(p))));
  if (!duets.length) return;
  const { seconds } = scoreClock(p);
  const original = p.parts.find((v) => v.role === 'lead');
  if (!original) return;
  const before = report.changes.length;
  const candidates = duets.map((layer) => ({ layer, line: layerNotes(layer, options.transpose, 'countervoice') }));
  // A conflict with the tune cannot be solved by moving a generated chord
  // tone. Do not lock both singers together through an impossible answer.
  const [lo, hi] = options.ensemble.ranges?.Solo ?? [48, 79];
  relayLead(
    p,
    candidates.flatMap(({ line }) =>
      line.some((n) => n.midi! < lo || n.midi! > hi) || original.notes.some((m) => clashesWith(line, m))
        ? [] : [{ start: line[0].start, end: end(line.at(-1)!) }]),
  );
  const leads = p.parts.filter((v) => v.role === 'lead');
  if (leads.length !== 2) return;
  const choir = p.parts
    .filter((v) => v.role === 'harmony' || v.role === 'bass')
    .flatMap((v) => v.notes.filter(hasPitch));
  let moved = 0,
    blocked = 0,
    taken = 0,
    pads = 0,
    held = 0, reprises = 0;
  for (const { layer, line } of candidates) {
    const conflicts = [...choir, ...leads.flatMap((l) => l.notes)].filter((m) => clashesWith(line, m));
    const proposal =
      conflicts.length === 1 && layer.branch === 'stereo'
        ? harmonyAlternative(p, conflicts[0], line, seconds, protectedSpans)
        : undefined;
    if (conflicts.length && !proposal) {
      if (layer.branch === 'stereo') blocked++;
      continue;
    }
    // A section may hold the same chord tone through a much shorter vocal
    // entrance. Only identical phrasing would duplicate a measured pad.
    const duplicated = line.every((n) =>
      choir.some(
        (m) =>
          m.midi === n.midi &&
          (layer.register
            ? Math.abs(n.start - m.start) < eps && Math.abs(end(n) - end(m)) < eps
            : together(n, m) >= n.duration - eps),
      ),
    );
    if (duplicated && !hasSeparateAttacks(layer, line, choir)) continue;
    if (layer.branch === 'backing' && layer.register && continueRegister(leads, line, p, seconds)) {
      pads++;
      taken++;
      continue;
    }
    const singer = leads.find((v) => fits(v, line, p, seconds));
    if (
      !singer ||
      !line.some((n) =>
        leads.some(
          (v) =>
            v !== singer && v.notes.some((m) => sounding(m) && !additionalSolo(m) && together(n, m) > eps),
        ),
      )
    )
      continue;
    const reprise = carriesReprise(source, lead, layer);
    if (layer.branch === 'stereo' || reprise) {
      const answers = leads
        .filter((v) => v !== singer)
        .flatMap((v) => v.notes)
        .filter((m) => sounding(m) && line.some(n => together(n, m) > eps));
      if (
        answers.some(
          (m) =>
            (m.vocalTask && m.vocalTask !== 'lead-response') ||
            m.origin === 'manual' ||
            m.lyric ||
            !hasPitch(m),
        )
      )
        continue;
      // Edit only the arranged playback copy. Keep the source phrase,
      // its rhythm and its dynamic contour, with the long line in front.
      for (const m of answers) {
        if (m.vocalTask === 'lead-response') continue;
        m.vocalTask = 'lead-response';
        m.velocity *= 0.62;
      }
      if (reprise) {
        for (const n of line) {
          n.vocalTask = 'recorded-lead';
          n.velocity = .8;
        }
        reprises++;
      } else held++;
    } else if (layer.register) pads++;
    if (proposal) {
      proposal.event.midi = proposal.midi;
      moved++;
    }
    singer.notes.push(...line);
    singer.notes.sort(byStart);
    singer.range = vocalPitchRange(singer.notes);
    taken++;
  }
  if (blocked) report.warnings.push(`有 ${blocked} 处持续主唱与已有声部冲突，未自动写入，请对照原唱。`);
  if (!taken) {
    // With no usable partner, retain the original handoff choices.
    p.parts.splice(p.parts.indexOf(leads[0]), 2, original);
    report.changes.length = before;
    return;
  }
  report.changes.push('两位领唱同时唱出 ' + taken + ' 句独立声线，第二线保留录音候选的起止和音区。');
  if (moved)
    report.changes.push(
      `为保留录音中持续的主唱，有 ${moved} 处自动生成的伴唱改用同一和弦中的邻近音，起止不变。`,
    );
  if (pads)
    report.changes.push(`其中 ${pads} 处由一位领唱托住垫音，另一位唱主线。已按原声核对上下音区，仍需听校。`);
  if (reprises) report.changes.push('有 ' + reprises + ' 句主线在另一遍被加花盖住，两人按本次录音同时唱，加花放轻。');
  if (held)
    report.changes.push(`有 ${held} 处从录音核对到持续的主旋律，交给另一人唱。原先的垫音或短句保留并轻唱。`);
}
