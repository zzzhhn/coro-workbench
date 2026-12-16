import abcjs from 'abcjs';
import { describe, expect, it } from 'vitest';
import { createBlankProject } from '../src/lib/demo';
import { fromMusicXml, toAbc, toMusicXml } from '../src/lib/music';
import { noteAccidental, selectedNoteAccidental, setNoteAccidental, setNoteDots, toggleDot, writtenDotCount } from '../src/lib/noteInput';
import type { NoteEvent } from '../src/lib/types';

const makeNote = (midi: number | null, duration: number, start = 0): NoteEvent => ({
  id: `event-${start}`, start, duration, midi, velocity: 0.75,
});

function withNotes(...notes: NoteEvent[]) {
  const project = createBlankProject();
  const part = project.parts[0];
  part.notes = notes;
  const selection = { partId: part.id, noteId: notes[0].id };
  return { project, part, selection };
}

describe('written accidentals', () => {
  it('renders and plays explicit single and double accidentals on the same letter, without accumulating', () => {
    const { project, selection } = withNotes(makeNote(67, 1));
    const steps = [
      ['double-sharp', '^^G', 'double-sharp', 69, 2],
      ['sharp', '^G', 'sharp', 68, 1],
      ['natural', '=G', 'natural', 67, 0],
      ['double-flat', '__G', 'flat-flat', 65, -2],
      ['flat', '_G', 'flat', 66, -1],
    ] as const;
    let score = project;
    for (const [name, token, xmlName, midi, alter] of steps) {
      score = setNoteAccidental(score, selection, name);
      expect(setNoteAccidental(score, selection, name)).toBe(score);
      expect(score.parts[0].notes[0]).toMatchObject({ midi, writtenPitch: { step: 'G', octave: 4, alter, explicit: true } });
      expect(noteAccidental(score.parts[0].notes[0])).toBe(name);
      const abc = toAbc(score).abc;
      expect(abc).toContain(token);
      const audio = abcjs.parseOnly(abc)[0].setUpAudio({ chordsOff: true }).tracks.flat().find(event => event.cmd === 'note');
      expect(audio).toMatchObject({ pitch: midi });
      const xml = toMusicXml(score);
      expect(xml).toContain(`<accidental>${xmlName}</accidental>`);
      const reopened = fromMusicXml(xml).parts[0].notes[0];
      expect(reopened).toMatchObject({ midi, writtenPitch: { step: 'G', octave: 4, alter, explicit: true } });
      expect(noteAccidental(reopened)).toBe(name);
    }
    expect(project.parts[0].notes[0].midi).toBe(67);
  });

  it('keeps an imported enharmonic spelling and applies the current staff key when cleared', () => {
    const { project, part } = withNotes(makeNote(72, 1));
    project.key = 'F';
    part.notes[0].writtenPitch = { step: 'B', octave: 4, alter: 1, explicit: true };
    const imported = fromMusicXml(toMusicXml(project));
    const importedPart = imported.parts[0];
    const event = importedPart.notes[0];
    const selection = { partId: importedPart.id, noteId: event.id };
    const cleared = setNoteAccidental(imported, selection, 'key');
    expect(cleared.parts[0].notes[0]).toMatchObject({ midi: 70, writtenPitch: { step: 'B', octave: 4, alter: -1 } });
    expect(noteAccidental(cleared.parts[0].notes[0])).toBe('key');
    expect(setNoteAccidental(cleared, selection, 'key')).toBe(cleared);
    expect(toMusicXml(cleared)).not.toContain('<accidental>');
    expect(toAbc(cleared).abc).toMatch(/\[V:[^\]]+\] B2/);
    const natural = setNoteAccidental(cleared, selection, 'natural');
    expect(natural.parts[0].notes[0]).toMatchObject({ midi: 71, writtenPitch: { step: 'B', octave: 4, alter: 0, explicit: true } });
  });

  it('shows inferred accidentals from a legacy MIDI pitch and respects a staff-local key change', () => {
    const { project, part, selection } = withNotes(
      { ...makeNote(66, 1), staff: 2 },
      { ...makeNote(66, 1, 4), staff: 2 },
      { ...makeNote(66, 1, 5), staff: 1 },
    );
    part.staves = [{ number: 1, clef: 'treble' }, { number: 2, clef: 'bass' }];
    part.symbols = [{ tool: 'key-g', beat: 4, staff: 2 }];
    expect(selectedNoteAccidental(project, selection)).toBe('sharp');
    expect(selectedNoteAccidental(project, { partId: part.id, noteId: part.notes[1].id })).toBe('key');
    expect(selectedNoteAccidental(project, { partId: part.id, noteId: part.notes[2].id })).toBe('sharp');
    const explicit = setNoteAccidental(project, selection, 'sharp');
    expect(explicit.parts[0].notes[0]).toMatchObject({ midi: 66, writtenPitch: { step: 'F', explicit: true } });
    expect(setNoteAccidental(explicit, selection, 'sharp')).toBe(explicit);
    const cleared = setNoteAccidental(explicit, selection, 'key');
    expect(cleared.parts[0].notes[0].midi).toBe(65);
    expect(selectedNoteAccidental(cleared, selection)).toBe('key');
  });
});

