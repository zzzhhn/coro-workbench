import { beatsPerBar } from './music';
import type { ArrangementPlan, ArrangementSectionPlan, NoteEvent, ScoreProject } from './types';

type SoundingNote = NoteEvent & { midi: number };

/** Score evidence for a planner. Boundaries are opportunities, not verse/chorus labels. */
export function describeScore(source: ScoreProject, leadId: string) {
  const part = source.parts.find((p) => p.id === leadId);
  if (!part) throw Error('没有选定的主旋律。');
  const notes = part.notes
    .filter((n): n is SoundingNote => n.midi !== null)
    .sort((a, b) => a.start - b.start);
  const bar = beatsPerBar(source);
  const breathGap = Math.max(0.25, (0.3 * source.tempo) / 60);
  const groups: SoundingNote[][] = [];
  let release = -Infinity;
  for (const n of notes) {
    if (!groups.length || n.start - release >= breathGap) groups.push([]);
    groups[groups.length - 1].push(n);
    release = Math.max(release, n.start + n.duration);
  }
  const fingerprints = new Map<string, number[]>();
  const phrases = groups.map((group, index) => {
    const first = group[0];
    const last = group.at(-1)!;
    let low = first.midi,
      high = first.midi,
      end = first.start;
    for (const n of group) {
      low = Math.min(low, n.midi);
      high = Math.max(high, n.midi);
      end = Math.max(end, n.start + n.duration);
    }
    // Only compare full phrases with both movement and at least three attacks.
    if (group.length >= 3 && low !== high) {
      const shape = JSON.stringify(
        group.map((n) => [
          n.midi - first.midi,
          Math.round((n.start - first.start) * 24),
          Math.round(n.duration * 24),
        ]),
      );
      const occurrences = fingerprints.get(shape) ?? [];
      occurrences.push(index + 1);
      fingerprints.set(shape, occurrences);
    }
    return {
      phrase: index + 1,
      firstBar: Math.floor(first.start / bar) + 1,
      lastBar: Math.ceil((end - 1e-6) / bar),
      startBeat: first.start,
      endBeat: end,
      firstPitch: first.midi,
      lastPitch: last.midi,
      low,
      high,
      attacks: group.length,
      lyricAttacks: group.filter((n) => n.lyric?.trim()).length,
    };
  });
  return {
    measures: source.measures,
    meter: source.timeSignature,
    tempo: source.tempo,
    key: source.key,
    sourceParts: source.parts.map((p) => ({ name: p.name, role: p.role })),
    writtenChords: source.chords.map((c) => ({ beat: c.start, symbol: c.symbol })),
    phrases,
    matchingPhrases: [...fingerprints.values()].filter((ids) => ids.length > 1),
    inputWarnings: source.source.warnings,
  };
}

/** Infer writing opportunities, not song labels. A repeated melodic shape
 * alone does not establish a chorus. Never split a held lyric at a barline. */
export function phrasePlan(source: ScoreProject, leadId: string): ArrangementPlan | undefined {
  const { phrases, matchingPhrases } = describeScore(source, leadId);
  if (!phrases.length) return;
  const returns = new Set(matchingPhrases.flatMap(ids => ids.slice(1)));
  const sections: ArrangementSectionPlan[] = [];
  const bar = beatsPerBar(source);
  const add = (startBar:number, endBar:number, kind: ArrangementSectionPlan['kind'],
    label:string, energy:ArrangementSectionPlan['energy'], texture:ArrangementSectionPlan['texture']) => {
    if (endBar < startBar) return;
    sections.push({id:'phrase-'+startBar,startBar,bars:endBar-startBar+1,kind,label,energy,texture,
      bass:energy>=4 ? 'groove' : energy>=2 ? 'pulse' : 'sustain'});
  };
  add(1,phrases[0].firstBar-1,'intro','前奏',1,'bell');
  let first=phrases[0].firstBar;
  let group: typeof phrases = [];
  const mid = phrases.reduce((sum,p)=>sum+(p.high+p.low)/2,0)/phrases.length;
  for (const [i,p] of phrases.entries()) {
    group.push(p);
    const next=phrases[i+1];
    const gap=next ? next.firstBar-p.lastBar-1 : 0;
    if (next && (gap<0 || (gap<2 && (next.firstBar-first<3 ||
        !(returns.has(next.phrase) || next.startBeat-p.endBeat>=bar/2 ||
          Math.abs(next.high-p.high)>=5))))) continue;
    const returning=group.some(f=>returns.has(f.phrase));
    const lifted=group.reduce((s,f)=>s+(f.high+f.low)/2,0)/group.length>=mid+2;
    const dense=group.reduce((s,f)=>s+f.attacks,0) >= (p.lastBar-first+1)*bar*1.5;
    add(first,gap===1?p.lastBar+1:p.lastBar,'verse',returning?'旋律再现':lifted?'高音区乐句':'演唱段',
      lifted?4:returning?3:2, dense?'sparse':returning?'answer':lifted?'lyric':'pad');
    if (gap>=2) add(p.lastBar+1,next.firstBar-1,'interlude','间奏',2,'answer');
    group=[];
    if (next) first=next.firstBar;
  }
  add(phrases.at(-1)!.lastBar+1,source.measures,'outro','尾声',1,'pad');
  return { version:2, planner:'rule', ensemble:'solo+satb', sections };
}
