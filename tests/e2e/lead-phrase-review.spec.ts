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

test('a listener can withhold a source passage without deleting notes; a regenerated Solo cannot sing it', async ({page})=>{
  const source=createBlankProject();source.source.kind='audio';source.source.analysis={transforms:[]};
  const part=source.parts[0];part.id='game-vocals';part.role='lead';part.roleSource='model';
  part.notes=Array.from({length:16},(_,i)=>({id:'model-'+i,midi:60+i%5,start:i*2,duration:1,origin:'transcribed',velocity:.8}));
  source.chords=[{start:0,duration:32,symbol:'C',pitches:[48,52,55]}];
  await page.addInitScript(source=>localStorage.setItem('coro.session.v1',JSON.stringify({source,active:'source',savedAt:source.updatedAt})),source);
  await page.goto('/');await page.getByRole('button',{name:'主旋律疑句',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'主旋律疑句'});await dialog.getByText('这一段跟错了声音？').click();
  await dialog.getByLabel('起始小节').fill('2');await dialog.getByLabel('结束小节').fill('3');
  await dialog.getByRole('button',{name:'不把这些识别音当主唱'}).click();await expect(dialog).toContainText('已标记第 2–3 小节');
  await dialog.getByRole('button',{name:'回到乐谱'}).click();
  await page.getByRole('button',{name:'生成阿卡贝拉',exact:true}).click();const arrange=page.getByRole('dialog',{name:'阿卡贝拉编配'});
  await expect(arrange).toContainText('听者已否决 4 个音');await arrange.getByRole('checkbox',{name:/我已核对主旋律/}).check();
  await arrange.getByRole('button',{name:'生成阿卡贝拉谱',exact:true}).click();await expect(arrange).toHaveCount(0);
  const jump=page.getByRole('spinbutton',{name:'跳转小节'});await jump.fill('2');await jump.press('Enter');
  await expect(page.getByRole('note',{name:'主唱未分配提示'})).toContainText('听者否决了原识别声线');
  const {exportedProject}=await import('./workspace-helpers');const draft=await exportedProject(page);
  const solo=draft.parts.find(p=>p.role==='lead')!;expect(solo.notes.filter(n=>n.midi!==null && n.start<12 && n.start+n.duration>4)).toEqual([]);
  await page.getByRole('tab',{name:'原曲总谱'}).click();const original=await exportedProject(page);expect(original.parts[0].notes).toEqual(part.notes);
});
