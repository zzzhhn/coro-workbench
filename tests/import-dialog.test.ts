import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import ImportDialog from '../src/components/ImportDialog';
import { analyzeAudio } from '../src/lib/api';

test('the additional local separator is requested only on explicit opt-in',async()=>{
  const bodies:FormData[]=[];
  vi.stubGlobal('fetch',async (_:string,init:RequestInit)=>{bodies.push(init.body as FormData);return new Response('{}')});
  try {
    const file=new File(['test'],'song.wav'), options={mode:'multi' as const,decoder:'game' as const,maxSeconds:75};
    await analyzeAudio(file,options);await analyzeAudio(file,{...options,vocalCrosscheck:true});
    expect(bodies.map(f=>f.get('vocal_crosscheck'))).toEqual([null,'true']);
  } finally {vi.unstubAllGlobals()}
});

test('opening import prompts for a file before presenting recognition settings', () => {
  const html = renderToStaticMarkup(createElement(ImportDialog, {
    onClose() {},
    onDemo() {},
    async onImport() { return true; },
    async onWorkspace() { return true; },
  }));

  expect(html).toContain('选择音乐文件');
  expect(html).toContain('把音乐拖到这里，或点击选择');
  expect(html).not.toContain('转谱设置');
  expect(html).not.toContain('识谱引擎');
  expect(html).not.toContain('开始转谱');
});

test('multi upload transmits GAME selection and optional timed lyrics unchanged', async () => {
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ id: 'new-job', status: 'queued' })));
  vi.stubGlobal('fetch', fetcher);
  try {
    await analyzeAudio(new File(['audio'], 'new-song.wav'), {
      mode: 'multi', maxSeconds: 600, decoder: 'game', quality: 'auto', lyricsLrc: '[00:02.00]你好',
    });
    const body = (fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].body as FormData;
    expect(body.get('decoder')).toBe('game');
    expect(body.get('lyrics_lrc')).toBe('[00:02.00]你好');
    expect(body.get('mode')).toBe('multi');
  } finally {
    vi.unstubAllGlobals();
  }
});

test('score recognition sends the chosen OMR engine, defaulting to auto', async () => {
  const { recognizeScore } = await import('../src/lib/api');
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ id: 'omr-job', status: 'queued' })));
  vi.stubGlobal('fetch', fetcher);
  try {
    await recognizeScore(new File(['%PDF-1.4'], 'score.pdf'), { firstPage: 1, readText: false });
    await recognizeScore(new File(['%PDF-1.4'], 'score.pdf'), { firstPage: 2, lastPage: 3, readText: true, engine: 'audiveris' });
    const bodies = fetcher.mock.calls.map((call) => (call as unknown as [string, RequestInit])[1].body as FormData);
    expect(bodies[0].get('engine')).toBe('auto');
    expect(bodies[0].get('text_layer')).toBe('true');
    expect(bodies[1].get('engine')).toBe('audiveris');
    expect(bodies[1].get('read_text')).toBe('true');
  } finally {
    vi.unstubAllGlobals();
  }
});
