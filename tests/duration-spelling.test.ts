import abcjs from 'abcjs';
import { describe, expect, it } from 'vitest';
import { createBlankProject } from '../src/lib/demo';
import { fromMusicXml, toAbc, toMusicXml, validateProject } from '../src/lib/music';
import type { NoteEvent, ScoreProject } from '../src/lib/types';

const note = (id: string, midi: number, start: number, duration: number): NoteEvent => ({
  id, midi, start, duration, velocity: 0.8,
});

function score(notes: NoteEvent[], measures = 1, timeSignature: ScoreProject['timeSignature'] = [4, 4]) {
  const project = createBlankProject();
  project.timeSignature = timeSignature;
  project.measures = measures;
  project.parts[0].notes = notes;
  expect(validateProject(project)).toEqual([]);
  return project;
}

function expectTiming(project: ScoreProject, abc: string, xml: string) {
  const toTicks = (beats: number) => Math.round(beats * 960);
  const noteRows = (notes: NoteEvent[]) => notes.filter((note) => note.midi !== null)
    .map(({ midi, start, duration }) => [midi, toTicks(start), toTicks(duration)]);
  const expected = noteRows(project.parts[0].notes);
  const tune = abcjs.parseOnly(abc)[0];
  expect(tune.warnings ?? []).toEqual([]);
  const played = tune.setUpAudio({ chordsOff: true }).tracks.flat()
    .filter((event) => event.cmd === 'note')
    .map(({ pitch, start, duration }) => [pitch, toTicks(start * 4), toTicks(duration * 4)]);
  expect(played).toEqual(expected);
  expect(noteRows(fromMusicXml(xml).parts[0].notes)).toEqual(expected);
}

function explicitTupletsXml(divisions = 20160): string {
  const note = (ticks: number, step: string, type: string, voice = 1, rhythm = '') =>
    `<note><pitch><step>${step}</step><octave>4</octave></pitch><duration>${ticks}</duration><voice>${voice}</voice><type>${type}</type>${rhythm}</note>`;
  const group = (actual: number, normal: number, written: Array<[number, string]>) => {
    let cursor = 0;
    return written.map(([beats, type], index) => {
      const start = Math.round(cursor * divisions);
      cursor += beats * normal / actual;
      return note(Math.round(cursor * divisions) - start, 'CDEFGAB'[index % 7], type, 1,
        `<time-modification><actual-notes>${actual}</actual-notes><normal-notes>${normal}</normal-notes></time-modification>`
        + (index === 0 ? '<notations><tuplet number="2" type="start" bracket="yes"/></notations>'
          : index === written.length - 1 ? '<notations><tuplet number="2" type="stop"/></notations>' : ''));
    }).join('');
  };
  return `<score-partwise><part-list><score-part id="P1"><part-name>Test</part-name></score-part></part-list><part id="P1"><measure number="1">
    <attributes><divisions>${divisions}</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
    ${group(7, 4, Array.from({ length: 7 }, () => [0.5, 'eighth']))}
    ${group(9, 8, Array.from({ length: 9 }, () => [0.125, '32nd']))}
    ${group(3, 2, [[0.25, '16th'], ...Array.from({ length: 4 }, (): [number, string] => [0.125, '32nd'])])}
    ${note(divisions / 2, 'F', 'eighth')}
    <backup><duration>${4 * divisions}</duration></backup>${note(4 * divisions, 'A', 'whole', 2)}
    </measure><measure number="2">${note(divisions, 'G', 'quarter')}</measure></part></score-partwise>`;
}

