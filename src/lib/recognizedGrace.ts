import { beatsPerBar, validateProject } from './music';
import { sameNoteLane } from './noteConnections';
import { separatorConflictClips } from './leadPhraseReview';
import { notePlaybackLevel } from './dynamics';
import { performanceNotes } from './performance';
import type { Selection } from './editor';
import type { NoteEvent, ScorePart, ScoreProject } from './types';

const EPS = 1e-6;
const VERSION = 'reviewed-grace-spelling-1';
const end = (n: NoteEvent) => n.start + n.duration;
const intersects = (lo:number, hi:number, start:number, stop:number) => lo < stop-EPS && hi > start+EPS;
const keepFields = new Set(['id','midi','start','duration','velocity','origin','lyric','staff','voice','writtenPitch','confidence','sourceRef']);
type Pair = {partId:string; prefix:NoteEvent; host:NoteEvent; donor?:NoteEvent};

function savedNote(n:NoteEvent|undefined): n is NoteEvent {
  return !!n && typeof n==='object' && typeof n.id==='string' && n.id.length>0 && n.id.length<=1000 &&
    n.origin==='transcribed' && n.midi!==null && Number.isInteger(n.midi) && n.midi>=0 && n.midi<=127 &&
    Number.isFinite(n.start) && n.start>=0 && Number.isFinite(n.duration) && n.duration>0 &&
    Number.isFinite(n.velocity) && n.velocity>0 && n.velocity<=1 &&
    (n.lyric===undefined || typeof n.lyric==='string' && n.lyric.length<=1000) &&
    (n.voice===undefined || typeof n.voice==='string' && n.voice.length<=1000) &&
    (n.staff===undefined || Number.isSafeInteger(n.staff) && n.staff>=1) &&
    (n.sourceRef===undefined || typeof n.sourceRef==='string' && n.sourceRef.length<=100) &&
    Object.keys(n).every(k=>keepFields.has(k));
}

export function validGraceSpellings(value:unknown) {
  if (!value || typeof value!=='object') return false;
  const s=value as {version?:unknown;pairs?:Pair[]};
  if (s.version!==VERSION || !Array.isArray(s.pairs) || s.pairs.length>256) return false;
  const ids=new Set<string>();
  return s.pairs.every(p=>{
    if (!p || typeof p.partId!=='string' || !p.partId || p.partId.length>1000 || !savedNote(p.prefix) || !savedNote(p.host) ||
        !sameNoteLane(p.prefix,p.host) || p.prefix.id===p.host.id || Math.abs(end(p.prefix)-p.host.start)>EPS) return false;
    if (p.donor!==undefined && (!savedNote(p.donor)||!sameNoteLane(p.donor,p.prefix)||Math.abs(end(p.donor)-p.prefix.start)>EPS)) return false;
    for (const n of [p.prefix,p.host,...(p.donor?[p.donor]:[])]) {
      const key=p.partId+'\0'+n.id;if (ids.has(key)) return false;ids.add(key);
    }
    return true;
  });
}

function permitted(project:ScoreProject, part:ScorePart, prefix:NoteEvent, host:NoteEvent) {
  if (project.source.kind!=='audio' || part.role==='percussion' || prefix.id===host.id || !sameNoteLane(prefix,host) ||
      [prefix,host].some(n=>n.origin!=='transcribed' || n.midi===null || n.velocity<=0 ||
        Object.keys(n).some(k=>!keepFields.has(k))) || prefix.midi===host.midi || prefix.lyric ||
      prefix.velocity!==host.velocity || prefix.duration<=0 || prefix.duration>.5+EPS || host.duration+EPS<prefix.duration ||
      Math.abs(end(prefix)-host.start)>EPS || Math.floor(prefix.start/beatsPerBar(project))!==Math.floor(host.start/beatsPerBar(project))) return false;
  const lo=prefix.start, hi=end(host);
  if (part.notes.some(n=>n.id!==prefix.id && n.id!==host.id && ((sameNoteLane(n,prefix) && intersects(lo,hi,n.start,end(n))) ||
      [prefix.id,host.id].some(id=>n.tieTo===id || n.slurTo===id)))) return false;
  return safeInterval(project,part,lo,hi,[prefix.id,host.id],host.staff??1);
}

