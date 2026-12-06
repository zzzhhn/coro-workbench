import { beatsPerBar } from './music';
import type { ScoreProject } from './types';

const EPS = 1e-6;
export interface FormCut { start: number; end: number }
export interface FormOptions {
  leadPartId: string;
  /** All positions are in the original score, even after multiple cuts. */
  protectedSpans?: FormCut[];
  minimumSilentBars?: number;
  retainedBars?: number;
  /** An additional musical cost for removing this span. Infinity excludes the cut. */
  cutCost?: (cut: FormCut, span: FormCut) => number;
}
export interface InterludeProposal {
  start: number; end: number; cut: FormCut;
  seamCost: number; crossingNotes: number;
}
const overlaps = (a: FormCut, b: FormCut) => a.start < b.end - EPS && a.end > b.start + EPS;

// A small leap can still break a cadence. Compare the last sounding voices
// with their written destinations, including notes held across the barline.
function lostResolutions(parts: ScoreProject['parts'], cut: FormCut) {
  const voices = parts.filter(p => p.role !== 'percussion').flatMap(part => {
    const sounding = part.notes.filter(n => n.midi !== null && n.velocity > 0);
    const at = (beat: number) => sounding.find(n => n.start <= beat + EPS && n.start + n.duration > beat + EPS)?.midi;
    const before = sounding.find(n => n.start < cut.start - EPS && n.start + n.duration >= cut.start - EPS)?.midi;
    return before == null ? [] : [{ before, written: at(cut.start), replacement: at(cut.end) }];
  });
  const lost = new Set<number>();
  for (const { before, written, replacement } of voices) {
    if (written == null || Math.abs(written - before) !== 1) continue;
    if (replacement != null && (replacement - written) % 12 === 0) continue;
    if (voices.some(other => Math.abs(other.before - before) % 12 === 6)) lost.add(before % 12);
  }
  return lost.size;
}

/** Proposes a reversible cutdown, not an assertion that a rest is expendable.
 * Only internal lead-free gaps qualify. Intro/outro, pickups and protected
 * phrases survive. Choose one splice with held-note and voice-motion costs;
 * do not infer replacement chords or manufacture an instrumental melody. */
export function proposeInterludeCuts(project: ScoreProject, options: FormOptions): InterludeProposal[] {
  const bar = beatsPerBar(project), minimum = options.minimumSilentBars ?? 6, retained = options.retainedBars ?? 4;
  if (!Number.isInteger(minimum) || !Number.isInteger(retained) || retained < 2 || minimum <= retained) throw Error('Invalid form budget');
  const lead = project.parts.find(p => p.id === options.leadPartId);
  if (!lead) throw Error('Missing lead part');
  const voiced = lead.notes.filter(n => n.midi !== null).sort((a,b) => a.start-b.start);
  const phrases: FormCut[] = [];
  for (const n of voiced) {
    const last = phrases.at(-1);
    if (last && n.start <= last.end + EPS) last.end = Math.max(last.end, n.start+n.duration);
    else phrases.push({start:n.start,end:n.start+n.duration});
  }
  const backing = project.parts.filter(p => p.id !== lead.id);
  const proposals: InterludeProposal[] = [];
  for (let i=1;i<phrases.length;i++) {
    const start = Math.ceil((phrases[i-1].end-EPS)/bar)*bar;
    const fullEnd = Math.floor((phrases[i].start+EPS)/bar)*bar;
    if ((fullEnd-start)/bar < minimum) continue;
    // Keep the return's late pickup bar as part of the transition budget.
    const end = fullEnd + (phrases[i].start-fullEnd >= bar/2 ? bar : 0);
    const remove = Math.floor(((end-start)/bar-retained)/2)*2*bar;
    if (remove <= 0) continue;
    const choices: InterludeProposal[] = [];
    for(let from=start+bar;from+remove<=fullEnd && from+remove<=end-bar;from+=bar) {
      const cut={start:from,end:from+remove};
      if ((options.protectedSpans??[]).some(s=>overlaps(cut,s))) continue;
      let crossingNotes=0,motion=0;
      for(const p of backing) {
        const ns=p.notes.filter(n=>n.midi!==null);
        for(const boundary of [cut.start,cut.end]) crossingNotes+=ns.filter(n=>n.start<boundary-EPS&&n.start+n.duration>boundary+EPS).length;
        const left=ns.filter(n=>n.start<cut.start&&n.start+n.duration>=cut.start-.5).sort((a,b)=>b.start-a.start)[0];
        const right=ns.filter(n=>n.start+n.duration>cut.end&&n.start<=cut.end+.5).sort((a,b)=>a.start-b.start)[0];
        if(left&&right)motion+=Math.abs(left.midi!-right.midi!);
        else motion+=12; // Missing boundary evidence is not a smooth splice.
      }
      const imbalance=Math.abs((cut.start-start)-(end-cut.end))/bar;
      const musicalCost = options.cutCost?.(cut, { start, end }) ?? 0;
      if (!Number.isFinite(musicalCost)) continue;
      const interrupted = crossingNotes + lostResolutions(backing, cut);
      choices.push({start,end,cut,crossingNotes,seamCost:interrupted*12+motion+imbalance+musicalCost});
    }
    choices.sort((a,b)=>a.seamCost-b.seamCost||a.cut.start-b.cut.start);
    if(choices[0])proposals.push(choices[0]);
  }
  return proposals;
}

