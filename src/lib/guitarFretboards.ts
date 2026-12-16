export type FretboardShape = readonly [number, number, number, number, number, number];

const roots = [
  ['C', 'c', 0],
  ['C#', 'c-sharp', 1],
  ['Db', 'd-flat', 1],
  ['D', 'd', 2],
  ['D#', 'd-sharp', 3],
  ['Eb', 'e-flat', 3],
  ['E', 'e', 4],
  ['F', 'f', 5],
  ['F#', 'f-sharp', 6],
  ['Gb', 'g-flat', 6],
  ['G', 'g', 7],
  ['G#', 'g-sharp', 8],
  ['Ab', 'a-flat', 8],
  ['A', 'a', 9],
  ['A#', 'a-sharp', 10],
  ['Bb', 'b-flat', 10],
  ['B', 'b', 11],
] as const;

type Root = (typeof roots)[number][0];
type Quality = { display: string; suffix: string; eShape: FretboardShape; aShape?: FretboardShape };

// Each shape is written from the low E string to the high E string in standard tuning.
const qualities = {
  major: { display: '', suffix: '', eShape: [0, 2, 2, 1, 0, 0], aShape: [-1, 0, 2, 2, 2, 0] },
  add9: { display: '(add9)', suffix: 'add9', eShape: [0, 2, 4, 1, 0, 0], aShape: [-1, 0, 2, 4, 2, 0] },
  sus4: { display: '4', suffix: 'sus4', eShape: [0, 2, 2, 2, 0, 0], aShape: [-1, 0, 2, 2, 3, 0] },
  power: { display: '5', suffix: '5', eShape: [0, 2, 2, -1, -1, -1], aShape: [-1, 0, 2, 2, -1, -1] },
  sixth: { display: '6', suffix: '6', eShape: [0, 2, 2, 1, 2, 0], aShape: [-1, 0, 2, 2, 2, 2] },
  sixNine: { display: '6/9', suffix: '6/9', eShape: [0, 2, 2, 1, 2, 2] },
  seventh: { display: '7', suffix: '7', eShape: [0, 2, 0, 1, 0, 0], aShape: [-1, 0, 2, 0, 2, 0] },
  sharpFive: { display: '7#5', suffix: '7#5', eShape: [0, 3, 0, 1, 1, 0] },
  flatNine: { display: '7b9', suffix: '7b9', eShape: [0, 2, 0, 1, 0, 1] },
  seventhSus: { display: '7sus4', suffix: '7sus4', eShape: [0, 2, 0, 2, 0, 0] },
  ninth: { display: '9', suffix: '9', eShape: [0, 2, 0, 1, 0, 2], aShape: [-1, 0, 2, 4, 2, 3] },
  eleventh: { display: '11', suffix: '11', eShape: [0, 0, 0, 1, 0, 2] },
  thirteenth: { display: '13', suffix: '13', eShape: [0, 2, 0, 1, 2, 2] },
  augmented: { display: 'aug', suffix: 'aug', eShape: [0, 3, 2, 1, 1, 0], aShape: [-1, 0, 3, 2, 2, 1] },
  diminished: { display: 'dim', suffix: 'dim', eShape: [0, 1, 2, 0, -1, -1], aShape: [-1, 0, 1, 2, 1, -1] },
  dimSeventh: { display: 'dim7', suffix: 'dim7', eShape: [0, 1, 2, 0, 2, 0], aShape: [-1, 0, 1, 2, 1, 2] },
  minor: { display: 'm', suffix: 'm', eShape: [0, 2, 2, 0, 0, 0], aShape: [-1, 0, 2, 2, 1, 0] },
  minorSixth: { display: 'm6', suffix: 'm6', eShape: [0, 2, 2, 0, 2, 0], aShape: [-1, 0, 2, 2, 1, 2] },
  minorSeventh: { display: 'm7', suffix: 'm7', eShape: [0, 2, 0, 0, 0, 0], aShape: [-1, 0, 2, 0, 1, 0] },
  halfDiminished: {
    display: 'm7b5',
    suffix: 'm7b5',
    eShape: [0, 1, 0, 0, 3, 0],
    aShape: [-1, 0, 1, 0, 1, 3],
  },
  minorNinth: { display: 'm9', suffix: 'm9', eShape: [0, 2, 0, 0, 0, 2], aShape: [-1, 0, 2, 4, 1, 3] },
  minorMajor: { display: 'mMaj7', suffix: 'mMaj7', eShape: [0, 2, 1, 0, 0, 0], aShape: [-1, 0, 2, 1, 1, 0] },
  majorAlias: { display: 'maj', suffix: 'maj', eShape: [0, 2, 2, 1, 0, 0], aShape: [-1, 0, 2, 2, 2, 0] },
  majorSeventh: { display: 'maj7', suffix: 'maj7', eShape: [0, 2, 1, 1, 0, 0], aShape: [-1, 0, 2, 1, 2, 0] },
  majorNinth: { display: 'maj9', suffix: 'maj9', eShape: [0, 2, 1, 1, 0, 2], aShape: [-1, 0, 2, 4, 2, 4] },
  sus2: { display: 'sus2', suffix: 'sus2', eShape: [0, 2, 4, 4, 0, 0], aShape: [-1, 0, 2, 2, 0, 0] },
} as const satisfies Record<string, Quality>;

