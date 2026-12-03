import { lookupSymbol, validStaffSymbol, type SymbolTool } from './symbolTools';
import type { ScoreProject, StaffSymbol } from './types';
import { changeMeter } from './measures';
import { setChordAt } from './chordSymbols';

export const isSpanSymbol = (tool: SymbolTool) =>
  tool.icon.kind === 'line' && !['pedal-start', 'pedal-end', 'pedal-change'].includes(tool.id);
export interface SymbolTarget {
  partId: string;
  staffNumber: number;
  beat: number;
  noteId?: string;
}
const sameBeat = (a: number, b: number) => Math.abs(a - b) < 1e-5;

export function placeStaffSymbol(
  project: ScoreProject,
  tool: SymbolTool,
  at: SymbolTarget,
  options: { endBeat?: number; text?: string; frets?: number[] } = {},
): ScoreProject {
  const part = project.parts.find((p) => p.id === at.partId);
  if (!part) throw new Error('找不到所选谱表。');
  const total = (project.measures * project.timeSignature[0] * 4) / project.timeSignature[1];
  if (
    !Number.isFinite(at.beat) ||
    !Number.isInteger(at.staffNumber) ||
    at.staffNumber < 1 ||
    at.beat < 0 ||
    at.beat >= total ||
    (options.endBeat !== undefined && options.endBeat > total)
  )
    throw new Error('请在乐谱范围内放置记号。');
  if (tool.group === 'time-signatures') {
    const value = tool.notation;
    const display =
      value === 'C' ? 'common' : value === '¢' ? 'cut' : value === 'none' ? 'hidden' : undefined;
    const meter =
      value === 'none'
        ? project.timeSignature
        : ((value === 'C' ? [4, 4] : value === '¢' ? [2, 2] : value.split('/').map(Number)) as [
            number,
            number,
          ]);
    return { ...changeMeter(project, meter), meterDisplay: display, updatedAt: new Date().toISOString() };
  }
  if (tool.id === 'lyrics') {
    if (!at.noteId || !part.notes.some((n) => n.id === at.noteId && n.midi !== null))
      throw new Error('请点击要填词的音符。');
    return {
      ...project,
      updatedAt: new Date().toISOString(),
      parts: project.parts.map((p) =>
        p !== part
          ? p
          : {
              ...p,
              notes: p.notes.map((n) =>
                n.id === at.noteId ? { ...n, lyric: options.text?.trim() || undefined } : n,
              ),
            },
      ),
    };
  }
  if (isSpanSymbol(tool) && !(options.endBeat !== undefined && options.endBeat > at.beat))
    throw new Error('请选择同一谱表上较晚的结束拍。');
  const fretboard = tool.group === 'fretboards';
  const mark: StaffSymbol = { tool: tool.id, staff: at.staffNumber, beat: at.beat, ...options };
  if (tool.icon.kind === 'fretboard') mark.frets = [...tool.icon.frets];
  if (!validStaffSymbol(mark)) throw new Error('记号的拍位、文字或指法无效。');
  const group = tool.group;
  const existing = part.symbols ?? [];
  if (group === 'clefs' || group === 'key-signatures') {
    const length = (project.timeSignature[0] * 4) / project.timeSignature[1];
    mark.beat = Math.floor(at.beat / length) * length;
  }
  const newMarks = existing.filter(
    (m) =>
      !(
        m.staff === mark.staff &&
        sameBeat(m.beat, mark.beat) &&
        (m.tool === mark.tool ||
          (['clefs', 'key-signatures', 'fretboards'].includes(group) &&
            lookupSymbol(m.tool)?.group === group) ||
          (m.tool.startsWith('dynamic-') && tool.id.startsWith('dynamic-')))
      ),
  );
  if (mark.text !== '' || tool.id !== 'text') newMarks.push(mark);
  const next = fretboard ? setChordAt(project, at.beat, options.text ?? tool.notation).project : project;
  return {
    ...next,
    updatedAt: new Date().toISOString(),
    parts: next.parts.map((p) =>
      p.id !== part.id
        ? p
        : {
            ...p,
            symbols: newMarks.sort((a, b) => a.beat - b.beat),
            notes: tool.id.startsWith('dynamic-')
              ? p.notes.map((n) =>
                  n.dynamic && (n.staff ?? 1) === mark.staff && sameBeat(n.start, mark.beat)
                    ? { ...n, dynamic: undefined }
                    : n,
                )
              : p.notes,
          },
    ),
  };
}

export { symbolPerformance, symbolPedalSpans } from './symbolPerformance';

export { lookupSymbol, signatureAt, validStaffSymbol } from './symbolTools';
