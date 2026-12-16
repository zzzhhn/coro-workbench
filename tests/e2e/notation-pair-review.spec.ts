import { expect, test } from '@playwright/test';
import { createBlankProject } from '../../src/lib/demo';
import { markRejectedLeadRange } from '../../src/lib/leadOwnership';
import { exportedProject } from './workspace-helpers';

test('raw and merged observations can be heard separately without reviving a rejected line', async ({
  page,
}) => {
  const p = createBlankProject(),
    sourceSha = 'b'.repeat(64),
    upload = 'f'.repeat(64),
    id = 'game-0~game-1';
  p.tempo = 120;
  p.source.kind = 'audio';
  p.originalAudio = {
    name: 'score-only proxy',
    url: 'local:missing',
    duration: 16,
    tempo: 120,
    offsetSeconds: 0,
  };
  p.parts[0].id = 'game-vocals';
  p.parts[0].notes = [{ id, midi: 67, start: 8, duration: 0.5, velocity: 0.7, origin: 'transcribed' }];
  p.source.analysis = {
    transforms: [],
    game: { inference: { sourceSha256: sourceSha } },
    leadEventAnchors: {
      version: 'lead-event-anchors-1',
      partId: 'game-vocals',
      uploadSha256: upload,
      notes: [{ noteId: id, midi: 67, startMs: 4040, endMs: 4350 }],
    },
    notationPairReview: {
      version: 'vocal-pair-review-1',
      partId: 'game-vocals',
      uploadSha256: upload,
      sourceVocalSha256: sourceSha,
      pairs: [
        {
          noteId: id,
          midi: 67,
          startBeat: 8,
          durationBeats: 0.5,
          raw: [
            { id: 'game-0', midi: 65, startMs: 4040, endMs: 4140 },
            { id: 'game-1', midi: 67, startMs: 4140, endMs: 4350 },
          ],
        },
      ],
    },
  };
  const seed = markRejectedLeadRange(p, 3, 3);
  await page.addInitScript(
    (source) =>
      localStorage.setItem(
        'coro.session.v1',
        JSON.stringify({ source, active: 'source', savedAt: source.updatedAt }),
      ),
    seed,
  );
  await page.goto('/');
  await page.getByRole('button', { name: '主旋律疑句', exact: true }).click();
  const dlg = page.getByRole('dialog', { name: '主旋律疑句' });
  await dlg.locator('summary').filter({ hasText: '这一段跟错了声音？' }).click();
  await dlg.getByLabel('结束小节', { exact: true }).fill('3');
  await dlg.getByLabel('起始小节', { exact: true }).fill('3');
  const panel = dlg.getByRole('region', { name: '总人声记谱合并对照' });
  await expect(panel).toContainText('4.04–4.35 秒');
  await expect(panel).toContainText('已暂不分给 Solo');
  const a = panel.getByRole('button', { name: '听模型原读的两音' }),
    b = panel.getByRole('button', { name: '听合并的一音' });
  await a.click();
  await expect(a).toHaveAttribute('aria-pressed', 'true');
  await b.click();
  await expect(b).toHaveAttribute('aria-pressed', 'true');
  await expect(a).toHaveAttribute('aria-pressed', 'false');
  await dlg.getByLabel('起始小节', { exact: true }).fill('4');
  await expect(panel).toHaveCount(0);
  await dlg.getByRole('button', { name: '回到乐谱' }).click();
  const saved = await exportedProject(page);
  expect(saved.parts).toEqual(seed.parts);
  expect(saved.source.analysis?.leadOwnership).toEqual(seed.source.analysis?.leadOwnership);
});
