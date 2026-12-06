import { expect, test, type Page } from '@playwright/test';
import { exportedProject, openDemoWorkspace } from './workspace-helpers';
import { createBlankProject } from '../../src/lib/demo';

const wheel = (page: Page) => page.getByRole('group', { name: /快捷轮盘$/ });
const ink = (page: Page, index: number) => page.getByTestId('score-note').nth(index).locator('path').first();
const wedge = (page: Page, name: string) => wheel(page).getByRole('button', { name, exact: true });

test('long score keeps the same system through wheel presses, reverse links, panels and zoom', async ({ page }) => {
  const source = createBlankProject();
  source.measures = 32;
  source.parts[0].notes = Array.from({ length: 80 }, (_, start) => ({
    id: 'tone-' + start, midi: 64, start, duration: 1, velocity: 0.7,
  }));
  await page.addInitScript(source => {
    localStorage.setItem('coro.session.v1', JSON.stringify({ source, active: 'source', savedAt: source.updatedAt }));
  }, source);
  await page.setViewportSize({ width: 1760, height: 820 });
  await page.goto('/');
  await page.getByLabel('每段显示小节').selectOption('all');
  const head = (index: number) => page.locator(`[data-note-id="tone-${index}"] .abcjs-notehead`).first();
  const last = head(79);
  await last.evaluate(node => node.scrollIntoView({ block: 'center' }));
  const rect = async () => (await last.boundingBox())!;
  const initial = await rect();
  await last.click();
  await expect(page.locator('.inspector')).toBeHidden();
  await wedge(page, '时值').click();
  const back = wedge(page, '返回轮盘分类');
  await back.hover();
  const center = async () => back.evaluate(button => {
    const r = button.getBoundingClientRect();
    return [r.x + r.width / 2, r.y + r.height / 2];
  });
  const original = await center();
  await page.mouse.down();
  await back.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
  const pressed = await center();
  await page.mouse.up();
  expect(Math.abs(pressed[0] - original[0])).toBeLessThan(1);
  expect(Math.abs(pressed[1] - original[1])).toBeLessThan(1);
  await expect(wheel(page)).toHaveAttribute('data-layer', 'categories');
  await page.keyboard.press('Alt+Digit7');
  await wedge(page, '圆滑线').click();
  await expect(page.getByTestId('score-scroll')).toHaveAttribute('data-paper-tool', 'slur');
  await head(78).click();
  await expect(page.getByTestId('score-scroll')).toHaveAttribute('data-paper-tool', 'select');
  expect(Math.abs((await rect()).y - initial.y)).toBeLessThan(12);
  const baseline = await rect();
  for (const toggle of ['显示声部面板', '显示编辑面板', '收起编辑面板']) {
    await page.getByRole('button', { name: toggle, exact: true }).click();
    expect(await rect()).toEqual(baseline);
  }
  for (const [label, factor] of [['放大谱面', 1.1], ['缩小谱面', 0.9]] as const) {
    await page.getByRole('button', { name: label, exact: true }).click();
    const scaled = await rect();
    expect(scaled.width / baseline.width).toBeCloseTo(factor, 1);
    if (factor > 1) expect(Math.abs(scaled.y - baseline.y)).toBeLessThan(20);
    else {
      // This fixture ends less than half a viewport below the last sung note.
      const remaining = await page.getByTestId('score-scroll').evaluate(s => s.scrollHeight - s.clientHeight - s.scrollTop);
      expect(Math.abs(remaining)).toBeLessThan(1);
      await expect(last).toBeInViewport();
    }
    await page.getByTitle('恢复缩放').click();
    expect(Math.abs((await rect()).y - baseline.y)).toBeLessThan(2);
  }
  const result = await exportedProject(page);
  expect(result.parts[0].notes[78].slurTo).toBe('tone-79');
});

