import { expect, test } from '@playwright/test';

test('long-score playback keeps glyph highlights correct without scanning the score every tick', async ({ page }) => {
  await page.goto('/tests/browser-score-playback.html?measures=40');
  await expect(page.getByTestId('score-note').first()).toBeVisible();

  const playback = await page.evaluate(() => {
    const score = document.querySelector('[data-testid="score"]')!;
    const nodes = [...score.querySelectorAll<SVGElement>('[data-note-id]')];
    const firstHead = nodes.find((node) => node.dataset.start === '0')!.querySelector('.abcjs-notehead')!;
    const idleInk = getComputedStyle(firstHead).fill;
    const querySelectorAll = score.querySelectorAll;
    let wholeScoreQueries = 0;
    score.querySelectorAll = function (selector) {
      if (selector === '[data-note-id]' || selector === 'svg') wholeScoreQueries++;
      return querySelectorAll.call(this, selector);
    };

    const positions = [0, 0.21, 0.225, 0.35, 0.48, 15.4, 15.977, 16.1, 110.51, 0.48];
    const frames = positions.map((beat) => {
      window.setFixturePlayback({ beat, playing: true });
      const lit = nodes.filter((node) => node.classList.contains('sounding-note'));
      const expected = nodes.filter((node) =>
        beat >= Number(node.dataset.start) - 0.03 && beat < Number(node.dataset.end) - 0.025,
      );
      return {
        beat,
        matches: lit.length === expected.length && lit.every((node, index) => node === expected[index]),
        parts: lit.map((node) => node.dataset.partId),
        starts: lit.map((node) => Number(node.dataset.start)),
        firstHeadLit: getComputedStyle(firstHead).fill !== idleInk,
      };
    });
    window.setFixturePlayback({ playing: false });
    const cleared = nodes.every((node) => !node.classList.contains('sounding-note'));
    return { glyphs: nodes.length, wholeScoreQueries, frames, cleared };
  });

  expect(playback.glyphs).toBeGreaterThan(1000);
  expect(playback.wholeScoreQueries).toBe(0);
  expect(playback.frames.filter((frame) => !frame.matches)).toEqual([]);
  expect(playback.frames[0].firstHeadLit).toBe(true);
  expect(playback.frames.find((frame) => frame.beat === 0.35)?.parts).toEqual([]);
  expect(playback.frames.find((frame) => frame.beat === 0.35)?.firstHeadLit).toBe(false);
  expect(new Set(playback.frames.find((frame) => frame.beat === 0.48)?.parts).size).toBe(4);
  expect(playback.frames.find((frame) => frame.beat === 15.4)?.starts).toEqual([15, 15, 15, 15]);
  expect(playback.frames.find((frame) => frame.beat === 16.1)?.starts).toEqual([16, 16, 16, 16]);
  expect(playback.cleared).toBe(true);
});

test('switching pages and score versions replaces the playback glyphs', async ({ page }) => {
  await page.goto('/tests/browser-score-playback.html?measures=12');
  await expect(page.getByTestId('score-note').first()).toBeVisible();
  const result = await page.evaluate(() => {
    const noteElements = () => [...document.querySelectorAll<SVGElement>('[data-note-id]')];
    const soundingParts = () => noteElements()
      .filter((node) => node.classList.contains('sounding-note'))
      .map((node) => node.dataset.partId);

    window.setFixturePlayback({ beat: 16.1, playing: true, measureRange: { start: 1, end: 4 } });
    const beforePage = soundingParts();
    const outsideCursor = document.querySelector('.score-playhead-line') !== null;
    window.setFixturePlayback({ measureRange: { start: 5, end: 8 } });
    const afterPage = soundingParts();
    const removedGlyph = noteElements().find((node) => node.classList.contains('sounding-note'))!;
    window.setFixturePlayback({ version: 'arrangement' });
    const afterVersion = soundingParts();
    window.setFixturePlayback({ beat: 18.3 });
    const duringRest = soundingParts();
    const cursor = document.querySelector('.score-playhead-line')!;
    const firstX = Number(cursor.getAttribute('x1'));
    window.setFixturePlayback({ beat: 18.4, playing: false });
    const silentMovement = Number(cursor.getAttribute('x1')) - firstX;
    return { beforePage, afterPage, afterVersion, duringRest, outsideCursor, silentMovement, oldGlyphConnected: removedGlyph.isConnected };
  });

  expect(result.beforePage).toEqual([]);
  expect(result.outsideCursor).toBe(false);
  expect(result.afterPage).toHaveLength(4);
  expect(result.afterVersion).toEqual(['piano', 'cello']);
  expect(result.duringRest).toEqual([]);
  expect(result.silentMovement).toBeGreaterThan(0);
  expect(result.oldGlyphConnected).toBe(false);
});