type QualityName = keyof typeof qualities;

type GuitarFretboard = { id: string; name: string; notation: string; frets: FretboardShape };

const openVoicings: Readonly<Record<string, FretboardShape>> = {
  C: [-1, 3, 2, 0, 1, 0],
  Cadd9: [-1, 3, 2, 0, 3, 0],
  C7: [-1, 3, 2, 3, 1, 0],
  D: [-1, -1, 0, 2, 3, 2],
  Dm: [-1, -1, 0, 2, 3, 1],
  D7: [-1, -1, 0, 2, 1, 2],
  G: [3, 2, 0, 0, 0, 3],
  G7: [3, 2, 0, 0, 0, 1],
  B7: [-1, 2, 1, 2, 0, 2],
};

function transposeShape(shape: FretboardShape, shift: number): FretboardShape {
  const move = (fret: number) => (fret === -1 ? -1 : fret + shift);
  return [move(shape[0]), move(shape[1]), move(shape[2]), move(shape[3]), move(shape[4]), move(shape[5])];
}

function movableShape(pitch: number, quality: Quality): FretboardShape {
  const eFret = (pitch - 4 + 12) % 12;
  const aFret = (pitch - 9 + 12) % 12;
  return quality.aShape && aFret < eFret
    ? transposeShape(quality.aShape, aFret)
    : transposeShape(quality.eShape, eFret);
}

function fretboard(root: (typeof roots)[number], quality: Quality): GuitarFretboard {
  const [name, id, pitch] = root;
  const notation = `${name}${quality.suffix}`;
  const suffixId = quality.suffix.replaceAll('#', '-sharp-').replaceAll('/', '-');
  return {
    id: `${id}${suffixId}`,
    name: `${name}${quality.display}`,
    notation,
    frets: openVoicings[notation] ?? movableShape(pitch, quality),
  };
}

const slashVoicings: readonly [string, string, FretboardShape][] = [
  ['c-over-b', 'C/B', [-1, 2, 2, 0, 1, 0]],
  ['c-over-e', 'C/E', [0, 3, 2, 0, 1, 0]],
  ['c-over-g', 'C/G', [3, 3, 2, 0, 1, 0]],
  ['d-over-f-sharp', 'D/F#', [2, -1, 0, 2, 3, 2]],
  ['d-over-a', 'D/A', [-1, 0, 0, 2, 3, 2]],
  ['f-over-a', 'F/A', [-1, 0, 3, 2, 1, 1]],
  ['g-over-b', 'G/B', [-1, 2, 0, 0, 0, 3]],
  ['g-over-f-sharp', 'G/F#', [2, -1, 0, 0, 0, 3]],
];
const slashFretboards = slashVoicings.map(([id, name, frets]) => ({ id, name, notation: name, frets }));
const openingShapes: readonly [Root, QualityName][] = [
  ['C', 'major'],
  ['C#', 'major'],
  ['C#', 'add9'],
  ['C#', 'sus4'],
  ['C#', 'seventh'],
  ['C#', 'minor'],
  ['C#', 'minorSeventh'],
  ['C#', 'majorAlias'],
  ['C', 'add9'],
  ['C', 'eleventh'],
  ['C', 'sus4'],
];
const initialFretboards = openingShapes.map(([pitch, quality]) =>
  fretboard(
    roots.find(([root]) => root === pitch)!,
    qualities[quality],
  ),
);
initialFretboards.splice(9, 0, slashFretboards[0]);

const fullCatalog = [
  ...initialFretboards,
  ...roots.flatMap((root) => Object.values(qualities).map((quality) => fretboard(root, quality))),
  ...slashFretboards,
];
export const GUITAR_FRETBOARDS: readonly GuitarFretboard[] = [
  ...new Map(fullCatalog.map((shape) => [shape.id, shape])).values(),
];
