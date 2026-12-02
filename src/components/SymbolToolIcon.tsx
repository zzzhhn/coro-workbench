import type { FretboardShape, SymbolTool, SymbolToolIcon as Icon } from '../lib/symbolTools';

// Bravura's SMuFL code points and ink bounds in staff spaces. The bounds keep
// small marks and glyphs with large ascenders centered in the same tile.
const glyphs = {
  dynamicMF: [0xe52d, -0.08, -0.66, 3.272, 1.724],
  dynamicMP: [0xe52c, -0.08, -0.568, 3.3, 1.096],
  dynamicForte: [0xe522, -0.564, -0.608, 1.456, 1.776],
  dynamicPiano: [0xe520, -0.356, -0.568, 1.464, 1.096],
  dynamicFF: [0xe52f, -0.54, -0.608, 2.44, 1.776],
  dynamicPP: [0xe52b, -0.328, -0.568, 2.912, 1.096],
  dynamicFFF: [0xe530, -0.62, -0.608, 3.32, 1.776],
  dynamicPPP: [0xe52a, -0.368, -0.568, 4.292, 1.096],
  dynamicSforzato: [0xe539, 0, -0.608, 2.932, 1.776],
  dynamicSforzando1: [0xe536, 0, -0.608, 2.416, 1.776],
  dynamicForzando: [0xe535, -0.564, -0.608, 1.988, 1.776],
  dynamicFortePiano: [0xe534, -0.564, -0.608, 2.476, 1.776],
  dynamicRinforzando1: [0xe53c, -0.08, -0.608, 2.5, 1.776],
  gClef: [0xe050, 0, -2.632, 2.684, 4.392],
  fClef: [0xe062, -0.02, -2.54, 2.736, 1.048],
  cClef: [0xe05c, 0, -2.024, 2.796, 2.024],
  gClef8vb: [0xe052, 0, -3.512, 2.684, 4.392],
  '6stringTabClef': [0xe06d, -0.012, -2.992, 1.632, 3.056],
  unpitchedPercussionClef1: [0xe069, 0, -1, 1.528, 1],
  accidentalSharp: [0xe262, 0, -1.392, 0.996, 1.4],
  accidentalFlat: [0xe260, 0, -0.7, 0.904, 1.756],
  timeSig2: [0xe082, 0.08, -1.028, 1.704, 1.016],
  timeSig3: [0xe083, 0.08, -1.004, 1.604, 0.996],
  timeSig4: [0xe084, 0.08, -1, 1.8, 1.004],
  timeSig6: [0xe086, 0.08, -0.996, 1.656, 1.004],
  timeSig8: [0xe088, 0.08, -1.036, 1.664, 1.036],
  timeSigCommon: [0xe08a, 0.02, -0.996, 1.696, 1.004],
  timeSigCutCommon: [0xe08b, 0, -1.436, 1.672, 1.444],
  keyboardPedalPed: [0xe650, 0, -0.032, 4.076, 2.22],
  keyboardPedalUp: [0xe655, 0, 0, 1.8, 1.8],
  ottavaAlta: [0xe511, 0, -0.04, 3.54, 1.852],
  ottavaBassaVb: [0xe51c, 0, -0.04, 3.184, 1.852],
  quindicesimaAlta: [0xe515, 0, -0.04, 5.26, 1.844],
  quindicesimaBassaMb: [0xe51d, 0, -0.04, 4.928, 1.844],
} as const;

type GlyphName = keyof typeof glyphs;

function MusicGlyph({
  name,
  x,
  y,
  scale,
  onStaff = false,
  verticalScale = 1,
}: {
  name: GlyphName;
  x: number;
  y: number;
  scale: number;
  onStaff?: boolean;
  verticalScale?: number;
}) {
  const [code, left, bottom, right, top] = glyphs[name];
  return (
    <text
      className="symbol-toolbox-glyph"
      x={x - ((left + right) * scale) / 2}
      y={onStaff ? y : y + ((bottom + top) * scale) / 2}
      fontSize={4 * scale}
      transform={
        verticalScale === 1 ? undefined : `translate(0 ${y}) scale(1 ${verticalScale}) translate(0 ${-y})`
      }
    >
      {String.fromCodePoint(code)}
    </text>
  );
}

