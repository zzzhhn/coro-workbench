import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { recording } from '../fixtures/vocalRecording';
import { recommendDraft, smallChoir } from '../../src/lib/arrangementAdvisor';
import { generateArrangementVersion } from '../../src/lib/arrangementVersions';
import { createProjectBundle } from '../../src/lib/projectBundle';
import type { ListeningChange } from '../../src/lib/listeningMarks';

async function openSheet(page: Page) {
  const source = recording(120);
  const draft = recommendDraft(source, source.parts[0], { ...smallChoir, Solo: 2, S: 2, A: 2, VP: 1 });
  const { project: arrangement } = generateArrangementVersion(source, draft);
  const archive = await createProjectBundle(
    { source, arrangement, active: 'arrangement', savedAt: source.updatedAt },
    false,
  );
  const sha = createHash('sha256').update(archive).digest('hex');
  await page.route('**/output/auditions/voices.coro', (route) =>
    route.fulfill({ body: Buffer.from(archive) }),
  );
  const journal = new Map<string, ListeningChange>();
  let offline = false;
  await page.route('**/api/listening/*', (route) => {
    expect(route.request().url()).toMatch(new RegExp('/' + sha + '$'));
    if (offline) return route.abort('internetdisconnected');
    if (route.request().method() === 'GET')
      return route.fulfill({ json: { version: 1, score: sha, changes: [...journal.values()] } });
    const mark = route.request().postDataJSON();
    journal.set(mark.id, mark);
    return route.fulfill({ json: mark });
  });
  await page.goto(
    '/?audition=/output/auditions/voices.coro&sha256=' + sha + '&review=1&at=4.5&origin=2&through=3',
  );
  await expect(page.getByText('本机自动保存')).toBeVisible();
  return {
    sha,
    journal,
    disconnect(value: boolean) {
      offline = value;
    },
  };
}

test('mark several voices on a checked score and recover an offline press after a reload', async ({
  page,
}) => {
  const { sha, journal, disconnect } = await openSheet(page);
  for (const k of 'satbov') await page.keyboard.down(k);
  await page.keyboard.down('s');
  for (const k of 'satbov') await page.keyboard.up(k);
  await expect(page.getByText('本机已保存')).toBeVisible();
  expect(journal.size).toBe(6);
  const points = [...journal.values()].map((row) => row.point!);
  expect(points.map((m) => m.section).sort()).toEqual([...'ABOSTV']);
  expect(points.every((m) => m.bar === 2 && m.referenceBar === 1 && m.beatInBar === 1.5)).toBe(true);
  await expect(page.locator('.listening-pin')).toHaveCount(9);
  const memo = page.getByRole('textbox', { name: /备注/ });
  await memo.pressSequentially('satbov');
  await memo.press('Enter');
  await expect(page.locator('#lr-journal li')).toHaveCount(6);
  await expect(page.getByText('本机已保存')).toBeVisible();
  disconnect(true);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('v');
  await expect(page.getByText('仅存浏览器')).toBeVisible();
  await page.reload();
  await expect(page.locator('#lr-journal li')).toHaveCount(7);
  await expect(page.getByText('仅存浏览器')).toBeVisible();
  disconnect(false);
  await page.getByLabel('重试同步').click();
  await expect(page.getByText('本机已保存')).toBeVisible();
  expect(journal.size).toBe(7);
  const pending = page.waitForEvent('download');
  await page.getByLabel('导出听评 JSON').click();
  const data = JSON.parse(await readFile(await (await pending).path(), 'utf8'));
  expect(data.score).toBe(sha);
  expect(data.marks).toHaveLength(7);
  expect(data.marks.at(-1).point).toMatchObject({ section: 'V', bar: 3, beat: 8, from: 6, to: 10 });
  expect(data.marks.some((m: ListeningChange) => m.point?.memo === 'satbov')).toBe(true);
  await page.getByLabel('返回工作台').click();
  await page.getByLabel('看谱听评').click();
  await expect(page.locator('#lr-journal li')).toHaveCount(7);
});

test.describe('phone', () => {
  test.use({ hasTouch: true, viewport: { width: 360, height: 720 } });

  test('records both fingers on contact and allows opening an older entry for replay', async ({ page }) => {
    const { journal } = await openSheet(page);
    const touch = await page.context().newCDPSession(page);
    const points = await page
      .locator('.lr-keys button:is([data-section=S],[data-section=B])')
      .evaluateAll((keys) =>
        keys.map((el, id) => {
          const box = el.getBoundingClientRect();
          return { id, x: box.x + box.width / 2, y: box.y + box.height / 2 };
        }),
      );
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points });
    await expect(page.getByText('本机已保存')).toBeVisible();
    expect([...journal.values()].map((e) => e.point?.section).sort()).toEqual(['B', 'S']);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.getByLabel('下一小节').tap();
    await page.getByLabel('下一小节').tap();
    await page.getByLabel('标记VP V').tap();
    await page.locator('.lr-toggle').tap();
    await expect(page.locator('#lr-journal li')).toHaveCount(3);
    await expect(page.getByText('本机已保存')).toBeVisible();
    expect([...journal.values()].find((e) => e.point?.section === 'V')?.point).toMatchObject({
      bar: 4,
      referenceBar: null,
    });
    await page.locator('.lr-location').last().tap();
    await expect(page.getByRole('textbox', { name: /备注/ })).toBeVisible();
    await page.getByTitle('从前两拍听到后两拍').tap();
    await expect(page.locator('#lr-journal')).toBeHidden();
    await expect(page.getByLabel('暂停', { exact: true })).toBeVisible();
  });
});
