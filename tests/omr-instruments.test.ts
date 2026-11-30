import { expect, it } from 'vitest';
import { fromMusicXml } from '../src/lib/music';
import { sampleBankFor } from '../src/lib/audio';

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
