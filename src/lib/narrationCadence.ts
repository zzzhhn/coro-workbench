import { sourceMeasureNumbers, type FormCut } from './arrangementForm';
import { beatsPerBar } from './music';
import { includesTone } from './recordingColours';
import { phraseLimitSeconds, vocalPhrases } from './vocalBreathing';
import { hasPitch } from './vocalDelivery';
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
export function closeBeforeNarration(p: ScoreProject, protectedSpans: FormCut[] = []) {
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
  const changes = [...meta.report.changes, '旁白前在最后一次低音落点收束。打击乐先停，和声渐弱后一起收音。'];
  return { ...p, parts, arrangement: { ...meta, report: { ...meta.report, changes } } };
}
