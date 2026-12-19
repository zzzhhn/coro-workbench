import { describe, expect, it } from 'vitest';
import { createDemoProject } from '../src/lib/demo';
import { generateArrangementVersion } from '../src/lib/arrangementVersions';
import { beatsPerBar } from '../src/lib/music';
import type { ArrangementOptions, ChordEvent, NoteEvent } from '../src/lib/types';

// One sustained syllable per chord used to hold Alto and Tenor across a change
// of harmony, so a chord's quality was never heard. The option re-articulates
// the inner voices and lets a resting voice enter on the new chord.
function source() {
  const project = createDemoProject();
  project.measures = 8;
  delete project.source.arrangementSections;
  const bar = beatsPerBar(project);
  const note = (start: number, midi: number, duration: number): NoteEvent =>
    ({ id: `n-${start}-${midi}`, midi, start, duration, velocity: .7, origin: 'manual' });
  const lead = project.parts[0], bass = project.parts[1];
  project.parts = [lead, bass];
  lead.notes = [];
  bass.notes = [];
  bass.role = 'bass';
  for (let i = 0; i < project.measures; i++) {
    // A plain quarter-note lead leaves the choir space underneath it.
    for (const beat of [0, 2]) lead.notes.push(note(i * bar + beat, 67 + (i % 2) * 2, 1));
    bass.notes.push(note(i * bar, i % 2 ? 43 : 48, 2), note(i * bar + 2, i % 2 ? 48 : 43, 2));
  }
  // Four chords, each two beats: a different quality every half bar, with one
  // common tone between each pair (the hardest case for a static inner voice).
  const chords: ChordEvent[] = [
    { symbol: 'Cm7', pitches: [48, 58, 63, 67], start: 0, duration: 2 },
    { symbol: 'Abmaj7', pitches: [44, 60, 63, 67], start: 2, duration: 2 },
    { symbol: 'Fm9', pitches: [41, 56, 60, 63, 67], start: 4, duration: 2 },
    { symbol: 'G7', pitches: [43, 59, 62, 65], start: 6, duration: 2 },
  ] as ChordEvent[];
  project.chords = Array.from({ length: project.measures / 2 }, (_, i) =>
    chords.map(chord => ({ ...chord, start: chord.start + i * 4, duration: chord.duration }))).flat();
  return project;
}

const pc = (n: number) => ((n % 12) + 12) % 12;

function options(overrides: Partial<ArrangementOptions> = {}): ArrangementOptions {
  const project = source();
  return { preset: 'solo-satb', engine: 'groove', style: 'pop', difficulty: 'medium', transpose: 0,
    leadPartId: project.parts[0].id, bassPartId: project.parts[1].id, percussion: false, ...overrides };
}

