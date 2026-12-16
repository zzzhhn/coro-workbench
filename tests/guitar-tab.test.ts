import { describe, expect, it } from 'vitest';
import { guitarFrets, guitarStringAtY, openGuitarStrings } from '../src/lib/guitarTab';

describe('guitar tablature', () => {
  it('matches each open pitch to the corresponding string ordered from high to low', () => {
    expect(guitarFrets(openGuitarStrings)).toEqual(openGuitarStrings.map((_, string) => ({ string, fret: 0 })));
    expect(guitarStringAtY(30, 30, 80)).toBe(0);
    expect(guitarStringAtY(79, 30, 80)).toBe(5);
    expect(guitarStringAtY(49, 30, 80)).toBe(2);
  });

  it('assigns simultaneous pitches to separate strings and leaves unplayable notes unassigned', () => {
    const pitches = [64, 69, 40, 39, 89];
    const positions = guitarFrets(pitches);
    expect(positions.slice(0, 3)).toEqual([{ string: 1, fret: 5 }, { string: 0, fret: 5 }, { string: 5, fret: 0 }]);
    expect(positions.slice(3)).toEqual([undefined, undefined]);
  });
});