describe('written duration spelling', () => {
  it.each([20160, 960])('keeps printed 7:4, 9:8 and mixed 3:2 groups at source divisions %i', (divisions) => {
    const project = fromMusicXml(explicitTupletsXml(divisions));
    const { abc } = toAbc(project);
    const xml = toMusicXml(project);
    expect(abc).toMatch(/\(7:4:7CDEFGAB /);
    expect(abc).toContain('(9:8:9C/4D/4E/4F/4G/4A/4B/4C/4D/4');
    expect(abc).toContain('(3:2:5C/2D/4E/4F/4G/4');
    expect(xml).toContain('<divisions>20160</divisions>');
    expect(xml.match(/<tuplet type="start" bracket="yes"\/>/g)).toHaveLength(3);
    expect(xml.match(/<tuplet type="stop"\/>/g)).toHaveLength(3);
    expect(xml.match(/<type>eighth<\/type><time-modification><actual-notes>7<\/actual-notes><normal-notes>4<\/normal-notes>/g)).toHaveLength(7);
    expect(xml.match(/<type>32nd<\/type><time-modification><actual-notes>9<\/actual-notes><normal-notes>8<\/normal-notes>/g)).toHaveLength(9);
    expect(xml.match(/<type>16th<\/type><time-modification><actual-notes>3<\/actual-notes>/g)).toHaveLength(1);
    expect(xml.match(/<type>32nd<\/type><time-modification><actual-notes>3<\/actual-notes>/g)).toHaveLength(4);

    const notes = project.parts[0].notes.filter(note => note.voice === '1');
    expect(notes[1].start).toBeCloseTo(2 / 7, 12);
    expect(notes[8].start).toBeCloseTo(2 + 1 / 9, 12);
    expect(notes[18].start).toBeCloseTo(3.25, 12);
    expect(notes.at(-1)?.start).toBe(4);
    const tune = abcjs.parseOnly(abc)[0];
    expect(tune.warnings ?? []).toEqual([]);
    const played = tune.setUpAudio({ chordsOff: true }).tracks
      .find(track => track.some(event => event.cmd === 'note' && event.pitch === 60))!
      .filter(event => event.cmd === 'note');
    expect(played).toHaveLength(notes.length);
    played.forEach((event, index) => {
      expect(event.pitch).toBe(notes[index].midi);
      // abcjs rounds individual sequencer events to a millionth of a whole note.
      expect(event.start * 4).toBeCloseTo(notes[index].start, 4);
      expect(event.duration * 4).toBeCloseTo(notes[index].duration, 4);
    });
    const reopened = fromMusicXml(xml);
    expect(reopened.source.warnings).toEqual([]);
    const pitched = (score: ScoreProject) => score.parts[0].notes.filter(note => note.midi !== null)
      .map(({ midi, start, duration, voice }) => [midi, start || 0, duration, voice]);
    expect(pitched(reopened)).toEqual(pitched(project));
  });

  it('ignores an explicit group after a member moves or changes its duration', () => {
    for (const property of ['start', 'duration'] as const) {
      const project = fromMusicXml(explicitTupletsXml());
      const note = project.parts[0].notes.find(note => note.sourceTuplet?.actual === 7 && note.sourceTuplet.index === 2)!;
      note[property] -= 1 / 32;
      const result = toAbc(project);
      expect(result.abc).not.toContain('(7:4:7');
      expect(result.abc).toContain('(9:8:9');
      expect(toMusicXml(project)).not.toContain('<type>eighth</type><time-modification><actual-notes>7</actual-notes><normal-notes>4</normal-notes>');
    }
  });

  it('writes double-dotted notes as one glyph in ABC and MusicXML', () => {
    const project = score([note('held', 60, 0, 3.5), note('next', 62, 3.5, 0.5)]);
    const { abc, noteSegments } = toAbc(project);
    const xml = toMusicXml(project);
    const held = [...new Set(Object.values(noteSegments ?? {}))].filter((segment) => segment.noteIds.includes('held'));
    expect(held.map((segment) => segment.duration)).toEqual([3.5]);
    expect(abc).toContain('C7');
    expect(xml).toContain('<type>half</type><dot/><dot/>');
    expect(xml).not.toContain('<tie ');
    expectTiming(project, abc, xml);
  });

  it('groups audible triplet notes and their printed rests together', () => {
    const project = score([
      note('a', 60, 0, 1 / 3),
      note('b', 62, 2 / 3, 1 / 3),
      note('c', 64, 4 / 3, 1 / 3),
      note('d', 65, 2, 2),
    ]);
    const abc = toAbc(project).abc;
    const xml = toMusicXml(project);
    expect(abc.match(/\(3:2:3/g)).toHaveLength(2);
    expect(abc).not.toContain('(3:2:1');
    expect(xml.match(/<tuplet type="start" bracket="yes"\/>/g)).toHaveLength(2);
    expect(xml.match(/<tuplet type="stop"\/>/g)).toHaveLength(2);
    expect(xml.match(/<rest\/><duration>320<\/duration>/g)).toHaveLength(3);
    expectTiming(project, abc, xml);
  });

  it('spells a compound duration with an ordinary eighth and a true eighth triplet', () => {
    const project = score([note('held', 60, 0, 5 / 6), note('next', 62, 1, 1.25)]);
    const { abc, noteSegments } = toAbc(project);
    const xml = toMusicXml(project);
    const held = [...new Set(Object.values(noteSegments ?? {}))].filter((segment) => segment.noteIds.includes('held'));
    expect(held.map((segment) => Math.round(segment.duration * 960))).toEqual([480, 320]);
    expect(abc).toContain('(3:2:2');
    expect(abc).not.toContain('(3:1:1');
    expect(xml).not.toContain('<normal-notes>1</normal-notes>');
    expectTiming(project, abc, xml);
  });

  it('finishes a mixed-length triplet on the beat and keeps the following bar in time', () => {
    const project = score([
      note('a', 58, 0, 2 / 3),
      note('held', 58, 2 / 3, 5 / 6),
      note('b', 58, 2, 2 / 3),
      note('c', 58, 8 / 3, 2 / 3),
      note('next', 62, 4, 1),
    ], 2);
    const { abc, noteSegments } = toAbc(project);
    const xml = toMusicXml(project);
    const held = [...new Set(Object.values(noteSegments ?? {}))].filter((segment) => segment.noteIds.includes('held'));
    expect(held.map((segment) => Math.round(segment.duration * 960))).toEqual([320, 480]);
    expect(abc.match(/\(3:2:2/g)).toHaveLength(1);
    expect(abc.match(/\(3:2:3/g)).toHaveLength(1);
    expect(abc).not.toContain('(3:2:1');
    expectTiming(project, abc, xml);
  });

  it('keeps a genuinely isolated triplet from changing later ABC playback', () => {
    const project = score([note('triplet', 60, 0, 2 / 3), note('next', 62, 2 / 3, 1), note('last', 64, 2, 2)]);
    const abc = toAbc(project).abc;
    const xml = toMusicXml(project);
    expect(abc).toMatch(/\(3:2:2C-C/);
    expect(abc).not.toContain('(3:2:1');
    expectTiming(project, abc, xml);
  });

  it('shows the beat and middle of a 4/4 bar after a weak-position silence begins', () => {
    const project = score([note('short', 60, 0, 0.5), note('next', 62, 4, 1)], 2);
    const abc = toAbc(project).abc;
    const xml = toMusicXml(project);
    expect(abc).toMatch(/C z z2 z4\s+\|/);
    expect(xml).not.toContain('<dot/>');
    expectTiming(project, abc, xml);
  });

  it('writes a single whole-measure rest in 5/4 and preserves the next downbeat', () => {
    const project = score([note('next', 60, 5, 1)], 2, [5, 4]);
    const abc = toAbc(project).abc;
    const xml = toMusicXml(project);
    expect(abc).toMatch(/\[V:[^\]]+\] z10\s+\|/);
    expect(xml).toMatch(/<note><rest measure="yes"\/><duration>4800<\/duration><voice>[^<]+<\/voice><\/note>/);
    expectTiming(project, abc, xml);
  });
});
