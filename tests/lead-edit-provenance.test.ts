import { describe, expect, it } from 'vitest';
import { createBlankProject } from '../src/lib/demo';
import { insertNote, modifyNote } from '../src/lib/editor';
import { commitLyric } from '../src/lib/noteInput';
import { leadNotesForPolicy, markRejectedLeadRange } from '../src/lib/leadOwnership';
import { recallRepeatedLead } from '../src/lib/repeatedLeadFeedback';
import { applyPartLyrics, reinterpretBeatUnit, setPartStaffLayout } from '../src/lib/scoreTools';
import { validateProject } from '../src/lib/music';
import type { NoteEvent, ScoreProject } from '../src/lib/types';

const partId='game-vocals', selection={partId,noteId:'recorded'};
function fixture(): ScoreProject {
  const p=createBlankProject();p.source.kind='audio';p.tempo=100;
  const part=p.parts[0];part.id=partId;part.role='lead';part.notes=[
    {id:'recorded',start:4,duration:1,midi:60,velocity:.7,origin:'transcribed'},
    {id:'accepted',start:8,duration:1,midi:62,velocity:.7,origin:'transcribed'},
  ];
  p.source.analysis={transforms:[],leadEventAnchors:{version:'lead-event-anchors-1',partId,uploadSha256:'c'.repeat(64),
    notes:part.notes.map(v=>({noteId:v.id,midi:v.midi!,startMs:v.start*600,endMs:(v.start+v.duration)*600}))}};
  return p;
}
const edits: [string, (p:ScoreProject)=>ScoreProject][]=[
  ['lyric',p=>modifyNote(p,selection,{lyric:'ah'})],
  ['lyric keyboard entry',p=>commitLyric(p,selection,'ah').project],
  ['dynamic',p=>modifyNote(p,selection,{dynamic:'mf'})],
  ['note velocity',p=>modifyNote(p,selection,{velocity:.5})],
  ['same pitch',p=>modifyNote(p,selection,{midi:60,lyric:'oh'})],
  ['batch lyrics',p=>applyPartLyrics(p,partId,2,2,'ha').project],
  ['staff layout',p=>setPartStaffLayout(p,partId,'treble').project],
  ['physical clock preserved',p=>reinterpretBeatUnit(p,2).project],
];

describe('editing notation is not a positive lead decision',()=>{
  it.each(edits)('preserves the rejection across %s, JSON and an identical re-upload',(_,edit)=>{
    const p=fixture(), held=markRejectedLeadRange(p,2,2), unchanged=structuredClone(held);
    const next:ScoreProject=JSON.parse(JSON.stringify(edit(held)));
    expect(validateProject(next)).toEqual([]);
    expect(next.parts[0].notes[0].origin).toBe('manual');
    for(const policy of ['omit-unverified','include-unverified'] as const)
      expect(leadNotesForPolicy(next,partId,policy).map(n=>n.id)).toEqual(['accepted']);
    const recall=recallRepeatedLead(next,fixture());
    expect(recall.count).toBe(1);expect(recall.reviewCount).toBe(0);
    expect(leadNotesForPolicy(recall.project,partId,'include-unverified').map(n=>n.id)).toEqual(['accepted']);
    expect(held).toEqual(unchanged);
  });

  it('can still reject a recognized event after editing its words, without rejecting a newly written one',()=>{
    const lyric=modifyNote(fixture(),selection,{lyric:'text'});
    const {project,selection:added}=insertNote(lyric,partId,5,1,60);
    const held=markRejectedLeadRange(project,2,2);
    expect(leadNotesForPolicy(held,partId,'include-unverified').map(n=>n.id)).toEqual([added.noteId,'accepted']);
  });

  it.each([{midi:61},{duration:1.5},{start:4.5}] as Partial<NoteEvent>[])(
    'does not mistake a real melodic repair for a cosmetic edit: %o',patch=>{
      const old=markRejectedLeadRange(fixture(),2,2);
      const corrected=modifyNote(modifyNote(old,selection,{lyric:'one'}),selection,patch);
      const annotated=modifyNote(corrected,selection,{dynamic:'f'});
      expect(leadNotesForPolicy(annotated,partId).map(n=>n.id)).toEqual(['recorded','accepted']);
      expect(recallRepeatedLead(annotated,fixture()).count).toBe(0);
    });

  it('does not infer machine identity for a legacy manual correction',()=>{
    const p=markRejectedLeadRange(fixture(),2,2);p.parts[0].notes[0].origin='manual';
    const after=modifyNote(p,selection,{lyric:'manual'});
    expect(leadNotesForPolicy(after,partId).map(n=>n.id)).toContain('recorded');
    expect(recallRepeatedLead(after,fixture()).count).toBe(0);
  });

  it('does not treat an inherited snapshot as the identity of a copied or changed event',()=>{
    const p=modifyNote(markRejectedLeadRange(fixture(),2,2),selection,{lyric:'one'});
    const note=p.parts[0].notes[0];
    p.parts[0].notes.push({...note,id:'copy',start:12});
    expect(leadNotesForPolicy(p,partId).map(n=>n.id)).toEqual(['accepted','copy']);
    note.midi=63;
    expect(leadNotesForPolicy(p,partId).map(n=>n.id)).toEqual(['recorded','accepted','copy']);
    note.retainedLeadEvent!.duration=0;
    expect(validateProject(p)).toContain('识别音符的编辑来源无效。');
  });
});
