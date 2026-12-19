import { beatsPerBar } from './music';
import { branchRecordingIdentity } from './branchRecordingIdentity';
import type { AnonymousDuetReview, BranchScoreReview, BranchWrittenNote, ScoreProject, VocalReviewSide } from './types';

export type ReviewBranch = 'lead' | 'backing';
type Ready = Extract<BranchScoreReview,{status:'ready'}>;
type ReviewClock=Pick<Ready,'uploadSha256'|'durationSeconds'|'bpm'|'offsetSeconds'|'timeSignature'|'key'>;
const digest=(v:unknown):v is string=>typeof v==='string' && /^[a-f0-9]{64}$/.test(v);
export const reviewBranchNames={lead:'主唱分轨',backing:'伴唱分轨',x:'研究甲路',y:'研究乙路'} as const;
export const isDuetSide=(side:VocalReviewSide):side is 'x'|'y'=>side==='x'||side==='y';
export const duetModelSha='a30664172d0feb8875e1672be5bb6073a97aa8f3bcaa33255f540d4a1e8396f6';

function validLine(value:unknown, limit:number, duration:number): value is BranchWrittenNote[] {
  if (!Array.isArray(value) || value.length>16_384) return false;
  const seen = new Set<string>();
  let end=0;
  return value.every(n=>{
    if (!n || typeof n.id!=='string' || !n.id.length || n.id.length>1000 || seen.has(n.id) ||
        (n.vocalDelivery !== undefined && n.vocalDelivery !== 'spoken') ||
        !Number.isInteger(n.midi) || n.midi<0 || n.midi>127 || !Number.isFinite(n.start) ||
        n.start<0 || n.start<end-1e-6 || !Number.isFinite(n.duration) || n.duration<=0 ||
        n.start+n.duration>limit+1e-6 || !Number.isSafeInteger(n.sourceStartMs) || !Number.isSafeInteger(n.sourceEndMs) ||
        n.sourceStartMs<0 || n.sourceEndMs<=n.sourceStartMs || n.sourceEndMs>Math.round(duration*1000)) return false;
    end=n.start+n.duration;seen.add(n.id);return true;
  });
}

function matchesClock(source:ScoreProject,data:ReviewClock) {
  const audio=source.originalAudio, anchor=source.source.analysis?.leadEventAnchors;
  if (source.source.kind!=='audio' || !audio || !Number.isFinite(audio.duration) || !Number.isFinite(data.durationSeconds) || data.durationSeconds<=0 ||
      data.durationSeconds>audio.duration+.011 || !Number.isFinite(data.bpm) || data.bpm<=0 ||
      !Number.isFinite(audio.tempo) || Math.abs(data.bpm-audio.tempo!)>.00001 || Math.abs(data.bpm-source.tempo)>.00001 ||
      !Number.isFinite(data.offsetSeconds) || !Number.isFinite(audio.offsetSeconds) || Math.abs(data.offsetSeconds-audio.offsetSeconds)>.00001 ||
      !Array.isArray(data.timeSignature) || data.timeSignature.length!==2 || !data.timeSignature.every((v,i)=>v===source.timeSignature[i]) ||
      data.key!==source.key || typeof data.uploadSha256!=='string' || !/^[a-f0-9]{64}$/.test(data.uploadSha256) ||
      (anchor!==undefined && (anchor.version!=='lead-event-anchors-1' || anchor.uploadSha256!==data.uploadSha256)) ||
      source.parts.some(p=>p.symbols?.some(s=>s.tool.startsWith('tempo-')))) return false;
  return true;
}

export function checkedBranchScores(source:ScoreProject): Ready | undefined {
  const data=source.source.analysis?.branchScoreReview;
  if (data?.version!=='vocal-branch-scores-1' || data.status!=='ready' || !matchesClock(source,data)) return;
  try { branchRecordingIdentity(source); } catch { return; }
  const max=source.measures*beatsPerBar(source);
  if (validLine(data.lead,max,data.durationSeconds) && validLine(data.backing,max,data.durationSeconds)) return data;
}

export function checkedDuetReview(source:ScoreProject):AnonymousDuetReview|undefined {
  const d=source.source.analysis?.anonymousDuetReview, anchor=source.source.analysis?.leadEventAnchors;
  if (!d || d.version!=='anonymous-duet-review-1' || d.modelSha256!==duetModelSha || !anchor || anchor.partId!=='game-vocals' ||
      !matchesClock(source,d) || !digest(d.originalAudioSha256) || !digest(d.sourceVocalSha256) || !digest(d.receiptSha256) ||
      typeof d.notation!=='string' || !d.notation.length || d.notation.length>100 ||
      !d.x || !d.y || !digest(d.x.sha256) || !digest(d.y.sha256) ||
      new Set([d.sourceVocalSha256,d.x.sha256,d.y.sha256]).size!==3) return;
  const max=source.measures*beatsPerBar(source);
  if (validLine(d.x.notes,max,d.durationSeconds) && validLine(d.y.notes,max,d.durationSeconds)) return d;
}

/** Detached playback/engraving material. Never register a proposed branch as a project part. */
export function branchScoreProject(source:ScoreProject, data:Ready, side:ReviewBranch): ScoreProject {
  return vocalLineProject(source,data,side,data[side]);
}

export function vocalLineProject(source:ScoreProject,data:ReviewClock,side:VocalReviewSide,notes:BranchWrittenNote[]):ScoreProject {
  const label=reviewBranchNames[side];
  return {version:1,id:`review-${side}`,title:'',composer:'',createdAt:source.createdAt,updatedAt:source.updatedAt,
    key:data.key,timeSignature:data.timeSignature,tempo:data.bpm,measures:source.measures,chords:[],
    source:{kind:'manual',warnings:[]},parts:[{id:`branch-${side}`,name:label,shortName:'',clef:'treble',role:'lead',
      program:52,instrument:'choir_aahs',color:'#55463d',muted:false,solo:false,volume:.92,pan:0,
      notes:notes.map(({id,midi,start,duration,vocalDelivery})=>({id,midi,start,duration,velocity:.7,origin:'transcribed',
        ...(vocalDelivery ? {vocalDelivery} : {})}))}]};
}