describe('written augmentation dots', () => {
  it('replaces the previous dot count using the same plain value and retains the single-dot shortcut', () => {
    const { project, selection } = withNotes(makeNote(60, 1.5), makeNote(62, 1, 2));
    let score = project;
    for (const [count, duration] of [[2, 1.75], [3, 1.875], [1, 1.5], [0, 1]] as const) {
      const change = setNoteDots(score, selection, count);
      expect(change.overlaps).toBe(0);
      score = change.project;
      expect(score.parts[0].notes[0].duration).toBe(duration);
      expect(score.parts[0].notes[1]).toEqual(project.parts[0].notes[1]);
      expect(writtenDotCount(duration)).toBe(count);
      expect(setNoteDots(score, selection, count).project).toBe(score);
    }
    let dotted = setNoteDots(score, selection, 3).project;
    dotted = toggleDot(dotted, selection).project;
    expect(dotted.parts[0].notes[0].duration).toBe(1.5);
    expect(toggleDot(dotted, selection).project.parts[0].notes[0].duration).toBe(1);
  });

  it('keeps an exact triple-dotted 64th in ABC and MusicXML', () => {
    const { project, selection } = withNotes(makeNote(60, 1 / 16), makeNote(62, 1, 1));
    const edited = setNoteDots(project, selection, 3).project;
    const expected = 15 / 128;
    expect(edited.parts[0].notes[0].duration).toBe(expected);
    expect(writtenDotCount(expected)).toBe(3);
    const abc = toAbc(edited).abc;
    expect(abc).toContain('C15/64');
    const tune = abcjs.parseOnly(abc)[0];
    expect(tune.warnings ?? []).toEqual([]);
    const played = tune.setUpAudio({ chordsOff: true }).tracks.flat().filter(event => event.cmd === 'note');
    expect(played[0].duration * 4).toBeCloseTo(expected, 5);
    expect(played[1].start * 4).toBeCloseTo(1, 5);
    const xml = toMusicXml(edited);
    expect(xml).toContain('<divisions>1920</divisions>');
    expect(xml).toContain('<type>64th</type><dot/><dot/><dot/>');
    expect(fromMusicXml(xml).parts[0].notes[0].duration).toBe(expected);
  });

  it.each(['written', 'automatic'] as const)('prints all three dots on a %s rest', (kind) => {
    const following = makeNote(60, 0.125, 3.875);
    const { project, selection } = kind === 'written'
      ? withNotes(makeNote(null, 2), following)
      : withNotes(following);
    const target = kind === 'written' ? selection
      : Object.values(toAbc(project).writtenRests ?? {}).find(entry => entry.writtenRest.start === 0)!;
    expect(setNoteDots(project, target, 0)).toEqual({ project, overlaps: 0 });
    expect(setNoteDots(project, target, 0).project).toBe(project);
    const change = setNoteDots(project, target, 3);
    expect(change.project.parts[0].notes).toMatchObject([{ midi: null, start: 0, duration: 3.75 }, following]);
    expect(toAbc(change.project).abc).toContain('z15/2');
    const xml = toMusicXml(change.project);
    expect(xml).toContain('<type>half</type><dot/><dot/><dot/>');
    expect(fromMusicXml(xml).parts[0].notes[0]).toMatchObject({ midi: null, duration: 3.75 });
    if (kind === 'automatic') expect(change.selection?.noteId).toBe(change.project.parts[0].notes[0].id);
  });
});
