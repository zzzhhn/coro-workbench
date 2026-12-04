import abcjs from 'abcjs';
import { Midi } from '@tonejs/midi';
import { describe, expect, it, vi } from 'vitest';
import { PlaybackEngine } from '../src/lib/audio';
import { createBlankProject } from '../src/lib/demo';
import { prepareEngravingTune } from '../src/lib/engraving';
import { fromMusicXml, toAbc, toMidi, toMusicXml, validateProject } from '../src/lib/music';
import { noteConnections } from '../src/lib/noteConnections';
import { performanceNotes } from '../src/lib/performance';
import type { NoteEvent } from '../src/lib/types';

const note = (id: string, midi: number | null, start: number, duration: number, extra: Partial<NoteEvent> = {}): NoteEvent =>
  ({ id, midi, start, duration, velocity: .75, ...extra });
const fixture = (notes: NoteEvent[]) => {
  const project = createBlankProject();
  project.measures = 4;
  project.parts[0].notes = notes;
  return project;
};
const heads = (project: ReturnType<typeof fixture>) => {
  const result = toAbc(project, undefined, { barsPerSystem: 1 });
  const tune = prepareEngravingTune(abcjs.parseOnly(result.abc)[0], result);
  const found = new Map<string, Array<Record<string, unknown>>>();
  for (const line of tune.lines) for (const staff of line.staff ?? []) for (const voice of staff.voices ?? [])
    for (const event of voice) {
      if (event.el_type !== 'note' || !event.pitches || event.startChar === undefined) continue;
      const segment = result.noteSegments![event.startChar];
      if (!segment) continue;
      event.pitches.forEach((pitch, index) => {
        const id = segment.noteIds[index];
        found.set(id, [...(found.get(id) ?? []), pitch as unknown as Record<string, unknown>]);
      });
    }
  return { result, tune, found };
};

