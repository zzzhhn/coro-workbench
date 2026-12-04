import { expect, test, type Page } from '@playwright/test';

async function openLongScores(page: Page) {
  // Install before navigation so every application timer uses the same clock.
  // Let the initial full score load naturally, then freeze before any switch.
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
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
  await page.clock.pauseAt(new Date('2026-01-01T01:00:00Z'));
  return { pageSize, scoreNotes, count: await scoreNotes.count() };
}

// The quiet timer expands the score after 120 ms. With the clock paused, one
// 16 ms frame sometimes landed before React had painted the new opening, which
// made this file fail intermittently; 96 ms is still inside that window.
const PAINT_WINDOW = 96;

test('a full-score switch paints the new opening before expanding and can print all measures immediately', async ({ page }) => {
  const { pageSize, scoreNotes, count } = await openLongScores(page);
  await page.getByRole('tab', { name: /阿卡贝拉/ }).press('Enter');
  await page.clock.runFor(PAINT_WINDOW); // Paint the opening and arm its quiet timer.
  await expect(page.locator('.score-paper h2')).toHaveText('第二份长谱');
  const opening = await scoreNotes.count();
  expect(opening).toBeGreaterThan(0);
  expect(opening).toBeLessThan(count / 4);
  const printed = await page.evaluate(() => {
    window.dispatchEvent(new Event('beforeprint'));
    const printed = document.querySelectorAll('.notation [data-testid="score-note"]').length;
    window.dispatchEvent(new Event('afterprint'));
    return printed;
  });
  expect(printed).toBe(count);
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
    await page.clock.runFor(240); // Loading must suppress expansion beyond 120ms.
    await expect(page.locator('.measure-range')).toHaveText('展开全曲…');
    expect(await scoreNotes.count()).toBeLessThan(count / 4);
    release();
    const pause = page.getByRole('button', { name: '暂停', exact: true });
    await expect(pause).toBeVisible();
    await expect(page.locator('.notation .sounding-note').first()).toBeVisible();
    await page.clock.runFor(240); // Real playback also suppresses the quiet timer.
    await expect(pause).toBeVisible();
    await expect(page.locator('.measure-range')).toHaveText('展开全曲…');
    expect(await scoreNotes.count()).toBeLessThan(count / 4);
    await pause.click();
    await page.clock.runFor(136); // Next animation frame, then the 120ms quiet interval.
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
  await page.clock.runFor(PAINT_WINDOW);
  const opening = await scoreNotes.count();
  expect(opening).toBeGreaterThan(0);
  expect(opening).toBeLessThan(count / 4);
  for (let step = 0; step < 8; step++) {
    await page.mouse.move(score.x + score.width / 4 + step * 6, score.y + 35);
    await page.clock.runFor(119);
    await expect(scoreNotes).toHaveCount(opening);
    await expect(page.locator('.measure-range')).toHaveText('展开全曲…');
  }
  await scoreNotes.first().locator('.abcjs-notehead').first().click();
  await expect(scoreNotes.first()).toHaveClass(/selected-note/);
  await page.clock.runFor(119);
  await expect(scoreNotes).toHaveCount(opening);
  await page.clock.runFor(1);
  await expect(scoreNotes).toHaveCount(count);
  await expect(scoreNotes.first()).toHaveClass(/selected-note/);
});
