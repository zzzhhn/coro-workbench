import type { TuneObject } from 'abcjs';
import type { AbcRenderResult, Clef, NoteEvent, ScorePart, ScoreProject } from './types';
import { repeatsOn } from './layout';
import { NOTE_ARTICULATIONS, NOTE_ORNAMENTS } from './noteMarks';

export interface EngravingGroup {
  start: number;
  duration: number;
  notes: NoteEvent[];
}

export interface EngravingVoice {
  id: string;
  sourceVoice?: string;
  groups: EngravingGroup[];
  stem?: 'up' | 'down';
}

export interface EngravingStaff {
  part: ScorePart;
  number: number;
  clef: Clef;
  name: string;
  shortName: string;
  voices: EngravingVoice[];
  automatic: boolean;
  auxiliary: boolean;
}

export interface EngravingPlan {
  staves: EngravingStaff[];
  warnings: string[];
  dense: boolean;
}

export function getNotationStaffs(part: ScorePart): NonNullable<ScorePart['staves']> {
  if (part.staves?.length)
    return part.staves.map((staff) => ({ ...staff })).sort((a, b) => a.number - b.number);
  const numbers = [...new Set([1, ...part.notes.map((note) => note.staff ?? 1), ...(part.symbols ?? []).map(m => m.staff)])].sort((a, b) => a - b);
  return numbers.map((number) => ({ number, clef: number === 1 ? part.clef : 'bass' }));
}

const EPSILON = 0.00001;

export function groupNoteLanes(notes: NoteEvent[]): EngravingGroup[][] {
  const groups: EngravingGroup[] = [];
  for (const note of [...notes].sort(
    (a, b) => a.start - b.start || b.duration - a.duration || (b.midi ?? -1) - (a.midi ?? -1),
  )) {
    const previous = groups.at(-1);
    if (
      previous &&
      Math.abs(previous.start - note.start) < EPSILON &&
      Math.abs(previous.duration - note.duration) < EPSILON &&
      note.midi !== null &&
      previous.notes[0].midi !== null &&
      !previous.notes.some((other) => other.midi === note.midi)
    )
      previous.notes.push(note);
    else groups.push({ start: note.start, duration: note.duration, notes: [note] });
  }
  return packNoteGroups(groups);
}

function packNoteGroups(groups: EngravingGroup[]): EngravingGroup[][] {
  const lanes: EngravingGroup[][] = [];
  const ends: number[] = [];
  const preferred = new Map<string, number>();
  for (const group of groups) {
    let index = group.notes.map(note => preferred.get(note.id))
      .find((lane): lane is number => lane !== undefined && ends[lane] <= group.start + EPSILON) ?? -1;
    if (index < 0) index = ends.findIndex((end) => end <= group.start + EPSILON);
    if (index < 0) {
      index = lanes.length;
      lanes.push([]);
    }
    lanes[index].push(group);
    ends[index] = group.start + group.duration;
    for (const note of group.notes) {
      if (note.tieTo) preferred.set(note.tieTo, index);
      if (note.slurTo) preferred.set(note.slurTo, index);
    }
  }
  return lanes.length ? lanes : [[]];
}

function meanPitch(groups: EngravingGroup[]): number {
  const pitches = groups.flatMap(group => group.notes.map(note => note.midi ?? note.restMidi))
    .filter((pitch): pitch is number => pitch !== undefined);
  return pitches.reduce((sum, pitch) => sum + pitch, 0) / (pitches.length || 1);
}

