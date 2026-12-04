import abcjs from 'abcjs';
import { Midi } from '@tonejs/midi';
import { expect, it } from 'vitest';
import { sampleRequests } from '../src/lib/audio';
import { createBlankProject } from '../src/lib/demo';
import { prepareEngravingTune } from '../src/lib/engraving';
import { fromMusicXml, toAbc, toMidi, toMusicXml } from '../src/lib/music';
import { setNoteEntryValue } from '../src/lib/noteInput';
import { setNoteArticulation, setNoteOrnament } from '../src/lib/noteMarks';
import { performanceNotes } from '../src/lib/performance';
import { parseProject, serializeProject } from '../src/lib/storage';
import type { NoteEvent } from '../src/lib/types';

function note(id: string, midi: number | null, extra: Partial<NoteEvent> = {}): NoteEvent {
  return { id, midi, start: 0, duration: 1, velocity: .65, ...extra };
}

function chord() {
  const project = createBlankProject();
  const part = project.parts[0];
  part.notes = [note('lower', 60, { origin: 'transcribed', confidence: .8 }), note('upper', 64), note('rest', null, { start: 2 })];
  project.parts.push({ ...part, id: 'other', notes: [note('other', 67)] });
  return { project, lower: { partId: part.id, noteId: 'lower' }, rest: { partId: part.id, noteId: 'rest' } };
}

it('adds and clears a selected tone’s marks without editing its chord neighbours or the source timing', () => {
  const { project, lower, rest } = chord();
  const marked = setNoteOrnament(setNoteArticulation(project, lower, 'accent'), lower, 'trill');
  expect(marked.parts[0].notes[0]).toEqual({ ...project.parts[0].notes[0], articulation: 'accent', ornament: 'trill' });
  expect(marked.parts[0].notes[1]).toBe(project.parts[0].notes[1]);
  expect(marked.parts[1]).toBe(project.parts[1]);
  expect(setNoteArticulation(marked, rest, 'marcato')).toBe(marked);
  expect(setNoteOrnament(marked, rest, 'upper-mordent')).toBe(marked);
  expect(setNoteOrnament(marked, lower, 'trill')).toBe(marked);
  const cleared = setNoteOrnament(setNoteArticulation(marked, lower), lower);
  expect(cleared.parts).toEqual(project.parts);
  const saved = parseProject(serializeProject(marked));
  expect(saved.parts[0].notes[0]).toEqual(marked.parts[0].notes[0]);
});

it('clears tone-only marks at note and rest transitions and suppresses older hidden rest marks', () => {
  const { project, lower } = chord();
  const initial = project.parts[0].notes[0];
  initial.ornament = 'inverted-turn';
  initial.articulation = 'staccato';
  initial.arpeggio = true;
  const rest = setNoteEntryValue(project, lower, 1, true).project;
  expect(rest.parts[0].notes[0]).toMatchObject({ midi: null, restMidi: 60 });
  expect(rest.parts[0].notes[0].articulation).toBeUndefined();
  expect(rest.parts[0].notes[0].ornament).toBeUndefined();
  expect(rest.parts[0].notes[0].arpeggio).toBeUndefined();
  rest.parts[0].notes[0].ornament = 'trill';
  rest.parts[0].notes[0].articulation = 'accent';
  expect(toAbc(rest).abc).not.toMatch(/!trill!|!accent!/);
  expect(toMusicXml(rest)).not.toMatch(/<trill-mark|<accent/);
  const restored = setNoteEntryValue(rest, lower, 1, false).project.parts[0].notes[0];
  expect(restored.midi).toBe(60);
  expect(restored.ornament).toBeUndefined();
  expect(restored.articulation).toBeUndefined();
});

it('encodes one mark on the lower chord head and on the first segment of a written long note', () => {
  const { project, lower } = chord();
  project.parts[0].notes = [note('lower', 60, { start: 3, duration: 2 }), note('upper', 64, { start: 3, duration: 2 })];
  const marked = setNoteOrnament(setNoteArticulation(project, lower, 'marcato'), lower, 'inverted-turn');
  const result = toAbc(marked);
  expect(result.abc.match(/!invertedturn!/g)).toHaveLength(1);
  expect(result.abc.match(/!umarcato!/g)).toHaveLength(1);
  const tune = prepareEngravingTune(abcjs.parseOnly(result.abc)[0], result);
  const decorated = tune.lines.flatMap(line => (line.staff ?? []).flatMap(staff => (staff.voices ?? []).flatMap(voice => voice ?? [])))
    .filter(event => event?.el_type === 'note' && 'decoration' in event && event.decoration);
  expect(decorated).toHaveLength(1);
  const [attack] = decorated;
  expect(attack).toMatchObject({ decoration: ['umarcato', 'turn'] });
  const segment = attack && 'startChar' in attack && attack.startChar !== undefined ? result.noteSegments?.[attack.startChar] : undefined;
  expect([...(segment?.noteIds ?? [])].sort()).toEqual(['lower', 'upper']);
  expect(segment?.marks).toEqual([{ noteId: 'lower', articulation: 'marcato', ornament: 'inverted-turn' }]);
  const xml = toMusicXml(marked);
  expect(xml.match(/<inverted-turn\/>/g)).toHaveLength(1);
  expect(xml.match(/<strong-accent\/>/g)).toHaveLength(1);
  const reopened = fromMusicXml(xml).parts[0].notes;
  expect(reopened.find(event => event.midi === 60)).toMatchObject({ articulation: 'marcato', ornament: 'inverted-turn' });
  expect(reopened.find(event => event.midi === 64)?.ornament).toBeUndefined();
});

