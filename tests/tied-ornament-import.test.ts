import { Midi } from '@tonejs/midi';
import { expect, it } from 'vitest';
import { fromMusicXml, toAbc, toMidi, toMusicXml } from '../src/lib/music';
import { noteConnections } from '../src/lib/noteConnections';
import { performanceNotes } from '../src/lib/performance';
import { NOTE_ORNAMENTS } from '../src/lib/noteMarks';
import type { NoteOrnament } from '../src/lib/types';

function score(first: string, second: string, repeat = false) {
  const n = (mark: string, notation: string) =>
    `<note><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration>${mark && `<tie type="${mark}"/>`}<voice>1</voice><type>quarter</type><notations>${mark && `<tied type="${mark}"/>`}${notation && `<ornaments><${notation}/></ornaments>`}</notations></note>`;
  return fromMusicXml(
    `<score-partwise><part-list><score-part id="p"><part-name>Voice</part-name></score-part></part-list><part id="p"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>${n(repeat ? '' : 'start', first)}${n(repeat ? '' : 'stop', second)}${n('', '')}</measure></part></score-partwise>`,
  );
}

it.each(Object.keys(NOTE_ORNAMENTS) as NoteOrnament[])(
  'keeps a written %s on the continuation, not the start of its tie',
  (mark) => {
    const sym = NOTE_ORNAMENTS[mark],
      p = score('', sym.xml),
      part = p.parts[0];
    expect(part.notes.filter((n) => n.midi !== null).map((n) => [n.start, n.duration, n.ornament])).toEqual([
      [0, 1, undefined],
      [1, 1, mark],
      [2, 1, undefined],
    ]);
    expect(noteConnections(part.notes, 'tieTo').map(({ from, to }) => [from.start, to.start])).toEqual([
      [0, 1],
    ]);
    const sound = performanceNotes(part, p.tempo).filter((n) => n.midi !== null);
    expect(sound.filter((n) => n.start < 1).map((n) => [n.midi, n.start, n.duration])).toEqual([[64, 0, 1]]);
    expect(sound.filter((n) => n.start >= 1 && n.start < 2).length).toBeGreaterThan(2);
    expect(sound.filter((n) => n.start === 2).map((n) => n.midi)).toEqual([64]);
    const midi = new Midi(toMidi(p));
    expect(
      midi.tracks[0].notes.filter((n) => n.ticks >= midi.header.ppq && n.ticks < 2 * midi.header.ppq),
    ).toHaveLength(sound.filter((n) => n.start >= 1 && n.start < 2).length);
    const abc = toAbc(p);
    expect(abc.abc).toContain(sym.abc);
    expect(abc.connections?.filter((x) => x.kind === 'tie')).toHaveLength(1);
    const back = fromMusicXml(toMusicXml(p)).parts[0];
    expect(back.notes.find((n) => n.start === 1)?.ornament).toBe(mark);
    expect(noteConnections(back.notes, 'tieTo')).toHaveLength(1);
  },
);

it('does not reattack every tied segment, move an initial ornament, or tie an ordinary reattack', () => {
  for (const [first, second] of [
    ['', ''],
    ['turn', ''],
    ['', 'other-ornament'],
  ]) {
    const src = score(first, second).parts[0];
    const pitched = src.notes.filter((n) => n.midi !== null);
    expect(pitched.map((n) => [n.start, n.duration])).toEqual([
      [0, 2],
      [2, 1],
    ]);
    expect(pitched[0].ornament).toBe(first || undefined);
  }
  const repeated = score('', 'turn', true).parts[0];
  expect(noteConnections(repeated.notes, 'tieTo')).toHaveLength(0);
  expect(repeated.notes.filter((n) => n.midi !== null).map((n) => n.start)).toEqual([0, 1, 2]);
});
