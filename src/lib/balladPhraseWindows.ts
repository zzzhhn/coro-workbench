import type { NoteEvent } from './types';
import { MIN_BREATH_SECONDS, vocalPhrases } from './vocalBreathing';

const EPS = 1e-7;

export interface BeatWindow { start: number; end: number }

export const noteEnd = (note: NoteEvent) => note.start + note.duration;

export function breathLength(tempo: number, grid = 0.25) {
  return Math.ceil((tempo * MIN_BREATH_SECONDS / 60 - EPS) / grid) * grid;
}

/** Openings in the sung line. The last breath before the next entry belongs to the voices. */
export function leadClearings(lead: NoteEvent[], tempo: number, scoreEnd: number): BeatWindow[] {
  const phrases = vocalPhrases(lead, tempo);
  const gap = breathLength(tempo);
  return phrases.map((phrase, i) => ({
    start: Math.ceil((phrase.end - EPS) * 4) / 4,
    end: Math.floor(((phrases[i + 1]?.start ?? scoreEnd) - gap + EPS) * 4) / 4,
  })).filter(window => window.end - window.start >= 0.5 - EPS);
}

/** A stable lead note allows a softer delayed entrance underneath it. */
export function leadShelter(lead: NoteEvent[], minimum: number, delay: number): BeatWindow[] {
  const sustained: Array<BeatWindow & { midi: number }> = [];
  for (const note of lead) {
    if (note.midi === null || note.velocity <= 0) continue;
    const prior = sustained.at(-1);
    if (prior && prior.midi === note.midi && Math.abs(prior.end - note.start) < EPS) {
      prior.end = noteEnd(note);
    } else {
      sustained.push({ midi: note.midi, start: note.start, end: noteEnd(note) });
    }
  }
  return sustained.filter(note => note.end - note.start >= minimum - EPS).map(note => ({
    start: Math.ceil((note.start + delay - EPS) * 4) / 4,
    end: Math.floor((note.end + EPS) * 4) / 4,
  })).filter(window => window.end - window.start >= 0.5 - EPS);
}

export function leaveSpace(windows: BeatWindow[], rests: BeatWindow[]): BeatWindow[] {
  return rests.reduce((open, rest) => open.flatMap(window => {
    if (rest.start >= window.end || rest.end <= window.start) return [window];
    return [
      { start: window.start, end: Math.min(window.end, rest.start) },
      { start: Math.max(window.start, rest.end), end: window.end },
    ].filter(piece => piece.end - piece.start >= 0.5 - EPS);
  }), windows);
}