export function createEngravingPlan(
  project: ScoreProject,
  partIds?: string[],
  beatWindow?: { start: number; end: number },
): EngravingPlan {
  const parts = project.parts.filter((part) => !partIds || partIds.includes(part.id));
  const staves: EngravingStaff[] = [];
  const warnings: string[] = [];
  let dense = false;
  const generatedLayering = project.source.kind === 'audio'
    && project.source.analysis?.quality?.decoderProfile === 'yourmt3';
  parts.forEach((part, partIndex) => {
    const pitches = part.notes.map(note => note.midi ?? note.restMidi).filter((pitch): pitch is number => pitch !== undefined);
    const low = Math.min(...pitches);
    const high = Math.max(...pitches);
    const laneCount = groupNoteLanes(part.notes).length;
    const keyboard =
      /piano|keyboard|harp|organ|钢琴|键盘|竖琴|管风琴/i.test(part.name + part.instrument) ||
      (part.program >= 0 && part.program <= 7 && part.role !== 'lead' && part.role !== 'bass');
    const inferredGrand =
      !part.staves?.length &&
      !part.notes.some((note) => note.staff !== undefined) &&
      part.clef !== 'percussion' &&
      part.role !== 'percussion' &&
      part.role !== 'lead' &&
      part.role !== 'bass' &&
      // A choir part can use a piano sample for rehearsal. That changes
      // the sound, not the singer's staff or the octave of a tenor clef.
      !(part.role === 'harmony' && (project.arrangement || part.clef === 'treble8')) &&
      low < 55 &&
      high >= 64 &&
      (keyboard || laneCount > 2);
    const definitions = part.staves?.length
      ? [...part.staves].sort((a, b) => a.number - b.number)
      : inferredGrand
        ? [
            { number: 1, clef: 'treble' as const },
            { number: 2, clef: 'bass' as const },
          ]
        : getNotationStaffs(part);
    if (inferredGrand) warnings.push(`${part.name}：仅阅谱自动分为高、低音谱表，全部原始音符与音高保留。`);
    // A declared keyboard grand staff already identifies the two hands.
    // Additional rhythmic lanes are voices on that staff, not another hand.
    const declaredGrand = keyboard && part.staves?.length === 2 && part.role !== 'percussion';
    let nextStaff = Math.max(...definitions.map((staff) => staff.number)) + 1;
    definitions.forEach((definition, staffIndex) => {
      const notes = part.notes.filter((note) =>
        inferredGrand
          ? ((note.midi ?? note.restMidi ?? 60) < 60 ? 2 : 1) === definition.number
          : (note.staff ?? definitions[0].number) === definition.number,
      );
      const sourceVoices = [...new Set(notes.map((note) => note.voice ?? ''))];
      const namedVoices = sourceVoices.some(Boolean);
      const rawLanes = groupNoteLanes(notes);
      // Generated replies can carry an explicit voice 1 from their source
      // while generated backing on the same singer's staff leaves it implicit.
      const sharedGeneratedVoice = project.arrangement && definitions.length === 1
        && (part.role === 'harmony' || part.role === 'bass')
        && sourceVoices.length === 2 && sourceVoices.includes('') && sourceVoices.includes('1')
        && notes.every((note) => note.origin === 'arranged')
        && rawLanes.length === 1 && rawLanes[0].every((group) => group.notes.length === 1);
      let voices: Array<{ groups: EngravingGroup[]; sourceVoice?: string }>;
      if (sharedGeneratedVoice) voices = [{ groups: rawLanes[0], sourceVoice: '1' }];
      else if (namedVoices) {
        voices = sourceVoices.flatMap((sourceVoice) => {
          const subset = notes.filter((note) => (note.voice ?? '') === sourceVoice);
          const lanes = groupNoteLanes(subset);
          return lanes.map((groups) => ({ groups, sourceVoice: sourceVoice || undefined }));
        });
      } else voices = rawLanes.map((groups) => ({ groups }));
      // Keep independent rhythms independent. Synchronizing all on/off
      // boundaries turns one held note into dozens of tied fragments.
      if (voices.length > 2) {
        dense = true;
        warnings.push(
          `${part.name}：独立节奏分层记谱，长音不随其他声部反复切分；未删除、缩短或移调任何音符。`,
        );
      }
      // The generated layer IDs separate runs from holds across the whole
      // track. Reuse a reading lane when those groups do not overlap inside
      // the current window, keeping the original written staff and note IDs.
      if (beatWindow && generatedLayering && !keyboard && voices.length > 2
          && sourceVoices.every((voice) => /^(held|run|low)-\d+$/.test(voice))) {
        const groups = voices.flatMap((voice) => voice.groups)
          .filter((group) => group.start < beatWindow.end - EPSILON
            && group.start + group.duration > beatWindow.start + EPSILON)
          .sort((a, b) => a.start - b.start || b.duration - a.duration);
        voices = packNoteGroups(groups).map((groups) => ({ groups }));
      }
      const voicesPerStaff = declaredGrand ? voices.length : 2;
      for (let offset = 0; offset < voices.length; offset += voicesPerStaff) {
        const number = offset ? nextStaff++ : definition.number;
        const selected = voices
          .slice(offset, offset + voicesPerStaff)
          .sort((a, b) => meanPitch(b.groups) - meanPitch(a.groups));
        const extra = offset > 0;
        if (extra) warnings.push(`${part.name}：独立同音或原谱声部较多，增加辅助谱表保留全部声部。`);
        const suffix = extra
          ? ` · ${number}`
          : definitions.length > 1
            ? staffIndex === 0
              ? (keyboard ? ' · RH' : ' · 高音部')
              : (keyboard ? ' · LH' : ' · 低音部')
            : '';
        staves.push({
          part,
          number,
          clef: definition.clef,
          name: part.name + suffix,
          shortName:
            part.shortName +
            (extra ? ` ${number}` : definitions.length > 1 ? (keyboard ? (staffIndex === 0 ? ' RH' : ' LH') : (staffIndex === 0 ? ' 高音部' : ' 低音部')) : ''),
          automatic: inferredGrand || extra,
          auxiliary: extra,
          voices: selected.map((voice, index) => ({
            ...voice,
            id:
              definitions.length === 1 && !extra
                ? `P${partIndex + 1}V${index + 1}`
                : `P${partIndex + 1}S${number}V${index + 1}`,
            ...(selected.length > 1 && index === 0 ? { stem: 'up' as const }
              : selected.length > 1 && index === selected.length - 1 ? { stem: 'down' as const } : {}),
          })),
        });
      }
    });
  });
  return { staves, warnings: [...new Set(warnings)], dense };
}

