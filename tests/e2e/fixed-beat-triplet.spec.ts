import { test, expect } from '@playwright/test';
import { createBlankProject } from '../../src/lib/demo';
import { exportedProject } from './workspace-helpers';

test('one-beat triplet keeps the landing, can be heard independently, and requires a deliberate edit', async ({
  page,
}) => {
  const p = createBlankProject();
  p.source.kind = 'audio';
  p.timeSignature = [3, 4];
  p.tempo = 105;
  p.parts = p.parts.slice(0, 1);
  const part = p.parts[0];
  part.id = 'game-vocals';
  part.name = '分离人声 · 快句复核';
  part.role = 'lead';
  part.instrument = 'choir_aahs';
  part.program = 52;
  part.notes = [
    [0, 0.25, 60],
    [0.25, 0.5, 62],
    [0.75, 0.25, 64],
    [1, 1, 62],
    [2, 1, 60],
  ].map(([start, duration, midi], i) => ({
    id: `n-${i}`,
    start,
    duration,
    midi,
    origin: 'transcribed',
    velocity: 0.7,
  }));
  await page.addInitScript(
    (source) =>
      localStorage.setItem(
        'coro.session.v1',
        JSON.stringify({ active: 'source', source, savedAt: source.updatedAt }),
      ),
    p,
  );
  await page.goto('/');
  const initial = await exportedProject(page);
  const ink = (i: number) => page.locator(`.notation [data-note-id="n-${i}"] .abcjs-notehead`).first();
  const modal = page.getByRole('dialog', { name: '一拍内三等分', exact: true });
  async function open() {
    await page.getByRole('button', { name: '一拍内三等分', exact: true }).click();
    await ink(0).click();
    await ink(2).click();
    await expect(modal).toBeVisible();
  }
  await open();
  await expect(
    modal.getByRole('img', { name: '三等分五线谱' }).locator('.abcjs-triplet').first(),
  ).toBeVisible();
  for (const frame of await modal.locator('figure svg').all()) {
    const relativeSpan = await frame.evaluate((svg) => {
      const heads = [...svg.querySelectorAll('.abcjs-notehead')].map((note) => note.getBoundingClientRect());
      return (heads.at(-1)!.right - heads[0].left) / svg.getBoundingClientRect().width;
    });
    expect(relativeSpan).toBeGreaterThan(0.35);
  }
  await modal.getByRole('button', { name: '听原写法', exact: true }).click();
  await expect(modal.getByRole('button', { name: '停止原写法' })).toHaveAttribute('aria-pressed', 'true');
  await modal.getByRole('button', { name: '听三等分', exact: true }).click();
  await expect(modal.locator('button[aria-pressed=true]')).toHaveCount(1);
  await modal.getByRole('button', { name: '保留原写法' }).click();
  expect((await exportedProject(page)).parts).toEqual(initial.parts);
  await open();
  await modal.getByRole('button', { name: '确认均分这一拍' }).click();
  const after = await exportedProject(page),
    changed = after.parts[0].notes;
  expect(changed.slice(0, 3).map((n) => n.start)).toEqual([0, 1 / 3, 2 / 3]);
  expect(changed.slice(0, 3).map((n) => n.duration)).toEqual([1 / 3, 1 / 3, 1 / 3]);
  expect(changed.slice(3)).toEqual(initial.parts[0].notes.slice(3));
  await expect(page.locator('.notation .abcjs-triplet').first()).toBeVisible();
  await page.getByRole('button', { name: '撤销', exact: true }).click();
  expect((await exportedProject(page)).parts).toEqual(initial.parts);
});
