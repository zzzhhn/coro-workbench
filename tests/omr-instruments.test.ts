import abcjs from 'abcjs';
import { expect, it } from 'vitest';
import { fromMusicXml, toAbc, toMusicXml } from '../src/lib/music';
import { sampleBankFor } from '../src/lib/audio';
import { projectFromOmr } from '../src/lib/import';

it('plays a printed instrument name when homr supplied its default Voice patch', () => {
  const part = (name: string, program: number) => projectFromOmr({
    id: 'j', status: 'complete', progress: 100, stage: 'complete', message: '',
    source: { filename: 'score.pdf', engine: 'homr local CPU OMR' },
    musicxml: `<score-partwise><part-list><score-part id="p"><part-name>${name}</part-name>
      <score-instrument id="i"><instrument-name>Voice</instrument-name></score-instrument>
      <midi-instrument id="i"><midi-program>${program}</midi-program></midi-instrument></score-part></part-list>
      <part id="p"><measure number="1"><note><pitch><step>C</step><octave>4</octave></pitch>
      <duration>4</duration></note></measure></part></score-partwise>`,
  }).parts[0];
  const strings = part('弦乐合奏', 54);
  expect(sampleBankFor(strings)).toBe('string_ensemble_1');
  expect(strings.notes[0]).toMatchObject({ midi: 60, start: 0, duration: 4 });
  expect(part('人声', 54).program).toBe(53);
  expect(part('弦乐合奏', 43).program).toBe(42);
});

it('plays a pitched Audiveris staff on channel 10 with its instrument and the kit with GM keys', () => {
  const score = fromMusicXml(`<score-partwise><identification><encoding><software>Audiveris 5.11</software></encoding></identification><part-list>
    <score-part id="bass"><part-name>Electric Bass</part-name><midi-instrument id="b"><midi-channel>10</midi-channel><midi-program>34</midi-program></midi-instrument></score-part>
    <score-part id="kit"><part-name>Kit</part-name><midi-instrument id="h"><midi-channel>10</midi-channel><midi-unpitched>43</midi-unpitched></midi-instrument></score-part></part-list>
    <part id="bass"><measure number="1"><note><pitch><step>E</step><octave>2</octave></pitch><duration>1</duration></note></measure></part>
    <part id="kit"><measure number="1"><note><unpitched><display-step>G</display-step><display-octave>5</display-octave></unpitched><duration>1</duration><instrument id="h"/></note></measure></part></score-partwise>`);
  expect(score.parts[0].role).toBe('instrument');
  expect(sampleBankFor(score.parts[0])).toBe('electric_bass_finger');
  expect(score.parts[1].role).toBe('percussion');
  expect(score.parts[1].notes[0].midi).toBe(42);
});

it('preserves the verified open-hat position and tambourine diamond in engraving and MusicXML', () => {
  const defs = [[42, 'G', 'x'], [46, 'E', 'x'], [54, 'D', 'diamond']] as const;
  const instruments = defs.map(([key]) =>
    `<midi-instrument id="i${key}"><midi-channel>10</midi-channel><midi-unpitched>${key + 1}</midi-unpitched></midi-instrument>`);
  const notes = defs.map(([key, step, head], i) =>
    `<note id="pdf-drum-P1-S1-M1-V1-B${16 * i}-K${key}"><unpitched><display-step>${step}</display-step><display-octave>5</display-octave></unpitched>
      <duration>2</duration><instrument id="i${key}"/><voice>1</voice><type>eighth</type><notehead>${head}</notehead></note>`);
  const project = fromMusicXml(`<score-partwise><part-list><score-part id="kit"><part-name>Drumset</part-name>${instruments.join('')}
    </score-part></part-list><part id="kit"><measure number="1"><attributes><divisions>4</divisions></attributes>${notes.join('')}
    </measure></part></score-partwise>`);
  const { abc } = toAbc(project);
  expect(abc).toContain('%%percmap g 42 x');
  expect(abc).toContain('%%percmap e 46 x');
  expect(abc).toContain('%%percmap d 54 harmonic');
  const played = abcjs.parseOnly(abc)[0].setUpAudio({ chordsOff: true }).tracks
    .flatMap(track => track.filter(event => event.cmd === 'note').map(event => event.pitch));
  expect(played).toEqual([42, 46, 54]);
  const exported = toMusicXml(project);
  expect(exported).toContain('<display-step>E</display-step><display-octave>5</display-octave>');
  expect(exported).toContain('<notehead>diamond</notehead>');
  expect(fromMusicXml(exported).parts[0].notes.filter(note => note.midi !== null).map(note => [note.midi, note.sourceRef]))
    .toEqual(project.parts[0].notes.map(note => [note.midi, note.sourceRef]));
});