// abcjs 6.7.2 matches partial chord ties by array position rather than pitch.
// The canonical event IDs identify the actual continuation before engraving.
/**
 * Apply the layout's repeat rules to later systems: drop the clef (abcjs type
 * 'none'), the key signature (no accidentals drawn) and the staff names where the
 * rule says they are not repeated. Musical content is untouched; a real clef or
 * key change inside the music is still drawn because it is a separate element.
 */
function applyRepeatRules(tune: TuneObject, result: AbcRenderResult): void {
  const rules = result.repeat;
  if (!rules) return;
  const pageStarts = result.pageStarts ?? [0];
  let system = -1;
  for (const line of tune.lines) {
    if (!line.staff) continue;
    system++;
    for (const staff of line.staff as Array<Record<string, unknown>>) {
      if (!repeatsOn(rules.clef, system, pageStarts) && staff.clef && (staff.clef as { type: string }).type !== 'perc')
        staff.clef = { ...(staff.clef as object), type: 'none' };
      if (!repeatsOn(rules.key, system, pageStarts) && staff.key)
        staff.key = { ...(staff.key as object), accidentals: [] };
      if (!repeatsOn(rules.labels, system, pageStarts)) delete staff.title;
    }
  }
}

type StaffMap = NonNullable<AbcRenderResult['staffMap']>;
const visibleStaves = new WeakMap<TuneObject, Map<number, StaffMap>>();

// ABC voice indices restart on each line, including after a staff is removed.
export function systemStaffMap(tune: TuneObject | null | undefined, result: AbcRenderResult, index: number): StaffMap {
  return (tune && visibleStaves.get(tune)?.get(index)) ?? result.staffMap ?? [];
}