/** Apply selected proposals to every score-time surface. Never time-stretch.
 * Return explicit source segments so review, playback and frozen checks use
 * original bar numbers rather than accidentally comparing different phrases. */
export function applyFormCuts(input: ScoreProject, cuts: FormCut[], options: Pick<FormOptions,'leadPartId'|'protectedSpans'>) {
  const bar=beatsPerBar(input), end=input.measures*bar;
  const sorted=cuts.map(c=>({...c})).sort((a,b)=>a.start-b.start);
  const lead=input.parts.find(p=>p.id===options.leadPartId);
  if(!lead)throw Error('Missing lead part');
  for(let i=0;i<sorted.length;i++) {
    const c=sorted[i];
    if(!Number.isFinite(c.start)||!Number.isFinite(c.end)||c.start<0||c.end>end||c.end<=c.start
      ||Math.abs(c.start/bar-Math.round(c.start/bar))>EPS||Math.abs(c.end/bar-Math.round(c.end/bar))>EPS
      ||(i>0&&c.start<sorted[i-1].end))throw Error('Invalid form cut');
    if(lead.notes.some(n=>n.midi!==null&&overlaps(c,{start:n.start,end:n.start+n.duration})))throw Error('Form cut intersects Solo');
    if((options.protectedSpans??[]).some(s=>overlaps(c,s)))throw Error('Form cut intersects protected span');
  }
  const segments:Array<{sourceStart:number;sourceEnd:number;targetStart:number}>=[];
  let sourceStart=0,targetStart=0;
  for(const c of [...sorted,{start:end,end}]) {
    if(c.start>sourceStart){segments.push({sourceStart,sourceEnd:c.start,targetStart});targetStart+=c.start-sourceStart;}
    sourceStart=c.end;
  }
  function remap<T extends {start:number;duration:number}>(events:T[]):T[] {
    return events.flatMap(n=>segments.flatMap((s,index)=>{
      const a=Math.max(n.start,s.sourceStart),b=Math.min(n.start+n.duration,s.sourceEnd);
      if(b-a<=EPS)return [];
      const clipped=a!==n.start||b!==n.start+n.duration;
      const result={...n,start:a-s.sourceStart+s.targetStart,duration:clipped?b-a:n.duration};
      if('id' in result && clipped)result.id=`${result.id}-form-${index}`;
      return [result];
    }));
  }
  const project=structuredClone(input);
  if(!sorted.length)return {project,segments,cuts:sorted};
  project.measures=targetStart/bar;
  if (project.layout) {
    for (const field of ['systemBreaks', 'pageBreaks'] as const) {
      project.layout[field] = project.layout[field].flatMap(measure => {
        const start = (measure - 1) * bar;
        const segment = segments.find(s => start >= s.sourceStart && start < s.sourceEnd);
        if (!segment) return [];
        const mapped = 1 + (segment.targetStart + start - segment.sourceStart) / bar;
        return mapped > 1 ? [mapped] : [];
      });
    }
  }
  if (project.source.arrangementSections) {
    project.source.arrangementSections = remapFormSections(project.source.arrangementSections, segments, bar);
  }
  project.parts.forEach(p=>{
    p.notes=remap(p.notes);
    for(const field of ['pedals','pedalSustain'] as const)if(p[field])p[field]=remap(p[field]!.map(e=>({start:e.start,duration:e.end-e.start}))).map(e=>({start:e.start,end:e.start+e.duration}));
  });
  project.chords=remap(project.chords);
  // These surfaces assume the uncut timeline. Keep them in the immutable A,
  // not as false sync or stale review/section claims in the new arrangement.
  delete project.originalAudio;delete project.pitchReview;delete project.arrangement;
  delete project.source.analysis;delete project.source.omrReview;
  project.source.warnings=[...project.source.warnings,'曲式压缩候选：原谱小节映射见对照记录；原音频同步已解除，尚待试听验收。'];
  return {project,segments,cuts:sorted};
}