it.each([
  ['trill', 'trill-mark', [66, 64, 66, 64]],
  ['upper-mordent', 'inverted-mordent', [64, 66, 64]],
  ['lower-mordent', 'mordent', [64, 62, 64]],
  ['turn', 'turn', [66, 64, 62, 64]],
  ['inverted-turn', 'inverted-turn', [62, 64, 66, 64]],
] as const)('round-trips %s and uses played auxiliary pitches inside the written note', (ornament, xmlMark, expected) => {
  const project = createBlankProject();
  project.key = 'G';
  project.tempo = 120;
  project.parts[0].notes = [note('main', 64, { start: 1, duration: .5, ornament }), note('other', 69, { start: 1, duration: .5 })];
  const [part] = project.parts;
  const xml = toMusicXml(project);
  expect(xml).toContain(`<ornaments><${xmlMark}/></ornaments>`);
  expect(fromMusicXml(xml).parts[0].notes.find(event => event.midi === 64)?.ornament).toBe(ornament);
  const performance = performanceNotes(part, project.tempo, undefined, project.key);
  const played = performance.filter(event => event.id === 'main');
  expect(played.map(event => event.midi)).toEqual(expected);
  expect(played[0].start).toBe(1);
  expect(played.at(-1)!.start + played.at(-1)!.duration).toBeCloseTo(1.5, 8);
  expect(performance.find(event => event.id === 'other')).toEqual(part.notes[1]);
  expect(sampleRequests(project).map(([, midi]) => midi).sort((a, b) => a - b))
    .toEqual([...new Set([...expected, 69])].sort((a, b) => a - b));
  const midi = new Midi(toMidi(project));
  const track = midi.tracks[0].notes;
  expect(track.filter(event => event.midi !== 69).map(event => event.midi)).toEqual(expected);
  expect(track.find(event => event.midi === 69)?.durationTicks).toBe(midi.header.ppq / 2);
});

it('keeps an unmarked chord tone held when it is also the ornament’s auxiliary pitch in MIDI', () => {
  const project = createBlankProject();
  project.parts[0].notes = [note('principal', 60, { ornament: 'upper-mordent' }), note('held', 62, { duration: 2 })];
  const midi = new Midi(toMidi(project));
  expect(midi.tracks[0].notes.filter(event => event.midi === 62).map(event => [event.ticks, event.durationTicks]))
    .toEqual([[0, 2 * midi.header.ppq]]);
});

it('plays a continuation ornament from its marked attack in the active staff key', () => {
  const project = createBlankProject();
  project.tempo = 120;
  const part = project.parts[0];
  part.symbols = [{ tool: 'key-g', staff: 1, beat: 0 }];
  part.notes = [
    note('first', 64, { tieTo: 'marked' }),
    note('marked', 64, { start: 1, tieTo: 'tail', ornament: 'upper-mordent' }),
    note('tail', 64, { start: 2 }),
  ];
  expect(toAbc(project).connections?.filter(connection => connection.kind === 'tie')).toHaveLength(2);
  const played = performanceNotes(part, project.tempo);
  expect(played[0]).toMatchObject({ id: 'first', midi: 64, start: 0, duration: 1 });
  expect(played.slice(1).map(event => event.midi)).toEqual([64, 66, 64]);
  expect(played[1].start).toBe(1);
  expect(played.at(-1)!.start + played.at(-1)!.duration).toBeCloseTo(3, 8);
});

it('exports the articulation gate and audible accents without affecting an independent voice', () => {
  const project = createBlankProject();
  project.parts[0].notes = [
    note('staccato', 60, { articulation: 'staccato' }), note('accent', 64, { articulation: 'accent' }),
    note('tenuto', 67, { articulation: 'tenuto' }), note('marcato', 71, { articulation: 'marcato' }), note('plain', 76),
  ];
  const midi = new Midi(toMidi(project));
  const byPitch = [...midi.tracks[0].notes].sort((a, b) => a.midi - b.midi);
  expect(byPitch.map(event => event.durationTicks)).toEqual([.45, 1, 1, .74, 1].map(value => Math.round(value * midi.header.ppq)));
  expect(byPitch[1].velocity).toBeGreaterThan(byPitch[4].velocity);
  expect(byPitch[3].velocity).toBeGreaterThan(byPitch[1].velocity);
  const reopened = fromMusicXml(toMusicXml(project)).parts[0].notes;
  expect(reopened.filter(event => event.midi !== null).sort((a, b) => a.midi! - b.midi!).map(event => event.articulation))
    .toEqual(['staccato', 'accent', 'tenuto', 'marcato', undefined]);
});
