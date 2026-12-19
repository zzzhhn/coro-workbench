import abcjs, { type AbcElem } from 'abcjs';
import { expect, it } from 'vitest';
import { lyricReadings, canReadLyrics } from '../src/lib/lyricReadings';
import { fromMusicXml, toAbc, toMusicXml, validateProject } from '../src/lib/music';
import { DEFAULT_LAYOUT } from '../src/lib/layout';
import { createBlankProject } from '../src/lib/demo';
import { modifyNote } from '../src/lib/editor';
import type { NoteEvent } from '../src/lib/types';

const notes = (words: string[]): NoteEvent[] => words.map((lyric, i) => ({
  id: 'n' + i, start: i, duration: 1, velocity: .6, midi: 64 + i % 3, lyric,
}));
function read(words: string[]) {
  const line = notes(words), map = lyricReadings(line);
  return line.map(n => map.get(n.id) ?? '');
}

it('sings through Hangul note boundaries, but never through an actual gap, another lane or English', () => {
  expect(read(['내','맘','이','보','이','지','hey'])).toEqual(['nae','ma','mi','bo','i','ji','']);
  expect(read(['꿈','에','서','알','겠','어'])).toEqual(['kku','me','seo','al','ge','sseo']);
  expect(read(['좋아','같이','찾는','설레','걸어'])).toEqual(['joa','gachi','channeun','seolle','georeo']);
  expect(read(['맘','hey','이'])).toEqual(['mam','','i']);
  const line = notes(['맘','이','맘','이']);
  line[0].duration = .5;
  line[3].voice = '2';
  expect([...lyricReadings(line).values()]).toEqual(['mam','i','mam','i']);
  expect(read(['맘','','이'])).toEqual(['ma','','mi']);
});

it('reads kana, blends, sokuon and long vowels, and leaves unsupported Chinese/kanji to the singer', () => {
  expect(read(['きゃ','コー','ヒー','まっちゃ','しんよう','キット','空耳','君の'])).toEqual(
    ['kya','koo','hii','matcha',"shin'you",'kitto','','']);
  expect(read(['に','っ','ぽ','ん'])).toEqual(['ni','p','po','n']);
});

it('keeps the two rows aligned across rests, system breaks and melisma and never writes the pronunciation into lyric 1', () => {
  const p = createBlankProject();
  p.measures = 3;
  p.parts[0].notes = notes(['hey','내','b','맘','이','','君','Love','my','line']);
  const part = p.parts[0];
  part.notes[2].midi = null;
  part.notes[6].lyricReading = 'kimi';
  const snapshot = structuredClone(p);
  const abc = toAbc(p,undefined,{ barsPerSystem:1 }).abc;
  expect(abc.split('\n').filter(l => l.startsWith('w:'))).toEqual([
    'w:hey 내 맘 |','w:~ nae ma |','w:이 ~ 君 Love |','w:mi ~ kimi ~ |','w:my line |',
  ]);
  const windows = toAbc(p,undefined,{ measureRange:{ start:2,end:2 } }).abc;
  expect(windows).toContain('w:mi ~ kimi ~ |');
  expect(abcjs.parseOnly(abc)[0].warnings ?? []).toEqual([]);
  const xml = toMusicXml(p);
  expect(xml).toContain('name="coro-reading-auto"><text>mi</text>');
  const back = fromMusicXml(xml);
  expect(back.parts[0].notes.find(n=>n.lyric==='君')?.lyricReading).toBe('kimi');
  expect(back.parts[0].notes.find(n=>n.lyric==='맘')?.lyricReading).toBeUndefined();
  expect(back.source.warnings.join('')).not.toContain('多段歌词');
  expect(p).toEqual(snapshot);
  const plain = { ...p, layout: { ...DEFAULT_LAYOUT, lyricGuides:false } };
  expect(toAbc(plain).abc).not.toContain('kimi');
  expect(toMusicXml(plain)).not.toContain('coro-reading');
  const edit = modifyNote(p, { partId:part.id,noteId:'n6' }, { lyric:'ぼ' });
  expect(edit.parts[0].notes.find(n => n.id==='n6')!.lyricReading).toBeUndefined();
  expect(validateProject(edit)).toEqual([]);
  expect(canReadLyrics(p.parts)).toBe(true);
  expect(canReadLyrics([{...part, notes: notes(['I','see','you'])}])).toBe(false);
});

it('anchors both lyric rows to sounding notes after leading and internal rests', () => {
  const project = createBlankProject();
  project.measures = 2;
  project.parts[0].notes = notes(['', 'one', '', 'two', '밤', '', '', '이']);
  for (const pos of [0, 2, 5]) project.parts[0].notes[pos].midi = null;
  const { abc } = toAbc(project, undefined, { barsPerSystem: 2 });
  const rendered = abcjs.parseOnly(abc)[0].lines.flatMap(line =>
    line.staff?.[0].voices?.[0]?.flatMap(event => event.el_type === 'note' && !event.rest
      ? [((event as AbcElem).lyric ?? []).map(word => word.syllable.trim())] : []) ?? []);
  expect(rendered).toEqual([['one',''], ['two',''], ['밤','bam'], ['',''], ['이','i']]);
});

it('respects explicit readings in other scores without interpreting second verses as phonetics', () => {
  const project = createBlankProject();
  project.parts[0].notes = notes(['君', '春', '밤', '빛']);
  for (const [i, text] of ['kimi','haru','bam','light'].entries())
    project.parts[0].notes[i].lyricReading = text;
  const labels = ['name="Romaji"', 'xml:lang="ja-Latn"', 'name="Romanization"', 'name="Verse 2"'];
  const xml = toMusicXml(project).replace(/name="coro-reading"/g, () => labels.shift()!);
  const back = fromMusicXml(xml);
  expect(back.parts[0].notes.filter(n => n.lyric).map(n => [n.lyric, n.lyricReading])).toEqual([
    ['君', 'kimi'], ['春', 'haru'], ['밤', 'bam'], ['빛', undefined],
  ]);
  expect(back.source.warnings.join('')).toContain('多段歌词');
});
