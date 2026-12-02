import { expect, test } from '@playwright/test';
import { openDemoWorkspace } from './workspace-helpers';

test('the symbol toolbox jumps, folds, reorders and chooses a mark with the keyboard', async ({ page }) => {
  await openDemoWorkspace(page);
  const toolbox = page.getByRole('region', { name: '符号工具箱', exact: true });
  const jump = toolbox.getByRole('combobox', { name: '跳转符号分类' });
  await expect(jump.locator('option')).toHaveText([
    '文本',
    '力度',
    '谱号',
    '调号',
    '拍号',
    '八度线',
    '踏板线',
    '滑音',
    '渐慢和渐快',
    '吉他线',
    '指板',
  ]);

  const texts = toolbox.locator('[data-symbol-group="text"]');
  const toggle = texts.getByRole('button', { name: '文本', exact: true }).first();
  await toggle.press('Space');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(texts.getByRole('button', { name: '歌词' })).toHaveCount(0);

  await jump.selectOption('dynamics');
  const mezzoForte = toolbox.getByRole('button', { name: '中强 (mf)', exact: true });
  await mezzoForte.press('Space');
  await expect(mezzoForte).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.transport.is-playing')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(mezzoForte).toHaveAttribute('aria-pressed', 'false');

  await jump.selectOption('text');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const moveDown = texts.getByRole('button', { name: '下移文本分类' });
  await moveDown.press('Enter');
  await expect(jump.locator('option').first()).toHaveText('力度');
  await expect(moveDown).toBeFocused();
  await texts.getByRole('button', { name: '上移文本分类' }).press('Enter');
  await expect(jump.locator('option').first()).toHaveText('文本');

  await jump.selectOption('fretboards');
  const heading = toolbox.locator('[data-symbol-group="fretboards"]');
  await expect
    .poll(() =>
      heading.evaluate((element: HTMLElement) =>
        Math.abs(element.offsetTop - element.parentElement!.scrollTop),
      ),
    )
    .toBeLessThan(2);
});

test('fretboards page and filter in the toolbox and arm a custom chord for placement', async ({ page }) => {
  await openDemoWorkspace(page);
  const toolbox = page.getByRole('region', { name: '符号工具箱', exact: true });
  await toolbox.getByRole('combobox', { name: '跳转符号分类' }).selectOption('fretboards');
  const chords = toolbox.locator('[data-symbol-group="fretboards"]');
  const tiles = chords.locator('.symbol-toolbox-tile');
  const firstPage = [
    'C',
    'C#',
    'C#(add9)',
    'C#4',
    'C#7',
    'C#m',
    'C#m7',
    'C#maj',
    'C(add9)',
    'C/B',
    'C11',
    'C4',
  ];
  await expect(tiles).toHaveCount(24);
  expect(
    (
      await tiles.evaluateAll((elements) => elements.map((element) => element.getAttribute('aria-label')))
    ).slice(0, firstPage.length),
  ).toEqual(firstPage.map((name) => `${name} 和弦指法`));

  const previous = chords.getByRole('button', { name: '上一页和弦' });
  const next = chords.getByRole('button', { name: '下一页和弦' });
  await expect(previous).toBeDisabled();
  await next.press('Enter');
  await expect(chords.locator('.symbol-toolbox-page-number')).toHaveText(/^2\//);
  await previous.press('Enter');
  await expect(tiles.first()).toHaveAccessibleName('C 和弦指法');

  const filter = chords.getByRole('button', { name: '筛选和弦', exact: true });
  await filter.press('Enter');
  const search = chords.getByRole('searchbox', { name: '按名称筛选和弦' });
  await expect(search).toBeFocused();
  await search.fill('C♯(add9)');
  await expect(tiles).toHaveCount(1);
  const chord = chords.getByRole('button', { name: 'C#(add9) 和弦指法', exact: true });
  await chord.press('Space');
  await expect(chord).toHaveAttribute('aria-pressed', 'true');
  await search.fill('not-a-chord');
  await expect(chords.getByText('没有匹配的和弦')).toBeVisible();
  await filter.click();
  await expect(search).toHaveCount(0);

  await chords.getByRole('button', { name: '添加自定义和弦' }).press('Enter');
  await expect(page.locator('.desk-symbol-status')).toContainText('自定义和弦');
});