function safeInterval(project:ScoreProject,part:ScorePart,lo:number,hi:number,ids:string[],staff:number) {
  // Do not move an attack across a performance instruction, including the release of a sustain pedal.
  if (part.pedals?.some(p=>intersects(lo,hi,p.start,p.end)) || part.symbols?.some(s=>(s.staff??1)===staff &&
      (intersects(lo,hi,s.beat,s.endBeat??s.beat) || (s.beat>=lo-EPS && s.beat<hi-EPS)))) return false;
  if (part.role!=='lead' && part.id!=='game-vocals') return true;
  const analysis=project.source.analysis;
  for (const flag of [analysis?.leadOwnership,analysis?.leadIdentityDisputes]) {
    if (flag?.partId===part.id && flag.intervals.some(s=>ids.some(id=>s.noteIds.includes(id)) || intersects(lo,hi,s.startBeat,s.endBeat))) return false;
  }
  if (separatorConflictClips(project).some(c=>intersects(lo,hi,c.startBeat,c.endBeat))) return false;
  const bar=beatsPerBar(project);
  if (analysis?.confirmedBranchPhrases?.phrases.some(p=>intersects(lo,hi,(p.firstBar-1)*bar,p.lastBar*bar))) return false;
  const tempo=project.originalAudio?.tempo??project.tempo, offset=project.originalAudio?.offsetSeconds??0;
  const anchors=analysis?.leadEventAnchors;
  if (anchors && !Array.isArray(anchors.notes)) return false;
  const idsOnRecording=anchors?.notes.filter(a=>a && ids.includes(a.noteId))??[];
  const cross=analysis?.separatorConflictReview;
  if (cross?.status==='checked' && (!Array.isArray(cross.intervals) || cross.intervals.some(span=>
    !Array.isArray(span) || span.length!==2 || !span.every(Number.isFinite) ||
    idsOnRecording.some(n=>intersects(n.startMs/1000,n.endMs/1000,span[0],span[1]))))) return false;
  if (analysis?.uncertaintyIntervals?.some(s=>(s.partId===part.id || s.partId==='vocals') &&
      (intersects(offset+lo*60/tempo,offset+hi*60/tempo,s.startSeconds,s.endSeconds) ||
       idsOnRecording.some(n=>intersects(n.startMs/1000,n.endMs/1000,s.startSeconds,s.endSeconds))))) return false;
  return true;
}

function asHost(prefix:NoteEvent, host:NoteEvent, donor?:NoteEvent):NoteEvent {
  const duration=end(host)-prefix.start;
  return {...host,...(donor?{}:{start:prefix.start,duration}),origin:'manual',graceBefore:[{midi:prefix.midi!,hostMidi:host.midi!,
    type:'eighth',slash:true,preserveAttack:true,...(donor?{stealPrevious:100*prefix.duration/(donor.duration+prefix.duration)}:{stealFollowing:100*prefix.duration/duration}),
    ...(prefix.writtenPitch?{writtenPitch:prefix.writtenPitch}:{})}]};
}

function asDonor(donor:NoteEvent,prefix:NoteEvent):NoteEvent {
  return {...donor,duration:donor.duration+prefix.duration,origin:'manual'};
}

function eligibleDonor(project:ScoreProject,part:ScorePart,prefix:NoteEvent,host:NoteEvent) {
  const candidates=part.notes.filter(n=>n.id!==host.id && n.id!==prefix.id && sameNoteLane(n,prefix) && Math.abs(end(n)-prefix.start)<=EPS);
  if (candidates.length!==1) return;
  const n=candidates[0],bar=beatsPerBar(project);
  if (!savedNote(n) || Math.floor(n.start/bar)!==Math.floor(host.start/bar) ||
      part.notes.some(other=>other.id!==n.id && (other.tieTo===n.id||other.slurTo===n.id||
        (sameNoteLane(other,n)&&intersects(n.start,end(n),other.start,end(other)))))) return;
  // Reuse the same ownership, pedal, and written-mark protection over the donor's full span.
  if (!safeInterval(project,part,n.start,end(host),[n.id,prefix.id,host.id],host.staff??1)) return;
  return n;
}

function sameEvent(a:NoteEvent,b:NoteEvent) {
  const entries=(n:NoteEvent)=>Object.keys(n).sort().map(k=>[k,n[k as keyof NoteEvent]]);
  return JSON.stringify(entries(a))===JSON.stringify(entries(b));
}

function soundsTheSame(project:ScoreProject, part:ScorePart, notes:NoteEvent[]) {
  const sound=(p:ScorePart)=>performanceNotes(structuredClone(p),project.tempo,project.measures*beatsPerBar(project),project.key)
    .filter(n=>n.midi!==null && n.velocity>0)
    .map(n=>[n.start,n.midi!,n.duration,notePlaybackLevel(n)]).sort((a,b)=>a[0]-b[0]||a[1]-b[1]||a[2]-b[2]||a[3]-b[3]);
  const a=sound(part),b=sound({...part,notes});
  return a.length===b.length && a.every((n,i)=>n.every((v,k)=>Math.abs(v-b[i][k])<=EPS));
}

