import type { ScorePart, StaffSymbol } from './types';
import { GUITAR_FRETBOARDS, type FretboardShape } from './guitarFretboards';

export type { FretboardShape } from './guitarFretboards';

export type SymbolToolGroupId =
  | 'text'
  | 'dynamics'
  | 'clefs'
  | 'key-signatures'
  | 'time-signatures'
  | 'octave-lines'
  | 'pedal-lines'
  | 'glissando'
  | 'tempo-lines'
  | 'guitar-lines'
  | 'fretboards';

type ClefShape = 'treble' | 'bass' | 'alto' | 'tenor' | 'treble8' | 'tab' | 'percussion';
export type SymbolToolIcon =
  | { kind: 'text'; variant: 'plain' | 'lyric' }
  | { kind: 'glyph'; glyph: string }
  | { kind: 'clef'; shape: ClefShape }
  | { kind: 'key'; fifths: number }
  | { kind: 'meter'; value: string }
  | { kind: 'line'; variant: string }
  | { kind: 'word'; value: string }
  | { kind: 'fretboard'; name: string; frets: FretboardShape }
  | { kind: 'action'; action: 'browse' | 'custom' };

export type SymbolTool = {
  id: string;
  group: SymbolToolGroupId;
  label: string;
  labelEn: string;
  notation: string;
  icon: SymbolToolIcon;
};

type SymbolToolGroup = {
  id: SymbolToolGroupId;
  label: string;
  columns: 2 | 3;
  tools: readonly SymbolTool[];
};

type ToolEntry = [id: string, label: string, labelEn: string, notation: string, icon: SymbolToolIcon];

function group(id: SymbolToolGroupId, label: string, columns: 2 | 3, tools: ToolEntry[]): SymbolToolGroup {
  return {
    id,
    label,
    columns,
    tools: tools.map(([toolId, label, labelEn, notation, icon]) => ({
      id: toolId,
      group: id,
      label,
      labelEn,
      notation,
      icon,
    })),
  };
}

function line(id: string, label: string, labelEn: string, notation: string): ToolEntry {
  return [id, label, labelEn, notation, { kind: 'line', variant: id }];
}

function word(id: string, label: string, labelEn: string, value: string): ToolEntry {
  return [id, label, labelEn, value, { kind: 'word', value }];
}

const dynamics = [
  ['mf', '中强', 'Mezzo forte', 'dynamicMF'],
  ['mp', '中弱', 'Mezzo piano', 'dynamicMP'],
  ['f', '强', 'Forte', 'dynamicForte'],
  ['p', '弱', 'Piano', 'dynamicPiano'],
  ['ff', '很强', 'Fortissimo', 'dynamicFF'],
  ['pp', '很弱', 'Pianissimo', 'dynamicPP'],
  ['fff', '极强', 'Fortississimo', 'dynamicFFF'],
  ['ppp', '极弱', 'Pianississimo', 'dynamicPPP'],
  ['sfz', '突强', 'Sforzato', 'dynamicSforzato'],
  ['sf', '突强', 'Sforzando', 'dynamicSforzando1'],
  ['fz', '强奏', 'Forzando', 'dynamicForzando'],
  ['fp', '强后立即弱', 'Forte piano', 'dynamicFortePiano'],
  ['rf', '加强', 'Rinforzando', 'dynamicRinforzando1'],
] as const;

const clefs: readonly [ClefShape, string, string, string][] = [
  ['treble', '高音谱号', 'Treble clef', 'treble'],
  ['bass', '低音谱号', 'Bass clef', 'bass'],
  ['alto', '中音谱号', 'Alto clef', 'alto'],
  ['tenor', '次中音谱号', 'Tenor clef', 'tenor'],
  ['treble8', '低八度高音谱号', 'Treble clef down an octave', 'treble8'],
  ['tab', '吉他六线谱号', 'Tablature clef', 'tab'],
  ['percussion', '打击乐谱号', 'Percussion clef', 'percussion'],
];

