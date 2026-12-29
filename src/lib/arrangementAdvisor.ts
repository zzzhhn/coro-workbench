import { describeScore } from './arrangementBrief';
import { withoutSlashBass } from './chordSymbols';
import { movingLine } from './lyricalBass';
import { keyboardBreaks } from './keyboardInterludes';
import { strummedPulse, pedalGroove } from './recordingBass';
import { readComping } from './jazzComping';
import { readPhraseGroove } from './phraseGroove';
import { hasVocalReplies } from './vocalReplies';
import { hasPitch } from './vocalDelivery';
import { vocalSketch, writtenAnswers } from './vocalSketch';
import { metronomeGrid } from './audio';
import { mapArrangementBeat } from './arrangementForm';
import { initialArrangementOptions, isSourceChant } from './arrangementDefaults';
import { sectionsSATB, validEnsemble } from './arrangementEngines';
import { vpSources } from './arrangeVocalPercussion';
import { recordingChoir } from './recordingChoir';
import { vocalPulse } from './recordingPulse';
import { recordingIntro } from './recordingIntro';
import { narrationBoundary } from './recordingOutro';
import { beatsPerBar } from './music';
import type {
  ArrangementOptions,
  EnsembleProfile,
  MeasureLock,
  NoteEvent,
  ScorePart,
  ScoreProject,
} from './types';

export const smallChoir: EnsembleProfile = { Solo: 1, S: 1, A: 1, T: 1, B: 1, VP: 0 };
const key = 'coro.choir-counts.v1';
export function choirFor(previous?: ArrangementOptions): EnsembleProfile {
  if (previous?.ensemble) return previous.ensemble;
  if (previous) {
    const p = { ...smallChoir };
    for (const voice of previous.divisi ?? []) p[voice] = 2;
    if (previous.vpSourceId) p.VP = 1;
    return p;
  }
  return savedChoir() ?? { ...smallChoir };
}
export function savedChoir(): EnsembleProfile | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (validEnsemble(saved))
      return { Solo: saved.Solo, S: saved.S, A: saved.A, T: saved.T, ...(saved.Bar && { Bar: saved.Bar }), B: saved.B, VP: saved.VP };
  } catch {
    /* Local preferences are optional. */
  }
}
export function rememberChoir(profile: EnsembleProfile) {
  const { Solo, S, A, T, Bar, B, VP } = profile;
  try {
    localStorage.setItem(key, JSON.stringify({ Solo, S, A, T, Bar, B, VP }));
  } catch {
    /* private browsing */
  }
}

export const sounding = (n: NoteEvent): n is NoteEvent & { midi: number } =>
  n.midi !== null && n.velocity > 0;
const end = (n: NoteEvent) => n.start + n.duration;
const soundingBar = (n: NoteEvent, bar: number) => Math.ceil((end(n) - 1e-6) / bar);
const count = (notes: NoteEvent[], from: number, until: number) =>
  notes.filter((n) => n.start >= from && n.start < until).length;

// An unpitched word can occupy an empty slot, but can't win a pitch comparison.
const priority = (n: NoteEvent) => n.vocalDelivery === 'spoken' ? -1 : n.midi!;
const readingOrder = (a: NoteEvent, b: NoteEvent) => a.start - b.start || priority(b) - priority(a);

// Use the same highest sounding line for preview, five-person drafts and verification.
// A lower, later backing attack must not interrupt a sustained lead.
export function upperMelody(part: ScorePart) {
  const line: NoteEvent[] = [];
  for (const n of part.notes.filter(sounding).sort(readingOrder)) {
    const held = line.at(-1);
    if (held && end(held) > n.start + 1e-6) {
      if (held.start === n.start || priority(held) > priority(n)) continue;
      held.duration = n.start - held.start;
    }
    line.push({ ...n, staff: 1, voice: '1' });
  }
  const kept = new Set(line.map((n) => n.id));
  for (const n of line) {
    if (n.tieTo && !kept.has(n.tieTo)) delete n.tieTo;
    if (n.slurTo && !kept.has(n.slurTo)) delete n.slurTo;
  }
  return line;
}

