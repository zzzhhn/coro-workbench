import {expect,test} from '@playwright/test';
import {createBlankProject} from '../../src/lib/demo';
import {markRejectedLeadRange} from '../../src/lib/leadOwnership';
import {duetModelSha} from '../../src/lib/branchScoreReview';
import {exportedProject} from './workspace-helpers';

test('KARA2 and the unsigned pair never share a choice, audio fallback or staff',async({page})=>{
  const p=createBlankProject();p.tempo=120;p.key='C';p.source.kind='audio';p.measures=8;
  const lead=p.parts[0];lead.id='game-vocals';lead.role='lead';
  lead.notes=[0,4,8,12].map((start,i)=>({id:`old-${i}`,start,duration:1,midi:60,origin:'transcribed',velocity:.7}));
  const sha='a'.repeat(64);p.originalAudio={name:'source.wav',url:`/api/audio/${'a'.repeat(32)}/original.wav`,tempo:120,offsetSeconds:0,duration:16};
  p.chords=[{start:0,duration:32,symbol:'C',pitches:[48,52,55]}];
  const n=(id:string,midi:number)=>({id,midi,start:4,duration:1,sourceStartMs:2000,sourceEndMs:2500});
  const clock={uploadSha256:sha,bpm:120,key:'C',timeSignature:[4,4] as [number,number],offsetSeconds:0,durationSeconds:16};
  p.source.analysis={transforms:[],leadEventAnchors:{version:'lead-event-anchors-1',partId:'game-vocals',uploadSha256:sha,notes:[]},
    branchScoreReview:{...clock,version:'vocal-branch-scores-1',status:'ready',lead:[n('l',70)],backing:[n('b',60)]},
    anonymousDuetReview:{...clock,version:'anonymous-duet-review-1',modelSha256:duetModelSha,sourceVocalSha256:'b'.repeat(64),
      originalAudioSha256:'7'.repeat(64),receiptSha256:'c'.repeat(64),notation:'frozen',x:{sha256:'1'.repeat(64),notes:[n('x',62)]},y:{sha256:'2'.repeat(64),notes:[n('y',66)]}}};
  const source=markRejectedLeadRange(p,2,2);
  await page.addInitScript(src=>localStorage.setItem('coro.session.v1',JSON.stringify({source:src,active:'source',savedAt:src.updatedAt})),source);
  await page.goto('/');await page.getByRole('button',{name:'主旋律疑句',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'主旋律疑句'});await dialog.getByRole('button',{name:'按小节对照两条分轨谱'}).click();
  await dialog.getByLabel('看谱起始小节').fill('2');await dialog.getByLabel('看谱结束小节').fill('2');
  await expect(dialog.getByRole('button',{name:'MedleyVox · 研究甲乙'})).toHaveAttribute('aria-pressed','true');
  await expect(dialog.getByRole('button',{name:'听研究乙路录音'})).toBeDisabled();
  await expect(dialog.locator('.branch-scores .abcjs-notehead')).toHaveCount(2);
  await dialog.getByRole('button',{name:'选用研究乙路这句…'}).click();
  await dialog.getByRole('button',{name:'KARA2 · 主伴分支'}).click();
  await expect(dialog.getByRole('button',{name:'确认用于下次 Solo'})).toHaveCount(0);
  await expect(dialog.getByRole('button',{name:'听研究乙路唱谱'})).toHaveCount(0);
  await expect(dialog.getByRole('button',{name:'听伴唱分轨唱谱'})).toBeVisible();
  await dialog.getByRole('button',{name:'MedleyVox · 研究甲乙'}).click();
  await dialog.getByRole('button',{name:'选用研究乙路这句…'}).click();await dialog.getByRole('button',{name:'确认用于下次 Solo'}).click();
  await dialog.getByRole('button',{name:'下一步：打开编配设置'}).click();
  const arrange=page.getByRole('dialog',{name:'阿卡贝拉编配'});await expect(arrange).toContainText('听者已选研究乙路的 1 个音');
  await arrange.getByRole('checkbox',{name:/我已核对主旋律/}).check();await arrange.getByRole('button',{name:'生成阿卡贝拉谱',exact:true}).click();await expect(arrange).toHaveCount(0);
  const fresh=await exportedProject(page);expect(fresh.parts.find(s=>s.role==='lead')!.notes.filter(v=>v.start===4).map(v=>v.midi)).toEqual([66]);
  await page.getByRole('tab',{name:'原曲总谱',exact:true}).click();const kept=await exportedProject(page);
  expect(kept.parts).toEqual(source.parts);expect(kept.source.analysis!.leadOwnership).toEqual(source.source.analysis!.leadOwnership);
});
