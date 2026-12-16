import { expect,it } from 'vitest';
import { branchScoreProject, checkedBranchScores } from '../src/lib/branchScoreReview';
import { createBlankProject } from '../src/lib/demo';
import { toAbc } from '../src/lib/music';
import type { ScoreProject } from '../src/lib/types';

function fixture(){
  const p=createBlankProject();p.source.kind='audio';p.tempo=120;p.key='C';p.measures=6;
  p.parts[0].id='game-vocals';p.parts[0].role='lead';p.parts[0].notes=[];
  p.originalAudio={name:'old.wav',url:'/api/audio/'+ 'a'.repeat(32)+'/original.wav',duration:12,tempo:120,offsetSeconds:0};
  const events=[{id:'r0',midi:64,start:3.5,duration:1,sourceStartMs:1750,sourceEndMs:2250},{id:'r1',midi:65,start:5,duration:1,sourceStartMs:2500,sourceEndMs:3000}];
  const sha='c'.repeat(64);
  p.source.analysis={transforms:[],leadEventAnchors:{version:'lead-event-anchors-1',partId:'game-vocals',uploadSha256:sha,notes:[]},
    branchScoreReview:{version:'vocal-branch-scores-1',status:'ready',uploadSha256:sha,bpm:120,offsetSeconds:0,timeSignature:[4,4],key:'C',durationSeconds:12,
      lead:events,backing:events.map((n,i)=>({...n,id:`b${i}`,midi:n.midi-5}))}};
  return p;
}

it('engraves and auditions the same independent line without changing the score or the listener decision',()=>{
  const p=fixture();p.source.analysis!.leadOwnership={version:'lead-ownership-1',partId:'game-vocals',intervals:[{reason:'listener-rejected',firstBar:2,lastBar:2,startBeat:4,endBeat:8,noteIds:['old']}]};
  const before=structuredClone(p);const data=checkedBranchScores(p)!;
  for(const side of ['lead','backing'] as const){
    const score=branchScoreProject(p,data,side);expect(score.parts).toHaveLength(1);
    expect(score.parts[0].notes.map(n=>[n.midi,n.start,n.duration])).toEqual(data[side].map(n=>[n.midi,n.start,n.duration]));
    expect(score.tempo).toBe(120);expect(score.chords).toEqual([]);
    expect(toAbc(score,undefined,{measureRange:{start:2,end:2}}).abc).toBeTruthy();
  }
  expect(p).toEqual(before);
});

it('distinguishes a measured empty branch from missing or stale evidence',()=>{
  const p=fixture(),data=checkedBranchScores(p)!;data.lead=[];
  expect(checkedBranchScores(p)?.lead).toEqual([]);
  p.source.analysis!.branchScoreReview={version:'vocal-branch-scores-1',status:'failed'};
  expect(checkedBranchScores(p)).toBeUndefined();
  for(const edit of [(x:ScoreProject)=>{x.tempo=95;},(x:ScoreProject)=>{x.timeSignature=[3,4];},
    (x:ScoreProject)=>{x.key='D';},(x:ScoreProject)=>{x.originalAudio!.offsetSeconds=.2;},
    (x:ScoreProject)=>{x.source.analysis!.leadEventAnchors!.uploadSha256='f'.repeat(64);},
    (x:ScoreProject)=>{checkedBranchScores(x)!.lead[0].midi=128;},
    (x:ScoreProject)=>{const l=checkedBranchScores(x)!.lead;l[1].start=4;},
    (x:ScoreProject)=>{checkedBranchScores(x)!.lead[0].sourceEndMs=13000;}]){
    const x=fixture();edit(x);expect(checkedBranchScores(x)).toBeUndefined();
  }
});
