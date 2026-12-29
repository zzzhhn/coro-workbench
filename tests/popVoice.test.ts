import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createDemoProject } from '../src/lib/demo';
import { sampleBankFor, sampleRequests } from '../src/lib/audio';
import { playbackInstruments, playbackMenu } from '../src/lib/instruments';
import { POP_LOOP, popSample, popVowel, popEnvelope, carryVowels, mouthAttack, vowelShape } from '../src/lib/popVoice';
import { auditionPart } from '../src/lib/auditionTimbre';

const note = { start: 0, duration: .25, velocity: .8, midi: 60, id: 'head', lyric: 'me' };
const tail = { ...note, id: 'tail', start: .25, midi: 61, lyric: undefined };
const project = createDemoProject();
const patch = playbackInstruments.find(p => p.bank === 'pop_voice')!;
const part = { ...project.parts[0], role: 'harmony' as const, instrument: patch.bank, program: patch.program, notes: [note, tail] };

describe('pop voice rehearsal sound', () => {
  it('selects a local voice explicitly without mislabelling imported GM 54 or a drum kit', () => {
    const gm = playbackMenu({ ...part, instrument: 'Synth Voice' });
    expect(gm.current).toBe('54');
    expect(gm.options.find(p => p.value === gm.current)?.label).toBe('GM 55');
    expect(playbackMenu(part).current).toBe('pop_voice');
    const vp = { ...part, role: 'percussion' as const, program: 0, instrument: 'vocal_percussion' };
    expect(playbackMenu(vp).current).toBe('vocal_percussion');
    expect(playbackMenu({ ...vp, instrument: 'pop_vp' }).current).toBe('pop_vp');
    expect(playbackMenu({ ...vp, instrument: 'Acoustic Drums' }).current).toBe('drums');
    expect(sampleRequests({ ...project, parts: [{ ...vp, instrument: 'pop_vp' }] })).toEqual([]);
  });

  it('articulates syllables, never an extra consonant halfway through a vowel', () => {
    const [start, hold] = carryVowels([{ ...note, lyric: 'see' }, tail]);
    expect(mouthAttack(start)?.frequency).toBeGreaterThan(4000);
    expect(mouthAttack(hold)).toBeUndefined();
    expect(mouthAttack({ ...note, lyric: '다' })?.length).toBeLessThan(.05);
    expect(mouthAttack({ ...note, lyric: '하' })?.length).toBeGreaterThan(.04);
    expect(mouthAttack({ ...note, lyric: 'Ooh' })).toBeUndefined();
    expect(popVowel('T')).toBe('i');
    expect(popVowel('A')).toBe('e');
  });

  it('keeps solo consonants below the vowel without softening rhythm syllables', () => {
    for (const lyric of ['see', 'time', 'do', '사']) {
      const n = { ...note, lyric };
      const lead = mouthAttack(n, 'lead')!;
      const section = mouthAttack(n, 'harmony')!;
      expect(lead.level).toBeGreaterThan(0);
      expect(lead.level).toBeLessThan(section.level * .2);
      expect(lead.length).toEqual(section.length);
      expect(section).toEqual(mouthAttack(n));
    }
  });

  it('only opts in through the explicit patch and can still switch to piano', () => {
    expect(sampleBankFor(part)).toBe('pop_voice');
    expect(auditionPart(part, 'original')).toBe(part);
    expect(auditionPart(part, 'piano').program).toBe(0);
    expect(sampleBankFor({ ...part, instrument: 'Synth Voice' })).toBe('choir_aahs');
  });

  it('opens a consonant into a vowel and closes the mouth only on the last note of a nasal', () => {
    const word = { ...note, lyric: '맘' };
    const [head, last] = carryVowels([word, tail]);
    expect(vowelShape(head)).toEqual({ open: true, close: false });
    expect(vowelShape(last)).toEqual({ open: false, close: true });
    expect(vowelShape({ ...note, lyric: 'moon' })).toEqual({ open: true, close: true });
    expect(vowelShape({ ...note, lyric: '봐' }).close).toBe(false);
    expect(vowelShape({ ...note, lyric: 'N' }).close).toBe(true);
    expect(vowelShape({ ...note, lyric: 'T' }).close).toBe(false);
    expect(word).toEqual({ ...note, lyric: '맘' });
  });

  it('does not carry a word through a chord in the same voice', () => {
    const chord = { ...note, id: 'upper', midi: 65, lyric: 'ah' };
    expect(carryVowels([note, chord, tail])[2].lyric).toBeUndefined();
  });

  it('keeps the vowel when starting playback inside a run, without rewriting the score or crossing rests', () => {
    const music = { ...project, parts: [part] };
    expect(sampleRequests(music, { from: .25, to: .5 })).toEqual([['pop_voice:section-i', 60]]);
    expect(sampleRequests(music)).toEqual([['pop_voice:section-i', 60]]);
    expect(carryVowels([note, { ...tail, start: .5 }])[1]).toEqual({ ...tail, start: .5 });
    expect(carryVowels([note, { ...tail, voice: '2' }])[1].lyric).toBeUndefined();
    expect(carryVowels([{ ...note, vocalDelivery: 'spoken' }, tail])[1].lyric).toBeUndefined();
    expect(tail.lyric).toBeUndefined();
  });

  it('resolves different vowels on repeated pitches and skips unpitched cues', () => {
    const more = [...part.notes, { ...note, start: .5, lyric: 'You', id: 'second' },
      { ...note, start: .75, vocalDelivery: 'spoken' as const, lyric: 'One', id: 'cue' }];
    expect(sampleRequests({ ...project, parts: [{ ...part, notes: more }] }))
      .toEqual([['pop_voice:section-i', 60], ['pop_voice:section-o', 60]]);
    expect(popVowel('you')).toBe(popVowel('두'));
    expect(popVowel('me')).toBe(popVowel('미'));
    expect(popVowel('Hmm')).not.toBe(popVowel('Ay!'));
    expect(popVowel('이')).not.toBe(popVowel('아'));
    const gate = popEnvelope(.143, .94);
    expect(gate.attack).toBeLessThan(.018);
    expect(gate.hold + gate.release).toBeLessThan(.163);
    expect(popEnvelope(.5, .45).hold).toBeCloseTo(.225);
  });

  it('covers the register and vowel map with non-silent PCM and loop headroom', () => {
    const bank = JSON.parse(readFileSync('public/soundfonts/pop_voice.json', 'utf8'));
    const labels = 'C Db D Eb E F Gb G Ab A Bb B'.split(' ');
    const expected = new Set<string>();
    for (const role of ['lead', 'bass', 'harmony', 'instrument'] as const) {
      for (let n = 24; n <= 96; n++) for (const word of ['힘', 'me', 'oo', 'eh', 'da', 'Dm']) {
        const [file, root] = popSample(role, n, word);
        expected.add(file.split(':')[1] + '-' + labels[root % 12] + (Math.floor(root/12)-1));
      }
    }
    expect(new Set(Object.keys(bank))).toEqual(expected);
    for (const key of expected) {
      const data = Buffer.from(bank[key].split(',')[1], 'base64');
      expect(data.toString('ascii', 0, 4)).toBe('RIFF');
      const hz = data.readUInt32LE(24);
      const first = data.indexOf('data') + 8;
      expect(data.length - first).toBeGreaterThan(2 * hz * POP_LOOP.end);
      const pcm = new Int16Array(data.buffer, data.byteOffset + first, (data.length - first) / 2);
      expect(pcm.some(x => Math.abs(x) > 500)).toBe(true);
      const jump = pcm[Math.round(hz * POP_LOOP.start)] - pcm[Math.round(hz * POP_LOOP.end)-1];
      expect(Math.abs(jump)).toBeLessThan(4000);
    }
  });
});