export function prepareEngravingTune(tune: TuneObject, result: AbcRenderResult, hideEmptyParts = false): TuneObject {
  applyRepeatRules(tune, result);
  if (!result.noteSegments) return tune;
  const maps = new Map<number, StaffMap>();
  visibleStaves.set(tune, maps);
  let system = -1;
  for (const line of tune.lines) {
    if (!line.staff) continue;
    system++;
    if (line.staff.length !== result.staffLayout?.length) continue;
    type Staff = NonNullable<typeof line.staff>[number] & { barNumber?: number; brace?: 'start' | 'continue' | 'end'; bracket?: 'start' | 'continue' | 'end' };
    const original = line.staff as Staff[];
    const rows = original.map((staff, index) => ({
      staff, index, layout: result.staffLayout![index],
      sounding: staff.voices?.some(voice => voice.some(event =>
        event.el_type === 'note' && 'pitches' in event && Boolean(event.pitches?.length))),
    }));
    // Tied continuations have heads too. Keep both hands of a sounding piano
    // together, and retain a timing staff even through a full ensemble rest.
    const active = new Set(rows.filter(row => row.sounding).map(row => row.layout.partId));
    if (!active.size && rows.length) active.add(rows[0].layout.partId);
    const kept = rows.filter(({ layout, sounding }) =>
      (!layout.auxiliary || sounding) && (!hideEmptyParts || active.has(layout.partId)));
    if (!kept.length || kept.length === original.length) continue;
    const map = kept.map(row => result.staffMap?.[row.index]).filter(item => item !== undefined);
    if (kept[0].index !== 0) {
      const top = kept[0].staff;
      if (original[0].barNumber !== undefined) top.barNumber = original[0].barNumber;
      const bars = original[0].voices?.[0]?.filter(item => item.el_type === 'bar') ?? [];
      top.voices?.[0]?.filter(item => item.el_type === 'bar').forEach((bar, i) => {
        if (bars[i]?.barNumber !== undefined) bar.barNumber = bars[i].barNumber;
      });
      // Harmony is score-wide even when the original top part is resting.
      const harmony = result.harmonyVoiceId;
      const lane = harmony ? result.staffMap?.[0].voiceIds.indexOf(harmony) ?? -1 : -1;
      if (harmony && map[0] && top.voices && original[0].voices?.[lane]) {
        top.voices.push(original[0].voices[lane]);
        map[0] = { ...map[0], voiceIds: [...map[0].voiceIds, harmony] };
      }
    }
    maps.set(system, map);
    const bracketed = original.some(staff => staff.bracket);
    kept.forEach(({ staff, layout }, index) => {
      delete staff.brace;
      delete staff.bracket;
      const peers = kept.filter(item => item.layout.partId === layout.partId);
      if (peers.length > 1) staff.brace = peers[0].staff === staff ? 'start' : peers.at(-1)!.staff === staff ? 'end' : 'continue';
      if (bracketed && kept.length > 1) staff.bracket = index === 0 ? 'start' : index === kept.length - 1 ? 'end' : 'continue';
    });
    line.staff = kept.map(item => item.staff);
  }
  type Pitch = { startTie?: object; endTie?: boolean; pitch: number; midipitch?: number; coroNoteId?: string;
    startSlur?: Array<{ label: number }>; endSlur?: number[] };
  type Event = { el_type: string; startChar?: number; pitches?: Pitch[]; duration?: number; decoration?: string[];
    gracenotes?: Array<{duration: number; endBeam?: boolean; startSlur?: Array<{label:number}>}>;
    rest?: { type: string }; startTriplet?: number; endTriplet?: boolean; tripletMultiplier?: number; tripletR?: number };
  const occurrences = new Map<string, Array<{ pitch: Pitch; start: number; end: number }>>();
  const hasExplicitSlurs = result.connections?.some(connection => connection.kind === 'slur');
  let nextGraceSlur = 10001 + (result.connections?.length ?? 0);
  for (const line of tune.lines)
    for (const staff of line.staff ?? [])
      for (const voice of staff.voices ?? [])
        for (const candidate of voice ?? []) {
          const event = candidate as Event;
          // abcjs only supplies heads/flags through 128th notes. Measured
          // polyphonic boundaries can be finer. Use a supported head with an
          // explicit single-event tuplet ratio; the engraving spacing is
          // unchanged, as are canonical timing and the selectable note map.
          if (event.el_type === 'note' && event.duration && event.duration < 1 / 128
              && !event.startTriplet && !['invisible', 'spacer'].includes(event.rest?.type ?? '')) {
            const actual = event.duration;
            const ticks = Math.max(1, Math.round(actual * 4 * 960));
            const divisor = (a: number, b: number): number => b ? divisor(b, a % b) : a;
            event.duration = 1 / 128;
            event.startTriplet = 30 / divisor(30, ticks);
            event.tripletMultiplier = actual * 128;
            event.tripletR = 1;
            event.endTriplet = true;
          }
          if (event.startChar === undefined) continue;
          const segment = result.noteSegments[event.startChar];
          if (!segment) continue;
          if (event.gracenotes && event.gracenotes.length===segment.graceHeads?.length) {
            for (const [index,g] of event.gracenotes.entries()) {
              const written=segment.graceHeads[index];
              // abcjs halves grace durations again when deciding the number of beams.
              g.duration=2*written.duration;
              delete g.startSlur;
              if (index+1<event.gracenotes.length) delete g.endBeam;
            }
          }
          if (!event.pitches) continue;
          // abcjs parses the inverted turn but has no native glyph mapping;
          // reserve the ordinary turn's space and reflect its ink after layout.
          if (event.decoration?.includes('invertedturn'))
            event.decoration = event.decoration.map(mark => mark === 'invertedturn' ? 'turn' : mark);
          event.pitches.forEach((pitch, index) => {
            if (segment.midiPitches?.[index] !== undefined) pitch.midipitch = segment.midiPitches[index];
            delete pitch.startTie;
            delete pitch.endTie;
            if (hasExplicitSlurs) {
              delete pitch.startSlur;
              delete pitch.endSlur;
            }
            const noteId = segment.noteIds[index];
            if (!noteId) return;
            // abcjs reorders this array by staff position before drawing its heads.
            pitch.coroNoteId = noteId;
            const key = `${segment.partId}\0${noteId}`;
            if (!occurrences.has(key)) occurrences.set(key, []);
            occurrences
              .get(key)!
              .push({ pitch, start: segment.start, end: segment.start + segment.duration });
          });
          const hostPitch=event.pitches[segment.graceHostIndex??0];
          if (event.gracenotes && event.gracenotes.length === segment.graceHeads?.length && hostPitch) {
            segment.graceHeads?.forEach((head,index)=>{
              if (!head.slurToHost) return;
              const label=nextGraceSlur++;
              event.gracenotes![index].startSlur=[{label}];
              (hostPitch.endSlur ??= []).push(label);
            });
          }
        }
  for (const segments of occurrences.values()) {
    segments.sort((a, b) => a.start - b.start);
    segments.forEach((segment, index) => {
      if (index > 0 && Math.abs(segments[index - 1].end - segment.start) < EPSILON)
        segment.pitch.endTie = true;
      if (index < segments.length - 1 && Math.abs(segments[index + 1].start - segment.end) < EPSILON)
        segment.pitch.startTie = {};
    });
  }
  for (const [index, connection] of (result.connections ?? []).entries()) {
    const from = occurrences.get(`${connection.partId}\0${connection.fromId}`);
    const to = occurrences.get(`${connection.partId}\0${connection.toId}`);
    if (!from?.length || !to?.length) continue;
    if (connection.kind === 'tie') {
      const tail = from.at(-1)!;
      if (Math.abs(tail.end - to[0].start) < EPSILON) {
        tail.pitch.startTie = {};
        to[0].pitch.endTie = true;
      }
    } else {
      const label = 10001 + index;
      (from[0].pitch.startSlur ??= []).push({ label });
      (to[0].pitch.endSlur ??= []).push(label);
    }
  }
  return tune;
}

