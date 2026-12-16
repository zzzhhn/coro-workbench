import { test, expect } from '@playwright/test';
import { createBlankProject } from '../../src/lib/demo';
import { exportedProject } from './workspace-helpers';

test('two recognized attacks can be explicitly respelled and restored without silently applying a suggestion',async({page})=>{
  const p=createBlankProject();p.source.kind='audio';p.source.analysis={transforms:[]};p.measures=4;p.tempo=120;p.key='C';
  p.parts[0].role='lead';p.parts[0].id='game-vocals';p.parts[0].notes=[
    {id:'a',midi:69,start:0,duration:1,velocity:.7,origin:'transcribed'},
    {id:'p',midi:72,start:1,duration:.25,velocity:.7,origin:'transcribed'},
    {id:'q',midi:70,start:1.25,duration:.75,velocity:.7,origin:'transcribed'},
    {id:'z',midi:69,start:2,duration:1,velocity:.7,origin:'transcribed'}];
  await page.addInitScript(s=>{if(!localStorage.getItem('coro.session.v1'))localStorage.setItem('coro.session.v1',JSON.stringify({source:s,active:'source',savedAt:s.updatedAt}));},p);
  await page.goto('/');const head=(n:string)=>page.locator(`.notation [data-note-id="${n}"] .abcjs-notehead`).first();
  const wheel=page.getByRole('group',{name:'音符快捷轮盘',exact:true});
  async function choose(n:string,label:string){await head(n).click();await wheel.getByRole('button',{name:'装饰音',exact:true}).click();await wheel.getByRole('button',{name:label,exact:true}).click();}
  await choose('p','校订为倚音');const modal=page.getByRole('dialog',{name:'把识别出的前音校订为倚音？'});
  await modal.getByRole('button',{name:'保持原样'}).click();await expect(page.locator('.notation .coro-grace-head')).toHaveCount(0);
  await choose('p','校订为倚音');await modal.getByRole('button',{name:'确认写成倚音'}).click();
  await expect(page.locator('.notation .coro-grace-head')).toHaveCount(1);const chosen=await exportedProject(page);
  expect(chosen.parts[0].notes.find(n=>n.id==='q')).toMatchObject({start:1.25,duration:.75,graceBefore:[{midi:72,stealPrevious:20,slash:true}]});
  await choose('q','还原为两音');await page.getByRole('dialog',{name:'还原为两个普通音？'}).getByRole('button',{name:'确认还原两音'}).click();
  await expect(page.locator('.notation .coro-grace-head')).toHaveCount(0);const restored=await exportedProject(page);expect(restored.parts[0].notes).toEqual(p.parts[0].notes);
});
