import {expect,it} from 'vitest';
import {confirmBranchPhrase,forgetBranchPhrase} from '../src/lib/confirmedBranch';
import {createBlankProject} from '../src/lib/demo';
import {arrangeForVoices} from '../src/lib/arrange';
import {leadNotesForPolicy,markRejectedLeadRange,setWholeLeadHold} from '../src/lib/leadOwnership';
import {generateArrangementVersion} from '../src/lib/arrangementVersions';
import {recallRepeatedLead} from '../src/lib/repeatedLeadFeedback';
import {parseProject} from '../src/lib/storage';
import type {ArrangementOptions,NoteEvent} from '../src/lib/types';

const n=(id:string,midi:number,start:number,duration=1):NoteEvent=>({id,midi,start,duration,velocity:.7,origin:'transcribed'});
const b=(id:string,midi:number,start:number,duration=1)=>({id,midi,start,duration,sourceStartMs:start*500,sourceEndMs:(start+duration)*500});
const options:ArrangementOptions={preset:'solo-satb',engine:'groove',policy:'local-1',style:'pop',difficulty:'medium',percussion:false,transpose:0,leadPartId:'game-vocals'};
function fixture(){
  const p=createBlankProject();p.key='C';p.tempo=120;p.measures=6;p.source.kind='audio';const part=p.parts[0];part.id='game-vocals';part.role='lead';
  part.notes=[n('keep',64,0),n('mid',60,4),n('mid2',60,7.5,1),n('end',65,12)];
  p.chords=[{start:0,duration:24,symbol:'C',pitches:[48,60,64,67]}];
  p.originalAudio={name:'file',url:'/api/audio/'+'a'.repeat(32)+'/original.wav',duration:12,offsetSeconds:0,tempo:120};
  p.source.analysis={transforms:[],branchScoreReview:{version:'vocal-branch-scores-1',status:'ready',uploadSha256:'b'.repeat(64),key:'C',timeSignature:[4,4],bpm:120,offsetSeconds:0,durationSeconds:12,
    lead:[b('l1',65,4),b('l2',67,6,2)],backing:[b('b1',58,4,4)]}};
  return markRejectedLeadRange(p,2,2);
}
const musical=(notes:NoteEvent[])=>notes.filter(n=>n.midi!==null&&n.velocity>0).map(n=>[n.start,n.duration,n.midi]);
it('parks the entire automatic line for this score, without inventing per-note rejections or silently picking a substitute',()=>{
  const p=fixture(), old=structuredClone(p), draft=arrangeForVoices(p,options), saved=structuredClone(draft);
  const held=parseProject(JSON.stringify(setWholeLeadHold(p,true)));
  expect(held.parts).toEqual(p.parts);
  expect(held.source.analysis!.leadOwnership!.intervals.filter(i=>i.reason==='listener-rejected')).toEqual(p.source.analysis!.leadOwnership!.intervals);
  for(const policy of [undefined,'include-unverified'] as const){
    expect(musical(leadNotesForPolicy(held,'game-vocals',policy))).toEqual([]);
    expect(()=>arrangeForVoices(held,{...options,leadOwnershipPolicy:policy})).toThrow(/主唱归属/);
  }
  expect(setWholeLeadHold(held,false).source.analysis).toEqual(p.source.analysis);
  expect(setWholeLeadHold(held,true)).toBe(held);
  expect(p).toEqual(old);expect(draft).toEqual(saved);
  const fresh=structuredClone(p);expect(recallRepeatedLead(held,fresh).project.source.analysis).toEqual(fresh.source.analysis);
  const separate=structuredClone(held);
  for (const s of [separate,p]) s.source.analysis!.leadEventAnchors={version:'lead-event-anchors-1',partId:'game-vocals',uploadSha256:'b'.repeat(64),notes:s.parts[0].notes.map(n=>({noteId:n.id,midi:n.midi!,startMs:n.start*500,endMs:(n.start+n.duration)*500}))};
  const reupload=structuredClone(p);delete reupload.source.analysis!.leadOwnership;
  const recalled=recallRepeatedLead(separate,reupload);
  expect(recalled.count).toBe(2);
  expect(recalled.project.source.analysis!.leadOwnership!.intervals.every(i=>i.reason==='listener-rejected')).toBe(true);
});