export interface EngravingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

function paintWrittenGraces(systems: SVGSVGElement[], tune: TuneObject, result: AbcRenderResult) {
  type Ink = { c?: string; scalex?: number; graphelem?: SVGGraphicsElement };
  const flags = { whole:0, half:0, quarter:0, eighth:1, '16th':2, '32nd':3, '64th':4, '128th':5 };
  const rendered = new Set(systems);
  for (const {absEl,svgEl} of tune.getSelectableArray()) {
    const start=absEl?.abcelem?.startChar;
    const written=start===undefined ? undefined : result.noteSegments?.[start]?.graceHeads;
    if (!written || !svgEl || !rendered.has(svgEl.ownerSVGElement!)) continue;
    const ink=((absEl as unknown as {children:Ink[]}).children??[]).filter(c=>c.graphelem && c.scalex!==undefined && c.scalex<.9);
    const heads=ink.filter(c=>c.c?.startsWith('noteheads.')).map(c=>c.graphelem!);
    if (heads.length!==written.length) continue;
    svgEl.querySelectorAll('[data-coro-grace-extra]').forEach(el=>el.remove());
    heads.forEach((head,i)=>{
      const spec=written[i];head.classList.add('coro-grace-head');head.dataset.graceType=spec.type;
      const box=head.getBBox();
      if (spec.dots) for (let dot=0;dot<spec.dots;dot++) {
        const circle=document.createElementNS('http://www.w3.org/2000/svg','circle');
        circle.setAttribute('cx',String(box.x+box.width+3+3*dot));circle.setAttribute('cy',String(box.y+box.height*.55));
        circle.setAttribute('r','1');circle.setAttribute('fill','currentColor');circle.setAttribute('data-coro-grace-extra','dot');
        circle.setAttribute('transform',head.getAttribute('transform')??'');svgEl.append(circle);
      }
    });
    // abcjs always draws one eighth flag on an isolated grace, regardless of its written value.
    const flag=heads.length===1 ? ink.find(c=>c.c==='flags.u8th')?.graphelem : undefined;
    if (!flag?.parentNode) continue;
    const count=flags[written[0].type];
    if (!count) {flag.remove();continue;}
    for (let i=1;i<count;i++) {
      const other=flag.cloneNode(true) as SVGGraphicsElement;
      other.setAttribute('transform',`translate(0 ${i*2.2}) ${flag.getAttribute('transform')??''}`);
      other.setAttribute('data-coro-grace-extra','flag');flag.parentNode.insertBefore(other,flag);
    }
  }
}

