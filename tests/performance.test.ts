import { Midi } from '@tonejs/midi';
import type { TuneObject } from 'abcjs';
import { expect, it, vi } from 'vitest';
import { PlaybackEngine } from '../src/lib/audio';
import { createBlankProject } from '../src/lib/demo';
import { alignEngravingArpeggios } from '../src/lib/engraving';
import { fromMusicXml, toAbc, toMidi, toMusicXml, validateProject } from '../src/lib/music';
import { performanceNotes } from '../src/lib/performance';
import type { NoteEvent, ScoreProject } from '../src/lib/types';

function note(midi: number, options: Partial<NoteEvent> = {}): NoteEvent {
  return { id: `note-${midi}`, midi, start: 1, duration: 2, velocity: .75, ...options };
}

it('keeps measured roll order across staves while unmarked notes play on the beat', () => {
  const project = createBlankProject();
  const part = project.parts[0];
  part.notes = [
    note(55, { arpeggio: true, arpeggioAttackDuration: .5, arpeggioOffset: .2, staff: 2 }),
    note(67, { arpeggio: true, arpeggioAttackDuration: .5, arpeggioOffset: 0, staff: 1 }),
    note(72, { arpeggio: true, arpeggioAttackDuration: .5, arpeggioOffset: .1, staff: 1, voice: '2' }),
    note(76), note(79),
  ];
  const original = structuredClone(part.notes);
  const midi = new Midi(toMidi(project));
  const notes = [...midi.tracks[0].notes].sort((a, b) => a.midi - b.midi);
  expect(notes.map(note => note.ticks / midi.header.ppq)).toEqual([1.2, 1, 1.1, 1, 1]);
  expect(notes.map(note => note.ticks + note.durationTicks)).toEqual(Array(5).fill(3 * midi.header.ppq));
  expect(part.notes).toEqual(original);
});

function xmlNote(step: string, octave: number, staff: number, voice: number, chord = false, mark = '') {
  return `<note>${chord ? '<chord/>' : ''}<pitch><step>${step}</step><octave>${octave}</octave></pitch><duration>1</duration><voice>${voice}</voice><staff>${staff}</staff>${mark ? `<notations>${mark}</notations>` : ''}</note>`;
}

function directionFixture() {
  const rewind = '<backup><duration>4</duration></backup>';
  const upper = [
    xmlNote('C', 6, 1, 1) + xmlNote('E', 5, 1, 1, true, '<arpeggiate direction="down" number="1"/>'),
    xmlNote('C', 6, 1, 1, false, '<arpeggiate/>') + xmlNote('E', 5, 1, 1, true),
    xmlNote('C', 6, 1, 1, false, '<arpeggiate direction="up" number="1"/>') + xmlNote('E', 5, 1, 1, true),
    xmlNote('C', 6, 1, 1, false, '<non-arpeggiate type="top"/>') + xmlNote('E', 5, 1, 1, true, '<non-arpeggiate type="bottom"/>'),
  ];
  const lower = [
    xmlNote('C', 3, 2, 5, false, '<arpeggiate/>') + xmlNote('G', 3, 2, 5, true),
    xmlNote('C', 3, 2, 5) + xmlNote('G', 3, 2, 5, true),
    xmlNote('C', 3, 2, 5, false, '<arpeggiate direction="down" number="2"/>') + xmlNote('G', 3, 2, 5, true),
    xmlNote('C', 3, 2, 5) + xmlNote('G', 3, 2, 5, true),
  ];
  const independent = xmlNote('B', 4, 1, 2) + xmlNote('D', 5, 1, 2, true);
  return fromMusicXml(`<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes><direction><sound tempo="120"/></direction>${upper.join('')}${rewind}${lower.join('')}${rewind}${independent}</measure></part></score-partwise>`);
}

function timedChords(project: ScoreProject) {
  const part = project.parts[0];
  const originals = new Map(part.notes.map(note => [note.id, note]));
  return Array.from({ length: 4 }, (_, beat) => performanceNotes(part, project.tempo)
    .filter(note => note.midi !== null && originals.get(note.id)?.start === beat)
    .map(note => [note.midi!, Math.round((note.start - beat) * 60_000 / project.tempo)])
    .sort(([a], [b]) => a - b));
}

