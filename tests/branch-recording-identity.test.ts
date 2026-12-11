import { afterEach, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { zipSync, strToU8 } from 'fflate';
import { createBlankProject } from '../src/lib/demo';
import {
  assetDigest,
  createProjectBundle,
  importProjectBundle,
  verifiedBranchRecording,
} from '../src/lib/projectBundle';
import { confirmBranchPhrase } from '../src/lib/confirmedBranch';
import { leadNotesForPolicy } from '../src/lib/leadOwnership';
import { saveLocalAudio } from '../src/lib/storage';

afterEach(() => vi.unstubAllGlobals());
async function archive(swap = false) {
  const source = createBlankProject();
  source.tempo = 120;
  source.source.kind = 'audio';
  source.parts[0].id = 'game-vocals';
  source.parts[0].notes = [];
  const blobs: Record<string, Uint8Array> = {
    'assets/source.wav': Uint8Array.of(0),
    'assets/lead.wav': Uint8Array.of(1),
    'assets/backing.wav': Uint8Array.of(2),
  };
  const assets = await Promise.all(
    Object.entries(blobs).map(async ([path, bytes]) => ({
      path,
      bytes: bytes.length,
      type: 'audio/wav',
      sha256: await assetDigest(bytes),
    })),
  );
  const stemSha256 = { vocals: 'e'.repeat(64), lead: assets[1].sha256, backing: assets[2].sha256 };
  source.originalAudio = {
    name: 'original',
    url: 'bundle:assets/source.wav',
    duration: 16,
    tempo: 120,
    offsetSeconds: 0,
  };
  const note = { id: 'l', midi: 65, start: 4, duration: 1, sourceStartMs: 2000, sourceEndMs: 2500 };
  source.source.analysis = {
    transforms: [],
    game: { inference: { sourceSha256: stemSha256.vocals } },
    leadEventAnchors: {
      version: 'lead-event-anchors-1',
      partId: 'game-vocals',
      uploadSha256: assets[0].sha256,
      notes: [],
    },
    branchScoreReview: {
      version: 'vocal-branch-scores-1',
      status: 'ready',
      uploadSha256: assets[0].sha256,
      bpm: 120,
      offsetSeconds: 0,
      timeSignature: [4, 4],
      durationSeconds: 16,
      key: 'C',
      stemSha256,
      lead: [note],
      backing: [{ ...note, id: 'b', midi: 59 }],
    },
    quality: {
      leadAudioUrl: `bundle:assets/${swap ? 'backing' : 'lead'}.wav`,
      backingAudioUrl: `bundle:assets/${swap ? 'lead' : 'backing'}.wav`,
    },
  };
  const bytes = zipSync({
    ...blobs,
    'manifest.json': strToU8(
      JSON.stringify({
        format: 'coro-bundle',
        version: 1,
        assets,
        omissions: [],
        workspace: { source, active: 'source', savedAt: source.updatedAt },
      }),
    ),
  });
  return { file: new File([Uint8Array.from(bytes)], 'score.coro'), stemSha256 };
}
it('rejects crossed role references even when every file still matches its own manifest entry', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  await expect(importProjectBundle((await archive(true)).file)).rejects.toThrow(/分轨.*指纹/);
});
it('reopens exact per-role audio, never reuses an edited cache, and keeps detached score-only staves', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  const { file, stemSha256 } = await archive();
  const w = await importProjectBundle(file);
  const key = w.source.source.analysis!.quality!.leadAudioUrl as string;
  expect(new Uint8Array(await (await verifiedBranchRecording(key, stemSha256.lead)).arrayBuffer())).toEqual(
    Uint8Array.of(1),
  );
  const save = async (include: boolean) =>
    importProjectBundle(new File([Uint8Array.from(await createProjectBundle(w, include))], 'round.coro'));
  expect((await save(true)).source.source.analysis?.branchScoreReview).toEqual(
    w.source.source.analysis?.branchScoreReview,
  );
  const symbols = (await save(false)).source;
  expect(symbols.source.analysis?.quality?.leadAudioUrl).toBeUndefined();
  expect(symbols.source.analysis?.branchScoreReview).toEqual(w.source.source.analysis?.branchScoreReview);
  await saveLocalAudio(key.slice(6), new Blob([Uint8Array.of(2)], { type: 'audio/wav' }));
  await expect(verifiedBranchRecording(key, stemSha256.lead)).rejects.toThrow(/分轨.*指纹/);
  await expect(createProjectBundle(w, true)).rejects.toThrow(/分轨.*指纹/);
});
it('does not reinterpret a previously confirmed KARA2 phrase as another recording with identical notes', async () => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  const w = await importProjectBundle((await archive()).file);
  const picked = confirmBranchPhrase(w.source, 2, 2, 'lead');
  expect(leadNotesForPolicy(picked, 'game-vocals')).toHaveLength(1);
  const data = picked.source.analysis!.branchScoreReview!;
  if (data.status !== 'ready') throw Error('missing fixture');
  data.stemSha256!.lead = 'a'.repeat(64);
  expect(() => leadNotesForPolicy(picked, 'game-vocals')).toThrow(/失效|重新/);
  delete data.stemSha256;
  expect(() => leadNotesForPolicy(picked, 'game-vocals')).toThrow(/失效|重新/);
});
