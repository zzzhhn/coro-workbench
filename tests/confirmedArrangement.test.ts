import 'fake-indexeddb/auto';
import { afterEach, expect, test, vi } from 'vitest';
import { arrangeForVoices } from '../src/lib/arrange';
import { checkReceipt, findConfirmedArrangement, openConfirmedArrangement } from '../src/lib/confirmedArrangement';
import { createDemoProject } from '../src/lib/demo';
import { assetDigest, createProjectBundle, importProjectBundle, readOriginalFile } from '../src/lib/projectBundle';
import { getLocalAudio } from '../src/lib/storage';

afterEach(() => vi.unstubAllGlobals());

const upload = Uint8Array.of(73, 68, 51, 9);
const playback = Uint8Array.of(82, 73, 70, 70);
const signal = new AbortController().signal;

async function fixture() {
  const source = createDemoProject();
  const arrangement = arrangeForVoices(source, {
    preset: 'solo-satb', style: 'pop', difficulty: 'medium', percussion: false, transpose: 0,
  });
  // The lead and keys of the handwritten version must not be regenerated.
  arrangement.parts[0].notes[0].lyric = 'Edited';
  delete arrangement.arrangement!.revision;
  source.originalAudio = {
    name: 'song.mp3', duration: 5, offsetSeconds: 0, url: 'blob:decoded', fileUrl: 'blob:original',
  };
  vi.stubGlobal('fetch', async (url: string) =>
    new Response(url === 'blob:original' ? upload : playback, { headers: { 'content-type': 'audio/mpeg' } }));
  const bytes = await createProjectBundle({ source, arrangement, active: 'source', savedAt: 'test' }, false);
  const receipt = {
    recording: await assetDigest(upload), filename: 'pinned.coro', sha256: await assetDigest(bytes),
    label: 'Local take', backgroundTimbre: 'original' as const, revision: 4,
  };
  return { receipt, bytes, source, arrangement };
}

test('an exact renamed recording opens independent editable copies with the reviewed notes and sound', async () => {
  const { receipt, bytes, source, arrangement } = await fixture();
  vi.stubGlobal('location', { hostname: '127.0.0.1' });
  const fetch = vi.fn(async (url: string) => {
    if (url === '/output/auditions/confirmed-' + receipt.recording + '.json') return Response.json(receipt);
    if (url === '/output/auditions/pinned.coro') return new Response(Uint8Array.from(bytes));
    return new Response(null, { status: 204 });
  });
  vi.stubGlobal('fetch', fetch);
  const found = await findConfirmedArrangement(new File([upload], 'renamed.mp3'), signal);
  expect(found).toEqual(receipt);
  const first = await openConfirmedArrangement(found!, signal);
  expect(first.active).toBe('arrangement');
  expect(first.source.id).not.toBe(source.id);
  expect(first.source.title).toBe(receipt.label);
  expect(first.arrangement!.title).toBe(arrangement.title);
  expect(first.arrangement!.parts).toEqual(arrangement.parts);
  expect(first.arrangement!.arrangement).toMatchObject({ preferred: true, revision: 4 });
  expect(first.backgroundTimbre).toBe('original');
  expect(new Uint8Array(await (await readOriginalFile(first.source.originalAudio!)).arrayBuffer())).toEqual(upload);
  first.arrangement!.parts[0].notes[0].lyric = 'Changed again';
  const second = await openConfirmedArrangement(receipt, signal);
  expect(second.source.id).not.toBe(first.source.id);
  expect(second.arrangement!.id).not.toBe(first.arrangement!.id);
  expect(second.arrangement!.parts[0].notes[0].lyric).toBe('Edited');
  expect(second.source.originalAudio?.url).toBe(first.source.originalAudio?.url);
  const restored = await importProjectBundle(await createProjectBundle(second, false));
  expect(restored.source.title).toBe(receipt.label);
  expect(restored.backgroundTimbre).toBe('original');
  expect(restored.arrangement!.parts).toEqual(arrangement.parts);
  expect(await findConfirmedArrangement(new File([playback], 'song.mp3'), signal)).toBeUndefined();
  expect(fetch.mock.calls.every(([url]) => url.startsWith('/output/auditions/'))).toBe(true);
});

test('a wrong recording, wrong archive, unsafe file name or empty source cannot silently substitute a score', async () => {
  const { receipt, bytes } = await fixture();
  vi.stubGlobal('fetch', async () => new Response(Uint8Array.from(bytes)));
  expect(() => checkReceipt({ ...receipt, filename: '../name.coro' }, receipt.recording)).toThrow();
  expect(() => checkReceipt(receipt, '0'.repeat(64))).toThrow();
  await expect(openConfirmedArrangement({ ...receipt, sha256: '0'.repeat(64) }, signal)).rejects.toThrow('SHA');
  const recording = await assetDigest(playback);
  await expect(openConfirmedArrangement({ ...receipt, recording }, signal)).rejects.toThrow('原录音不匹配');
  expect(await getLocalAudio('bundle-audition-' + receipt.sha256 + '-0')).toBeUndefined();
  const noAudio = await createProjectBundle({ source: createDemoProject(), active: 'source', savedAt: 'test' }, false);
  await expect(importProjectBundle(noAudio, {
    document: 'arrangement', assetNamespace: 'none', expectedRecording: receipt.recording,
  })).rejects.toThrow('没有');
});

test('no song identifier goes to a remote host or survives an aborted lookup', async () => {
  const network = vi.fn();
  vi.stubGlobal('fetch', network);
  vi.stubGlobal('location', { hostname: 'other.example' });
  const file = new File([upload], 'song.mp3');
  expect(await findConfirmedArrangement(file, signal)).toBeUndefined();
  vi.stubGlobal('location', { hostname: 'localhost' });
  await expect(findConfirmedArrangement(file, AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' });
  expect(network).not.toHaveBeenCalled();
});