/** ABC decorations are laid out once for an entire chord. Place each
 * single-tone mark alongside the correct head without separating the voices. */
export function alignEngravingNoteMarks(
  systems: SVGSVGElement[],
  tune: TuneObject | null | undefined,
  result: AbcRenderResult,
): void {
  const rendered = new Set(systems);
  for (const item of tune?.getSelectableArray() ?? []) {
    const character = item.absEl?.abcelem?.startChar;
    const segment = character === undefined ? undefined : result.noteSegments?.[character];
    const glyph = item.svgEl;
    if (!segment?.marks?.length || !glyph || !rendered.has(glyph.ownerSVGElement!)) continue;
    const pitches = item.absEl.abcelem.pitches as Array<{ coroNoteId?: string }> | undefined;
    const heads = new Map<string, SVGGraphicsElement>();
    if (segment.noteIds.length > 1) pitches?.forEach((pitch, index) => {
      const head = glyph.querySelector<SVGGraphicsElement>(`.abcjs-notehead.abcjs-chord-pos-${index + 1}`);
      if (head && pitch.coroNoteId) heads.set(pitch.coroNoteId, head);
    });
    const positions = new Map<string, DOMRect>();
    for (const [id, head] of heads) positions.set(id, head.getBBox());
    const right = Math.max(0, ...[...positions.values()].map(box => box.x + box.width));
    const occupied: Array<{ top: number; bottom: number; right: number }> = [];
    const seen = new Map<string, number>();
    for (const { noteId, articulation, ornament } of segment.marks) {
      const marks = [
        ...(articulation ? [[articulation, NOTE_ARTICULATIONS[articulation].glyph] as const] : []),
        ...(ornament ? [[ornament, NOTE_ORNAMENTS[ornament].glyph] as const] : []),
      ];
      for (const [kind, name] of marks) {
        const index = seen.get(name) ?? 0;
        seen.set(name, index + 1);
        const mark = glyph.querySelectorAll<SVGGraphicsElement>(`[data-name="${name}"]`)[index];
        if (!mark || mark.dataset.coroNoteMark) continue;
        mark.dataset.coroNoteMark = kind;
        mark.dataset.coroNoteId = noteId;
        const position = positions.get(noteId);
        const inverted = kind === 'inverted-turn';
        if (!position && !inverted) continue;
        const box = mark.getBBox();
        let dx = 0;
        let dy = 0;
        if (position) {
          const top = position.y + (position.height - box.height) / 2;
          const bottom = top + box.height;
          const left = Math.max(right + 4, ...occupied
            .filter(other => other.bottom + 1 > top && other.top - 1 < bottom)
            .map(other => other.right + 3));
          dx = left - box.x;
          dy = top - box.y;
          occupied.push({ top, bottom, right: left + box.width });
        }
        if (inverted) dx += 2 * box.x + box.width;
        mark.setAttribute('transform', `translate(${dx} ${dy})${inverted ? ' scale(-1 1)' : ''}`);
      }
    }
  }
}

/** Opt-in reading correction: multi-voice staff names can sit above their staff
 * in abcjs 6.7.2. Match the rendered staff's line/voice identity, not note Y. */
export function alignEngravingStaffNames(systems: SVGSVGElement[]): number {
  const adjustments: Array<{ label: SVGTextElement; delta: number }> = [];
  for (const svg of systems) {
    for (const label of svg.querySelectorAll<SVGTextElement>('text.abcjs-voice-name')) {
      if (label.hasAttribute('transform')) continue;
      const classes = [...label.classList];
      const line = classes.find(name => /^abcjs-l\d+$/.test(name));
      const voice = classes.find(name => /^abcjs-v\d+$/.test(name));
      if (!line || !voice) continue;
      const staff = svg.querySelector<SVGGElement>(`g.abcjs-staff.${line}.${voice}`);
      if (!staff) continue;
      const staffBox = staff.getBBox(), labelBox = label.getBBox();
      const delta = staffBox.y + staffBox.height / 2 - labelBox.y - labelBox.height / 2;
      if (Number.isFinite(delta) && Math.abs(delta) > 1) adjustments.push({ label, delta });
    }
  }
  // Apply after all geometry reads so one label does not invalidate the next read.
  for (const { label, delta } of adjustments) label.setAttribute('transform', `translate(0 ${delta})`);
  return adjustments.length;
}

