import { lookupSymbol, signatureAt, validStaffSymbol } from './symbolTools';
import { canSpeak } from './vocalDelivery';
import { canReadLyrics, lyricReadings } from './lyricReadings';
import { frozenFormPlan } from './auditionPlan';
import { arrangementMethods, validEnsemble, validRecordingIntro, validWrittenSections } from './arrangementEngines';
import * as ToneMidi from '@tonejs/midi';
import { normalizeMidiNotation, projectArrangementNotation } from './midiNotation';
import { writtenGroove } from './sungGrid';
import { musicXmlKind, parseChord, withoutSlashBass } from './chordSymbols';
import type { Midi as MidiType } from '@tonejs/midi';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { parseMidi, writeMidi } from 'midi-file';
import type { AbcRenderResult, ChordEvent, Clef, GraceNote, NoteArticulation, NoteEvent, NoteOrnament, ScorePart, ScoreProject, SourceTuplet, WrittenPitch } from './types';
import { GRACE_VALUES, MAX_GRACES, gracePitch, graceValue, validGrace } from './graceNotes';
import { createEngravingPlan } from './engraving';
import { layoutOf, planSystems, validateLayout } from './layout';
import { validateLeadPhraseReview } from './leadPhraseReview';
import { validLeadOwnership } from './leadOwnership';
import { validRetainedLeadEvent } from './leadEventIdentity';
import { validBranchChoices, validBranchReport } from './confirmedBranch';
import { validGraceSpellings } from './recognizedGrace';
import { noteAttackAccent, noteGateRatio, notePlaybackLevel } from './dynamics';
import { midiPerformanceNotes } from './performance';
import { noteConnections } from './noteConnections';
import { NATIVE_SYMBOL_DATA, NATIVE_SYMBOL_ID, readNativeStaffSymbol, staffSymbolNoteNotations, staffSymbolXmlEvents, symbolOctaveOffset } from './musicXmlSymbols';
import type { MeasureRange } from './scoreWindow';
import { NOTE_ARTICULATIONS, NOTE_ORNAMENTS } from './noteMarks';
import { dotMultiplier, hasWrittenHalfTick, roundWrittenBeat, writtenDurationBases, writtenDurationValue, writtenPlainDurations } from './writtenDuration';

const Midi = ToneMidi.Midi ?? (ToneMidi as unknown as { default: typeof ToneMidi }).default.Midi;

const EPSILON = 0.00001;
const DIVISIONS = 960;
const PALETTE = ['#b35c42', '#6b8068', '#577e91', '#927448', '#887286', '#697983'];
const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const FIFTHS: Record<string, number> = {
  Cb: -7,
  Gb: -6,
  Db: -5,
  Ab: -4,
  Eb: -3,
  Bb: -2,
  F: -1,
  C: 0,
  G: 1,
  D: 2,
  A: 3,
  E: 4,
  B: 5,
  'F#': 6,
  'C#': 7,
  Abm: -7,
  Ebm: -6,
  Bbm: -5,
  Fm: -4,
  Cm: -3,
  Gm: -2,
  Dm: -1,
  Am: 0,
  Em: 1,
  Bm: 2,
  'F#m': 3,
  'C#m': 4,
  'G#m': 5,
  'D#m': 6,
  'A#m': 7,
};

