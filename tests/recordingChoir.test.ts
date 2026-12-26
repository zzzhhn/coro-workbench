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
