import { checkedBranchScores, checkedDuetReview, isDuetSide, reviewBranchNames } from './branchScoreReview';
import { beatsPerBar } from './music';
import type { ConfirmedBranchPhrase, NoteEvent, ScorePart, ScoreProject, VocalReviewSide } from './types';

const version='listener-branch-phrases-1';
const eps=1e-6;
const stale='已选分轨或源谱发生变化。请回到「主旋律疑句」重新确认或移除这次选择。';
const touched=(n:{start:number;duration:number},lo:number,hi:number)=>n.start<hi-eps && n.start+n.duration>lo+eps;
const validSide=(v:unknown)=>v==='lead'||v==='backing'||v==='x'||v==='y';

export function validBranchReport(summary:unknown) {
  return Array.isArray(summary) && summary.length<=128 && summary.every(p=>p &&
    Number.isSafeInteger(p.firstBar) && Number.isSafeInteger(p.lastBar) && p.firstBar>=1 && p.lastBar>=p.firstBar &&
    p.lastBar<=2048 && p.lastBar-p.firstBar<4 && validSide(p.branch) &&
    Number.isSafeInteger(p.notes) && p.notes>0 && p.notes<=16_384);
}

export function validBranchChoices(value:unknown) {
  if (!value || typeof value!=='object') return false;
  const data=value as {version?:unknown;phrases?:ConfirmedBranchPhrase[]};
  if (data.version!==version || !Array.isArray(data.phrases) || data.phrases.length>128) return false;
  let end=0,total=0;
  return data.phrases.every(p=>{
    if (!p || !Number.isSafeInteger(p.firstBar) || !Number.isSafeInteger(p.lastBar) || p.firstBar<=end ||
        p.lastBar<p.firstBar || p.lastBar-p.firstBar>=4 || p.lastBar>2048 || !validSide(p.branch) ||
        typeof p.uploadSha256!=='string' || !/^[a-f0-9]{64}$/.test(p.uploadSha256) ||
        typeof p.sourceSnapshot!=='string' || p.sourceSnapshot.length>200_000 ||
        typeof p.branchSnapshot!=='string' || p.branchSnapshot.length>200_000) return false;
    end=p.lastBar;total+=p.sourceSnapshot.length+p.branchSnapshot.length;return total<=2_000_000;
  });
}

function decisions(project:ScoreProject):ConfirmedBranchPhrase[] {
  const saved=project.source.analysis?.confirmedBranchPhrases;
  if (saved===undefined) return [];
  if (!validBranchChoices(saved)) throw Error(stale);
  return saved.phrases;
}

function inspect(source:ScoreProject,first:number,last:number,side:VocalReviewSide) {
  if (!Number.isSafeInteger(first)||!Number.isSafeInteger(last)||first<1||last<first||last-first>=4||last>source.measures||!validSide(side))
    throw Error('请选择原曲总谱中连续的 1–4 小节。');
  const duet=isDuetSide(side)?checkedDuetReview(source):undefined;
  const kara=isDuetSide(side)?undefined:checkedBranchScores(source);
  const data=duet??kara, line=isDuetSide(side)?duet?.[side].notes:kara?.[side];
  const lead=source.parts.find(p=>p.id==='game-vocals' && p.role==='lead');
  if (!data || !line || !lead) throw Error(stale);
  const bar=beatsPerBar(source), lo=(first-1)*bar, hi=last*bar;
  const left=data.offsetSeconds+lo*60/data.bpm, right=data.offsetSeconds+hi*60/data.bpm;
  if (right<=0 || left>=data.durationSeconds || Math.min(right,source.originalAudio!.duration)>data.durationSeconds+.011)
    throw Error('候选没有覆盖整个选区，不能从未分析的录音补全 Solo。');
  const notes=line.filter(n=>touched(n,lo,hi));
  if (!notes.length) throw Error('没有可采用的识别音；空分轨不能认定为原唱休止。');
  if (notes.some(n=>n.start<lo-eps || n.start+n.duration>hi+eps)) {
    const from=1+Math.floor((notes[0].start+eps)/bar), tail=notes[notes.length-1];
    const to=Math.ceil((tail.start+tail.duration-eps)/bar);
    throw Error(`${reviewBranchNames[side]}有跨出选区的音，完整发音涉及第 ${Math.min(first,from)}–${Math.max(last,to)} 小节。请调整范围后重新试听；没有截断或采用。`);
  }
  const original=lead.notes.filter(n=>touched(n,lo,hi));
  const rejected=new Set((source.source.analysis?.leadOwnership?.intervals??[]).filter(i=>i.reason==='listener-rejected' || i.reason==='listener-track-held').flatMap(i=>i.noteIds));
  if (original.some(n=>n.origin!=='transcribed' || n.lyric || n.graceBefore?.length || n.articulation || n.ornament || n.fermata || n.slurTo || n.tieTo))
    throw Error('这句含有手改、歌词、连线或已写的装饰，不能用无词候选覆盖。');
  if (original.some(n=>(n.start<lo-eps || n.start+n.duration>hi+eps) && !rejected.has(n.id)))
    throw Error('原主线有尚未否决的跨界音。请扩大小节范围，不截断发音。');
  const oldIds=new Set(original.map(n=>n.id));
  if (lead.notes.some(n=>!oldIds.has(n.id) && ((n.tieTo && oldIds.has(n.tieTo)) || (n.slurTo && oldIds.has(n.slurTo)))))
    throw Error('这句承接了选区外的连线，请保留原谱或扩大范围。');
  const events=notes.map(n=>[n.id,n.midi,n.start,n.duration,n.sourceStartMs,n.sourceEndMs,...(n.vocalDelivery?[n.vocalDelivery]:[])]);
  const pick:ConfirmedBranchPhrase={firstBar:first,lastBar:last,branch:side,uploadSha256:data.uploadSha256,
    sourceSnapshot:JSON.stringify(original.map(n=>[n.id,n.midi,n.start,n.duration,n.origin,n.velocity,...(n.vocalDelivery?[n.vocalDelivery]:[])])),
    // Legacy KARA2 records have no stem IDs. Never reinterpret such a receipt as a new bound choice.
    branchSnapshot:JSON.stringify(duet && isDuetSide(side)?[duet.modelSha256,duet.receiptSha256,duet.sourceVocalSha256,duet[side].sha256,duet.notation,side,events]:
      kara?.stemSha256 && !isDuetSide(side)?['kara2-stem-1',kara.stemSha256.vocals,side,kara.stemSha256[side],events]:events)};
  if (pick.sourceSnapshot.length>200_000 || pick.branchSnapshot.length>200_000) throw Error('选区过密，请缩小到单句。');
  return {pick,oldIds,notes};
}

