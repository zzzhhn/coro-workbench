import type { NoteEvent, ScorePart } from './types';

// Origin and musical role can disagree. A held melody recovered after
// separation is additional to the source, but can lead over a shorter answer.
export function additionalSolo(n: NoteEvent) {
  return n.vocalTask === 'countervoice' || n.vocalTask === 'recorded-lead' || n.vocalTask === 'opening-call';
}

export function supportingSolo(n: NoteEvent) {
  return n.vocalTask === 'countervoice' || n.vocalTask === 'lead-response';
}

// Speech uses the same rhythmic events, lyrics, breath budget and editing history
// as singing. Its reversible pitch proposal is never an interval or a chord tone.
export function hasPitch(n: NoteEvent): n is NoteEvent & { midi: number } {
  return n.midi !== null && n.vocalDelivery !== 'spoken';
}

export function vocalPitchRange(notes: NoteEvent[]): [number, number] | undefined {
  const pitches = notes.filter(hasPitch).map(n => n.midi);
  return pitches.length ? [Math.min(...pitches), Math.max(...pitches)] : undefined;
}

export function isVocalStaff(part: ScorePart): boolean {
  return part.role !== 'percussion' && (part.role === 'lead' || part.role === 'harmony' ||
    (part.program >= 52 && part.program <= 54) ||
    /vocal|choir|voice|soprano|tenor|人声|领唱|主唱|伴唱|念白/i.test(part.name) ||
    part.notes.some(n => n.vocalDelivery === 'spoken'));
}

export function canSpeak(note: NoteEvent): boolean {
  return note.midi !== null && !note.ornament && !note.graceBefore?.length && !note.arpeggio;
}