const keySignatures = [
  ['c', 'C', 'C', 0],
  ['g', 'G', 'G', 1],
  ['d', 'D', 'D', 2],
  ['a', 'A', 'A', 3],
  ['e', 'E', 'E', 4],
  ['b', 'B', 'B', 5],
  ['f-sharp', 'F♯', 'F#', 6],
  ['c-sharp', 'C♯', 'C#', 7],
  ['f', 'F', 'F', -1],
  ['b-flat', 'B♭', 'Bb', -2],
  ['e-flat', 'E♭', 'Eb', -3],
  ['a-flat', 'A♭', 'Ab', -4],
  ['d-flat', 'D♭', 'Db', -5],
  ['g-flat', 'G♭', 'Gb', -6],
  ['c-flat', 'C♭', 'Cb', -7],
] as const;

const meters = [
  ['4-4', '4/4', '4/4 拍', '4/4 time'],
  ['3-4', '3/4', '3/4 拍', '3/4 time'],
  ['2-4', '2/4', '2/4 拍', '2/4 time'],
  ['2-2', '2/2', '2/2 拍', '2/2 time'],
  ['6-8', '6/8', '6/8 拍', '6/8 time'],
  ['common', 'C', '普通拍子 (C)', 'Common time'],
  ['cut', '¢', '二二拍子 (¢)', 'Cut time'],
  ['none', 'none', '无拍号', 'No time signature'],
] as const;

export const SYMBOL_TOOL_GROUPS: readonly SymbolToolGroup[] = [
  group('text', '文本', 2, [
    ['text', '文本', 'Text', '', { kind: 'text', variant: 'plain' }],
    ['lyrics', '歌词', 'Lyrics', '', { kind: 'text', variant: 'lyric' }],
  ]),
  group('dynamics', '力度', 3, [
    ...dynamics.map(([mark, label, labelEn, glyph]): ToolEntry => [
      `dynamic-${mark}`,
      `${label} (${mark})`,
      labelEn,
      mark,
      { kind: 'glyph', glyph },
    ]),
    line('crescendo', '渐强', 'Crescendo', '<'),
    line('diminuendo', '渐弱', 'Diminuendo', '>'),
  ]),
  group(
    'clefs',
    '谱号',
    3,
    clefs.map(([shape, label, labelEn, notation]) => [
      `clef-${shape}`,
      label,
      labelEn,
      notation,
      { kind: 'clef', shape },
    ]),
  ),
  group(
    'key-signatures',
    '调号',
    3,
    keySignatures.map(([id, display, key, fifths]) => [
      `key-${id}`,
      `${display} 大调调号`,
      `${key} major key signature`,
      key,
      { kind: 'key', fifths },
    ]),
  ),
  group(
    'time-signatures',
    '拍号',
    3,
    meters.map(([id, value, label, labelEn]) => [
      `meter-${id}`,
      label,
      labelEn,
      value,
      { kind: 'meter', value },
    ]),
  ),
  group('octave-lines', '八度线', 3, [
    line('octave-8va', '升八度 (8va)', 'Octave up', '8va'),
    line('octave-8vb', '降八度 (8vb)', 'Octave down', '8vb'),
    line('octave-15ma', '升两个八度 (15ma)', 'Two octaves up', '15ma'),
    line('octave-15mb', '降两个八度 (15mb)', 'Two octaves down', '15mb'),
  ]),
  group('pedal-lines', '踏板线', 3, [
    line('pedal-mark', '延音踏板记号', 'Sustain pedal marks', 'Ped.'),
    line('pedal-bracket', '延音踏板线', 'Sustain pedal bracket', 'Ped.'),
    line('pedal-start', '踩下踏板', 'Pedal down', 'Ped.'),
    line('pedal-change', '换踏板', 'Change pedal', 'Ped. change'),
    line('pedal-end', '松开踏板', 'Pedal up', 'Ped. release'),
  ]),
  group('glissando', '滑音', 3, [
    line('glissando-straight', '直线滑音', 'Straight glissando', 'gliss.'),
    line('glissando-wavy', '波线滑音', 'Wavy glissando', 'gliss.'),
    line('portamento', '连续滑音', 'Portamento', 'port.'),
  ]),
  group('tempo-lines', '渐慢和渐快', 2, [
    word('tempo-rit', '渐慢 (rit.)', 'Ritardando', 'rit.'),
    word('tempo-rall', '渐慢 (rall.)', 'Rallentando', 'rall.'),
    word('tempo-accel', '渐快 (accel.)', 'Accelerando', 'accel.'),
    word('tempo-poco-rit', '稍慢 (poco rit.)', 'Poco ritardando', 'poco rit.'),
    word('tempo-poco-rall', '稍慢 (poco rall.)', 'Poco rallentando', 'poco rall.'),
    word('tempo-poco-accel', '稍快 (poco accel.)', 'Poco accelerando', 'poco accel.'),
    word('tempo-molto-rit', '明显渐慢 (molto rit.)', 'Molto ritardando', 'molto rit.'),
    word('tempo-molto-rall', '明显渐慢 (molto rall.)', 'Molto rallentando', 'molto rall.'),
    word('tempo-molto-accel', '明显渐快 (molto accel.)', 'Molto accelerando', 'molto accel.'),
    word('tempo-a-tempo', '恢复原速 (A Tempo)', 'A tempo', 'A Tempo'),
    word('tempo-primo', '恢复曲首速度 (Tempo Primo)', 'Tempo primo', 'Tempo Primo'),
  ]),
  group('guitar-lines', '吉他线', 2, [
    line('guitar-palm-mute', '掌闷音 (P.M.)', 'Palm mute', 'P.M.'),
    line('guitar-let-ring', '保持余音 (let ring)', 'Let ring', 'let ring'),
    line('guitar-vibrato', '吉他颤音线', 'Guitar vibrato', 'vibrato'),
  ]),
  group('fretboards', '指板', 3, [
    ...GUITAR_FRETBOARDS.map(({ id, name, notation, frets }): ToolEntry => [
      `fretboard-${id}`,
      `${name} 和弦指法`,
      `${name} chord diagram`,
      notation,
      { kind: 'fretboard', name, frets },
    ]),
    ['fretboard-browse', '浏览和弦', 'Browse chords', '', { kind: 'action', action: 'browse' }],
    ['fretboard-custom', '自定义和弦', 'Custom chord', '', { kind: 'action', action: 'custom' }],
  ]),
];

