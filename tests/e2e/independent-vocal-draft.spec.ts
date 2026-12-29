import { test, expect, type Page } from '@playwright/test';
import { recording } from '../fixtures/vocalRecording';
import { exportedProject, openDemoWorkspace } from './workspace-helpers';

async function importDraft(page: Page, project = recording()) {
  // Stub only the local analysis service. The roster, worker, notation and export are real.
  project.title = 'Two voices at dusk';
  const job = 'c'.repeat(32);
  project.id = job;
  await page.route('**/api/health', (route) =>
    route.fulfill({
      json: {
        status: 'ok',
        engines: {
          ffmpeg: true,
          demucs: true,
          game: true,
          quality: true,
          arrangementDraft: true,
          yourMT3: true,
        },
      },
    }),
  );
  await page.route('**/api/analyze', (route) =>
    route.fulfill({ json: { id: job, status: 'queued', progress: 0, stage: 'queued', message: '' } }),
  );
  await page.route('**/api/jobs/' + job, (route) =>
    route.fulfill({
      json: { id: job, status: 'complete', progress: 100, stage: 'complete', message: '', project },
    }),
  );
  await openDemoWorkspace(page);
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  await click('Coro 合声，打开工程库');
  await click('导入音乐');
  await page
    .getByLabel('选择音乐文件')
    .setInputFiles({ name: 'voices.wav', mimeType: 'audio/wav', buffer: Buffer.from('RIFF-test') });
  // A new recording must reach the full vocal analysis without a hidden mode change.
  await expect(page.getByRole('button', { name: '生成编配底稿', exact: true })).toBeEnabled();
  await click('改为多声部总谱');
  await expect(page.getByRole('button', { name: '开始转谱' })).toBeEnabled();
  await click('用于阿卡贝拉');
  await page.getByText('转谱设置', { exact: true }).click();
  await expect(page.getByRole('radio', { name: /编配底稿/ })).toHaveAttribute('aria-checked', 'true');
  await page.getByText('转谱设置', { exact: true }).click();
  const post = page.waitForRequest((request) => request.url().endsWith('/api/analyze'));
  await click('生成编配底稿');
  const submitted = (await post).postData();
  expect(submitted).toMatch(/name="mode"\r?\n\r?\narrangement/);
  expect(submitted).toMatch(/name="decoder"\r?\n\r?\ngame/);
  expect(submitted).toMatch(/name="max_seconds"\r?\n\r?\n600/);
  expect(submitted).toMatch(/name="verification"\r?\n\r?\nfull/);
  await expect(page.locator('.paper-heading')).toContainText(project.title);
  await click('生成阿卡贝拉');
  return { project, click };
}

test('skipping a blank count never turns the end of the drums into the end of the song', async ({ page }) => {
  const p = recording(90);
  p.chords = p.chords.slice(1);
  for (const v of p.parts) v.notes = v.notes.filter(n => n.start >= 4 && n.start < 32);
  const { click } = await importDraft(page, p);
  const dialog = page.getByRole('dialog', { name: '阿卡贝拉编配' });
  const choices = dialog.getByRole('radiogroup', { name: '编配长度' });
  const short = choices.getByRole('radio', { name: /跳过开头/ });
  await expect(short).toBeChecked();
  await expect(choices).not.toContainText('唱至第');
  await choices.getByRole('radio', { name: /保留全曲/ }).check();
  await short.check();
  await dialog.getByRole('checkbox', { name: /按录音底稿试编/ }).check();
  await click('生成阿卡贝拉谱');
  await expect(page.getByRole('tab', { name: /阿卡贝拉/ })).toHaveAttribute('aria-selected', 'true');
  const draft = await exportedProject(page);
  expect(draft.arrangement?.measureMap).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
});

test('an interrupted vocal check is visible before the user chooses singers', async ({ page }) => {
  const project = recording();
  delete project.source.analysis!.independentVocals;
  project.source.analysis!.quality!.foregroundStatus = 'unavailable';
  await importDraft(page, project);
  const dialog = page.getByRole('dialog', { name: '阿卡贝拉编配' });
  await expect(dialog.getByText(/这份底稿未完成叠唱核对/)).toBeVisible();
  await expect(dialog.getByRole('button', { name: /试用双主唱和分部/ })).toHaveCount(0);
});

test('recording draft offers two leads and keeps the measured overlap through the real worker and export', async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem('coro.choir-counts.v1',
    JSON.stringify({ Solo: 2, S: 2, A: 2, T: 1, B: 1, VP: 1 })));
  const { project, click } = await importDraft(page);
  const dialog = page.getByRole('dialog', { name: '阿卡贝拉编配' });
  await expect(dialog.getByText(/这份底稿未完成叠唱核对/)).toHaveCount(0);
  await expect(dialog.getByLabel('主唱人数', { exact: true })).toHaveValue('1');
  await dialog.getByRole('button', { name: /用上次的编制/ }).click();
  await expect(dialog.getByLabel('主唱人数', { exact: true })).toHaveValue('2');
  await dialog.getByRole('button', { name: /按这首歌推荐/ }).click();
  await expect(dialog.getByLabel('主唱人数', { exact: true })).toHaveValue('1');
  await dialog.getByRole('button', { name: /试用双主唱和分部/ }).click();
  await expect(dialog.getByLabel('主唱人数', { exact: true })).toHaveValue('2');
  await expect(dialog.getByLabel('人声打击乐人数', { exact: true })).toHaveValue('1');
  await dialog.getByRole('checkbox', { name: /按录音底稿试编/ }).check();
  await click('生成阿卡贝拉谱');
  await expect(page.getByRole('tab', { name: /阿卡贝拉/ })).toHaveAttribute('aria-selected', 'true');
  const draft = await exportedProject(page);
  expect(draft.arrangement?.options.vocalWriting).toBe('ensemble-2');
  expect(draft.parts.map((v) => v.shortName)).toEqual([
    'Solo A',
    'Solo B',
    'S1',
    'S2',
    'A1',
    'A2',
    'T',
    'B',
    'VP',
  ]);
  const roles = draft.parts.map((v) => v.notes.map((n) => n.vocalTask));
  expect(roles[0].concat(roles[1]).filter((r) => r === 'countervoice')).toHaveLength(2);
  expect(roles[3]).toContain('upper-answer');
  expect(roles[5]).toContain('inner-pulse');
  await page.getByRole('tab', { name: '原曲总谱' }).click();
  expect((await exportedProject(page)).parts.map((v) => v.notes)).toEqual(project.parts.map((v) => v.notes));
});