function repeats(part: ScorePart, bar: number) {
  const bars = new Map<number, string[]>();
  for (const n of part.notes.filter(sounding)) {
    const i = Math.floor(n.start / bar);
    const row = bars.get(i) ?? [];
    row.push([Math.round((n.start % bar) * 24), n.vocalDelivery ?? n.midi, Math.round(n.duration * 24)].join('/'));
    bars.set(i, row);
  }
  const seen = new Set<string>();
  let repeated = 0;
  for (const attacks of bars.values()) {
    if (attacks.length < 2) continue;
    const shape = attacks.join(',');
    if (seen.has(shape)) repeated++;
    seen.add(shape);
  }
  return repeated;
}

function repeatedIntro(project: ScoreProject, bar: number, starts: number) {
  // Keep the return into the first lyric. Only remove a literal full-band repeat.
  const length = Math.floor(starts / bar);
  if (length < 12 || (length * bar * 60) / project.tempo < 24 || length % 2) return;
  const half = (length / 2) * bar;
  const events = [...project.parts.flatMap((p) => p.notes.filter(sounding)), ...project.chords];
  if (
    events.some(
      (n) =>
        n.start < half &&
        (n.start + n.duration > half + 1e-6 ||
          ('tieTo' in n && n.tieTo && end(n as NoteEvent) >= half - 1e-6)),
    )
  )
    return;
  const shape = (from: number) =>
    JSON.stringify([
      project.parts.map((p) =>
        p.notes
          .filter((n) => sounding(n) && n.start >= from && n.start < from + half)
          .map((n) => [n.start - from, n.vocalDelivery ?? n.midi, n.duration, n.lyric]),
      ),
      project.chords
        .filter((c) => c.start >= from && c.start < from + half)
        .map((c) => [c.start - from, c.symbol, c.duration]),
    ]);
  if (events.length && events.some((n) => n.start < half) && shape(0) === shape(half)) return length / 2;
}

export function analyzeSong(project: ScoreProject, lead: ScorePart) {
  const bar = beatsPerBar(project);
  const line = upperMelody(lead);
  const all = lead.notes.filter(sounding).sort(readingOrder);
  const layered = line.length < all.length || line.some((n, i) => n.duration !== all[i]?.duration);
  const brief = describeScore({ ...project, parts: [{ ...lead, notes: line }] }, lead.id);
  const others = project.parts.filter((p) => p.id !== lead.id);
  const bass = others.find((p) => p.role === 'bass' && p.notes.some(sounding));
  const drums = vpSources(project).sort(
    (a, b) => b.notes.filter(sounding).length - a.notes.filter(sounding).length,
  )[0];
  const bassNotes = bass?.notes.filter(sounding) ?? [];
  const drumNotes = drums?.notes.filter(sounding) ?? [];
  const lastLead = all.reduce((m, n) => Math.max(m, soundingBar(n, bar)), 0);
  const lastPulse = drumNotes.reduce((m, n) => Math.max(m, soundingBar(n, bar)), 0);
  const backing = others.flatMap((p) => (p.role === 'percussion' ? [] : p.notes.filter(sounding)));
  const tail = project.measures - lastPulse;
  const before = Math.min(8, lastPulse);
  const seam = lastPulse * bar;
  const drops =
    tail >= 4 &&
    before >= 4 &&
    lastPulse >= lastLead &&
    count(drumNotes, seam - before * bar, seam) >= before * 2 &&
    count(backing, seam, Infinity) / tail < (0.55 * count(backing, seam - before * bar, seam)) / before &&
    !others.some((p) =>
      p.notes.some(
        (n) =>
          sounding(n) &&
          end(n) > seam &&
          (p.role === 'lead' || p.role === 'percussion' || n.lyric?.trim() || (n.start < seam && n.tieTo)),
      ),
    ) &&
    !project.source.arrangementSections?.some((s) => s.startBar > lastPulse && s.kind !== 'outro');
  const hasColour = project.chords.filter((c) => /(?:maj7|6|9|11|13|alt|ø)/i.test(c.symbol)).length;
  const colour = hasColour >= 3 && hasColour >= project.chords.length * 0.28;
  const { step } = metronomeGrid(project);
  const offbeats = bassNotes.filter(
    (n) => Math.abs(n.start / step - Math.round(n.start / step)) > 0.15,
  ).length;
  const rhythm =
    !!bass &&
    drumNotes.length > project.measures * 2 &&
    bassNotes.length >= project.measures &&
    (offbeats > bassNotes.length * 0.12 || repeats(bass, bar) >= 2);
  const hooks = others.filter((p) => p.role === 'instrument' && repeats(p, bar) >= 2);
  const uncertain =
    project.source.kind === 'audio' ||
    ((project.source.kind === 'omr' || (lead.role !== 'lead' && layered)) &&
      lead.roleSource !== 'manual' &&
      all.filter((n) => n.lyric?.trim()).length < 2 &&
      !/^(人声|主唱|声乐|主旋律|voice|vocals?|solo|lead vocal)$/i.test(lead.name.trim()));
  return {
    bar,
    layered,
    bass,
    drums,
    lastLead,
    rhythm,
    colour,
    compingPart: colour && project.source.kind !== 'audio' ? readComping(project,lead.id)?.id : undefined,
    hooks,
    uncertain,
    recurringBass: !!bass && repeats(bass, bar) >= 2,
    phrases: brief.phrases,
    returns: brief.matchingPhrases,
    tailEnd: drops ? lastPulse : undefined,
    intro: repeatedIntro(project, bar, line[0]?.start ?? 0),
    chordChanges: project.chords.filter((c) => c.pitches.length).length,
    inversions: project.chords.filter((c) => withoutSlashBass(c.symbol) !== c.symbol).length,
  };
}
export type SongAnalysis = ReturnType<typeof analyzeSong>;

