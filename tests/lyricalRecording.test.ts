import { expect, it } from 'vitest';
import { recording } from './fixtures/vocalRecording';
import { recommendDraft, smallChoir } from '../src/lib/arrangementAdvisor';
import { generateRecommendedVersion } from '../src/lib/arrangementVersions';
import { validateProject } from '../src/lib/music';
import type { NoteEvent, ScoreProject } from '../src/lib/types';

function ballad() {
  const p = recording(72);
  const [lead, , bass] = p.parts;
  p.parts = [lead, bass];
  delete p.source.analysis!.independentVocals;
  p.measures = 8;
  const changes = [[48,52,55,59], [45,48,52,55], [50,53,57,60], [43,47,50,53]];
  p.chords = Array.from({length: 8}, (_, i) => ({
    start: i*4, duration: 4, pitches: changes[i%4], symbol: ['Cmaj7','Am7','Dm7','G7'][i%4],
  }));
  lead.notes = p.chords.flatMap((c, i) => [0,2,4,2,0,2,4].map((step, j): NoteEvent => ({
    id: 'word'+i+'-'+j, midi: [60,57,62,59][i%4]+step, start: c.start+j/2,
    duration: .5, velocity: .7, origin: 'transcribed',
  })));
  bass.notes = p.chords.map((c,i) => ({...bass.notes[i], start:c.start, duration:3.5, midi:c.pitches[0]-12}));
  return p;
}

function arrange(s: ScoreProject, transpose = 0) {
  const opts = recommendDraft(s, s.parts[0], smallChoir);
  return generateRecommendedVersion(s, { ...opts, transpose }).project;
}

it('preserves source identities across a measured vowel turn when assigning new Solo IDs', () => {
  const p = ballad();
  p.parts[0].id = 'game-vocals';
  const [a, b] = p.parts[0].notes;
  a.slurTo = b.id = a.id + '-turn';
  p.source.analysis!.leadEventAnchors = {
    version: 'lead-event-anchors-1', partId: 'game-vocals', uploadSha256: 'a'.repeat(64),
    notes: [a, b].map((n, i) => ({ noteId: n.id, midi: n.midi!, startMs: i*410, endMs: (i+1)*410 })),
  };
  const saved = structuredClone(p);
  const [head, tail] = arrange(p).parts[0].notes;
  expect(head.id).not.toBe(a.id);
  expect(head.slurTo).toBe(tail.id);
  expect([head.sourceRef, tail.sourceRef]).toEqual([a.id, b.id]);
  expect(p).toEqual(saved);
});

it.each([0, 3])('opens an upper line after the lead attack in a fast text over slow chords (%i)', shift => {
  const p = ballad(), saved = structuredClone(p);
  const score = arrange(p, shift);
  expect(score.arrangement?.options.engine).toBe('lyrical');
  expect(score.parts[0].notes.map(n => [n.start, n.duration, n.midi])).toEqual(
    p.parts[0].notes.map(n => [n.start, n.duration, n.midi! + shift]));
  const upper = score.parts.find(v => v.id === 'voice-s')!.notes;
  for (const from of [0, 16]) {
    const line = upper.filter(n => n.start >= from && n.start < from + 16);
    expect(new Set(line.map(n => n.midi)).size).toBeGreaterThan(1);
    expect(line[0].start).toBeGreaterThan(from);
  }
  for (const n of upper) {
    expect(n.duration).toBeGreaterThanOrEqual(.5);
    expect(score.chords.filter(c => c.start < n.start+n.duration && c.start+c.duration > n.start)
      .every(c => c.pitches.some(m => (m-n.midi!)%12 === 0))).toBe(true);
    expect(n.start+n.duration).toBeLessThanOrEqual(4*Math.floor(n.start/4)+3.5);
  }
  expect(p).toEqual(saved);
  expect(validateProject(score)).toEqual([]);
});

it('counts adjacent short pitches against the entire supporting vowel', () => {
  const p = ballad();
  p.parts[0].notes = p.parts[0].notes.flatMap(n => n.start >= 1 && n.start < 2.5 ? [
    { ...n, midi:70, duration:.25 },
    { ...n, id:n.id+'-b', start:n.start+.25, midi:72, duration:.25 },
  ] : [n]);
  const score = arrange(p);
  const notes = score.parts.find(v => v.id === 'voice-s')!.notes.filter(n => n.start < 2.5 && n.start+n.duration > 1);
  expect(notes.length).toBeGreaterThan(0);
  expect(notes.every(n => ![69,71,73].includes(n.midi!))).toBe(true);
});

it('leaves a recorded two-attack reply audible and retires its reservation after an edit', () => {
  const p = ballad();
  const ref = recording(p.tempo);
  const guide = ref.parts[1];
  const data = ref.source.analysis!.independentVocals!;
  const entries = p.parts[0].notes.slice(3,5);
  guide.notes = entries.map(n => ({ ...n, id: 'back-'+n.id, midi: 67 }));
  data.phrases = [{
    kind: 'harmony', branch: 'backing', anchors: structuredClone(entries), backingAnchors: structuredClone(guide.notes),
    notes: guide.notes.map(n => ({
      id:n.id, start:n.start, duration:n.duration, midi:67, supportFrames:8, pairedFrames:6,
      sourceStartMs: Math.round(n.start * 60000 / p.tempo),
      sourceEndMs: Math.round((n.start+n.duration) * 60000 / p.tempo),
    })),
  }];
  p.parts.push(guide);
  p.source.analysis!.independentVocals = data;
  const score = () => generateRecommendedVersion(p, recommendDraft(p, p.parts[0], {...smallChoir, S:2})).project;
  const soprano = (s:ScoreProject) => s.parts.find(v => v.id === 'voice-s')!.notes
    .some(n => n.start < 2.5 && n.start+n.duration > 1.5);
  const take = score();
  expect(soprano(take)).toBe(false);
  expect(take.parts.flatMap(p => p.notes.filter(n => n.vocalTask === 'recorded-harmony').map(n => n.sourceRef)))
    .toEqual(guide.notes.map(n => n.id));
  guide.notes[0].midi = 65;
  expect(soprano(score())).toBe(true);
});