type FormSegment = { sourceStart: number; sourceEnd: number; targetStart: number };

export function remapFormSections<T extends { startBar: number; bars: number }>(
  sections: T[], segments: FormSegment[], bar: number,
): T[] {
  return sections.flatMap(section => {
    const start = (section.startBar - 1) * bar;
    const end = start + section.bars * bar;
    const kept = segments.flatMap(segment => {
      const from = Math.max(start, segment.sourceStart);
      const to = Math.min(end, segment.sourceEnd);
      return to > from ? [{ start: from - segment.sourceStart + segment.targetStart, beats: to - from }] : [];
    });
    return kept.length ? [{
      ...section,
      startBar: 1 + kept[0].start / bar,
      bars: kept.reduce((sum, portion) => sum + portion.beats, 0) / bar,
    }] : [];
  });
}

function insertSectionBars<T extends { startBar: number; bars: number }>(
  sections: T[], at: number, count: number, ownerBar = at,
): T[] {
  const owner = [...sections].reverse().find(section => section.startBar <= ownerBar);
  return sections.map(section => ({
    ...section,
    startBar: section.startBar > at || (section.startBar === at && section !== owner)
      ? section.startBar + count : section.startBar,
    bars: section.bars + (section === owner ? count : 0),
  }));
}

export function sourceMeasureNumbers(project: ScoreProject): Array<number | null> {
  const map = project.arrangement?.measureMap;
  return Array.from({ length: project.measures }, (_, i) => map ? map[i] ?? null : i + 1);
}

/** Keep source coordinates and form labels aligned during a whole-bar insertion. */
export function insertFormBars(project: ScoreProject, at: number, count: number, ownerBar = at) {
  const meta = project.arrangement;
  if (meta) {
    if (meta.measureMap) {
      const map = sourceMeasureNumbers(project);
      map.splice(at - 1, 0, ...Array<null>(count).fill(null));
      meta.measureMap = map;
    }
    meta.locks = meta.locks?.flatMap(({ first, last }) => {
      if (at <= first) return [{ first: first + count, last: last + count }];
      if (at > last) return [{ first, last }];
      return [{ first, last: at - 1 }, { first: at + count, last: last + count }];
    });
    if (meta.plan) meta.plan.sections = insertSectionBars(meta.plan.sections, at, count, ownerBar);
  }
  if (project.source.arrangementSections)
    project.source.arrangementSections = insertSectionBars(project.source.arrangementSections, at, count, ownerBar);
}

/** Position in another version of the same source, snapping a removed bar to the next retained bar. */
export function mapArrangementBeat(from: ScoreProject, to: ScoreProject, beat: number): number {
  const sourceBarLength = beatsPerBar(from), targetBarLength = beatsPerBar(to);
  // A manually re-barred score can still be compared by elapsed quarter beats.
  if (sourceBarLength !== targetBarLength || from.arrangement?.measureMap?.length === 0 || to.arrangement?.measureMap?.length === 0)
    return Math.max(0, Math.min(beat, to.measures * targetBarLength));
  const position = Math.max(0, beat) / sourceBarLength;
  const fromIndex = Math.floor(position);
  if (fromIndex >= from.measures) return to.measures * targetBarLength;
  const sourceMap = from.arrangement?.measureMap;
  const targetMap = to.arrangement?.measureMap;
  if (from === to || (sourceMap && targetMap && from.measures === to.measures && sourceMap.length === targetMap.length
    && sourceMap.every((value, i) => value === targetMap[i]))) return position * targetBarLength;
  const sourceMeasure = sourceMap ? sourceMap[fromIndex] ?? null : fromIndex + 1;
  const stableMeasure = sourceMeasure ?? sourceMap?.slice(fromIndex + 1).find(measure => measure !== null)
    ?? sourceMap?.slice(0, fromIndex).reverse().find(measure => measure !== null);
  if (stableMeasure === undefined) return 0;
  const phase = sourceMeasure === null ? 0 : position - fromIndex;
  if (!targetMap) return Math.min(to.measures, stableMeasure - 1 + phase) * targetBarLength;
  const toIndex = targetMap.findIndex(measure => measure !== null && measure >= stableMeasure);
  if (toIndex < 0) return to.measures * targetBarLength;
  return (toIndex + (targetMap[toIndex] === stableMeasure ? phase : 0)) * targetBarLength;
}
