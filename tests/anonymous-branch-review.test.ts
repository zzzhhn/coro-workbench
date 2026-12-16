import { afterEach, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { strToU8, zipSync } from 'fflate';
import { createBlankProject } from '../src/lib/demo';
import { checkedDuetReview } from '../src/lib/branchScoreReview';
import { confirmBranchPhrase, forgetBranchPhrase } from '../src/lib/confirmedBranch';
import { leadNotesForPolicy, markRejectedLeadRange } from '../src/lib/leadOwnership';
import { arrangeForVoices } from '../src/lib/arrange';
import { generateArrangementVersion } from '../src/lib/arrangementVersions';
import { getLocalAudio, parseProject } from '../src/lib/storage';
import { createProjectBundle, importProjectBundle, assetDigest } from '../src/lib/projectBundle';
import type { AnonymousDuetReview, ArrangementOptions } from '../src/lib/types';

afterEach(()=>vi.unstubAllGlobals());
function duetFixture() {
  const p=createBlankProject();p.source.kind='audio';p.measures=4;p.tempo=120;p.key='C';
  const part=p.parts[0];part.id='game-vocals';part.role='lead';
  part.notes=[0,4,8,12].map((start,i)=>({id:`original-${i}`,midi:60,start,duration:1,velocity:.7,origin:'transcribed'}));
  p.originalAudio={name:'song.wav',url:`/api/audio/${'a'.repeat(32)}/original.wav`,offsetSeconds:0,tempo:120,duration:8};
  const n=(id:string,midi:number)=>({id,midi,start:4,duration:1,sourceStartMs:2000,sourceEndMs:2500});
  const clock={uploadSha256:'a'.repeat(64),bpm:120,offsetSeconds:0,durationSeconds:8,key:'C',timeSignature:[4,4] as [number,number]};
  const duet:AnonymousDuetReview={...clock,version:'anonymous-duet-review-1',modelSha256:'a30664172d0feb8875e1672be5bb6073a97aa8f3bcaa33255f540d4a1e8396f6',originalAudioSha256:'e'.repeat(64),sourceVocalSha256:'c'.repeat(64),receiptSha256:'d'.repeat(64),notation:'test-notation',
    x:{sha256:'1'.repeat(64),notes:[n('x-1',63)]},y:{sha256:'2'.repeat(64),notes:[n('y-1',68)]}};
  p.source.analysis={transforms:[],leadEventAnchors:{version:'lead-event-anchors-1',partId:'game-vocals',uploadSha256:clock.uploadSha256,notes:[]},
    branchScoreReview:{...clock,version:'vocal-branch-scores-1',status:'ready',lead:[n('lead-0',61)],backing:[n('backing-0',66)]},anonymousDuetReview:duet};
  p.chords=[{start:0,duration:16,symbol:'C',pitches:[48,52,55]}];return markRejectedLeadRange(p,2,2);
}
const options:ArrangementOptions={preset:'solo-satb',engine:'groove',policy:'local-1',style:'pop',difficulty:'medium',percussion:false,transpose:0,leadPartId:'game-vocals'};
it('keeps both producers independent: opening the pair is read-only and only the explicitly chosen local line enters Solo',()=>{
  const p=duetFixture(),before=structuredClone(p);expect(checkedDuetReview(p)?.x.notes[0].midi).toBe(63);
  expect(leadNotesForPolicy(p,'game-vocals','include-unverified').filter(n=>n.start===4)).toEqual([]);
  for(const [side,pitch] of [['lead',61],['backing',66],['x',63],['y',68]] as const){
    const choice=confirmBranchPhrase(p,2,2,side),draft=arrangeForVoices(parseProject(JSON.stringify(choice)),options);
    expect(draft.parts.find(v=>v.role==='lead')!.notes.filter(n=>n.start===4).map(n=>n.midi)).toEqual([pitch]);
    expect(draft.arrangement!.report.leadOwnership!.branchPhrases?.[0].branch).toBe(side);
    expect(choice.parts).toEqual(p.parts);expect(choice.source.analysis!.leadOwnership).toEqual(before.source.analysis!.leadOwnership);
    expect(leadNotesForPolicy(forgetBranchPhrase(choice,2,2),'game-vocals').map(n=>n.id)).toEqual(['original-0','original-2','original-3']);
  }
  expect(p).toEqual(before);
});
it('refuses crossed notes, mismatched band/clock/files and does not fall back to KARA2',()=>{
  const p=duetFixture(),q=p.source.analysis!.anonymousDuetReview!;
  const picked=structuredClone(confirmBranchPhrase(p,2,2,'x'));picked.source.analysis!.anonymousDuetReview!.x.sha256='3'.repeat(64);
  expect(()=>arrangeForVoices(picked,options)).toThrow(/失效|重新/);
  delete picked.source.analysis!.anonymousDuetReview;expect(()=>arrangeForVoices(picked,options)).toThrow();
  q.x.notes[0].duration=5;expect(()=>confirmBranchPhrase(p,2,2,'x')).toThrow(/跨出/);
  q.x.notes[0].duration=1;q.x.sha256=q.y.sha256;expect(checkedDuetReview(p)).toBeUndefined();
  q.x.sha256='4'.repeat(64);q.uploadSha256='f'.repeat(64);expect(checkedDuetReview(p)).toBeUndefined();
  q.uploadSha256='a'.repeat(64);q.bpm=100;expect(checkedDuetReview(p)).toBeUndefined();
});

it('preserves the accepted performance in a locked bar even after a research line is explicitly selected',()=>{
  const p=duetFixture();const first=confirmBranchPhrase(p,2,2,'x');const previous=arrangeForVoices(first,options);
  previous.arrangement!.locks=[{first:2,last:2}];const before=structuredClone(previous);
  const other=confirmBranchPhrase(p,2,2,'y');const fresh=generateArrangementVersion(other,options,previous).project;
  expect(fresh.parts.find(s=>s.role==='lead')!.notes.filter(n=>n.start===4).map(n=>n.midi)).toEqual([63]);
  expect(previous).toEqual(before);expect(p.source.analysis?.confirmedBranchPhrases).toBeUndefined();
});

async function portable(tamper?:'swap'|'unsigned'|'other-source') {
  const source=duetFixture(),d=source.source.analysis!.anonymousDuetReview!;
  const blobs:Record<string,Uint8Array>={'assets/old.wav':new Uint8Array([1]),'assets/x.wav':new Uint8Array([2,3]),'assets/y.wav':new Uint8Array([9,8])};
  source.originalAudio!.url='bundle:assets/old.wav';
  d.originalAudioSha256=d.uploadSha256=source.source.analysis!.leadEventAnchors!.uploadSha256=await assetDigest(blobs['assets/old.wav']);
  if(tamper==='other-source')d.originalAudioSha256='0'.repeat(64);
  for(const s of ['x','y'] as const){d[s].audioUrl=`bundle:assets/${s}.wav`;d[s].sha256=await assetDigest(blobs[`assets/${s}.wav`]);}
  if(tamper==='swap') [d.x.audioUrl,d.y.audioUrl]=[d.y.audioUrl,d.x.audioUrl];
  const assets=await Promise.all(Object.entries(blobs).map(async([path,data])=>({path,bytes:data.length,type:'audio/wav',
    sha256:tamper==='unsigned' && path==='assets/y.wav'?undefined:await assetDigest(data)})));
  const bytes=zipSync({...blobs,'manifest.json':strToU8(JSON.stringify({format:'coro-bundle',version:1,assets,omissions:[],workspace:{source,active:'source',savedAt:'test'}}))});
  return new File([Uint8Array.from(bytes)],'duet.coro');
}

it('reopens the correct recordings, and a score-only export never substitutes another track',async()=>{
  vi.stubGlobal('indexedDB',new IDBFactory());
  const ws=await importProjectBundle(await portable());
  for(const include of [true,false]){
    const bytes=await createProjectBundle(ws,include);
    const round=await importProjectBundle(new File([Uint8Array.from(bytes)],'again.coro'));
    const d=checkedDuetReview(round.source)!;expect(d).toBeDefined();
    for(const s of ['x','y'] as const){
      if(include){const url=d[s].audioUrl!;expect(url).toMatch(/^local:bundle-/);const blob=await getLocalAudio(url.slice(6));
        expect(await assetDigest(new Uint8Array(await blob!.arrayBuffer()))).toBe(d[s].sha256);}
      else expect(d[s].audioUrl).toBeUndefined();
    }
    expect(round.source.parts).toEqual(ws.source.parts);expect(round.source.source.analysis!.confirmedBranchPhrases).toBeUndefined();
  }
});

it.each(['swap','unsigned','other-source'] as const)('refuses %s audio even when the underlying note rows look correct',async mode=>{
  vi.stubGlobal('indexedDB',new IDBFactory());
  await expect(importProjectBundle(await portable(mode))).rejects.toThrow(/指纹/);
});
