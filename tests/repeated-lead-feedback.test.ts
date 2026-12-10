import { describe, expect, it } from 'vitest';
import { createBlankProject } from '../src/lib/demo';
import { leadNotesForPolicy, markRejectedLeadRange } from '../src/lib/leadOwnership';
import { recallRepeatedLead, withoutRecalledLead } from '../src/lib/repeatedLeadFeedback';
import type { NoteEvent, ScoreProject } from '../src/lib/types';

function project(job: string, offset: number): ScoreProject {
  const p=createBlankProject();p.id=job;p.source.kind='audio';p.tempo=120;
  p.parts[0].id='game-vocals';p.parts[0].role='lead';
  p.parts[0].notes=[58,58,61].map((m,i)=>({id:`${job}-${i}`,midi:m,start:4+i+offset,duration:.5,velocity:.8,origin:'transcribed'}));
  p.source.analysis={transforms:[],leadEventAnchors:{version:'lead-event-anchors-1',partId:'game-vocals',uploadSha256:'a'.repeat(64),
    notes:p.parts[0].notes.map((n,i)=>({noteId:n.id,midi:n.midi!,startMs:2000+500*i,endMs:2200+500*i}))}};
  return p;
}
const prior=()=>markRejectedLeadRange(project('old',0),2,2);
const eligible=(p:ScoreProject)=>leadNotesForPolicy(p,'game-vocals','include-unverified').map(n=>n.id);

describe('a normal re-upload of the identical file and previously rejected line',()=>{
  it('preserves the listener decision across changed job IDs and bar grids; new notes and existing decisions survive',()=>{
    const a=prior(),b=project('next',4);const saved=structuredClone(b);
    b.parts[0].notes.push({...b.parts[0].notes[0],id:'actually-new',midi:72} as NoteEvent);
    const r=recallRepeatedLead(a,b);expect(r.count).toBe(3);expect(eligible(r.project)).toEqual(['actually-new']);
    expect(r.project.source.analysis!.leadOwnership!.intervals[0]).toMatchObject({firstBar:3,lastBar:3,reason:'listener-rejected'});
    expect(r.project.parts).toEqual(b.parts);expect(b.source).toEqual(saved.source);expect(eligible(b)).toHaveLength(4);
    expect(recallRepeatedLead(a,r.project).count).toBe(0);
  });
  it('never expands a rejection to a changed pitch, new onset, manual repair or an ambiguous duplicate',()=>{
    const a=prior(),b=project('next',4), anchors=b.source.analysis!.leadEventAnchors!.notes;
    b.parts[0].notes[0].midi=anchors[0].midi=70;
    anchors[1].endMs+=1;
    b.parts[0].notes[2].origin='manual';const changed=recallRepeatedLead(a,b);expect(changed.count).toBe(0);
    expect(changed.reviewCount).toBe(2);expect(eligible(changed.project)).toEqual(['next-0','next-1','next-2']);
    expect(leadNotesForPolicy(changed.project,'game-vocals').map(n=>n.id)).toEqual(['next-2']);
    expect(withoutRecalledLead(changed.project).source.analysis!.leadOwnership?.intervals).toEqual([]);
    const c=project('c',4), t=c.source.analysis!.leadEventAnchors!.notes;
    t.push({...t[0],noteId:'second'});c.parts[0].notes.push({...c.parts[0].notes[0],id:'second'});
    expect(eligible(recallRepeatedLead(a,c).project)).toEqual(['c-0','second']);
    a.parts[0].notes[1].origin='manual';expect(recallRepeatedLead(a,c).count).toBe(1);
  });
  it('flags a resegmented line for review, not as rejected; exact events remain excluded even on opt-in',()=>{
    const a=prior(),b=project('new',4),anchors=b.source.analysis!.leadEventAnchors!.notes;
    // A merged event overlaps two rejected events, while a new note outside the old sung spans is not evidence.
    anchors[1].endMs=3210;anchors[2].startMs=4000;anchors[2].endMs=4230;b.parts[0].notes[2].start=13;
    const r=recallRepeatedLead(a,b);expect(r.count).toBe(1);expect(r.reviewCount).toBe(1);
    expect(leadNotesForPolicy(r.project,'game-vocals').map(n=>n.id)).toEqual(['new-2']);
    expect(eligible(r.project)).toEqual(['new-1','new-2']);expect(recallRepeatedLead(a,r.project).project).toBe(r.project);
    const review=r.project.source.analysis!.leadOwnership!.intervals.find(iv=>iv.reason==='reanalysis-changed');
    expect(review?.noteIds).toEqual(['new-1']);expect(withoutRecalledLead(r.project).parts).toEqual(b.parts);
    const third=recallRepeatedLead(r.project,b);expect(third.count).toBe(1);expect(third.reviewCount).toBe(1);
    expect(eligible(third.project)).toEqual(['new-1','new-2']);
  });
  it('never recalls on a title match, missing or invalid provenance, or an automatic-only decision',()=>{
    const a=prior(),b=project('next',0);b.source.analysis!.leadEventAnchors!.uploadSha256='b'.repeat(64);
    expect(recallRepeatedLead(a,b).project).toBe(b);const c=project('next',0);delete c.source.analysis!.leadEventAnchors;
    expect(recallRepeatedLead(a,c).project).toBe(c);
    const d=project('next',0);d.source.analysis!.leadEventAnchors!.notes[0].startMs=NaN;expect(recallRepeatedLead(a,d).project).toBe(d);
    const e=project('next',0);a.source.analysis!.leadOwnership!.intervals[0]={startBeat:4,endBeat:8,noteIds:['old-0'],reason:'backing-dominant'};
    expect(recallRepeatedLead(a,e).project).toBe(e);
  });
  it('forgetting carried decisions leaves local decisions and every original note intact',()=>{
    const a=prior(),b=project('b',4),base=structuredClone(b); const item=b.parts[0].notes[0];
    b.source.analysis!.leadOwnership={version:'lead-ownership-1',partId:'game-vocals',intervals:[{reason:'listener-rejected',firstBar:3,lastBar:3,startBeat:item.start,endBeat:item.start+item.duration,noteIds:[item.id]}]};
    const result=recallRepeatedLead(a,b);expect(result.count).toBe(2);expect(eligible(result.project)).toHaveLength(0);
    const kept=withoutRecalledLead(result.project);expect(kept.parts).toEqual(base.parts);expect(eligible(kept)).toEqual(['b-1','b-2']);
    expect(kept.source.analysis!.leadOwnership).toEqual(b.source.analysis!.leadOwnership);
  });
});
