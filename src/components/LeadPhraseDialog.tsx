import { useEffect, useMemo, useRef, useState } from 'react';
import Modal from './Modal';
import { PlaybackEngine } from '../lib/audio';
import { isolatedLeadAudioUrl, isolatedBackingAudioUrl, leadPhraseReasonLabels, originalPhraseAudioUrl, recordingBeatRange, selectedListeningRange, selectLeadPhraseCards, separatorConflictClips, separatorConflictOf } from '../lib/leadPhraseReview';
import { resolveLocalAsset } from '../lib/projectBundle';
import type { ScoreProject } from '../lib/types';
import { leadOwnershipForPart } from '../lib/leadOwnership';
import { beatsPerBar } from '../lib/music';
import { branchScoreProject, checkedBranchScores, type ReviewBranch } from '../lib/branchScoreReview';
import BranchScorePair from './BranchScorePair';
import './lead-phrase.css';

const labels = { original: '原唱', lead: '分离主唱', backing: '分离伴唱', score: '当前 Solo' };
type Mode = keyof typeof labels;
type ListenMode = Mode | 'lead-score' | 'backing-score';
type ListeningSpan = Pick<ReturnType<typeof selectLeadPhraseCards>[number], 'id' | 'startBeat' | 'endBeat' | 'startSeconds' | 'endSeconds'>;
type Session = { id: string; mode: ListenMode; beat: number; started: boolean };

