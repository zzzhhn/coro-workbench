import { sourceMeasureNumbers } from './arrangementForm';
import { beatsPerBar } from './music';
import type { NoteEvent, ScoreProject } from './types';

/**
 * Add text last. A word from the recording is never evidence for a new
 * singer, onset, form or background syllable. Only the surviving original
 * attack is eligible, including a relay or a lead with a regenerated ID.
 */
export function placeSungWords(
  source: ScoreProject,
  draft: ScoreProject,
  leadId?: string,
  expected?: NoteEvent[],
) {
  const evidence = source.source.analysis;
  const label = evidence?.sungWords;
  const anchors = evidence?.leadEventAnchors;
  const meta = draft.arrangement;
  if (
    source.source.kind !== 'audio' ||
    !meta ||
    meta.options.preset !== 'solo-satb' ||
    label?.version !== 'sung-words-1' ||
    label.partId !== 'game-vocals' ||
    label.partId !== leadId ||
    anchors?.version !== 'lead-event-anchors-1' ||
    anchors.partId !== label.partId ||
    !/^[0-9a-f]{64}$/.test(label.uploadSha256) ||
    anchors.uploadSha256 !== label.uploadSha256 ||
    !Array.isArray(anchors.notes) ||
    !Array.isArray(label.words)
  )
    return 0;
  const part = source.parts.find((p) => p.id === label.partId && p.role === 'lead');
  if (!part || label.words.length > part.notes.length) return 0;
  const events = new Map(part.notes.map((n) => [n.id, n]));
  const pitches = new Map(anchors.notes.filter(Boolean).map((n) => [n.noteId, n.midi]));
  const words = new Map(label.words.filter(Boolean).map((w) => [w.noteId, w]));
  if (
    words.size !== label.words.length ||
    events.size !== part.notes.length ||
    pitches.size !== anchors.notes.length
  )
    return 0;
  const bars = sourceMeasureNumbers(draft);
  const bar = beatsPerBar(source);
  let added = 0;
  const lines = expected ? [expected] : draft.parts.filter((p) => p.role === 'lead').map((p) => p.notes);
  for (const line of lines) {
    const tied = new Set(line.map((n) => n.tieTo).filter(Boolean));
    for (const n of line) {
      if (
        n.midi == null ||
        n.lyric ||
        n.lyricReading ||
        n.origin !== 'transcribed' ||
        tied.has(n.id) ||
        n.vocalTask
      )
        continue;
      const word = words.get(n.id) ?? (n.sourceRef && words.get(n.sourceRef));
      if (!word || typeof word.text !== 'string' || !/^[\p{L}][\p{L}\p{M}'-]{0,35}$/u.test(word.text)) continue;
      const note = events.get(word.noteId);
      const index = Math.floor(n.start / bar);
      const original = bars[index];
      if (
        !original ||
        !note ||
        note.origin !== 'transcribed' ||
        (note.vocalDelivery === 'spoken') !== (word.spoken === true) ||
        (n.vocalDelivery === 'spoken') !== (word.spoken === true) ||
        (word.spoken && word.support !== 3) ||
        note.lyric ||
        note.lyricReading ||
        note.midi !== word.midi ||
        note.start !== word.start ||
        note.duration !== word.duration ||
        pitches.get(word.noteId) !== word.midi ||
        n.midi !== word.midi + meta.options.transpose ||
        Math.abs(n.duration - word.duration) > 1e-6 ||
        Math.abs(n.start + (original - index - 1) * bar - word.start) > 1e-6
      )
        continue;
      n.lyric = word.text;
      added++;
    }
  }
  if (added && !expected) meta.report.changes.push('Solo 有 ' + added + ' 处本机识别的候选唱词，需对照原唱核对。');
  return added;
}
