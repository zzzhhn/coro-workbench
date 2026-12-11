import {expect,it,vi} from 'vitest';
import {loadAudition,parseAuditionLink} from '../src/lib/auditionLink';
import {createBlankProject} from '../src/lib/demo';
import {assetDigest,createProjectBundle} from '../src/lib/projectBundle';

const link=`?audition=/output/auditions/local.coro&sha256=${'c'.repeat(64)}&doc=source`;
it('opens only a bounded range of a verified source bundle without prescribing a singer',()=>{
  expect(parseAuditionLink(link+'&voices=28-30')?.voiceRange).toEqual([28,30]);
  expect(parseAuditionLink(link)?.voiceRange).toBeUndefined();
  expect(parseAuditionLink('?voices=28-30')).toBeUndefined();
  for(const suffix of ['0-1','1-5','4-3','1-1&voices=2-3','1.2-2','2048-2049','bad'])
    expect(()=>parseAuditionLink(link+'&voices='+suffix)).toThrow();
  expect(()=>parseAuditionLink(link.replace('doc=source','doc=arrangement')+'&voices=1-2')).toThrow();
});

it('opens verified response bytes without making WebKit re-read them as an in-memory File', async()=>{
  const source=createBlankProject(); source.title='Large recording audition';
  const bytes=await createProjectBundle({source,active:'source',savedAt:source.updatedAt},false);
  const sha256=await assetDigest(bytes), request={filename:'local.coro',sha256,document:'source' as const};
  const fetch=vi.fn(async()=>new Response(Uint8Array.from(bytes)));
  vi.stubGlobal('fetch',fetch);
  const reread=vi.spyOn(Blob.prototype,'arrayBuffer').mockRejectedValue(new DOMException('The I/O read operation failed.','NotReadableError'));
  try {
    const loaded=await loadAudition(request,new AbortController().signal);
    expect(loaded.workspace.source.title).toBe(source.title);loaded.release();expect(reread).not.toHaveBeenCalled();
    await expect(loadAudition({...request,sha256:'0'.repeat(64)},new AbortController().signal)).rejects.toThrow(/SHA/);
  } finally {reread.mockRestore();vi.unstubAllGlobals();}
});
