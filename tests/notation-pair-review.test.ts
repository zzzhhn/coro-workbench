import { expect, it } from 'vitest';
import { createBlankProject } from '../src/lib/demo';
import { modifyNote } from '../src/lib/editor';
import { leadNotesForPolicy, markRejectedLeadRange } from '../src/lib/leadOwnership';
import { pairAudition, selectNotationPairs } from '../src/lib/notationPairReview';
import { validateProject } from '../src/lib/music';

function setup() {
  const p = createBlankProject();
  p.source.kind = 'audio';
  p.tempo = 120;
  p.originalAudio = {
    name: 'raw',
    url: '/api/audio/' + 'a'.repeat(32) + '/original.wav',
    duration: 12,
    tempo: 120,
    offsetSeconds: 0,
  };
  const upload = 'f'.repeat(64),
    vocals = 'b'.repeat(64),
    key = 'game-0~game-1';
  p.parts[0].id = 'game-vocals';
  p.parts[0].notes = [{ id: key, start: 8, duration: 0.5, midi: 67, velocity: 0.7, origin: 'transcribed' }];
  p.source.analysis = {
    transforms: [],
    game: { inference: { sourceSha256: vocals } },
    leadEventAnchors: {
      version: 'lead-event-anchors-1',
      partId: 'game-vocals',
      uploadSha256: upload,
      notes: [{ noteId: key, midi: 67, startMs: 4040, endMs: 4350 }],
    },
    notationPairReview: {
      version: 'vocal-pair-review-1',
      uploadSha256: upload,
      sourceVocalSha256: vocals,
      partId: 'game-vocals',
      pairs: [
        {
          noteId: key,
          startBeat: 8,
          durationBeats: 0.5,
          midi: 67,
          raw: [
            { id: 'game-0', midi: 65, startMs: 4040, endMs: 4140 },
            { id: 'game-1', midi: 67, startMs: 4140, endMs: 4350 },
          ],
        },
      ],
    },
  };
  return p;
}
it('only audits the host in range and keeps the raw clock and the veto, even on the include-unverified setting', () => {
  const p = markRejectedLeadRange(setup(), 3, 3),
    copy = structuredClone(p);
  const rows = selectNotationPairs(p, 3, 3);
  expect(rows).toHaveLength(1);
  expect(selectNotationPairs(p, 2, 2)).toEqual([]);
  const r = rows[0],
    two = pairAudition(p, r, 'raw'),
    one = pairAudition(p, r, 'merged');
  expect(two.parts[0].notes.map((n) => n.midi)).toEqual([65, 67]);
  expect(one.parts[0].notes.map((n) => n.midi)).toEqual([67]);
  expect(two.parts[0].notes[0].start).toBeCloseTo(8.08, 9);
  expect(one.parts[0].notes[0].start).toBeCloseTo(8.08, 9);
  expect(two.parts[0].notes[1].start + two.parts[0].notes[1].duration).toBeCloseTo(8.7, 9);
  expect(one.parts[0].notes[0].start + one.parts[0].notes[0].duration).toBeCloseTo(8.7, 9);
  expect(validateProject(two)).toEqual([]);
  expect(validateProject(one)).toEqual([]);
  expect(leadNotesForPolicy(p, 'game-vocals', 'include-unverified')).toEqual([]);
  expect(p).toEqual(copy);
});
it('does not reuse a stale, ambiguous or unrelated summary as evidence of a current writing decision', () => {
  const p = setup(),
    t = { partId: 'game-vocals', noteId: 'game-0~game-1' };
  expect(selectNotationPairs(modifyNote(p, t, { lyric: 'ah' }), 3, 3)).toHaveLength(1);
  for (const patch of [
    { midi: 65 },
    { start: 8.25 },
    { ornament: 'trill' as const },
    { graceBefore: [{ midi: 65, slash: true }] },
  ])
    expect(selectNotationPairs(modifyNote(p, t, patch), 3, 3)).toEqual([]);
  const q = structuredClone(p);
  q.source.analysis!.notationPairReview!.pairs[0].raw[0].endMs = 4650;
  expect(selectNotationPairs(q, 3, 3)).toEqual([]);
  const other = structuredClone(p);
  other.source.analysis!.notationPairReview!.sourceVocalSha256 = '2'.repeat(64);
  expect(selectNotationPairs(other, 3, 3)).toEqual([]);
  const repeated = structuredClone(p);
  repeated.source.analysis!.notationPairReview!.pairs.push(
    repeated.source.analysis!.notationPairReview!.pairs[0],
  );
  expect(selectNotationPairs(repeated, 3, 3)).toEqual([]);
});
