import { describe, expect, it } from 'vitest';
import { createDemoProject } from '../src/lib/demo';
import { ensembleVP } from '../src/lib/arrangeVocalPercussion';
import { vocalPhrases } from '../src/lib/vocalBreathing';
import { steadyPocket } from '../src/lib/recordedPocket';
import type { ArrangementOptions, NoteEvent, ScorePart } from '../src/lib/types';

const options: ArrangementOptions = {
  preset: 'solo-satb',
  engine: 'groove',
  style: 'pop',
  difficulty: 'medium',
  vocalWriting: 'ensemble-2',
  vpSourceId: 'kit',
  percussion: true,
  transpose: 0,
};

it.each([true, false])('lets the low riff hold a recurring break but preserves a one-off fill (%s)', recurring => {
  const {p,kit} = song(92);
  p.measures = 11;
  const bass:ScorePart = {...kit,id:'voice-b',role:'bass',notes:[],volume:.8,muted:false};
  p.parts.push(bass);
  kit.notes=[];
  for(let i=0;i<p.measures;i++){
    const turn=i===5 || recurring && [1,3,7].includes(i);
    const hits=turn ? [[0,36],[.5,42],[.75,36],[1,38],[1.5,36], i===5?[2.375,38]:[3,38]] :
      [[0,36],[.5,42],[1,38],[1.5,42],[2,36],[3,38]];
    for (const [t,midi] of hits)kit.notes.push({id:'drum-'+i+'-'+t,origin:'transcribed', start:i*4+t,duration:.125,midi,velocity:.75});
    if(turn)bass.notes.push({id:'riff-b-'+i,origin:'arranged',start:i*4+1.5,duration:1.5,midi:46,velocity:.7});
  }
  const voice=steadyPocket(p,kit,kit.notes);
  const close=voice.filter(n=>n.start>=20 && n.start<24);
  expect(close.some(n=>n.start===22.375)).toBe(!recurring);
  if(recurring)expect(close.map(n=>n.start)).toEqual([20,20.5,21,21.5]);
});

function song(tempo: number, count = 18) {
  const p = createDemoProject();
  p.source = {
    kind: 'audio',
    warnings: [],
    analysis: { transforms: [], quality: { drumProposalVersion: 'drum-stem-attacks-4' } },
  };
  p.tempo = tempo;
  p.measures = count + 1;
  p.timeSignature = [4, 4];
  const kit: ScorePart = {
    ...p.parts[0],
    id: 'kit',
    sourceId: 'drums',
    role: 'percussion',
    roleSource: 'model',
    notes: [],
  };
  p.parts = [
    { ...p.parts[0], role: 'lead', notes: [{ id: 'vox', start: 0, duration: 1, midi: 60, velocity: 0.7 }] },
    kit,
  ];
  p.arrangement = { options, report: { warnings: [], changes: [], ranges: [] } };
  for (let i = 0; i < count; i++) {
    if (i === 6) continue;
    const events =
      i % 2
        ? [
            [0, 42],
            [0.5, 36],
            [1, 38],
            [1 + 1 / 3, 36],
            [2, 42],
            [2.5, 36],
            [3, 38],
            [3 + 1 / 3, 36],
          ]
        : [
            [0, 36],
            [0.5, 46],
            [1, 38],
            [1.5, 46],
            [2, 42],
            [2.5, 46],
            [3, 38],
            [3.5, 46],
          ];
    for (const [j, [t, midi]] of events.entries()) {
      kit.notes.push({
        id: 'k-' + i + '-' + j,
        start: i * 4 + t,
        midi,
        velocity: midi === 46 ? 0.34 : 0.8,
        origin: 'transcribed',
        duration: (events[j + 1]?.[0] ?? 4) - t,
      });
    }
  }
  const write = () => ensembleVP(p, p, options, false)!.notes;
  return { p, kit, write };
}

const feet = (events: NoteEvent[]) => events.filter((n) => n.midi === 36).map((n) => n.start);
describe('one singer, repeated source groove', () => {
  it.each([.5, .75])('distinguishes a soft lip pickup at +%s from repeated full kicks', offset => {
    const { kit, write } = song(80, 6);
    kit.notes = Array.from({ length: 24 }, (_, beat) => [0, offset].map(at => ({
      id: 'foot-' + (beat + at), start: beat + at, midi: 36, duration: at ? 1 - offset : offset,
      velocity: at && beat < 16 ? .45 : .82, origin: 'transcribed' as const,
    }))).flat();
    kit.notes[17].origin = 'manual';
    const original = structuredClone(kit.notes);
    const notes = write();
    expect(kit.notes).toEqual(original);
    expect(notes.map(n => [n.start, n.midi, n.sourceRef])).toEqual(original.map(n => [n.start, n.midi, n.id]));
    expect(notes.filter(n => n.lyric === 'p').map(n => n.start))
      .toEqual(Array.from({ length: 7 }, (_, i) => i + offset));
    expect(notes.filter(n => Number.isInteger(n.start) || n.start >= 8).every(n => n.lyric === 'B')).toBe(true);
  });

  it.each([86, 105, 116])('leaves real air without moving a swung kick at %i bpm', (tempo) => {
    const { kit, write } = song(tempo);
    const original = structuredClone(kit.notes);
    const notes = write();
    expect(kit.notes).toEqual(original);
    expect(feet(notes)).toEqual(feet(original));
    expect(notes.some((n) => n.start >= 24 && n.start < 28)).toBe(false);
    expect(notes.some((n) => !n.sourceRef)).toBe(true);
    for (const [i, n] of notes.entries()) {
      if (n.sourceRef)
        expect(kit.notes.find((v) => v.id === n.sourceRef)).toMatchObject({ midi: n.midi, start: n.start });
      if (i) {
        expect(n.start - notes[i - 1].start).toBeGreaterThanOrEqual(notes[i - 1].duration - 1e-6);
        expect(((n.start - notes[i - 1].start) * 60) / tempo).toBeGreaterThanOrEqual(0.165 - 1e-6);
      }
      if (n.sourceTuplet?.index === 0) {
        const group = notes.filter((x) => x.sourceTuplet?.group === n.sourceTuplet?.group);
        expect(group).toHaveLength(n.sourceTuplet.count);
        expect(group.reduce((v, x) => v + x.duration, 0)).toBeCloseTo(1);
      }
    }
    for (const r of vocalPhrases(notes, tempo))
      expect(((r.end - r.start) * 60) / tempo).toBeLessThanOrEqual(10.0001);
  });
  it('uses the edited bar and avoids exporting invented stroke identities', () => {
    const { kit, write } = song(110);
    const n = kit.notes[4];
    n.origin = 'manual';
    n.midi = 45;
    expect(write().find((x) => x.start === n.start)).toMatchObject({ midi: 45, sourceRef: n.id });
    expect(write().some((n) => n.id.startsWith('pocket-0-'))).toBe(false);
    expect(write().some((n) => n.id.startsWith('pocket-'))).toBe(true);
  });
  it('does not infer a section from a short break or a different metre', () => {
    const small = song(95, 3);
    expect(small.write().every((n) => n.sourceRef)).toBe(true);
    const full = song(115);
    full.p.timeSignature = [6, 8];
    expect(full.write().every((n) => n.sourceRef)).toBe(true);
  });
});