describe('harmony texture', () => {
  const base = generateArrangementVersion(source(), options()).project;

  it('is off by default: the saved options carry no harmonyTexture and output is unchanged', () => {
    expect(base.arrangement!.options.harmonyTexture).toBeUndefined();
    const explicit = generateArrangementVersion(source(), options({ harmonyTexture: 'static' })).project;
    expect(explicit.parts.map(part => part.notes)).toEqual(base.parts.map(part => part.notes));
  });

  it('states every chord change while the lead is singing', () => {
    const colored = generateArrangementVersion(source(), options({ harmonyTexture: 'colored' })).project;
    const at = (project: typeof colored, id: string, time: number) =>
      project.parts.find(part => part.id === id)!.notes
        .filter(note => note.midi !== null && note.start <= time + 1e-6 && note.start + note.duration > time + 1e-6)
        .map(note => pc(note.midi!));
    let before = 0, after = 0;
    for (const chord of colored.chords) {
      const time = chord.start + .02;
      const heard = ['voice-s', 'voice-a', 'voice-t', 'voice-b'].flatMap(id => at(colored, id, time));
      const missing = [...new Set(chord.pitches.map(pc))].filter(pitch => !heard.includes(pitch));
      const old = ['voice-s', 'voice-a', 'voice-t', 'voice-b'].flatMap(id => at(base, id, time));
      if (missing.length) after++;
      if ([...new Set(chord.pitches.map(pc))].filter(pitch => !old.includes(pitch)).length) before++;
    }
    expect(after).toBeLessThan(before);
  });

  it('never puts a semitone between two singers, and keeps the solo untouched', () => {
    const colored = generateArrangementVersion(source(), options({ harmonyTexture: 'colored' })).project;
    expect(colored.parts[0].notes).toEqual(base.parts[0].notes);
    expect(colored.chords).toEqual(base.chords);
    for (let beat = 0; beat < colored.measures * 4; beat += .25) {
      const pitches = ['voice-s', 'voice-a', 'voice-t', 'voice-b']
        .flatMap(id => colored.parts.find(part => part.id === id)!.notes
          .filter(note => note.midi !== null && note.start <= beat + 1e-6 && note.start + note.duration > beat + 1e-6)
          .map(note => note.midi!));
      for (let i = 0; i < pitches.length; i++)
        for (let j = i + 1; j < pitches.length; j++) expect(Math.abs(pitches[i] - pitches[j])).not.toBe(1);
    }
  });

  it('is reproducible and records the method', () => {
    const first = generateArrangementVersion(source(), options({ harmonyTexture: 'colored' })).project;
    const again = generateArrangementVersion(source(), options({ harmonyTexture: 'colored' }), first);
    expect(again.identical).toBe(true);
    expect(first.arrangement!.report.changes.some(text => text.includes('换和弦'))).toBe(true);
  });
});

it('enters the top voice in a bar whose lead never breathes', () => {
  // A run of short repeated syllables leaves no gap long enough for the old
  // answer rule, and the top voice used to sit out the whole bar — exactly
  // where the harmony is fullest. It now enters after the quietest opening.
  const project = source();
  const bar = 4;
  const lead = project.parts[0];
  lead.notes = [];
  for (let i = 0; i < 4; i++) for (const beat of [0, 1, 2, 3])
    lead.notes.push({ id: `run-${i}-${beat}`, midi: 62, start: i * bar + beat, duration: .5, velocity: .7, origin: 'manual' });
  const colored = generateArrangementVersion(project, options({ harmonyTexture: 'colored', sopranoEnsemble: 'choir' })).project;
  const plain = generateArrangementVersion(project, options()).project;
  const sung = (id: string, from: number, to: number) => colored.parts.find(part => part.id === id)!.notes
    .filter(note => note.midi !== null && note.start < to && note.start + note.duration > from)
    .reduce((sum, note) => sum + Math.min(to, note.start + note.duration) - Math.max(from, note.start), 0);
  expect(sung('voice-a', bar, 2 * bar)).toBeGreaterThan(0);
  expect(sung('voice-t', bar, 2 * bar)).toBeGreaterThan(0);
  // The top voice now covers the bar instead of dropping out of it.
  expect(sung('voice-s', bar, 2 * bar)).toBeGreaterThan(1);
  for (let beat = 0; beat < colored.measures * 4; beat += .25) {
    const pitches = ['voice-s', 'voice-a', 'voice-t', 'voice-b']
      .flatMap(id => colored.parts.find(part => part.id === id)!.notes
        .filter(note => note.midi !== null && note.start <= beat + 1e-6 && note.start + note.duration > beat + 1e-6)
        .map(note => note.midi!));
    for (const solo of lead.notes.filter(n => n.start <= beat + 1e-6 && n.start + n.duration > beat + 1e-6))
      for (const pitch of pitches) expect(Math.abs(pitch - solo.midi!)).not.toBe(1);
  }
  expect(sung('voice-s', bar, 2 * bar)).toBeGreaterThan(1);
  expect(generateArrangementVersion(project, options({ harmonyTexture: 'colored', sopranoEnsemble: 'choir' }), colored).identical).toBe(true);
});

