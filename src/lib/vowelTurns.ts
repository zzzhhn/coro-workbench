import { sameNoteLane } from './noteConnections';
import { scoreClock } from './scoreClock';
import type { NoteEvent, ScorePart, ScoreProject } from './types';

// Kept on the sampler's copies only. A slur in a written score is not a tie.
const turn = Symbol('vowel turn');
type Sung = NoteEvent & { [turn]?: { seconds: number; cents: number } };
const plain = (n: NoteEvent): n is NoteEvent & { midi: number } => n.origin === 'transcribed' &&
  n.midi !== null && n.velocity > 0 && !n.vocalDelivery && !n.vocalTask && !n.lyricReading &&
  !n.articulation && !n.graceBefore?.length && !n.ornament && !n.fermata && !n.tieTo && !n.arpeggio;

function measured(project: ScoreProject) {
  const data = project.source.analysis?.leadEventAnchors;
  if (data?.version !== 'lead-event-anchors-1' || data.partId !== 'game-vocals' || !Array.isArray(data.notes) ||
      data.notes.length > 100000 || !/^[a-f0-9]{64}$/.test(data.uploadSha256)) return;
  const anchors = new Map<string, typeof data.notes[number]>();
  for (const n of data.notes) {
    if (!n || !n.noteId || anchors.has(n.noteId) || !Number.isSafeInteger(n.startMs) ||
        !Number.isSafeInteger(n.endMs) || n.startMs < 0 || n.endMs <= n.startMs) return;
    anchors.set(n.noteId, n);
  }
  return (a: NoteEvent, b: NoteEvent, shift: number) => {
    const first = anchors.get(a.sourceRef ?? a.id), last = anchors.get(b.sourceRef ?? b.id);
    if (!first || !last || first.endMs !== last.startMs ||
        first.midi + shift !== a.midi || last.midi + shift !== b.midi) return false;
    // Earlier recordings only certified two-plateau turns with the -turn suffix.
    return last.vowelFrom === undefined
      ? last.noteId === first.noteId + '-turn' && Math.abs(first.midi - last.midi) >= 2
      : last.vowelFrom === first.noteId;
  };
}

/** A shortened score no longer has a recording clock. Carry the minimum
 * proof for the surviving slurred notes, never that obsolete clock. */
export function keepRecordedTurns(source: ScoreProject, draft: ScoreProject, leadId?: string) {
  const meta = draft.arrangement;
  if (!meta || leadId !== 'game-vocals' || source.source.kind !== 'audio' || draft.source.analysis) return;
  const proof = measured(source);
  if (!proof) return;
  const pairs: NonNullable<typeof meta.recordedTurns> = [];
  for (const part of draft.parts) {
    if (part.role !== 'lead') continue;
    part.notes.forEach((a, i) => {
      const b = part.notes[i + 1];
      if (!a.slurTo || !b || a.slurTo !== b.id || !plain(a) || !plain(b) || b.lyric ||
          !proof(a, b, meta.options.transpose)) return;
      pairs.push({head:a.id, tail:b.id, start:a.start, pivot:b.start, end:b.start + b.duration,
                  from:a.midi, to:b.midi});
    });
  }
  if (pairs.length) meta.recordedTurns = pairs;
}

/** A word may start on the approach. A second written word, an edit or an
 * ordinary slur must never be silenced by the playback optimization. */
export function connectVowelTurns(project: ScoreProject, part: ScorePart, notes: NoteEvent[]): NoteEvent[] {
  if (part.role !== 'lead' || part.instrument !== 'pop_voice' || project.source.kind !== 'audio' ||
      !notes.some(n => n.slurTo)) return notes;
  const proof = measured(project);
  const kept = project.arrangement?.recordedTurns;
  if (!proof && (project.source.analysis || !Array.isArray(kept) || !kept.length || kept.length > 100000)) return notes;
  const pairs = new Map((!proof ? kept! : []).map(t => [t?.head, t]));
  if (!proof && pairs.size !== kept?.length) return notes;
  const clock = scoreClock(project);
  const shift = project.arrangement?.options.transpose ?? 0;
  const result: Sung[] = [];
  for (let i = 0; i < notes.length; i++) {
    const a = notes[i], b = notes[i + 1];
    result.push(a);
    if (!a.slurTo || !b || a.slurTo !== b.id || b.slurTo || b.lyric || !plain(a) || !plain(b) || !sameNoteLane(a,b) ||
        a.velocity !== b.velocity || a.dynamic !== b.dynamic || Math.abs(a.start + a.duration - b.start) > 1e-6) continue;
    const interval = b.midi - a.midi;
    if (Math.abs(interval) < 1 || Math.abs(interval) > 5) continue;
    const end = b.start + b.duration;
    const pair = pairs.get(a.id);
    if (proof ? !proof(a,b,shift) :
        !pair || pair.tail !== b.id || pair.from !== a.midi || pair.to !== b.midi ||
        pair.start !== a.start || pair.pivot !== b.start || pair.end !== end) continue;
    if (notes.some(n => n !== a && n !== b && sameNoteLane(a,n) && n.start < end - 1e-6 &&
        n.start + n.duration > a.start + 1e-6)) continue;
    const seconds = clock.seconds(b.start) - clock.seconds(a.start);
    result[result.length - 1] = { ...a, duration: end - a.start, [turn]: { seconds, cents: interval * 100 } };
    i++;
  }
  return result;
}

/** Reach the landing at its notated beat. Seeking and looping inside a vowel
 * resume at the current pitch, never replay the approach from the beginning. */
export function turnEnvelope(note: Sung, offset: number, duration: number) {
  const bend = note[turn];
  if (!bend) return;
  const { seconds, cents } = bend;
  if (offset >= seconds - 1e-6) return [{ seconds: 0, cents }];
  const width = Math.min(.04, seconds * .25);
  const from = seconds - width;
  if (offset + duration <= from) return;
  const start = Math.max(offset, from), end = Math.min(offset + duration, seconds);
  return [start, end].map(t => ({ seconds: t - offset, cents: t === seconds ? cents : cents * (t - from) / width }));
}
