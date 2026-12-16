/** Standard guitar tuning in score order, from the highest string to the lowest. */
export const openGuitarStrings = [64, 59, 55, 50, 45, 40] as const;

export interface GuitarFret {
  string: number;
  fret: number;
}

export function guitarFrets(pitches: readonly number[]): Array<GuitarFret | undefined> {
  const candidates = pitches.map((pitch) => openGuitarStrings.map((open, string) => ({ string, fret: pitch - open }))
    .filter(({ fret }) => fret >= 0 && fret <= 24)
    .sort((a, b) => a.fret - b.fret || a.string - b.string));
  const stringOwners = new Map<number, number>();
  const positions: Array<GuitarFret | undefined> = pitches.map(() => undefined);
  const assign = (note: number, visited: Set<number>): boolean => {
    for (const position of candidates[note]) {
      if (visited.has(position.string)) continue;
      visited.add(position.string);
      const owner = stringOwners.get(position.string);
      if (owner !== undefined && !assign(owner, visited)) continue;
      positions[note] = position;
      stringOwners.set(position.string, note);
      return true;
    }
    return false;
  };
  for (const note of pitches.map((_pitch, index) => index)
    .sort((a, b) => candidates[b].length - candidates[a].length || pitches[a] - pitches[b])) {
    assign(note, new Set());
  }
  return positions;
}

export function guitarStringAtY(y: number, top: number, bottom: number): number {
  return Math.max(0, Math.min(5, Math.round((y - top) * 5 / Math.max(1, bottom - top))));
}