it('honours an exposed vocal pickup and the first bass entrance even with chord support enabled', () => {
  const project = source();
  const bass = project.parts[1];
  bass.notes = bass.notes.filter(n => n.start >= 8 || n.start === 4);
  bass.notes[0].start = 4.5;
  bass.notes[0].duration = .5;
  for (const n of project.parts[0].notes) if (n.start < 4) n.vocalDelivery = 'spoken';
  for (const bassContinuity of ['source','chord'] as const) {
    const p = generateArrangementVersion(project, options({bassContinuity})).project;
    const bass = p.parts.find(part => part.id === 'voice-b')!.notes;
    expect(bass.find(n => n.midi !== null)?.start).toEqual(4.5);
    expect(bass.some(n => n.start === 6)).toBe(bassContinuity === 'chord');
    expect(p.parts[0].notes.filter(n => n.vocalDelivery)).toHaveLength(2);
  }
});

it('keeps space for a quiet spoken verse without deriving bass turns from speech pitch', () => {
  const project = source();
  project.source.arrangementSections = [{id:'verse', kind:'verse', label:'Verse', startBar:1,
    bars:project.measures, energy:1, texture:'pad', bass:'groove'}];
  const lead = project.parts[0];
  lead.notes.forEach(n => { n.vocalDelivery = 'spoken'; });
  const run = () => generateArrangementVersion(project, options({
    groovePhrasing:'pulse', bassDevelopment:'phrase', sopranoDevelopment:'whole-song',
  })).project;
  const a = run();
  expect(a.parts[0].notes).toHaveLength(lead.notes.length);
  expect(a.parts.find(p => p.id === 'voice-s')!.notes.some(n => n.start < 2 && n.midi !== null)).toBe(false);
  expect(a.parts.find(p => p.id === 'voice-b')!.notes.length).toBeGreaterThan(0);
  lead.notes.forEach((n, i) => { n.midi = i % 3 ? 48 : 86; });
  expect(run().parts.slice(1).map(p => p.notes)).toEqual(a.parts.slice(1).map(p => p.notes));
});

it('fills a chord the source bass never touches, and honours bassContinuity', () => {
  // "Attention" writes 0.375-beat bass notes; strict transfer left most bars
  // with no floor. A chord that the source bass does not cover gets that
  // chord's bass note, unless the caller asked to keep the source rests.
  const project = source();
  const bass = project.parts[1];
  bass.notes = bass.notes.filter(note => note.start >= 8 || note.start < 4)
    .map(note => ({ ...note, duration: .375 }));
  const withFloor = generateArrangementVersion(project, options()).project;
  const sourceOnly = generateArrangementVersion(project, options({ bassContinuity: 'source' })).project;
  const covered = (p: typeof project, from: number, to: number) =>
    p.parts.find(part => part.id === 'voice-b')!.notes
      .filter(note => note.midi !== null)
      .reduce((sum, note) => sum + Math.max(0, Math.min(to, note.start + note.duration) - Math.max(from, note.start)), 0);
  expect(covered(withFloor, 4, 8)).toBeGreaterThan(covered(sourceOnly, 4, 8));
  // The fill is the chord's own bass class, never an invented pitch.
  const filler = withFloor.parts.find(part => part.id === 'voice-b')!.notes
    .filter(note => note.midi !== null && note.start >= 4 && note.start < 8);
  const chord = withFloor.chords.find(c => c.start <= 4 + 1e-6 && c.start + c.duration > 4);
  expect(filler.length).toBeGreaterThan(0);
  // Every filler is a pitch class the chord actually contains.
  const classes = new Set((chord?.pitches ?? []).map(p => p % 12));
  if (chord) expect(filler.every(note => classes.has(note.midi! % 12))).toBe(true);
  // The melody and chords are untouched by the floor.
  expect(withFloor.parts[0].notes).toEqual(sourceOnly.parts[0].notes);
  expect(withFloor.chords).toEqual(sourceOnly.chords);
});
