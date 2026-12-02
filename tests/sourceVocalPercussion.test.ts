import { describe, expect, it } from 'vitest';
import { createDemoProject } from '../src/lib/demo';
import { generateArrangementVersion } from '../src/lib/arrangementVersions';
import { vocalPercussionPart, vpSources } from '../src/lib/arrangeVocalPercussion';
import type { ArrangementOptions, ScorePart } from '../src/lib/types';

const settings: ArrangementOptions = { preset: 'solo-satb', style: 'pop', difficulty: 'medium', transpose: 0, percussion: true };
function source() {
  const project = createDemoProject();
  const kit: ScorePart = { id: 'kit', shortName: 'Dr.', name: 'Drums', instrument: 'drum kit', role: 'percussion',
    program: 0, clef: 'percussion', volume: 0.7, muted: false, solo: false, color: '#555',
    notes: [[42,0],[36,0],[42,.5],[54,1],[38,1],[46,1.5],[45,7]].map(([midi,start], index) =>
      ({ id: 'drum-' + index, midi, start, duration: 1/480, velocity: .7 })) };
  project.parts.push(kit);
  return project;
}
describe('one vocal percussionist reading a source part', () => {
  it('preserves the choir, source attacks and silence, and reduces drum stacks to one mouth', () => {
    const score = source();
    const baseline = generateArrangementVersion(score, {...settings, percussion: false}).project;
    const { project } = generateArrangementVersion(score, {...settings, vpSourceId: 'kit'}, baseline);
    const written = (parts: ScorePart[]) => parts.map(p => ({ ...p, notes: p.notes.map(({id: _id,...note}) => note) }));
    expect(written(project.parts.slice(0,-1))).toEqual(written(baseline.parts));
    const vp = project.parts.at(-1)!;
    expect(vp.notes.map(n => [n.start,n.midi,n.lyric])).toEqual([[0,36,'B'],[.5,42,'ts'],[1,38,'pf'],[1.5,46,'psh'],[7,45,'du']]);
    expect(vp.notes[0]).toMatchObject({sourceRef:'drum-1', duration:.5});
    expect(generateArrangementVersion(score,project.arrangement!.options,project).identical).toBe(true);
  });
  it('respects a different timeline and reports an unavailable drum track', () => {
    const score = source();
    expect(vpSources(score).map(p => p.id)).toContain('kit');
    expect(() => vocalPercussionPart(score,{...score,measures:1},'kit','medium')).toThrow('对齐');
    expect(() => vocalPercussionPart(score,score,'unavailable','medium')).toThrow('原谱');
  });
  it('leaves quieter sung phrases room but keeps the instrumental fill', () => {
    const score = source();
    const [lead] = score.parts;
    const written = { ...score, parts: [{...lead, role:'lead' as const, notes:[{id:'sung',start:0,midi:67,duration:2,velocity:.8}]}] };
    const kit = score.parts.at(-1)!;
    for (const start of [.75,4.75]) kit.notes.push({id:String(start),midi:42,start,duration:.25,velocity:.6});
    expect(vocalPercussionPart(score,written,'kit','medium').notes.map(n => n.start)).not.toContain(.75);
    expect(vocalPercussionPart(score,written,'kit','medium').notes.map(n => n.start)).toContain(4.75);
  });
});
