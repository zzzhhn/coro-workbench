import { sourceMeasureNumbers } from './arrangementForm';
import { currentVocalLayers } from './independentVocals';
import { byStart, ends, pc } from './recordingColours';
import { phraseLimitSeconds, vocalPhrases } from './vocalBreathing';
import type { NoteEvent, ScoreProject } from './types';

const plain = (n: NoteEvent) =>
  n.midi != null &&
  n.velocity > 0 &&
  n.origin === 'transcribed' &&
  !n.tieTo &&
  !n.slurTo &&
  !n.graceBefore &&
  !n.ornament &&
  !n.sourceTuplet &&
  !n.vocalTask &&
  !n.vocalDelivery &&
  !n.writtenPitch &&
  !n.retainedLeadEvent;

// A call can overlap the first syllable of the answer. Require a measured
// backing entry under the held call, an earlier complete answer, and fresh
// backing on every following attack. No melody is synthesized from a repeat.
export function relayAnswerTail(
  source: ScoreProject,
  p: ScoreProject,
  protectedSpans: { start: number; end: number }[] = [],
) {
  const meta = p.arrangement,
    a = source.source.analysis,
    o = meta?.options;
  if (
    !meta ||
    !o ||
    o.vocalWriting !== 'ensemble-2' ||
    o.ensemble?.Solo !== 1 ||
    o.assignGroupResponse ||
    o.vocalSplit ||
    o.upperMelody ||
    o.leadOwnershipPolicy === 'include-unverified' ||
    meta.locks?.length ||
    source.source.kind !== 'audio' ||
    p.timeSignature.join('/') !== '4/4'
  )
    return 0;
  const lead = source.parts.find((v) => v.id === o.leadPartId && v.role === 'lead');
  const guide = source.parts.find(
    (v) => v.id === a?.independentVocals?.backingPartId && v.role === 'harmony',
  );
  const solo = p.parts.find((v) => v.role === 'lead');
  if (!lead || !guide || !solo || guide.roleSource !== 'model' || guide.muted || !guide.volume) return 0;
  const map = sourceMeasureNumbers(p);
  const ref = new Map(guide.notes.filter(plain).map((n) => [n.id, n]));
  let total = 0;
  for (const layer of currentVocalLayers(source, lead)) {
    if (
      layer.kind !== 'duet' ||
      layer.branch !== 'backing' ||
      layer.notes.length !== 1 ||
      layer.anchors.length !== 1
    )
      continue;
    const entry = layer.notes[0],
      anchor = layer.anchors[0],
      index = Math.floor(entry.start / 4);
    const bar = map.indexOf(index + 1);
    if (
      bar < 0 ||
      anchor.start >= entry.start ||
      ends(anchor) !== ends(entry) ||
      entry.duration < 0.5 ||
      !ref.has(entry.id) ||
      entry.midi === anchor.midi
    )
      continue;
    const delta = (index - bar) * 4;
    const call = solo.notes.find((n) => n.id === anchor.id && n.start + delta === anchor.start && plain(n));
    if (!call || ends(call) + delta !== ends(entry) || !call.midi) continue;
    const at = ends(call);
    const tail: NoteEvent[] = [];
    let stop = at;
    for (const n of solo.notes.filter((n) => n.start >= at).sort(byStart)) {
      if (n.start !== stop) break;
      tail.push(n);
      stop = ends(n);
    }
    if (
      tail.length < 2 ||
      stop > (bar + 1) * 4 ||
      tail.some(
        (n) =>
          !plain(n) ||
          n.duration < 0.25 ||
          n.sourceRef ||
          !lead.notes.some(
            (m) =>
              plain(m) &&
              m.id === n.id &&
              m.start === n.start + delta &&
              m.duration === n.duration &&
              m.midi! + o.transpose === n.midi,
          ),
      ) ||
      solo.notes.some((n) => tail.some((t) => n.tieTo === t.id || n.slurTo === t.id))
    )
      continue;
    const evidence = tail.map((n) =>
      guide.notes.find(
        (g) =>
          plain(g) &&
          g.start === n.start + delta &&
          g.duration === n.duration &&
          pc(g.midi! + o.transpose) === pc(n.midi!),
      ),
    );
    if (
      !evidence.every(Boolean) ||
      protectedSpans.some((s) => s.start < stop + delta && s.end > anchor.start) ||
      a?.leadOwnership?.intervals.some((s) => s.startBeat < stop + delta && s.endBeat > entry.start)
    )
      continue;
    for (const [i, desk] of p.parts.entries()) {
      if (
        desk.role !== 'harmony' ||
        desk.roleSource === 'manual' ||
        !desk.range ||
        desk.muted ||
        !desk.volume ||
        tail.some((n) => n.midi! < desk.range![0] || n.midi! > desk.range![1])
      )
        continue;
      const replies = desk.notes
        .filter(
          (n) =>
            n.vocalTask === 'recorded-harmony' &&
            n.sourceRef &&
            ref.has(n.sourceRef) &&
            n.origin === 'arranged' &&
            ends(n) <= entry.start - delta,
        )
        .sort(byStart);
      if (
        !replies.some(
          (first) =>
            first.midi === call.midi &&
            first.duration === entry.duration &&
            tail.every((n) =>
              replies.some(
                (r) =>
                  r.start - first.start === n.start - (entry.start - delta) &&
                  r.duration === n.duration &&
                  r.midi === n.midi,
              ),
            ),
        )
      )
        continue;
      const replace = desk.notes.filter((n) => n.start < stop && ends(n) > at);
      if (
        replace.some(
          (n) =>
            !n.id.startsWith('section-chord-') ||
            n.origin !== 'arranged' ||
            n.sourceRef ||
            n.vocalTask ||
            n.tieTo ||
            n.slurTo ||
            n.writtenPitch ||
            ends(n) > stop ||
            desk.notes.some((m) => m.tieTo === n.id || m.slurTo === n.id),
        )
      )
        continue;
      if (
        p.parts.some(
          (v, j) =>
            i !== j &&
            v.role === 'harmony' &&
            v.notes.some(
              (m) =>
                m.midi != null &&
                tail.some(
                  (n) =>
                    m.start < ends(n) &&
                    ends(m) > n.start &&
                    (j < i ? m.midi! - n.midi! : n.midi! - m.midi!) < 2,
                ),
            ),
        )
      )
        continue;
      const kept = desk.notes
        .filter((n) => !replace.includes(n) || n.start < at)
        .map((n) => (replace.includes(n) ? { ...n, duration: at - n.start } : n));
      const notes = kept
        .concat(
          tail.map((n, j) => ({ ...n, sourceRef: evidence[j]!.id, vocalTask: 'lead-response' as const })),
        )
        .sort(byStart);
      if (
        notes.some(
          (n, j) =>
            j > 0 &&
            n.start >= at &&
            n.start <= stop &&
            n.start - ends(notes[j - 1]) < 0.5 &&
            Math.abs(n.midi! - notes[j - 1].midi!) > 7,
        ) ||
        vocalPhrases(notes, p.tempo).some(
          (r) =>
            r.start < stop &&
            r.end > at &&
            ((r.end - r.start) * 60) / p.tempo > phraseLimitSeconds(o.difficulty),
        )
      )
        continue;
      solo.notes = solo.notes.filter((n) => !tail.includes(n));
      desk.notes = notes;
      meta.report.changes.push('主唱拖音下有伴唱进入，' + desk.shortName + ' 接唱与前句相同的答句尾音。');
      total++;
      break;
    }
  }
  return total;
}
