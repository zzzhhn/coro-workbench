import { useEffect, useRef, useState } from 'react';
import Modal from './Modal';
import { PlaybackEngine } from '../lib/audio';
import { isolatedLeadAudioUrl, leadPhraseReasonLabels, originalPhraseAudioUrl, recordingBeatRange, selectLeadPhraseCards } from '../lib/leadPhraseReview';
import { resolveLocalAsset } from '../lib/projectBundle';
import type { ScoreProject } from '../lib/types';
import './lead-phrase.css';

const labels = { original: '原唱', lead: '分离主唱', score: '当前 Solo' };
type Mode = keyof typeof labels;
type Session = { id: string; mode: Mode; beat: number; started: boolean };

/** Listening only. The source document, including its score and global transport position, is never edited. */
export default function LeadPhraseDialog({ source, onClose }: { source: ScoreProject; onClose: () => void }) {
  const review = source.source.analysis!.leadPhraseReview!;
  const cards = selectLeadPhraseCards(source);
  const part = source.parts.find(p => p.id === review.partId);
  const urls = { original: originalPhraseAudioUrl(source), lead: isolatedLeadAudioUrl(source) };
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

  async function hear(phrase: typeof cards[number], mode: Mode) {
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
      if (mode!=='score') {
        const value = urls[mode]; if (!value) throw Error('音源缺失，不能进行录音对照。');
        url = value.startsWith('local:') ? await resolveLocalAsset(value) : value;
        if (session.current!==s) { if (value.startsWith('local:') && url.startsWith('blob:')) URL.revokeObjectURL(url); return; }
        if (value.startsWith('local:') && url.startsWith('blob:')) owned.current.add(url);
      }
      if (mode==='score' && !part) throw Error('工程缺少主旋律声部。');
      const score = mode==='score' && part ? { ...source, parts:[{ ...part, muted:false,solo:false,program:52,instrument:'choir_aahs',volume:.92,pan:0 }] } : source;
      await player.play(score,{mode:mode==='score'?'score':'source',sourceUrl:url,startBeat:beat,stopAt:end,
        loop:false,loopStart:start,loopEnd:end,countIn:false,metronome:false});
    } catch {
      if (session.current===s) { stop(); if(mode!=='score') setFailed(old=>({...old,[mode]:true}));
        setError(`${labels[mode]}未能播放，请检查本机素材或音频输出。未改播其他音轨。`); }
    }
  }
  return <Modal title="主旋律疑句" onClose={onClose} wide><section className="lead-phrase-review">
    <p>只核对原曲主线，不改谱、不拦截编配。{review.coverage.totalNotes} 个音中，{review.coverage.inspectedNotes} 个有足够的音高轮廓可供比对；没有提示不等于已核准。</p>
    {!cards.length && <p role="status">当前没有可提示的疑句。</p>}
    {cards.map((p,i)=><article key={p.id} aria-label={`疑句 ${i+1}`}><small>优先核对 {i+1} · {p.reasonCodes.map(k=>leadPhraseReasonLabels[k]).join(' / ')}</small>
      <h3>第 {p.startBar}{p.endBar!==p.startBar?`–${p.endBar}`:''} 小节</h3>
      <div className="lead-phrase-buttons">{(Object.keys(labels) as Mode[]).map(m=>{const on=active?.id===p.id && active.mode===m;return <button type="button" className="secondary-button" key={m} aria-pressed={on}
        disabled={m==='score'?!part:!urls[m] || failed[m]} onClick={()=>void hear(p,m)}>{on?(active.started?'停止':'取消载入')+' · ':''}{labels[m]}</button>})}</div>
      <details><summary>为什么提示这一句</summary><ul>{p.evidence.map((text,j)=><li key={j}>{text}</li>)}</ul></details>
    </article>)}
    {(!urls.original || !urls.lead) && <p>{!urls.original?'此工程没有原唱素材。':''}{!urls.lead?'没有可用的分离主唱。':''}不能用合成音替代录音。</p>}
    {error && <p role="alert">{error}</p>}{Object.values(failed).some(Boolean) && <button type="button" className="text-button" onClick={()=>{setFailed({});setError('');}}>重新检查音源</button>}
    <div className="modal-actions"><button className="secondary-button" onClick={onClose}>回到乐谱</button></div>
  </section></Modal>;
}
