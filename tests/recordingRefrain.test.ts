import { expect, it } from 'vitest';
import { recording } from './fixtures/vocalRecording';
import { recommendDraft, smallChoir } from '../src/lib/arrangementAdvisor';
import { generateArrangementVersion } from '../src/lib/arrangementVersions';
import { shareAttacks } from '../src/lib/recordingRefrain';
import type { NoteEvent } from '../src/lib/types';

function refrain(shift = 0) {
  const s = recording(96);
  const [lead, backing] = s.parts;
  const p = generateArrangementVersion(s, {
    ...recommendDraft(s, lead, { ...smallChoir, S: 2 }), transpose: shift,
  }).project;
  const [top, low, answer] = ['voice-s', 'voice-s2', 'voice-a'].map(id => p.parts.find(v => v.id === id)!);
  p.parts.forEach(v => { v.notes = []; });
  const at = (start: number, midi: number, duration: number): NoteEvent => ({
    id: 'guide-' + start, start, midi, duration, velocity: .7, origin: 'transcribed',
  });
  lead.notes = [at(0, 60, .5), at(.5, 64, 1)];
  backing.notes = lead.notes.map(n => ({ ...n, id: 'back-' + n.id }));
  const solo = p.parts.find(v => v.role === 'lead')!;
  const updateSolo = () => { solo.notes = lead.notes.map(n => ({ ...n, midi: n.midi! + shift })); };
  updateSolo();
  const pad = { ...at(0, 72 + shift, 3.5), id: 'pad', origin: 'arranged' as const };
  top.notes = [pad];
  const bars = [{ sustained: true }];
  const run = (protectedSection = false, playable = true) => shareAttacks(s, lead, p, bars,
    new Map([[pad, 3.5]]), protectedSection ? [{ start: 1, end: 3 }] : [], () => playable);
  return { s, p, lead, backing, top, low, answer, updateSolo, solo, bars, run };
}

it.each([0, -2, 2])('shares the text without presenting a new harmony as another singer in the recording (%i)', shift => {
  const { s, p, top, low, solo, run } = refrain(shift);
  const before = structuredClone([s, solo]);
  run();
  expect([s, solo]).toEqual(before);
  expect(low.notes.map(n => n.start)).toEqual([0, .5]);
  expect(top.notes.at(-1)!.start + top.notes.at(-1)!.duration).toBe(3.5);
  for (const [i, n] of low.notes.entries()) {
    const m = top.notes[i];
    expect(m.midi!).toBeGreaterThan(n.midi!);
    for (const v of [m, n]) {
      expect(v.vocalTask).toBe('upper-answer');
      expect(v.sourceRef).toBeUndefined();
      expect(p.chords[0].pitches.some(t => (v.midi! - t) % 12 === 0)).toBe(true);
      expect(Math.abs(v.midi! - solo.notes[i].midi!)).toBeGreaterThan(1);
    }
  }
});

it.each(['edit', 'stale', 'gap', 'reserved', 'occupied', 'no air', 'detached'])('leaves space for the original lines: %s', mode => {
  const { s, p, backing, low, run, bars } = refrain();
  if (mode === 'edit') backing.notes[1].origin = 'manual';
  if (mode === 'stale') s.source.analysis!.rhythm!.offsetSeconds += .3;
  if (mode === 'gap') backing.notes[1].start += .25;
  if (mode === 'occupied') low.notes.push({ ...backing.notes[1], origin: 'manual' });
  if (mode === 'detached') bars[0].sustained = false;
  const before = structuredClone(p.parts);
  run(mode === 'reserved', mode !== 'no air');
  expect(p.parts).toEqual(before);
});

it.each([true, false])('requires a seated answer to continue the pulse across a change of chord (answer: %s)', seated => {
  const { s, p, lead, backing, top, low, answer, updateSolo, run } = refrain();
  lead.notes[1].duration = .5;
  updateSolo();
  backing.notes = [67, 69, 60, 64].map((midi, i) => ({
    ...backing.notes[0], id: 'syl-' + i, midi, start: i / 2, duration: .5,
  }));
  if (seated) answer.notes = backing.notes.slice(2).map(n => ({
    ...n, id: 'heard-' + n.id, sourceRef: n.id, origin: 'arranged', vocalTask: 'recorded-harmony',
  }));
  p.chords = [
    { start: 0, duration: 1.25, symbol: 'C6', pitches: [48, 52, 55, 57] },
    { start: 1.25, duration: 2.75, symbol: 'Am7', pitches: [45, 48, 52, 55] },
  ];
  const before = structuredClone([s, answer]);
  run();
  expect([s, answer]).toEqual(before);
  expect(low.notes.map(n => n.start)).toEqual(seated ? [0, .5, 1, 1.5] : []);
  if (!seated) return;
  for (const v of [top, low]) {
    const note = v.notes.find(n => n.start < 1.25 && n.start + n.duration > 1.25)!;
    expect(note.sourceRef).toBeUndefined();
    expect(p.chords.every(c => c.pitches.some(t => (note.midi! - t) % 12 === 0))).toBe(true);
  }
});
