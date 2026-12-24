import { describe, expect, it } from 'vitest';
import { createBlankProject } from '../src/lib/demo';
import { ensembleEntrances } from '../src/lib/ensembleEntrances';
import type { NoteEvent, ScorePart } from '../src/lib/types';

function fixture() {
  const p = createBlankProject();
  p.timeSignature = [4, 4];
  p.measures = 3;
  const note = (id: string, start: number, midi: number, duration = .5): NoteEvent =>
    ({ id, start, midi, duration, velocity: .8 });
  const part = (id: string, role: ScorePart['role'], ...notes: NoteEvent[]): ScorePart =>
    ({ ...p.parts[0], id, role, notes });
  p.parts = [
    part('line', 'harmony', note('before', 3, 62), note('jump', 4, 74)),
    part('bed', 'harmony', note('low', 2, 55, 2), note('again', 4, 55)),
    part('bass', 'bass', note('root', 4, 43)),
    part('talk', 'lead', { ...note('count', 3.5, 76, 1), vocalDelivery: 'spoken' }),
    part('beat', 'percussion', note('rim', 2, 37), ...[4, 8].flatMap(bar =>
      [0, .5, 1, 2, 3].map((t, i) => note('p'+bar+i, bar+t, i === 2 ? 38 : 42, .25)))),
  ];
  return p;
}

describe('ensemble downbeats for listening', () => {
  it('distinguishes repeated pitch, attack, and a real sustain without mutating the score', () => {
    const p = fixture();
    const snapshot = structuredClone(p);
    expect(ensembleEntrances(p)).toEqual([{
      bar: 2, vpAttacks: [1, 5, 5], carried: [], pickups: [], samePitches: [55],
      attacks: ['line', 'bed', 'bass'], leaps: [{ partId: 'line', semitones: 12 }],
    }]);
    expect(p).toEqual(snapshot);
    p.parts[1].notes[0].tieTo = 'again';
    Object.assign(p.parts[0].notes[1], { start: 3.5, duration: 1 });
    expect(ensembleEntrances(p)[0]).toMatchObject({
      carried: ['line', 'bed'], pickups: ['line'], attacks: ['bass'],
      samePitches: [55, 74], leaps: [],
    });
  });

  it('does not invent a held note from a slur or stale tie', () => {
    const p = fixture();
    Object.assign(p.parts[1].notes[0], { tieTo: 'missing', slurTo: 'again' });
    expect(ensembleEntrances(p)[0].carried).toEqual([]);
  });

  it('counts one percussion instant per pulse and ignores a one-bar fill', () => {
    const p = fixture();
    p.parts[4].notes.push({ ...p.parts[4].notes[2], id: 'same', midi: 40 });
    expect(ensembleEntrances(p)[0].vpAttacks).toEqual([1, 5, 5]);
    p.parts[4].notes = p.parts[4].notes.filter(n => n.start < 8);
    expect(ensembleEntrances(p)).toEqual([]);
  });

  it('does not hear an octave jump across lanes or into an existing sustain', () => {
    const p = fixture();
    p.parts[0].notes[0].voice = '2';
    expect(ensembleEntrances(p)[0].leaps).toEqual([]);
    delete p.parts[0].notes[0].voice;
    p.parts[0].notes[0].duration = 2;
    expect(ensembleEntrances(p)[0]).toMatchObject({ carried: ['line'], leaps: [] });
  });

  it('does not interpret a few unaccompanied clicks as a new beat', () => {
    const p = fixture();
    p.parts[4].notes.forEach(n => { n.midi = 42; });
    expect(ensembleEntrances(p)).toEqual([]);
  });

  it('ignores hidden rests, unrelated instrumental cues and unsupported meters', () => {
    const p = fixture();
    p.parts[0].notes[0].midi = null;
    p.parts[1].notes[0].velocity = 0;
    p.parts.push({ ...p.parts[2], id: 'pno', role: 'instrument',
      notes: [{ id: 'pad', midi: 60, start: 0, duration: 8, velocity: .7 }] });
    expect(ensembleEntrances(p)).toEqual([]);
    const jig = fixture();
    jig.timeSignature = [6, 8];
    expect(ensembleEntrances(jig)).toEqual([]);
  });
});
