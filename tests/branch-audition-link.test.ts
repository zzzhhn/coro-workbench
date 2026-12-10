import {expect,it} from 'vitest';
import {parseAuditionLink} from '../src/lib/auditionLink';

const link=`?audition=/output/auditions/local.coro&sha256=${'c'.repeat(64)}&doc=source`;
it('opens only a bounded range of a verified source bundle without prescribing a singer',()=>{
  expect(parseAuditionLink(link+'&voices=28-30')?.voiceRange).toEqual([28,30]);
  expect(parseAuditionLink(link)?.voiceRange).toBeUndefined();
  expect(parseAuditionLink('?voices=28-30')).toBeUndefined();
  for(const suffix of ['0-1','1-5','4-3','1-1&voices=2-3','1.2-2','2048-2049','bad'])
    expect(()=>parseAuditionLink(link+'&voices='+suffix)).toThrow();
  expect(()=>parseAuditionLink(link.replace('doc=source','doc=arrangement')+'&voices=1-2')).toThrow();
});