test('the note and rest wheels open distinct radial categories and edit one event in place', async ({ page }) => {
  await openDemoWorkspace(page);
  const before = await exportedProject(page);
  const [first, following] = before.parts[0].notes;

  await ink(page, 0).click();
  const menu = wheel(page);
  await expect(menu).toBeVisible();
  await expect(menu).toHaveAttribute('data-layer', 'categories');
  await expect(wedge(page, '装饰音')).toBeVisible();
  await expect(wedge(page, '改为八分音符')).toHaveCount(0);
  await wedge(page, '时值').click();
  await expect(menu).toHaveAttribute('data-layer', 'duration');
  await expect(menu.getByRole('button')).toHaveCount(8);
  await wedge(page, '改为八分音符').click();
  await expect(wedge(page, '改为八分音符')).toHaveAttribute('aria-pressed', 'true');

  await page.keyboard.press('Escape');
  await expect(wedge(page, '时值')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(wedge(page, '附点')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(menu).toHaveAttribute('data-layer', 'dots');
  await page.keyboard.press('Digit2');
  await expect(wedge(page, '单附点')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('音符时值', { exact: true })).toHaveValue('0.75');
  await wedge(page, '返回轮盘分类').click();
  await expect(menu).toHaveAttribute('data-layer', 'categories');
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(page.locator('.selected-note')).toHaveAttribute('data-note-id', first.id);
  await page.keyboard.press('Enter');
  await expect(wedge(page, '时值')).toBeFocused();
  await page.keyboard.press('Alt+Digit7');
  await expect(menu).toHaveAttribute('data-layer', 'connections');
  await wedge(page, '转为休止符').click();
  await expect(page.getByRole('group', { name: '休止符快捷轮盘' })).toBeVisible();
  await expect(menu.getByRole('button')).toHaveCount(4);
  await expect(wedge(page, '装饰音')).toHaveCount(0);
  await expect(wedge(page, '休止修饰')).toBeVisible();
  await page.keyboard.press('Alt+Digit1');
  const quarterRest = wedge(page, '改为四分休止符');
  await expect(quarterRest).toHaveAttribute('aria-keyshortcuts', 'Shift+3');
  await quarterRest.click();
  await expect(quarterRest).toHaveAttribute('aria-pressed', 'true');

  // Clicking the same glyph again must open the wheel when it is a rest.
  await page.keyboard.press('Escape');
  await wedge(page, '关闭轮盘').click();
  await ink(page, 0).click();
  await expect(page.getByRole('group', { name: '休止符快捷轮盘' })).toBeVisible();
  await wedge(page, '休止修饰').click();
  await wedge(page, '延长号').click();
  await expect(wedge(page, '延长号')).toHaveAttribute('aria-pressed', 'true');
  await wedge(page, '延长号').click();
  await expect(wedge(page, '延长号')).toHaveAttribute('aria-pressed', 'false');
  await wedge(page, '恢复为音符').click();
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

test('note marks can be selected through tier two by shortcut or by clicking', async ({ page }) => {
  await openDemoWorkspace(page);
  await ink(page, 0).click();
  await page.keyboard.press('Alt+Digit3');
  await expect(wheel(page)).toHaveAttribute('data-layer', 'accidental');
  await expect(wedge(page, '升号')).toHaveAttribute('aria-keyshortcuts', '2');
  await page.keyboard.press('Digit2');
  await expect(page.locator('.selected-pitch h3')).toHaveText('A#4');

  await page.keyboard.press('Alt+Digit4');
  await wedge(page, '跳音').click();
  await expect(wedge(page, '跳音')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Alt+Digit5');
  await expect(wedge(page, '逆回音')).toHaveAttribute('aria-keyshortcuts', '6');
  await page.keyboard.press('Digit2');
  await expect(wedge(page, '颤音')).toHaveAttribute('aria-pressed', 'true');

  const score = await exportedProject(page);
  expect(score.parts[0].notes[0]).toMatchObject({ midi: 70, articulation: 'staccato', ornament: 'trill' });
});

test('the arpeggio and connection circles edit the chord group and the selected slur start', async ({ page }) => {
  await openDemoWorkspace(page);
  const before = await exportedProject(page);
  const chordAt = page.locator('[data-testid="score-note"][data-part-id="piano"][data-start="2.5"]');
  await chordAt.locator('path[data-name="A,"]').click();
  await expect(wedge(page, '琶音')).toHaveAttribute('aria-keyshortcuts', 'Alt+6');
  await page.keyboard.press('Alt+Digit6');
  await wedge(page, '向下琶音').click();
  await expect(wedge(page, '向下琶音')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Digit3');
  await expect(wedge(page, '取消琶音')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Digit1');
  await expect(wedge(page, '向上琶音')).toHaveAttribute('aria-pressed', 'true');

  await ink(page, 0).click();
  await page.keyboard.press('Alt+Digit7');
  await wedge(page, '圆滑线').click();
  await expect(wheel(page)).toHaveCount(0);
  await ink(page, 1).click();

  const score = await exportedProject(page);
  const reached = score.parts.find(({ id }) => id === 'piano')?.notes.filter(note => note.start === 2.5);
  expect(reached).toHaveLength(3);
  expect(reached?.map(note => note.arpeggioDirection)).toEqual(['up', 'up', 'up']);
  expect(score.parts[0].notes[0]).toMatchObject({ slurTo: before.parts[0].notes[1].id });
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
  await wedge(page, '时值').click();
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

test('a chord preview stays open when the demo recording becomes available', async ({ page }) => {
  await page.addInitScript(() => {
    const render = OfflineAudioContext.prototype.startRendering;
    const release = new Promise<void>((resolve) => {
      window.addEventListener('test-release-demo-audio', () => resolve(), { once: true });
    });
    OfflineAudioContext.prototype.startRendering = async function () {
      const buffer = await render.call(this);
      if (this.length > this.sampleRate) await release;
      return buffer;
    };
  });
  await openDemoWorkspace(page);
  const compare = page.getByRole('button', { name: '原声对照', exact: true });
  await expect(compare).toHaveCount(0);
  const head = page.locator('[data-testid="score-note"][data-part-id="piano"][data-start="2.5"] path[data-name="E"]');
  await head.click();
  await page.getByRole('button', { name: '输入十六分音符', exact: true }).hover();
  const preview = page.locator('.entry-preview-system [data-entry-preview-start="2.5"]');
  await expect(preview.locator('.abcjs-notehead')).toHaveAttribute('data-name', 'E');

  await page.evaluate(() => window.dispatchEvent(new Event('test-release-demo-audio')));
  await expect(compare).toBeVisible({ timeout: 15_000 });
  await expect(preview).toHaveAttribute('data-entry-preview-duration', '0.25');
  await expect(preview.locator('.abcjs-notehead')).toHaveAttribute('data-name', 'E');
  await expect(wheel(page)).toBeHidden();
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
    await wedge(page, '时值').tap();
    const eighth = menu.getByRole('button', { name: '改为八分音符' });
    expect((await eighth.boundingBox())!.width).toBeGreaterThanOrEqual(44);
    await eighth.tap();
    await expect(eighth).toHaveAttribute('aria-pressed', 'true');

    await paper.evaluate((element) => { element.scrollTop += 24; });
    await expect.poll(async () => (await menu.boundingBox())?.y).not.toBe(position.y);
    await paper.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await expect(menu).toBeHidden();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Enter');
    await wedge(page, '时值').tap();
    await expect(eighth).toBeVisible();
    await ink(page, 1).tap();
    await expect(menu).toBeVisible();
    await expect(page.locator('.selected-note')).toHaveAttribute('data-note-id', (await page.getByTestId('score-note').nth(1).getAttribute('data-note-id'))!);
  });
});
