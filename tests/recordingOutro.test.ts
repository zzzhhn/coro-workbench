import { expect, it } from 'vitest';
import { recommendDraft } from '../src/lib/arrangementAdvisor';
import { generateRecommendedVersion } from '../src/lib/arrangementVersions';
import { validateProject } from '../src/lib/music';
import { narrationBoundary } from '../src/lib/recordingOutro';
import { recording } from './fixtures/vocalRecording';

function spokenEnding() {
  const p = recording(90);
  const [lead, , bass, drums] = p.parts;
  for (const n of lead.notes) {
    if (n.start >= 32) {
      n.vocalDelivery = 'spoken';
      delete n.lyric;
    }
  }
  // Keep a mid-song break and the final band release under the first word.
  lead.notes[7].vocalDelivery = 'spoken';
  for (const v of [bass, drums]) v.notes = v.notes.filter(n => n.start <= 32);
  return p;
}

it('keeps the final instrumental bar, omits the voice-over and can restore it without re-analysis', () => {
  const p = spokenEnding();
  const input = structuredClone(p);
  const options = recommendDraft(p, p.parts[0]);
  expect(options.omitNarrationAfter).toBe(8);
  const take = generateRecommendedVersion(p, options).project;
  const full = generateRecommendedVersion(p, { ...options, omitNarrationAfter: undefined }).project;
  expect(take.measures).toBe(8);
  expect(take.arrangement!.measureMap).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(take.parts[0].notes.filter(n => n.vocalDelivery === 'spoken')).toHaveLength(1);
  expect(full.parts[0].notes.filter(n => n.vocalDelivery === 'spoken')).toHaveLength(13);
  expect(full.measures).toBe(12);
  for (const part of take.parts) {
    expect(part.notes.every(n => n.start + n.duration <= 32)).toBe(true);
    const uncut = full.parts.find(v => v.id === part.id)!;
    expect(part.notes.filter(n => n.start + n.duration < 32)).toEqual(
      uncut.notes.filter(n => n.start + n.duration < 32),
    );
  }
  expect(validateProject(take)).toEqual([]);
  expect(p).toEqual(input);
  full.arrangement!.locks = [{ first: 9, last: 9 }];
  expect(() => generateRecommendedVersion(p, options, full)).toThrow(/锁定/);
});

it.each(['tieTo', 'slurTo'] as const)('keeps a %s from the band into the spoken ending', link => {
  const p = spokenEnding();
  const part = p.parts[1];
  const after = { ...part.notes[0], id: 'continuation', start: 32, duration: 1 };
  part.notes.push({ ...after, id: 'line', start: 31, [link]: after.id }, after);
  expect(narrationBoundary(p, p.parts[0])).toBeUndefined();
});

it('uses the original clock across both cuts and never accepts a stale last bar', () => {
  const p = spokenEnding();
  for (const part of p.parts) part.notes = part.notes.filter(n => n.start >= 4);
  p.chords = p.chords.slice(1);
  const o = recommendDraft(p, p.parts[0]);
  expect(o.recordingIntro).toEqual({ empty: 1 });
  const score = generateRecommendedVersion(p, o).project;
  expect(score.arrangement!.measureMap).toEqual([2, 3, 4, 5, 6, 7, 8]);
  expect(validateProject(score)).toEqual([]);
  expect(() => generateRecommendedVersion(p, { ...o, omitNarrationAfter: 7 })).toThrow(/片尾/);
  delete p.parts[0].notes.at(-1)!.vocalDelivery;
  expect(() => generateRecommendedVersion(p, o)).toThrow(/片尾/);
});

it.each(['bass', 'kit', 'text', 'authored', 'short', 'sparse', 'pickup', 'later singing', 'another singer', 'written', 'rap'])(
  'protects music and manual decisions during speech (%s)', reason => {
    const p = spokenEnding();
    const [lead, , bass, drums] = p.parts;
    const last = lead.notes.at(-1)!;
    if (reason === 'bass') bass.notes = recording().parts[2].notes;
    if (reason === 'kit') drums.notes = recording().parts[3].notes;
    if (reason === 'text') last.lyric = 'stay';
    if (reason === 'authored') last.origin = 'manual';
    if (reason === 'short') lead.notes = lead.notes.filter(n => n.start < 40);
    if (reason === 'sparse') lead.notes = lead.notes.filter(n => n.start < 32 || n.start % 4 === 0);
    if (reason === 'pickup') lead.notes.find(n => n.start === 29)!.duration = 3.25;
    if (reason === 'later singing') delete last.vocalDelivery;
    if (reason === 'another singer') p.parts.push({ ...lead, id: 'answer', notes: [{ ...last, id: 'answer-1' }] });
    if (reason === 'written') p.source = { kind: 'midi', warnings: [] };
    if (reason === 'rap') for (const n of lead.notes) n.vocalDelivery = 'spoken';
    expect(narrationBoundary(p, lead)).toBeUndefined();
  },
);