export const newId = (prefix = 'id'): string =>
  `${prefix}-${globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`}`;
export const beatsPerBar = (project: Pick<ScoreProject, 'timeSignature'>): number =>
  (project.timeSignature[0] * 4) / project.timeSignature[1];
const notationBeatUnit = ([beats, unit]: ScoreProject['timeSignature']): number =>
  unit === 8 && beats >= 6 && beats % 3 === 0 ? 1.5 : 4 / unit;
export const pitchName = (midi: number): string =>
  `${SHARP_NAMES[((Math.round(midi) % 12) + 12) % 12]}${Math.floor(Math.round(midi) / 12) - 1}`;
const cleanText = (text: string): string => text.replace(/[\r\n\u0000-\u001f]/g, ' ').trim();
// abcjs can consume a '*' skip on a rest. A blank syllable (~) instead attaches
// to the next sounding note, just like the text in the other lyric row.
const abcLyric = (text?: string): string =>
  text && cleanText(text).replace(/[_*|~\\]/g, '').replace(/-/g, '\\-').replace(/\s+/g, '~') || '~';
const abcText = (text: string): string => cleanText(text).replace(/["\\]/g, '');
const xmlText = (text: string | number): string =>
  String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
const roundBeat = (beat: number): number => Math.round(beat * DIVISIONS) / DIVISIONS;

// Notation formats sustain a harmony until the next symbol. Explicit N.C.
// changes prevent a real gap from becoming a held chord after export/import.
function harmonyChanges(project: ScoreProject): ChordEvent[] {
  const chords = [...project.chords].sort((a, b) => a.start - b.start);
  const total = project.measures * beatsPerBar(project);
  const changes: ChordEvent[] = [];
  const noChord = (start: number, end: number) => {
    if (end > start + EPSILON)
      changes.push({ start, duration: end - start, symbol: 'N.C.', pitches: [] });
  };
  if (!chords.length) {
    if (project.source.analysis?.quality?.['harmony.preserveGaps'] === true) noChord(0, total);
    return changes;
  }
  noChord(0, chords[0].start);
  let covered = 0;
  chords.forEach((chord, index) => {
    changes.push(chord);
    covered = Math.max(covered, chord.start + chord.duration);
    noChord(covered, chords[index + 1]?.start ?? total);
  });
  return changes;
}

function parseKey(key: string): string | undefined {
  const normalized = key
    .trim()
    .replace(/♯/g, '#')
    .replace(/♭/g, 'b')
    .replace(/\s*(major|maj|大调)$/i, '')
    .replace(/\s*(minor|min|小调)$/i, 'm')
    .replace(/\s+/g, '');
  const canonical = normalized.charAt(0).toUpperCase() + normalized.slice(1);
  if (Object.hasOwn(FIFTHS, canonical)) return canonical;
  // Pitch-class estimators can use one set of tonic names for both modes.
  // Spell unsupported signatures with their enharmonic tonic, preserving mode.
  const minor = canonical.endsWith('m');
  const tonic = minor ? canonical.slice(0, -1) : canonical;
  const pc = (minor ? FLAT_NAMES : SHARP_NAMES).indexOf(tonic);
  if (pc < 0) return;
  return minor ? SHARP_NAMES[pc] + 'm' : FLAT_NAMES[pc];
}

export const normalizeKey = (key: string): string => parseKey(key) ?? 'C';

/** Pitch names that read naturally in this key: flats in flat keys, sharps otherwise. */
export const keyPitchNames = (key: string): readonly string[] =>
  (FIFTHS[normalizeKey(key)] ?? 0) < 0 ? FLAT_NAMES : SHARP_NAMES;

export function transposeKey(key: string, semitones: number): string {
  const normalized = normalizeKey(key);
  const minor = normalized.endsWith('m');
  const root = normalized.replace(/m$/, '');
  let pc = SHARP_NAMES.indexOf(root);
  if (pc < 0) pc = FLAT_NAMES.indexOf(root);
  if (root === 'Cb') pc = 11;
  const names = semitones < 0 || (FIFTHS[normalized] ?? 0) < 0 ? FLAT_NAMES : SHARP_NAMES;
  const target = (((pc + semitones) % 12) + 12) % 12;
  const suffix = minor ? 'm' : '';
  const result = names[target] + suffix;
  const alternate = names === SHARP_NAMES ? FLAT_NAMES : SHARP_NAMES;
  return result in FIFTHS ? result : alternate[target] + suffix;
}

function projectShell(kind: ScoreProject['source']['kind'], title: string): ScoreProject {
  const now = new Date().toISOString();
  return {
    version: 1,
    id: newId('score'),
    title,
    composer: '',
    tempo: 100,
    timeSignature: [4, 4],
    key: 'C',
    measures: 1,
    parts: [],
    chords: [],
    source: { kind, warnings: [] },
    createdAt: now,
    updatedAt: now,
  };
}

const OMR_ISSUE_KINDS = ['measure-overfull', 'measure-underfull', 'no-anchor', 'page-part-mismatch', 'text-discarded', 'text-attached', 'engine-warning'];

/** Bounds and shape of OMR review geometry (interface decision 2026-11-15). */
export function validateOmrReview(review: unknown): string[] {
  const bad = (message: string) => [`识谱对照数据无效：${message}`];
  const finite = (value: unknown, max = 1e6): value is number => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= max;
  const count = (value: unknown, max: number): value is number => Number.isInteger(value) && (value as number) >= 0 && (value as number) <= max;
  const box = (value: unknown) => Array.isArray(value) && value.length === 4 && value.every((v) => finite(v)) && value[0] <= value[2] && value[1] <= value[3];
  const text = (value: unknown, max: number) => typeof value === 'string' && value.length <= max;
  if (!review || typeof review !== 'object' || Array.isArray(review)) return bad('不是对象');
  const r = review as Record<string, unknown>;
  if (r.version !== 1) return bad('版本不受支持');
  if (r.engine !== 'homr' && r.engine !== 'audiveris') return bad('引擎未知');
  for (const [key, max] of [['pages', 200], ['staves', 20_000], ['measures', 100_000], ['notes', 100_000], ['issues', 20_000]] as const)
    if (!Array.isArray(r[key]) || (r[key] as unknown[]).length > max) return bad(`${key} 缺失或超过 ${max} 项`);
  const pages = r.pages as Array<Record<string, unknown>>;
  if (pages.some((p) => !p || !count(p.page, 199) || !finite(p.width) || !finite(p.height) || (p.width as number) <= 0 || (p.height as number) <= 0 || !count(p.firstMeasure, 100_000) || !count(p.measureCount, 100_000)))
    return bad('页面尺寸或小节范围');
  const pageOk = (value: unknown) => count(value, 199);
  if ((r.staves as Array<Record<string, unknown>>).some((s) => !s || !pageOk(s.page) || !count(s.system, 10_000) || !count(s.partIndex, 31) || !box(s.box) || typeof s.grand !== 'boolean'))
    return bad('谱表框');
  if ((r.measures as Array<Record<string, unknown>>).some((m) => !m || !count(m.partIndex, 31) || !count(m.measure, 100_000) || !pageOk(m.page) || !count(m.system, 10_000) || !box(m.box)
    || !Array.isArray(m.edges) || m.edges.length !== 2 || m.edges.some((e) => e !== 'barline' && e !== 'estimated')))
    return bad('小节框');
  if ((r.notes as Array<Record<string, unknown>>).some((n) => !n || !text(n.ref, 100) || !count(n.partIndex, 31) || !count(n.measure, 100_000) || !finite(n.onsetBeats) || !count(n.staff, 16) || !pageOk(n.page)
    || (n.point !== null && !(Array.isArray(n.point) && n.point.length === 2 && n.point.every((v) => finite(v)))) || n.precision !== 'approximate'))
    return bad('音符锚点');
  if ((r.issues as Array<Record<string, unknown>>).some((i) => !i || !OMR_ISSUE_KINDS.includes(i.kind as string) || (i.severity !== 'check' && i.severity !== 'info') || !text(i.message, 2000)
    || (i.page !== undefined && !pageOk(i.page)) || (i.partIndex !== undefined && !count(i.partIndex, 31)) || (i.measure !== undefined && !count(i.measure, 100_000))
    || (i.noteRef !== undefined && !text(i.noteRef, 100)) || (i.box !== undefined && !box(i.box)) || (i.evidence !== undefined && !text(i.evidence, 2000))))
    return bad('可疑原因');
  return [];
}

export function validateProject(project: ScoreProject): string[] {
  const problems: string[] = [];
  const boundedText = (value: unknown, length = 1000): value is string =>
    typeof value === 'string' && value.length <= length;
  const stringList = (value: unknown): value is string[] =>
    Array.isArray(value) && value.length <= 10_000 && value.every((item) => boundedText(item, 20_000));
  const score = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
  const optionalText = (value: unknown, length = 1000): boolean =>
    value === undefined || boundedText(value, length);
  if (!project || typeof project !== 'object') return ['工程不是有效的对象。'];
  if (project.version !== 1) problems.push('不支持此工程版本。');
  if (!boundedText(project.id) || !project.id || !boundedText(project.title, 10_000))
    problems.push('工程缺少编号或标题。');
  if (!boundedText(project.composer, 10_000)) problems.push('作曲者必须是文字。');
  if (!boundedText(project.key, 40) || !parseKey(project.key))
    problems.push('调号必须是受支持的大小调，例如 C、F#、Bbm。');
  if (!boundedText(project.createdAt) || !boundedText(project.updatedAt)) problems.push('工程时间信息无效。');
  if (!Number.isFinite(project.tempo) || project.tempo < 10 || project.tempo > 500)
    problems.push('速度必须在 10–500 BPM 之间。');
  const meter = project.timeSignature;
  if (
    !Array.isArray(meter) ||
    meter.length !== 2 ||
    !Number.isInteger(meter[0]) ||
    meter[0] < 1 ||
    meter[0] > 32 ||
    ![1, 2, 4, 8, 16, 32].includes(meter[1])
  )
    problems.push('拍号无效。');
  if (!Number.isInteger(project.measures) || project.measures < 1 || project.measures > 2048)
    problems.push('小节数必须在 1–2048 之间。');
  if (!Array.isArray(project.parts) || project.parts.length < 1 || project.parts.length > 32)
    return [...problems, '工程应有 1–32 个声部。'];
  const limit = Array.isArray(meter) && meter[1] ? (project.measures * meter[0] * 4) / meter[1] : Infinity;
  const partIds = new Set<string>();
  let noteCount = 0;
  for (const part of project.parts) {
    if (!part || typeof part !== 'object') {
      problems.push('声部数据无效。');
      continue;
    }
    if (!boundedText(part.id) || !part.id || partIds.has(part.id)) problems.push('声部编号重复或缺失。');
    partIds.add(part.id);
    if (!boundedText(part.name) || !boundedText(part.shortName) || !boundedText(part.instrument))
      problems.push('声部名称或音色无效。');
    if (
      !boundedText(part.color, 100) ||
      !/^(?:#[0-9a-f]{3,8}|[a-z]{1,24}|(?:rgb|rgba|hsl|hsla)\([0-9.,%\s+-]+\))$/i.test(part.color)
    )
      problems.push(`${part.name}: 声部颜色无效。`);
    if (!['lead', 'harmony', 'bass', 'percussion', 'instrument'].includes(part.role))
      problems.push(`${part.name}: 声部角色无效。`);
    const roleSource = (part as ScorePart & { roleSource?: 'manual' | 'model' }).roleSource;
    if (roleSource !== undefined && !['manual', 'model'].includes(roleSource))
      problems.push(`${part.name}: 声部角色来源无效。`);
    if (typeof part.muted !== 'boolean' || typeof part.solo !== 'boolean')
      problems.push(`${part.name}: 静音或独奏状态无效。`);
    if (part.pan !== undefined && (!Number.isFinite(part.pan) || part.pan < -1 || part.pan > 1))
      problems.push(`${part.name}: 声像必须在 -1–1 之间。`);
    if (
      part.range !== undefined &&
      (!Array.isArray(part.range) ||
        part.range.length !== 2 ||
        part.range.some((pitch) => !Number.isInteger(pitch) || pitch < 0 || pitch > 127) ||
        part.range[0] > part.range[1])
    )
      problems.push(`${part.name}: 音域无效。`);
    if (!optionalText(part.stemUrl, 10_000)) problems.push(`${part.name}: 分轨地址必须是文字。`);
    if (part.sourceId !== undefined && (typeof part.sourceId !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(part.sourceId)))
      problems.push(`${part.name}: 声源编号无效。`);
    if (!Number.isInteger(part.program) || part.program < 0 || part.program > 127)
      problems.push(`${part.name}: GM 音色编号无效。`);
    if (!Number.isFinite(part.volume) || part.volume < 0 || part.volume > 1)
      problems.push(`${part.name}: 音量无效。`);
    if (part.symbols !== undefined && (!Array.isArray(part.symbols) || part.symbols.length > 20000 || !part.symbols.every(validStaffSymbol))) problems.push('谱表记号无效。');
    if (!['treble', 'treble8', 'bass', 'alto', 'percussion'].includes(part.clef))
      problems.push(`${part.name}: 谱号无效。`);
    if (
      part.staves !== undefined &&
      (!Array.isArray(part.staves) ||
        !part.staves.length ||
        part.staves.length > 16 ||
        part.staves.some(
          (staff) =>
            !staff ||
            !Number.isInteger(staff.number) ||
            staff.number < 1 ||
            staff.number > 16 ||
            !['treble', 'treble8', 'bass', 'alto', 'percussion'].includes(staff.clef),
        ) ||
        new Set(part.staves.map((staff) => staff.number)).size !== part.staves.length)
    )
      problems.push(`${part.name}: 多谱表定义无效。`);
    if (
      part.pedals !== undefined &&
      (!Array.isArray(part.pedals) ||
        part.pedals.length > 10_000 ||
        part.pedals.some(
          (pedal) => !pedal || !Number.isFinite(pedal.start) || !Number.isFinite(pedal.end) || pedal.start < 0 || pedal.end <= pedal.start,
        ))
    )
      problems.push(`${part.name}: 踏板记号无效。`);
    if (
      part.pedalSustain !== undefined &&
      (!Array.isArray(part.pedalSustain) || part.pedalSustain.length > 20_000 ||
        part.pedalSustain.some((p) => !p || !Number.isFinite(p.start) || !Number.isFinite(p.end) || p.start < 0 || p.end <= p.start))
    )
      problems.push(`${part.name}: 踏板延音数据无效。`);
    if (!Array.isArray(part.notes)) {
      problems.push(`${part.name}: 音符列表无效。`);
      continue;
    }
    noteCount += part.notes.length;
    const ids = new Set<string>();
    for (const note of part.notes) {
      if (!note || typeof note !== 'object') {
        problems.push(`${part.name}: 音符数据无效。`);
        break;
      }
      if (!boundedText(note.id) || !note.id || ids.has(note.id)) {
        problems.push(`${part.name}: 音符编号重复或缺失。`);
        break;
      }
      ids.add(note.id);
      if (note.midi !== null && (!Number.isInteger(note.midi) || note.midi < 0 || note.midi > 127)) {
        problems.push(`${part.name}: 音高必须为 MIDI 0–127 或休止符。`);
        break;
      }
      if (note.vocalDelivery !== undefined && (note.vocalDelivery !== 'spoken' ||
          part.role === 'percussion' || !canSpeak(note))) {
        problems.push(`${part.name} 的念白标记只能用于没有装饰音或琶音的发声音符。`);
        break;
      }
      if (note.restMidi !== undefined && (!Number.isInteger(note.restMidi) || note.restMidi < 0 || note.restMidi > 127)) {
        problems.push(`${part.name}: 休止符的原音高必须在 MIDI 0–127 之间。`);
        break;
      }
      if (note.writtenPitch !== undefined && !validWrittenPitch(note.writtenPitch)) {
        problems.push(`${part.name}: 谱写音高无效。`);
        break;
      }
      if (note.graceBefore !== undefined && (!Array.isArray(note.graceBefore) || !note.graceBefore.length ||
          note.graceBefore.length > MAX_GRACES || part.role === 'percussion' || note.graceBefore.some(g => !validGrace(g) ||
            (g.writtenPitch !== undefined && (!validWrittenPitch(g.writtenPitch) || writtenPitchMidi(g.writtenPitch) !== g.midi)) ||
            gracePitch(g,note.midi) < 0 || gracePitch(g,note.midi) > 127))) {
        problems.push(`${part.name}: 倚音音高、组长或记谱时值无效。`);
        break;
      }
      noteCount += note.graceBefore?.length ?? 0;
      if (
        !Number.isFinite(note.start) ||
        note.start < 0 ||
        !Number.isFinite(note.duration) ||
        note.duration <= 0 ||
        note.duration > 8192 ||
        note.start + note.duration > limit + 0.005
      ) {
        problems.push(`${part.name}: 音符时值、起点或小节边界无效。`);
        break;
      }
      if (!Number.isFinite(note.velocity) || note.velocity < 0 || note.velocity > 1) {
        problems.push(`${part.name}: 音符力度无效。`);
        break;
      }
      if (!optionalText(note.lyric, 10_000)) {
        problems.push(`${part.name}: 歌词必须是文字。`);
        break;
      }
      if (!optionalText(note.lyricReading, 160)) {
        problems.push(`${part.name} 的歌词注音无效。`);
        break;
      }
      if (note.confidence !== undefined && !score(note.confidence)) {
        problems.push(`${part.name}: 音符模型分必须在 0–1 之间。`);
        break;
      }
      if (note.retainedLeadEvent !== undefined && !validRetainedLeadEvent(note.retainedLeadEvent))
        problems.push('识别音符的编辑来源无效。');
      if (note.origin !== undefined && !['transcribed', 'arranged', 'manual', 'demo'].includes(note.origin)) {
        problems.push(`${part.name}: 音符来源无效。`);
        break;
      }
      if (note.articulation !== undefined && !Object.hasOwn(NOTE_ARTICULATIONS, note.articulation)) {
        problems.push(`${part.name}: 奏法无效。`);
        break;
      }
      if (note.ornament !== undefined && !Object.hasOwn(NOTE_ORNAMENTS, note.ornament)) {
        problems.push(`${part.name}: 装饰音无效。`);
        break;
      }
      if (note.fermata !== undefined && typeof note.fermata !== 'boolean') problems.push(`${part.name}: 延长号无效。`);
      if (!optionalText(note.slurTo) || !optionalText(note.tieTo)) {
        problems.push(`${part.name}: 连线目标必须是音符编号。`);
        break;
      }
      if (note.arpeggio !== undefined && typeof note.arpeggio !== 'boolean') problems.push(`${part.name}: 琶音记号无效。`);
      if (note.arpeggioDirection !== undefined && note.arpeggioDirection !== 'up' && note.arpeggioDirection !== 'down')
        problems.push(`${part.name}: 琶音方向无效。`);
      if (note.arpeggioNumber !== undefined && !validArpeggioNumber(note.arpeggioNumber))
        problems.push(`${part.name}: 琶音组编号无效。`);
      if (
        note.arpeggioAttackDuration !== undefined &&
        (!Number.isFinite(note.arpeggioAttackDuration) || note.arpeggioAttackDuration <= 0)
      ) {
        problems.push(`${part.name}: 琶音首段时值无效。`);
        break;
      }
      if (
        note.arpeggioOffset !== undefined &&
        (!Number.isFinite(note.arpeggioOffset) || note.arpeggioOffset < 0)
      ) {
        problems.push(`${part.name}: 琶音起音延迟无效。`);
        break;
      }
      if (note.dynamic !== undefined && !['pp', 'p', 'mp', 'mf', 'f', 'ff'].includes(note.dynamic)) {
        problems.push(`${part.name}: 力度记号无效。`);
        break;
      }
      if (note.dynamicScope !== undefined && !['staff', 'voice'].includes(note.dynamicScope)) {
        problems.push(`${part.name}: 力度范围无效。`);
        break;
      }
      if (
        note.staff !== undefined &&
        (!Number.isInteger(note.staff) ||
          note.staff < 1 ||
          note.staff > 16 ||
          (Array.isArray(part.staves) && !part.staves.some((staff) => staff.number === note.staff)))
      ) {
        problems.push(`${part.name}: 音符谱表编号无效。`);
        break;
      }
      if (!optionalText(note.voice, 100)) {
        problems.push(`${part.name}: 原始声部编号无效。`);
        break;
      }
      if (!optionalText(note.sourceRef, 100)) {
        problems.push(`${part.name}: 识谱音符引用无效。`);
        break;
      }
      if (note.sourceTuplet !== undefined && !validSourceTuplet(note.sourceTuplet)) {
        problems.push(`${part.name}: 连音组时值无效。`);
        break;
      }
    }
  }
  if (noteCount > 100_000) problems.push('工程超过 100,000 个音符的安全上限。');
  if (!Array.isArray(project.chords)) problems.push('和弦列表无效。');
  else if (
    project.chords.length > 100_000 ||
    project.chords.some(
      (chord) =>
        !chord ||
        !boundedText(chord.symbol) ||
        !Number.isFinite(chord.start) ||
        chord.start < 0 ||
        !Number.isFinite(chord.duration) ||
        chord.duration <= 0 ||
        chord.start + chord.duration > limit + 0.005 ||
        !Array.isArray(chord.pitches) ||
        !chord.pitches.length ||
        chord.pitches.length > 128 ||
        chord.pitches.some((pitch) => !Number.isInteger(pitch) || pitch < 0 || pitch > 127) ||
        (chord.confidence !== undefined && !score(chord.confidence)),
    )
  )
    problems.push('和弦数据无效。');
  if (
    !project.source ||
    !stringList(project.source.warnings) ||
    !['demo', 'audio', 'midi', 'musicxml', 'manual', 'omr'].includes(project.source.kind) ||
    !optionalText(project.source.engine) ||
    !optionalText(project.source.filename)
  )
    problems.push('工程来源信息无效。');
  else if (
    project.source.detectedInstruments !== undefined &&
    (!Array.isArray(project.source.detectedInstruments) ||
      project.source.detectedInstruments.length > 1000 ||
      project.source.detectedInstruments.some(
        (item) =>
          !item || !boundedText(item.name) || !boundedText(item.method, 10_000) || !score(item.confidence),
      ))
  )
    problems.push('乐器候选信息无效。');
  if (project.source?.arrangementSections !== undefined && !validWrittenSections(project.source.arrangementSections))
    problems.push('源谱中的段落标记无效。');
  if (project.source?.analysis !== undefined) {
    const analysis = project.source.analysis;
    const rhythm = analysis?.rhythm;
    const timeList = (value: unknown): boolean =>
      value === undefined ||
      (Array.isArray(value) &&
        value.length <= 100_000 &&
        value.every((item) => typeof item === 'number' && Number.isFinite(item) && item >= 0));
    if (
      !analysis ||
      !stringList(analysis.transforms) ||
      !optionalText(analysis.rawProjectUrl, 10_000) ||
      (rhythm !== undefined &&
        (!rhythm ||
          !Number.isFinite(rhythm.bpm) ||
          rhythm.bpm <= 0 ||
          !Number.isFinite(rhythm.offsetSeconds) ||
          !boundedText(rhythm.method, 10_000) ||
          !timeList(rhythm.beatTimesSeconds) ||
          !timeList(rhythm.downbeatTimesSeconds) ||
          (rhythm.confidence !== undefined && !score(rhythm.confidence)))) ||
      (analysis.quality !== undefined &&
        (!analysis.quality ||
          typeof analysis.quality !== 'object' ||
          Array.isArray(analysis.quality) ||
          Object.values(analysis.quality).some(
            (value) =>
              value !== null &&
              typeof value !== 'boolean' &&
              typeof value !== 'string' &&
              !(typeof value === 'number' && Number.isFinite(value)),
          )))
    )
      problems.push('音频分析来源信息无效。');
  }
  if (project.source?.pages !== undefined && (!Array.isArray(project.source.pages) || project.source.pages.length > 200 || project.source.pages.some(url => typeof url !== 'string' || url.length > 10000))) problems.push('原始谱页引用无效。');
  if (project.source?.omrReview !== undefined) {
    problems.push(...validateOmrReview(project.source.omrReview));
    const pageCount = project.source.pages?.length;
    // Bundles detach pages while validating; otherwise every page index must exist.
    if (pageCount !== undefined && project.source.omrReview?.pages?.some?.((page) => page.page >= pageCount))
      problems.push('识谱对照数据无效：页码超出原始谱页数量');
  }
  const layoutProblem = validateLayout(project.layout, project.measures);
  if (layoutProblem) problems.push(layoutProblem);
  if (project.source?.analysisStartSeconds !== undefined && (!Number.isFinite(project.source.analysisStartSeconds) || project.source.analysisStartSeconds < 0)) problems.push('分析起点无效。');
  const uncertain = project.source?.analysis?.uncertaintyIntervals;
  if (uncertain !== undefined && (!Array.isArray(uncertain) || uncertain.length > 10000 || uncertain.some(item => !item || typeof item.partId !== 'string' || typeof item.reason !== 'string' || !Number.isFinite(item.startSeconds) || !Number.isFinite(item.endSeconds) || item.startSeconds < 0 || item.endSeconds <= item.startSeconds || item.alternatives !== undefined && (!Array.isArray(item.alternatives) || item.alternatives.some(value => typeof value !== 'string'))))) problems.push('待核对时间区间无效。');
  const leadPhraseReview = project.source?.analysis?.leadPhraseReview;
  // A clipped arrangement or a later bar edit can make a historical phrase out of bounds.
  // Suppress that review in the UI rather than making an otherwise valid score unplayable.
  if (leadPhraseReview !== undefined) problems.push(...validateLeadPhraseReview(leadPhraseReview));
  const leadOwnership = project.source?.analysis?.leadOwnership;
  if (leadOwnership !== undefined && !validLeadOwnership(leadOwnership))
    problems.push('主唱归属核对数据无效。');
  if (project.source?.analysis?.confirmedBranchPhrases!==undefined && !validBranchChoices(project.source.analysis.confirmedBranchPhrases))
    problems.push('听者保存的局部主线选择记录无效。');
  if (project.source?.analysis?.graceSpellings!==undefined && !validGraceSpellings(project.source.analysis.graceSpellings))
    problems.push('倚音校订的原始两音记录无效。');
  if (project.originalAudio !== undefined) {
    const audio = project.originalAudio;
    if (
      !audio ||
      !boundedText(audio.name, 10_000) ||
      !boundedText(audio.url, 100_000) ||
      (audio.fileUrl !== undefined && !boundedText(audio.fileUrl, 100_000)) ||
      !Number.isFinite(audio.duration) ||
      audio.duration < 0 ||
      !Number.isFinite(audio.offsetSeconds) ||
      Math.abs(audio.offsetSeconds) > 86400 ||
      (audio.alignedThroughBar !== undefined && (!Number.isSafeInteger(audio.alignedThroughBar) || audio.alignedThroughBar < 1)) ||
      (audio.tempo !== undefined && (!Number.isFinite(audio.tempo) || audio.tempo < 10 || audio.tempo > 500))
    )
      problems.push('原始音频元数据无效。');
  }
  if (project.arrangement !== undefined) {
    const arrangement = project.arrangement;
    const options = arrangement?.options;
    const report = arrangement?.report;
    if (
      !options ||
      !['satb', 'ssaa', 'ttbb', 'solo-satb'].includes(options.preset) ||
      !['pop', 'choral', 'jazz'].includes(options.style) ||
      !['easy', 'medium', 'advanced'].includes(options.difficulty) ||
      typeof options.percussion !== 'boolean' ||
      !Number.isInteger(options.transpose) ||
      Math.abs(options.transpose) > 24 ||
      !optionalText(options.leadPartId) ||
      (options.leadOwnershipPolicy !== undefined && options.leadOwnershipPolicy !== 'include-unverified') ||
      !optionalText(options.vpSourceId) ||
      (options.ensemble !== undefined && !validEnsemble(options.ensemble)) ||
      (options.policy !== undefined && options.policy !== 'local-1') ||
      (options.recordingFeel !== undefined && !['strummed', 'flowing', 'pedal'].includes(options.recordingFeel)) ||
      (options.vocalWriting !== undefined && options.vocalWriting !== 'ensemble-1' && options.vocalWriting !== 'ensemble-2') ||
      (options.upperMelody !== undefined && typeof options.upperMelody !== 'boolean') ||
      (options.sectionUnison !== undefined && typeof options.sectionUnison !== 'boolean') ||
      (options.trimIntroBars !== undefined && (!Number.isSafeInteger(options.trimIntroBars) || options.trimIntroBars < 1 || options.trimIntroBars > 2048)) ||
      (options.recordingIntro !== undefined && (!validRecordingIntro(options.recordingIntro) || !!options.trimIntroBars)) ||
      (options.omitNarrationAfter !== undefined && (!Number.isSafeInteger(options.omitNarrationAfter) ||
        options.omitNarrationAfter < 1 || options.omitNarrationAfter > 2048 || options.grooveEndBar !== undefined ||
        options.vocalWriting !== 'ensemble-2' || options.preset !== 'solo-satb')) ||
      (options.divisi !== undefined && (!Array.isArray(options.divisi) || options.divisi.length > 4 ||
        options.divisi.some(voice => !['S', 'A', 'T', 'B'].includes(voice)) || new Set(options.divisi).size !== options.divisi.length)) ||
      (options.balladPhrasing !== undefined && options.balladPhrasing !== 'source-phrases' &&
        !(options.engine === 'jazz-ballad' && ['comping', 'phrase-groups', 'vocal-layers'].includes(options.balladPhrasing))) ||
      (options.sourceInterludes !== undefined && options.sourceInterludes !== 'preserve' && options.sourceInterludes !== 'compact') ||
      (options.variant !== undefined && (!Number.isSafeInteger(options.variant) || options.variant < 0)) ||
      (options.engine !== undefined && !Object.hasOwn(arrangementMethods, options.engine)) ||
      (options.groovePhrasing !== undefined && options.groovePhrasing !== 'responsive' && options.groovePhrasing !== 'pulse') ||
      (options.bassDevelopment !== undefined && options.bassDevelopment !== 'phrase') ||
      (options.vocalSplit !== undefined && options.vocalSplit !== 'upper') ||
      (options.sopranoRelay !== undefined && typeof options.sopranoRelay !== 'boolean') ||
      (options.grooveEndBar !== undefined && (!Number.isSafeInteger(options.grooveEndBar) ||
        options.grooveEndBar < 1 || options.grooveEndBar > 2048)) ||
      (options.grooveHarmony !== undefined && !['written-blocks', 'source-plan'].includes(options.grooveHarmony)) ||
      (options.harmonyColours !== undefined && !['printed', 'open'].includes(options.harmonyColours)) ||
      (options.sopranoDevelopment !== undefined && options.sopranoDevelopment !== 'whole-song') ||
      (options.sopranoEnsemble !== undefined && !['choir', 'plain'].includes(options.sopranoEnsemble)) ||
      (options.harmonyTexture !== undefined && !['static', 'colored'].includes(options.harmonyTexture)) ||
      (options.bassContinuity !== undefined && !['source', 'chord'].includes(options.bassContinuity)) ||
      (options.sopranoPhrase !== undefined && (!options.sopranoPhrase || !Number.isSafeInteger(options.sopranoPhrase.first) ||
        !Number.isSafeInteger(options.sopranoPhrase.last) || options.sopranoPhrase.first < 1 ||
        options.sopranoPhrase.last < options.sopranoPhrase.first)) ||
      (options.accompanimentIds !== undefined &&
        (!Array.isArray(options.accompanimentIds) || options.accompanimentIds.length > 32 ||
          options.accompanimentIds.some((id) => !boundedText(id)))) ||
      !optionalText(options.bassPartId)
    )
      problems.push('编配选项无效。');
    if (arrangement?.preferred !== undefined && typeof arrangement.preferred !== 'boolean')
      problems.push('编配选用标记无效。');
    if (arrangement?.feedback !== undefined && (!Array.isArray(arrangement.feedback) ||
        arrangement.feedback.some(f => !f || !['busy','empty','fragmented','repeated','harmony','difficult'].includes(f.kind)
          || !optionalText(f.partId) || !Number.isSafeInteger(f.first) || !Number.isSafeInteger(f.last)
          || f.first < 1 || f.last < f.first || f.last > 2048))) problems.push('编配调整范围无效。');
    if (arrangement?.decision !== undefined) {
      const d = arrangement.decision;
      if (!d || !boundedText(d.reason) || !Number.isSafeInteger(d.considered) || d.considered < 1 || d.considered > 3
        || !Number.isSafeInteger(d.preview?.first) || !Number.isSafeInteger(d.preview?.last)
        || d.preview.first < 1 || d.preview.last < d.preview.first || d.preview.last > 2048) problems.push('编配建议无效。');
    }
    if (arrangement?.revision !== undefined && (!Number.isSafeInteger(arrangement.revision) || arrangement.revision < 1))
      problems.push('编配版本无效。');
    if (options?.formPlan !== undefined) {
      // A saved plan describes the source at generation time. The user may edit the result.
      try { frozenFormPlan(options); }
      catch { problems.push('保存的全曲构思无效。'); }
    }
    const locks = arrangement?.locks;
    const measureMap = arrangement?.measureMap;
    if (measureMap !== undefined) {
      let lastMeasure = 0;
      if (!Array.isArray(measureMap) || measureMap.length > project.measures ||
        Array.from(measureMap).some(measure => {
          if (measure === null) return false;
          if (!Number.isInteger(measure) || measure <= lastMeasure || measure > 2048) return true;
          lastMeasure = measure;
          return false;
        })) problems.push('编配的原谱小节映射无效。');
    }
    if (locks !== undefined && (!Array.isArray(locks) || locks.length > project.measures ||
      locks.some((lock, index) => !lock || !Number.isInteger(lock.first) || !Number.isInteger(lock.last) ||
        lock.first < 1 || lock.first > lock.last || lock.last > project.measures ||
        (index > 0 && lock.first <= locks[index - 1].last))))
      problems.push('锁定小节须按顺序填写，范围不能重叠或超出全曲。');
    if (
      !report ||
      !stringList(report.warnings) ||
      !stringList(report.changes) ||
      (report.leadOwnership !== undefined && (!validLeadOwnership(report.leadOwnership) ||
        !['omit-unverified', 'include-unverified'].includes(report.leadOwnership.policy) ||
        (report.leadOwnership.branchPhrases!==undefined && !validBranchReport(report.leadOwnership.branchPhrases)))) ||
      !Array.isArray(report.ranges) ||
      report.ranges.length > 32 ||
      report.ranges.some(
        (range) =>
          !range ||
          !boundedText(range.partId) ||
          !Number.isInteger(range.low) ||
          range.low < 0 ||
          !Number.isInteger(range.high) ||
          range.high > 127 ||
          range.low > range.high ||
          !Number.isInteger(range.violations) ||
          range.violations < 0,
      )
    )
      problems.push('编配检查报告无效。');
  }
  return problems;
}

function assertValid(project: ScoreProject): void {
  const errors = validateProject(project);
  if (errors.length) throw new Error(errors.slice(0, 5).join('\n'));
}

interface NoteGroup {
  start: number;
  duration: number;
  notes: NoteEvent[];
}

interface Segment {
  start: number;
  duration: number;
  notes: NoteEvent[];
  tiedFrom: boolean;
  tiedTo: boolean;
  notatedDuration?: number;
  tripletSize?: number;
  tripletEnd?: boolean;
  sourceTuplet?: SourceTuplet;
}

function firstGroupAtOrAfter(lane: readonly NoteGroup[], beat: number): number {
  let low = 0;
  let high = lane.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (lane[middle].start < beat) low = middle + 1;
    else high = middle;
  }
  return low;
}

function measureSegments(lane: NoteGroup[], start: number, duration: number): Segment[] {
  const end = start + duration;
  const result: Segment[] = [];
  let cursor = start;
  // Engraving packs each lane in time order. The previous group can tie into this bar.
  const first = Math.max(0, firstGroupAtOrAfter(lane, start) - 1);
  for (let index = first; index < lane.length; index++) {
    const group = lane[index];
    if (group.start >= end - EPSILON) break;
    if (group.start + group.duration <= start + EPSILON) continue;
    const begin = Math.max(start, group.start);
    const finish = Math.min(end, group.start + group.duration);
    if (begin > cursor + EPSILON)
      result.push({ start: cursor, duration: begin - cursor, notes: [], tiedFrom: false, tiedTo: false });
    result.push({
      start: begin,
      duration: finish - begin,
      notes: group.notes,
      tiedFrom: group.start < begin - EPSILON,
      tiedTo: group.start + group.duration > finish + EPSILON,
    });
    cursor = finish;
  }
  if (cursor < end - EPSILON)
    result.push({ start: cursor, duration: end - cursor, notes: [], tiedFrom: false, tiedTo: false });
  return result;
}

function isMeasureRest(segment: Segment, start: number, duration: number): boolean {
  return !segment.notes.some((note) => note.midi !== null)
    && Math.abs(segment.start - start) < EPSILON
    && Math.abs(segment.duration - duration) < EPSILON;
}

function nextBeat(start: number, barStart: number, beatUnit: number): number {
  return barStart + (Math.floor((start - barStart + EPSILON) / beatUnit) + 1) * beatUnit;
}

function gcd(a: number, b: number): number {
  return b ? gcd(b, a % b) : a;
}
function abcDuration(beats: number): string {
  const numerator = Math.max(1, Math.round(beats * 2 * DIVISIONS));
  const divisor = gcd(numerator, DIVISIONS);
  const top = numerator / divisor;
  const bottom = DIVISIONS / divisor;
  return bottom === 1 ? (top === 1 ? '' : String(top)) : `${top === 1 ? '' : top}/${bottom}`;
}

function spellPitch(midi: number, key: string): WrittenPitch {
  const names = (FIFTHS[normalizeKey(key)] ?? 0) < 0 ? FLAT_NAMES : SHARP_NAMES;
  const name = names[midi % 12];
  return {
    step: name.charAt(0) as WrittenPitch['step'],
    alter: name.includes('#') ? 1 : name.includes('b') ? -1 : 0,
    octave: Math.floor(midi / 12) - 1,
  };
}

function keyAccidentals(key: string): Record<string, -1 | 1> {
  const count = FIFTHS[normalizeKey(key)] ?? 0;
  const result: Record<string, -1 | 1> = {};
  (count >= 0 ? ['F', 'C', 'G', 'D', 'A', 'E', 'B'] : ['B', 'E', 'A', 'D', 'G', 'C', 'F'])
    .slice(0, Math.abs(count))
    .forEach((step) => {
      result[step] = count >= 0 ? 1 : -1;
    });
  return result;
}

export const keyPitchAlter = (key: string, step: string): -1 | 0 | 1 => keyAccidentals(key)[step] ?? 0;

export function writtenPitchMidi({ step, octave, alter }: WrittenPitch): number {
  return (octave + 1) * 12 + SHARP_NAMES.indexOf(step) + alter;
}

function validWrittenPitch(value: WrittenPitch): boolean {
  if (!value || typeof value.step !== 'string' || !/^[A-G]$/.test(value.step) || !Number.isInteger(value.octave)
    || !Number.isInteger(value.alter) || Math.abs(value.alter) > 2
    || (value.explicit !== undefined && typeof value.explicit !== 'boolean')) return false;
  const midi = writtenPitchMidi(value);
  return midi >= 0 && midi <= 127;
}

export function notePitchSpelling(note: Pick<NoteEvent, 'midi' | 'writtenPitch'>, key: string): WrittenPitch | undefined {
  if (note.midi === null) return undefined;
  return note.writtenPitch && writtenPitchMidi(note.writtenPitch) === note.midi
    ? note.writtenPitch : spellPitch(note.midi, key);
}

/** Pitch of the adjacent written letter in the key, even on a chromatic main note. */
export function ornamentNeighbour(note: Pick<NoteEvent, 'midi' | 'writtenPitch'>, key: string, direction: 1 | -1): number | undefined {
  const spelling = notePitchSpelling(note, key);
  if (!spelling) return undefined;
  const { step, octave } = spelling;
  const letters = 'CDEFGAB';
  const index = letters.indexOf(step) + direction;
  const neighbour = letters[(index + letters.length) % letters.length];
  const nextOctave = octave + Math.floor(index / letters.length);
  const pitch = (nextOctave + 1) * 12 + SHARP_NAMES.indexOf(neighbour) + keyPitchAlter(key, neighbour);
  return pitch >= 0 && pitch <= 127 && pitch !== note.midi ? pitch : undefined;
}

const ABC_ACCIDENTALS = { [-2]: '__', [-1]: '_', 0: '=', 1: '^', 2: '^^' };
const XML_ACCIDENTALS = { [-2]: 'flat-flat', [-1]: 'flat', 0: 'natural', 1: 'sharp', 2: 'double-sharp' };

function abcPitch(
  note: Pick<NoteEvent, 'midi'|'writtenPitch'>, key: string, accidentals: Map<string, number>, startsNote: boolean, octaveOffset: number,
): string {
  const { step, alter, octave: writtenOctave, explicit } = notePitchSpelling(note, key)!;
  const octave = writtenOctave + octaveOffset;
  const position = `${step}${octave}`;
  const implied = accidentals.get(position) ?? keyPitchAlter(key, step);
  const accidental = implied === alter && !(startsNote && explicit) ? '' : ABC_ACCIDENTALS[alter];
  // A tied continuation's accidental belongs to that held note; it does not
  // establish the accidental for later attacks in the new measure.
  if (startsNote) accidentals.set(position, alter);
  const letter =
    octave >= 5
      ? step.toLowerCase() + "'".repeat(Math.max(0, octave - 5))
      : step + ','.repeat(Math.max(0, 4 - octave));
  return accidental + letter;
}

function printedDrumLayout(part: ScorePart): boolean {
  return part.role === 'percussion' && part.notes.some(note => note.sourceRef?.startsWith('pdf-drum-'));
}

function drumNotehead(midi: number): 'x' | 'diamond' | 'normal' {
  if (midi === 53 || midi === 54) return 'diamond';
  return [42, 44, 46, 49, 51, 52, 55, 57, 59].includes(midi) ? 'x' : 'normal';
}

function drumPitch(midi: number, printedLayout = false): string {
  const common: Record<number, string> = {
    35: '_F',
    36: 'F',
    37: '^c',
    38: 'c',
    39: '_c',
    40: '=c',
    41: 'G',
    42: 'g',
    43: 'A',
    44: '_g',
    45: 'B',
    46: '^g',
    47: 'd',
    48: 'e',
    49: "c'",
    50: 'f',
    51: 'a',
  };
  if (printedLayout) {
    common[46] = 'e';
    common[47] = '^d';
    common[48] = '^e';
    common[54] = 'd';
  }
  if (common[midi]) return common[midi];
  if (midi >= 52 && midi <= 81) {
    const reserved = new Set(Object.values(common));
    const candidates = [
      'C',
      'D',
      'E',
      'F',
      'G',
      'A',
      'B',
      'c',
      'd',
      'e',
      'f',
      'g',
      'a',
      'b',
      "c'",
      "d'",
      "e'",
    ]
      .flatMap((note) => ['', '=', '^', '_'].map((accidental) => accidental + note))
      .filter((name) => !reserved.has(name));
    return candidates[midi - 52];
  }
  const spelling = spellPitch(midi, 'C');
  return (
    (spelling.alter ? '^' : '=') +
    (spelling.octave >= 5
      ? spelling.step.toLowerCase() + "'".repeat(spelling.octave - 4)
      : spelling.step + ','.repeat(5 - spelling.octave))
  );
}

export interface AbcLayoutOptions {
  barsPerSystem?: number;
  staffSep?: number;
  systemSep?: number;
  measureRange?: MeasureRange;
  /** Keep the layout of the displayed score when engraving a subset of its systems. */
  systemContext?: { starts: number[]; measureRange?: MeasureRange };
  /** Printed numbering only, for a score containing a leading alignment bar. */
  measureNumberOffset?: number;
}

/** Printed sustain-pedal marks: "Ped." at a press, "*" at a release; a release
 * immediately followed by a press is a pedal change ("* Ped." at one point). */
export function pedalMarks(pedals: Array<{ start: number; end: number }>): Array<{ at: number; label: string }> {
  const marks: Array<{ at: number; label: string }> = [];
  const sorted = [...pedals].filter((p) => p.end > p.start).sort((a, b) => a.start - b.start);
  sorted.forEach((pedal, index) => {
    const previous = sorted[index - 1];
    if (previous && Math.abs(previous.end - pedal.start) < EPSILON) marks[marks.length - 1].label = '* Ped.';
    else marks.push({ at: pedal.start, label: 'Ped.' });
    marks.push({ at: pedal.end, label: '*' });
  });
  return marks;
}

export function toAbc(
  project: ScoreProject,
  partIds?: string[],
  layout: AbcLayoutOptions = {},
): AbcRenderResult {
  assertValid(project);
  const rawProject = project;
  project = projectArrangementNotation(project);
  const measuredParts = new Map<string, Map<string, NoteEvent>>();
  project.parts.forEach((part, i) => {
    const original = rawProject.parts[i];
    // MIDI imports keep their performance timing. An audio arrangement's
    // sung grid is shared with score playback, including seek and highlights.
    if (part !== original && rawProject.source.kind !== 'audio')
      measuredParts.set(part.id, new Map(original.notes.map(note => [note.id, note])));
  });
  const { start: firstMeasure, end: lastMeasure } = layout.measureRange ?? {
    start: 1,
    end: project.measures,
  };
  if (
    !Number.isInteger(firstMeasure) || !Number.isInteger(lastMeasure) ||
    firstMeasure < 1 || lastMeasure > project.measures || lastMeasure < firstMeasure
  ) throw new Error('谱面小节范围无效。');
  const printedFirstMeasure = firstMeasure + (layout.measureNumberOffset ?? 0);
  if (!Number.isInteger(printedFirstMeasure) || printedFirstMeasure < 1)
    throw new Error('显示小节编号无效。');
  const parts = project.parts.filter((part) => !partIds || partIds.includes(part.id));
  if (!parts.length) throw new Error('请至少选择一个声部。');
  const barLength = beatsPerBar(project);
  const readings = new Map<string, Map<string, string>>();
  if (project.layout?.lyricGuides !== false && canReadLyrics(parts)) for (const part of parts) {
    const guide = lyricReadings(part.notes);
    if (guide.size) readings.set(part.id, guide);
  }
  const layoutRange = layout.systemContext ? layout.systemContext.measureRange : layout.measureRange;
  const plan = createEngravingPlan(project, partIds, layoutRange
    ? { start: (layoutRange.start - 1) * barLength, end: layoutRange.end * barLength }
    : undefined);
  const noteMap: AbcRenderResult['noteMap'] = {};
  const writtenRests: NonNullable<AbcRenderResult['writtenRests']> = {};
  const noteSegments: NonNullable<AbcRenderResult['noteSegments']> = {};
  let hasGraceHeads = false;
  const displayedHarmony = harmonyChanges(project);
  const chordCounts = new Map<number, number>();
  for (const chord of displayedHarmony) {
    const bar = Math.floor((chord.start + EPSILON) / beatsPerBar(project));
    chordCounts.set(bar, (chordCounts.get(bar) ?? 0) + 1);
  }
  const denseHarmony = [...chordCounts.values()].some((count) => count > 3);
  const requestedBarsPerSystem = Math.max(1, Math.min(16, Math.round(layout.barsPerSystem ?? 4)));
  const barsPerSystem = plan.dense || denseHarmony ? Math.min(requestedBarsPerSystem, 2) : requestedBarsPerSystem;
  const staffSep = Math.max(plan.dense ? (readings.size ? 44 : 52) : 20, Math.min(200, layout.staffSep ?? 62));
  const systemSep = Math.max(20, Math.min(250, layout.systemSep ?? 52));
  if (![barsPerSystem, staffSep, systemSep].every(Number.isFinite)) throw new Error('谱面布局数值无效。');
  const voices = plan.staves.map((staff) => ({
    ...staff,
    lanes: staff.voices.map((voice) => ({ ...voice, lane: voice.groups })),
  }));
  const connections: NonNullable<AbcRenderResult['connections']> = [];
  const ties = new Map<string, string>();
  const slurStarts = new Map<string, number>();
  const slurEnds = new Map<string, number>();
  for (const { part, lanes } of voices) {
    for (const { lane } of lanes) {
      const notes = lane.flatMap(group => group.notes);
      const ids = new Set(notes.map(note => note.id));
      for (const kind of ['tieTo', 'slurTo'] as const) {
        // ABC connections must live in the same rendered voice. Resolving on
        // the full part first also detects ambiguous incoming ties.
        for (const { from, to } of noteConnections(part.notes, kind)) {
          if (!ids.has(from.id) || !ids.has(to.id)) continue;
          if (from.start < (firstMeasure - 1) * barLength - EPSILON || to.start >= lastMeasure * barLength - EPSILON) continue;
          connections.push({ partId: part.id, fromId: from.id, toId: to.id, kind: kind === 'tieTo' ? 'tie' : 'slur' });
          const key = `${part.id}\0${from.id}`;
          if (kind === 'tieTo') ties.set(key, to.id);
          else {
            slurStarts.set(key, (slurStarts.get(key) ?? 0) + 1);
            const endKey = `${part.id}\0${to.id}`;
            slurEnds.set(endKey, (slurEnds.get(endKey) ?? 0) + 1);
          }
        }
      }
    }
  }
  const harmonyVoiceId = displayedHarmony.length ? 'CoroHarmony' : undefined;
  // Ped./* marks ride in an invisible annotation voice on each pedalled part's
  // lowest staff. It carries no notes, so playback and note mapping are unchanged.
  const pedalVoiceIds = new Map<(typeof voices)[number], string>();
  parts.forEach((part, partIndex) => {
    if (!part.pedals?.length) return;
    const staves = voices.filter((staff) => staff.part.id === part.id);
    const lowest = staves[staves.length - 1];
    if (lowest && lowest.clef !== 'percussion') pedalVoiceIds.set(lowest, `CoroPedal${partIndex + 1}`);
  });
  const staffVoiceIds = (staff: (typeof voices)[number]): string[] => [
    ...staff.lanes.map((lane) => lane.id),
    ...(pedalVoiceIds.has(staff) ? [pedalVoiceIds.get(staff)!] : []),
    ...(staff === voices[0] && harmonyVoiceId ? [harmonyVoiceId] : []),
  ];
  const staffExpression = (staff: (typeof voices)[number]): string => {
    const ids = staffVoiceIds(staff);
    return ids.length > 1 ? `( ${ids.join(' ')} )` : ids[0];
  };
  const scoreExpression = parts
    .map((part) => {
      const staves = voices.filter((staff) => staff.part.id === part.id);
      return staves.length > 1 ? `{ ${staves.map(staffExpression).join(' ')} }` : staffExpression(staves[0]);
    })
    .join(' ');
  // abcjs truncates decimal Q values; round the printed mark while playback
  // and exports continue to use the measured project tempo.
  let abc = `X:1\nT:${cleanText(project.title)}\n${project.composer ? `C:${cleanText(project.composer)}\n` : ''}M:${project.meterDisplay === 'common' ? 'C' : project.meterDisplay === 'cut' ? 'C|' : project.meterDisplay === 'hidden' ? 'none' : project.timeSignature.join('/')}\nL:1/8\nQ:1/4=${Math.round(project.tempo)}\n%%barnumbers 1\n%%score [ ${scoreExpression} ]\n%%staffsep ${staffSep}\n%%sysstaffsep ${systemSep}\n%%vocalspace ${readings.size ? 5 : 12}\n%%stretchlast 1\n`;
  const drumNotes = [
    ...new Set(
      parts
        .filter((part) => part.role === 'percussion')
        .flatMap((part) => part.notes.filter((note) => note.midi !== null).map((note) => note.midi!)),
    ),
  ];
  const printedKit = parts.some(printedDrumLayout);
  drumNotes.forEach((midi) => {
    if (midi >= 35 && midi <= 81) {
      const head = drumNotehead(midi);
      abc += `%%percmap ${drumPitch(midi, printedKit)} ${midi} ${head === 'diamond' ? 'harmonic' : head}\n`;
    }
  });
  voices.forEach(({ clef, name, shortName, lanes }) =>
    lanes.forEach((voice, index) => {
      abc += `V:${voice.id} clef=${clef === 'percussion' ? 'perc' : clef === 'treble8' ? 'treble-8 transpose=-12' : clef}${voice.stem ? ` stems=${voice.stem}` : ''}${index === 0 ? ` name="${abcText(name)}" snm="${abcText(shortName)}"` : ''}\n`;
    }),
  );
  // Timed invisible spacers carry harmony independently: a mid-note chord
  // label must not split the singer's note into artificial tied fragments.
  if (harmonyVoiceId)
    abc += `V:${harmonyVoiceId} clef=${voices[0].clef === 'percussion' ? 'perc' : voices[0].clef === 'treble8' ? 'treble-8 transpose=-12' : voices[0].clef} stems=up\n`;
  for (const [staff, id] of pedalVoiceIds) abc += `V:${id} clef=${staff.clef === 'treble8' ? 'treble-8 transpose=-12' : staff.clef}\n`;
  abc += `K:${normalizeKey(project.key)}\n`;
  if (firstMeasure > 1 || layout.measureNumberOffset) abc += `%%setbarnb ${printedFirstMeasure}\n`;
  const beamUnit = notationBeatUnit(project.timeSignature);
  const hasPercussion = parts.some((part) => part.role === 'percussion' || part.clef === 'percussion');
  const systemMeasures: number[] = [];
  // Forced system/page starts come from the project layout; between them, automatic
  // systems of barsPerSystem bars (one bar for extremely dense bars).
  const scoreLayout = layoutOf(project);
  const systemPlan = planSystems(scoreLayout, firstMeasure, lastMeasure, (bar) => {
    const firstBar = bar - 1;
    for (const staff of voices) {
      for (const { lane } of staff.lanes) {
        let start = firstGroupAtOrAfter(lane, firstBar * barLength);
        for (let offset = 1; offset <= barsPerSystem; offset++) {
          const end = firstGroupAtOrAfter(lane, (firstBar + offset) * barLength);
          if (end - start > 24) return 1;
          start = end;
        }
      }
    }
    return barsPerSystem;
  });
  if (layout.systemContext) {
    const starts = layout.systemContext.starts;
    systemPlan.starts = starts;
    systemPlan.pageStarts = starts.flatMap((bar, index) => index === 0 || scoreLayout.pageBreaks.includes(bar) ? [index] : []);
  }
  for (const [systemIndex, systemStart] of systemPlan.starts.entries()) {
    const firstBar = systemStart - 1;
    const firstSystem = firstBar === firstMeasure - 1;
    // 0-based exclusive end bar of this system.
    const systemEnd = Math.min((systemPlan.starts[systemIndex + 1] ?? lastMeasure + 1) - 1, lastMeasure);
    systemMeasures.push(firstBar + 1);
    voices.forEach(({ part, clef, lanes }, staffIndex) => {
      lanes.forEach(({ lane, id, sourceVoice }, laneIndex) => {
        if (firstSystem || hasPercussion) abc += `V:${id}\n`;
        if (firstSystem) abc += `%%MIDI program ${part.role === 'percussion' ? 128 : part.program}\n`;
        // ABC's active key leaks into following voices unless each staff is restored.
        if (hasPercussion)
          abc += `K:${part.role === 'percussion' || clef === 'percussion' ? 'none' : normalizeKey(project.key)}\n`;
        abc += `[V:${id}] `;
        const lyrics: string[] = [];
        const guides: string[] = [];
        const guide = readings.get(part.id);
        let hasGuide = false;
        let hasLyrics = false;
        for (let bar = firstBar; bar < systemEnd; bar++) {
          const start = bar * barLength;
          const staffNumber = voices[staffIndex].number;
          const clefMark = signatureAt(part, staffNumber, start, 'clefs');
          const keyMark = signatureAt(part, staffNumber, start, 'key-signatures');
          const writtenKey = keyMark ? lookupSymbol(keyMark.tool)!.notation : project.key;
          const writtenClef = clefMark ? lookupSymbol(clefMark.tool)!.notation as Clef | 'tab' : clef;
          if ((clefMark || keyMark) && (bar === firstBar || clefMark?.beat === start || keyMark?.beat === start)) {
            const abcClef = writtenClef === 'percussion' ? 'perc' : writtenClef === 'treble8' ? 'treble-8' : writtenClef === 'tab' ? 'perc' : writtenClef;
            abc += `[K:${writtenClef === 'percussion' || writtenClef === 'tab' ? 'none' : normalizeKey(writtenKey)} clef=${abcClef}] `;
          }
          const accidentals = new Map<string, number>();
          let previousBeamGroup = -1;
          const otherVoiceSounds = lanes.some((other, index) => index !== laneIndex && other.lane.some(group =>
            group.start < start + barLength - EPSILON && group.start + group.duration > start + EPSILON));
          const isInvisibleSpacer = (segment: Segment) => !segment.notes.length && (
            laneIndex > 0 || (isMeasureRest(segment, start, barLength) && otherVoiceSounds)
            // A rest on a grand staff is implied while the other lane on the staff sounds.
            || ((part.staves?.length ?? 0) > 1
              && lanes.some((other, index) => index !== laneIndex && other.lane.some(group =>
                group.start < segment.start + segment.duration - EPSILON
                && group.start + group.duration > segment.start + EPSILON))));
          const segments = spellMeasure(lane, { barStart: start, barLength, beatUnit: beamUnit });
          for (const segment of groupNotationTuplets(segments, isInvisibleSpacer)
            .flatMap((segment) => splitAbcSingletonTuplet(segment, isInvisibleSpacer(segment)))) {
            const beamGroup = Math.floor((segment.start - start + EPSILON) / beamUnit);
            const tuplet = segment.sourceTuplet;
            // Syncopated runs may never end exactly on a beat. Still separate
            // their beams when the next attack belongs to a new metrical beat.
            // An explicit tuplet supplies its own beginning and end.
            if ((tuplet ? tuplet.index === 0 : beamGroup > previousBeamGroup) && !abc.endsWith(' ')) abc += ' ';
            previousBeamGroup = beamGroup;
            let prefix = '';
            for (const note of segment.notes)
              if (Math.abs(note.start - segment.start) < EPSILON)
                prefix += '('.repeat(slurStarts.get(`${part.id}\0${note.id}`) ?? 0);
            const first = segment.notes[0];
            const firstAttack = first && Math.abs(first.start - segment.start) < EPSILON;
            const graceHost = segment.notes.find(n => n.graceBefore?.length && Math.abs(n.start-segment.start)<EPSILON);
            if (graceHost) {
              hasGraceHeads = true;
              // abcjs reads a slash after an explicit grace duration as part of that duration.
              // Separate the heads lexically; prepareEngravingTune supplies their actual values.
              prefix += '{' + graceHost.graceBefore!.map(g => (g.slash ? '/' : '') +
                abcPitch({midi:gracePitch(g,graceHost.midi),writtenPitch:g.writtenPitch},writtenKey,accidentals,true,writtenClef==='treble8'?1:0)).join(' ') + '}';
            }
            if (segment.notes.some(note => note.fermata && Math.abs(note.start - segment.start) < EPSILON)) prefix += '!fermata!';
            if (firstAttack && first.dynamic) prefix += `!${first.dynamic}!`;
            const pitches = segment.notes.filter((note) => note.midi !== null);
            type SegmentMarks = NonNullable<AbcRenderResult['noteSegments']>[number]['marks'];
            let marks: SegmentMarks;
            for (const note of pitches) {
              if (Math.abs(note.start - segment.start) >= EPSILON) continue;
              const { articulation } = note;
              const ornament = part.role === 'percussion' ? undefined : note.ornament;
              if (!articulation && !ornament) continue;
              if (articulation) prefix += NOTE_ARTICULATIONS[articulation].abc;
              if (ornament) prefix += NOTE_ORNAMENTS[ornament].abc;
              (marks ??= []).push({ noteId: note.id, articulation, ornament });
            }
            const rolled = pitches.find((note) => note.arpeggio && Math.abs(note.start - segment.start) < EPSILON);
            if (rolled) prefix += '!arpeggio!';
            // abcjs has no notehead for invisible spacer rests. A tuplet on
            // that spacer crashes TripletElem; its exact fraction needs no
            // visible tuplet bracket and already preserves the voice's clock.
            const invisibleSpacer = isInvisibleSpacer(segment);
            if (tuplet?.index === 0) prefix += `(${tuplet.actual}:${tuplet.normal}:${tuplet.count}`;
            else if (!invisibleSpacer && segment.tripletSize) prefix += `(3:2:${segment.tripletSize}`;
            const duration = abcDuration(invisibleSpacer ? segment.duration : segment.notatedDuration ?? segment.duration);
            const pitchedTokens = pitches.map((note) =>
              note.vocalDelivery === 'spoken'
                ? '!style=x!' + (writtenClef === 'bass' ? 'D,' : writtenClef === 'alto' ? 'C' : 'B')
              : part.role === 'percussion'
                ? drumPitch(note.midi!, printedKit)
                : abcPitch(note, writtenKey, accidentals, Math.abs(note.start - segment.start) < EPSILON, writtenClef === 'treble8' ? 1 : 0),
            );
            const continuing = pitches.map(
              (note) => note.start + note.duration > segment.start + segment.duration + EPSILON
                || ties.has(`${part.id}\0${note.id}`),
            );
            const allContinue = continuing.length > 0 && continuing.every(Boolean);
            const partial = !allContinue && continuing.some(Boolean);
            const glyphTokens = pitchedTokens.map(
              (pitch, index) => pitch + (partial && continuing[index] ? '-' : ''),
            );
            const core = !pitches.length
              ? `${invisibleSpacer ? 'x' : 'z'}${duration}`
              : pitches.length === 1
                ? `${pitchedTokens[0]}${duration}`
                : `[${glyphTokens.join('')}]${duration}`;
            const slurEnd = segment.notes.reduce((count, note) => count + (Math.abs(note.start - segment.start) < EPSILON
              ? slurEnds.get(`${part.id}\0${note.id}`) ?? 0 : 0), 0);
            const token = prefix + core + (allContinue ? '-' : '') + ')'.repeat(slurEnd);
            // A headless spacer cannot anchor a beam either. Rest boundaries
            // separate beam groups without changing any note's measured time.
            if (!pitches.length && !abc.endsWith(' ')) abc += ' ';
            const begin = abc.length;
            let mappedBegin = begin;
            while (mappedBegin > 0 && /[ \t]/.test(abc[mappedBegin - 1])) mappedBegin--;
            abc += token;
            if (first) {
              const measured = measuredParts.get(part.id)?.get(first.id);
              // For a projected rhythm, retain the measured slice for seeking
              // and highlighting while the glyph coordinates use the written clock.
              const timingScale = measured && measured !== first ? measured.duration / first.duration : undefined;
              const segmentInfo = {
                partId: part.id,
                noteIds: (pitches.length ? pitches : segment.notes).map((note) => note.id),
                midiPitches: pitches.map((note) => note.midi!),
                ...(graceHost ? {graceHostIndex:pitches.indexOf(graceHost),graceHeads:graceHost.graceBefore!.map(g=>({type:g.type??'eighth',duration:graceValue(g)/4,dots:g.dots??0,slurToHost:!!g.slurToHost}))} : {}),
                start: segment.start,
                duration: segment.duration,
                ...(marks ? { marks } : {}),
                ...(rolled?.arpeggioDirection ? { arpeggioDirection: rolled.arpeggioDirection } : {}),
                ...(measured && timingScale !== undefined ? { measured: {
                  start: measured.start + (segment.start - first.start) * timingScale,
                  duration: segment.duration * timingScale,
                } } : {}),
              };
              for (let char = mappedBegin; char < abc.length; char++) {
                noteMap[char] = { partId: part.id, noteId: first.id };
                noteSegments[char] = segmentInfo;
              }
            } else if (!invisibleSpacer) {
              const insertion = firstGroupAtOrAfter(lane, segment.start);
              const adjacent = (lane[insertion] ?? lane[insertion - 1])?.notes[0];
              const staff = adjacent?.staff ?? (part.staves?.some(item => item.number === staffNumber) ? staffNumber : undefined);
              const voice = sourceVoice ?? adjacent?.voice;
              const target = {
                partId: part.id,
                noteId: `written-rest:${id}:${segment.start}`,
                writtenRest: { start: segment.start, duration: segment.duration, clef: writtenClef, staff, voice },
              };
              for (let char = mappedBegin; char < abc.length; char++) writtenRests[char] = target;
            }
            if (pitches.length > 1) {
              let position = begin + prefix.length + 1;
              pitchedTokens.forEach((pitch, index) => {
                for (let char = position; char < position + pitch.length; char++)
                  noteMap[char] = { partId: part.id, noteId: pitches[index].id };
                position += glyphTokens[index].length;
              });
            }
            const end = segment.start + segment.duration;
            if (!pitches.length || (tuplet
              ? tuplet.index === tuplet.count - 1
              : Math.abs((end - start) / beamUnit - Math.round((end - start) / beamUnit)) < EPSILON)) abc += ' ';
            if (pitches.length) {
              const lyric = firstAttack ? first?.lyric : undefined;
              hasLyrics ||= Boolean(lyric);
              lyrics.push(abcLyric(lyric));
              if (guide) {
                const reading = firstAttack && first && lyric ? guide.get(first.id) : undefined;
                hasGuide ||= Boolean(reading);
                guides.push(abcLyric(reading));
              }
            }
          }
          abc += bar === project.measures - 1 ? ' |] ' : ' | ';
          lyrics.push('|');
          if (guide) guides.push('|');
        }
        abc += '\n';
        if (hasLyrics) abc += `w:${lyrics.join(' ')}\n`;
        if (hasGuide) abc += `w:${guides.join(' ')}\n`;
      });
      const pedalVoice = pedalVoiceIds.get(voices[staffIndex]);
      if (pedalVoice) {
        if (firstSystem || hasPercussion) abc += `V:${pedalVoice}\n`;
        if (hasPercussion) abc += `K:${normalizeKey(project.key)}\n`;
        abc += `[V:${pedalVoice}] `;
        const marks = pedalMarks(part.pedals ?? []);
        for (let bar = firstBar; bar < systemEnd; bar++) {
          const start = bar * barLength, end = start + barLength;
          const here = marks.filter((mark) => mark.at >= start - EPSILON && mark.at < end - EPSILON);
          const times = [...new Set([start, ...here.map((mark) => mark.at), end])].sort((a, b) => a - b);
          for (let i = 0; i < times.length - 1; i++) {
            const labels = here.filter((mark) => Math.abs(mark.at - times[i]) < EPSILON);
            abc += labels.map((mark) => `"_${mark.label}"`).join('');
            for (const spacer of splitNotationSegment({ start: times[i], duration: times[i + 1] - times[i], notes: [], tiedFrom: false, tiedTo: false }))
              abc += `x${abcDuration(spacer.duration)} `;
          }
          abc += bar === project.measures - 1 ? '|] ' : '| ';
        }
        abc += '\n';
      }
      if (staffIndex === 0 && harmonyVoiceId) {
        if (firstSystem || hasPercussion) abc += `V:${harmonyVoiceId}\n`;
        if (hasPercussion) abc += `K:${part.role === 'percussion' || clef === 'percussion' ? 'none' : normalizeKey(project.key)}\n`;
        abc += `[V:${harmonyVoiceId}] `;
        for (let bar = firstBar; bar < systemEnd; bar++) {
          const start = bar * barLength, end = start + barLength;
          const changes = displayedHarmony.filter((chord) => chord.start >= start - EPSILON && chord.start < end - EPSILON);
          const times = [...new Set([start, ...changes.map((chord) => chord.start), end])].sort((a, b) => a - b);
          for (let i = 0; i < times.length - 1; i++) {
            const labels = changes.filter((chord) => Math.abs(chord.start - times[i]) < EPSILON);
            abc += labels.map((chord) => `"${abcText(chord.symbol)}"`).join('');
            for (const spacer of splitNotationSegment({ start: times[i], duration: times[i + 1] - times[i], notes: [], tiedFrom: false, tiedTo: false }))
              abc += `x${abcDuration(spacer.duration)} `;
          }
          abc += bar === project.measures - 1 ? '|] ' : '| ';
        }
        abc += '\n';
      }
    });
  }
  return {
    abc,
    pageStarts: systemPlan.pageStarts,
    ...(project.layout ? { repeat: layoutOf(project).repeat } : {}),
    noteMap,
    writtenRests,
    connections,
    harmonyVoiceId,
    noteSegments,
    ...(hasGraceHeads ? {hasGraceHeads:true} : {}),
    systemMeasures,
    staffLayout: plan.staves.map(staff => ({ partId: staff.part.id, auxiliary: staff.auxiliary })),
    staffMap: voices.map((staff) => ({
      partId: staff.part.id,
      staffNumber: staff.number,
      clef: staff.clef,
      voiceIds: staffVoiceIds(staff),
    })),
    warnings: plan.warnings,
  };
}

interface NotationDuration {
  type: string;
  dots: number;
  actual?: number;
  normal?: number;
}

const sourceTupletBeats = new Map<string, number>(writtenDurationBases.map(([beats, type]) => [type, beats]));
sourceTupletBeats.set('128th', 1 / 32);

function validSourceTuplet(tuplet: SourceTuplet): boolean {
  return Boolean(tuplet) && typeof tuplet.group === 'string' && tuplet.group.length > 0 && tuplet.group.length <= 100
    // abcjs supports one digit for each parameter of (p:q:r.
    && Number.isInteger(tuplet.actual) && tuplet.actual >= 2 && tuplet.actual <= 9
    && Number.isInteger(tuplet.normal) && tuplet.normal >= 1 && tuplet.normal <= 9
    && tuplet.actual !== tuplet.normal
    && Number.isInteger(tuplet.count) && tuplet.count >= 2 && tuplet.count <= 9
    && Number.isInteger(tuplet.index) && tuplet.index >= 0 && tuplet.index < tuplet.count
    && Number.isInteger(tuplet.dots) && tuplet.dots >= 0 && tuplet.dots <= 3
    && sourceTupletBeats.has(tuplet.type)
    && (tuplet.bracket === undefined || typeof tuplet.bracket === 'boolean');
}

function sourceWrittenDuration({ type, dots }: Pick<SourceTuplet, 'type' | 'dots'>): number {
  return sourceTupletBeats.get(type)! * dotMultiplier(dots);
}

function sourcePlayedDuration(tuplet: Pick<SourceTuplet, 'type' | 'dots' | 'actual' | 'normal'>): number {
  return sourceWrittenDuration(tuplet) * tuplet.normal / tuplet.actual;
}

function musicXmlDivisions(parts: ScorePart[]): number {
  let divisions = DIVISIONS;
  for (const part of parts) {
    for (const { sourceTuplet, start, duration } of part.notes) {
      if ((divisions / DIVISIONS) % 2 !== 0 && (hasWrittenHalfTick(start) || hasWrittenHalfTick(duration)))
        divisions *= 2;
      if (!sourceTuplet || Math.abs(duration - sourcePlayedDuration(sourceTuplet)) > EPSILON) continue;
      const { type, dots, actual, normal } = sourceTuplet;
      const base = sourceTupletBeats.get(type)!;
      const denominator = Math.max(1, 1 / base) * 2 ** dots;
      const ticks = sourceWrittenDuration(sourceTuplet) * denominator * normal;
      const required = denominator * actual / gcd(ticks, denominator * actual);
      divisions *= required / gcd(divisions, required);
    }
  }
  return divisions;
}
const SPELLING_DIVISIONS = 2 * DIVISIONS;
const spellingTicks = (duration: number) => Math.max(1, Math.round(roundWrittenBeat(duration) * SPELLING_DIVISIONS));
const plainDurations = writtenPlainDurations.map(({ duration, type, dots }) => ({
  ticks: duration * SPELLING_DIVISIONS, type, dots,
})).sort((a, b) => b.ticks - a.ticks);
const notationDurations: Array<NotationDuration & { ticks: number }> = [
  ...plainDurations,
  ...writtenDurationBases.map(([beats, type]) => ({
    ticks: Math.round((beats * 2 / 3) * SPELLING_DIVISIONS), type, dots: 0, actual: 3, normal: 2,
  })),
].sort((a, b) => b.ticks - a.ticks);
const durationByTicks = new Map(notationDurations.map((value) => [value.ticks, value]));

function notationDuration(duration: number): NotationDuration {
  const exact = writtenDurationValue(duration);
  if (exact) return exact;
  const actualTicks = spellingTicks(duration);
  const value = durationByTicks.get(actualTicks);
  if (value) return value;
  const [writtenBeats, type] = writtenDurationBases.reduce((best, item) =>
    Math.abs(item[0] - duration) < Math.abs(best[0] - duration) ? item : best,
  );
  const writtenTicks = writtenBeats * SPELLING_DIVISIONS;
  const divisor = gcd(writtenTicks, actualTicks);
  return { type, dots: 0, actual: writtenTicks / divisor, normal: actualTicks / divisor };
}

interface DurationSpelling { ticks: number; glyphs: number; tuplets: number; shortest: number }

function durationSpellingCache(halfTicks: boolean) {
  const values = notationDurations.filter(value => halfTicks || value.ticks % 2 === 0 && value.dots < 3);
  const plain = values.filter(value => value.actual === undefined);
  const unit = values.reduce((minimum, value) => gcd(minimum, value.ticks), SPELLING_DIVISIONS);
  const spellings: Array<DurationSpelling | undefined> = [{ ticks: 0, glyphs: 0, tuplets: 0, shortest: Infinity }];
  return { values, plain, unit, spellings };
}

// Ordinary gaps keep their existing vocabulary. A half tick unlocks the precise
// binary spellings needed on either side of a triple-dotted 64th.
const regularSpellings = durationSpellingCache(false);
const preciseSpellings = durationSpellingCache(true);

function decomposeDuration(duration: number): number[] {
  const ticks = spellingTicks(duration);
  if (durationByTicks.has(ticks)) return [duration];
  const { values, plain, unit, spellings } = ticks % 2 === 0 ? regularSpellings : preciseSpellings;
  const result: number[] = [];
  if (ticks % unit === 0) {
    for (let index = spellings.length; index <= ticks / unit; index++) {
      let best: DurationSpelling | undefined;
      for (const value of values) {
        const rest = spellings[index - value.ticks / unit];
        if (!rest) continue;
        const tuplets = rest.tuplets + Number(value.actual !== undefined);
        const glyphs = rest.glyphs + 1;
        const shortest = Math.min(rest.shortest, value.ticks);
        if (!best || tuplets < best.tuplets || (tuplets === best.tuplets && (
          glyphs < best.glyphs || (glyphs === best.glyphs && tuplets > 0 && shortest > best.shortest)
        ))) best = { ticks: value.ticks, glyphs, tuplets, shortest };
      }
      spellings.push(best);
    }
    if (spellings[ticks / unit]) {
      let remaining = ticks;
      while (remaining > 0) {
        const next = spellings[remaining / unit]!.ticks;
        result.push(next / SPELLING_DIVISIONS);
        remaining -= next;
      }
      return result;
    }
  }
  // Freely timed imports can fall outside either grid. Keep their residual
  // duration explicit rather than rounding away a fragment or an onset.
  let remaining = ticks;
  while (remaining > 0) {
    const next = plain.find((value) => value.ticks <= remaining)?.ticks ?? remaining;
    result.push(next / SPELLING_DIVISIONS);
    remaining -= next;
  }
  return result;
}

interface MeasureRhythm {
  barStart: number;
  barLength: number;
  beatUnit: number;
}

function spellMeasure(lane: NoteGroup[], meter: MeasureRhythm): Segment[] {
  const measured = measureSegments(lane, meter.barStart, meter.barLength);
  const spelled: Segment[] = [];
  for (let index = 0; index < measured.length; index++) {
    const first = measured[index].notes.find((note) => note.sourceTuplet)?.sourceTuplet;
    if (first?.index === 0) {
      const group = measured.slice(index, index + first.count);
      const written = group.map((segment) => segment.notes.find((note) => note.sourceTuplet)?.sourceTuplet);
      // A stale hint cannot restore an edited duration, skip an inserted note,
      // or display half of a group after a member moved to another lane/bar.
      if (group.length === first.count && group.every((segment, i) => {
        const hint = written[i];
        return hint && hint.group === first.group && hint.index === i && hint.count === first.count
          && hint.actual === first.actual && hint.normal === first.normal
          && !segment.tiedFrom && !segment.tiedTo
          && Math.abs(segment.duration - sourcePlayedDuration(hint)) < EPSILON
          && (i === 0 || Math.abs(segment.start - group[i - 1].start - group[i - 1].duration) < EPSILON);
      })) {
        group.forEach((segment, i) => spelled.push({
          ...segment, sourceTuplet: written[i]!, notatedDuration: sourceWrittenDuration(written[i]!),
        }));
        index += first.count - 1;
        continue;
      }
    }
    spelled.push(...splitNotationSegment(measured[index], meter));
  }
  return spelled;
}

function splitNotationSegment(segment: Segment, meter?: MeasureRhythm): Segment[] {
  let start = segment.start;
  let durations: number[];
  if (meter && !segment.notes.some((note) => note.midi !== null)) {
    const { barStart, barLength, beatUnit } = meter;
    if (isMeasureRest(segment, barStart, barLength) || (segment.notes.length > 0 &&
      !segment.tiedFrom && !segment.tiedTo && (writtenDurationValue(segment.duration)?.dots ?? 0) > 0)) return [segment];
    const beat = nextBeat(start, barStart, beatUnit);
    const end = start + segment.duration;
    const boundaries = [start];
    const position = (start - barStart) / beatUnit;
    if (Math.abs(position - Math.round(position)) > EPSILON && beat < end - EPSILON) boundaries.push(beat);
    const midpoint = barStart + barLength / 2;
    if (Math.abs(barLength / beatUnit - 4) < EPSILON && midpoint > boundaries[boundaries.length - 1] + EPSILON
      && midpoint < end - EPSILON) boundaries.push(midpoint);
    boundaries.push(end);
    durations = boundaries.slice(1).flatMap((boundary, i) => decomposeDuration(boundary - boundaries[i]));
  } else {
    durations = decomposeDuration(segment.duration);
    // When a compound spelling can finish a triplet on the beat, put its
    // triplet-sized piece before the ordinary value.
    if (meter && durations.length === 2) {
      const second = notationDuration(durations[1]);
      const beat = nextBeat(start, meter.barStart, meter.beatUnit);
      if (second.actual === 3 && second.normal === 2 && Math.abs(start + durations[1] - beat) < EPSILON)
        durations.reverse();
    }
  }
  return durations.map((duration, index) => {
    const value = notationDuration(duration);
    const triplet = value.actual === 3 && value.normal === 2;
    const piece = {
      ...segment,
      start,
      duration,
      tiedFrom: segment.tiedFrom || index > 0,
      tiedTo: segment.tiedTo || index < durations.length - 1,
      tripletSize: triplet ? 1 : undefined,
      notatedDuration: triplet ? duration * 1.5 : undefined,
    };
    start += duration;
    return piece;
  });
}

function groupNotationTuplets(segments: Segment[], isInvisibleSpacer: (segment: Segment) => boolean): Segment[] {
  for (let index = 0; index + 1 < segments.length; index++) {
    if (segments[index].tripletSize !== 1) continue;
    const consecutive = segments.slice(index, index + 3);
    const canGroup = (group: Segment[]) => group.every((segment, i) =>
      segment.tripletSize === 1 && !isInvisibleSpacer(segment)
      && (i === 0 || Math.abs(segment.start - group[i - 1].start - group[i - 1].duration) < EPSILON))
      && group.some((segment) => segment.notes.some((note) => note.midi !== null));
    const [first, second, third] = consecutive;
    const threeEqual = third && consecutive.every((segment) => Math.abs(segment.duration - first.duration) < EPSILON);
    const longAndShort = Math.abs(Math.max(first.duration, second.duration) - 2 * Math.min(first.duration, second.duration)) < EPSILON;
    let count = 0;
    if (threeEqual && canGroup(consecutive)) count = 3;
    else if (longAndShort && canGroup(consecutive.slice(0, 2))) count = 2;
    if (!count) continue;
    first.tripletSize = count;
    for (const segment of consecutive.slice(1, count)) segment.tripletSize = undefined;
    consecutive[count - 1].tripletEnd = true;
    index += count - 1;
  }
  return segments;
}

function splitAbcSingletonTuplet(segment: Segment, invisible: boolean): Segment[] {
  if (invisible || segment.tripletSize !== 1 || segment.notatedDuration === undefined) return [segment];

  // abcjs's sequencer leaves a singleton's multiplier active for subsequent
  // notes. Spell an isolated triplet using two equal connected subdivisions.
  const duration = segment.duration / 2;
  const notatedDuration = segment.notatedDuration / 2;
  return [
    { ...segment, duration, notatedDuration, tiedTo: true, tripletSize: 2 },
    { ...segment, start: segment.start + duration, duration, notatedDuration, tiedFrom: true, tripletSize: undefined },
  ];
}

function xmlHarmony(chord: ChordEvent, offset: number, divisions: number): string {
  if (chord.symbol === 'N.C.')
    return `<harmony><root><root-step text="">C</root-step></root><kind text="N.C.">none</kind><offset>${Math.round(offset * divisions)}</offset></harmony>`;
  const match = chord.symbol.match(/^([A-G])([#b]?)(.*)$/);
  if (!match) return '';
  const suffix = withoutSlashBass(match[3]);
  // The printed suffix stays in kind@text; the kind value is what other programs play.
  const kind = musicXmlKind(suffix);
  const bass = chord.symbol.match(/\/([A-G])([#b]?)$/);
  const addedNinth = ['add9', 'add2', 'm(add9)', '6/9', '69', 'm6/9'].includes(suffix)
    ? '<degree><degree-value>9</degree-value><degree-alter>0</degree-alter><degree-type>add</degree-type></degree>' : '';
  return `<harmony><root><root-step>${match[1]}</root-step>${match[2] ? `<root-alter>${match[2] === '#' ? 1 : -1}</root-alter>` : ''}</root><kind text="${xmlText(suffix)}">${kind}</kind>${bass ? `<bass><bass-step>${bass[1]}</bass-step>${bass[2] ? `<bass-alter>${bass[2] === '#' ? 1 : -1}</bass-alter>` : ''}</bass>` : ''}${addedNinth}<offset>${Math.round(offset * divisions)}</offset></harmony>`;
}

interface XmlConnections {
  tieStarts: Map<string, string>;
  tieEnds: Map<string, string>;
  slurStarts: Map<string, number[]>;
  slurEnds: Map<string, number[]>;
  symbols: Map<string, string>;
}

function xmlConnections(part: ScorePart): XmlConnections {
  const result: XmlConnections = { tieStarts: new Map(), tieEnds: new Map(), slurStarts: new Map(), slurEnds: new Map(), symbols: staffSymbolNoteNotations(part) };
  noteConnections(part.notes, 'tieTo').forEach(({ from, to }, index) => {
    const id = `coro-explicit-tie-${part.id}-${index + 1}`;
    result.tieStarts.set(from.id, id);
    result.tieEnds.set(to.id, id);
  });
  // Reuse the standard MusicXML number levels once a slur ends.
  const active: Array<{ end: number; number: number }> = [];
  for (const { from, to } of noteConnections(part.notes, 'slurTo').sort((a, b) => a.from.start - b.from.start)) {
    for (let index = active.length - 1; index >= 0; index--)
      if (active[index].end < from.start - EPSILON) active.splice(index, 1);
    const number = Array.from({ length: 16 }, (_, index) => index + 1).find(n => !active.some(item => item.number === n));
    if (!number) throw new Error('同一声部同时重叠的圆滑线不能超过 16 条。');
    active.push({ end: to.start, number });
    result.slurStarts.set(from.id, [...(result.slurStarts.get(from.id) ?? []), number]);
    result.slurEnds.set(to.id, [...(result.slurEnds.get(to.id) ?? []), number]);
  }
  return result;
}

function xmlNote(
  segment: Segment,
  note: NoteEvent | undefined,
  part: ScorePart,
  key: string,
  divisions: number,
  voice: string | number,
  chord: boolean,
  staff?: number,
  hiddenRest = false,
  measureRest = false,
  printedKit = false,
  connections?: XmlConnections,
  graceSlurEnds: number[] = [],
  reading?: string,
): string {
  const pitched = note?.midi !== null && note?.midi !== undefined;
  const duration = Math.max(1, Math.round(segment.duration * divisions));
  const tuplet = segment.sourceTuplet;
  const value = tuplet ?? notationDuration(segment.duration);
  let pitch = measureRest ? '<rest measure="yes"/>' : '<rest/>';
  const octave = note && symbolOctaveOffset(part, note);
  let accidental = '';
  if (pitched && note?.vocalDelivery === 'spoken') {
    const [step, octave] = part.clef === 'bass' ? ['D', 3] : part.clef === 'alto' ? ['C', 4] : ['B', 4];
    pitch = `<unpitched><display-step>${step}</display-step><display-octave>${octave}</display-octave></unpitched>`;
  } else if (pitched) {
    // MusicXML pitches are performed values; octave-shift states how to print
    // them. The note ID retains an exact written MIDI for a native round trip.
    const unshifted = notePitchSpelling(note!, key)!;
    const performed = note!.midi! + (octave ?? 0);
    const spelling = performed >= 0 && performed <= 127
      ? { ...unshifted, octave: unshifted.octave + (octave ?? 0) / 12 }
      : spellPitch(Math.min(127, Math.max(0, performed)), key);
    const drum = note!.midi!;
    const drumDisplay = printedKit && drum === 46 ? 'E' : drum === 54 ? 'D'
      : [35, 36].includes(drum) ? 'F' : [37, 38, 40].includes(drum) ? 'C' : 'G';
    pitch =
      part.role === 'percussion'
        ? `<unpitched><display-step>${drumDisplay}</display-step><display-octave>${[35, 36].includes(drum) ? 4 : 5}</display-octave></unpitched>`
        : `<pitch><step>${spelling.step}</step>${spelling.alter ? `<alter>${spelling.alter}</alter>` : ''}<octave>${spelling.octave}</octave></pitch>`;
    if (part.role !== 'percussion' && spelling.explicit && note!.start >= segment.start - EPSILON)
      accidental = `<accidental>${XML_ACCIDENTALS[spelling.alter]}</accidental>`;
  }
  const tiedFrom = Boolean(note && note.start < segment.start - EPSILON);
  const tiedTo = Boolean(note && note.start + note.duration > segment.start + segment.duration + EPSILON);
  const explicitFrom = note && !tiedFrom ? connections?.tieEnds.get(note.id) : undefined;
  const explicitTo = note && !tiedTo ? connections?.tieStarts.get(note.id) : undefined;
  const tie = pitched ? `${tiedFrom || explicitFrom ? '<tie type="stop"/>' : ''}${tiedTo || explicitTo ? '<tie type="start"/>' : ''}` : '';
  const tiedNotation = pitched
    ? `${tiedFrom || explicitFrom ? `<tied type="stop"${explicitFrom ? ` id="${explicitFrom}-stop"` : ''}/>` : ''}${tiedTo || explicitTo ? `<tied type="start"${explicitTo ? ` id="${explicitTo}-start"` : ''}/>` : ''}`
    : '';
  const slurs = note && !tiedFrom
    ? (connections?.slurEnds.get(note.id) ?? []).map(number => `<slur type="stop" number="${number}"/>`).join('')
      + (connections?.slurStarts.get(note.id) ?? []).map(number => `<slur type="start" number="${number}"/>`).join('')
    : '';
  let tupletNotation = '';
  if (!chord && tuplet) {
    if (tuplet.index === 0) {
      const bracket = tuplet.bracket === undefined ? '' : ` bracket="${tuplet.bracket ? 'yes' : 'no'}"`;
      tupletNotation = `<tuplet type="start"${bracket}/>`;
    } else if (tuplet.index === tuplet.count - 1) tupletNotation = '<tuplet type="stop"/>';
  } else if (!chord && segment.tripletEnd) tupletNotation = '<tuplet type="stop"/>';
  else if (!chord && (segment.tripletSize ?? 0) > 1) tupletNotation = '<tuplet type="start" bracket="yes"/>';
  const articulation =
    pitched && note?.articulation && !tiedFrom
      ? `<articulations><${NOTE_ARTICULATIONS[note.articulation].xml}/></articulations>`
      : '';
  const ornament = pitched && note?.ornament && part.role !== 'percussion' && !tiedFrom
    ? `<ornaments><${NOTE_ORNAMENTS[note.ornament].xml}/></ornaments>`
    : '';
  const arpeggio = pitched && note?.arpeggio && !tiedFrom
    ? `<arpeggiate${note.arpeggioDirection ? ` direction="${note.arpeggioDirection}"` : ''}${note.arpeggioNumber ? ` number="${note.arpeggioNumber}"` : ''}/>`
    : '';
  const lyric =
    note?.lyric && !tiedFrom
      ? `<lyric number="1"><syllabic>single</syllabic><text>${xmlText(note.lyric)}</text></lyric>` +
        (reading ? `<lyric number="2" name="${note.lyricReading ? 'coro-reading' : 'coro-reading-auto'}"><text>${xmlText(reading)}</text></lyric>` : '')
      : '';
  const instrument =
    part.role === 'percussion' && pitched ? `<instrument id="${xmlText(part.id)}-D${note!.midi}"/>` : '';
  const rhythm = measureRest ? '' : `<type>${value.type}</type>${'<dot/>'.repeat(value.dots)}${accidental}${value.actual ? `<time-modification><actual-notes>${value.actual}</actual-notes><normal-notes>${value.normal}</normal-notes></time-modification>` : ''}`;
  const fermata = note?.fermata && !tiedFrom ? '<fermata/>' : '';
  const notations = tiedNotation + slurs + tupletNotation + articulation + ornament + fermata + arpeggio
    + graceSlurEnds.map(number => `<slur type="stop" number="${number}"/>`).join('')
    + (note && !tiedFrom ? connections?.symbols.get(note.id) ?? '' : '');
  const head = note?.vocalDelivery === 'spoken' ? 'x' : part.role === 'percussion' && pitched ? drumNotehead(note!.midi!) : 'normal';
  const octaveId = note && octave ? `coro-octave-${part.id}-${Array.from(String(voice)).map(c => c.codePointAt(0)!.toString(16)).join('-')}-${Math.round(segment.start * divisions)}-m${note.midi}` : undefined;
  const ref = octaveId ? ` id="${octaveId}"` : printedKit && !tiedFrom && note?.sourceRef?.startsWith('pdf-drum-')
    ? ` id="${xmlText(note.sourceRef)}"` : '';
  return `<note${ref}${hiddenRest ? ' print-object="no"' : ''}${note ? ` dynamics="${Math.round((note.velocity * 10000) / 90)}"` : ''}>${chord ? '<chord/>' : ''}${pitch}<duration>${duration}</duration>${tie}${instrument}<voice>${xmlText(voice)}</voice>${rhythm}${head === 'normal' ? '' : `<notehead>${head}</notehead>`}${staff !== undefined ? `<staff>${staff}</staff>` : ''}${notations ? `<notations>${notations}</notations>` : ''}${lyric}</note>`;
}

function xmlGrace(g: GraceNote, note: NoteEvent, part: ScorePart, key: string, divisions: number,
  voice: string | number, staff: number | undefined, slurNumber?: number): string {
  const midi=gracePitch(g,note.midi), spelling=notePitchSpelling({midi,writtenPitch:g.writtenPitch},key)!;
  const shift=symbolOctaveOffset(part,note), oct=spelling.octave+shift/12;
  const time=(g.stealFollowing!==undefined?` steal-time-following="${g.stealFollowing}"`:'')+
    (g.stealPrevious!==undefined?` steal-time-previous="${g.stealPrevious}"`:'')+
    (g.makeTimeBeats!==undefined?` make-time="${g.makeTimeBeats*divisions}"`:'');
  return `<note${shift?` id="coro-octave-grace-${xmlText(note.id)}-${xmlText(String(voice))}-${note.graceBefore!.indexOf(g)}-m${midi}"`:''}><grace${g.slash!==undefined?` slash="${g.slash?'yes':'no'}"`:''}${time}/><pitch><step>${spelling.step}</step>${spelling.alter?`<alter>${spelling.alter}</alter>`:''}<octave>${oct}</octave></pitch><voice>${xmlText(voice)}</voice>${g.type?`<type>${g.type}</type>`:''}${'<dot/>'.repeat(g.dots??0)}${spelling.explicit?`<accidental>${XML_ACCIDENTALS[spelling.alter]}</accidental>`:''}${staff!==undefined?`<staff>${staff}</staff>`:''}${slurNumber!==undefined?`<notations><slur type="start" number="${slurNumber}"/></notations>`:''}</note>`;
}

export function toMusicXml(project: ScoreProject, partIds?: string[]): string {
  assertValid(project);
  project = projectArrangementNotation(project);
  const selected = project.parts.filter((part) => !partIds || partIds.includes(part.id));
  if (!selected.length) throw new Error('请至少选择一个声部。');
  const divisions = musicXmlDivisions(selected);
  const plan = createEngravingPlan(project, partIds);
  // XML IDs are generated separately: imported/user IDs may contain spaces or punctuation.
  const parts = selected.map((part, index) => ({ ...part, id: `P${index + 1}` }));
  const partList = parts
    .map((part, index) => {
      const drums = [...new Set(part.notes.filter((note) => note.midi !== null).map((note) => note.midi!))];
      const instruments =
        part.role === 'percussion'
          ? drums
              .map(
                (midi) =>
                  `<score-instrument id="${part.id}-D${midi}"><instrument-name>GM percussion ${midi}</instrument-name></score-instrument>`,
              )
              .join('')
          : `<score-instrument id="${part.id}-I1"><instrument-name>${xmlText(part.instrument)}</instrument-name></score-instrument>`;
      const playback =
        part.role === 'percussion'
          ? drums
              .map(
                (midi) =>
                  `<midi-instrument id="${part.id}-D${midi}"><midi-channel>10</midi-channel><midi-unpitched>${midi + 1}</midi-unpitched></midi-instrument>`,
              )
              .join('')
          : `<midi-instrument id="${part.id}-I1"><midi-channel>${(index % 15) + (index % 15 >= 9 ? 2 : 1)}</midi-channel><midi-program>${part.program + 1}</midi-program><volume>${Math.round(part.volume * 100)}</volume><pan>${Math.round((part.pan ?? 0) * 90)}</pan></midi-instrument>`;
      return `<score-part id="${part.id}"><part-name>${xmlText(part.name)}</part-name><part-abbreviation>${xmlText(part.shortName)}</part-abbreviation>${instruments}${playback}</score-part>`;
    })
    .join('');
  const barLength = beatsPerBar(project);
  const beatUnit = notationBeatUnit(project.timeSignature);
  const writtenKey = normalizeKey(project.key);
  const fifths = FIFTHS[writtenKey] ?? 0;
  const displayedHarmony = harmonyChanges(project);
  const body = parts
    .map((part, partIndex) => {
      const guide = project.layout?.lyricGuides !== false && canReadLyrics([part]) ? lyricReadings(part.notes) : undefined;
      const staves = plan.staves.filter((staff) => staff.part.id === selected[partIndex].id);
      const connections = xmlConnections(part);
      const symbolEvents = staffSymbolXmlEvents(part, divisions, barLength, project.measures * barLength);
      const printedKit = printedDrumLayout(part);
      let laneNumber = 0;
      const lanes = staves.flatMap((staff) => {
        // Parallel lanes split from one source voice need distinct XML voices;
        // otherwise same-pitch ties on the same staff can attach to the wrong lane.
        const sourceVoices = new Set(staff.voices.map(voice => voice.sourceVoice));
        const usedVoices = new Set<string>();
        return staff.voices.map((voice, index) => {
          let fallback = ++laneNumber;
          let xmlVoice = voice.sourceVoice;
          if (!xmlVoice || usedVoices.has(xmlVoice)) {
            while (sourceVoices.has(String(fallback)) || usedVoices.has(String(fallback))) fallback++;
            xmlVoice = String(fallback);
          }
          usedVoices.add(xmlVoice);
          return { groups: voice.groups, voice: xmlVoice, staff: staff.number, secondary: index > 0 };
        });
      });
      const measures = Array.from({ length: project.measures }, (_, bar) => {
        const start = bar * barLength;
        const clefs = staves
          .map(
            (staff) =>
              `<clef${staves.length > 1 ? ` number="${staff.number}"` : ''}>${staff.clef === 'bass' ? '<sign>F</sign><line>4</line>' : staff.clef === 'alto' ? '<sign>C</sign><line>3</line>' : staff.clef === 'percussion' ? '<sign>percussion</sign>' : '<sign>G</sign><line>2</line>'}${staff.clef === 'treble8' ? '<clef-octave-change>-1</clef-octave-change>' : ''}</clef>`,
          )
          .join('');
        const key =
          part.role === 'percussion' || part.clef === 'percussion'
            ? '<key print-object="no"><fifths>0</fifths></key>'
            : `<key><fifths>${fifths}</fifths><mode>${writtenKey.endsWith('m') ? 'minor' : 'major'}</mode></key>`;
        let content =
          bar === 0
            ? `<attributes><divisions>${divisions}</divisions>${key}<time${project.meterDisplay === 'common' ? ' symbol="common"' : project.meterDisplay === 'cut' ? ' symbol="cut"' : project.meterDisplay === 'hidden' ? ' print-object="no"' : ''}><beats>${project.timeSignature[0]}</beats><beat-type>${project.timeSignature[1]}</beat-type></time>${staves.length > 1 ? `<staves>${Math.max(...staves.map((staff) => staff.number))}</staves>` : ''}${clefs}</attributes>`
            : '';
        if (bar === 0 && partIndex === 0)
          content += `<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${project.tempo}</per-minute></metronome></direction-type><sound tempo="${project.tempo}"/></direction>`;
        // Explicit page/system starts when the layout has them; otherwise the reading default.
        if (bar > 0) {
          const layout = layoutOf(project);
          if (layout.pageBreaks.includes(bar + 1)) content += '<print new-page="yes"/>';
          else if (layout.systemBreaks.includes(bar + 1) || (!project.layout && bar % (plan.dense ? 2 : 4) === 0))
            content += '<print new-system="yes"/>';
        }
        if (partIndex === 0)
          content += displayedHarmony
            .filter((chord) => chord.start >= start - EPSILON && chord.start < start + barLength - EPSILON)
            .filter(chord => !part.symbols?.some(mark => mark.tool.startsWith('fretboard-') && Math.abs(mark.beat - chord.start) < EPSILON))
            .map((chord) => xmlHarmony(chord, chord.start - start, divisions))
            .join('');
        content += symbolEvents.get(bar) ?? '';
        // Sustain pedal as MusicXML <pedal> directions on the lowest staff, each
        // positioned with <offset> from the bar start (no notes are added).
        if (part.pedals?.length) {
          const lowStaff = Math.max(...staves.map((staff) => staff.number));
          for (const mark of pedalMarks(part.pedals).filter((m) => m.at >= start - EPSILON && m.at < start + barLength - EPSILON)) {
            const offsetTicks = Math.round((mark.at - start) * divisions);
            const type = mark.label === 'Ped.' ? '<pedal type="start" line="no"/>' : mark.label === '*' ? '<pedal type="stop" line="no"/>' : '<pedal type="change" line="no"/>';
            content += `<direction placement="below"><direction-type>${type}</direction-type>${offsetTicks ? `<offset>${offsetTicks}</offset>` : ''}${staves.length > 1 ? `<staff>${lowStaff}</staff>` : ''}</direction>`;
          }
        }
        lanes.forEach((lane, voiceIndex) => {
          if (voiceIndex)
            content += `<backup><duration>${Math.round(barLength * divisions)}</duration></backup>`;
          const voice = lane.voice;
          const segments = spellMeasure(lane.groups, { barStart: start, barLength, beatUnit });
          for (const segment of groupNotationTuplets(segments, (segment) => !segment.notes.length && lane.secondary)) {
            const first = segment.notes[0];
            if (first?.dynamic && Math.abs(first.start - segment.start) < EPSILON)
              content += `<direction placement="below"><direction-type><dynamics><${first.dynamic}/></dynamics></direction-type>${first.dynamicScope === 'voice' ? `<voice>${xmlText(voice)}</voice>` : ''}${staves.length > 1 || part.staves ? `<staff>${lane.staff}</staff>` : ''}</direction>`;
            const graceEnds: number[] = [];
            const graceHost = segment.notes.find(n=>n.graceBefore?.length && Math.abs(n.start-segment.start)<EPSILON);
            // MusicXML anchors grace to the first member of its chord. Export that member
            // first even when the layout has sorted a different pitch to the top.
            const notes = graceHost ? [graceHost,...segment.notes.filter(n=>n!==graceHost)] : segment.notes.length ? segment.notes : [undefined];
            if (graceHost) {
              const staff = staves.length>1 || part.staves ? lane.staff : undefined;
              const busy = new Set([...(connections.slurStarts.get(graceHost.id)??[]),...(connections.slurEnds.get(graceHost.id)??[])]);
              for (const g of graceHost.graceBefore!) {
                const num = g.slurToHost ? Array.from({length:16},(_,i)=>16-i).find(n=>!busy.has(n)) : undefined;
                if (num!==undefined) {busy.add(num);graceEnds.push(num);}
                content+=xmlGrace(g,graceHost,part,project.key,divisions,voice,staff,num);
              }
            }
            notes.forEach((note, noteIndex) => {
              content += xmlNote(
                segment,
                note,
                part,
                project.key,
                divisions,
                voice,
                noteIndex > 0,
                staves.length > 1 || part.staves ? lane.staff : undefined,
                !note && lane.secondary,
                isMeasureRest(segment, start, barLength),
                printedKit,
                connections,
                noteIndex===0 ? graceEnds : [],
                note ? guide?.get(note.id) : undefined,
              );
            });
          }
        });
        if (bar === project.measures - 1)
          content += '<barline location="right"><bar-style>light-heavy</bar-style></barline>';
        return `<measure number="${bar + 1}">${content}</measure>`;
      }).join('\n');
      return `<part id="${part.id}">\n${measures}\n</part>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">\n<score-partwise version="4.0"><work><work-title>${xmlText(project.title)}</work-title></work><movement-title>${xmlText(project.title)}</movement-title><identification><creator type="composer">${xmlText(project.composer)}</creator><encoding><software>Coro</software></encoding></identification><defaults><scaling><millimeters>7</millimeters><tenths>40</tenths></scaling></defaults><part-list>${partList}</part-list>\n${body}\n</score-partwise>`;
}

type XmlNode = Record<string, unknown>;
const nodeTag = (node: XmlNode): string => Object.keys(node).find((key) => key !== ':@') ?? '';
const kids = (node: XmlNode | undefined): XmlNode[] =>
  node ? ((node[nodeTag(node)] as XmlNode[]) ?? []) : [];
const named = (nodes: XmlNode[], name: string): XmlNode | undefined =>
  nodes.find((node) => nodeTag(node) === name);
const allNamed = (nodes: XmlNode[], name: string): XmlNode[] =>
  nodes.filter((node) => nodeTag(node) === name);
const attrs = (node: XmlNode | undefined): Record<string, string> =>
  (node?.[':@'] as Record<string, string>) ?? {};
const textOf = (node: XmlNode | undefined): string =>
  !node
    ? ''
    : nodeTag(node) === '#text'
      ? String(node['#text'] ?? '')
      : kids(node)
          .map((child) => textOf(child))
          .join('');
const childText = (node: XmlNode | undefined, name: string): string => textOf(named(kids(node), name));
// An unlabelled second verse is still a verse. Trust explicitly labelled
// romanization only alongside an original line, never as its replacement.
function isReadingLine(line: XmlNode) {
  const label = (attrs(line)['@_name'] ?? '').trim();
  if (/^(?:coro-reading|r[oō]maji|romani[sz]ation|pinyin|罗马音|ローマ字|拼音)$/iu.test(label)) return true;
  const lang = attrs(named(kids(line), 'text'))['@_xml:lang'] ?? attrs(line)['@_xml:lang'];
  return /^(ko|ja|zh)-Latn(?:-|$)/i.test(lang ?? '');
}
const childNumber = (node: XmlNode | undefined, name: string, fallback: number): number => {
  const raw = childText(node, name);
  return raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : fallback;
};

type PendingGrace = { beat: number; notes: Array<{ grace: GraceNote; slurs: string[] }> };

/** Only a duration-exact implicit continuation is proof that a short regular measure is not missing rests. */
function implicitFragmentLength(measure: XmlNode | undefined, divisions: number): number | undefined {
  if (!measure || attrs(measure)['@_implicit'] !== 'yes') return;
  // A forward repeat introduces its own pickup; the prior bar is not its first half.
  if (allNamed(kids(measure),'barline').some(b=>attrs(named(kids(b),'repeat'))['@_direction']==='forward')) return;
  let cursor=0, extent=0, previous=0;
  for (const node of kids(measure)) {
    const tag=nodeTag(node);
    if (tag==='attributes') {
      if (named(kids(node),'time')) return;
      divisions=childNumber(node,'divisions',divisions);
      if (!Number.isFinite(divisions) || divisions<=0 || divisions>10_000_000) return;
    } else if (tag==='note' && !named(kids(node),'grace')) {
      const chord=!!named(kids(node),'chord'), onset=chord ? previous : cursor;
      const duration=childNumber(node,'duration',0)/divisions;
      if (duration<=0) return;
      extent=Math.max(extent,onset+duration);
      if (!chord) {previous=cursor;cursor+=duration;}
    } else if (tag==='forward' || tag==='backup') {
      const duration=childNumber(node,'duration',0)/divisions;
      if (duration<=0) return;
      cursor+=(tag==='forward'?1:-1)*duration;
      if (cursor< -EPSILON) return;
      extent=Math.max(extent,cursor);
    }
  }
  return extent;
}

function readXmlGrace(node: XmlNode, mark: XmlNode, transpose: number, divisions: number, warnings: Set<string>): PendingGrace['notes'][number] | undefined {
  const children=kids(node), pitch=named(children,'pitch');
  if (!pitch || named(children,'chord')) return;
  const step=childText(pitch,'step') as WrittenPitch['step'], octave=Number(childText(pitch,'octave')), alter=Number(childText(pitch,'alter')||0);
  if (!/^[A-G]$/.test(step) || !childText(pitch,'octave') || !Number.isInteger(octave) || !Number.isInteger(alter) || Math.abs(alter)>2) return;
  let midi=(octave+1)*12+SHARP_NAMES.indexOf(step)+alter+transpose;
  const encoded=String(attrs(node)['@_id']??'').match(/^coro-octave-grace-.+-m(\d+)$/);
  if (encoded && Number(encoded[1])<=127) midi=Number(encoded[1]);
  if (!Number.isInteger(midi) || midi<0 || midi>127) return;
  const grace: GraceNote={midi}, writtenAlter=alter as WrittenPitch['alter'];
  if (!transpose) {
    const accidental=childText(node,'accidental');
    const explicit=accidental===XML_ACCIDENTALS[writtenAlter] || (alter===2 && accidental==='sharp-sharp') || (alter===-2 && accidental==='double-flat');
    const spelling={step,alter:writtenAlter,octave:octave+(encoded?(midi-((octave+1)*12+SHARP_NAMES.indexOf(step)+alter))/12:0),...(explicit?{explicit:true}:{})};
    if (validWrittenPitch(spelling) && writtenPitchMidi(spelling)===midi) grace.writtenPitch=spelling;
  }
  const type=childText(node,'type');
  if (type && !Object.hasOwn(GRACE_VALUES,type)) return;
  if (type) grace.type=type as GraceNote['type'];
  const dots=allNamed(children,'dot').length;
  if (dots>3) return;
  if (dots) grace.dots=dots;
  const a=attrs(mark);
  if (a['@_slash']!==undefined) {
    if (!['yes','no'].includes(a['@_slash'])) return;
    grace.slash=a['@_slash']==='yes';
  }
  for (const [attribute,field] of [['steal-time-following','stealFollowing'],['steal-time-previous','stealPrevious'],['make-time','makeTimeBeats']] as const) {
    const raw=a[`@_${attribute}`];
    if (raw!==undefined) {
      if (!raw.trim()) return;
      grace[field]=Number(raw)/(field==='makeTimeBeats'?divisions:1);
    }
  }
  if (!validGrace(grace)) return;
  if (grace.makeTimeBeats!==undefined) warnings.add('倚音指定另加时长，本机保留书写但不擅自移动全谱时钟。');
  else if (grace.stealPrevious!==undefined) warnings.add('倚音从前一音取时：仅在本声部有唯一相接且未延长的可借音时回放，不占后音。');
  const slurs=allNamed(children,'notations').flatMap(kids).filter(n=>nodeTag(n)==='slur' && attrs(n)['@_type']==='start')
    .map(n=>String(attrs(n)['@_number']??'1'));
  return {grace,slurs};
}

interface XmlTupletAttack {
  notes: NoteEvent[];
  onset: number;
  duration: number;
  divisions: number;
  rhythm: Pick<SourceTuplet, 'actual' | 'normal' | 'type' | 'dots'>;
  marks: XmlNode[];
}

function importXmlTuplets(voices: Map<string, XmlTupletAttack[]>, measureStart: number, barLength: number): void {
  for (const attacks of voices.values()) {
    let first = 0;
    let number: string | undefined;
    let bracket: boolean | undefined;
    let depth = 0;
    let nested = false;
    for (const [index, attack] of attacks.entries()) {
      for (const mark of attack.marks) {
        const { '@_type': kind, '@_number': markNumber = '1', '@_bracket': markBracket } = attrs(mark);
        if (kind === 'start') {
          if (depth++ === 0) {
            first = index;
            number = markNumber;
            bracket = markBracket === 'yes' ? true : markBracket === 'no' ? false : undefined;
            nested = false;
          } else nested = true;
        } else if (kind === 'stop' && depth > 0 && --depth === 0 && !nested && markNumber === number) {
          const count = index - first + 1;
          if (count < 2 || count > 9) continue;
          const members = attacks.slice(first, index + 1);
          const group = members[0].notes[0]?.id;
          if (!group) continue;
          const { actual, normal } = members[0].rhythm;
          const start = roundBeat(measureStart + members[0].onset);
          let onset = members[0].onset;
          const written: SourceTuplet[] = [];
          const valid = members.every((member, index) => {
            const hint: SourceTuplet = { ...member.rhythm, group, index, count, bracket };
            if (!validSourceTuplet(hint) || hint.actual !== actual || hint.normal !== normal
              || !member.notes.length
              || member.notes.some((note) => Math.abs(note.duration - roundBeat(member.duration)) > EPSILON))
              return false;
            const duration = sourcePlayedDuration(hint);
            // Some exporters round cumulative boundaries to their XML divisions.
            const tolerance = Math.min(1 / member.divisions, 1 / 120) + EPSILON;
            if (Math.abs(member.onset - onset) > tolerance
              || Math.abs(member.onset + member.duration - onset - duration) > tolerance)
              return false;
            onset += duration;
            written.push(hint);
            return true;
          });
          if (!valid || start + onset - members[0].onset > measureStart + barLength + EPSILON) continue;
          let cursor = start;
          members.forEach((member, index) => {
            const sourceTuplet = written[index];
            const duration = sourcePlayedDuration(sourceTuplet);
            for (const note of member.notes) {
              note.start = cursor;
              note.duration = duration;
              note.sourceTuplet = sourceTuplet;
            }
            cursor += duration;
          });
        }
      }
    }
  }
}

const validArpeggioNumber = (number: number): boolean => Number.isInteger(number) && number >= 1 && number <= 16;

interface XmlChordAttack {
  notes: Array<{ note: NoteEvent; duration: number }>;
  nonArpeggiated: boolean;
}

function resolveXmlArpeggios(chords: XmlChordAttack[], expandSparseMarks: boolean) {
  const rolls = new Map<string, NoteEvent[]>();
  for (const { notes, nonArpeggiated } of chords) {
    const marked = notes.filter(({ note }) => note.arpeggio);
    if (!marked.length) continue;
    const number = marked[0].note.arpeggioNumber;
    const sameRoll = marked.every(({ note }) => (note.arpeggioNumber ?? 1) === (number ?? 1));
    // OMR may put the sign on just one note of a <chord/> chain. Parallel
    // voices are independent unless they carry a matching mark themselves.
    const members = expandSparseMarks && !nonArpeggiated && sameRoll ? notes : marked;
    for (const { note, duration } of members) {
      if (!note.arpeggio) {
        note.arpeggio = true;
        if (number !== undefined) note.arpeggioNumber = number;
      }
      note.arpeggioAttackDuration = note.sourceTuplet ? note.duration : Math.min(note.duration, duration);
      const key = `${note.start}:${note.arpeggioNumber ?? 1}`;
      const roll = rolls.get(key);
      if (roll) roll.push(note);
      else rolls.set(key, [note]);
    }
  }
  for (const roll of rolls.values()) {
    const direction = roll.find((note) => note.arpeggioDirection)?.arpeggioDirection;
    if (direction) for (const note of roll) note.arpeggioDirection = direction;
  }
}

function keyFromFifths(fifths: number, minor: boolean): string {
  return Object.keys(FIFTHS).find((key) => FIFTHS[key] === fifths && key.endsWith('m') === minor) ?? 'C';
}

function xmlChord(node: XmlNode, start: number, divisions: number): ChordEvent | null {
  const kindNode = named(kids(node), 'kind');
  const kind = textOf(kindNode);
  const onset = Math.max(0, start + childNumber(node, 'offset', 0) / divisions);
  if (kind === 'none') return { start: onset, duration: 4, symbol: 'N.C.', pitches: [] };
  const root = named(kids(node), 'root');
  const step = childText(root, 'root-step');
  if (!SHARP_NAMES.includes(step)) return null;
  const alter = childNumber(root, 'root-alter', 0);
  const pc = (SHARP_NAMES.indexOf(step) + alter + 12) % 12;
  const templates: Record<string, { suffix: string; intervals: number[] }> = {
    major: { suffix: '', intervals: [0, 4, 7] },
    minor: { suffix: 'm', intervals: [0, 3, 7] },
    diminished: { suffix: 'dim', intervals: [0, 3, 6] },
    augmented: { suffix: 'aug', intervals: [0, 4, 8] },
    dominant: { suffix: '7', intervals: [0, 4, 7, 10] },
    'major-seventh': { suffix: 'maj7', intervals: [0, 4, 7, 11] },
    'minor-seventh': { suffix: 'm7', intervals: [0, 3, 7, 10] },
    'half-diminished': { suffix: 'm7b5', intervals: [0, 3, 6, 10] },
    'diminished-seventh': { suffix: 'dim7', intervals: [0, 3, 6, 9] },
    'suspended-second': { suffix: 'sus2', intervals: [0, 2, 7] },
    'suspended-fourth': { suffix: 'sus4', intervals: [0, 5, 7] },
    'major-sixth': { suffix: '6', intervals: [0, 4, 7, 9] },
    'minor-sixth': { suffix: 'm6', intervals: [0, 3, 7, 9] },
    'dominant-ninth': { suffix: '9', intervals: [0, 4, 7, 10, 14] },
  };
  const template = templates[kind] ?? templates.major;
  const bass = named(kids(node), 'bass');
  const bassStep = childText(bass, 'bass-step');
  const bassAlter = childNumber(bass, 'bass-alter', 0);
  const pitches = template.intervals.map((interval) => 48 + pc + interval);
  if (SHARP_NAMES.includes(bassStep)) {
    const bassPc = (SHARP_NAMES.indexOf(bassStep) + bassAlter + 12) % 12;
    if (!pitches.some((pitch) => pitch % 12 === bassPc)) pitches.push(36 + bassPc);
  }
  const symbol = `${step}${alter === 1 ? '#' : alter === -1 ? 'b' : ''}${attrs(kindNode)['@_text'] ?? template.suffix}${bassStep ? `/${bassStep}${bassAlter === 1 ? '#' : bassAlter === -1 ? 'b' : ''}` : ''}`;
  // Prefer the printed spelling's own voicing (FMaj9, C13...); fall back to the kind template.
  return { start: onset, duration: 4, symbol, pitches: parseChord(symbol)?.pitches ?? pitches };
}

// Conventional engraving abbreviations for instrument words a score prints.
const PART_WORD_ABBREVIATIONS: Record<string, string> = {
  flute: 'Fl.', piccolo: 'Picc.', oboe: 'Ob.', clarinet: 'Cl.', bassoon: 'Bsn.',
  saxophone: 'Sax.', sax: 'Sax.', trumpet: 'Tpt.', trombone: 'Tbn.', horn: 'Hn.', tuba: 'Tba.',
  violin: 'Vln.', viola: 'Vla.', cello: 'Vc.', violoncello: 'Vc.', contrabass: 'Cb.',
  piano: 'Pno.', keyboard: 'Kbd.', organ: 'Org.', synthesizer: 'Synth.', synth: 'Synth.',
  guitar: 'Gtr.', bass: 'Bass', electric: 'E.', acoustic: 'Ac.', drums: 'Dr.', drum: 'Dr.',
  percussion: 'Perc.', voice: 'Vo.', vocal: 'Vo.', vocals: 'Vo.', soprano: 'S.', alto: 'A.',
  tenor: 'T.', baritone: 'Bar.', strings: 'Str.', harp: 'Hp.',
};

/** A printed short name: "Crystal Synthesizer 1" -> "Cr. Synth. 1", "Flute" -> "Fl.". */
export function abbreviatePartName(name: string): string {
  const trimmed = name.normalize('NFKC').trim();
  if (!trimmed) return '';
  const words = trimmed.split(/\s+/);
  const numbered = words.length > 1 && /^\d+$/.test(words[words.length - 1]) ? words.pop()! : '';
  const head = words.map(word => {
    const known = PART_WORD_ABBREVIATIONS[word.toLowerCase().replace(/[^a-z]/g, '')];
    if (known) return known;
    // Unknown words keep enough letters to stay recognisable.
    return word.length <= 4 ? word : `${word.slice(0, 2)}.`;
  }).join(' ');
  return (numbered ? `${head} ${numbered}` : head).slice(0, 20);
}

export function fromMusicXml(xml: string): ScoreProject {
  if (xml.length > 20_000_000) throw new Error('MusicXML 文件超过 20 MB 的安全上限。');
  if (/<!ENTITY/i.test(xml)) throw new Error('不接受含自定义 XML 实体的文件。');
  if (XMLValidator.validate(xml) !== true) throw new Error('MusicXML 语法无效，文件可能不完整。');
  const tree = new XMLParser({
    preserveOrder: true,
    ignoreAttributes: false,
    parseTagValue: false,
    trimValues: false,
    processEntities: true,
  }).parse(xml) as XmlNode[];
  const root = named(tree, 'score-partwise');
  if (!root) throw new Error('请导入 score-partwise 格式的 MusicXML；压缩 MXL 请先解压。');
  const children = kids(root);
  const project = projectShell(
    'musicxml',
    childText(named(children, 'work'), 'work-title') ||
      textOf(named(children, 'movement-title')) ||
      '导入的乐谱',
  );
  project.source.engine = 'MusicXML 4.0 / concert pitch';
  project.composer = textOf(
    allNamed(kids(named(children, 'identification')), 'creator').find(
      (creator) => attrs(creator)['@_type'] === 'composer',
    ),
  );
  const partDefinitions = allNamed(kids(named(children, 'part-list')), 'score-part');
  const instrumentById = new Map(partDefinitions.flatMap(definition =>
    allNamed(kids(definition), 'midi-instrument').map(instrument => [attrs(instrument)['@_id'], instrument] as const),
  ));
  const software = allNamed(kids(named(kids(named(children, 'identification')), 'encoding')), 'software').map(textOf);
  const audiveris = software.some(name => /Audiveris/i.test(name));
  // Coro exports the exact marked subset, including measured rolls sharing a
  // chord with ordinary attacks. External producers may write one sparse sign.
  const expandSparseArpeggios = !software.some(name => name.trim() === 'Coro');
  const warnings = new Set<string>();
  let tempoFound = false;
  let meterFound = false;
  let keyFound = false;
  let maxEnd = 0;
  const sourceSystems: number[] = [];
  const sourcePages: number[] = [];
  for (const [partIndex, partNode] of allNamed(children, 'part').entries()) {
    if (partIndex >= 32) throw new Error('暂不支持超过 32 个声部的乐谱。');
    const originalId = attrs(partNode)['@_id'];
    const definition = partDefinitions.find((item) => attrs(item)['@_id'] === originalId);
    const midiInstrument = named(kids(definition), 'midi-instrument');
    const channel = childNumber(midiInstrument, 'midi-channel', 0);
    const kit = allNamed(kids(definition), 'midi-instrument').some(item => named(kids(item), 'midi-unpitched'));
    // Audiveris also numbers pitched staves sequentially through channel 10.
    const pitchedStaffOnDrumChannel = audiveris && channel === 10 && !kit &&
      allNamed(kids(partNode), 'measure').some(measure =>
        allNamed(kids(measure), 'note').some(note => named(kids(note), 'pitch')));
    const percussion = kit || (channel === 10 && !pitchedStaffOnDrumChannel);
    const part: ScorePart = {
      id: newId('part'),
      name: childText(definition, 'part-name') || `声部 ${partIndex + 1}`,
      // homr writes no abbreviation, and "P1" in a printed score tells a
      // singer nothing. Derive one from the printed instrument name instead.
      shortName: childText(definition, 'part-abbreviation') ||
        abbreviatePartName(childText(definition, 'part-name') || '') || `P${partIndex + 1}`,
      instrument:
        childText(named(kids(definition), 'score-instrument'), 'instrument-name') || 'acoustic_grand_piano',
      role: percussion ? 'percussion' : 'instrument',
      clef: percussion ? 'percussion' : 'treble',
      program: Math.max(0, Math.min(127, childNumber(midiInstrument, 'midi-program', 1) - 1)),
      color: PALETTE[partIndex % PALETTE.length],
      notes: [],
      muted: false,
      solo: false,
      volume: Math.max(0, Math.min(1, childNumber(midiInstrument, 'volume', 80) / 100)),
      pan: Math.max(-1, Math.min(1, childNumber(midiInstrument, 'pan', 0) / 90)),
    };
    let divisions = 1;
    let localMeter: [number, number] = [4, 4];
    let measureStart = 0;
    let transpose = 0;
    const pendingDynamics = new Map<string, NoteEvent['dynamic']>();
    const openTies = new Map<string, NoteEvent>();
    const explicitTies = new Set<string>();
    const slurEndpoints = new Map<string, Array<{ note: NoteEvent; type: string }>>();
    const openPedals = new Map<string, number>();
    const pendingGraces = new Map<string,PendingGrace>();
    const graceLane = (staff:string,voice:string) => `${staff}\0${voice}`;
    const orphanGrace = () => warnings.add('有倚音缺少同声部、同拍位的落音，未接到别的音或声部。');
    const partMeasures=allNamed(kids(partNode),'measure');
    let fragmentTail=false;
    for (const [measureIndex,measure] of partMeasures.entries()) {
      // Printed line / page starts of the source (first part only; all parts share them).
      if (partIndex === 0 && measureStart > EPSILON) {
        const print = named(kids(measure), 'print');
        const bar = Math.round(measureStart / beatsPerBar(project)) + 1;
        if (attrs(print)['@_new-page'] === 'yes') sourcePages.push(bar);
        else if (attrs(print)['@_new-system'] === 'yes') sourceSystems.push(bar);
      }
      let cursor = 0;
      let previousOnset = 0;
      let extent = 0;
      const hasTuplets = allNamed(kids(measure), 'note').some(note =>
        allNamed(kids(note), 'notations').some(notations => named(kids(notations), 'tuplet')));
      const tupletVoices = new Map<string, XmlTupletAttack[]>();
      const chordAttacks: XmlChordAttack[] = [];
      let chordAttack: XmlChordAttack | undefined;
      for (const node of kids(measure)) {
        const tag = nodeTag(node);
        if (tag === 'attributes') {
          divisions = childNumber(node, 'divisions', divisions);
          if (divisions <= 0 || divisions > 10_000_000) throw new Error('MusicXML divisions 无效。');
          const time = allNamed(kids(node), 'time').find(mark => !attrs(mark)['@_id']?.startsWith(NATIVE_SYMBOL_ID));
          if (time) {
            const beatsText = childText(time, 'beats');
            const beats = beatsText.split('+').reduce((sum, item) => sum + Number(item), 0);
            const unit = childNumber(time, 'beat-type', 4);
            if (!(beats > 0) || ![1, 2, 4, 8, 16, 32].includes(unit))
              throw new Error('暂不支持此 MusicXML 拍号。');
            localMeter = [beats, unit];
            if (!meterFound) {
              project.timeSignature = localMeter;
              const display = attrs(time)['@_symbol'];
              project.meterDisplay = attrs(time)['@_print-object'] === 'no' ? 'hidden'
                : display === 'common' ? 'common' : display === 'cut' ? 'cut' : undefined;
              meterFound = true;
            } else if (project.timeSignature.join('/') !== localMeter.join('/'))
              warnings.add('乐谱包含变拍号；音符绝对拍点已保留，工作台按第一个拍号重新分小节。');
          }
          const transposition = named(kids(node), 'transpose');
          if (transposition) {
            transpose =
              childNumber(transposition, 'chromatic', 0) +
              12 * childNumber(transposition, 'octave-change', 0);
            if (transpose) warnings.add('移调乐器已转换为实音；导出也使用实音总谱。');
          }
          const key = allNamed(kids(node), 'key').find(mark => !attrs(mark)['@_id']?.startsWith(NATIVE_SYMBOL_ID));
          if (
            key &&
            part.role !== 'percussion' &&
            childText(named(kids(node), 'clef'), 'sign') !== 'percussion'
          ) {
            const keyName = transposeKey(
              keyFromFifths(childNumber(key, 'fifths', 0), childText(key, 'mode') === 'minor'),
              transpose,
            );
            if (!keyFound) {
              project.key = keyName;
              keyFound = true;
            } else if (keyName !== project.key)
              warnings.add('乐谱包含调号变化；音高保留，谱面统一使用第一个调号。');
          }
          const clefs = allNamed(kids(node), 'clef').filter(mark => !attrs(mark)['@_id']?.startsWith(NATIVE_SYMBOL_ID));
          const count = Math.max(
            childNumber(node, 'staves', part.staves?.length ?? 1),
            ...clefs.map((clef) => Number(attrs(clef)['@_number']) || 1),
          );
          if (count > 16) throw new Error('单个乐器超过 16 个谱表，暂不支持。');
          if (count > 1 || part.staves) {
            if (!part.staves)
              part.staves = Array.from({ length: count }, (_, index) => ({
                number: index + 1,
                clef: index === 0 ? part.clef : 'bass',
              }));
            clefs.forEach((clef) => {
              const number = Number(attrs(clef)['@_number']) || 1;
              const sign = childText(clef, 'sign');
              const value =
                sign === 'F'
                  ? 'bass'
                  : sign === 'C'
                    ? 'alto'
                    : sign === 'percussion'
                      ? 'percussion'
                      : childNumber(clef, 'clef-octave-change', 0) === -1 ? 'treble8' : 'treble';
              const existing = part.staves!.find((staff) => staff.number === number);
              if (existing) {
                if (measureStart > 0 && existing.clef !== value)
                  warnings.add('乐谱包含谱号变化；音高保留，当前使用每个谱表的初始谱号。');
                else existing.clef = value;
              } else part.staves!.push({ number, clef: value });
            });
            part.clef = part.staves.find((staff) => staff.number === 1)?.clef ?? part.clef;
          } else {
            const sign = childText(clefs[0], 'sign');
            const value =
              sign === 'F' ? 'bass' : sign === 'C' ? 'alto' : sign === 'percussion' ? 'percussion' : childNumber(clefs[0], 'clef-octave-change', 0) === -1 ? 'treble8' : 'treble';
            if (sign && measureStart > 0 && part.clef !== value)
              warnings.add('乐谱包含谱号变化；音高保留，当前使用初始谱号。');
            else if (sign) part.clef = value;
          }
          if (part.clef === 'percussion') part.role = 'percussion';
        } else if (tag === 'direction' || tag === 'sound') {
          const directionTypes = allNamed(kids(node), 'direction-type').flatMap(kids);
          const nativeData = allNamed(directionTypes, 'other-direction').map(textOf)
            .find(text => text.startsWith(NATIVE_SYMBOL_DATA));
          if (nativeData || attrs(node)['@_id']?.startsWith(NATIVE_SYMBOL_ID)) {
            const mark = nativeData && readNativeStaffSymbol(nativeData);
            if (mark) (part.symbols ??= []).push(mark);
            continue;
          }
          const sound = tag === 'sound' ? node : named(kids(node), 'sound');
          const metronome = named(kids(named(kids(node), 'direction-type')), 'metronome');
          const beatUnit = childText(metronome, 'beat-unit');
          const unit =
            ({ whole: 4, half: 2, quarter: 1, eighth: 0.5, '16th': 0.25 } as Record<string, number>)[
              beatUnit
            ] ?? 1;
          const dotted = allNamed(kids(metronome), 'beat-unit-dot').length;
          const tempo =
            Number(attrs(sound)['@_tempo']) ||
            childNumber(metronome, 'per-minute', 0) * unit * (2 - 1 / 2 ** dotted);
          if (tempo > 0) {
            if (!tempoFound) {
              project.tempo = tempo;
              tempoFound = true;
            } else if (Math.abs(project.tempo - tempo) > 0.01)
              warnings.add('乐谱包含速度变化；当前播放器使用第一个速度。');
          }
          const dynamics = named(kids(named(kids(node), 'direction-type')), 'dynamics');
          const dynamicTag = dynamics ? nodeTag(kids(dynamics)[0] ?? {}) : '';
          if (['pp', 'p', 'mp', 'mf', 'f', 'ff'].includes(dynamicTag))
            pendingDynamics.set(
              `${childText(node, 'staff') || '1'}:${childText(node, 'voice') || '*'}`,
              dynamicTag as NoteEvent['dynamic'],
            );
          if (named(kids(named(kids(node), 'direction-type')), 'wedge'))
            warnings.add('渐强/渐弱线暂未导入，音符力度保留。');
          const pedal = named(directionTypes, 'pedal');
          if (pedal) {
            const at = roundBeat(measureStart + cursor + childNumber(node, 'offset', 0) / divisions);
            const key = `${childText(node, 'staff') || '1'}:${attrs(pedal)['@_number'] || '1'}`;
            const action = attrs(pedal)['@_type'];
            const opened = openPedals.get(key);
            if (['stop', 'change', 'discontinue'].includes(action) && opened !== undefined) {
              if (at > opened + EPSILON) (part.pedals ??= []).push({ start: opened, end: at });
              openPedals.delete(key);
            }
            if (action === 'start' || action === 'change' || action === 'resume') openPedals.set(key, at);
          }
        } else if (tag === 'backup') cursor -= childNumber(node, 'duration', 0) / divisions;
        else if (tag === 'forward') {
          cursor += childNumber(node, 'duration', 0) / divisions;
          extent = Math.max(extent, cursor);
        } else if (tag === 'harmony' && partIndex === 0) {
          const chord = xmlChord(node, measureStart + cursor, divisions);
          if (chord) {
            if (transpose) {
              chord.pitches = chord.pitches.map((pitch) => pitch + transpose);
              chord.symbol = transposeChordSymbol(chord.symbol, transpose);
            }
            project.chords.push(chord);
          }
        } else if (tag === 'note') {
          const graceMark=named(kids(node),'grace');
          if (graceMark) {
            const lane=graceLane(childText(node,'staff')||'1',childText(node,'voice')||'1');
            const item=part.role==='percussion'?undefined:readXmlGrace(node,graceMark,transpose,divisions,warnings);
            const beat=roundWrittenBeat(measureStart+cursor);
            if (!item || beat<0) {warnings.add('不支持此倚音的音高、时值属性或打击乐/和弦形式；请核对原谱。');continue;}
            const prev=pendingGraces.get(lane);
            if (prev && Math.abs(prev.beat-beat)>EPSILON) {orphanGrace();pendingGraces.delete(lane);}
            const group=pendingGraces.get(lane)??{beat,notes:[]};
            if (group.notes.length>=MAX_GRACES) throw Error('同一组倚音不能超过 32 个。');
            group.notes.push(item);pendingGraces.set(lane,group);
            continue;
          }
          const xmlDuration = childNumber(node, 'duration', 0) / divisions;
          if (xmlDuration <= 0) continue;
          const chord = Boolean(named(kids(node), 'chord'));
          const onset = chord ? previousOnset : cursor;
          if (!chord || !chordAttack) {
            chordAttack = { notes: [], nonArpeggiated: false };
            chordAttacks.push(chordAttack);
          }
          const notations = allNamed(kids(node), 'notations').flatMap(kids);
          if (named(notations, 'non-arpeggiate')) chordAttack.nonArpeggiated = true;
          if (onset < -EPSILON) throw new Error('MusicXML 声部回退超出小节起点。');
          // OMR can copy an overfull staff's length into a silent staff's measure rest.
          // Keep the raw cursor for MusicXML backups, but end that rest at its own barline.
          const fullBarRest = attrs(named(kids(node), 'rest'))['@_measure'] === 'yes'
            && attrs(measure)['@_implicit'] !== 'yes' && Math.abs(onset) < EPSILON;
          const duration = fullBarRest ? Math.min(xmlDuration, localMeter[0] * 4 / localMeter[1]) : xmlDuration;
          let midi: number | null = null;
          let writtenPitch: WrittenPitch | undefined;
          const pitch = named(kids(node), 'pitch');
          const unpitched = named(kids(node), 'unpitched');
          // A speaking voice and a kit can both use an x head. Respect kit
          // channels, mappings and clefs. A pitched x by itself is not speech.
          const spoken = unpitched && !pitch && part.role !== 'percussion' &&
            (childText(node, 'notehead') === 'x' || /vocal|choir|voice|solo|soprano|alto|tenor|人声|主唱|念白/i.test(part.name));
          if (pitch) {
            const step = childText(pitch, 'step') as WrittenPitch['step'];
            const alter = childNumber(pitch, 'alter', 0);
            if (!Number.isInteger(alter)) warnings.add('微分音已四舍五入为十二平均律音高。');
            const octave = childNumber(pitch, 'octave', 4);
            midi =
              (octave + 1) * 12 +
              SHARP_NAMES.indexOf(step) +
              Math.round(alter) +
              transpose;
            if (!transpose && Number.isInteger(alter) && Math.abs(alter) <= 2) {
              const writtenAlter = alter as WrittenPitch['alter'];
              const mark = childText(node, 'accidental');
              const explicit = mark === XML_ACCIDENTALS[writtenAlter] ||
                (writtenAlter === 2 && mark === 'sharp-sharp') || (writtenAlter === -2 && mark === 'double-flat');
              writtenPitch = { step, octave, alter: writtenAlter, ...(explicit ? { explicit } : {}) };
            }
          } else if (spoken) {
            // MusicXML has no original detector estimate. Use a comfortable
            // starting pitch only if the editor converts this back to singing.
            midi = part.clef === 'bass' || part.clef === 'treble8' ? 55 : 64;
          } else if (unpitched) {
            const instrumentId = attrs(named(kids(node), 'instrument'))['@_id'];
            const drumDefinition = instrumentById.get(instrumentId) ?? midiInstrument;
            midi = childNumber(drumDefinition, 'midi-unpitched', 39) - 1;
          }
          const writtenOctaveMidi = String(attrs(node)['@_id'] ?? '').match(/^coro-octave-.+-m(\d+)$/);
          if (pitch && writtenOctaveMidi && Number(writtenOctaveMidi[1]) <= 127) {
            midi = Number(writtenOctaveMidi[1]);
            if (writtenPitch) writtenPitch.octave += (midi - writtenPitchMidi(writtenPitch)) / 12;
          }
          if (writtenPitch && (!validWrittenPitch(writtenPitch) || writtenPitchMidi(writtenPitch) !== midi))
            writtenPitch = undefined;
          const voice = childText(node, 'voice') || '1';
          const staff = childText(node, 'staff') || '1';
          const staffNumber = Number(staff);
          if (!Number.isInteger(staffNumber) || staffNumber < 1 || staffNumber > 16)
            throw new Error('MusicXML 音符的谱表编号无效。');
          if (staffNumber > 1 && !part.staves)
            part.staves = [
              { number: 1, clef: part.clef },
              { number: staffNumber, clef: 'bass' },
            ];
          else if (part.staves && !part.staves.some((item) => item.number === staffNumber))
            part.staves.push({ number: staffNumber, clef: staffNumber === 1 ? part.clef : 'bass' });
          const tieTypes = [
            ...allNamed(kids(node), 'tie'),
            ...allNamed(notations, 'tied'),
          ].map((tie) => attrs(tie)['@_type']);
          const tiedFrom = tieTypes.includes('stop');
          const tiedTo = tieTypes.includes('start');
          // Only a geometrically paired printed tie can bridge a voice number
          // change. Unrelated same-pitch notes on this staff keep their lanes.
          const opticalTie = allNamed(notations, 'tied').map(mark => {
            const m = /^coro-optical-(omr-\d+-\d+)-(start|stop)$/.exec(String(attrs(mark)['@_id'] ?? ''));
            return m && m[2] === attrs(mark)['@_type'] ? m[1] : undefined;
          }).find(Boolean);
          const tieKey = opticalTie ? `optical:${opticalTie}:${staff}:${midi}` : `${voice}:${staff}:${midi}`;
          const existing = openTies.get(tieKey);
          const explicitStop = allNamed(notations, 'tied').some(mark => attrs(mark)['@_type'] === 'stop'
            && String(attrs(mark)['@_id'] ?? '').startsWith('coro-explicit-tie-'));
          const explicitStart = allNamed(notations, 'tied').some(mark => attrs(mark)['@_type'] === 'start'
            && String(attrs(mark)['@_id'] ?? '').startsWith('coro-explicit-tie-'));
          const absoluteStart = roundWrittenBeat(measureStart + onset);
          const pendingKey=graceLane(staff,voice), pending=pendingGraces.get(pendingKey);
          const graceStops=new Set<string>();
          let graceBefore: GraceNote[] | undefined;
          if (pending) {
            pendingGraces.delete(pendingKey);
            if (chord || Math.abs(pending.beat-absoluteStart)>EPSILON) orphanGrace();
            else {
              const stops=new Set(allNamed(notations,'slur').filter(s=>attrs(s)['@_type']==='stop').map(s=>String(attrs(s)['@_number']??'1')));
              graceBefore=pending.notes.map(({grace,slurs})=>{
                const paired=slurs.filter(n=>stops.has(n));paired.forEach(n=>graceStops.add(n));
                return {...grace,...(midi!==null?{hostMidi:midi}:{}),...(paired.length?{slurToHost:true}:{})};
              });
              if (graceBefore.reduce((sum,g)=>sum+(g.stealFollowing??0),0)>=100)
                warnings.add('倚音借用的时值没有给主音留下空间；已保留 MusicXML，本机不擅改主音的演唱时值。');
            }
          }
          const ornaments = allNamed(notations, 'ornaments').flatMap(kids).map(nodeTag);
          const ornament = !pitch || part.role === 'percussion' ? undefined : (Object.keys(NOTE_ORNAMENTS) as NoteOrnament[])
            .find(mark => ornaments.includes(NOTE_ORNAMENTS[mark].xml));
          // A turn or grace on the continuation belongs at that beat, not at the beginning of the sustain.
          const boundary = tiedFrom && (explicitStop || explicitTies.has(tieKey) || !!graceBefore || !!ornament);
          let importedNote: NoteEvent | undefined;
          if (
            midi !== null &&
            tiedFrom &&
            !boundary &&
            existing &&
            Math.abs(existing.start + existing.duration - absoluteStart) < 0.01
          ) {
            existing.duration = roundWrittenBeat(existing.duration + duration);
            delete existing.sourceTuplet;
            if (!tiedTo) openTies.delete(tieKey);
          } else {
            const articulations = allNamed(notations, 'articulations').flatMap(kids).map(nodeTag);
            const articulation = midi === null ? undefined : (Object.keys(NOTE_ARTICULATIONS) as NoteArticulation[])
              .find(mark => articulations.includes(NOTE_ARTICULATIONS[mark].xml));
            const roll = midi === null ? undefined : named(notations, 'arpeggiate');
            const direction = attrs(roll)['@_direction'];
            const number = Number(attrs(roll)['@_number']);
            const lines = allNamed(kids(node), 'lyric').filter(line => attrs(line)['@_name'] !== 'coro-reading-auto');
            const guide = lines.length > 1 ? lines.find(isReadingLine) : undefined;
            const lyricNodes = lines.filter(line => line !== guide);
            const reading = guide && allNamed(kids(guide), 'text').map(textOf).join('').trim();
            const lyricReading = reading && reading.length <= 160 ? reading : undefined;
            if (reading && !lyricReading) warnings.add('过长的歌词读音已略过，原词保留。');
            if (lyricNodes.length > 1) warnings.add('多段歌词仅保留第一段。');
            const lyric = allNamed(kids(lyricNodes[0]), 'text').map(textOf).join('');
            // OMR writes a stable id per recognized note; keep it so edits can be traced to the page.
            const rawRef = attrs(node)['@_id'];
            const sourceRef = typeof rawRef === 'string' && /^[\w.:-]{1,100}$/.test(rawRef) ? rawRef : undefined;
            const dynamics = Number(attrs(node)['@_dynamics']);
            const dynamicKey = pendingDynamics.has(`${staff}:${voice}`) ? `${staff}:${voice}` : `${staff}:*`;
            const pendingDynamic = pendingDynamics.get(dynamicKey);
            const note: NoteEvent = {
              id: newId('note'),
              midi,
              ...(spoken ? { vocalDelivery: 'spoken' } : {}),
              ...(writtenPitch ? { writtenPitch } : {}),
              ...(graceBefore ? { graceBefore } : {}),
              start: absoluteStart,
              duration: roundWrittenBeat(duration),
              velocity: Math.min(
                1,
                Math.max(
                  0,
                  Number.isFinite(dynamics) && attrs(node)['@_dynamics'] !== undefined
                    ? (dynamics * 90) / 10_000
                    : 0.75,
                ),
              ),
              origin: 'manual',
              staff: staffNumber,
              voice,
              ...(sourceRef ? { sourceRef } : {}),
              ...(lyric ? { lyric } : {}),
              ...(lyric && lyricReading ? { lyricReading } : {}),
              ...(pendingDynamic ? { dynamic: pendingDynamic, dynamicScope: dynamicKey.endsWith(':*') ? 'staff' as const : 'voice' as const } : {}),
              ...(named(notations, 'fermata') ? { fermata: true } : {}),
              ...(roll ? { arpeggio: true } : {}),
              ...(direction === 'up' || direction === 'down' ? { arpeggioDirection: direction } : {}),
              ...(validArpeggioNumber(number) ? { arpeggioNumber: number } : {}),
              ...(articulation ? { articulation } : {}),
              ...(ornament ? { ornament } : {}),
            };
            part.notes.push(note);
            if (boundary && existing && midi !== null && existing.midi === midi
              && Math.abs(existing.start + existing.duration - absoluteStart) < 0.01) existing.tieTo = note.id;
            importedNote = note;
            if (midi !== null) chordAttack.notes.push({ note, duration });
            pendingDynamics.delete(dynamicKey);
            if (midi !== null && tiedTo) openTies.set(tieKey, note);
            else if (tiedFrom && (!boundary || !existing || Math.abs(existing.start + existing.duration - absoluteStart) >= 0.01))
              warnings.add('发现缺少起音的延音线；已按独立音符导入。');
          }
          if (tiedTo && explicitStart) explicitTies.add(tieKey);
          else explicitTies.delete(tieKey);
          const slurNote = importedNote ?? (tiedFrom && !boundary ? existing : undefined);
          if (slurNote) {
            for (const mark of allNamed(notations, 'slur')) {
              const type = attrs(mark)['@_type'];
              if (type !== 'start' && type !== 'stop') continue;
              const number = String(attrs(mark)['@_number'] ?? '1');
              if (type==='stop' && graceStops.has(number)) continue;
              const endpoints = slurEndpoints.get(number) ?? [];
              endpoints.push({ note: slurNote, type });
              slurEndpoints.set(number, endpoints);
            }
          }
          if (hasTuplets) {
            const key = `${staff}:${voice}`;
            const attacks = tupletVoices.get(key) ?? [];
            const marks = allNamed(notations, 'tuplet');
            if (!chord) {
              const modification = named(kids(node), 'time-modification');
              attacks.push({
                notes: importedNote ? [importedNote] : [],
                onset, duration, divisions, marks,
                rhythm: {
                  actual: childNumber(modification, 'actual-notes', 0),
                  normal: childNumber(modification, 'normal-notes', 0),
                  type: childText(node, 'type'),
                  dots: allNamed(kids(node), 'dot').length,
                },
              });
              tupletVoices.set(key, attacks);
            } else {
              const attack = attacks.at(-1);
              if (attack && Math.abs(attack.onset - onset) < EPSILON) {
                if (importedNote && Math.abs(attack.duration - duration) < EPSILON) attack.notes.push(importedNote);
                for (const mark of marks) {
                  const { '@_type': kind, '@_number': number = '1' } = attrs(mark);
                  if (!attack.marks.some(other =>
                    attrs(other)['@_type'] === kind && (attrs(other)['@_number'] ?? '1') === number))
                    attack.marks.push(mark);
                }
              }
            }
          }
          if (!chord) {
            previousOnset = cursor;
            cursor += xmlDuration;
          }
          extent = Math.max(extent, onset + duration);
        } else if (tag === 'barline' && named(kids(node), 'repeat'))
          warnings.add('反复记号不展开；当前按谱面顺序播放一次。');
      }
      const localBarLength = (localMeter[0] * 4) / localMeter[1];
      importXmlTuplets(tupletVoices, measureStart, localBarLength);
      resolveXmlArpeggios(chordAttacks, expandSparseArpeggios);
      const implicit = attrs(measure)['@_implicit'] === 'yes';
      const pickup = implicit && extent > EPSILON && extent < localBarLength - EPSILON;
      const nextExtent=!implicit && extent>EPSILON && extent<localBarLength-EPSILON
        ? implicitFragmentLength(partMeasures[measureIndex+1],divisions) : undefined;
      const split = nextExtent!==undefined && nextExtent>EPSILON && Math.abs(extent+nextExtent-localBarLength)<EPSILON;
      if (pickup && !fragmentTail) warnings.add('弱起小节按绝对拍点导入，工作台从第一个音符开始等长分小节。');
      if (split) warnings.add('互补的半小节按原谱实长衔接，未在中间插入休止。');
      fragmentTail=split;
      if (extent > localBarLength + EPSILON)
        warnings.add(
          `${part.name} 第 ${attrs(measure)['@_number'] || '?'} 小节记有 ${roundBeat(extent)} 拍，超过拍号规定的 ${localBarLength} 拍；保留全部音符及原时值，超长音符允许跨入下一小节，后续小节仍按拍号对齐。请对照原谱校正。`,
        );
      // A malformed OMR measure must not shift every later event in this part.
      // Its overhang remains audible, including beyond the last nominal bar.
      maxEnd = Math.max(maxEnd, measureStart + extent);
      measureStart += pickup || split ? extent : localBarLength;
      maxEnd = Math.max(maxEnd, measureStart);
    }
    if (pendingGraces.size) orphanGrace();
    for (const opened of openPedals.values())
      if (measureStart > opened + EPSILON) (part.pedals ??= []).push({ start: opened, end: roundBeat(measureStart) });
    part.symbols?.sort((a, b) => a.beat - b.beat);
    for (const endpoints of slurEndpoints.values()) {
      endpoints.sort((a, b) => a.note.start - b.note.start || (a.type === 'stop' ? -1 : 1));
      let start: NoteEvent | undefined;
      for (const endpoint of endpoints) {
        if (endpoint.type === 'start') start = endpoint.note;
        else if (start && endpoint.note.start > start.start + EPSILON) {
          start.slurTo = endpoint.note.id;
          start = undefined;
        }
      }
    }
    part.notes.sort((a, b) => a.start - b.start || (b.midi ?? -1) - (a.midi ?? -1));
    if (part.role !== 'percussion' && part.clef === 'bass') part.role = 'bass';
    project.parts.push(part);
  }
  if (!project.parts.length) throw new Error('MusicXML 没有可读取的声部。');
  project.measures = Math.max(1, Math.ceil((maxEnd - EPSILON) / beatsPerBar(project)));
  project.chords.sort((a, b) => a.start - b.start);
  project.chords.forEach((chord, index) => {
    chord.duration = Math.max(
      1 / DIVISIONS,
      (project.chords[index + 1]?.start ?? project.measures * beatsPerBar(project)) - chord.start,
    );
  });
  if (project.chords.some((chord) => chord.symbol === 'N.C.')) {
    project.chords = project.chords.filter((chord) => chord.symbol !== 'N.C.');
    project.source.analysis = { transforms: ['保留 MusicXML 中的 N.C. 无和弦区间。'], quality: { 'harmony.preserveGaps': true } };
  }
  // Keep the source's line and page starts so the edited score reads like the original page.
  const within = (bars: number[]) => [...new Set(bars)].filter((bar) => bar >= 2 && bar <= project.measures).sort((a, b) => a - b);
  if (sourceSystems.length || sourcePages.length)
    project.layout = {
      systemBreaks: within(sourceSystems),
      pageBreaks: within(sourcePages),
      repeat: { clef: 'every', key: 'every', labels: 'every' },
    };
  project.source.warnings = [...warnings];
  assertValid(project);
  return project;
}

export function transposeChordSymbol(symbol: string, semitones: number): string {
  if (semitones % 12 === 0) return symbol;
  // A chord root need not be a supported major key. G# and B# are legal roots.
  return symbol.replace(
    /(^|\/)([A-G])([#b♯♭]{0,2})/g,
    (_match, prefix: string, step: string, accidental: string) => {
      const alter = [...accidental].reduce((n, sign) => n + ('#♯'.includes(sign) ? 1 : -1), 0);
      const pitch = SHARP_NAMES.indexOf(step) + alter + semitones;
      const names = semitones < 0 || alter < 0 || (!alter && step === 'F') ? FLAT_NAMES : SHARP_NAMES;
      return prefix + names[((pitch % 12) + 12) % 12];
    },
  );
}

function encodeMidiText(text: string): string {
  return Array.from(new TextEncoder().encode(cleanText(text)))
    .map((byte) => String.fromCharCode(byte))
    .join('');
}

function decodeMidiText(text: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(
      Uint8Array.from(text, (char) => char.charCodeAt(0)),
    );
  } catch {
    return text;
  }
}

export function toMidi(project: ScoreProject, partIds?: string[]): Uint8Array {
  assertValid(project);
  project = writtenGroove(project);
  const parts = project.parts.filter((part) => !partIds || partIds.includes(part.id));
  if (!parts.length) throw new Error('请至少选择一个声部。');
  if (parts.filter((part) => part.role !== 'percussion').length > 15)
    throw new Error('标准 MIDI 最多支持 15 个独立有音乐器声道；请分批导出。');
  if (parts.filter((part) => part.role === 'percussion').length > 1)
    throw new Error(
      '标准 GM MIDI 的打击乐共用第 10 通道，多个独立鼓轨可能互相切断同音。请单独导出打击声部，或用 MusicXML 保留完整分轨。',
    );
  const midi = new Midi();
  midi.name = encodeMidiText(project.title);
  midi.header.setTempo(project.tempo);
  midi.header.timeSignatures = [{ ticks: 0, timeSignature: project.timeSignature }];
  const key = normalizeKey(project.key);
  midi.header.meta.push({ ticks: 0, type: 'text', text: encodeMidiText(`Coro | ${project.composer}`) });
  midi.header.update();
  let channel = 0;
  // SMF has no spoken-note primitive. A quiet, short side-stick cue is
  // preferable to playing an uncertain note on a singer's melodic channel.
  // Keep its gain independent of VP and avoid re-striking an existing drum.
  const kitKeys = new Set(parts.filter(part => part.role === 'percussion').flatMap(p => p.notes.map(n => n.midi)));
  const cue = [37, 75, 76, 77, 69, 70].find(key => !kitKeys.has(key));
  const speech = new Map<number, number>();
  parts.forEach((part) => {
    const track = midi.addTrack();
    track.name = encodeMidiText(part.name);
    if (part.role === 'percussion') track.channel = 9;
    else {
      if (channel === 9) channel++;
      track.channel = channel++;
    }
    track.instrument.number = part.program;
    track.addCC({ number: 7, ticks: 0, value: part.volume });
    track.addCC({ number: 10, ticks: 0, value: ((part.pan ?? 0) + 1) / 2 });
    track.endOfTrackTicks = Math.round(project.measures * beatsPerBar(project) * midi.header.ppq);
    midiPerformanceNotes(part, project.tempo, project.measures * beatsPerBar(project), project.key)
      .filter((note) => note.midi !== null && note.velocity > 0)
      .forEach((note) => {
        if (note.vocalDelivery === 'spoken') {
          const tick = Math.round(note.start * midi.header.ppq);
          speech.set(tick, Math.max(speech.get(tick) ?? 0, note.velocity * part.volume * .55));
          return;
        }
        track.addNote({
          midi: note.midi!,
          ticks: Math.round(note.start * midi.header.ppq),
          durationTicks: Math.max(1, Math.round(note.duration * noteGateRatio(note) * midi.header.ppq)),
          velocity: Math.min(1, (note.dynamic ? notePlaybackLevel(note) : note.velocity) * noteAttackAccent(note)),
        });
      });
  });
  if (speech.size) {
    if (cue === undefined) throw Error('鼓轨已占用念白提示音，请分部导出 MIDI 或使用 MusicXML。');
    const track = midi.addTrack();
    track.channel = 9;
    track.name = encodeMidiText('念白节奏');
    const steps = [...speech.keys()].sort((a,b) => a-b);
    steps.forEach((ticks, i) => track.addNote({ midi: cue, ticks, velocity: speech.get(ticks)!,
      durationTicks: Math.min(Math.round(midi.header.ppq / 12), (steps[i+1] ?? Infinity) - ticks) }));
  }
  // @tonejs/midi 2.0.28 adds rather than subtracts 7 when encoding fifths.
  // Write the standard SMF key event ourselves; minor keys use relative-major fifths.
  const raw = parseMidi(midi.toArray());
  raw.tracks[0].unshift({
    deltaTime: 0,
    meta: true,
    type: 'keySignature',
    key: FIFTHS[key],
    scale: key.endsWith('m') ? 1 : 0,
  });
  return new Uint8Array(writeMidi(raw));
}

export function fromMidi(bytes: ArrayBuffer, options: { restoreNotation?: boolean } = {}): ScoreProject {
  if (bytes.byteLength > 20_000_000) throw new Error('MIDI 文件超过 20 MB 的安全上限。');
  if (new TextDecoder().decode(new Uint8Array(bytes, 0, Math.min(4, bytes.byteLength))) !== 'MThd')
    throw new Error('文件不是有效的标准 MIDI。');
  let midi: MidiType;
  try {
    midi = new Midi(bytes);
  } catch {
    throw new Error('无法解析 MIDI 文件；文件可能损坏。');
  }
  const project = projectShell('midi', decodeMidiText(midi.name) || '导入的 MIDI');
  project.source.engine = 'Standard MIDI / GM program metadata';
  project.tempo = midi.header.tempos[0]?.bpm ?? 100;
  const meter = midi.header.timeSignatures[0]?.timeSignature;
  if (meter) project.timeSignature = [meter[0], meter[1]];
  const raw = parseMidi(new Uint8Array(bytes));
  const key = raw.tracks.flat().find((event) => event.type === 'keySignature');
  if (key?.type === 'keySignature') project.key = keyFromFifths(key.key, key.scale === 1);
  if (midi.header.tempos.length > 1)
    project.source.warnings.push('MIDI 包含速度变化；音符节拍位置保留，播放器使用第一个速度。');
  if (midi.header.timeSignatures.length > 1)
    project.source.warnings.push('MIDI 包含拍号变化；工作台按第一个拍号重新分小节。');
  if (midi.header.keySignatures.length > 1)
    project.source.warnings.push('MIDI 包含调号变化；音高保留，谱面统一使用第一个调号。');
  if (midi.tracks.some((track) => track.pitchBends.length))
    project.source.warnings.push('MIDI 弯音暂未导入；请核对滑音和微分音。');
  if (midi.tracks.some((track) => track.controlChanges[64]?.length))
    project.source.warnings.push('延音踏板暂未展开；保留的是 MIDI 按键时长。');
  project.parts = midi.tracks
    .filter((track) => track.notes.length > 0)
    .map((track, index) => {
      const pitches = track.notes.map((note) => note.midi).sort((a, b) => a - b);
      const bass = track.instrument.family === 'bass' || pitches[Math.floor(pitches.length / 2)] < 53;
      return {
        id: newId('part'),
        name: decodeMidiText(track.name) || track.instrument.name || `声部 ${index + 1}`,
        shortName: `P${index + 1}`,
        instrument: track.instrument.name.replace(/ /g, '_'),
        role: track.instrument.percussion ? 'percussion' : bass ? 'bass' : 'instrument',
        clef: track.instrument.percussion ? 'percussion' : bass ? 'bass' : 'treble',
        program: track.instrument.number,
        color: PALETTE[index % PALETTE.length],
        muted: false,
        solo: false,
        volume: track.controlChanges[7]?.[0]?.value ?? 0.8,
        pan: (track.controlChanges[10]?.[0]?.value ?? 0.5) * 2 - 1,
        notes: track.notes.map((note) => ({
          id: newId('note'),
          midi: note.midi,
          start: note.ticks / midi.header.ppq,
          duration: Math.max(1 / midi.header.ppq, note.durationTicks / midi.header.ppq),
          velocity: note.velocity,
          origin: 'manual' as const,
        })),
      };
    });
  if (!project.parts.length) throw new Error('MIDI 中没有可读取的音符。');
  const end = Math.max(
    midi.durationTicks / midi.header.ppq,
    ...project.parts.flatMap((part) => part.notes.map((note) => note.start + note.duration)),
  );
  project.measures = Math.max(1, Math.ceil((end - EPSILON) / beatsPerBar(project)));
  if (options.restoreNotation !== false) normalizeMidiNotation(project);
  assertValid(project);
  return project;
}
