import { expect, it } from 'vitest';
import { recording } from './fixtures/vocalRecording';
import { sampleRequests } from '../src/lib/audio';
import { performanceNotes } from '../src/lib/performance';
import { initialArrangementOptions } from '../src/lib/arrangementDefaults';
import { inspectArrangement } from '../src/lib/arrange';
import { connectVowelTurns, keepRecordedTurns, turnEnvelope } from '../src/lib/vowelTurns';
import type { NoteEvent } from '../src/lib/types';

function phrase() {
  const p = recording(100);
  const part = p.parts[0];
  p.parts = [part];
  part.instrument = 'pop_voice';
  part.id = 'game-vocals';
  const a: NoteEvent = { id:'a', start:1, duration:.5, midi:62, velocity:.7, origin:'transcribed', slurTo:'b', sourceRef:'v1' };
  const b: NoteEvent = { ...a, id:'b', start:1.5, duration:1, midi:64, slurTo:undefined, sourceRef:'v1-turn' };
  part.notes = [a, b];
  const anchors = [
    { noteId:'v1', midi:62, startMs:620, endMs:908 },
    { noteId:'v1-turn', midi:64, startMs:908, endMs:1520 },
  ];
  p.source.analysis!.leadEventAnchors = {
    version:'lead-event-anchors-1', partId:'game-vocals', uploadSha256:'a'.repeat(64), notes:anchors,
  };
  return { p, part, a, b, anchors };
}

it('preloads one sustained vowel, even when seeking into its landing, and keeps both written notes', () => {
  const { p, part } = phrase();
  const snapshot = structuredClone(p);
  const attack = sampleRequests(p, { from:1, to:1.25 });
  expect(attack).toHaveLength(1);
  expect(sampleRequests(p)).toEqual(attack);
  expect(sampleRequests(p, { from:2, to:2.25 })).toEqual(attack);
  expect(performanceNotes(part, p.tempo).map(n=>n.midi)).toEqual([62,64]);
  expect(p).toEqual(snapshot);
});

it('arrives at the second pitch on its own beat, including loop entry and a clip ending before the bend', () => {
  const { p, part } = phrase();
  const [held] = connectVowelTurns(p, part, part.notes);
  expect(held.duration).toBe(1.5);
  const bend = turnEnvelope(held, 0, .9)!;
  expect(bend[0].seconds).toBeGreaterThan(.24);
  expect(bend.at(-1)!.seconds).toBeCloseTo(.3);
  expect(bend.at(-1)!.cents).toBe(200);
  expect(turnEnvelope(held, 0, .18)).toBeUndefined();
  expect(turnEnvelope(held, .29, .5)![0].cents).toBeGreaterThan(0);
  expect(turnEnvelope(held, .3, .6)).toEqual([{ seconds:0, cents:200 }]);
});

it.each(['manual', 'gap', 'slur', 'pitch', 'stale', 'duplicate', 'word', 'accent', 'layer', 'staff', 'chord', 'rest', 'ordinary'])(
  'preserves separate attacks when a recorded turn cannot be established: %s', change => {
    const { p, part, a, b, anchors } = phrase();
    if (change === 'manual') b.origin = 'manual';
    if (change === 'gap') b.start += .25;
    if (change === 'slur') a.slurTo = 'missing';
    if (change === 'pitch') b.midi = 65;
    if (change === 'stale') anchors[0].endMs -= 100;
    if (change === 'duplicate') anchors.push(anchors[0]);
    if (change === 'word') b.lyric = 'ah';
    if (change === 'accent') b.articulation = 'accent';
    if (change === 'layer') b.vocalTask = 'countervoice';
    if (change === 'staff') b.staff = 2;
    if (change === 'chord') part.notes.push({ ...b, id:'other', midi:69 });
    if (change === 'rest') b.velocity = 0;
    if (change === 'ordinary') anchors[1].noteId = b.sourceRef = 'another';
    expect(connectVowelTurns(p, part, part.notes)).toEqual(part.notes);
  },
);

it('speaks one measured lyric on the approach before carrying the vowel to the next pitch', () => {
  const { p, part, a, b } = phrase();
  a.lyric = 'hello';
  const end = p.source.analysis!.leadEventAnchors!.notes[1];
  end.noteId = b.sourceRef = 'arbitrary';
  end.vowelFrom = 'v1';
  expect(sampleRequests(p)).toHaveLength(1);
  expect(connectVowelTurns(p, part, part.notes)).toHaveLength(1);
  b.lyric = 'hey';
  expect(connectVowelTurns(p, part, part.notes)).toHaveLength(2);
  delete b.lyric;
  end.vowelFrom = 'different';
  expect(connectVowelTurns(p, part, part.notes)).toHaveLength(2);
});

it('retains only a written turn through a form cut and rechecks it after edits and save', () => {
  const { p, part } = phrase();
  const draft = structuredClone(p);
  delete draft.source.analysis;
  draft.arrangement = { options: initialArrangementOptions(p,part), report: inspectArrangement(draft) };
  const line = draft.parts[0];
  expect(connectVowelTurns(draft, line, line.notes)).toHaveLength(2);
  keepRecordedTurns(p, draft, part.id);
  expect(draft.source.analysis).toBeUndefined();
  expect(JSON.stringify(draft.arrangement.recordedTurns)).not.toContain('startMs');
  const loaded = JSON.parse(JSON.stringify(draft)) as typeof draft;
  expect(connectVowelTurns(loaded, line, line.notes)).toHaveLength(1);
  line.notes[1].duration += .25;
  expect(connectVowelTurns(loaded, line, line.notes)).toHaveLength(2);
});