// Require both an independent vocal line and an actual recurring chord
// pattern with bass support. Extra singers alone don't imply an extra part.
function layeredPulse(project: ScoreProject, lead: ScorePart) {
  if (project.tempo > 120 || !hasVocalReplies(project, lead)) return false;
  const groove = readPhraseGroove(project, lead.id, true);
  if (!groove) return false;
  const sung = lead.notes.filter(hasPitch);
  for (const start of new Set([...groove.chords.keys()].map(t => Math.floor(t / 4) * 4))) {
    if (groove.plan(start, start + 4, sung, false, 0, project.measures * 4).lowHits?.length)
      return true;
  }
  return false;
}

export function recommendDraft(
  project: ScoreProject,
  lead: ScorePart,
  ensemble: EnsembleProfile = recordingChoir(project, lead)?.profile ?? { ...smallChoir },
  a = analyzeSong(project, lead),
) {
  let o = initialArrangementOptions(project, lead);
  const reliable = project.source.kind !== 'audio';
  const hasHarmony = a.chordChanges || isSourceChant(o.engine) || o.engine === 'groove';
  if (reliable && a.rhythm && hasHarmony && a.bass) {
    o = {
      ...o,
      engine: 'groove',
      bassPartId: a.bass.id,
      harmonyTexture: 'colored',
      sopranoEnsemble: 'choir',
      bassContinuity: 'chord',
      accompanimentIds: undefined,
      sourceInterludes: undefined,
    };
  } else if (reliable && a.colour && a.chordChanges && !a.rhythm) {
    o = {
      ...o,
      engine: 'jazz-ballad',
      style: 'jazz',
      balladPhrasing: a.compingPart ? 'comping' : 'source-phrases',
      bassPartId: undefined,
      accompanimentIds: undefined,
      sourceInterludes: undefined,
    };
  } else if (reliable && a.chordChanges && !a.rhythm && a.inversions >= 2 && a.phrases.length >= 3) {
    o = {
      ...o,
      engine: 'lyrical',
      balladPhrasing: 'source-phrases',
      bassPartId: undefined,
      accompanimentIds: undefined,
      sourceInterludes: undefined,
    };
  } else if (isSourceChant(o.engine) && a.returns.length >= 2 && project.parts.length > 2) {
    o.engine = 'open-chant';
  }
  if (o.engine === 'groove') {
    if (
      !project.chords.length &&
      reliable &&
      project.source.analysis?.quality?.['harmony.preserveGaps'] !== true
    ) {
      o.grooveHarmony = 'source-plan';
      o.harmonyColours = 'open';
    }
    if (reliable && a.recurringBass) o.bassDevelopment = 'phrase';
    if (reliable && a.tailEnd) o.grooveEndBar = a.tailEnd;
  }
  const layers = o.engine === 'jazz-ballad' && (!!a.compingPart || o.balladPhrasing === 'phrase-groups') &&
    (ensemble.S > 1 || ensemble.A > 1 || ensemble.T > 1) && layeredPulse(project, lead);
  if (layers) o.balladPhrasing = 'vocal-layers';
  const sketch = vocalSketch(project, lead.id);
  const recording = !reliable && lead.role === 'lead' && !!project.source.analysis?.quality;
  const voices = sketch || (writtenAnswers(project,lead.id).length > 0 && !layers) || recording;
  if (voices) o.vocalWriting = recording && project.source.analysis?.quality?.arrangementDraftVersion
    ? 'ensemble-2' : 'ensemble-1';
  if (sketch) o.engine = 'v2';
  if (o.vocalWriting === 'ensemble-2' && o.engine === 'groove' && o.groovePhrasing === 'pulse') {
    const bass = project.parts.find(part => part.id === o.bassPartId && part.role === 'bass');
    if (bass && strummedPulse(project, bass).size) o.recordingFeel = 'strummed';
    else if (bass && pedalGroove(project, bass).length) o.recordingFeel = 'pedal';
  }
  if (o.vocalWriting === 'ensemble-2' && o.engine === 'lyrical' && o.balladPhrasing === 'source-phrases' && movingLine(project)) {
    o.recordingFeel = 'flowing';
    if (keyboardBreaks(project,lead.id).length) o.sourceInterludes='compact';
  }
  const split = sectionsSATB.filter(
    (v) =>
      ensemble[v] > 1 &&
      ((voices && v !== 'B') || (v === 'S' && (a.layered || a.hooks.length > 0 || layers)) ||
        (a.colour && (v === 'A' || v === 'T')) ||
        (v === 'B' && a.inversions >= 3 && !a.rhythm)),
  );
  if (split.length) o.divisi = split;
  if (o.engine === 'groove' && split.includes('S')) {
    if (a.layered) o.vocalSplit = 'upper';
    if (a.hooks.length) o.sopranoRelay = true;
  }
  if (a.layered && !o.vocalSplit) o.upperMelody = true;
  if (ensemble.VP && a.drums) {
    o.percussion = true;
    o.vpSourceId = a.drums.id;
  } else if (ensemble.VP && sketch) o.percussion = true;
  if (reliable && a.intro) o.trimIntroBars = a.intro;
  if (o.vocalWriting === 'ensemble-2') {
    o.recordingIntro = recordingIntro(project, lead);
    const last = narrationBoundary(project, lead);
    if (last && !o.grooveEndBar) o.omitNarrationAfter = last;
    // A drum pickup can put the first downbeat one bar into the score,
    // before the captured file even starts. Trim only whole empty measures
    // outside the actual music, retaining the map back to the recording.
    const bass=project.parts.find(v=>v.id===o.bassPartId && v.role==='bass');
    if (!last && !o.recordingIntro && !o.recordingFeel && bass && o.engine==='groove' &&
        o.groovePhrasing==='pulse' && ensemble.Solo===1 && split.length &&
        vocalPulse(project,lead,bass)) {
      const events=[...project.chords, ...project.parts.flatMap(v=>v.notes)];
      const firstBeat=events.reduce((min,n)=>Math.min(min,n.start),Infinity);
      const finalBeat=events.reduce((max,n)=>Math.max(max,n.start+n.duration),0);
      const empty=Math.floor(firstBeat/4);
      const origin=project.originalAudio?.offsetSeconds;
      if (empty>0 && origin!=null && origin<0 && Math.abs(origin*project.tempo/60+empty*4)<1)
        o.trimIntroBars=empty;
      if (finalBeat>0 && Math.ceil(finalBeat/4)<project.measures) o.grooveEndBar=Math.ceil(finalBeat/4);
    }
  }
  return { ...o, ensemble, policy: 'local-1' as const };
}

