import { expect, it } from 'vitest';
import { recording } from './fixtures/vocalRecording';
import { recommendDraft, smallChoir } from '../src/lib/arrangementAdvisor';
import { generateArrangementVersion } from '../src/lib/arrangementVersions';
import { addBaritone } from '../src/lib/baritone';
import { recordingChoir } from '../src/lib/recordingChoir';
import { fitRanges } from '../src/lib/arrangementFeedback';

it('does not apply the bass range to a legacy baritone line', () => {
  const source = recording(96);
  const { project } = generateArrangementVersion(source, recommendDraft(source, source.parts[0], smallChoir));
  const bass = project.parts.find((v) => v.role === 'bass')!;
  const middle = {
    ...project.parts[2],
    id: 'voice-b2',
    shortName: 'Bar.',
    name: 'Baritone · 男中',
    notes: [],
  };
  project.parts.splice(project.parts.indexOf(bass), 0, middle);
  project.arrangement!.options.ensemble = { ...smallChoir, Bar: 1, ranges: { B: [40, 50], Bar: [49, 62] } };
  fitRanges(project);
  expect(middle.range).toEqual([49, 62]);
  expect(bass.range).toEqual([40, 50]);
});

it('distinguishes repeated overlapping phrases from a few pickups and respects a chosen roster', () => {
  const p = recording(120);
  const [lead, guide] = p.parts;
  expect(recommendDraft(p, lead).ensemble).toEqual({ ...smallChoir, VP: 1 });
  const data = p.source.analysis!.independentVocals!;
  guide.notes = [4, 16, 28].map((start) => ({ ...guide.notes[0], id: 'reply-' + start, start, duration: 2 }));
  data.phrases = guide.notes.map((n) => ({
    branch: 'backing',
    kind: 'duet',
    anchors: structuredClone(lead.notes.filter((m) => m.start >= n.start && m.start < n.start + 2)),
    backingAnchors: [{ ...n }],
    notes: [
      {
        id: n.id,
        start: n.start,
        duration: 2,
        midi: 72,
        sourceStartMs: n.start * 500,
        sourceEndMs: n.start * 500 + 1000,
        supportFrames: 80,
        pairedFrames: 70,
      },
    ],
  }));
  const duet = recommendDraft(p, lead);
  expect(duet.ensemble).toEqual({ ...smallChoir, Solo: 2, S: 2, A: 2, VP: 1 });
  expect(recommendDraft(p, lead, smallChoir).ensemble).toEqual(smallChoir);
  p.tempo = 80;
  expect(recordingChoir(p, lead)?.profile.Solo).toBe(1);
  p.tempo = 120;
  // If the lead releases after one beat, the second beat of a held answer
  // doesn't count as a duet, even with a valid matching guide.
  const tail = structuredClone(p);
  tail.parts[0].notes = tail.parts[0].notes.filter((n) => n.start % 4 < 1);
  for (const layer of tail.source.analysis!.independentVocals!.phrases) layer.anchors.pop();
  expect(recordingChoir(tail, tail.parts[0])?.profile.Solo).toBe(1);
  guide.notes[0].origin = 'manual';
  expect(recordingChoir(p, lead)?.profile.Solo).toBe(1);
});