export function graceEditFor(project:ScoreProject, selection:Selection) {
  if (selection.writtenRest || project.source.kind!=='audio') return;
  const part=project.parts.find(p=>p.id===selection.partId), n=part?.notes.find(e=>e.id===selection.noteId);
  if (!part || !n || n.midi===null) return;
  const saved=project.source.analysis?.graceSpellings;
  if (saved!==undefined && !validGraceSpellings(saved)) return;
  const records=saved?.pairs??[];
  const old=records.filter(p=>p?.partId===part.id && p.host?.id===n.id);
  if (old.length) {
    if (old.length!==1) return;
    const {prefix,host,donor}=old[0];
    if (!prefix || !host || part.notes.some(note=>note.id===prefix.id) || !sameEvent(n,asHost(prefix,host,donor))) return;
    const current=donor && part.notes.find(note=>note.id===donor.id);
    if (donor && (!current||!sameEvent(current,asDonor(donor,prefix)))) return;
    const restored=donor?{...part,notes:part.notes.map(x=>x.id===donor.id?donor:x)}:part;
    if (!permitted(project,restored,prefix,host) || (donor && !eligibleDonor(project,restored,prefix,host))) return;
    return {action:'restore' as const,prefix,host,donor};
  }
  const next=part.notes.filter(e=>e.id!==n.id && sameNoteLane(n,e) && Math.abs(e.start-end(n))<=EPS);
  if (next.length!==1 || records.length>=256 || !permitted(project,part,n,next[0])) return;
  const busy=new Set(records.filter(r=>r.partId===part.id).flatMap(r=>[r.prefix.id,r.host.id,r.donor?.id]));
  if (busy.has(n.id) || busy.has(next[0].id)) return;
  const donor=eligibleDonor(project,part,n,next[0]);
  return {action:'combine' as const,prefix:n,host:next[0],donor:donor && !busy.has(donor.id)?donor:undefined};
}

function updated(project:ScoreProject, partId:string, notes:NoteEvent[], records:Pair[]):ScoreProject {
  const analysis={...(project.source.analysis??{transforms:[]})};
  if (records.length) analysis.graceSpellings={version:VERSION,pairs:records}; else delete analysis.graceSpellings;
  const next={...project,source:{...project.source,analysis},parts:project.parts.map(p=>p.id===partId?{...p,notes}:p),updatedAt:new Date().toISOString()};
  const errors=validateProject(next);if(errors.length) throw Error(errors.join('\n'));
  return next;
}

export function applyRecognizedGrace(project:ScoreProject, selected:Selection, borrow:'following'|'previous'='following'):ScoreProject {
  const pair=graceEditFor(project,selected);
  if (pair?.action!=='combine') throw Error('不能无损地把这两个音写成倚音；原谱未改。');
  const part=project.parts.find(p=>p.id===selected.partId)!;
  const {prefix,host}=pair;
  const donor=borrow==='previous'?pair.donor:undefined;
  if (borrow==='previous' && !donor) throw Error('前面没有可安全借时的同声部音符；原谱未改。');
  const notes=part.notes.flatMap(n=>n===prefix?[asHost(prefix,host,donor)]:n===host?[]:n===donor?[asDonor(n,prefix)]:[n]);
  if (!soundsTheSame(project,part,notes)) throw Error('这段有持续音、力度或其它演奏关系，改写后回放会变化。原谱未改。');
  return updated(project,part.id,notes,[...(project.source.analysis?.graceSpellings?.pairs??[]),
    {partId:part.id,prefix:structuredClone(prefix),host:structuredClone(host),...(donor?{donor:structuredClone(donor)}:{})}]);
}

export function restoreRecognizedGrace(project:ScoreProject, selected:Selection):ScoreProject {
  const pair=graceEditFor(project,selected);
  if (pair?.action!=='restore') throw Error('没有可核对的原始两音，或这句已改动；未复原。');
  const part=project.parts.find(p=>p.id===selected.partId)!;
  const notes=part.notes.flatMap(n=>n.id===selected.noteId?[structuredClone(pair.prefix),structuredClone(pair.host)]:
    pair.donor && n.id===pair.donor.id?[structuredClone(pair.donor)]:[n]);
  if (!soundsTheSame(project,part,notes)) throw Error('这段后加的演奏记号会改变还原后的回放。原谱未改。');
  const records=project.source.analysis!.graceSpellings!.pairs.filter(s=>s.partId!==part.id || s.host.id!==selected.noteId);
  return updated(project,part.id,notes,records);
}
