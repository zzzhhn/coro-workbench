import { describe, expect, it } from 'vitest';
import { createDemoProject } from '../src/lib/demo';
import { generateArrangementVersion } from '../src/lib/arrangementVersions';
import { ensembleVP, vocalPercussionPart, vpSources } from '../src/lib/arrangeVocalPercussion';
import { vocalPhrases } from '../src/lib/vocalBreathing';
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
  it.each([92, 108, 132])('measures the actual time off after each backbeat at %i bpm', tempo => {
    const p = source();
    p.tempo = tempo;
    p.measures = 18;
    p.source = {kind:'audio', warnings:[], analysis:{transforms:[],quality:{drumProposalVersion:'drum-stem-attacks-4'}}};
    const kit = p.parts.at(-1)!;
    kit.sourceId = 'drums';
    kit.notes = Array.from({length:68}, (_, i) => ({
      id:'kit-'+i, midi:i%2 ? 38 : 36, start:i, duration:.5, velocity:.75,
      origin:i % 3 ? 'transcribed' : 'manual',
    }));
    const original = structuredClone(kit.notes);
    const vp = ensembleVP(p,p,{...settings, vpSourceId:kit.id},false)!.notes;
    expect(kit.notes).toEqual(original);
    expect(vp.map(n => [n.sourceRef,n.midi,n.start])).toEqual(original.map(n => [n.id,n.midi,n.start]));
    expect(vp.filter((n,i) => n.duration !== original[i].duration && (tempo < 100 || i%3 === 0))).toEqual([]);
    for (const span of vocalPhrases(vp, tempo)) expect((span.end-span.start)*60/tempo).toBeLessThanOrEqual(10);
  });

  it('keeps the measured colours, releases and ghost-note decisions with the new stem only', () => {
    const p = source();
    p.tempo = 102;
    p.source = {kind:'audio', warnings:[], analysis:{transforms:[],quality:{drumProposalVersion:'drum-stem-attacks-4'}}};
    const kit = p.parts.at(-1)!;
    kit.sourceId = 'drums';
    kit.notes = [[37,0,1,.22],[46,1,.5,.42],[38,1.75,.25,.21],[38,2,.5,.8],[36,2.5,.5,.85],
      [38,3,1/3,.83],[36,3+1/3,2/3,.89]].map(([midi,start,duration,velocity],i) => ({
        id:'kit-'+i, midi, start, duration, velocity, origin:'transcribed',
      }));
    const snapshot = structuredClone(kit);
    const vp = () => ensembleVP(p,p,{...settings,vpSourceId:kit.id},false)!.notes;
    const written = vp();
    expect(written.map(n => [n.start,n.midi,n.lyric])).toEqual([
      [0,37,'ka'],[1,46,'tsi'],[2,38,'pf'],[2.5,36,'B'],[3,38,'pf'],[3+1/3,36,'B'],
    ]);
    expect(written[0]).toMatchObject({duration:.5,sourceRef:'kit-0'});
    expect(written.at(-1)!.duration).toBeCloseTo(2/3);
    expect(written[2]).toMatchObject({velocity:.8,sourceRef:'kit-3'});
    expect(kit).toEqual(snapshot);
    kit.notes[0].origin = 'manual';
    expect(vp()[0]).toMatchObject({midi:38,lyric:'pf',duration:1});
    p.source.analysis!.quality!.drumProposalVersion = 'drum-stem-attacks-3';
    const earlier = vocalPercussionPart(p,p,kit.id,settings.difficulty);
    expect(earlier.notes.find(n => n.midi === 46)?.lyric).toBe('psh');
    expect(vp().some(n => n.start === 1.75)).toBe(true);
  });
  it('does not lose syncopation when the same kit writes a longer cymbal gate', () => {
    for (const [beats, unit] of [[3, 4], [4, 4], [6, 8]]) {
      const score = source();
      score.timeSignature = [beats, unit];
      const kit = score.parts.at(-1)!;
      for (const tempo of [78, 116, 146]) {
        score.tempo = tempo;
        for (const duration of [0.25, 0.5, 1]) {
          kit.notes = [
            { id: 'kick', midi: 36, start: 0, duration: 0.5, velocity: 0.8 },
            { id: 'hat', midi: 42, start: 1.5, duration, velocity: 0.5 },
            { id: 'snare', midi: 38, start: 2.5, duration: 0.5, velocity: 0.7 },
          ];
          const options = { ...settings, vpSourceId: kit.id };
          const original = vocalPercussionPart(score, score, kit.id, settings.difficulty);
          const written = ensembleVP(score, score, options, false)!;
          expect(written.notes).toEqual(original.notes);
          expect(written.notes.map(n => n.start)).toEqual([0, 1.5, 2.5]);
          expect(kit.notes[1].duration).toBe(duration);
        }
      }
    }
  });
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