test('the same dense score reflows at the phone breakpoint without a playback update', async ({ page }) => {
  await page.goto('/tests/browser-score-playback.html?measures=12');
  const secondSystem = page.getByTestId('score').locator('svg').nth(1);
  await expect(secondSystem).toHaveAttribute('aria-label', /第 5 小节起/);

  await page.setViewportSize({ width: 760, height: 900 });
  await expect(secondSystem).toHaveAttribute('aria-label', /第 3 小节起/);

  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(secondSystem).toHaveAttribute('aria-label', /第 5 小节起/);
});

test('workspace mode preserves full-score SVGs, the current system and keyboard focus', async ({ page }) => {
  await page.goto('/tests/browser-engraving.html');
  await page.evaluate(async () => {
    const { createScorePlaybackFixture } = await import('/tests/browser-score-playback.ts');
    const { original, arrangement } = createScorePlaybackFixture(40);
    localStorage.setItem('coro.session.v1', JSON.stringify({
      source: original,
      arrangement,
      active: 'source',
      savedAt: original.updatedAt,
    }));
  });
  await page.goto('/');
  const pageSize = page.getByLabel('每段显示小节', { exact: true });
  await pageSize.selectOption('all');
  const currentSystem = page.getByTestId('score').locator('svg[aria-label*="第 21 小节起"]');
  const jump = page.getByRole('spinbutton', { name: '跳转小节' });
  await jump.fill('21');
  await jump.press('Enter');
  await expect(currentSystem).toBeInViewport();
  const editableNote = currentSystem.locator('[data-note-id][data-start="81"]').first();
  await editableNote.locator('.abcjs-notehead').first().click({ timeout: 5000 });
  await expect(editableNote).toHaveClass(/selected-note/);
  const initialSystem = await page.getByTestId('score').locator('svg').first().elementHandle();

  const practice = page.getByRole('button', { name: '排练室', exact: true });
  const workbench = page.getByRole('button', { name: '返回编辑', exact: true });
  for (const mode of [practice, workbench]) {
    await mode.press('Enter');
    const returnAction = mode === practice ? workbench : practice;
    await expect(returnAction).toBeFocused();
    await expect(page.getByRole('main', { name: mode === practice ? '排练阅谱' : '编配乐谱' })).toBeVisible();
    await expect(pageSize).toHaveValue('all');
    await expect(currentSystem).toBeInViewport();
    const offset = await currentSystem.evaluate((svg) => {
      const score = svg.closest('.score-scroll')!;
      return svg.getBoundingClientRect().top - score.getBoundingClientRect().top;
    });
    expect(offset).toBeCloseTo(20, 0);
    expect(await initialSystem.evaluate((svg) => svg === document.querySelector('.notation svg'))).toBe(true);
  }

  await editableNote.locator('.abcjs-notehead').first().click({ timeout: 5000 });
  await expect(editableNote).toHaveClass(/selected-note/);

  await page.getByRole('tab', { name: /阿卡贝拉/ }).press('Enter');
  await expect(pageSize).toHaveValue('all');
  expect(await initialSystem.evaluate((svg) => svg.isConnected)).toBe(false);
});