/** abcjs 6.7.2 moves every "ornament" above a beamed note clear of its beam.
 * The left-side arpeggio line is also classed as an ornament, so on an
 * up-stemmed beamed chord each wavy segment is pushed above the beam, away
 * from the chord. Re-stack the segments around the noteheads and draw the
 * arrow at the appropriate end for directional rolls. */
export function alignEngravingArpeggios(
  systems: SVGSVGElement[], tune?: TuneObject | null, result?: AbcRenderResult,
): number {
  if (tune && result?.hasGraceHeads) paintWrittenGraces(systems,tune,result);
  const directions = new Map<SVGElement, NonNullable<NoteEvent['arpeggioDirection']>>();
  if (result?.noteSegments) for (const { svgEl, absEl } of tune?.getSelectableArray() ?? []) {
    const start = absEl?.abcelem?.startChar;
    const direction = start === undefined ? undefined : result.noteSegments[start]?.arpeggioDirection;
    if (direction) directions.set(svgEl, direction);
  }
  let moved = 0;
  for (const svg of systems) {
    const segmentsByNote = new Map<SVGGElement, SVGPathElement[]>();
    for (const segment of svg.querySelectorAll<SVGPathElement>('path[data-name="scripts.arpeggio"]')) {
      const note = segment.closest<SVGGElement>('g.abcjs-note');
      if (!note) continue;
      const segments = segmentsByNote.get(note);
      if (segments) segments.push(segment);
      else segmentsByNote.set(note, [segment]);
    }
    const adjustments: Array<{ segment: SVGPathElement; delta?: number }> = [];
    const arrows: Array<{ note: SVGGElement; pathData: string; direction: 'up' | 'down' }> = [];
    for (const [note, segments] of segmentsByNote) {
      const heads = [...note.querySelectorAll<SVGGraphicsElement>('.abcjs-notehead:not(.coro-grace-head)')];
      if (!heads.length) continue;
      const headBoxes = heads.map(head => head.getBBox());
      const top = Math.min(...headBoxes.map(box => box.y));
      const bottom = Math.max(...headBoxes.map(box => box.y + box.height));
      const boxes = segments.map(segment => ({ segment, box: segment.getBBox() }))
        .sort((a, b) => b.box.y - a.box.y);
      const height = boxes[0].box.height;
      let lineTop = Math.min(...boxes.map(item => item.box.y));
      let lineBottom = Math.max(...boxes.map(item => item.box.y + item.box.height));
      const spansChord = lineTop <= top + height && lineBottom >= bottom - height
        && lineTop >= top - height * 2 && lineBottom <= bottom + height * 2;
      if (!spansChord) {
        // One segment per notehead height, with the stack starting below the lowest head.
        const headHeight = headBoxes[0].height;
        const needed = Math.max(1, Math.floor((bottom - top) / headHeight) + 1);
        lineBottom = bottom + headHeight / 2;
        lineTop = lineBottom - height - (Math.min(needed, boxes.length) - 1) * headHeight;
        boxes.forEach(({ segment, box }, index) => {
          const targetY = lineBottom - height - index * headHeight;
          adjustments.push({ segment, delta: index < needed ? targetY - box.y : undefined });
        });
        moved++;
      }
      const direction = directions.get(note);
      if (direction) {
        const box = boxes[0].box;
        const x = box.x + box.width / 2;
        const y = direction === 'up' ? lineTop + 0.5 : lineBottom - 0.5;
        const halfWidth = box.width * 0.8;
        const tip = y + (direction === 'up' ? -1 : 1) * height * 0.55;
        arrows.push({ note, pathData: `M ${x} ${tip} L ${x - halfWidth} ${y} H ${x + halfWidth} Z`, direction });
      }
    }
    for (const { segment, delta } of adjustments) {
      if (delta === undefined) segment.setAttribute('visibility', 'hidden');
      else segment.setAttribute('transform', `translate(0 ${delta})`);
    }
    for (const { note, pathData, direction } of arrows) {
      const dataName = 'coro.arpeggio-direction';
      let arrow = note.querySelector<SVGPathElement>(`path[data-name="${dataName}"]`);
      if (!arrow) {
        arrow = svg.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path');
        arrow.setAttribute('data-name', dataName);
        arrow.setAttribute('pointer-events', 'none');
        note.append(arrow);
      }
      arrow.setAttribute('d', pathData);
      arrow.setAttribute('data-direction', direction);
    }
  }
  return moved;
}

