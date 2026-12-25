import { lookupSymbol } from './symbolTools';
import { musicXmlKind, withoutSlashBass } from './chordSymbols';
import type { NoteEvent, ScorePart, StaffSymbol } from './types';

export const NATIVE_SYMBOL_ID = 'coro-symbol-';
export const NATIVE_SYMBOL_DATA = 'coro-staff-symbol-v1:';

const xml = (value: string | number) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

export function readNativeStaffSymbol(text: string): StaffSymbol | undefined {
  if (!text.startsWith(NATIVE_SYMBOL_DATA) || text.length > 4000) return;
  try {
    const m = JSON.parse(text.slice(NATIVE_SYMBOL_DATA.length)) as StaffSymbol;
    if (!m || !lookupSymbol(m.tool) || !Number.isInteger(m.staff) || m.staff < 1 || m.staff > 16
      || !Number.isFinite(m.beat) || m.beat < 0
      || (m.endBeat !== undefined && (!Number.isFinite(m.endBeat) || m.endBeat <= m.beat))
      || (m.text !== undefined && (typeof m.text !== 'string' || m.text.length > 240))
      || (m.frets !== undefined && (!Array.isArray(m.frets) || m.frets.length !== 6
        || m.frets.some(n => !Number.isInteger(n) || n < -1 || n > 24)))) return;
    return { tool: m.tool, staff: m.staff, beat: m.beat,
      ...(m.endBeat !== undefined ? { endBeat: m.endBeat } : {}),
      ...(m.text !== undefined ? { text: m.text } : {}), ...(m.frets ? { frets: [...m.frets] } : {}) };
  } catch { return; }
}

export function symbolOctaveOffset(part: ScorePart, note: NoteEvent): number {
  let offset = 0;
  for (const mark of part.symbols ?? [])
    if (mark.tool.startsWith('octave-') && mark.staff === (note.staff ?? 1)
      && mark.beat <= note.start + 1e-6 && mark.endBeat !== undefined && note.start < mark.endBeat - 1e-6)
      offset = (mark.tool.includes('15') ? 24 : 12) * (mark.tool.endsWith('b') ? -1 : 1);
  return offset;
}

/** Standard directions remain usable by other readers. Hidden other-direction
 * data preserves the exact selected tool and editable endpoints on a Coro round trip. */
