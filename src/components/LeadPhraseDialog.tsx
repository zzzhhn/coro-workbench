import { useEffect, useMemo, useRef, useState } from 'react';
import Modal from './Modal';
import { PlaybackEngine } from '../lib/audio';
import { isolatedLeadAudioUrl, isolatedBackingAudioUrl, leadPhraseReasonLabels, originalPhraseAudioUrl, recordingBeatRange, selectedListeningRange, selectLeadPhraseCards, separatorConflictClips, separatorConflictOf } from '../lib/leadPhraseReview';
import { resolveLocalAsset, verifiedBranchRecording } from '../lib/projectBundle';
import { branchRecordingIdentity } from '../lib/branchRecordingIdentity';
import type { ScoreProject, VocalReviewSide } from '../lib/types';
import { audioLeadOwnership, heldLeadTrackId, leadOwnershipForPart } from '../lib/leadOwnership';
import { beatsPerBar, pitchName } from '../lib/music';
import { pairAudition, selectNotationPairs, type ReviewedPair } from '../lib/notationPairReview';
import { branchScoreProject, checkedBranchScores, checkedDuetReview, reviewBranchNames, vocalLineProject } from '../lib/branchScoreReview';
import BranchScorePair, { type ReviewListenMode } from './BranchScorePair';
import './lead-phrase.css';

const labels = { original: '原唱', lead: '分离主唱', backing: '分离伴唱', score: '当前 Solo' };
type Mode = keyof typeof labels;
type ListenMode = Mode | ReviewListenMode | 'pair-raw' | 'pair-merged';
type ListeningSpan = Pick<ReturnType<typeof selectLeadPhraseCards>[number], 'id' | 'startBeat' | 'endBeat' | 'startSeconds' | 'endSeconds'>;
type Session = { id: string; mode: ListenMode; beat: number; started: boolean };

