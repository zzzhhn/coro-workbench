import { createBlankProject } from '../../src/lib/demo';
import type { NoteEvent, ScorePart, VocalLayer } from '../../src/lib/types';

const end = (n: NoteEvent) => n.start + n.duration;

// Model-free, invented voices and drum hits for the workbench and arranger tests.
export function recording(tempo = 100) {
  const p = createBlankProject();
  p.measures = 12;
  p.tempo = tempo;
  p.timeSignature = [4, 4];
  p.key = 'C';
  let serial = 0;
  const note = (start: number, midi: number, duration: number): NoteEvent => ({
    id: 'n' + ++serial,
    start,
    midi,
    duration,
    velocity: 0.75,
    origin: 'transcribed',
  });
  const starts = Array.from({ length: p.measures }, (_, i) => i * 4);
  const track = (id: string, role: ScorePart['role'], events: (t: number) => NoteEvent[]): ScorePart => ({
    ...p.parts[0],
    id,
    sourceId: id,
    role,
    roleSource: 'model',
    name: id,
    shortName: id,
    notes: starts.flatMap(events),
  });
  p.chords = starts.map((t) => ({ start: t, duration: 4, symbol: 'C6', pitches: [48, 52, 55, 57] }));
  const melody = track('tune', 'lead', (t) => [note(t, 60, 0.5), note(t + 0.5, 64, 0.5), note(t + 1, 67, 1)]);
  melody.notes[0].lyric = 'a';
  melody.notes.at(-1)!.lyric = 'stay';
  const guide = track('layer', 'harmony', (t) => (t === 0 || t === 20 ? [note(t + 0.5, 72, 1.5)] : []));
  const layer = (n: NoteEvent): VocalLayer => ({
    branch: 'backing',
    kind: 'duet',
    anchors: melody.notes.filter((m) => m.start < end(n) && end(m) > n.start).map((m) => ({ ...m })),
    backingAnchors: [{ ...n }],
    notes: [
      {
        id: n.id,
        start: n.start,
        duration: n.duration,
        midi: n.midi!,
        sourceStartMs: Math.round((n.start * 60000) / tempo),
        sourceEndMs: Math.round((end(n) * 60000) / tempo),
        supportFrames: 15,
        pairedFrames: 12,
      },
    ],
  });
  p.parts = [
    melody,
    guide,
    track('bass', 'bass', (t) => [note(t, 36, 1), note(t + 1.5, 43, 1)]),
    track('kit', 'percussion', (t) => [
      note(t, 36, 0.25),
      note(t + 0.75, 46, 0.5),
      note(t + 1.5, 38, 0.25),
      note(t + 2, 36, 0.25),
      note(t + 3.5, 38, 0.25),
    ]),
  ];
  p.source = {
    kind: 'audio',
    warnings: [],
    analysis: {
      rhythm: { bpm: tempo, offsetSeconds: 0, method: 'measured' },
      transforms: [],
      quality: {
        arrangementDraftVersion: 'recording-arrangement-draft-1',
        accompanimentHarmonyVersion: 'accompaniment-segments-1',
        harmonyCoverage: 1,
        bassLineVersion: 'periodic-bass-1',
        bassPeriodicShare: 0.9,
        drumHitVersion: 'stem-kit-hits-1',
      },
      independentVocals: {
        version: 'independent-vocals-1',
        partId: 'tune',
        backingPartId: 'layer',
        bpm: tempo,
        offsetSeconds: 0,
        phrases: guide.notes.map(layer),
      },
    },
  };
  return p;
}