export function expandedViewBox(view: EngravingBox, ink: EngravingBox, sharedRight?: number): EngravingBox {
  const x = Math.min(view.x, ink.x - 3);
  const y = Math.min(view.y, ink.y - 3);
  const right = Math.max(view.x + view.width, ink.x + ink.width + 12, sharedRight ?? 0);
  const bottom = Math.max(view.y + view.height, ink.y + ink.height + 8);
  return { x, y, width: right - x, height: bottom - y };
}

// Keep the centre of a crowded run in place. Splitting a single collision
// equally and moving on would push a middle syllable back into its neighbour.
export function syllableOffsets(boxes: Pick<EngravingBox, 'x' | 'width'>[], em: number) {
  const gap = em * 0.32;
  const runs: { left: number; right: number; count: number }[] = [];
  for (const box of boxes) {
    const run = { left: box.x, right: box.x + box.width, count: 1 };
    while (runs.length && runs.at(-1)!.right + gap > run.left) {
      const prev = runs.pop()!;
      const overlap = prev.right + gap - run.left;
      const shift = (overlap * run.count) / (prev.count + run.count);
      run.left = prev.left - shift;
      run.right += overlap - shift;
      run.count += prev.count;
    }
    runs.push(run);
  }
  let index = 0;
  return runs.flatMap(({ left, count }) => Array.from({ length: count }, () => {
    const box = boxes[index++], dx = left - box.x;
    left += box.width + gap;
    // Never move the word far enough to suggest a different note.
    return Math.max(-em * 0.42, Math.min(em * 0.42, dx));
  }));
}

function spaceLyrics(svg: SVGSVGElement) {
  const rows = new Map<number, { text: SVGTextElement; box: DOMRect }[]>();
  for (const text of svg.querySelectorAll<SVGTextElement>('text[data-name="lyric"]')) {
    if (!text.textContent?.trim() || text.hasAttribute('transform')) continue;
    const box = text.getBBox();
    const y = Math.round(box.y);
    if (!rows.has(y)) rows.set(y, []);
    rows.get(y)!.push({ text, box });
  }
  for (const row of rows.values()) {
    row.sort((a, b) => a.box.x + a.box.width / 2 - (b.box.x + b.box.width / 2));
    const offsets = syllableOffsets(row.map(({ box }) => box),
      parseFloat(row[0].text.getAttribute('font-size') ?? '') || 16);
    offsets.forEach((dx, index) => {
      if (Math.abs(dx) > 0.01) row[index].text.setAttribute('transform', 'translate(' + dx + ' 0)');
    });
  }
}

// abcjs oneSvgPerLine uses absolute, non-zero Y view boxes. Dense lyrics may
// exceed its nominal width; expand to actual ink without resetting system Y.
export function fitEngravingSystems(systems: SVGSVGElement[]): EngravingBox[] {
  const geometry = systems.map((svg) => {
    // Resolve the reading in the same SVG units as its syllable. svg2pdf
    // evaluates an em relative to the PDF point size, which may be 2.83x
    // the score's units on a millimetre page, clipping the entire second row.
    for (const line of svg.querySelectorAll<SVGTSpanElement>('text[data-name="lyric"] > tspan:nth-child(2)')) {
      if (!line.textContent?.trim()) continue;
      const size = parseFloat(line.parentElement?.getAttribute('font-size') ?? '') || 16;
      const guideSize = size * .82;
      line.setAttribute('font-size', String(guideSize));
      line.setAttribute('dy', String(guideSize * 1.24));
      line.setAttribute('fill-opacity', '0.84');
    }
    spaceLyrics(svg);
    const box = svg.getBBox();
    const view = svg.viewBox.baseVal;
    return {
      view: {
        x: view.x,
        y: view.y,
        width: view.width || Number(svg.getAttribute('width')) || 900,
        height: view.height || Number(svg.getAttribute('height')) || 300,
      },
      ink: { x: box.x, y: box.y, width: box.width, height: box.height },
    };
  });
  const sharedRight = Math.max(
    0,
    ...geometry.map(({ view, ink }) => Math.max(view.x + view.width, ink.x + ink.width + 12)),
  );
  return systems.map((svg, index) => {
    const box = expandedViewBox(geometry[index].view, geometry[index].ink, sharedRight);
    svg.setAttribute('viewBox', `${box.x} ${box.y} ${box.width} ${box.height}`);
    svg.style.width = '100%';
    svg.style.height = 'auto';
    svg.style.display = 'block';
    return box;
  });
}
