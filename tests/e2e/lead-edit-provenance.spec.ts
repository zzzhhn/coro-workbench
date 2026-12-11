import { expect, test } from '@playwright/test';
import { createBlankProject } from '../../src/lib/demo';
import { markRejectedLeadRange } from '../../src/lib/leadOwnership';
import { exportedProject } from './workspace-helpers';

test('editing the words on a rejected vocal does not silently return it to Solo', async ({page})=>{
  const seed=createBlankProject();seed.source.kind='audio';
  const part=seed.parts[0];part.id='game-vocals';part.role='lead';part.roleSource='model';
  part.notes=Array.from({length:16},(_,i)=>({id:`ev-${i}`,start:i*2,duration:1,midi:60+i%5,velocity:.8,origin:'transcribed'}));
  seed.chords=[{start:0,duration:32,symbol:'C',pitches:[48,52,55]}];
  const source=markRejectedLeadRange(seed,2,2);
  await page.addInitScript(p=>localStorage.setItem('coro.session.v1',JSON.stringify({source:p,active:'source',savedAt:p.updatedAt})),source);
  await page.goto('/');
  await page.locator('.notation [data-note-id="ev-2"] .abcjs-notehead').first().click();
  await page.keyboard.press('Escape');await page.keyboard.press('l');
  const lyric=page.getByRole('textbox',{name:'音符歌词'});
  await expect(lyric).toBeVisible();await lyric.fill('do');await lyric.evaluate(input=>input.blur());
  await expect(page.getByText('记谱已编辑，音高与起止仍来自识别')).toBeVisible();
  await page.getByRole('button',{name:'生成阿卡贝拉',exact:true}).click();
  const arrange=page.getByRole('dialog',{name:'阿卡贝拉编配'});
  await expect(arrange).toContainText('听者已否决 2 个音');
  await arrange.getByRole('checkbox',{name:/我已核对主旋律/}).check();
  await arrange.getByRole('button',{name:'生成阿卡贝拉谱',exact:true}).click();await expect(arrange).toHaveCount(0);
  const draft=await exportedProject(page),solo=draft.parts.find(p=>p.role==='lead')!;
  expect(solo.notes.filter(n=>n.midi!==null && n.start<8 && n.start+n.duration>4)).toEqual([]);
  await page.getByRole('tab',{name:'原曲总谱',exact:true}).click();
  const saved=await exportedProject(page);
  expect(saved.parts[0].notes.find(n=>n.id==='ev-2')).toMatchObject({lyric:'do',origin:'manual',retainedLeadEvent:{id:'ev-2',midi:62,start:4,duration:1}});
});