export function staffSymbolXmlEvents(part: ScorePart, divisions: number, barLength: number, total: number): Map<number, string> {
  const events: Array<{ beat: number; body: string }> = [];
  const add = (beat: number, type: string, id: string, staff: number, placement = 'above') => {
    const bar = Math.min(Math.floor((beat + 1e-6) / barLength), Math.round(total / barLength) - 1);
    const offset = Math.round((beat - bar * barLength) * divisions);
    events.push({ beat, body: `<direction id="${id}" placement="${placement}">${type}<offset>${offset}</offset><staff>${staff}</staff></direction>` });
  };
  const type = (body: string) => `<direction-type>${body}</direction-type>`;
  for (const [index, mark] of (part.symbols ?? []).entries()) {
    const tool = lookupSymbol(mark.tool);
    if (!tool) continue;
    const id = `${NATIVE_SYMBOL_ID}${part.id}-${index}`;
    const label = mark.text ?? tool.notation;
    add(mark.beat, type(`<other-direction print-object="no">${xml(NATIVE_SYMBOL_DATA + JSON.stringify(mark))}</other-direction>`), `${id}-data`, mark.staff);
    let start = '';
    let stop = '';
    let placement = 'above';
    const number = index % 16 + 1;
    if (mark.tool.startsWith('dynamic-')) {
      const name = mark.tool.slice(8);
      start = `<dynamics>${name === 'rf' ? '<other-dynamics>rf</other-dynamics>' : `<${name}/>`}</dynamics>`;
      placement = 'below';
    } else if (mark.tool === 'crescendo' || mark.tool === 'diminuendo') {
      start = `<wedge type="${mark.tool}" number="${number}"/>`;
      stop = `<wedge type="stop" number="${number}"/>`;
      placement = 'below';
    } else if (mark.tool.startsWith('octave-')) {
      const size = mark.tool.includes('15') ? 15 : 8;
      start = `<octave-shift type="${mark.tool.endsWith('b') ? 'up' : 'down'}" size="${size}" number="${number}"/>`;
      stop = `<octave-shift type="stop" size="${size}" number="${number}"/>`;
    } else if (mark.tool.startsWith('pedal-')) {
      const action = mark.tool === 'pedal-end' ? 'stop' : mark.tool === 'pedal-change' ? 'change' : 'start';
      const line = mark.tool === 'pedal-bracket' ? 'yes' : 'no';
      start = `<pedal type="${action}" line="${line}" sign="${line === 'yes' ? 'no' : 'yes'}" number="1"/>`;
      if (mark.endBeat !== undefined) stop = `<pedal type="stop" line="${line}" number="1"/>`;
      placement = 'below';
    } else if (tool.group === 'clefs' || tool.group === 'key-signatures') {
      const local = mark.beat - Math.floor((mark.beat + 1e-6) / barLength) * barLength;
      const ticks = Math.max(0, Math.round(local * divisions));
      let signature = '';
      if (tool.icon.kind === 'key') signature = `<key id="${id}-signature" number="${mark.staff}"><fifths>${tool.icon.fifths}</fifths><mode>major</mode></key>`;
      if (tool.icon.kind === 'clef') {
        const shape = tool.icon.shape;
        const [sign, line] = shape === 'bass' ? ['F', 4] : shape === 'alto' ? ['C', 3] : shape === 'tenor' ? ['C', 4]
          : shape === 'percussion' ? ['percussion', 0] : shape === 'tab' ? ['TAB', 5] : ['G', 2];
        signature = `<clef id="${id}-signature" number="${mark.staff}"><sign>${sign}</sign>${line ? `<line>${line}</line>` : ''}${shape === 'treble8' ? '<clef-octave-change>-1</clef-octave-change>' : ''}</clef>`;
      }
      events.push({ beat: mark.beat, body: `${ticks ? `<forward><duration>${ticks}</duration></forward>` : ''}<attributes>${signature}</attributes>${ticks ? `<backup><duration>${ticks}</duration></backup>` : ''}` });
    } else if (tool.group === 'fretboards' && (mark.frets || tool.icon.kind === 'fretboard')) {
      const frets = mark.frets ?? (tool.icon.kind === 'fretboard' ? [...tool.icon.frets] : []);
      const chord = label.match(/^([A-G])([#b♯♭]?)(.*)$/);
      const root = chord?.[1] ?? 'C';
      const alter = ['#', '♯'].includes(chord?.[2] ?? '') ? 1 : ['b', '♭'].includes(chord?.[2] ?? '') ? -1 : 0;
      const suffix = withoutSlashBass(chord?.[3] ?? '');
      const bass = label.match(/\/([A-G])([#b♯♭]?)$/);
      const bassAlter = ['#', '♯'].includes(bass?.[2] ?? '') ? 1 : ['b', '♭'].includes(bass?.[2] ?? '') ? -1 : 0;
      const bassXml = bass ? `<bass><bass-step>${bass[1]}</bass-step>${bassAlter ? `<bass-alter>${bassAlter}</bass-alter>` : ''}</bass>` : '';
      const frame = `<frame unplayed="x"><frame-strings>6</frame-strings><frame-frets>${Math.max(4, Math.max(...frets))}</frame-frets>${frets.map((fret, string) => fret < 0 ? '' : `<frame-note><string>${6 - string}</string><fret>${fret}</fret></frame-note>`).join('')}</frame>`;
      const bar = Math.floor((mark.beat + 1e-6) / barLength);
      events.push({ beat: mark.beat, body: `<harmony id="${id}-frame"><root><root-step>${root}</root-step>${alter ? `<root-alter>${alter}</root-alter>` : ''}</root><kind text="${xml(suffix)}">${musicXmlKind(suffix)}</kind>${bassXml}${frame}<offset>${Math.round((mark.beat - bar * barLength) * divisions)}</offset><staff>${mark.staff}</staff></harmony>` });
    } else if (tool.group !== 'glissando' || !glissandoAnchors(part, mark)) {
      start = `<words>${xml(label)}</words>`;
      if (mark.endBeat !== undefined) {
        const wavy = mark.tool === 'guitar-vibrato';
        start += `</direction-type><direction-type>${wavy
          ? `<bracket type="start" line-end="none" line-type="wavy" number="${number}"/>`
          : `<dashes type="start" number="${number}"/>`}`;
        stop = wavy ? `<bracket type="stop" line-end="none" line-type="wavy" number="${number}"/>` : `<dashes type="stop" number="${number}"/>`;
      }
    }
    if (start) add(mark.beat, type(start), `${id}-start`, mark.staff, placement);
    if (stop && mark.endBeat !== undefined) add(mark.endBeat, type(stop), `${id}-stop`, mark.staff, placement);
  }
  const byBar = new Map<number, string>();
  for (const event of events.sort((a, b) => a.beat - b.beat)) {
    const bar = Math.min(Math.floor((event.beat + 1e-6) / barLength), Math.round(total / barLength) - 1);
    byBar.set(bar, (byBar.get(bar) ?? '') + event.body);
  }
  return byBar;
}

function glissandoAnchors(part: ScorePart, mark: StaffSymbol): [NoteEvent, NoteEvent] | undefined {
  if (mark.endBeat === undefined) return;
  const anchor = (beat: number) => part.notes.find(n => n.midi !== null && (n.staff ?? 1) === mark.staff && Math.abs(n.start - beat) < 1e-5);
  const from = anchor(mark.beat), to = anchor(mark.endBeat);
  return from && to ? [from, to] : undefined;
}

export function staffSymbolNoteNotations(part: ScorePart): Map<string, string> {
  const notations = new Map<string, string>();
  for (const [index, mark] of (part.symbols ?? []).entries()) {
    if (lookupSymbol(mark.tool)?.group !== 'glissando') continue;
    const anchors = glissandoAnchors(part, mark);
    if (!anchors) continue;
    const tag = mark.tool === 'portamento' ? 'slide' : 'glissando';
    for (const [endpoint, note] of anchors.entries()) {
      const body = `<${tag} id="${NATIVE_SYMBOL_ID}${part.id}-${index}-${endpoint}" type="${endpoint ? 'stop' : 'start'}" number="${index % 16 + 1}" line-type="${mark.tool.endsWith('wavy') ? 'wavy' : 'solid'}">${endpoint ? '' : xml(mark.text ?? lookupSymbol(mark.tool)!.notation)}</${tag}>`;
      notations.set(note.id, (notations.get(note.id) ?? '') + body);
    }
  }
  return notations;
}