describe('explicit slur and tie connections', () => {
  it('keeps different-pitch slurs visual and maps their endpoints across systems', () => {
    const project = fixture([note('a', 60, 3, 1, { slurTo: 'b' }), note('b', 67, 4, 1)]);
    const original = structuredClone(project);
    const { result, tune, found } = heads(project);
    expect(result.systemMeasures).toEqual([1, 2, 3, 4]);
    expect(tune.warnings ?? []).toEqual([]);
    expect(found.get('a')![0].startSlur).toEqual([{ label: 10001 }]);
    expect(found.get('b')![0].endSlur).toEqual([10001]);
    expect(performanceNotes(project.parts[0], project.tempo)).toEqual(project.parts[0].notes);
    expect(project).toEqual(original);
  });

  it('merges a same-pitch chain for Web Audio and MIDI with one attack', () => {
    const project = fixture([
      note('a', 60, 3, 1, { tieTo: 'b' }), note('b', 60, 4, 1, { tieTo: 'c' }), note('c', 60, 5, 2),
      note('reattack', 60, 7, 1),
    ]);
    const original = structuredClone(project);
    expect(performanceNotes(project.parts[0], project.tempo).map(n => [n.id, n.start, n.duration]))
      .toEqual([['a', 3, 4], ['reattack', 7, 1]]);
    const midi = new Midi(toMidi(project));
    expect(midi.tracks[0].notes.map(n => [n.midi, n.ticks / midi.header.ppq, n.durationTicks / midi.header.ppq]))
      .toEqual([[60, 3, 4], [60, 7, 1]]);
    const { found } = heads(project);
    expect(found.get('a')!.at(-1)!.startTie).toEqual({});
    expect(found.get('b')![0].endTie).toBe(true);
    expect(found.get('b')!.at(-1)!.startTie).toEqual({});
    expect(found.get('c')![0].endTie).toBe(true);
    expect(found.get('reattack')![0].endTie).toBeUndefined();
    expect(project).toEqual(original);
  });

  it.each([
    ['deleted target', undefined],
    ['different pitch', { midi: 62 }],
    ['gap', { start: 2 }],
    ['overlap', { start: .5 }],
    ['rest', { midi: null }],
    ['different staff', { staff: 2 }],
    ['different voice', { voice: '2' }],
    ['silent target', { velocity: 0 }],
  ] as Array<[string, Partial<NoteEvent> | undefined]>)('does not suppress attacks for %s', (_, extra) => {
    const notes = [note('a', 60, 0, 1, { tieTo: 'b' }), ...(extra ? [note('b', 60, 1, 1, extra)] : [])];
    const project = fixture(notes);
    expect(noteConnections(notes, 'tieTo')).toEqual([]);
    expect(performanceNotes(project.parts[0], project.tempo)).toHaveLength(notes.length);
    expect(toAbc(project).connections).toEqual([]);
    expect(toMusicXml(project)).not.toContain('coro-explicit-tie');
  });

  it('rejects ambiguous incoming ties and wrong-typed persisted IDs safely', () => {
    const project = fixture([note('a', 60, 0, 1, { tieTo: 'b' }), note('same', 60, 0, 1, { tieTo: 'b' }), note('b', 60, 1, 1)]);
    expect(performanceNotes(project.parts[0], 100)).toHaveLength(3);
    Object.assign(project.parts[0].notes[0], { slurTo: 42 });
    expect(validateProject(project)).toContainEqual(expect.stringContaining('连线目标'));
  });

  it('attaches a partial chord tie to the canonical pitch when chord order changes', () => {
    const project = fixture([
      note('upper-a', 67, 3, 1), note('c-a', 60, 3, 1, { tieTo: 'c-b', slurTo: 'upper-b' }),
      note('c-b', 60, 4, 1), note('upper-b', 64, 4, 1),
    ]);
    const { found, tune } = heads(project);
    expect(tune.warnings ?? []).toEqual([]);
    expect(found.get('c-a')![0].startTie).toEqual({});
    expect(found.get('c-b')![0].endTie).toBe(true);
    expect(found.get('upper-a')![0].startTie).toBeUndefined();
    expect(found.get('upper-b')![0].endTie).toBeUndefined();
    expect(found.get('c-a')![0].startSlur).toHaveLength(1);
    expect(found.get('upper-b')![0].endSlur).toHaveLength(1);
  });

  it('retains explicit event boundaries through MusicXML, including natural tied splits', () => {
    const project = fixture([
      note('a', 61, 1.5, 6.5, { tieTo: 'b', slurTo: 'c', lyric: '延' }),
      note('b', 61, 8, 4, { tieTo: 'c' }), note('c', 61, 12, 2),
    ]);
    const xml = toMusicXml(project);
    expect(xml).toContain('<slur type="start" number="1"/>');
    expect(xml).toContain('<slur type="stop" number="1"/>');
    const restored = fromMusicXml(xml);
    const notes = restored.parts[0].notes.filter(n => n.midi !== null);
    expect(notes.map(n => [n.midi, n.start, n.duration])).toEqual([[61, 1.5, 6.5], [61, 8, 4], [61, 12, 2]]);
    expect(notes[0]).toMatchObject({ tieTo: notes[1].id, slurTo: notes[2].id, lyric: '延' });
    expect(notes[1].tieTo).toBe(notes[2].id);
    expect(performanceNotes(restored.parts[0], restored.tempo).filter(n => n.midi !== null))
      .toMatchObject([{ start: 1.5, duration: 12.5 }]);
    expect(restored.source.warnings.join('')).not.toContain('缺少起音');
  });

  it('imports numbered standard MusicXML slurs without confusing them with ties', () => {
    const xml = `<score-partwise><part-list><score-part id="P"><part-name>Voice</part-name></score-part></part-list><part id="P"><measure number="1"><attributes><divisions>1</divisions></attributes>
      <note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><notations><slur type="start" number="2"/></notations></note>
      <note><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><notations><slur type="stop" number="2"/><slur type="start" number="3"/></notations></note>
      <note><pitch><step>G</step><octave>4</octave></pitch><duration>1</duration><notations><slur type="stop" number="3"/></notations></note>
      </measure></part></score-partwise>`;
    const project = fromMusicXml(xml);
    const [a, b, c] = project.parts[0].notes;
    expect(a.slurTo).toBe(b.id);
    expect(b.slurTo).toBe(c.id);
    expect(project.parts[0].notes.every(n => n.tieTo === undefined)).toBe(true);
    expect(performanceNotes(project.parts[0], project.tempo)).toHaveLength(3);
  });

  it('omits dangling or clipped slurs instead of leaving unmatched ABC parentheses', () => {
    const project = fixture([note('a', 60, 3, 1, { slurTo: 'b' }), note('b', 67, 4, 1)]);
    expect(toAbc(project, undefined, { measureRange: { start: 1, end: 1 } }).connections).toEqual([]);
    project.parts[0].notes.pop();
    expect(toAbc(project).connections).toEqual([]);
    expect(toMusicXml(project)).not.toContain('<slur ');
  });

  it.each([0, 1])('schedules one sample attack when playing tied notes from beat %s', async startBeat => {
    const project = fixture([
      note('a', 60, 0, 1, { tieTo: 'b' }), note('b', 60, 1, 1), note('reattack', 60, 2, 1),
    ]);
    project.tempo = 120;
    const starts: Array<{ time: number; offset: number }> = [];
    const node = () => ({ connect() {}, disconnect() {} });
    vi.useFakeTimers();
    const origin = Date.now();
    vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ C4: 'data:audio/mp3;base64,AA==' }) }));
    vi.stubGlobal('AudioContext', class {
      sampleRate = 47997;
      state = 'running';
      destination = node();
      get currentTime() { return (Date.now() - origin) / 1000; }
      async close() {}
      async decodeAudioData() { return { duration: 8 }; }
      createGain() { return { ...node(), gain: { value: 0, setValueAtTime() {}, setTargetAtTime() {}, linearRampToValueAtTime() {} } }; }
      createDynamicsCompressor() { return { ...node(), threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 } }; }
      createAnalyser() { return { ...node(), getFloatTimeDomainData() {} }; }
      createStereoPanner() { return { ...node(), pan: { value: 0 } }; }
      createBufferSource() {
        return { ...node(), buffer: undefined, playbackRate: { value: 1 },
          start(time: number, offset: number) { starts.push({ time, offset }); }, stop() {} };
      }
    });
    const player = new PlaybackEngine();
    try {
      await player.play(project, { mode: 'score', startBeat, loop: false, loopStart: 0, loopEnd: 4, metronome: false, countIn: false });
      await vi.advanceTimersByTimeAsync(startBeat ? 200 : 800);
      expect(starts).toEqual([{ time: .065, offset: startBeat / 2 }]);
      await vi.advanceTimersByTimeAsync(600);
      expect(starts).toHaveLength(2);
      expect(starts[1].time).toBeCloseTo(.065 + (2 - startBeat) / 2);
    } finally {
      player.dispose();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});
