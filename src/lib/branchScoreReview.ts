import { beatsPerBar } from './music';
import type { BranchScoreReview, BranchWrittenNote, ScoreProject } from './types';

export type ReviewBranch = 'lead' | 'backing';
type Ready = Extract<BranchScoreReview,{status:'ready'}>;

function validLine(value:unknown, limit:number, duration:number): value is BranchWrittenNote[] {
  if (!Array.isArray(value) || value.length>16_384) return false;
  const seen = new Set<string>();
  let end=0;
  return value.every(n=>{
    if (!n || typeof n.id!=='string' || !n.id.length || n.id.length>1000 || seen.has(n.id) ||
        !Number.isInteger(n.midi) || n.midi<0 || n.midi>127 || !Number.isFinite(n.start) ||
        n.start<0 || n.start<end-1e-6 || !Number.isFinite(n.duration) || n.duration<=0 ||
        n.start+n.duration>limit+1e-6 || !Number.isSafeInteger(n.sourceStartMs) || !Number.isSafeInteger(n.sourceEndMs) ||
        n.sourceStartMs<0 || n.sourceEndMs<=n.sourceStartMs || n.sourceEndMs>Math.round(duration*1000)) return false;
    end=n.start+n.duration;seen.add(n.id);return true;
  });
}

export function checkedBranchScores(source:ScoreProject): Ready | undefined {
  const analysis=source.source.analysis, data=analysis?.branchScoreReview, audio=source.originalAudio;
  const anchor=analysis?.leadEventAnchors;
  if (source.source.kind!=='audio' || data?.version!=='vocal-branch-scores-1' || data.status!=='ready' ||
      !audio || !Number.isFinite(audio.duration) || !Number.isFinite(data.durationSeconds) || data.durationSeconds<=0 ||
      data.durationSeconds>audio.duration+.011 || !Number.isFinite(data.bpm) || data.bpm<=0 ||
      !Number.isFinite(audio.tempo) || Math.abs(data.bpm-audio.tempo!)>.00001 || Math.abs(data.bpm-source.tempo)>.00001 ||
      !Number.isFinite(data.offsetSeconds) || !Number.isFinite(audio.offsetSeconds) || Math.abs(data.offsetSeconds-audio.offsetSeconds)>.00001 ||
      !Array.isArray(data.timeSignature) || data.timeSignature.length!==2 || !data.timeSignature.every((v,i)=>v===source.timeSignature[i]) ||
      data.key!==source.key || typeof data.uploadSha256!=='string' || !/^[a-f0-9]{64}$/.test(data.uploadSha256) ||
      (anchor!==undefined && (anchor.version!=='lead-event-anchors-1' || anchor.uploadSha256!==data.uploadSha256)) ||
      source.parts.some(p=>p.symbols?.some(s=>s.tool.startsWith('tempo-')))) return;
  const max=source.measures*beatsPerBar(source);
  if (validLine(data.lead,max,data.durationSeconds) && validLine(data.backing,max,data.durationSeconds)) return data;
}

/** Detached playback/engraving material. Never register a proposed branch as a project part. */
export function branchScoreProject(source:ScoreProject, data:Ready, side:ReviewBranch): ScoreProject {
  const label=side==='lead'?'主唱分轨':'伴唱分轨';
  return {version:1,id:`review-${side}`,title:'',composer:'',createdAt:source.createdAt,updatedAt:source.updatedAt,
    key:data.key,timeSignature:data.timeSignature,tempo:data.bpm,measures:source.measures,chords:[],
    source:{kind:'manual',warnings:[]},parts:[{id:`branch-${side}`,name:label,shortName:'',clef:'treble',role:'lead',
      program:52,instrument:'choir_aahs',color:'#55463d',muted:false,solo:false,volume:.92,pan:0,
      notes:data[side].map(({id,midi,start,duration})=>({id,midi,start,duration,velocity:.7,origin:'transcribed'}))}]};
}
