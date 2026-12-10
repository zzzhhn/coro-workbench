import {test,expect} from '@playwright/test';
import {createBlankProject} from '../../src/lib/demo';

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
