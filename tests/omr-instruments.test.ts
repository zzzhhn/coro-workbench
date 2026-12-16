import abcjs from 'abcjs';
import { expect, it } from 'vitest';
import { fromMusicXml, toAbc, toMusicXml } from '../src/lib/music';
import { sampleBankFor } from '../src/lib/audio';
import { recommendLeadPart } from '../src/lib/arrange';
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


it('gives each printed homr staff the patch its name states, not grand piano', () => {
  // homr writes no midi-instrument, so a conductor's score arrives entirely as
  // grand piano and the arranger then proposes the first staff as lead.
  const score = (names: string[]) => projectFromOmr({
    id: 'j', status: 'complete', progress: 100, stage: 'complete', message: '',
    source: { filename: 'score.pdf', engine: 'homr local CPU OMR' },
    musicxml: `<score-partwise><part-list>${names.map((name, i) => `<score-part id="p${i}"><part-name>${name}</part-name></score-part>`).join('')}</part-list>
      ${names.map((_, i) => `<part id="p${i}"><measure number="1"><note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note></measure></part>`).join('')}</score-partwise>`,
  });
  const project = score(['Flute', 'Crystal Synthesizer 1', 'Electric Piano · RH', 'Electric Bass', 'Voice', 'Unknown Woodwind']);
  expect(project.parts.map(part => part.program)).toEqual([73, 98, 4, 33, 52, 0]);
  expect(project.parts.map(part => part.instrument)).toEqual([
    'flute', 'fx_3_crystal', 'electric_piano_1', 'electric_bass_finger', 'choir_aahs', 'acoustic_grand_piano']);
  // The printed vocal staff is the lead; a piano patch no longer hides it.
  // A vocal patch alone is not proof of the melody: the rank still weighs
  // coverage, monophony and register, so the flute can win on a real score.
  expect(project.parts.map(part => part.role)).not.toContain('lead');
});


it('gives a part with no printed abbreviation a readable short name', () => {
  // homr writes no part-abbreviation; a printed score showing "P3 · RH" says
  // nothing about the instrument, so shorten the printed name instead.
  const score = projectFromOmr({
    id: 'j', status: 'complete', progress: 100, stage: 'complete', message: '',
    source: { filename: 'score.pdf', engine: 'homr local CPU OMR' },
    musicxml: `<score-partwise><part-list>
      <score-part id="a"><part-name>Crystal Synthesizer 1</part-name></score-part>
      <score-part id="b"><part-name>Flute</part-name></score-part>
      <score-part id="c"><part-name>Electric Piano</part-name></score-part></part-list>
      ${['a', 'b', 'c'].map((id, i) => `<part id="${id}"><measure number="1"><note><pitch><step>C</step><octave>${4 + i}</octave></pitch><duration>4</duration></note></measure></part>`).join('')}
      </score-partwise>`,
  });
  expect(score.parts.map(part => part.shortName)).toEqual(['Cr. Synth. 1', 'Fl.', 'E. Pno.']);
  // A written abbreviation still wins.
  const written = projectFromOmr({
    id: 'k', status: 'complete', progress: 100, stage: 'complete', message: '',
    source: { filename: 'score.pdf', engine: 'homr local CPU OMR' },
    musicxml: '<score-partwise><part-list><score-part id="a"><part-name>Flute</part-name><part-abbreviation>Fl.</part-abbreviation></score-part></part-list><part id="a"><measure number="1"><note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration></note></measure></part></score-partwise>',
  });
  expect(written.parts[0].shortName).toBe('Fl.');
});
