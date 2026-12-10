import {test,expect} from '@playwright/test';
import {createBlankProject} from '../../src/lib/demo';
import {markRejectedLeadRange} from '../../src/lib/leadOwnership';
import {exportedProject} from './workspace-helpers';

test('compares two real recognition lanes on staff and in solo without applying a choice',async({page})=>{
  const p=createBlankProject();p.source.kind='audio';p.tempo=120;p.key='C';p.measures=8;
  p.parts[0].id='game-vocals';p.parts[0].role='lead';p.parts[0].notes=[];
  p.originalAudio={name:'source.wav',url:`/api/audio/${'a'.repeat(32)}/original.wav`,duration:16,tempo:120,offsetSeconds:0};
  const note=(id:string,midi:number,start:number)=>({id,midi,start,duration:1,sourceStartMs:start*500,sourceEndMs:(start+1)*500});
  p.source.analysis={transforms:[],branchScoreReview:{version:'vocal-branch-scores-1',status:'ready',uploadSha256:'f'.repeat(64),
    durationSeconds:16,key:'C',bpm:120,offsetSeconds:0,timeSignature:[4,4],lead:[note('l1',69,4),note('l2',71,5)],backing:[note('b1',57,4)]}};
  await page.addInitScript(src=>localStorage.setItem('coro.session.v1',JSON.stringify({source:src,active:'source',savedAt:src.updatedAt})),p);
  await page.goto('/');await page.getByRole('button',{name:'主旋律疑句',exact:true}).click();
  await page.getByRole('button',{name:'按小节对照两条分轨谱'}).click();
  await page.getByLabel('看谱结束小节').fill('2');await page.getByLabel('看谱起始小节').fill('2');
  const group=page.getByRole('region',{name:'两条分轨的五线谱'}),lines=group.locator('figure');
  await expect(lines).toHaveCount(2);await expect(lines.nth(0).locator('svg .abcjs-note')).toHaveCount(2);
  await expect(lines.nth(1).locator('svg .abcjs-note')).toHaveCount(1);
  const one=group.getByRole('button',{name:'听主唱分轨唱谱'}), two=group.getByRole('button',{name:'听伴唱分轨唱谱'});
  await one.click();await expect(one).toHaveAttribute('aria-pressed','true');await two.click();
  await expect(two).toHaveAttribute('aria-pressed','true');await expect(one).toHaveAttribute('aria-pressed','false');
  await page.getByLabel('看谱结束小节').fill('3');await page.getByLabel('看谱起始小节').fill('3');
  await expect(lines.nth(0).locator('svg .abcjs-note')).toHaveCount(0);await expect(one).toBeDisabled();await expect(two).toBeDisabled();
  await page.getByRole('button',{name:'回到乐谱'}).click();await expect(page.getByRole('button',{name:'撤销',exact:true})).toBeDisabled();
});

test('a deliberate second click routes only the heard phrase on the next generation, and reopens without changing the source staff',async({page})=>{
  const p=createBlankProject();p.key='C';p.tempo=120;p.measures=8;p.source.kind='audio';
  p.parts[0].id='game-vocals';p.parts[0].role='lead';p.parts[0].notes=Array.from({length:8},(_,i)=>({id:`src-${i}`,midi:63,start:i*4,duration:1,velocity:.7,origin:'transcribed'}));
  p.chords=[{start:0,duration:32,symbol:'C',pitches:[48,52,55]}];
  p.originalAudio={name:'r.wav',url:`/api/audio/${'a'.repeat(32)}/original.wav`,duration:16,tempo:120,offsetSeconds:0};
  const note=(id:string,midi:number,start:number)=>({id,midi,start,duration:1,sourceStartMs:start*500,sourceEndMs:(start+1)*500});
  p.source.analysis={transforms:[],branchScoreReview:{version:'vocal-branch-scores-1',status:'ready',uploadSha256:'a'.repeat(64),key:'C',bpm:120,offsetSeconds:0,timeSignature:[4,4],durationSeconds:16,lead:[note('l',65,4)],backing:[note('b',61,5)]}};
  const source=markRejectedLeadRange(p,2,2);
  await page.addInitScript(input=>{if(!localStorage.getItem('coro.session.v1'))localStorage.setItem('coro.session.v1',JSON.stringify({source:input,active:'source',savedAt:input.updatedAt}));},source);
  await page.goto('/');await page.getByRole('button',{name:'主旋律疑句',exact:true}).click();const dialog=page.getByRole('dialog',{name:'主旋律疑句'});
  await dialog.getByRole('button',{name:'按小节对照两条分轨谱'}).click();await dialog.getByLabel('看谱结束小节').fill('2');await dialog.getByLabel('看谱起始小节').fill('2');
  await dialog.getByRole('button',{name:'选用伴唱分轨这句…'}).click();await dialog.getByRole('button',{name:'先不采用'}).click();await expect(dialog.getByLabel('已选的局部主线')).toHaveCount(0);
  await dialog.getByRole('button',{name:'选用伴唱分轨这句…'}).click();await dialog.getByRole('button',{name:'确认用于下次 Solo'}).click();
  await expect(dialog.getByLabel('已选的局部主线')).toContainText('2–2 小节 · 已选伴唱分轨');await dialog.getByRole('button',{name:'回到乐谱'}).click();
  const saved=await exportedProject(page);expect(saved.parts[0].notes).toEqual(p.parts[0].notes);expect(saved.source.analysis?.confirmedBranchPhrases?.phrases).toHaveLength(1);
  await page.getByRole('button',{name:'主旋律疑句',exact:true}).click();await dialog.getByRole('button',{name:'下一步：打开编配设置'}).click();const arrange=page.getByRole('dialog',{name:'阿卡贝拉编配'});
  await expect(arrange).toContainText('听者已选伴唱分轨的 1 个音');await arrange.getByRole('checkbox',{name:/我已核对主旋律/}).check();await arrange.getByRole('button',{name:'生成阿卡贝拉谱',exact:true}).click();await expect(arrange).toHaveCount(0);
  const draft=await exportedProject(page);expect(draft.parts.find(t=>t.role==='lead')!.notes.filter(n=>n.midi!==null && n.start<8&&n.start+n.duration>4).map(n=>[n.start,n.duration,n.midi])).toEqual([[5,1,61]]);
  await page.getByRole('tab',{name:'原曲总谱'}).click();await page.getByRole('button',{name:'主旋律疑句',exact:true}).click();await dialog.getByRole('button',{name:'移除这句选择'}).click();await expect(dialog.getByLabel('已选的局部主线')).toHaveCount(0);
  await dialog.getByRole('button',{name:'回到乐谱'}).click();const after=await exportedProject(page);expect(after.source.analysis?.leadOwnership).toEqual(source.source.analysis?.leadOwnership);expect(after.source.analysis?.confirmedBranchPhrases).toBeUndefined();
});
