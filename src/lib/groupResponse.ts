import type { NoteEvent, ScoreProject } from './types';

const end = (n: NoteEvent) => n.start + n.duration;
const touches = (n: NoteEvent, a: number, b: number) => n.start < b - 1e-6 && end(n) > a + 1e-6;

/** Only reassign a complete, unchanged passage. Never touch a previous take. */
export function assignGroupResponse(source: ScoreProject, draft: ScoreProject) {
  const analysis = source.source.analysis;
  const meta = draft.arrangement;
  const opts = meta?.options;
  const responses = analysis?.groupResponses;
  if (!meta || !opts?.assignGroupResponse || opts.preset !== 'solo-satb' || opts.leadPartId !== 'game-vocals' ||
      opts.upperMelody || opts.vocalSplit || opts.divisi?.length || meta.locks?.length || source.source.kind !== 'audio' ||
      source.measures !== draft.measures || meta.measureMap?.some((v, i) => v !== i+1) ||
      analysis?.confirmedBranchPhrases || analysis?.leadOwnership?.intervals.length ||
      !Array.isArray(responses) || responses.length !== 1) return;
  const events = responses[0]?.events;
  const written = source.parts.find(p => p.id === 'game-vocals' && p.role === 'lead');
  const solo = draft.parts.find(p => p.id === 'solo' && p.role === 'lead');
  if (!written || !solo || !Array.isArray(events) || events.length < 10 || events.length > 256 || events.length >= solo.notes.length) return;
  const ids = new Set(events.map(e=>e?.id));
  const original = written.notes.filter(n=>ids.has(n.id));
  const phrase = solo.notes.filter(n=>ids.has(n.id));
  if (original.length !== events.length || phrase.length !== events.length || ids.size !== events.length ||
      events.some((e,i) => !e || original[i].origin !== 'transcribed' || original[i].id !== e.id ||
        original[i].midi !== e.midi || original[i].start !== e.start || original[i].duration !== e.duration ||
        phrase[i].id !== e.id || phrase[i].midi !== e.midi + opts.transpose || phrase[i].start !== e.start ||
        phrase[i].duration !== e.duration || phrase[i].tieTo || phrase[i].slurTo || phrase[i].origin === 'manual')) return;
  const a = phrase[0].start, b = end(phrase.at(-1)!);
  if (solo.notes.some(n=>!ids.has(n.id) && (touches(n,a,b) || ids.has(n.tieTo ?? '') || ids.has(n.slurTo ?? '')))) return;
  const harmonies = draft.parts.filter(p=>p.role === 'harmony' && p.range && !p.muted && p.volume > 0);
  const limit = (opts.difficulty === 'easy' ? 8 : opts.difficulty === 'advanced' ? 12 : 10) * draft.tempo / 60;
  const rest = Math.ceil(.32*draft.tempo/60*4)/4;
  type Segment = {begin:number; until:number; part:typeof harmonies[number]};
  type Plan = {cost:number; segments:Segment[]};
  // A single octave for the entire response. Pass the vowel to a different
  // singer before a breath limit or an awkward leap, never inside a note.
  for (const octave of [0, 12, -12]) {
    const plans = Array.from({length:phrase.length+1},()=>new Map<string,Plan>());
    plans[0].set('',{cost:0,segments:[]});
    for (let i=0; i<phrase.length; i++) for (const part of harmonies) {
      const previous = [...plans[i]].filter(([id])=>id!==part.id).map(([,p])=>p).sort((a,b)=>a.cost-b.cost)[0];
      if (!previous) continue;
      const [low,high] = part.range!;
      const begin = phrase[i].start;
      let effort = 0;
      for (let k=i; k<phrase.length; k++) {
        const n = phrase[k];
        const length = end(n)-begin;
        if (n.midi===null || n.midi+octave<low || n.midi+octave>high || length>limit ||
            (k>i && Math.abs(n.midi-phrase[k-1].midi!)>9 && n.start-end(phrase[k-1])<rest)) break;
        effort += Math.abs(n.midi+octave-(low+high)/2)*n.duration/Math.max(1,high-low);
        if (length<1.5 && k+1<phrase.length) continue;
        const entry = i===0 || begin-end(phrase[i-1])>=rest || Number.isInteger(begin) ? 0 : 1;
        const cost = previous.cost+4+entry+effort*.15 + (length<2 ? 2 : 0);
        if (cost < (plans[k+1].get(part.id)?.cost ?? Infinity))
          plans[k+1].set(part.id,{cost,segments:[...previous.segments,{begin:i,until:k+1,part}]});
      }
    }
    const best = [...plans.at(-1)!.values()].sort((a,b)=>a.cost-b.cost)[0];
    if (!best) continue;
    const changes = new Map<typeof harmonies[number],NoteEvent[]>();
    for (const {begin,until,part} of best.segments) {
      const material = changes.get(part) ?? part.notes;
      const from = phrase[begin].start-rest, to = end(phrase[until-1])+rest;
      const replaced = material.filter(n=>touches(n,from,to));
      if (replaced.some(n=>n.origin!=='arranged' || n.tieTo || n.slurTo || n.id.startsWith('choir-transfer-')) ||
          material.some(n=>replaced.some(r=>n.tieTo===r.id || n.slurTo===r.id))) return;
      const kept = material.filter(n=>!touches(n,from,to));
      for (const n of replaced) {
        if (n.start < from-.5) kept.push({...n,duration:from-n.start});
        if (end(n) > to+.5) kept.push({...n,id:'resume-'+n.id,start:to,duration:end(n)-to});
      }
      const assigned:NoteEvent[] = phrase.slice(begin,until).map(n=>({...n,id:'choir-transfer-'+n.id,midi:n.midi!+octave,origin:'arranged'}));
      const next = [...kept,...assigned].sort((x,y)=>x.start-y.start);
      if (next.some((n,i)=>i>0 && n.start < end(next[i-1])-1e-6)) return;
      changes.set(part,next);
    }
    const proposed = draft.parts.map(part=>({ ...part, notes:(changes.get(part) ?? part.notes).map(n=>({...n})) }));
    if (!fitSupportingVoices(draft,proposed,a,b)) continue;
    for (const part of proposed) if (part.role==='lead' && part.id===solo.id)
      part.notes = part.notes.filter(n=>!ids.has(n.id));
    draft.parts=proposed;
    const names = best.segments.map(s=>s.part.shortName).join(' → ');
    return `群唱接句实验将 ${phrase.length} 个音交给 ${names}。` +
      (octave ? `整句${octave>0?'上移':'下移'}一个八度。` : '') + '起拍和时值保留，原谱仍可对照。';
  }
}

