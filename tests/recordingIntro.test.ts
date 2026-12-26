import { expect, it } from 'vitest';
import { recommendDraft } from '../src/lib/arrangementAdvisor';
import { generateRecommendedVersion } from '../src/lib/arrangementVersions';
import { validateProject } from '../src/lib/music';
import { recording } from './fixtures/vocalRecording';

// A silent count, a four-bar vamp played twice, then the verse. Two isolated
// calls land on opposite sides of the join and must survive in both editions.
function vamp() {
  const p = recording(90);
  const [lead, guide, bass, kit] = p.parts;
  p.chords = p.chords.slice(1);
  for (const c of p.chords) {
    if (c.start % 8 === 0) Object.assign(c, { symbol: 'F', pitches: [53, 57, 60] });
  }
  guide.notes = [];
  bass.notes = bass.notes.filter((n) => n.start >= 4);
  kit.notes = kit.notes.filter((n) => n.start >= 4);
  for (const n of kit.notes) n.lyric = n.midi === 36 ? 'dum' : n.midi === 38 ? 'ka' : 'ts';
  for (const n of bass.notes) if (n.start % 8 === 0) n.midi = 41;
  lead.notes = lead.notes.filter((n) => n.start === 12 || n.start === 32 || n.start >= 36);
  return p;
}

it('joins equivalent phases, protects both pickups and can return to the uncut take', () => {
  const p = vamp();
  const input = structuredClone(p);
  const options = recommendDraft(p, p.parts[0]);
  const { project } = generateRecommendedVersion(p, options);
  expect(project.arrangement!.measureMap).toEqual([2, 3, 4, 9, 10, 11, 12]);
  expect(project.arrangement!.plan!.sections[0]).toMatchObject({ startBar: 1, kind: 'intro', bars: 4 });
  expect(project.parts[0].notes.slice(0, 3).map((n) => n.start)).toEqual([8, 12, 16]);
  expect(validateProject(project)).toEqual([]);
  expect(p).toEqual(input);
  const full = generateRecommendedVersion(p, { ...options, recordingIntro: undefined }).project;
  expect(full.measures).toBe(12);
  expect(full.parts[0].notes.map((n) => n.start)).toEqual(p.parts[0].notes.map((n) => n.start));
  full.arrangement!.locks = [{ first: 6, last: 6 }];
  expect(() => generateRecommendedVersion(p, options, full)).toThrow(/锁定/);
});

it.each(['melody', 'guide', 'bass', 'chord', 'written drum', 'new syllable'])(
  'keeps changed material in the second pass: %s',
  (what) => {
    const p = vamp();
    const [lead, guide, bass, kit] = p.parts;
    const earlier = recommendDraft(p, lead);
    if (what === 'melody') lead.notes.splice(1, 0, { ...lead.notes[0], id: 'ad-lib', start: 24 });
    if (what === 'guide') guide.notes.push({ ...lead.notes[0], id: 'reply', start: 21 });
    if (what === 'bass') bass.notes.find((n) => n.start === 24)!.midi = 33;
    if (what === 'chord') Object.assign(p.chords[5], { symbol: 'Fm', pitches: [53, 56, 60] });
    if (what === 'written drum') kit.notes.find((n) => n.start === 24)!.origin = 'manual';
    if (what === 'new syllable') kit.notes.find((n) => n.start === 24)!.lyric = 'ts';
    expect(recommendDraft(p, lead).recordingIntro).toEqual({ empty: 1 });
    expect(() => generateRecommendedVersion(p, earlier)).toThrow(/前奏/);
  },
);

it('does not cut a count with a real pickup or prescribe a vamp for a different meter', () => {
  const p = vamp();
  p.parts[3].notes.unshift({ ...p.parts[3].notes[0], id: 'pickup', start: 3.5 });
  expect(recommendDraft(p, p.parts[0]).recordingIntro).toBeUndefined();
  p.parts[3].notes.shift();
  p.timeSignature = [6, 8];
  expect(recommendDraft(p, p.parts[0]).recordingIntro?.repeat).toBeUndefined();
});
