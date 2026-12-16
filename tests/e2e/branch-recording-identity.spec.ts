import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';
import { createBlankProject } from '../../src/lib/demo';

test('a different recording at the lead URL never plays under the matching KARA2 staff', async ({ page }) => {
  const p = createBlankProject();
  p.source.kind = 'audio';
  p.tempo = 120;
  p.measures = 8;
  p.parts[0].id = 'game-vocals';
  p.parts[0].notes = [];
  const upload = 'a'.repeat(64),
    folder = `/api/audio/${upload.slice(0, 32)}/`,
    sig = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  const first = Buffer.from('recording A'),
    other = Buffer.from('recording B');
  p.originalAudio = {
    name: 'song.wav',
    url: folder + 'original.wav',
    duration: 16,
    tempo: 120,
    offsetSeconds: 0,
  };
  p.source.analysis = {
    transforms: [],
    game: { inference: { sourceSha256: 'b'.repeat(64) } },
    quality: { leadAudioUrl: folder + 'stem-lead.wav', backingAudioUrl: folder + 'stem-backing.wav' },
    leadEventAnchors: {
      version: 'lead-event-anchors-1',
      partId: 'game-vocals',
      uploadSha256: upload,
      notes: [],
    },
    branchScoreReview: {
      version: 'vocal-branch-scores-1',
      status: 'ready',
      uploadSha256: upload,
      bpm: 120,
      offsetSeconds: 0,
      key: 'C',
      timeSignature: [4, 4],
      durationSeconds: 16,
      stemSha256: { vocals: 'b'.repeat(64), lead: sig(first), backing: sig(other) },
      lead: [{ id: 'l', midi: 67, start: 1, duration: 1, sourceStartMs: 500, sourceEndMs: 1000 }],
      backing: [],
    },
  };
  await page.addInitScript((source) => {
    localStorage.setItem(
      'coro.session.v1',
      JSON.stringify({ source, active: 'source', savedAt: source.updatedAt }),
    );
    HTMLMediaElement.prototype.play = async function () {
      throw Error('must not try to play on digest mismatch');
    };
  }, p);
  let reads = 0;
  await page.route('**/stem-lead.wav', (route) => {
    reads++;
    return route.fulfill({ contentType: 'audio/wav', body: other });
  });
  await page.goto('/');
  await page.getByRole('button', { name: '主旋律疑句', exact: true }).click();
  const d = page.getByRole('dialog', { name: '主旋律疑句' });
  await d.getByRole('button', { name: '按小节对照两条分轨谱' }).click();
  const pair = d.getByRole('region', { name: '两条分轨的五线谱' });
  await pair.getByRole('button', { name: '听主唱分轨录音', exact: true }).click();
  await expect(d.getByRole('alert')).toContainText('录音指纹不符');
  expect(reads).toBe(1);
  await expect(pair.getByRole('button', { name: '听主唱分轨录音', exact: true })).toBeDisabled();
  await expect(pair.getByRole('button', { name: '听主唱分轨唱谱', exact: true })).toBeEnabled();
  await expect(pair.locator('button[aria-pressed=true]')).toHaveCount(0);
});
