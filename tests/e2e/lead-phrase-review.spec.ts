import { test, expect } from '@playwright/test';
import { createBlankProject } from '../../src/lib/demo';

test('optional phrase cards preserve backend order, isolate Solo, and never substitute missing recordings', async ({ page }) => {
  const source=createBlankProject(); source.source.kind='audio';
  source.parts[0].id='game-vocals';source.parts[0].role='lead';source.parts[0].notes=[{id:'solo-note',midi:65,start:4,duration:2,velocity:.8}];
  source.parts.push({...source.parts[0],id:'band',name:'伴奏',role:'bass',notes:[{id:'bass',midi:43,start:4,duration:2,velocity:.9}]});
  source.source.analysis={transforms:[],leadPhraseReview:{version:'lead-phrases-1',partId:'game-vocals',coverage:{inspectedNotes:0,totalNotes:1},phrases:
    [2,1,4,3].map(i=>({id:'phrase-'+i,startBeat:(i-1)*4,endBeat:i*4,startSeconds:(i-1)*2.4,endSeconds:i*2.4,reasonCodes:['timing'],evidence:['测试疑点，并非判错。']}))}};
  await page.addInitScript(source=>localStorage.setItem('coro.session.v1',JSON.stringify({source,active:'source',savedAt:source.updatedAt})),source);
  await page.goto('/');const open=page.getByRole('button',{name:'主旋律疑句',exact:true});await open.click();
  const dialog=page.getByRole('dialog',{name:'主旋律疑句'});const cards=dialog.locator('article');await expect(cards).toHaveCount(3);
  await expect(cards.first().getByRole('heading')).toHaveText('第 2 小节');await expect(dialog).toContainText('不能用合成音替代录音');
  await expect(cards.first().getByRole('button',{name:'原唱',exact:true})).toBeDisabled();
  await expect(cards.first().getByRole('button',{name:'分离主唱',exact:true})).toBeDisabled();
  await cards.first().getByRole('button',{name:'当前 Solo',exact:true}).click();
  await expect(cards.first().getByRole('button',{name:'停止 · 当前 Solo'})).toBeVisible();
  await cards.first().getByRole('button',{name:'停止 · 当前 Solo'}).click();await dialog.getByRole('button',{name:'回到乐谱'}).click();
  await expect(dialog).toHaveCount(0);await expect(page.getByRole('button',{name:'撤销',exact:true})).toBeDisabled();
});
