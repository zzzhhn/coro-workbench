import { expect, it } from 'vitest';
import { arrangeForVoices } from '../src/lib/arrange';
import { createBlankProject } from '../src/lib/demo';
import { toAbc, toMusicXml, validateProject } from '../src/lib/music';
import { noteConnections } from '../src/lib/noteConnections';
import { performanceNotes } from '../src/lib/performance';
import type { NoteEvent, ScoreProject } from '../src/lib/types';

function fixture(): ScoreProject {
  const p = createBlankProject();
  p.measures = 2;
  p.tempo = 112;
  p.parts[0].id = 'melody';
  p.parts[0].notes = [64, 62, 62, 62, 60].map((midi, i): NoteEvent => ({
    id: `n${i}`, midi, start: i, duration: 1, velocity: .65, origin: 'manual',
    ...(i === 0 ? { slurTo: 'n1', lyric: 'Ah' } : {}),
    ...(i === 1 ? { tieTo: 'n2', graceBefore: [{ midi: 64, hostMidi: 62, slash: true, stealFollowing: 15 }] } : {}),
    ...(i === 3 ? { lyric: 'da' } : {}),
  }));
  p.chords = [{ start: 0, duration: 8, symbol: 'C', pitches: [48, 60, 64, 67] }];
  return p;
}

it.each(['satb','solo-satb'] as const)('reconnects the written phrase, tie and grace without tying the next reattack in %s', preset => {
  for (const transpose of [0, 2]) {
    const p = fixture(), original = structuredClone(p);
    const d = arrangeForVoices(p, { leadPartId: 'melody', preset, style:'pop', difficulty:'medium', percussion:false, transpose });
    const solo = d.parts.find(part => part.role === 'lead')!;
    const endpoints = (k: 'slurTo'|'tieTo') => noteConnections(solo.notes,k).map(({from,to}) => [from.start,to.start]);
    expect(endpoints('slurTo')).toEqual([[0,1]]);
    expect(endpoints('tieTo')).toEqual([[1,2]]);
    const sounded = performanceNotes(solo, d.tempo).filter(n => n.midi !== null);
    expect(sounded.filter(n => Math.abs(n.start-2)<1e-6)).toHaveLength(0);
    expect(sounded.some(n => n.start === 3)).toBe(true);
    expect(sounded.map(n=>n.start)).toContain(1.15);
    expect(toAbc(d,[solo.id]).connections?.map(c=>c.kind).sort()).toEqual(['slur','tie']);
    expect(toMusicXml(d)).toContain('coro-explicit-tie-');
    expect(validateProject(d)).toEqual([]); expect(p).toEqual(original);
  }
});

it('does not link either half of a split source to a different melody after upper-note reduction', () => {
  const p=fixture();
  p.parts[0].notes[0].duration=1.5;
  p.parts[0].notes.push({id:'cross',start:.4,duration:.4,midi:72,velocity:.7});
  const d=arrangeForVoices(p,{leadPartId:'melody',preset:'satb',style:'pop',difficulty:'medium',percussion:false,transpose:0});
  const lead=d.parts.find(part=>part.role==='lead')!;
  expect(lead.notes.every(n=>!n.slurTo)).toBe(true);
});