it('divides the upper desk for sparse counterlines with recurring responses, not for empty bars', () => {
  const p = recording(120);
  // Five distinct active bars out of 36 fall below the density threshold.
  p.measures *= 3;
  p.chords = [0, 48, 96].flatMap((offset) => p.chords.map((c) => ({ ...c, start: c.start + offset })));
  for (const v of p.parts) {
    v.notes = [0, 48, 96].flatMap((offset) =>
      v.notes.map((n) => ({ ...n, id: n.id + '-' + offset, start: n.start + offset })),
    );
  }
  const [lead, guide] = p.parts;
  const layers = p.source.analysis!.independentVocals!;
  const example = guide.notes[0];
  guide.notes = [];
  layers.phrases = [4, 24, 36, 58, 90].map((start, index) => {
    const reply = index >= 3;
    const notes = (reply ? [0, 0.5] : [0]).map((offset) => ({
      ...example,
      id: 'layer-' + (start + offset),
      start: start + offset,
      midi: offset ? 71 : 69,
      duration: reply ? 0.5 : index ? 1 : 2,
    }));
    guide.notes.push(...notes);
    return {
      branch: 'backing',
      kind: reply ? 'response' : 'duet',
      backingAnchors: structuredClone(notes),
      anchors: structuredClone(
        lead.notes.filter((n) => n.start >= start && n.start < start + notes[0].duration),
      ),
      notes: notes.map((n) => ({
        ...n,
        sourceStartMs: n.start * 500,
        sourceEndMs: (n.start + n.duration) * 500,
        supportFrames: 12,
        pairedFrames: reply ? 0 : 10,
      })),
    };
  });
  expect(recommendDraft(p, lead).ensemble).toEqual({ ...smallChoir, S: 2, VP: 1 });
  expect(recommendDraft(p, lead, smallChoir).ensemble).toEqual(smallChoir);
  layers.phrases.pop();
  expect(recommendDraft(p, lead).ensemble).toEqual({ ...smallChoir, VP: 1 });
});

it('releases the baritone on the beat before a low tenor answer instead of losing both downbeats', () => {
  const source = recording(82);
  const options = recommendDraft(source, source.parts[0], smallChoir);
  const { project } = generateArrangementVersion(source, options);
  project.arrangement!.options = {
    ...options,
    recordingFeel: 'strummed',
    ensemble: { ...smallChoir, Bar: 1 },
  };
  project.chords = [{ symbol: 'Bb7', start: 0, duration: 4, pitches: [46, 50, 53, 56] }];
  const note = (id: string, midi: number, start = 0) => ({
    id,
    start,
    duration: 4 - start,
    midi,
    velocity: 0.65,
  });
  for (const v of project.parts) v.notes = [];
  project.parts[0].notes = [note('lead', 70)];
  project.parts[1].notes = [note('top', 62)];
  project.parts[3].notes = [note('response', 49, 1.5)];
  project.parts.find((v) => v.role === 'bass')!.notes = [note('pluck-b-0', 46)];
  const existing = structuredClone(project.parts);
  addBaritone(project);
  expect(project.parts.filter((v) => v.shortName !== 'Bar.')).toEqual(existing);
  const bar = project.parts.find((v) => v.shortName === 'Bar.');
  expect(bar?.notes).toMatchObject([{ start: 0, duration: 1 }]);
  expect([50, 53, 56, 58]).toContain(bar!.notes[0].midi);
});

it('counts recurring soft backbeats when reliable kicks support the same drum stem', () => {
  const p = recording();
  const kit = p.parts.find(v => v.role === 'percussion')!;
  kit.sourceId = 'drums';
  const hit = (start: number, midi: number, velocity: number) => ({
    ...kit.notes[0], id: 'hit-' + start, start, midi, velocity,
  });
  const kicks = [16, 24, 32].map(t => hit(t, 36, 0.8));
  const snaps = [1, 3, 5, 7, 9, 11].map(t => hit(t, 38, 0.34));
  kit.notes = [...snaps, ...kicks];
  const before = JSON.stringify(p);
  const choose = () => recordingChoir(p, p.parts[0])!.profile.VP;
  expect(choose()).toBe(1);
  expect(JSON.stringify(p)).toBe(before);
  kit.notes = [...snaps.slice(1), ...kicks];
  expect(choose()).toBe(0);
  kit.notes = [...snaps, ...kicks.slice(1)];
  expect(choose()).toBe(0);
  kit.notes = [...snaps.map(n => ({ ...n, start: n.start + 0.5 })), ...kicks];
  expect(choose()).toBe(0);
  kit.notes = [...snaps, ...kicks];
  kit.muted = true;
  expect(choose()).toBe(0);
  kit.muted = false;
  kit.roleSource = 'manual';
  expect(choose()).toBe(0);
});