export function explainDraft(o: ArrangementOptions, a: SongAnalysis) {
  if (o.vocalWriting && o.engine === 'v2' && !a.chordChanges)
    return '按主旋律与人声提示推断和弦和低音，优先保留有词的回答句。请试听和声走向。';
  if (o.engine === 'groove')
    return (
      [
        o.vpSourceId ? '低音与 VP 一起保留原谱鼓点的重音' : '低音带动合唱律动',
        o.bassDevelopment ? '重复的低音随乐句变化' : '',
        o.vocalSplit ? 'Solo 唱上声线，女高接叠唱' : '',
        o.sopranoRelay ? 'S2 接唱器乐动机' : '',
      ]
        .filter(Boolean)
        .join('，') + '。'
    );
  if (o.engine === 'jazz-ballad' && o.balladPhrasing === 'vocal-layers')
    return '低音接住伴奏切分，有分部时用原谱和声与主唱接句。';
  if (o.engine === 'jazz-ballad' && o.balladPhrasing === 'phrase-groups')
    return '按伴奏重音分组，留出主唱字头，空隙处接唱。';
  if (o.engine === 'jazz-ballad' && o.balladPhrasing === 'comping')
    return '低音稳住拍子，女高、女低和男高一起唱原谱的弱拍和弦，在主唱长音间接句。';
  if (o.engine === 'jazz-ballad') return '用错开的起音托住主唱，保留谱上和弦的色彩。';
  if (o.engine === 'lyrical') return '按主唱的呼吸安排回应，低音保留伴奏的转折。';
  if (isSourceChant(o.engine))
    return o.engine === 'open-chant'
      ? '用舒展的长音连接重复乐句，间奏让上声部接唱。'
      : '沿原谱伴奏和声轻声吟唱，共同音尽量保持。';
  return a.chordChanges
    ? '保留主旋律，按谱上的和弦给合唱配音。'
    : '保留主旋律，根据旋律和调性推断和声，请先听合唱效果。';
}

