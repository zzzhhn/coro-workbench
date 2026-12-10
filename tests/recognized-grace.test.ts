import {describe,it,expect} from 'vitest';
import {createBlankProject} from '../src/lib/demo';
import {applyRecognizedGrace,graceEditFor,restoreRecognizedGrace} from '../src/lib/recognizedGrace';
import {markRejectedLeadRange} from '../src/lib/leadOwnership';
import {fromMusicXml,toMusicXml,validateProject} from '../src/lib/music';
import {performanceNotes} from '../src/lib/performance';
import {parseProject} from '../src/lib/storage';
import type {NoteEvent} from '../src/lib/types';

const prefix={partId:'game-vocals',noteId:'p'}, host={...prefix,noteId:'q'};
const note=(id:string,midi:number,start:number,duration:number):NoteEvent=>({id,midi,start,duration,velocity:.7,origin:'transcribed'});
function fixture(){const p=createBlankProject();p.source.kind='audio';p.source.analysis={transforms:[]};p.tempo=120;p.measures=5;
  p.parts[0]={...p.parts[0],id:prefix.partId,role:'lead',notes:[note('a',69,0,1),note('p',72,1,.25),{...note('q',70,1.25,.75),lyric:'ah'},note('z',69,2,1)]};return p;}
const play=(part:ReturnType<typeof fixture>['parts'][number])=>performanceNotes(part,120).filter(n=>n.midi!==null).map(n=>[n.start,n.duration,n.midi,n.velocity]);
describe('explicit grace spelling of a recognized pair',()=>{
  it('changes the staff, not the sounding sequence, main lyric, next beat, or raw project',()=>{
    const p=fixture(),pristine=structuredClone(p);expect(graceEditFor(p,prefix)?.action).toBe('combine');
    const next=applyRecognizedGrace(p,prefix);expect(p).toEqual(pristine);expect(validateProject(next)).toEqual([]);
    const q=next.parts[0].notes[1];expect(q).toMatchObject({id:'q',start:1,duration:1,lyric:'ah',origin:'manual',graceBefore:[{midi:72,hostMidi:70,slash:true,stealFollowing:25}]});
    expect(play(next.parts[0])).toEqual(play(p.parts[0]));expect(next.parts.slice(1)).toEqual(p.parts.slice(1));expect(next.chords).toEqual(p.chords);
    const reopened=parseProject(JSON.stringify(next));expect(graceEditFor(reopened,host)?.action).toBe('restore');expect(restoreRecognizedGrace(reopened,host).parts).toEqual(pristine.parts);
    const xml=toMusicXml(next);expect(xml).toContain('steal-time-following="25"');const from=fromMusicXml(xml);expect(from.parts[0].notes[1].graceBefore?.[0].midi).toBe(72);
    expect(play(from.parts[0]).map(n=>n.slice(0,3))).toEqual(play(p.parts[0]).map(n=>n.slice(0,3)));
    expect(graceEditFor(from,{partId:from.parts[0].id,noteId:from.parts[0].notes[1].id})).toBeUndefined();
  });
  it('refuses a gap, barline, same pitch, concurrent chord, links, text, marked note or other timing changes',()=>{
    const edits:Array<(p:ReturnType<typeof fixture>)=>void>=[p=>{p.parts[0].notes[1].lyric='new';},p=>{p.parts[0].notes[1].midi=70;},
      p=>{p.parts[0].notes[2].start+=.01;},p=>{p.parts[0].notes[1].duration=.75;p.parts[0].notes[2].start=1.75;},
      p=>{p.parts[0].notes[1].start=3.75;p.parts[0].notes[2].start=4;},p=>{p.parts[0].notes[2].tieTo='z';},
      p=>{p.parts[0].notes[0].slurTo='p';},p=>{p.parts[0].notes[2].origin='manual';},p=>{p.parts[0].notes[1].velocity=.8;},
      p=>{p.parts[0].notes[2].ornament='trill';},p=>{p.parts[0].notes[2].voice='2';},p=>{p.parts[0].notes.push(note('chord',64,1.25,1));}];
    for(const edit of edits){const p=fixture();edit(p);expect(graceEditFor(p,prefix)).toBeUndefined();expect(()=>applyRecognizedGrace(p,prefix)).toThrow();}
  });
  it('a rest or another staff cannot supply the target or be lost on restore',()=>{
    const p=fixture();p.parts[0].notes.push({...note('other',48,1.1,1),staff:2,voice:'2'});
    const q=applyRecognizedGrace(p,prefix);expect(restoreRecognizedGrace(q,host).parts).toEqual(p.parts);
    p.parts[0].notes[2].midi=null;expect(graceEditFor(p,prefix)).toBeUndefined();
  });
  it('never turns expressly rejected or contested GAME notes into an eligible manual Solo',()=>{
    let p=markRejectedLeadRange(fixture(),1,1);expect(graceEditFor(p,prefix)).toBeUndefined();
    p=fixture();p.source.analysis!.leadIdentityDisputes={version:'lead-identity-disputes-1',partId:'game-vocals',
      coverage:{totalNotes:4,sharedNotes:2,testedNotes:2,conflictNotes:2,disputedNotes:2},intervals:[{reason:'competing-line',startBeat:1,endBeat:2,startSeconds:.5,endSeconds:1,noteIds:['p'],leadBranchPitches:[72],evidence:[]}]};
    expect(()=>applyRecognizedGrace(p,prefix)).toThrow();
  });
  it('does not reinsert an obsolete original when the host or restoration record was changed',()=>{
    const q=applyRecognizedGrace(fixture(),prefix);q.parts[0].notes[1].midi=71;
    expect(graceEditFor(q,host)).toBeUndefined();expect(()=>restoreRecognizedGrace(q,host)).toThrow();
    const fresh=applyRecognizedGrace(fixture(),prefix);fresh.parts[0].notes.push(note('p',62,14,1));
    expect(()=>restoreRecognizedGrace(fresh,host)).toThrow();
  });
  it('can keep the landing on its written beat by borrowing from the previous note, without moving either sounding attack',()=>{
    const p=fixture();
    const q=applyRecognizedGrace(p,prefix,'previous');
    expect(q.parts[0].notes.map(n=>[n.id,n.start,n.duration])).toEqual([['a',0,1.25],['q',1.25,.75],['z',2,1]]);
    expect(q.parts[0].notes[1].graceBefore?.[0]).toMatchObject({midi:72,stealPrevious:20,slash:true,preserveAttack:true});
    expect(play(q.parts[0])).toEqual(play(p.parts[0]));
    const xml=toMusicXml(q);expect(xml).toContain('steal-time-previous="20"');
    expect(play(fromMusicXml(xml).parts[0]).map(n=>n.slice(0,3))).toEqual(play(p.parts[0]).map(n=>n.slice(0,3)));
    expect(restoreRecognizedGrace(parseProject(JSON.stringify(q)),host).parts).toEqual(p.parts);
    q.parts[0].notes[0].midi=66;expect(()=>restoreRecognizedGrace(q,host)).toThrow();
  });
  it('does not borrow a disputed or extended donor, or invent an attack when the previous voice is ambiguous',()=>{
    const p=fixture();p.source.analysis!.leadOwnership={version:'lead-ownership-1',partId:'game-vocals',intervals:[{reason:'competing-voices',startBeat:0,endBeat:1,noteIds:['a']}]};
    expect(graceEditFor(p,prefix)?.action).toBe('combine');expect(()=>applyRecognizedGrace(p,prefix,'previous')).toThrow(/借时/);
    delete p.source.analysis!.leadOwnership;p.parts[0].pedals=[{start:0,end:1.2}];expect(()=>applyRecognizedGrace(p,prefix,'previous')).toThrow();
    const x=fixture();x.parts[0].notes.push(nOther());expect(()=>applyRecognizedGrace(x,prefix,'previous')).toThrow();
    function nOther(){return note('other-donor',67,0,1);}
  });
});
