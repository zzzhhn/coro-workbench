import { expect, test, type Page } from '@playwright/test';
import { exportedProject, openDemoWorkspace } from './workspace-helpers';

async function clickStaff(page: Page, measure: number, line: number) {
  const where = await page.getByTestId('score').locator('svg').first().evaluate((svg, [bar, row]) => {
    const staff = svg.querySelector('.abcjs-staff')!;
    const staffLines = [...staff.querySelectorAll('path')];
    const bounds = staffLines.find(path => row === 5 && path.hasAttribute('data-tab-sixth'))
      ?.getBoundingClientRect() ?? staffLines[row].getBoundingClientRect();
    const barlines = [...svg.querySelectorAll('.abcjs-bar')].map(node => node.getBoundingClientRect().left);
    const systemStart = Math.max(...[...svg.querySelectorAll('.abcjs-staff-extra.abcjs-m0')]
      .map(node => node.getBoundingClientRect().right));
    const left = bar === 0 ? Math.max(bounds.left + 20, systemStart + 4) : barlines[bar - 1];
    return { x: left + (barlines[bar] - left) * 0.22, y: bounds.top + bounds.height / 2 };
  }, [measure - 1, line]);
  await page.mouse.move(where.x, where.y);
  await page.mouse.click(where.x, where.y);
}

test('TAB on a blank staff adds six strings, accepts a note at the open string, and returns to a five-line clef', async ({ page }) => {
  await openDemoWorkspace(page);
  await page.getByRole('button', { name: '显示声部面板', exact: true }).click();
  await page.getByRole('button', { name: '新建空白乐谱' }).click();
  await expect(page.getByTestId('score').locator('svg').first()).toHaveAttribute('aria-label', /^未命名乐谱/);
  await page.getByRole('button', { name: '谱号', exact: true }).click();
  const tab = page.getByRole('button', { name: '吉他六线谱号', exact: true });
  await tab.click();
  await clickStaff(page, 1, 2);
  const staff = page.getByTestId('score').locator('.abcjs-staff').first();
  await expect(staff.locator('path')).toHaveCount(6);
  await expect(staff.locator('[data-tab-clef]')).toHaveText('TAB');

  await page.getByRole('button', { name: '输入四分音符', exact: true }).click();
  await clickStaff(page, 1, 5);
  const lowE = page.getByTestId('score').locator('[data-tab-string="6"][data-tab-fret="0"]');
  await expect(lowE).toBeVisible();
  await expect(lowE).toHaveText('0');
  await expect(lowE.locator('xpath=ancestor::*[@data-note-id][1]').locator('path.abcjs-notehead')).toBeHidden();
  await page.keyboard.press('Escape');
  await lowE.click();
  await expect(page.locator('.selected-pitch h3')).toHaveText('E2');

  await page.getByRole('button', { name: '高音谱号', exact: true }).click();
  await clickStaff(page, 2, 2);
  const tabLine = await staff.locator('[data-tab-sixth]').boundingBox();
  const fullLine = await staff.locator('path').first().boundingBox();
  expect(tabLine!.width).toBeLessThan(fullLine!.width / 2);
  await page.getByRole('button', { name: '输入四分音符', exact: true }).click();
  await clickStaff(page, 2, 0);
  const score = await exportedProject(page);
  expect(score.parts[0].notes.map(({ midi }) => midi)).toEqual([40, 77]);
  expect(score.parts[0].symbols?.map(({ tool, beat }) => [tool, beat]))
    .toEqual([['clef-tab', 0], ['clef-treble', 4]]);
});
