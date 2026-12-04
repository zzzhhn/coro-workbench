import { expect, test } from '@playwright/test';
import { openDemoWorkspace } from './workspace-helpers';

test('the symbol toolbox jumps, folds, reorders and chooses a mark with the keyboard', async ({ page }) => {
  await openDemoWorkspace(page);
  const toolbox = page.getByRole('region', { name: '谱面标记', exact: true });
  const jump = toolbox.getByRole('combobox', { name: '跳到分类' });
  const categories = jump.locator('option[value]:not([disabled])');
  await expect(toolbox.getByRole('heading', { name: '谱面标记', level: 2 })).toBeVisible();
  await expect(jump).toHaveValue('');
  await expect(categories).toHaveText([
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
  const toggle = texts.getByRole('heading', { level: 3 }).getByRole('button', { name: '文本' });
  await expect(texts.locator('[data-symbol-tool]').first()).toHaveText('歌词');
  await expect(texts.locator('[data-symbol-tool="text"]')).toHaveText('文本');
  await expect(toolbox.getByRole('button', { name: '谱号', exact: true })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await toggle.press('Space');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(texts.getByRole('button', { name: '歌词' })).toHaveCount(0);

  await jump.selectOption('dynamics');
  const dynamics = toolbox.locator('[data-symbol-group="dynamics"]');
  const dynamicsToggle = dynamics.getByRole('button', { name: '力度', exact: true });
  await expect(dynamicsToggle).toBeFocused();
  await expect(dynamics.locator('[data-symbol-tool]').nth(4)).toHaveText('渐强');
  const mezzoForte = toolbox.getByRole('button', { name: '中强 (mf)', exact: true });
  await mezzoForte.press('Space');
  await expect(mezzoForte).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.transport.is-playing')).toHaveCount(0);
  await dynamicsToggle.press('Space');
  await expect(dynamicsToggle).toHaveAccessibleDescription('当前标记 中强 (mf)');
  await expect(page.locator('.desk-symbol-status')).toContainText('中强 (mf)');
  await page.keyboard.press('Escape');
  await expect(dynamicsToggle).not.toHaveAttribute('aria-describedby');
  await dynamicsToggle.press('Space');
  await expect(mezzoForte).toHaveAttribute('aria-pressed', 'false');

  await jump.selectOption('text');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  const moveDown = texts.getByRole('button', { name: '下移文本分类' });
  await moveDown.press('Enter');
  await expect(categories.first()).toHaveText('力度');
  await expect(moveDown).toBeFocused();
  const moveUp = texts.getByRole('button', { name: '上移文本分类' });
  await moveUp.press('Enter');
  await expect(categories.first()).toHaveText('文本');
  await expect(moveUp).toBeFocused();

  await jump.selectOption('fretboards');
  const heading = toolbox.getByRole('button', { name: '指板', exact: true });
  await expect(heading).toBeFocused();
  await expect(heading).toHaveAttribute('aria-expanded', 'true');
  await expect(heading).toBeInViewport();
});

test('the dynamics palette keeps common marks first and recalls a selected additional mark', async ({
  page,
}) => {
  await openDemoWorkspace(page);
  const toolbox = page.getByRole('region', { name: '谱面标记', exact: true });
  const dynamics = toolbox.getByRole('region', { name: '力度', exact: true });
  const common = dynamics.locator('[data-columns="4"]').getByRole('button');
  const hairpins = dynamics.locator('[data-columns="2"]').getByRole('button');
  const advanced = dynamics.getByRole('button', { name: /^更多力度/ });
  const accent = dynamics.getByRole('button', { name: '突强 (sfz)', exact: true });
  await expect(common).toHaveCount(4);
  for (const [index, name] of ['弱 (p)', '中弱 (mp)', '中强 (mf)', '强 (f)'].entries()) {
    await expect(common.nth(index)).toHaveAccessibleName(name);
  }
  await expect(hairpins).toHaveText(['渐强', '渐弱']);
  await expect(advanced).toHaveAttribute('aria-expanded', 'false');
  await expect(accent).toHaveCount(0);

  await advanced.press('Space');
  await expect(dynamics.locator('[data-columns="3"]').getByRole('button')).toHaveCount(9);
  await accent.press('Enter');
  await expect(accent).toHaveAttribute('aria-pressed', 'true');
  await advanced.press('Enter');
  await expect(advanced).toContainText('当前 sfz');
  await expect(accent).toHaveCount(0);

  const jump = toolbox.getByRole('combobox', { name: '跳到分类' });
  await jump.selectOption('clefs');
  await jump.selectOption('dynamics');
  await expect(advanced).toContainText('当前 sfz');
  await advanced.press('Space');
  await expect(accent).toHaveAttribute('aria-pressed', 'true');
});

test('fretboards page and filter in the toolbox and arm a custom chord for placement', async ({ page }) => {
  await openDemoWorkspace(page);
  const toolbox = page.getByRole('region', { name: '谱面标记', exact: true });
  await toolbox.getByRole('combobox', { name: '跳到分类' }).selectOption('fretboards');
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
  await expect(filter).toHaveText('筛选');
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
  await chords.getByRole('button', { name: '清除和弦筛选' }).press('Enter');
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');
  await expect(tiles).toHaveCount(24);
  await filter.click();
  await expect(search).toHaveCount(0);

  await chords.getByRole('button', { name: '添加自定义和弦' }).press('Enter');
  await expect(page.locator('.desk-symbol-status')).toContainText('自定义和弦');
});
