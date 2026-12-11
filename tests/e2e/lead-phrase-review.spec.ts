import { test, expect } from '@playwright/test';
import { createBlankProject } from '../../src/lib/demo';
import { markRejectedLeadRange } from '../../src/lib/leadOwnership';
import { exportedProject } from './workspace-helpers';

test('parking a whole take preserves its staff and individual rejections and prevents automatic Solo generation', async ({page})=>{
  const p=createBlankProject();p.source.kind='audio';p.measures=8;p.tempo=120;
  const part=p.parts[0];part.id='game-vocals';part.role='lead';part.roleSource='model';
  part.notes=[0,4,8].map((start,i)=>({id:`s${i}`,start,duration:1,midi:64+i,velocity:.7,origin:'transcribed'}));
  p.originalAudio={name:'dry',url:'/api/audio/'+'a'.repeat(32)+'/original.wav',duration:16,offsetSeconds:0,tempo:120};
  p.chords=[{start:0,duration:32,symbol:'C',pitches:[48,52,55]}];const original=markRejectedLeadRange(p,2,2);
  await page.addInitScript(value=>{if(!localStorage.getItem('coro.session.v1')) localStorage.setItem('coro.session.v1',JSON.stringify({source:value,active:'source',savedAt:value.updatedAt}));},original);
  await page.goto('/');const open=page.getByRole('button',{name:'主旋律疑句',exact:true});await open.click();
  await page.getByRole('button',{name:'停用这版自动主线',exact:true}).click();
  await expect(page.getByRole('region',{name:'整条主线的排练状态'})).toContainText('这版自动主线已停用');
  await page.getByRole('button',{name:'回到乐谱'}).click();await page.getByRole('button',{name:'生成阿卡贝拉',exact:true}).click();
  const arrange=page.getByRole('dialog',{name:'阿卡贝拉编配'});await expect(arrange).toContainText('这版自动主线已整轨停用');
  await expect(arrange.getByRole('button',{name:'生成阿卡贝拉谱',exact:true})).toBeDisabled();await page.keyboard.press('Escape');
  const saved=await exportedProject(page);expect(saved.parts).toEqual(original.parts);
  expect(saved.source.analysis?.leadOwnership?.intervals.map(i=>i.reason)).toEqual(['listener-rejected','listener-track-held']);
  await open.click();await page.getByRole('button',{name:'恢复这版自动主线',exact:true}).click();await page.getByRole('button',{name:'回到乐谱'}).click();
  expect((await exportedProject(page)).source.analysis?.leadOwnership).toEqual(original.source.analysis!.leadOwnership);
});

test('a separator disagreement has a playable time range even without a ranked card and never auto-rejects the score',async({page})=>{
  const s=createBlankProject();s.source.kind='audio';s.measures=32;s.parts[0].id='game-vocals';s.parts[0].role='lead';s.tempo=120;
  s.parts[0].notes=[{id:'a',midi:64,start:20,duration:2,velocity:.8,origin:'transcribed'}];
  s.originalAudio={name:'input',url:'/api/audio/'+'b'.repeat(32)+'/original.wav',duration:60,offsetSeconds:-2,tempo:120};
  s.source.analysis={transforms:[],separatorConflictReview:{version:'separator-conflict-1',status:'checked',windows:20,durationSeconds:60,covered:[[3,53]],intervals:[[8,9],[16,17],[24,25],[32,33]]}};
  await page.addInitScript(p=>localStorage.setItem('coro.session.v1',JSON.stringify({source:p,active:'source',savedAt:p.updatedAt})),s);
  await page.goto('/');await page.getByRole('button',{name:'主旋律疑句',exact:true}).click();
  const panel=page.getByRole('region',{name:'两种分离器交叉核对'});await expect(panel).toContainText('50.0 秒');
  const first=panel.locator('.crosscheck-phrase').first();await expect(first).toContainText('第 6 小节');
  await expect(panel.locator('.crosscheck-phrase')).toHaveCount(3);await panel.getByText('显示其余交叉分歧').click();await expect(panel.locator('.crosscheck-phrase')).toHaveCount(4);
  await first.getByRole('button',{name:'当前 Solo',exact:true}).click();await expect(first.getByRole('button',{name:'停止 · 当前 Solo'})).toBeVisible();
  await page.getByRole('button',{name:'回到乐谱'}).click();await expect(page.getByRole('button',{name:'撤销',exact:true})).toBeDisabled();
});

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
  await expect(cards.first().getByRole('button',{name:'分离伴唱',exact:true})).toBeDisabled();
  await cards.first().getByRole('button',{name:'当前 Solo',exact:true}).click();
  await expect(cards.first().getByRole('button',{name:'停止 · 当前 Solo'})).toBeVisible();
  await cards.first().getByRole('button',{name:'停止 · 当前 Solo'}).click();await dialog.getByRole('button',{name:'回到乐谱'}).click();
  await expect(dialog).toHaveCount(0);await expect(page.getByRole('button',{name:'撤销',exact:true})).toBeDisabled();
});