/** Recount every transferred attack on the source register when checking fidelity. */
export function groupMelody(source: ScoreProject, draft: ScoreProject): NoteEvent[] {
  const opts = draft.arrangement?.options;
  const events = source.source.analysis?.groupResponses?.[0]?.events;
  if (!opts?.assignGroupResponse || !Array.isArray(events) || !events.length) return [];
  const assigned = draft.parts.filter(p=>p.role==='harmony' && !p.muted && p.volume>0 && p.range)
    .flatMap(p=>p.notes.filter(n=>n.id.startsWith('choir-transfer-') && n.velocity>0 && n.midi!==null &&
        n.midi>=p.range![0] && n.midi<=p.range![1])).sort((a,b)=>a.start-b.start);
  for (const shift of [0, 12, -12]) {
    if (events.length !== assigned.length || !assigned.every((n,i) => {
      const e = events[i];
      return e && n.id === 'choir-transfer-'+e.id && n.midi === e.midi+opts.transpose+shift &&
        n.start === e.start && n.duration === e.duration;
    })) continue;
    return assigned.map(n=>({...n,midi:n.midi!-shift}));
  }
  return [];
}

function fitSupportingVoices(draft:ScoreProject, parts:ScoreProject['parts'], start:number, stop:number) {
  const role = (id:string) => ['voice-s','voice-a','voice-t','voice-b'].indexOf(id);
  const voices = parts.filter(p=>role(p.id)>=0).sort((p,q)=>role(p.id)-role(q.id));
  const handoff = (note:NoteEvent) => note.id.startsWith('choir-transfer-');
  const voiced = (note:NoteEvent) => note.midi!==null && note.velocity>0;
  const events = voices.flatMap((part,i) => part.notes.filter(voiced).map(n=>({i,part,n})));
  const overlap = (n:NoteEvent,m:NoteEvent) => Math.max(0,Math.min(end(n),end(m))-Math.max(n.start,m.start));
  // Move only machine-written supporting notes whose old register now crosses
  // the response. Keep every onset, bass anchor and transferred pitch fixed.
  for (const item of events) {
    const {n,i,part}=item;
    if (handoff(n) || part.role!=='harmony' || !touches(n,start,stop)) continue;
    const others=events.filter(e=>e.i!==i && overlap(n,e.n)>1e-6);
    const fits=(pitch:number)=>others.every(o=>o.i<i ? pitch<=o.n.midi! : pitch>=o.n.midi!);
    if (fits(n.midi!)) continue;
    if (n.origin!=='arranged' || !part.range || n.tieTo || n.slurTo ||
        part.notes.some(v=>v.tieTo===n.id || v.slurTo===n.id)) return false;
    const chord=draft.chords.find(c=>c.start<=n.start+1e-6 && c.start+c.duration>n.start+1e-6);
    if (!chord?.pitches.length) return false;
    const options=[];
    const [low,high]=part.range;
    const neighbors=part.notes.filter(m=>voiced(m) && (Math.abs(end(m)-n.start)<.5 || Math.abs(end(n)-m.start)<.5));
    for(let pitch=Math.max(0,low);pitch<=Math.min(127,high);pitch++) {
      if (!fits(pitch) || !chord.pitches.some(q=>(q-pitch)%12===0)) continue;
      const cost=others.reduce((s,o)=>{
        const gap=Math.abs(o.n.midi!-pitch);
        return s+overlap(n,o.n)*(gap===0 ? 1.4 : [1,11].includes(gap%12) ? 5 : 0);
      },0)+.15*Math.abs(n.midi!-pitch)+neighbors.reduce((s,m)=>s+.35*Math.max(0,Math.abs(m.midi!-pitch)-5),0);
      options.push({pitch,cost});
    }
    if (!options.length) return false;
    n.midi=options.sort((a,b)=>a.cost-b.cost)[0].pitch;
  }
  return true;
}