/** Listening only. The source document, including its score and global transport position, is never edited. */
export default function LeadPhraseDialog({ source, onClose, initialRange, initialScores=false, onReject, onForgetRecalled, onChoose, onForgetChoice, onArrangeChoice }: {
  source: ScoreProject; onClose: () => void; initialRange?: [number,number]; initialScores?:boolean; onReject?: (first:number,last:number) => void; onForgetRecalled?: () => void;
  onChoose?:(first:number,last:number,branch:ReviewBranch)=>void; onForgetChoice?:(first:number,last:number)=>void;
  onArrangeChoice?:()=>void;
}) {
  const review = source.source.analysis?.leadPhraseReview;
  const cards = selectLeadPhraseCards(source);
  const crosscheck=separatorConflictOf(source), crossClips=separatorConflictClips(source);
  const [expandedCross,setExpandedCross]=useState(false);
  const [showScores,setShowScores]=useState(initialScores);
  const [pendingChoice,setPendingChoice]=useState<{source:ScoreProject;first:number;last:number;branch:ReviewBranch}>();
  const [choiceMessage,setChoiceMessage]=useState('');
  const branchData=useMemo(()=>checkedBranchScores(source),[source]);
  const branchProjects=useMemo(()=>branchData && ({lead:branchScoreProject(source,branchData,'lead'),
    backing:branchScoreProject(source,branchData,'backing')}),[source,branchData]);
  const part = source.parts.find(p => p.id === (review?.partId ?? 'game-vocals'));
  const ownership = leadOwnershipForPart(source,part?.id);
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
  const pending=pendingChoice?.source===source && pendingChoice.first===Number(bars[0]) && pendingChoice.last===Number(bars[1]) ? pendingChoice : undefined;
  const urls = { original: originalPhraseAudioUrl(source), lead: isolatedLeadAudioUrl(source), backing: isolatedBackingAudioUrl(source) };
  const engine = useRef<PlaybackEngine | undefined>(undefined);
  const session = useRef<Session | undefined>(undefined);
  const owned = useRef(new Set<string>());
  const [active, setActive] = useState<Session>();
  const [error, setError] = useState('');
  const [failed, setFailed] = useState<Partial<Record<Mode, boolean>>>({});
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
      for (const u of owned.current) URL.revokeObjectURL(u); owned.current.clear(); };
  }, []);

  async function hear(phrase: ListeningSpan, mode: ListenMode) {
    const player = engine.current; if (!player) return;
    const previous = session.current;
    if (previous?.id === phrase.id && previous.mode === mode) { stop(); return; }
    const bounds = recordingBeatRange(source,phrase);
    const start = Math.max(phrase.startBeat,bounds.startBeat), end = Math.min(phrase.endBeat,bounds.endBeat);
    const beat = previous?.id === phrase.id && previous.beat >= start && previous.beat < end ? previous.beat : start;
    stop(); setError('');
    const s: Session = { id:phrase.id,mode,beat,started:false }; session.current=s; setActive({...s});
    try {
      let url: string | undefined;
      if (mode==='lead' || mode==='backing' || mode==='original') {
        const value = urls[mode]; if (!value) throw Error('音源缺失，不能进行录音对照。');
        url = value.startsWith('local:') ? await resolveLocalAsset(value) : value;
        if (session.current!==s) { if (value.startsWith('local:') && url.startsWith('blob:')) URL.revokeObjectURL(url); return; }
        if (value.startsWith('local:') && url.startsWith('blob:')) owned.current.add(url);
      }
      if (mode==='score' && !part) throw Error('工程缺少主旋律声部。');
      const branch=mode==='lead-score'?'lead':mode==='backing-score'?'backing':undefined;
      if (branch && !branchProjects) throw Error('分轨识别谱缺失。');
      const score = branch ? branchProjects![branch] : mode==='score' && part ? { ...source, parts:[{ ...part, notes:ownership?.eligibleNotes ?? part.notes, muted:false,solo:false,program:52,instrument:'choir_aahs',volume:.92,pan:0 }] } : source;
      await player.play(score,{mode:branch || mode==='score'?'score':'source',sourceUrl:url,startBeat:beat,stopAt:end,
        loop:false,loopStart:start,loopEnd:end,countIn:false,metronome:false});
    } catch {
      if (session.current===s) { stop(); if(mode==='original'||mode==='lead'||mode==='backing') setFailed(old=>({...old,[mode]:true}));
        setError(`${mode==='lead-score'?'主唱分轨唱谱':mode==='backing-score'?'伴唱分轨唱谱':labels[mode]}未能播放，请检查本机素材或音频输出。未改播其他音轨。`); }
    }
  }
  function listeningButtons(p?: ListeningSpan) {
    return <div className="lead-phrase-buttons">{(Object.keys(labels) as Mode[]).map(m=>{
      const on=!!p && active?.id===p.id && active.mode===m;
      return <button type="button" className="secondary-button" key={m} aria-pressed={on}
        disabled={!p || (m==='score' ? !part || !!ownership?.choiceError : !urls[m] || failed[m])} onClick={()=>p && void hear(p,m)}>{on?(active.started?'停止':'取消载入')+' · ':''}{labels[m]}</button>;
    })}</div>;
  }
  return <Modal title="主旋律疑句" onClose={onClose} wide><section className="lead-phrase-review">
    <p>来源于总人声的转写未必都是主唱。{review && `${review.coverage.totalNotes} 个音中，${review.coverage.inspectedNotes} 个有足够的音高轮廓可供比对；`}没有提示不等于已核准。</p>
    {!!ownership?.omittedNoteIds.size && <p>当前自动 Solo 有 {ownership.omittedNoteIds.size} 个识别音未分配。原曲总谱上的音符保持原样，空位不是原唱休止的证据。</p>}
    {(recalled>0 || changed>0) && <p>同一文件重传：{recalled>0 && `${recalled} 个音与先前否决的演唱起止、音高完全相同，沿用了你的决定。`}
      {changed>0 && `${changed} 个新识别音与先前否决的时段重叠，暂不自动分配。你没有否决这些新音，可以单独试唱。`}
      {onForgetRecalled && <button type="button" className="text-button" onClick={()=>{stop();onForgetRecalled();setFeedback('已取消沿用；没有改动本次单独标记的音或原工程。');}}>取消沿用上次否决</button>}</p>}
    {disputes?.version==='lead-identity-disputes-1' && <details><summary>竞争声线检查 · {competing.length} 处成句提示</summary>
      {Number.isSafeInteger(disputes.coverage?.testedNotes) && Number.isSafeInteger(disputes.coverage?.conflictNotes) && <p>检查了 {disputes.coverage.testedNotes} 个与伴唱重合的候选音，其中 {disputes.coverage.conflictNotes} 个有其他音高线索。没有成句提示不代表已经确认主唱。</p>}
      {!!competing.length && <ul>{competing.map((x,i)=><li key={i}>第 {Math.floor(x.startBeat/bar)+1}–{Math.ceil(x.endBeat/bar)} 小节：两个声部都可能在唱，不自动改选。</li>)}</ul>}</details>}
    {ownership?.choiceError && <p role="alert">{ownership.choiceError}</p>}
    {Array.isArray(source.source.analysis?.confirmedBranchPhrases?.phrases) && source.source.analysis.confirmedBranchPhrases.phrases.length>0 && <div className="branch-choice-list" aria-label="已选的局部主线">
      {source.source.analysis.confirmedBranchPhrases.phrases.map(p=><div key={`${p.firstBar}-${p.lastBar}`}>第 {p.firstBar}–{p.lastBar} 小节 · 已选{p.branch==='lead'?'主唱':'伴唱'}分轨
        {onForgetChoice && <button className="text-button" type="button" onClick={()=>{stop();setPendingChoice(undefined);onForgetChoice(p.firstBar,p.lastBar);setChoiceMessage('已移除分轨选择，原识别音上的否决仍保留。');}}>移除这句选择</button>}</div>)}
      {onArrangeChoice && !ownership?.choiceError && <button type="button" className="secondary-button" onClick={()=>{stop();onArrangeChoice();}}>下一步：打开编配设置</button>}</div>}
    {branchProjects && <section className="branch-review" aria-label="分轨识谱审阅">
      <button className="secondary-button" type="button" aria-expanded={showScores} onClick={()=>{stop();setPendingChoice(undefined);setShowScores(!showScores);}}>按小节对照两条分轨谱</button>
      {showScores && <div><p>选择 1–4 小节，看这两条线实际被写成了什么。</p><div className="lead-phrase-buttons">
        {['看谱起始小节','看谱结束小节'].map((label,i)=><label key={label}>{label}<input aria-label={label} type="number" min="1" max={source.measures} value={bars[i]}
          onChange={e=>{stop();setPendingChoice(undefined);setChoiceMessage('');setBars(i?[bars[0],e.target.value]:[e.target.value,bars[1]]);setFeedback('');}}/></label>)}</div>
        {selection && branchData && selection.startSeconds<branchData.durationSeconds && Number(bars[1])-Number(bars[0])<4
          ? <BranchScorePair scores={branchProjects} first={Number(bars[0])} last={Number(bars[1])}
              active={active?.id===selection.id?active.mode:undefined}
              available={{original:!!urls.original && !failed.original,lead:!!urls.lead && !failed.lead,backing:!!urls.backing && !failed.backing}}
              onConsider={onChoose?(branch)=>{stop();setChoiceMessage('');setPendingChoice({source,branch,first:Number(bars[0]),last:Number(bars[1])});}:undefined}
              onHear={m=>{const endSeconds=Math.min(selection.endSeconds,branchData.durationSeconds);void hear({...selection,endSeconds,endBeat:Math.min(selection.endBeat,(endSeconds-branchData.offsetSeconds)*branchData.bpm/60)},m);}}/>
          : <p>请选择已分析录音覆盖的连续 1–4 小节。</p>}
        {pending && onChoose && <div className="branch-choice-confirm" role="group" aria-label="确认局部主线">
          <strong>下一版 Solo 的第 {pending.first}–{pending.last} 小节，采用{pending.branch==='lead'?'主唱':'伴唱'}分轨的唱谱？</strong>
          <p>确认的是刚才谱上的音高和时值，不只是音色。这是无词候选。原曲总谱、已有编配和锁定段落都不改。</p>
          <div className="lead-phrase-buttons"><button type="button" className="secondary-button" onClick={()=>{stop();try{onChoose(pending.first,pending.last,pending.branch);setChoiceMessage('已记录。下一次生成时用于这句；尚未更改已有编配。');}catch(e){setChoiceMessage(e instanceof Error?e.message:'未能采用这句。');}setPendingChoice(undefined);}}>确认用于下次 Solo</button>
          <button type="button" className="text-button" onClick={()=>setPendingChoice(undefined)}>先不采用</button></div></div>}</div>}
    </section>}
    {choiceMessage && <p role="status">{choiceMessage}</p>}
    {!branchProjects && source.source.analysis?.branchScoreReview && <p>两条分轨谱未能核对，或谱面已不是识别时的调号和时钟。没有使用旧谱替代。</p>}
    {crosscheck?.status==='checked' && <section aria-label="两种分离器交叉核对">
      <h3>两种分离器交叉核对</h3>
      <p>在 {crosscheck.durationSeconds.toFixed(1)} 秒素材中，有 {crosscheck.covered.reduce((s,[a,b])=>s+b-a,0).toFixed(1)} 秒得到两个不同窗口的复测。{crossClips.length?`发现 ${crossClips.length} 处把同一声音分到相反声部。`:'覆盖范围内未发现可重复的交换。'}这不证明哪一轨是主唱。</p>
      {crossClips.slice(0,expandedCross?crossClips.length:3).map(c=><div className="crosscheck-phrase" key={c.id}>
        <strong>第 {c.startBar}{c.startBar!==c.endBar?`–${c.endBar}`:''} 小节</strong> · {c.startSeconds.toFixed(2)}–{c.endSeconds.toFixed(2)} 秒
        {listeningButtons(c)}
        {branchProjects && <button className="text-button" type="button" onClick={()=>{stop();setPendingChoice(undefined);setChoiceMessage('');setBars([String(c.startBar),String(Math.min(c.endBar,c.startBar+3))]);setFeedback('');setShowScores(true);document.querySelector('.branch-review')?.scrollIntoView({block:'nearest'});}}>看这句的分轨谱</button>}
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
