import { relayLead } from './leadRelay';
import { beatsPerBar } from './music';
import { scoreClock } from './scoreClock';
import type { BackingPhrase, NoteEvent, ScorePart, ScoreProject, VocalLayer } from './types';
import { awkwardVocalLeap, phraseLimitSeconds, vocalPhrases } from './vocalBreathing';
import { additionalSolo, hasPitch, vocalPitchRange } from './vocalDelivery';

const eps = 1e-5;
const end = (n: { start: number; duration: number }) => n.start + n.duration;
const sounding = (n: NoteEvent) => n.midi !== null && n.velocity > 0;
const byStart = (a: NoteEvent, b: NoteEvent) => a.start - b.start;

function aligned(notes: NoteEvent[], anchors: VocalLayer['anchors'], a: number, b: number) {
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
      !['lead', 'backing', 'stereo'].includes(p.branch) ||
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
      !aligned(melody, p.anchors, a, b) ||
      !aligned(guide, p.backingAnchors, a, b) ||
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
    if (p.branch === 'stereo') {
      const r = p.register;
      const n = p.notes[0];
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
        !Number.isInteger(r.contourFrames) ||
        r.contourFrames! < 5 ||
        r.contourFrames! > Math.ceil((n.sourceEndMs - n.sourceStartMs) / 40) + 1 ||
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

export function assignDuets(source: ScoreProject, p: ScoreProject) {
  const { options, report } = p.arrangement!;
  const lead = source.parts.find((v) => v.id === options.leadPartId);
  if (options.vocalWriting !== 'ensemble-2' || options.ensemble?.Solo !== 2 || !lead || options.vocalSplit)
    return;
  const duets = currentVocalLayers(source, lead).filter((l) => l.kind === 'duet');
  if (!duets.length) return;
  const { seconds } = scoreClock(p);
  const original = p.parts.find((v) => v.role === 'lead');
  if (!original) return;
  const before = report.changes.length;
  relayLead(
    p,
    duets.map((l) => ({ start: l.notes[0].start, end: end(l.notes.at(-1)!) })),
  );
  const leads = p.parts.filter((v) => v.role === 'lead');
  if (leads.length !== 2) return;
  const choir = p.parts
    .filter((v) => v.role === 'harmony' || v.role === 'bass')
    .flatMap((v) => v.notes.filter(hasPitch));
  let taken = 0,
    pads = 0,
    held = 0;
  for (const layer of duets) {
    const line = layerNotes(layer, options.transpose, 'countervoice');
    const simultaneous = (a: NoteEvent, b: NoteEvent) =>
      Math.min(end(a), end(b)) - Math.max(a.start, b.start);
    const clashes = line.some((n) =>
      [...choir, ...leads.flatMap((l) => l.notes)].some(
        (m) =>
          hasPitch(m) &&
          [1, 13].includes(Math.abs(n.midi! - m.midi)) &&
          simultaneous(n, m) > Math.min(0.25, n.duration * 0.4),
      ),
    );
    // A section may hold the same chord tone through a much shorter vocal
    // entrance. Only identical phrasing would duplicate a measured pad.
    const duplicated = line.every((n) =>
      choir.some(
        (m) =>
          m.midi === n.midi &&
          (layer.register
            ? Math.abs(n.start - m.start) < eps && Math.abs(end(n) - end(m)) < eps
            : simultaneous(n, m) >= n.duration - eps),
      ),
    );
    if (clashes || duplicated) continue;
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
            v !== singer &&
            v.notes.some((m) => sounding(m) && !additionalSolo(m) && simultaneous(n, m) > eps),
        ),
      )
    )
      continue;
    singer.notes.push(...line);
    singer.notes.sort(byStart);
    singer.range = vocalPitchRange(singer.notes);
    if (layer.branch === 'stereo') {
      const answers = leads
        .filter((v) => v !== singer)
        .flatMap((v) => v.notes)
        .filter((m) => sounding(m) && simultaneous(line[0], m) > eps);
      if (answers.some((m) => m.vocalTask || m.origin === 'manual' || m.lyric || !hasPitch(m))) continue;
      // Edit only the arranged playback copy. Keep the source phrase,
      // its rhythm and its dynamic contour, with the long line in front.
      for (const m of answers) {
        m.vocalTask = 'lead-response';
        m.velocity *= 0.62;
      }
      held++;
    } else if (layer.register) pads++;
    taken++;
  }
  if (!taken) {
    // With no usable partner, retain the original handoff choices.
    p.parts.splice(p.parts.indexOf(leads[0]), 2, original);
    report.changes.length = before;
    return;
  }
  report.changes.push('两位领唱同时唱出 ' + taken + ' 句独立声线，第二线保留录音候选的起止和音区。');
  if (pads)
    report.changes.push(`其中 ${pads} 处由一位领唱托住垫音，另一位唱主线。已按原声核对上下音区，仍需听校。`);
  if (held)
    report.changes.push(`有 ${held} 处从录音核对到持续的主旋律，交给另一人唱。原先的垫音或短句保留并轻唱。`);
}