// Tune each dynamic's width and vertical center inside the shared tile.
const dynamicPreviews = {
  dynamicMF: [10.9, 1.12, 22.3],
  dynamicMP: [10.5, 1.09, 22.4],
  dynamicForte: [14.2, 1.08, 21.8],
  dynamicPiano: [19, 1, 20.8],
  dynamicFF: [12.2, 1.06, 22],
  dynamicPP: [10.8, 0.95, 21.7],
  dynamicFFF: [9.25, 1, 21.5],
  dynamicPPP: [7.7, 0.95, 21],
  dynamicSforzato: [12.2, 1, 20.5],
  dynamicSforzando1: [14.2, 1.05, 21],
  dynamicForzando: [14.6, 0.97, 21],
  dynamicFortePiano: [11.9, 1.11, 21.5],
  dynamicRinforzando1: [13.6, 1.08, 20.8],
} as const;

const clefPositions = {
  treble: ['gClef', 27, 5.3],
  bass: ['fClef', 15, 5.2],
  alto: ['cClef', 21, 5.2],
  tenor: ['cClef', 15, 5.2],
  treble8: ['gClef8vb', 27, 4.9],
  tab: ['6stringTabClef', 21, 5.55],
  percussion: ['unpitchedPercussionClef1', 21, 6.2],
} as const;

function Staff({ sixLines = false }: { sixLines?: boolean }) {
  const lines = sixLines ? [8, 13.2, 18.4, 23.6, 28.8, 34] : [9, 15, 21, 27, 33];
  return (
    <path
      d={lines.map((y) => `M14 ${y}h36`).join(' ')}
      className="symbol-toolbox-ink"
      shapeRendering="crispEdges"
      strokeWidth={1.4}
    />
  );
}

function KeyIcon({ fifths }: { fifths: number }) {
  const positions = fifths > 0 ? [9, 18, 6, 15, 24, 12, 21] : [21, 12, 24, 15, 27, 18, 30];
  return (
    <>
      <Staff />
      {positions.slice(0, Math.abs(fifths)).map((y, index) => (
        <MusicGlyph
          key={index}
          name={fifths > 0 ? 'accidentalSharp' : 'accidentalFlat'}
          x={16.8 + index * 4.9}
          y={y}
          scale={4.85}
          onStaff
        />
      ))}
    </>
  );
}

function MeterIcon({ value }: { value: string }) {
  if (value === 'none') return <Staff />;
  if (value === 'C' || value === '¢')
    return (
      <>
        <Staff />
        <MusicGlyph name={value === 'C' ? 'timeSigCommon' : 'timeSigCutCommon'} x={32} y={21} scale={7.8} />
      </>
    );
  const [upper, lower] = value.split('/');
  return (
    <>
      <MusicGlyph name={`timeSig${upper}` as GlyphName} x={32} y={14} scale={6.15} />
      <MusicGlyph name={`timeSig${lower}` as GlyphName} x={32} y={27} scale={6.15} />
    </>
  );
}

function FretboardIcon({ name, frets }: { name: string; frets: FretboardShape }) {
  const highestFret = Math.max(...frets);
  const firstFret = highestFret <= 4 ? 1 : Math.min(...frets.filter((value) => value > 0));
  const rows = Math.max(4, highestFret - firstFret + 1);
  const fretHeight = 20 / rows;
  const left = 18;
  const top = 17;
  const gap = 5.6;
  return (
    <>
      <text className="symbol-toolbox-fretboard-label" x={32} y={9} textAnchor="middle">
        {name}
      </text>
      {firstFret > 1 && (
        <text className="symbol-toolbox-fret-number" x={14} y={22} textAnchor="end">
          {firstFret}
        </text>
      )}
      <path
        className="symbol-toolbox-ink"
        strokeWidth={0.7}
        d={`${Array.from({ length: 6 }, (_, index) => `M${left + index * gap} ${top}v20`).join(' ')} ${Array.from({ length: rows + 1 }, (_, index) => `M${left} ${top + index * fretHeight}h28`).join(' ')}`}
      />
      {firstFret === 1 && <path className="symbol-toolbox-ink" strokeWidth={1.05} d={`M${left} ${top}h28`} />}
      {frets.map((fret, index) => {
        const x = left + index * gap;
        if (fret > 0)
          return <circle key={index} cx={x} cy={top + (fret - firstFret + 0.5) * fretHeight} r={1.7} />;
        if (fret === 0)
          return (
            <circle key={index} className="symbol-toolbox-ink" strokeWidth={0.65} cx={x} cy={13.5} r={1.25} />
          );
        return (
          <path
            key={index}
            className="symbol-toolbox-ink"
            strokeWidth={0.65}
            d={`M${x - 1.2} 12.3l2.4 2.4m0-2.4l-2.4 2.4`}
          />
        );
      })}
    </>
  );
}