test('a listener can compare both actual stems on the same beat in a range with no flagged phrases', async ({page})=>{
  const source=createBlankProject(),job='b'.repeat(32),base=`/api/audio/${job}/`;
  source.source.kind='audio';source.parts[0].id='game-vocals';source.tempo=120;
  source.originalAudio={url:base+'original.wav',name:'fixture',tempo:120,offsetSeconds:-1,duration:9};
  source.source.analysis={transforms:[],quality:{leadAudioUrl:base+'stem-lead.wav',backingAudioUrl:base+'stem-backing.wav'}};
  const rate=8000, bytes=rate*9*2, wav=Buffer.alloc(44+bytes);
  wav.write('RIFF');wav.writeUInt32LE(bytes+36,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(rate,24);wav.writeUInt32LE(rate*2,28);
  wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(bytes,40);
  for(let i=0;i<bytes/2;i++)wav.writeInt16LE(Math.round(600*Math.sin(i*.17)),44+i*2);
  await page.route('**'+base+'*.wav',route=>route.fulfill({contentType:'audio/wav',body:wav}));
  await page.addInitScript(s=>{
    localStorage.setItem('coro.session.v1',JSON.stringify({source:s,active:'source',savedAt:s.updatedAt}));
    const play=HTMLMediaElement.prototype.play; HTMLMediaElement.prototype.play=function(){
      Object.assign(window,{phraseMedia:this});return play.call(this);
    };
  },source);
  await page.goto('/'); await page.getByRole('button',{name:'主旋律疑句',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'主旋律疑句'}); await expect(dialog).toContainText('当前没有可提示的疑句');
  await dialog.getByText('这一段跟错了声音？').click();
  await dialog.getByLabel('起始小节').fill('3'); await dialog.getByLabel('结束小节').fill('4');
  const group=dialog.getByRole('group',{name:'所选小节试听'});
  const media=()=>page.evaluate(()=>{const m=(window as Window & {phraseMedia?:HTMLMediaElement}).phraseMedia;
    return {src:m?.currentSrc,sec:m?.currentTime??0,paused:m?.paused};});
  await group.getByRole('button',{name:'分离伴唱',exact:true}).click();
  await expect.poll(async()=>(await media()).src).toContain('stem-backing.wav');
  await expect.poll(async()=>(await media()).sec).toBeGreaterThan(3.4);
  const before=(await media()).sec;
  await group.getByRole('button',{name:'分离主唱',exact:true}).click();
  await expect.poll(async()=>(await media()).src).toContain('stem-lead.wav');
  await expect.poll(async()=>(await media()).sec).toBeGreaterThan(before-.15);
  await expect(group.locator('[aria-pressed=true]')).toHaveCount(1);
  await dialog.getByLabel('起始小节').fill('5');await expect.poll(async()=>(await media()).paused).toBe(true);
  await expect(group.getByRole('button',{name:'分离伴唱',exact:true})).toBeDisabled();
  await dialog.getByRole('button',{name:'回到乐谱'}).click();await expect(page.getByRole('button',{name:'撤销',exact:true})).toBeDisabled();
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

test('opening a fresh audio job keeps only the exact rejected line and lets the listener undo its recall', async ({page})=>{
  const old=createBlankProject(),job='d'.repeat(32);old.source.kind='audio';old.parts[0].id='game-vocals';
  old.parts[0].notes=[{id:'old',midi:64,start:4,duration:1,velocity:.8,origin:'transcribed'}];
  old.source.analysis={transforms:[],leadEventAnchors:{version:'lead-event-anchors-1',partId:'game-vocals',uploadSha256:'f'.repeat(64),notes:[{noteId:'old',startMs:2200,endMs:2650,midi:64}]}};
  old.parts[0].notes.push({...old.parts[0].notes[0],id:'old-changed',start:5});
  old.source.analysis!.leadEventAnchors!.notes.push({noteId:'old-changed',startMs:2800,endMs:3200,midi:64});
  const next=structuredClone(old);next.id=job;next.title='同一录音的新转谱';next.parts[0].notes[0].id='fresh';
  next.parts[0].notes[0].start=8;next.source.analysis!.leadEventAnchors!.notes[0].noteId='fresh';
  next.parts[0].notes[1].start=9;next.source.analysis!.leadEventAnchors!.notes[1].endMs=3100;
  const prev=markRejectedLeadRange(old,2,2);
  await page.addInitScript(prev=>localStorage.setItem('coro.session.v1',JSON.stringify({source:prev,active:'source',savedAt:prev.updatedAt})),prev);
  await page.route('**/api/health',route=>route.fulfill({json:{status:'ok',engines:{ffmpeg:true,yourMT3:true,game:true,demucs:true,quality:true}}}));
  await page.route('**/api/analyze',route=>route.fulfill({json:{id:job,status:'queued',progress:0,stage:'queued',message:''}}));
  await page.route('**/api/jobs/'+job,route=>route.fulfill({json:{id:job,status:'complete',progress:100,stage:'complete',message:'',project:next}}));
  await page.goto('/');await page.getByRole('button',{name:'Coro 合声，打开工程库',exact:true}).click();
  await page.getByRole('button',{name:'导入音乐',exact:true}).click();
  await page.getByLabel('选择音乐文件').setInputFiles({name:'renamed.wav',mimeType:'audio/wav',buffer:Buffer.from('RIFF-test')});
  await page.getByRole('button',{name:'开始转谱',exact:true}).click();await expect(page.locator('.paper-heading')).toContainText(next.title);
  await page.getByRole('button',{name:'主旋律疑句',exact:true}).click();const dialog=page.getByRole('dialog',{name:'主旋律疑句'});
  await expect(dialog).toContainText('1 个音与先前否决');await expect(dialog).toContainText('1 个新识别音');
  await dialog.getByRole('button',{name:'取消沿用上次否决'}).click();
  await expect(dialog.getByRole('button',{name:'取消沿用上次否决'})).toHaveCount(0);await dialog.getByRole('button',{name:'回到乐谱'}).click();
  const {exportedProject}=await import('./workspace-helpers');const out=await exportedProject(page);expect(out.parts[0].notes).toEqual(next.parts[0].notes);
  expect(out.source.analysis!.leadOwnership!.intervals).toEqual([]);await page.getByRole('button',{name:'撤销',exact:true}).click();
  await page.getByRole('button',{name:'主旋律疑句',exact:true}).click();await expect(dialog).toContainText('1 个音与先前否决');
});