it('keeps a confirmed phrase and manual replacement independent from the held automatic take',()=>{
  const p=fixture();p.parts[0].notes.push({...n('manual',69,16),origin:'manual'});
  const approved=confirmBranchPhrase(p,2,2,'backing'),held=setWholeLeadHold(approved,true);
  const material=[[4,4,58],[16,1,69]];
  expect(musical(leadNotesForPolicy(held,'game-vocals','include-unverified'))).toEqual(material);
  const result=arrangeForVoices(held,options);
  expect(musical(result.parts.find(x=>x.role==='lead')!.notes)).toEqual(material);
  expect(result.arrangement!.report.warnings.join('')).toContain('整轨');
  expect(setWholeLeadHold(held,false).source.analysis).toEqual(approved.source.analysis);
});
it.each(['lead','backing'] as const)('applies %s only to the chosen bars, never to source notes or the old cached arrangement',side=>{
  const p=fixture(),old=structuredClone(p),previous=arrangeForVoices(p,options),savedDraft=structuredClone(previous);
  const chosen=confirmBranchPhrase(p,2,2,side);expect(chosen.parts).toEqual(old.parts);expect(p).toEqual(old);
  const expected=side==='lead'?[[4,1,65],[6,2,67]]:[[4,4,58]], all=[[0,1,64],...expected,[12,1,65]];
  for(const f of [undefined,'include-unverified'] as const)expect(musical(leadNotesForPolicy(chosen,'game-vocals',f))).toEqual(all);
  const hydrated=parseProject(JSON.stringify(chosen));const draft=arrangeForVoices(hydrated,options);
  expect(musical(draft.parts.find(p=>p.role==='lead')!.notes)).toEqual(all);
  expect(draft.arrangement!.report.leadOwnership!.branchPhrases).toEqual([{firstBar:2,lastBar:2,branch:side,notes:expected.length}]);
  expect(previous).toEqual(savedDraft);expect(chosen.source.analysis!.leadOwnership).toEqual(old.source.analysis!.leadOwnership);
  const reset=forgetBranchPhrase(hydrated,2,2);expect(musical(leadNotesForPolicy(reset,'game-vocals'))).toEqual([[0,1,64],[12,1,65]]);
  previous.arrangement!.locks=[{first:2,last:2}];const locked=generateArrangementVersion(chosen,options,previous).project;
  expect(musical(locked.parts.find(p=>p.role==='lead')!.notes)).toEqual(musical(savedDraft.parts.find(p=>p.role==='lead')!.notes));
});
it('requires a self-contained branch phrase and never truncates a sounding or manually edited source note',()=>{
  const p=fixture();const data=p.source.analysis!.branchScoreReview!;if(data.status!=='ready')throw Error();
  expect(()=>confirmBranchPhrase(p,3,3,'backing')).toThrow();expect(()=>confirmBranchPhrase(p,0,2,'lead')).toThrow();
  data.lead[0].start=3.75;expect(()=>confirmBranchPhrase(p,2,2,'lead')).toThrow();
  const x=fixture();x.parts[0].notes[1].lyric='hold';expect(()=>confirmBranchPhrase(x,2,2,'backing')).toThrow();
  const y=fixture();y.parts[0].notes[1].origin='manual';expect(()=>confirmBranchPhrase(y,2,2,'backing')).toThrow();
  const z=fixture();z.source.analysis!.leadOwnership!.intervals=[];expect(()=>confirmBranchPhrase(z,2,2,'backing')).toThrow();
});
it('requires reviewing again if either frozen sequence changed; merely importing the same file does not copy approvals',()=>{
  const source=fixture();const chosen=confirmBranchPhrase(source,2,2,'backing');
  const data=chosen.source.analysis!.branchScoreReview!;if(data.status!=='ready')throw Error();
  data.backing[0].sourceStartMs++;expect(()=>arrangeForVoices(chosen,options)).toThrow(/重新|失效|复核/);
  const corrected=confirmBranchPhrase(chosen,2,2,'backing');expect(musical(leadNotesForPolicy(corrected,'game-vocals'))[1]).toEqual([4,4,58]);
  const withManual=structuredClone(corrected);withManual.parts[0].notes[1].midi=61;
  expect(()=>arrangeForVoices(withManual,options)).toThrow(/重新|失效|复核/);
  const fresh=recallRepeatedLead(corrected,fixture()).project;expect(fresh.source.analysis?.confirmedBranchPhrases).toBeUndefined();
});

it('accepts an explicitly chosen clean phrase without an automatic warning, and rejects overlapping decisions',()=>{
  const p=fixture();delete p.source.analysis!.leadOwnership;p.parts[0].notes[2].duration=.5;
  const chosen=confirmBranchPhrase(p,2,2,'lead');
  expect(musical(arrangeForVoices(chosen,options).parts.find(p=>p.role==='lead')!.notes)).toEqual([[0,1,64],[4,1,65],[6,2,67],[12,1,65]]);
  expect(()=>confirmBranchPhrase(chosen,2,3,'backing')).toThrow(/重叠/);
  const rejected=markRejectedLeadRange(chosen,2,2);
  expect(rejected.source.analysis!.confirmedBranchPhrases).toBeUndefined();expect(musical(leadNotesForPolicy(rejected,'game-vocals'))).toEqual([[0,1,64],[12,1,65]]);
  const corrupt=structuredClone(chosen);corrupt.source.analysis!.confirmedBranchPhrases!.phrases[0].lastBar=9;
  expect(()=>parseProject(JSON.stringify(corrupt))).toThrow(/局部主线/);
});