const octaves: Readonly<Record<string, GlyphName>> = {
  'octave-8va': 'ottavaAlta',
  'octave-8vb': 'ottavaBassaVb',
  'octave-15ma': 'quindicesimaAlta',
  'octave-15mb': 'quindicesimaBassaMb',
};
const lines: Readonly<Record<string, string>> = {
  crescendo: 'M14 21l36-7.5M14 21l36 7.5',
  diminuendo: 'M14 13.5l36 7.5M14 28.5l36-7.5',
  'pedal-bracket': 'M12 16v11h40V16',
  'pedal-start': 'M12 17v10h40',
  'pedal-change': 'M12 27h16l4-10 4 10h16',
  'pedal-end': 'M12 27h40V17',
  'glissando-straight': 'M12 27l40-16',
  'glissando-wavy': 'M12 29q2-7 5-3t5-3 5-3 5-3 5-3 5-3 5-3 5-3',
  portamento: 'M12 29C28 28 28 17 52 12',
  'guitar-vibrato': 'M9 24q3-7 6 0t6 0 6 0 6 0 6 0 6 0 6 0',
};

function LineIcon({ variant, notation }: { variant: string; notation: string }) {
  if (variant in octaves)
    return (
      <>
        <MusicGlyph name={octaves[variant]} x={22} y={21} scale={4.7} />
        <path className="symbol-toolbox-ink" d="M37 22h14" strokeWidth={1} strokeDasharray="2.5 1.5" />
        <path
          className="symbol-toolbox-ink"
          d={notation.endsWith('a') ? 'M51 22v5' : 'M51 22v-5'}
          strokeWidth={1}
        />
      </>
    );
  if (variant === 'pedal-mark')
    return (
      <>
        <MusicGlyph name="keyboardPedalPed" x={24} y={21} scale={6} />
        <MusicGlyph name="keyboardPedalUp" x={48} y={21} scale={5} />
      </>
    );
  if (variant === 'guitar-palm-mute' || variant === 'guitar-let-ring')
    return (
      <>
        <text className="symbol-toolbox-line-label" x={32} y={19} textAnchor="middle">
          {notation}
        </text>
        <path className="symbol-toolbox-ink" d="M13 25h39" strokeWidth={1} strokeDasharray="2.5 1.5" />
        <path className="symbol-toolbox-ink" d="M52 25v3.5" strokeWidth={1} />
      </>
    );
  return <path className="symbol-toolbox-ink" d={lines[variant]} strokeWidth={1.2} />;
}

function Preview({ icon, notation }: { icon: Icon; notation: string }) {
  switch (icon.kind) {
    case 'text':
      return icon.variant === 'plain' ? (
        <>
          <text className="symbol-toolbox-text-preview" x={27} y={27} textAnchor="middle">
            Abc
          </text>
          <path className="symbol-toolbox-ink" d="M48 12h6m-3 0v17m-3 0h6" strokeWidth={1.3} />
        </>
      ) : (
        <>
          <path className="symbol-toolbox-ink" d="M19 22V10l26-2v11M19 12l26-2" strokeWidth={1.6} />
          <ellipse cx={17} cy={22} rx={3} ry={1.8} transform="rotate(-20 17 22)" />
          <ellipse cx={43} cy={19} rx={3} ry={1.8} transform="rotate(-20 43 19)" />
          <text className="symbol-toolbox-lyric-preview" x={32} y={33} textAnchor="middle">
            Ly–ric
          </text>
        </>
      );
    case 'glyph': {
      const name = icon.glyph as keyof typeof dynamicPreviews;
      const [scale, verticalScale, y] = dynamicPreviews[name];
      return <MusicGlyph name={name} x={32} y={y} scale={scale} verticalScale={verticalScale} />;
    }
    case 'clef': {
      const [glyph, baseline, scale] = clefPositions[icon.shape];
      return (
        <g transform={icon.shape === 'treble8' ? 'translate(0 -2.5)' : undefined}>
          <Staff sixLines={icon.shape === 'tab'} />
          <MusicGlyph name={glyph} x={32} y={baseline} scale={scale} onStaff />
        </g>
      );
    }
    case 'key':
      return <KeyIcon fifths={icon.fifths} />;
    case 'meter':
      return <MeterIcon value={icon.value} />;
    case 'line':
      return <LineIcon variant={icon.variant} notation={notation} />;
    case 'fretboard':
      return <FretboardIcon name={icon.name} frets={icon.frets} />;
    case 'action':
      return null;
    case 'word':
      return (
        <text className="symbol-toolbox-tempo-preview" x={32} y={24.5} textAnchor="middle">
          {icon.value}
        </text>
      );
  }
}

export function SymbolToolIcon({ tool }: { tool: SymbolTool }) {
  return (
    <svg className="symbol-toolbox-icon" viewBox="0 0 64 42" aria-hidden="true" focusable="false">
      <Preview icon={tool.icon} notation={tool.notation} />
    </svg>
  );
}
