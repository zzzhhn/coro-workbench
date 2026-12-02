import { expect, test, type Page } from '@playwright/test';
import { exportedProject, openDemoWorkspace } from './workspace-helpers';

const wheel = (page: Page) => page.getByRole('group', { name: /快捷轮盘$/ });
const ink = (page: Page, index: number) => page.getByTestId('score-note').nth(index).locator('path').first();

test('the note wheel edits the selected event in place and can be reopened from the keyboard', async ({ page }) => {
  await openDemoWorkspace(page);
  const before = await exportedProject(page);
  const [first, following] = before.parts[0].notes;

  await ink(page, 0).click();
  const menu = wheel(page);
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('button')).toHaveCount(9);
  await menu.getByRole('button', { name: '改为八分音符' }).click();
  await expect(menu.getByRole('button', { name: '改为八分音符' })).toHaveAttribute('aria-pressed', 'true');
  await menu.getByRole('button', { name: '附点' }).click();
  await expect(menu.getByRole('button', { name: '附点' })).toHaveAttribute('aria-pressed', 'true');

  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(page.locator('.selected-note')).toHaveAttribute('data-note-id', first.id);
  await page.keyboard.press('Enter');
  await expect(menu.getByRole('button', { name: '附点' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(menu.getByRole('button', { name: '转为休止符' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('group', { name: '休止符快捷轮盘' })).toBeVisible();
  const quarterRest = menu.getByRole('button', { name: '改为四分休止符' });
  await expect(quarterRest).toHaveAttribute('aria-keyshortcuts', 'Shift+3');
  await quarterRest.click();
  await expect(quarterRest).toHaveAttribute('aria-pressed', 'true');

  // Clicking the same glyph again must open the wheel when it is a rest.
  await page.keyboard.press('Escape');
  await ink(page, 0).click();
  await expect(page.getByRole('group', { name: '休止符快捷轮盘' })).toBeVisible();
  await menu.getByRole('button', { name: '恢复为音符' }).click();
  await expect(page.getByRole('group', { name: '音符快捷轮盘' })).toBeVisible();

  // A neighbouring note can still be selected in a single click.
  await ink(page, 1).click({ timeout: 3000 });
  await expect(page.locator('.selected-note')).toHaveAttribute('data-note-id', following.id);
  await page.keyboard.press('l');
  await expect(menu).toHaveCount(0);
  await expect(page.getByLabel('音符歌词', { exact: true })).toBeFocused();
  await page.keyboard.press('Escape');

  const edited = await exportedProject(page);
  expect(edited.parts[0].notes[0]).toMatchObject({ id: first.id, start: first.start, duration: 1, midi: first.midi });
  expect(edited.parts[0].notes.slice(1)).toEqual(before.parts[0].notes.slice(1));
});

test('a chord selects, previews and edits the individual clicked head', async ({ page }) => {
  await openDemoWorkspace(page);
  const before = await exportedProject(page);
  // The demo piano has an engraved A3/C4/E4 chord at quarter-beat 2.5.
  const head = (name: string) => page.locator(
    `[data-testid="score-note"][data-part-id="piano"][data-start="2.5"] .abcjs-notehead[data-name="${name}"]`,
  );
  const menu = wheel(page);
  const sixteenth = page.getByRole('button', { name: '输入十六分音符', exact: true });
  const preview = page.locator('.entry-preview-system [data-entry-preview-start="2.5"]');
  const ids = [];
  for (const [name, pitch] of [['A,', 'A3'], ['E', 'E4']]) {
    const tone = head(name);
    await tone.click();
    ids.push(await tone.getAttribute('data-chord-note-id'));
    await expect(page.locator('.selected-pitch h3')).toHaveText(pitch);
    await expect(tone).toHaveClass(/selected-chord-tone/);
    await expect(menu).toBeVisible();
    const anchor = (await tone.boundingBox())!;
    const wheelBounds = (await menu.boundingBox())!;
    expect(Math.abs(anchor.y - wheelBounds.y - wheelBounds.height - 8)).toBeLessThan(4);

    await sixteenth.hover();
    await expect(preview).toHaveAttribute('data-entry-preview-duration', '0.25');
    await expect(preview.locator('.abcjs-notehead')).toHaveAttribute('data-name', name);
    if (name === 'A,') await page.getByRole('heading', { name: '写谱', exact: true }).hover();
  }

  await sixteenth.click(); // Edits E4 via the left palette.
  await expect(page.getByLabel('音符时值', { exact: true })).toHaveValue('0.25');
  await head('A,').click();
  await menu.getByRole('button', { name: '改为八分音符' }).click(); // Edits A3 via the wheel.
  const after = await exportedProject(page);
  const originalPiano = before.parts.find((part) => part.id === 'piano')!;
  const piano = after.parts.find((part) => part.id === 'piano')!;
  expect(piano.notes.find((note) => note.id === ids[0])).toMatchObject({ midi: 57, duration: 0.5, start: 2.5 });
  expect(piano.notes.find((note) => note.id === ids[1])).toMatchObject({ midi: 64, duration: 0.25, start: 2.5 });
  const otherNotes = (notes: typeof piano.notes) =>
    Object.fromEntries(notes.filter((note) => !ids.includes(note.id)).map((note) => [note.id, note]));
  expect(otherNotes(piano.notes)).toEqual(otherNotes(originalPiano.notes));
});

test('outside clicks, range selection and placement dismiss the wheel without intercepting paper gestures', async ({ page }) => {
  await openDemoWorkspace(page);
  const menu = wheel(page);
  await ink(page, 0).click();
  await expect(menu).toBeVisible();
  const paperCredit = page.locator('.paper-credit');
  await page.getByRole('button', { name: '输入八分音符', exact: true }).hover();
  await expect(menu).toBeHidden();
  await paperCredit.hover();
  await expect(menu).toBeVisible();
  await paperCredit.click();
  await expect(menu).toHaveCount(0);

  await ink(page, 0).click();
  await expect(menu).toBeVisible();
  await ink(page, 1).click({ modifiers: ['Shift'] });
  await expect(menu).toHaveCount(0);
  await expect(page.locator('.range-bar')).toBeVisible();

  await ink(page, 0).click();
  await expect(menu).toBeVisible();
  await page.keyboard.press('p');
  await expect(menu).toHaveCount(0);
  const firstHead = (await ink(page, 0).boundingBox())!;
  const topStaffLine = (await page.locator('.notation svg').first().locator('.abcjs-staff.abcjs-v0 path').first().boundingBox())!;
  const staffX = firstHead.x + firstHead.width / 2;
  await page.mouse.move(staffX, topStaffLine.y);
  await expect(page.getByTestId('placement-ghost')).toContainText('F5');
  await page.mouse.click(staffX, topStaffLine.y);
  await expect(menu).toHaveCount(0);
  await expect(page.locator('.selected-pitch h3')).toHaveText('F5');
});

test.describe('touch note wheel', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test('fits the visible paper, offers touch-size controls, and tracks the glyph while scrolling', async ({ page }) => {
    await openDemoWorkspace(page);
    const menu = wheel(page);
    const paper = page.getByTestId('score-scroll');
    await ink(page, 0).tap();
    await expect(menu).toBeVisible();

    const bounds = (await paper.boundingBox())!;
    const position = (await menu.boundingBox())!;
    expect(position.x).toBeGreaterThanOrEqual(bounds.x);
    expect(position.y).toBeGreaterThanOrEqual(bounds.y);
    expect(position.x + position.width).toBeLessThanOrEqual(bounds.x + bounds.width);
    expect(position.y + position.height).toBeLessThanOrEqual(bounds.y + bounds.height);
    const eighth = menu.getByRole('button', { name: '改为八分音符' });
    expect((await eighth.boundingBox())!.width).toBeGreaterThanOrEqual(44);
    await eighth.tap();
    await expect(eighth).toHaveAttribute('aria-pressed', 'true');

    await paper.evaluate((element) => { element.scrollTop += 24; });
    await expect.poll(async () => (await menu.boundingBox())?.y).not.toBe(position.y);
    await paper.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await expect(menu).toBeHidden();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Enter');
    await expect(eighth).toBeVisible();
    await ink(page, 1).tap();
    await expect(menu).toBeVisible();
    await expect(page.locator('.selected-note')).toHaveAttribute('data-note-id', (await page.getByTestId('score-note').nth(1).getAttribute('data-note-id'))!);
  });
});