export function confirmBranchPhrase(source:ScoreProject,first:number,last:number,branch:VocalReviewSide):ScoreProject {
  const {pick}=inspect(source,first,last,branch);
  const all=decisions(source), other=all.filter(p=>p.firstBar!==first || p.lastBar!==last);
  if (other.some(p=>p.firstBar<=last && p.lastBar>=first)) throw Error('选区和另一段已选分轨重叠，请先移除原选择。');
  if (other.length>=128) throw Error('本工程已达到局部选线的上限。');
  const saved={version,phrases:[...other,pick].sort((a,b)=>a.firstBar-b.firstBar)} as const;
  if (!validBranchChoices(saved)) throw Error('局部主线选择过多或不完整，未保存。');
  return {...source,updatedAt:new Date().toISOString(),source:{...source.source,analysis:{...source.source.analysis!,confirmedBranchPhrases:saved}}};
}

export function forgetBranchPhrase(source:ScoreProject,first:number,last:number):ScoreProject {
  const all=decisions(source), phrases=all.filter(v=>v.firstBar!==first || v.lastBar!==last);
  if (phrases.length===all.length) return source;
  const analysis={...source.source.analysis!};
  if (phrases.length) analysis.confirmedBranchPhrases={version,phrases}; else delete analysis.confirmedBranchPhrases;
  return {...source,updatedAt:new Date().toISOString(),source:{...source.source,analysis}};
}

export function resolvedBranchPhrases(source:ScoreProject,part:ScorePart,eligible:NoteEvent[]) {
  let notes=eligible, previous=0;
  const applied:{firstBar:number;lastBar:number;branch:VocalReviewSide;notes:number}[]=[];
  const reserved=new Set(part.notes.map(n=>n.id));
  for (const saved of decisions(source)) {
    if (!saved || saved.firstBar<=previous) throw Error(stale);
    const {pick,oldIds,notes:line}=inspect(source,saved.firstBar,saved.lastBar,saved.branch);
    if (saved.uploadSha256!==pick.uploadSha256 || saved.sourceSnapshot!==pick.sourceSnapshot || saved.branchSnapshot!==pick.branchSnapshot) throw Error(stale);
    const added:NoteEvent[]=line.map(n=>({id:`chosen:${saved.branch}:${n.id}`,start:n.start,duration:n.duration,midi:n.midi,
      ...(n.vocalDelivery ? {vocalDelivery:n.vocalDelivery} : {}),velocity:.7,origin:'transcribed'}));
    if (added.some(n=>reserved.has(n.id))) throw Error(stale);
    added.forEach(n=>reserved.add(n.id));
    notes=[...notes.filter(n=>!oldIds.has(n.id)),...added].sort((a,b)=>a.start-b.start);
    previous=pick.lastBar;applied.push({firstBar:pick.firstBar,lastBar:pick.lastBar,branch:pick.branch,notes:added.length});
  }
  return {notes,applied};
}