it('resolves sparse and cross-staff marks, preserves directions and keeps independent attacks together', () => {
  const project = directionFixture();
  expect(timedChords(project)).toEqual([
    [[48, 188], [55, 125], [71, 0], [74, 0], [76, 63], [84, 0]],
    [[48, 0], [55, 0], [76, 0], [84, 63]],
    [[48, 63], [55, 0], [76, 0], [84, 63]],
    [[48, 0], [55, 0], [76, 0], [84, 0]],
  ]);
  const notation = toAbc(project);
  expect(notation.abc.match(/!arpeggio!/g)).toHaveLength(5);
  const directions = new Set(Object.values(notation.noteSegments!).flatMap(segment => segment.arpeggioDirection ?? []));
  expect(directions).toEqual(new Set(['up', 'down']));
  const xml = toMusicXml(project);
  expect(xml).toContain('<arpeggiate direction="down" number="2"/>');
  expect(xml).toContain('<arpeggiate direction="up" number="1"/>');
  expect(timedChords(fromMusicXml(xml))).toEqual(timedChords(project));
});

it.each(['up', 'down'] as const)('draws the %s arrow at the correct end of the wavy line', (direction) => {
  const notation = toAbc(directionFixture());
  const character = Object.entries(notation.noteSegments!).find(([, segment]) => segment.arpeggioDirection === direction)![0];
  const attributes = new Map<string, string>();
  const arrow = { setAttribute: (name: string, value: string) => attributes.set(name, value) };
  const note = {
    querySelector: () => null,
    querySelectorAll: () => [{ getBBox: () => ({ y: 10, height: 10 }) }],
    append: vi.fn(),
  };
  const svg = {
    ownerDocument: { createElementNS: () => arrow },
    querySelectorAll: () => [{ closest: () => note, getBBox: () => ({ x: 9, y: 10, width: 5, height: 10 }) }],
  };
  const tune = { getSelectableArray: () => [{ svgEl: note, absEl: { abcelem: { startChar: Number(character) } } }] };
  alignEngravingArpeggios([svg as unknown as SVGSVGElement], tune as unknown as TuneObject, notation);
  expect(note.append).toHaveBeenCalledWith(arrow);
  expect(attributes.get('data-direction')).toBe(direction);
  expect(attributes.get('d')?.split(' ').slice(0, 3)).toEqual(['M', '11.5', direction === 'up' ? '5' : '25']);
});