/** Listening only. The source document, including its score and global transport position, is never edited. */
export default function LeadPhraseDialog({ source, onClose, initialRange, initialScores=false, onReject, onTrackHold, onForgetRecalled, onChoose, onForgetChoice, onArrangeChoice }: {
  source: ScoreProject; onClose: () => void; initialRange?: [number,number]; initialScores?:boolean; onReject?: (first:number,last:number) => void; onForgetRecalled?: () => void;
  onChoose?:(first:number,last:number,branch:VocalReviewSide)=>void; onForgetChoice?:(first:number,last:number)=>void;
  onTrackHold?:(hold:boolean)=>void;
  onArrangeChoice?:()=>void;
}) {
  const review = source.source.analysis?.leadPhraseReview;
  const cards = selectLeadPhraseCards(source);
  const crosscheck=separatorConflictOf(source), crossClips=separatorConflictClips(source);
  const [expandedCross,setExpandedCross]=useState(false);
  const [showScores,setShowScores]=useState(initialScores);
  const [pendingChoice,setPendingChoice]=useState<{source:ScoreProject;first:number;last:number;branch:VocalReviewSide}>();
  const [choiceMessage,setChoiceMessage]=useState('');
  const kara=useMemo(()=>checkedBranchScores(source),[source]);
  const recordingIds=useMemo(()=>{try { return branchRecordingIdentity(source); } catch { return null; }},[source]);
  const duet=useMemo(()=>checkedDuetReview(source),[source]);
  const [group,setGroup]=useState<'duet'|'kara'>(()=>duet?'duet':'kara');
  const usingDuet=!!duet && (group==='duet' || !kara);
  const branchData=usingDuet?duet:kara;
  const branchProjects=useMemo<Partial<Record<VocalReviewSide,ScoreProject>>>(()=>({
    ...(kara && {lead:branchScoreProject(source,kara,'lead'),backing:branchScoreProject(source,kara,'backing')}),
    ...(duet && {x:vocalLineProject(source,duet,'x',duet.x.notes),y:vocalLineProject(source,duet,'y',duet.y.notes)}),
  }),[source,kara,duet]);
  const part = source.parts.find(p => p.id === (review?.partId ?? 'game-vocals'));
  const ownership = leadOwnershipForPart(source,part?.id);
  const trackHeld = !!heldLeadTrackId(audioLeadOwnership(source));
  const recalled = new Set(ownership?.intervals.flatMap(i => i.reason === 'listener-rejected' && i.via === 'identical-upload' ? i.noteIds : [])).size;
  const changed = new Set(ownership?.intervals.flatMap(i => i.reason === 'reanalysis-changed' ? i.noteIds : [])).size;
  const bar = beatsPerBar(source);
  const disputes = source.source.analysis?.leadIdentityDisputes;
  const competing = disputes?.version==='lead-identity-disputes-1' && disputes.partId===part?.id && Array.isArray(disputes.intervals)
    ? disputes.intervals.filter(x=>x?.reason==='competing-line' && Number.isFinite(x.startBeat) && Number.isFinite(x.endBeat) &&
        x.startBeat>=0 && x.endBeat>x.startBeat && x.endBeat<=source.measures*bar+.001) : [];
  const [bars,setBars] = useState<[string,string]>(()=>[String(initialRange?.[0]??1),String(initialRange?.[1]??1)]);
  const [feedback,setFeedback] = useState('');
  const selection = selectedListeningRange(source,Number(bars[0]),Number(bars[1]));
  const pairRows = useMemo(() => selectNotationPairs(source, Number(bars[0]), Number(bars[1])), [source, bars]);
  const pending=pendingChoice?.source===source && pendingChoice.first===Number(bars[0]) && pendingChoice.last===Number(bars[1]) ? pendingChoice : undefined;
  const localDuetUrl=(v?:string)=>v && /^local:bundle-[a-z0-9-]+$/i.test(v)?v:undefined;
  const urls = { original: originalPhraseAudioUrl(source), lead: recordingIds===null?undefined:isolatedLeadAudioUrl(source), backing: recordingIds===null?undefined:isolatedBackingAudioUrl(source),
    x:localDuetUrl(duet?.x.audioUrl),y:localDuetUrl(duet?.y.audioUrl) };
  const engine = useRef<PlaybackEngine | undefined>(undefined);
  const session = useRef<Session | undefined>(undefined);
  const owned = useRef(new Set<string>());
  const branchRecordings = useRef(new Map<string,string>());
  const [active, setActive] = useState<Session>();
  const [error, setError] = useState('');
  const [failed, setFailed] = useState<Partial<Record<ListenMode, boolean>>>({});
  const stop = () => { session.current = undefined; engine.current?.pause(); setActive(undefined); };
  useEffect(() => {
    const player = new PlaybackEngine(); engine.current = player;
    const unsubscribe = player.subscribe(({ playing, beat }) => {
      const s = session.current;
      if (!s) return;
      if (playing) { s.beat = beat; if (!s.started) { s.started = true; setActive({ ...s }); } }
      else if (s.started) { session.current = undefined; setActive(undefined); }
    });
    const hidden = () => { if (document.hidden) stop(); };
    document.addEventListener('visibilitychange',hidden);
    return () => { document.removeEventListener('visibilitychange',hidden); session.current=undefined; unsubscribe(); player.dispose(); engine.current=undefined;
      for (const u of owned.current) URL.revokeObjectURL(u); owned.current.clear(); branchRecordings.current.clear(); };
  }, []);

  async function hear(phrase: ListeningSpan, mode: ListenMode, pair?: ReviewedPair) {
    const player = engine.current; if (!player) return;
    const previous = session.current;
    if (previous?.id === phrase.id && previous.mode === mode) { stop(); return; }
    const bounds = recordingBeatRange(source,phrase);
    const start = Math.max(phrase.startBeat,bounds.startBeat), end = Math.min(phrase.endBeat,bounds.endBeat);
    const beat = !pair && previous?.id === phrase.id && previous.beat >= start && previous.beat < end ? previous.beat : start;
    stop(); setError('');
    const s: Session = { id:phrase.id,mode,beat,started:false }; session.current=s; setActive({...s});
    try {
      let url: string | undefined;
      if (mode==='lead' || mode==='backing' || mode==='original' || mode==='x' || mode==='y') {
        const value = urls[mode]; if (!value) throw Error('音源缺失，不能进行录音对照。');
        const expected=mode==='x'||mode==='y'?duet?.[mode].sha256:
          mode==='lead'||mode==='backing'?recordingIds?.[mode]:duet?.originalAudioSha256;
        const cacheKey=`${mode}|${expected??'legacy'}|${value}`;
        const cached=branchRecordings.current.get(cacheKey);
        if (!cached && expected) {
          const blob=await verifiedBranchRecording(value,expected);
          if (session.current!==s) return;
          url=URL.createObjectURL(blob);
        } else url = cached ?? (value.startsWith('local:') ? await resolveLocalAsset(value) : value);
        const created=!cached && (expected || value.startsWith('local:')) && url.startsWith('blob:');
        if (session.current!==s) { if (created) URL.revokeObjectURL(url); return; }
        if (created) { owned.current.add(url);branchRecordings.current.set(cacheKey,url); }
      }
      if (mode==='score' && !part) throw Error('工程缺少主旋律声部。');
      const branch=mode.endsWith('-score')?mode.slice(0,-6) as VocalReviewSide:undefined;
      const branchScore=branch && branchProjects[branch];
      if (branch && !branchScore) throw Error('分轨识别谱缺失。');
      const pairMode=mode==='pair-raw'||mode==='pair-merged';
      if (pairMode && !pair) throw Error('合并的原始事件无法核对。');
      const score = pairMode ? pairAudition(source,pair!,mode==='pair-raw'?'raw':'merged') : branchScore ?? (mode==='score' && part ? { ...source, parts:[{ ...part, notes:ownership?.eligibleNotes ?? part.notes, muted:false,solo:false,program:52,instrument:'choir_aahs',volume:.92,pan:0 }] } : source);
      await player.play(score,{mode:pairMode || branch || mode==='score'?'score':'source',sourceUrl:url,startBeat:beat,stopAt:end,
        loop:false,loopStart:start,loopEnd:end,countIn:false,metronome:false});
    } catch (cause) {
      if (session.current===s) { stop(); if(mode in urls) setFailed(old=>({...old,[mode]:true}));
        setError(cause instanceof Error && cause.message.includes('指纹') ? '录音指纹不符：这一路不是识谱时的文件。没有改播其他音轨。' : '这个音源未能播放。请检查本机素材或音频输出；没有改播其他音轨。'); }
    }
  }
  function listeningButtons(p?: ListeningSpan) {
    return <div className="lead-phrase-buttons">{(Object.keys(labels) as Mode[]).map(m=>{
      const on=!!p && active?.id===p.id && active.mode===m;
      return <button type="button" className="secondary-button" key={m} aria-pressed={on}
        disabled={!p || (m==='score' ? !part || !!ownership?.choiceError || (trackHeld && !ownership?.eligibleNotes.some(n=>n.midi!==null && n.velocity>0 && n.start<p.endBeat && n.start+n.duration>p.startBeat)) : !urls[m] || failed[m])} onClick={()=>p && void hear(p,m)}>{on?(active.started?'停止':'取消载入')+' · ':''}{labels[m]}</button>;
    })}</div>;
  }
  return <Modal title="主旋律疑句" onClose={onClose} wide><section className="lead-phrase-review">
    <p>来源于总人声的转写未必都是主唱。{review && `${review.coverage.totalNotes} 个音中，${review.coverage.inspectedNotes} 个有足够的音高轮廓可供比对；`}没有提示不等于已核准。</p>
    {onTrackHold && source.source.kind==='audio' && part?.id==='game-vocals' && part.role==='lead' && <section className="branch-choice-list" aria-label="整条主线的排练状态">
      <strong>{trackHeld ? '这版自动主线已停用' : '整条主线都不适合排练？'}</strong>
      <p>{trackHeld ? '新 Solo 只采用你明确选过的分句或另写的音；原来的逐句否决仍有效。' : '总人声只转写一条线，不按成员分轨。不同人接唱时可以跟到下一位；同时唱时也可能跟到和声。停用后不自动换另一轨。'}原谱和已有编配都保留。</p>
      <button className="secondary-button" type="button" onClick={()=>{stop();setPendingChoice(undefined);setChoiceMessage('');try{onTrackHold(!trackHeld);}catch(e){setChoiceMessage(e instanceof Error?e.message:'无法更改整轨状态。');}}}>{trackHeld?'恢复这版自动主线':'停用这版自动主线'}</button>
    </section>}
    {!!ownership?.omittedNoteIds.size && <p>当前自动 Solo 有 {ownership.omittedNoteIds.size} 个识别音未分配。原曲总谱上的音符保持原样，空位不是原唱休止的证据。</p>}
    {(recalled>0 || changed>0) && <p>同一文件重传：{recalled>0 && `${recalled} 个音与先前否决的演唱起止、音高完全相同，沿用了你的决定。`}
      {changed>0 && `${changed} 个新识别音与先前否决的时段重叠，暂不自动分配。你没有否决这些新音，可以单独试唱。`}
      {onForgetRecalled && <button type="button" className="text-button" onClick={()=>{stop();onForgetRecalled();setFeedback('已取消沿用；没有改动本次单独标记的音或原工程。');}}>取消沿用上次否决</button>}</p>}
    {disputes?.version==='lead-identity-disputes-1' && <details><summary>竞争声线检查 · {competing.length} 处成句提示</summary>
      {Number.isSafeInteger(disputes.coverage?.testedNotes) && Number.isSafeInteger(disputes.coverage?.conflictNotes) && <p>检查了 {disputes.coverage.testedNotes} 个与伴唱重合的候选音，其中 {disputes.coverage.conflictNotes} 个有其他音高线索。没有成句提示不代表已经确认主唱。</p>}
      {!!competing.length && <ul>{competing.map((x,i)=><li key={i}>第 {Math.floor(x.startBeat/bar)+1}–{Math.ceil(x.endBeat/bar)} 小节：两个声部都可能在唱，不自动改选。</li>)}</ul>}</details>}
    {ownership?.choiceError && <p role="alert">{ownership.choiceError}</p>}
    {Array.isArray(source.source.analysis?.confirmedBranchPhrases?.phrases) && source.source.analysis.confirmedBranchPhrases.phrases.length>0 && <div className="branch-choice-list" aria-label="已选的局部主线">
      {source.source.analysis.confirmedBranchPhrases.phrases.map(p=><div key={`${p.firstBar}-${p.lastBar}`}>第 {p.firstBar}–{p.lastBar} 小节 · 已选{reviewBranchNames[p.branch]}
        {onForgetChoice && <button className="text-button" type="button" onClick={()=>{stop();setPendingChoice(undefined);onForgetChoice(p.firstBar,p.lastBar);setChoiceMessage('已移除分轨选择，原识别音上的否决仍保留。');}}>移除这句选择</button>}</div>)}
      {onArrangeChoice && !ownership?.choiceError && <button type="button" className="secondary-button" onClick={()=>{stop();onArrangeChoice();}}>下一步：打开编配设置</button>}</div>}
    {branchData && <section className="branch-review" aria-label="分轨识谱审阅">
      <button className="secondary-button" type="button" aria-expanded={showScores} onClick={()=>{stop();setPendingChoice(undefined);setShowScores(!showScores);}}>按小节对照两条分轨谱</button>
      {showScores && <div>{duet && <><div className="lead-phrase-buttons" role="group" aria-label="分轨来源">
        {([['duet','MedleyVox · 研究甲乙'],['kara','KARA2 · 主伴分支']] as const).filter(([k])=>k==='duet'||kara).map(([k,label])=><button type="button" className="secondary-button" key={k} aria-pressed={(usingDuet?'duet':'kara')===k}
          onClick={()=>{stop();setPendingChoice(undefined);setChoiceMessage('');setError('');setGroup(k);}}>{label}</button>)}</div>
        {usingDuet && <p>甲、乙是同一总人声的两路研究输出，没有主次之分。与 KARA2 的主伴分支不是同一对录音。</p>}</>}
        {!usingDuet && kara && <small>{recordingIds ? 'KARA2 录音在播放前逐路核对来源；这不证明哪一路是主唱。' : '旧版工程未记录 KARA2 两路的录音指纹：可以试听，但无法逐路核对是否与识谱输入相同。'}</small>}
        <p>选择 1–4 小节，看这两条线实际被写成了什么。</p><div className="lead-phrase-buttons">
        {['看谱起始小节','看谱结束小节'].map((label,i)=><label key={label}>{label}<input aria-label={label} type="number" min="1" max={source.measures} value={bars[i]}
          onChange={e=>{stop();setPendingChoice(undefined);setChoiceMessage('');setBars(i?[bars[0],e.target.value]:[e.target.value,bars[1]]);setFeedback('');}}/></label>)}</div>
        {selection && branchData && selection.startSeconds<branchData.durationSeconds && Number(bars[1])-Number(bars[0])<4
          ? <BranchScorePair rows={(usingDuet?['x','y'] as const:['lead','backing'] as const).map(side=>({side,score:branchProjects[side]!,audioAvailable:!!urls[side]&&!failed[side]}))} first={Number(bars[0])} last={Number(bars[1])}
              active={active?.id===selection.id?active.mode:undefined}
              originalAvailable={!!urls.original && !failed.original}
              onConsider={onChoose?(branch)=>{stop();setChoiceMessage('');setPendingChoice({source,branch,first:Number(bars[0]),last:Number(bars[1])});}:undefined}
              onHear={m=>{const endSeconds=Math.min(selection.endSeconds,branchData.durationSeconds);void hear({...selection,endSeconds,endBeat:Math.min(selection.endBeat,(endSeconds-branchData.offsetSeconds)*branchData.bpm/60)},m);}}/>
          : <p>请选择已分析录音覆盖的连续 1–4 小节。</p>}
        {pending && onChoose && <div className="branch-choice-confirm" role="group" aria-label="确认局部主线">
          <strong>下一版 Solo 的第 {pending.first}–{pending.last} 小节，采用{reviewBranchNames[pending.branch]}的唱谱？</strong>
          <p>确认的是刚才谱上的音高和时值，不只是音色。这是无词候选。原曲总谱、已有编配和锁定段落都不改。</p>
          <div className="lead-phrase-buttons"><button type="button" className="secondary-button" onClick={()=>{stop();try{onChoose(pending.first,pending.last,pending.branch);setChoiceMessage('已记录。下一次生成时用于这句；尚未更改已有编配。');}catch(e){setChoiceMessage(e instanceof Error?e.message:'未能采用这句。');}setPendingChoice(undefined);}}>确认用于下次 Solo</button>
          <button type="button" className="text-button" onClick={()=>setPendingChoice(undefined)}>先不采用</button></div></div>}</div>}
    </section>}
    {choiceMessage && <p role="status">{choiceMessage}</p>}
    {pairRows.length>0 && <section className="notation-pair-review" aria-label="总人声记谱合并对照">
      <h3>这句在转谱时合并过两个音</h3>
      <p>这里看的是总人声，不是甲、乙分轨。先听原录音，再比较两种唱法。两段合成都用录音里的起止和同一音色，不用谱面量化后的拍位。</p>
      {pairRows.map(row=>{
        const span={id:row.clipId,startBeat:row.startBeatOnRecording,endBeat:row.endBeatOnRecording,startSeconds:row.startSeconds,endSeconds:row.endSeconds};
        return <div key={row.clipId} className="pair-observation">
          <strong>第 {1+Math.floor(row.startBeat/bar)} 小节 · {(row.raw[0].startMs/1000).toFixed(2)}–{(row.raw[1].endMs/1000).toFixed(2)} 秒</strong>
          <p>GAME 原读 {pitchName(row.raw[0].midi)} → {pitchName(row.raw[1].midi)}；合并后写作 {pitchName(row.midi)}。
            {ownership?.omittedNoteIds.has(row.noteId) ? '这个原识别音已暂不分给 Solo。' : '这次合并不代表歌手已核准。'}试听不恢复音符或更改主线。</p>
          <div className="lead-phrase-buttons" role="group" aria-label="原录音与合并写法试听">
            {([['original','听这一处原录音'],['pair-raw','听模型原读的两音'],['pair-merged','听合并的一音']] as const).map(([mode,text])=>
              <button key={mode} type="button" className="secondary-button" disabled={mode==='original'&&(!urls.original||failed.original)}
                aria-pressed={active?.id===row.clipId&&active.mode===mode} onClick={()=>void hear(span,mode,row)}>{text}</button>)}
          </div></div>;
      })}</section>}
    {!kara && source.source.analysis?.branchScoreReview && <p>两条 KARA2 分轨谱未能核对，或谱面已不是识别时的调号和时钟。没有使用旧谱替代。</p>}
    {!duet && source.source.analysis?.anonymousDuetReview && <p>研究甲乙的录音身份或记谱时钟未能核对，不能用它们替换 Solo。</p>}
    {crosscheck?.status==='checked' && <section aria-label="两种分离器交叉核对">
      <h3>两种分离器交叉核对</h3>
      <p>在 {crosscheck.durationSeconds.toFixed(1)} 秒素材中，有 {crosscheck.covered.reduce((s,[a,b])=>s+b-a,0).toFixed(1)} 秒得到两个不同窗口的复测。{crossClips.length?`发现 ${crossClips.length} 处把同一声音分到相反声部。`:'覆盖范围内未发现可重复的交换。'}这不证明哪一轨是主唱。</p>
      {crossClips.slice(0,expandedCross?crossClips.length:3).map(c=><div className="crosscheck-phrase" key={c.id}>
        <strong>第 {c.startBar}{c.startBar!==c.endBar?`–${c.endBar}`:''} 小节</strong> · {c.startSeconds.toFixed(2)}–{c.endSeconds.toFixed(2)} 秒
        {listeningButtons(c)}
        {branchData && <button className="text-button" type="button" onClick={()=>{stop();setPendingChoice(undefined);setChoiceMessage('');setBars([String(c.startBar),String(Math.min(c.endBar,c.startBar+3))]);setFeedback('');setShowScores(true);document.querySelector('.branch-review')?.scrollIntoView({block:'nearest'});}}>看这句的分轨谱</button>}
      </div>)}
      {crossClips.length>3 && <button type="button" className="text-button" onClick={()=>setExpandedCross(v=>!v)}>{expandedCross?'收起':'显示其余交叉分歧'}</button>}
    </section>}
    {(crosscheck?.status==='failed' || crosscheck?.status==='unavailable') && <p>所选交叉核对未完成；没有用单个分离器的结果冒充双重检查。</p>}
    {!cards.length && !crossClips.length && <p role="status">当前没有可提示的疑句。</p>}
    {cards.map((p,i)=><article key={p.id} aria-label={`疑句 ${i+1}`}><small>优先核对 {i+1} · {p.reasonCodes.map(k=>leadPhraseReasonLabels[k]).join(' / ')}</small>
      <h3>第 {p.startBar}{p.endBar!==p.startBar?`–${p.endBar}`:''} 小节</h3>
      {listeningButtons(p)}
      <details><summary>为什么提示这一句</summary><ul>{p.evidence.map((text,j)=><li key={j}>{text}</li>)}</ul></details>
    </article>)}
    <p>「分离主唱」「分离伴唱」是模型给分轨起的名字，两边都可能有主旋律。每次只播一轨。</p>
    {(!urls.original || !urls.lead || !urls.backing) && <p>{!urls.original?'此工程没有原唱素材。':''}{!urls.lead?'没有可用的分离主唱。':''}{!urls.backing?'没有可用的分离伴唱。':''}不能用合成音替代录音。</p>}
    {error && <p role="alert">{error}</p>}{Object.values(failed).some(Boolean) && <button type="button" className="text-button" onClick={()=>{setFailed({});setError('');}}>重新检查音源</button>}
    {onReject && part && <details className="phrase-feedback"><summary>这一段跟错了声音？</summary>
      <p>标记原谱小节后，新编配不会把其中的识别音交给 Solo；原谱和已有编配不变。可撤销。</p>
      <div className="lead-phrase-buttons">{['起始小节','结束小节'].map((label,i)=><label key={label}>{label}<input type="number" min={1} max={source.measures} value={bars[i]} onChange={e=>{stop();setPendingChoice(undefined);setChoiceMessage('');setBars(i?[bars[0],e.target.value]:[e.target.value,bars[1]]);setFeedback('');}}/></label>)}</div>
      <div role="group" aria-label="所选小节试听">{listeningButtons(selection)}</div>
      {!selection && <p>这组小节没有可试听的区间，请检查起止小节及录音范围。</p>}
      <button type="button" className="secondary-button" onClick={()=>{try{stop();onReject(Number(bars[0]),Number(bars[1]));setFeedback(`已标记第 ${bars[0]}–${bars[1]} 小节，下次编配生效。`);}catch(e){setFeedback(e instanceof Error?e.message:'未能标记。');}}}>不把这些识别音当主唱</button>
      <p role="status">{feedback}</p></details>}
    <div className="modal-actions"><button className="secondary-button" onClick={onClose}>回到乐谱</button></div>
  </section></Modal>;
}
