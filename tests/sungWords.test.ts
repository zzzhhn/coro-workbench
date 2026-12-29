import { expect, it } from 'vitest';
import { recording } from './fixtures/vocalRecording';
import { recommendDraft } from '../src/lib/arrangementAdvisor';
import { generateRecommendedVersion } from '../src/lib/arrangementVersions';
import { placeSungWords } from '../src/lib/sungWords';

function clip() {
  const p = recording();
  const a = p.source.analysis!;
  const v = p.parts[0];
  v.id = v.sourceId = 'game-vocals';
  a.independentVocals!.partId = v.id;
  const uploadSha256 = 'a'.repeat(64);
  const labels = ['one', 'seed', '早', '安', '별빛'];
  const words = v.notes
    .slice(0, 5)
    .map((n, i) => ({
      noteId: n.id,
      start: n.start,
      midi: n.midi!,
      duration: n.duration,
      text: labels[i],
      support: 2,
    }));
  a.sungWords = { version: 'sung-words-1', partId: 'game-vocals', uploadSha256, words };
  a.leadEventAnchors = {
    version: 'lead-event-anchors-1',
    partId: 'game-vocals',
    uploadSha256,
    notes: words.map((w) => ({
      noteId: w.noteId,
      midi: w.midi,
      startMs: w.start * 600,
      endMs: (w.start + w.duration) * 600,
    })),
  };
  return p;
}
function generate(p: ReturnType<typeof clip>) {
  return generateRecommendedVersion(p, recommendDraft(p, p.parts[0])).project;
}

it('binds a spoken pickup only to the same delivery with unanimous evidence', () => {
  const p = clip();
  const word = p.source.analysis!.sungWords!.words[1];
  p.parts[0].notes[1].vocalDelivery = 'spoken';
  word.spoken = true;
  const read = () => generate(p).parts[0].notes.find(n => n.id === word.noteId)?.lyric;
  expect(read()).toBeFalsy();
  word.support = 3;
  expect(read()).toBe('seed');
  delete p.parts[0].notes[1].vocalDelivery;
  expect(read()).toBeFalsy();
});

it('writes only to original Solo attacks after routing; the same score without text sounds the same', () => {
  const source = clip();
  const input = structuredClone(source);
  const result = generate(source);
  expect(source).toEqual(input);
  delete input.source.analysis!.sungWords;
  const bare = generate(input);
  const melody = result.parts
    .filter((p) => p.role === 'lead')
    .flatMap((p) => p.notes)
    .sort((a, b) => a.start - b.start);
  expect(melody.filter((n) => n.lyric).map((n) => n.lyric)).toEqual(
    expect.arrayContaining(['a', '早', '安', '별빛', 'seed']),
  );
  expect(melody.some((n) => n.lyric === 'one')).toBe(false);
  const sound = (p: typeof result) =>
    p.parts.map((v) =>
      v.notes.map((n) => [n.start, n.duration, n.midi, n.velocity, v.role !== 'lead' && n.lyric]),
    );
  expect(sound(result)).toEqual(sound(bare));
});

it('protects an accepted lyric and removed lyrics through a locked re-arrangement', () => {
  const s = clip(),
    current = generate(s);
  current.arrangement!.locks = [{ first: 1, last: 1 }];
  const n = current.parts.filter((p) => p.role === 'lead').flatMap((p) => p.notes);
  n.find((t) => t.lyric === 'seed')!.lyric = 'grow';
  delete n.find((t) => t.lyric === '早')!.lyric;
  const next = generateRecommendedVersion(s, recommendDraft(s, s.parts[0]), current).project;
  const labels = next.parts.flatMap((p) => p.notes.map((t) => t.lyric));
  expect(labels).toContain('grow');
  expect(labels).not.toContain('早');
});

it('uses the form map, transposition and recognized identity; rejects stale tempo positions, duplicates and changed sources', () => {
  const p = clip(),
    v = p.parts[0],
    a = p.source.analysis!,
    draft = generate(p);
  draft.arrangement!.options.transpose = 2;
  draft.arrangement!.measureMap = [2, 3];
  const original = v.notes[3];
  const note = { ...original, id: 'local', sourceRef: original.id, start: 0, midi: original.midi! + 2 };
  draft.parts = [{ ...v, id: 'new-solo', notes: [note] }];
  expect(placeSungWords(p, draft, v.id)).toBe(1);
  expect(note.lyric).toBe('安');
  delete note.lyric;
  note.start = 0.25;
  expect(placeSungWords(p, draft, v.id)).toBe(0);
  note.start = 0;
  a.sungWords!.uploadSha256 = 'c'.repeat(64);
  expect(placeSungWords(p, draft, v.id)).toBe(0);
  a.sungWords!.uploadSha256 = 'a'.repeat(64);
  original.lyric = 'mine';
  expect(placeSungWords(p, draft, v.id)).toBe(0);
  delete original.lyric;
  a.sungWords!.words.push({ ...a.sungWords!.words[3] });
  expect(placeSungWords(p, draft, v.id)).toBe(0);
});