export function listeningWindow(score: ScoreProject, range?: MeasureLock): MeasureLock {
  const bar = beatsPerBar(score);
  const bars = Math.max(1, Math.round((20 * score.tempo) / 60 / bar));
  const weights = Array<number>(score.measures).fill(0);
  for (const p of score.parts.filter((p) => p.role !== 'percussion')) {
    for (const n of p.notes.filter(sounding)) {
      const i = Math.floor(n.start / bar);
      if (i < score.measures) weights[i] += p.role === 'lead' ? 2 : 1;
    }
  }
  const locked = (i: number) => score.arrangement?.locks?.some((l) => i >= l.first && i <= l.last);
  const chorus = score.arrangement?.plan?.sections.find((s) => s.kind === 'chorus' && !locked(s.startBar));
  if (score.arrangement?.locks?.length)
    for (let i = 0; i < weights.length; i++) if (locked(i + 1)) weights[i] = 0;
  const first = Math.max(
    1,
    Math.min(
      score.measures,
      range?.first ??
        chorus?.startBar ??
        weights
          .map((_, i) => ({ start: i + 1, weight: weights.slice(i, i + bars).reduce((x, y) => x + y, 0) }))
          .sort((a, b) => b.weight - a.weight)[0].start,
    ),
  );
  const last = Math.min(score.measures, first + bars - 1);
  return { first: range ? first : Math.max(1, last - bars + 1), last };
}

/** Compare the same phrase even after switching to an older, longer version. */
export function comparisonWindow(score: ScoreProject, other?: ScoreProject): MeasureLock {
  const previous = other?.arrangement;
  if (other && previous?.decision && (previous.revision ?? 1) > (score.arrangement?.revision ?? 1)) {
    const span = previous.decision.preview;
    const from = mapArrangementBeat(other, score, (span.first - 1) * beatsPerBar(other));
    const until = mapArrangementBeat(other, score, span.last * beatsPerBar(other) - 1e-6);
    if (until > from)
      return {
        first: 1 + Math.floor(from / beatsPerBar(score)),
        last: Math.ceil(until / beatsPerBar(score)),
      };
  }
  // An authored change has a specific listening span. Recalculating a
  // 20-second window here would stop at a different bar after switching takes.
  const preview = score.arrangement?.decision?.preview;
  if (score.arrangement?.options.engine === 'written-choir' && preview && preview.last <= score.measures)
    return { ...preview };
  return listeningWindow(score, preview);
}
