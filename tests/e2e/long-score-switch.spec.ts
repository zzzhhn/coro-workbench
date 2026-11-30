import { expect, test, type Page } from '@playwright/test';

async function openLongScores(page: Page) {
  await page.goto('/tests/browser-engraving.html');
  await page.evaluate(async () => {
    const { createScorePlaybackFixture } = await import('/tests/browser-score-playback.ts');
    const { original } = createScorePlaybackFixture(40);
    const source = { ...original, source: { kind: 'manual', warnings: [] } };
    const arrangement = { ...structuredClone(source), id: 'second-long-score', title: '第二份长谱' };
    arrangement.parts[0].notes[0].midi = 67;
    localStorage.setItem('coro.session.v1', JSON.stringify({
      source,
      arrangement,
      active: 'source',
      savedAt: source.updatedAt,
    }));
  });
  await page.goto('/');
  const pageSize = page.getByLabel('每段显示小节', { exact: true });
  const scoreNotes = page.getByTestId('score-note');
  await pageSize.selectOption('all');
  await expect.poll(() => scoreNotes.count()).toBeGreaterThan(1000);
  return { pageSize, scoreNotes, count: await scoreNotes.count() };
}

test('a full-score switch paints the new opening before expanding and can print all measures immediately', async ({ page }) => {
  const { pageSize, scoreNotes, count } = await openLongScores(page);
  const target = page.getByRole('tab', { name: /阿卡贝拉/ });
  const result = await target.evaluate((tab) => {
    (tab as HTMLButtonElement).click();
    return new Promise<{ opening: number; printed: number; title: string | null }>((resolve) => {
      requestAnimationFrame(() => {
        const count = () => document.querySelectorAll('.notation [data-testid="score-note"]').length;
        const opening = count();
        const title = document.querySelector('.score-paper h2')?.textContent ?? null;
        window.dispatchEvent(new Event('beforeprint'));
        const printed = count();
        window.dispatchEvent(new Event('afterprint'));
        resolve({ opening, title, printed });
      });
    });
  });
  expect(result.title).toBe('第二份长谱');
  expect(result.opening).toBeGreaterThan(0);
  expect(result.opening).toBeLessThan(count / 4);
  expect(result.printed).toBe(count);
  await expect(pageSize).toHaveValue('all');
  await expect(scoreNotes).toHaveCount(count);
  await scoreNotes.first().locator('.abcjs-notehead').first().click();
  await expect(scoreNotes.first()).toHaveClass(/selected-note/);
});

test('audition can start in the opening window and full engraving waits until pause', async ({ page }) => {
  let release!: () => void;
  const samples = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/soundfonts/*.json', async route => {
    await samples;
    await route.continue();
  });
  try {
    const { pageSize, scoreNotes, count } = await openLongScores(page);
    await page.getByRole('tab', { name: /阿卡贝拉/ }).press('Enter');
    await page.getByRole('button', { name: '播放', exact: true }).click();
    await expect(page.getByRole('button', { name: '正在载入音频', exact: true })).toBeVisible();
    await expect(page.locator('.measure-range')).toHaveText('展开全曲…');
    release();
    const pause = page.getByRole('button', { name: '暂停', exact: true });
    await expect(pause).toBeVisible();
    await expect(page.locator('.notation .sounding-note').first()).toBeVisible();
    await expect(page.locator('.measure-range')).toHaveText('展开全曲…');
    await pause.click();
    await expect(pageSize).toHaveValue('all');
    await expect(scoreNotes).toHaveCount(count);
    await expect(page.locator('.notation .sounding-note')).toHaveCount(0);
  } finally {
    release();
  }
});

test('continuous pointer activity keeps the opening stable and the selected note survives expansion', async ({ page }) => {
  const { scoreNotes, count } = await openLongScores(page);
  const score = await page.locator('.score-scroll').boundingBox();
  if (!score) throw new Error('Expected the score viewport');
  await page.getByRole('tab', { name: /阿卡贝拉/ }).press('Enter');
  for (let step = 0; step < 8; step++) {
    await page.mouse.move(score.x + score.width / 4 + step * 6, score.y + 35);
    await page.waitForTimeout(30);
  }
  expect(await page.locator('.measure-range').textContent()).toBe('展开全曲…');
  await scoreNotes.first().locator('.abcjs-notehead').first().click();
  await expect(scoreNotes.first()).toHaveClass(/selected-note/);
  await expect(scoreNotes).toHaveCount(count);
  await expect(scoreNotes.first()).toHaveClass(/selected-note/);
});