it('sends direction and independent on-beat attacks to the live Web Audio scheduler', async () => {
  const project = directionFixture();
  const starts: Array<[number, number]> = [];
  const audioNode = () => ({ connect() {}, disconnect() {} });
  const soundfont: Record<string, string> = {};
  const names = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
  for (const { midi } of project.parts[0].notes) if (midi !== null)
    soundfont[`${names[midi % 12]}${Math.floor(midi / 12) - 1}`] = `data:audio/mp3;base64,${btoa(String.fromCharCode(midi))}`;
  vi.useFakeTimers();
  const origin = Date.now();
  vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => soundfont }));
  vi.stubGlobal('AudioContext', class {
    sampleRate = 47999;
    state = 'running';
    destination = audioNode();
    get currentTime() { return (Date.now() - origin) / 1000; }
    getOutputTimestamp() { return { contextTime: this.currentTime - .16, performanceTime: performance.now() }; }
    async close() {}
    async decodeAudioData(bytes: ArrayBuffer) { return { midi: new Uint8Array(bytes)[0], duration: 1 }; }
    createGain() {
      return { ...audioNode(), gain: { value: 0, setValueAtTime() {}, setTargetAtTime() {}, linearRampToValueAtTime() {} } };
    }
    createDynamicsCompressor() {
      return { ...audioNode(), threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 } };
    }
    createAnalyser() { return { ...audioNode(), getFloatTimeDomainData() {} }; }
    createStereoPanner() { return { ...audioNode(), pan: { value: 0 } }; }
    createBufferSource() {
      return {
        ...audioNode(), buffer: { midi: 0 }, playbackRate: { value: 1 },
        start(time: number) { starts.push([this.buffer.midi, Math.round(time * 1000)]); }, stop() {},
      };
    }
  });
  const player = new PlaybackEngine();
  try {
    await player.play(project, {
      mode: 'score', startBeat: 0, loop: false, loopStart: 0, loopEnd: 4, metronome: false, countIn: false,
    });
    await vi.advanceTimersByTimeAsync(200);
    expect(starts.sort(([a], [b]) => a - b)).toEqual([[48, 253], [55, 190], [71, 65], [74, 65], [76, 128], [84, 65]]);
    // At a loop boundary the scheduler can already be on the next pass
    // while the headphones are still playing the previous syllable.
    await player.play({ ...project, tempo: 120 }, {
      mode: 'score', startBeat: 1, loop: true, loopStart: 1, loopEnd: 3, metronome: false, countIn: false,
    });
    await vi.advanceTimersByTimeAsync(1150);
    const pressed = performance.now();
    expect(player.positionAt(pressed)).toBeCloseTo(2.85);
    await vi.advanceTimersByTimeAsync(150);
    expect(player.positionAt(pressed)).toBeCloseTo(2.85);
    expect(player.positionAt()).toBeCloseTo(1.15);
  } finally {
    player.dispose();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

it('opens parallel sustained triads at the written pulse and limits short rolls under the pedal', () => {
  const project = createBlankProject();
  const part = project.parts[0];
  part.notes = [55, 58, 62, 70, 74, 78].map((midi, i) =>
    note(midi, { arpeggio: true, arpeggioNumber: i < 3 ? 1 : 2, duration: i < 3 ? .5 : 2 }));
  part.pedals = [{ start: 1, end: 5 }];
  const audible = performanceNotes(part, 64);
  expect(audible.map(n => n.start - 1)).toEqual([0, .0625, .125, 0, .125, .25]);
});

it('uses the first written segment of a tied roll in playback and MIDI', () => {
  const chord = (steps: string[], duration: number, tie: string, mark = '') => steps
    .map((step, i) => `<note>${i ? '<chord/>' : ''}<pitch><step>${step}</step><octave>4</octave></pitch><duration>${duration}</duration>${tie}${i === 0 ? mark : ''}</note>`)
    .join('');
  const triad = ['C', 'E', 'G'];
  const arpeggiate = '<notations><arpeggiate direction="down"/></notations>';
  const project = fromMusicXml(`<score-partwise><part-list><score-part id="P"><part-name>Piano</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>16</divisions></attributes>${
    chord(triad, 12, '<tie type="start"/>', arpeggiate)
    + chord(triad, 4, '<tie type="stop"/>')
    + chord([...triad, 'B'], 16, '', arpeggiate)
  }</measure></part></score-partwise>`);
  const part = project.parts[0];
  const first = part.notes.filter(note => note.start === 0);
  expect(first.map(note => [note.arpeggioAttackDuration, note.duration])).toEqual([[.75, 1], [.75, 1], [.75, 1]]);
  const expected = [[67, 0], [64, .09375], [60, .1875], [71, 1], [67, 1.125], [64, 1.25], [60, 1.375]];
  const playback = performanceNotes(part, project.tempo).sort((a, b) => a.start - b.start);
  expect(playback.map(note => [note.midi, note.start])).toEqual(expected);
  expect(playback.slice(0, 3).map(note => note.start + note.duration)).toEqual([1, 1, 1]);
  const midi = new Midi(toMidi(project));
  expect(midi.tracks[0].notes.map(note => [note.midi, note.ticks / midi.header.ppq])).toEqual(expected);
});

it('limits a fallback roll when the written chord is short', () => {
  const project = createBlankProject();
  project.parts[0].notes = [
    note(67, { arpeggio: true, duration: .03 }),
    note(60, { arpeggio: true, duration: .03, arpeggioOffset: .01 }),
    note(64, { arpeggio: true, duration: .03 }),
  ];
  const midi = new Midi(toMidi(project));
  const notes = midi.tracks[0].notes;
  expect(notes.map(note => note.midi)).toEqual([60, 64, 67]);
  expect(notes[0].ticks).toBe(midi.header.ppq);
  expect(notes[1].ticks).toBeGreaterThan(notes[0].ticks);
  expect(notes[2].ticks).toBeGreaterThan(notes[1].ticks);
  expect(notes[2].ticks).toBeLessThan(notes[0].ticks + notes[0].durationTicks);
});

it.each([-1, Infinity, '0.1'])('rejects invalid arpeggio offsets (%s)', (offset) => {
  const project = createBlankProject();
  const rolled = note(60, { arpeggio: true });
  Object.assign(rolled, { arpeggioOffset: offset });
  project.parts[0].notes = [rolled];
  expect(validateProject(project)).toContainEqual(expect.stringContaining('琶音'));
});
