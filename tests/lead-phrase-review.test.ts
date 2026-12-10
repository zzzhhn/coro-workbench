import { describe, it, expect, vi } from 'vitest';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { saveLocalAudio, getLocalAudio } from '../src/lib/storage';
import { createBlankProject } from '../src/lib/demo';
import { isolatedLeadAudioUrl, leadPhraseReviewOf, recordingBeatRange, selectLeadPhraseCards } from '../src/lib/leadPhraseReview';
import { validateProject } from '../src/lib/music';

function sourceFixture(){
  const p=createBlankProject(); p.parts[0].id='game-vocals';p.tempo=120;
  p.originalAudio={url:'/api/audio/'+'b'.repeat(32)+'/original.wav',name:'fixture',tempo:120,offsetSeconds:-2,duration:30};
  p.source.analysis={transforms:[],leadPhraseReview:{version:'lead-phrases-1',partId:'game-vocals',coverage:{inspectedNotes:5,totalNotes:6},phrases:
    [3,2,5,4].map(i=>({id:'p'+i,startBeat:i*4,endBeat:(i+1)*4,startSeconds:i*2-2,endSeconds:i*2,reasonCodes:['octave'],evidence:['核对音区。']}))}};
  return p;
}
describe('lead phrase review is bounded, optional and recording-aligned',()=>{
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
