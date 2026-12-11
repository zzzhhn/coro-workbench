import { describe, it, expect, vi } from 'vitest';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { saveLocalAudio, getLocalAudio } from '../src/lib/storage';
import { createBlankProject } from '../src/lib/demo';
import { isolatedLeadAudioUrl, isolatedBackingAudioUrl, selectedListeningRange, leadPhraseReviewOf, recordingBeatRange, selectLeadPhraseCards, separatorConflictOf, separatorConflictClips } from '../src/lib/leadPhraseReview';
import { validateProject } from '../src/lib/music';

function sourceFixture(){
  const p=createBlankProject(); p.parts[0].id='game-vocals';p.tempo=120;
  p.originalAudio={url:'/api/audio/'+'b'.repeat(32)+'/original.wav',name:'fixture',tempo:120,offsetSeconds:-2,duration:30};
  p.source.analysis={transforms:[],leadPhraseReview:{version:'lead-phrases-1',partId:'game-vocals',coverage:{inspectedNotes:5,totalNotes:6},phrases:
    [3,2,5,4].map(i=>({id:'p'+i,startBeat:i*4,endBeat:(i+1)*4,startSeconds:i*2-2,endSeconds:i*2,reasonCodes:['octave'],evidence:['核对音区。']}))}};
  return p;
}
describe('lead phrase review is bounded, optional and recording-aligned',()=>{
  it('keeps separator disagreement on the original recording clock and distinguishes unchecked, failed and empty',()=>{
    const p=sourceFixture();p.source.kind='audio';p.tempo=90;
    expect(separatorConflictOf(p)).toBeUndefined();
    p.source.analysis!.separatorConflictReview={version:'separator-conflict-1',status:'failed'};
    expect(separatorConflictOf(p)?.status).toBe('failed');
    const data={version:'separator-conflict-1' as const,status:'checked' as const,durationSeconds:30,windows:6,
      covered:[[3,23]] as [number,number][],intervals:[[4,6]] as [number,number][]};
    p.source.analysis!.separatorConflictReview=data;
    expect(separatorConflictClips(p)[0]).toMatchObject({startBeat:12,endBeat:16,startBar:4,endBar:4});
    data.intervals=[[22,24]];expect(separatorConflictOf(p)).toBeUndefined();
    data.intervals=[];expect(separatorConflictOf(p)?.status).toBe('checked');expect(separatorConflictClips(p)).toEqual([]);
  });
  it('can audition an unflagged selection on the recording clock without inventing audio outside it',()=>{
    const p=sourceFixture(); p.measures=32;
    expect(selectedListeningRange(p, 6, 7)).toMatchObject({startBeat:20,endBeat:28,startSeconds:8,endSeconds:12});
    expect(selectedListeningRange(p, 1, 1)).toBeUndefined(); // entirely before recorded time zero
    expect(selectedListeningRange(p, 16, 18)).toMatchObject({startBeat:60,endBeat:64,startSeconds:28,endSeconds:30});
    for (const [a,b] of [[17,18],[5,4],[0,1],[1.5,2],[1,33]]) expect(selectedListeningRange(p,a,b)).toBeUndefined();
    delete p.originalAudio;
    expect(selectedListeningRange(p,1,1)).toMatchObject({startBeat:0,endBeat:4}); // still auditionable as written Solo
    p.source.analysis!.rhythm={bpm:120,offsetSeconds:-3} as NonNullable<NonNullable<typeof p.source.analysis>['rhythm']>;
    expect(selectedListeningRange(p,1,1)).toMatchObject({startBeat:0,endBeat:4,startSeconds:0,endSeconds:2});
    expect(recordingBeatRange(p,{startBeat:4,endBeat:8,startSeconds:2,endSeconds:4}).startBeat).toBe(4);
  });
  it('does not turn a lead, a total vocal stem or an unrelated URL into the backing branch',()=>{
    const p=sourceFixture(),base='/api/audio/'+'b'.repeat(32)+'/';
    const analysis=p.source.analysis!; analysis.quality={leadAudioUrl:base+'stem-lead.wav'};
    const backing={...p.parts[0],id:'harmony-backing',role:'harmony' as const,stemUrl:base+'stem-backing.wav'};
    p.parts.push(backing); expect(isolatedBackingAudioUrl(p)).toBe(backing.stemUrl);
    backing.stemUrl=base+'stem-vocals.wav'; expect(isolatedBackingAudioUrl(p)).toBeUndefined();
    backing.stemUrl='local:bundle-example'; expect(isolatedBackingAudioUrl(p)).toBe(backing.stemUrl);
    analysis.quality.backingAudioUrl=analysis.quality.leadAudioUrl; expect(isolatedBackingAudioUrl(p)).toBeUndefined();
    analysis.quality.backingAudioUrl='https://example.com/backing.wav'; expect(isolatedBackingAudioUrl(p)).toBeUndefined();
    analysis.quality.backingAudioUrl='local:bundle-distinct'; expect(isolatedBackingAudioUrl(p)).toBe('local:bundle-distinct');
    analysis.quality.backingAudioUrl=p.parts[0].stemUrl='blob:total-voice'; expect(isolatedBackingAudioUrl(p)).toBeUndefined();
  });
  it('preserves acoustic priority and converts absolute recording seconds only once',()=>{
    const p=sourceFixture(),cards=selectLeadPhraseCards(p);expect(cards.map(c=>c.id)).toEqual(['p3','p2','p5']);
    expect(recordingBeatRange(p,cards[0])).toEqual({startBeat:12,endBeat:16,startSeconds:4,endSeconds:6});
    p.parts[0].stemUrl='/api/audio/'+'b'.repeat(32)+'/stem-vocals.wav';expect(isolatedLeadAudioUrl(p)).toBeUndefined();
  });
  it('does not let a stale phrase or deleted lead block an edited score',()=>{
    const p=sourceFixture();p.measures=2;expect(leadPhraseReviewOf(p)).toBeUndefined();expect(validateProject(p)).toEqual([]);
    p.measures=8;p.parts[0].id='other';expect(leadPhraseReviewOf(p)).toBeUndefined();
  });
  it('preserves old Blob assets and byte-for-byte audio when WebKit rejects native Blob storage',async()=>{
    vi.stubGlobal('indexedDB',new IDBFactory());
    const blob=new Blob([Uint8Array.of(0,3,77,255)],{type:'audio/mp4'});
    const put=IDBObjectStore.prototype.put;
    try {
      await saveLocalAudio('legacy',blob);
      vi.spyOn(IDBObjectStore.prototype,'put').mockImplementation(function(this: IDBObjectStore,value,key){
        if (value instanceof Blob) throw new DOMException('Error preparing Blob/File data to be stored in object store','UnknownError');
        return put.call(this,value,key);
      });
      await saveLocalAudio('phrase',blob);
      for(const id of ['legacy','phrase']){const result=await getLocalAudio(id);expect(result?.type).toBe(blob.type);
        expect(new Uint8Array(await result!.arrayBuffer())).toEqual(Uint8Array.of(0,3,77,255));}
    } finally { vi.restoreAllMocks();vi.unstubAllGlobals(); }
  });
});
