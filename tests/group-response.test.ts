import { describe, it, expect } from 'vitest';
import { createBlankProject } from '../src/lib/demo';
import { assignGroupResponse, groupMelody } from '../src/lib/groupResponse';
import type { NoteEvent, ScoreProject } from '../src/lib/types';

function fixture() {
  const source = createBlankProject();
  source.measures = 15;
  source.tempo = 110;
  const events = Array.from({length:24}, (_,i) => ({id:`game-${i}`,midi:50+i%3,start:8+i,duration:1}));
  const notes:NoteEvent[] = [{id:'opening',start:1,duration:1,midi:53}, ...events].map(n=>({...n,origin:'transcribed',velocity:.75}));
  source.source.kind='audio';
  source.source.analysis={transforms:[],groupResponses:[{events,width:.32,contrast:.45}]};
  source.parts=[{...source.parts[0],role:'lead',id:'game-vocals',notes}];
  const draft=structuredClone(source);
  draft.parts[0].id='solo';
  for(const id of ['s','a'])draft.parts.push({...draft.parts[0],role:'harmony',muted:false,volume:.8,id,shortName:id,range:[60,72],notes:[]});
  draft.arrangement={ options:{preset:'solo-satb',leadPartId:'game-vocals',assignGroupResponse:true,transpose:0} } as ScoreProject['arrangement'];
  return {source,draft,events};
}

describe('group answer',()=>{
  it('gives long melodies to successive singers and counts every attack at the original register',()=>{
    const {source,draft,events}=fixture();
    const before=structuredClone(source);
    expect(assignGroupResponse(source,draft)).toBeTruthy();
    expect(source).toEqual(before);
    expect(draft.parts[0].notes.map(n=>n.id)).toEqual(['opening']);
    expect(draft.parts.slice(1).every(p=>p.notes.length && p.notes.length<=18)).toBe(true);
    expect(groupMelody(source,draft).map(n=>[n.start,n.duration,n.midi])).toEqual(events.map(n=>[n.start,n.duration,n.midi]));
    draft.parts[1].notes[0].duration+=.5;
    expect(groupMelody(source,draft)).toEqual([]);
  });
  for (const test of ['disabled','lock','edit','missing singer','rejected','stale clock','held note']) {
    it(`leaves the whole take unchanged on ${test}`,()=>{
      const {source,draft,events}=fixture();
      if(test==='disabled')delete draft.arrangement!.options.assignGroupResponse;
      if(test==='lock')draft.arrangement!.locks=[{first:2,last:4}];
      if(test==='edit')source.parts[0].notes[1].origin='manual';
      if(test==='missing singer')draft.parts[1].muted=true;
      if(test==='rejected')source.source.analysis!.leadOwnership={version:'lead-ownership-1',partId:'game-vocals',intervals:[{reason:'listener-track-held',startBeat:0,endBeat:30,noteIds:['game-1']}]};
      if(test==='stale clock')events[2].start+=.25;
      if(test==='held note')draft.parts[1].notes.push({id:'keep',midi:65,start:4,duration:30,velocity:.8,origin:'manual'});
      const before=structuredClone(draft);
      expect(assignGroupResponse(source,draft)).toBeUndefined();
      expect(draft).toEqual(before);
    });
  }
});

it('keeps the lower support below the answer, or leaves the take intact when there is no safe chord tone',()=>{
  for(const supported of [true,false]) {
    const {source,draft}=fixture();
    const lower={...draft.parts[1],id:'voice-t',range:[60,76] as [number,number],notes:[{id:'under',start:8,duration:6,midi:67,velocity:.7,origin:'arranged' as const}]};
    draft.parts[1].id='voice-s';draft.parts[2].id='voice-a';
    draft.parts.push(lower);
    draft.chords=supported?[{start:0,duration:60,symbol:'C',pitches:[60,64,67]}]:[];
    const before=structuredClone(draft);
    const transferred=assignGroupResponse(source,draft);
    if(supported) {
      expect(transferred).toBeTruthy();
      expect(draft.parts[3].notes[0]).toMatchObject({id:'under',start:8,duration:6,midi:60});
      expect(groupMelody(source,draft)).toHaveLength(24);
    } else {
      expect(transferred).toBeUndefined();
      expect(draft).toEqual(before);
    }
  }
});
