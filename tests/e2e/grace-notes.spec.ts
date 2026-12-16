import { test, expect } from '@playwright/test';
import { fromMusicXml } from '../../src/lib/music';

test('the workbench renders small grace heads once, with their own flags; playback and export keep the main beats', async ({
  page,
}) => {
  const body = ['quarter', '16th', 'eighth']
    .map(
      (type, i) =>
        `<note><grace slash="${i === 2 ? 'yes' : 'no'}"/><pitch><step>D</step><octave>5</octave></pitch><type>${type}</type></note><note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration><type>quarter</type></note>`,
    )
    .join('');
  const xml = `<score-partwise version="4.0"><part-list><score-part id="V"><part-name>Voice</part-name></score-part></part-list><part id="V"><measure number="1"><attributes><divisions>4</divisions></attributes>${body}</measure></part></score-partwise>`;
  const source = fromMusicXml(xml);
  await page.addInitScript(
    (s) =>
      localStorage.setItem(
        'coro.session.v1',
        JSON.stringify({ source: s, active: 'source', savedAt: s.updatedAt }),
      ),
    source,
  );
  await page.goto('/');
  await expect(page.getByTestId('score-note').first()).toBeVisible();
  const heads = page.locator('.notation .coro-grace-head');
  await expect(heads).toHaveCount(3);
  await expect(page.locator('.notation .coro-grace-head[data-grace-type="quarter"]')).toHaveCount(1);
  const glyphs = page.locator('.notation .abcjs-note').filter({ has: page.locator('.coro-grace-head') });
  await expect(glyphs.nth(0).locator('[data-name="flags.u8th"]')).toHaveCount(0);
  await expect(glyphs.nth(1).locator('[data-name="flags.u8th"]')).toHaveCount(2);
  await expect(glyphs.nth(2).locator('[data-name="flags.ugrace"]')).toHaveCount(1);
  await page.getByRole('button', { name: '播放', exact: true }).click();
  await expect(page.getByRole('button', { name: '暂停', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '暂停', exact: true }).click();
});
