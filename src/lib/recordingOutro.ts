import { currentVocalLayers } from './independentVocals';
import { beatsPerBar } from './music';
import { hasPitch } from './vocalDelivery';
import type { NoteEvent, ScorePart, ScoreProject } from './types';

const sounds = (n: NoteEvent) => n.midi != null && n.velocity > 0;
const end = (n: Pick<NoteEvent, 'start' | 'duration'>) => n.start + n.duration;

/**
 * A spoken part may be a rap, a count-in or part of the song. Only offer
 * to leave it on the recording when an extended monologue outlives BOTH
 * pulse carriers after a break in the sung line. Work in source measures.
 */
export function narrationBoundary(p: ScoreProject, lead: ScorePart): number | undefined {
  if (p.source.kind !== 'audio' || !p.source.analysis?.quality?.arrangementDraftVersion ||
      lead.role !== 'lead' || p.parts.some(v => v.symbols?.length)) return;
  const bar = beatsPerBar(p);
  const sung = lead.notes.filter(n => sounds(n) && hasPitch(n));
  if (!sung.length) return;
  const release = sung.reduce((last, n) => Math.max(last, end(n)), 0);
  const speech = lead.notes.filter(n => sounds(n) && n.start >= release && n.vocalDelivery === 'spoken');
  if (!speech.length) return;
  const start = speech.reduce((first, n) => Math.min(first, n.start), Infinity);
  const last = Math.floor(start / bar);
  const seam = last * bar;
  const finish = speech.reduce((t, n) => Math.max(t, end(n)), 0);
  const occupied = new Set(speech.map(n => Math.floor(n.start / bar))).size;
  if (last < 4 || release > seam || start - release < bar / 2 || start - release > 3 * bar ||
      finish - start < Math.max(3 * bar, 8 * p.tempo / 60) ||
      occupied < 4 || occupied < (finish - start) / (2 * bar) || speech.length < 2 * occupied) return;

  // A written lyric, edited cue, later section or independent singer is
  // stronger evidence than a delivery label from the transcription model.
  if (p.source.arrangementSections?.some(s => s.startBar + s.bars - 1 > last && s.kind !== 'outro') ||
      currentVocalLayers(p, lead).some(phrase => phrase.notes.some(n => end(n) > seam))) return;
  for (const v of p.parts) {
    // The start of a tie or slur can be entirely before the cut. Its target
    // still belongs to that musical line, even if the singer has finished.
    const targets = new Set<string>();
    for (const n of v.notes) {
      if (n.tieTo) targets.add(n.tieTo);
      if (n.slurTo) targets.add(n.slurTo);
    }
    for (const n of v.notes) {
      if (end(n) <= seam) continue;
      if (n.origin === 'manual' || targets.has(n.id) || n.tieTo || n.slurTo || n.sourceRef || n.sourceTuplet ||
          (n.lyric?.trim() && (v.role !== 'percussion' || n.origin !== 'transcribed' ||
            !['dum', 'ka', 'ts'].includes(n.lyric)))) return;
      if (v.role === 'lead' && sounds(n) && (v.id !== lead.id || n.start < seam ||
          n.origin !== 'transcribed' || n.vocalDelivery !== 'spoken')) return;
    }
  }

  // Allow the last band chord to ring under the announcer. A new groove,
  // even one carried by the bass alone, keeps the part in the score.
  for (const role of ['bass', 'percussion']) {
    const events = p.parts.filter(v => v.role === role).flatMap(v => v.notes.filter(sounds));
    const before = events.filter(n => n.start >= seam - 4 * bar && n.start < seam);
    const after = events.filter(n => n.start >= seam);
    if (before.length < 4 || after.length > before.length / 2 ||
        after.some(n => n.start >= seam + 2 * bar)) return;
  }
  return last;
}