export const SYMBOL_TOOLS: readonly SymbolTool[] = SYMBOL_TOOL_GROUPS.flatMap(({ tools }) => tools);

const catalog = new Map(SYMBOL_TOOLS.map(tool => [tool.id, tool]));
export const lookupSymbol = (id: string) => catalog.get(id);
export function validStaffSymbol(mark: StaffSymbol): boolean {
  return !!mark && !!lookupSymbol(mark.tool) && Number.isInteger(mark.staff) && mark.staff >= 1
    && Number.isFinite(mark.beat) && mark.beat >= 0
    && (mark.endBeat === undefined || (Number.isFinite(mark.endBeat) && mark.endBeat > mark.beat))
    && (mark.text === undefined || (typeof mark.text === 'string' && mark.text.length <= 240))
    && (mark.frets === undefined || (Array.isArray(mark.frets) && mark.frets.length === 6
      && mark.frets.every(n => Number.isInteger(n) && n >= -1 && n <= 24)));
}


// The pointer preview and engraving query the same signatures. Keep one sorted timeline per staff.
const signatureTimelines = new WeakMap<StaffSymbol[], Map<string, StaffSymbol[]>>();
export function signatureAt(part: ScorePart, staff: number, beat: number, group: 'clefs' | 'key-signatures') {
  if (!part.symbols?.length) return;
  let timelines = signatureTimelines.get(part.symbols);
  if (!timelines) {
    timelines = new Map();
    for (const mark of part.symbols) {
      const kind = lookupSymbol(mark.tool)?.group;
      if (kind !== 'clefs' && kind !== 'key-signatures') continue;
      const key = mark.staff + '/' + kind;
      const timeline = timelines.get(key) ?? [];
      timeline.push(mark);
      timelines.set(key, timeline);
    }
    for (const timeline of timelines.values()) timeline.sort((left, right) => left.beat - right.beat);
    signatureTimelines.set(part.symbols, timelines);
  }
  const timeline = timelines.get(staff + '/' + group);
  if (!timeline) return;
  let first = 0, last = timeline.length;
  while (first < last) {
    const mid = (first + last) >>> 1;
    if (timeline[mid].beat <= beat + 1e-6) first = mid + 1;
    else last = mid;
  }
  return timeline[first - 1];
}
