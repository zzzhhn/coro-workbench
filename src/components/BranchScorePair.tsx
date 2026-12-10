import { useEffect, useRef, useState } from 'react';
import abcjs from 'abcjs';
import { beatsPerBar, toAbc } from '../lib/music';
import type { ReviewBranch } from '../lib/branchScoreReview';
import type { ScoreProject } from '../lib/types';

type Mode = ReviewBranch | 'original' | 'lead-score' | 'backing-score';
type Scores = Record<ReviewBranch,ScoreProject>;
const names = {lead:'主唱分轨',backing:'伴唱分轨'};

function Staff({score,first,last}:{score:ScoreProject;first:number;last:number}) {
  const node=useRef<HTMLDivElement>(null), [error,setError]=useState(false);
  useEffect(()=>{
    const el=node.current;if (!el) return;
    try {
      const {abc}=toAbc(score,undefined,{measureRange:{start:first,end:last},barsPerSystem:2});
      abcjs.renderAbc(el,abc,{responsive:'resize',staffwidth:460,scale:1,add_classes:true,
        paddingleft:3,paddingright:5,paddingtop:1,paddingbottom:3});
      setError(!el.querySelector('svg'));
    } catch {el.replaceChildren();setError(true);}
    return ()=>el.replaceChildren();
  },[score,first,last]);
  return <><div className="branch-score-staff" ref={node} role="img" aria-label={`${score.parts[0].name}识别谱，第 ${first}–${last} 小节`}/>
    {error && <p role="alert">本段五线谱未能显示；未改为其他分轨。</p>}</>;
}

export default function BranchScorePair({scores,first,last,active,available,onHear,onConsider}: {
  scores:Scores; first:number; last:number; active?:string; available:Record<ReviewBranch|'original',boolean>;
  onHear:(mode:Mode)=>void;
  onConsider?:(branch:ReviewBranch)=>void;
}) {
  const bar=beatsPerBar(scores.lead),lo=(first-1)*bar,hi=last*bar;
  const button=(mode:Mode,label:string,enabled=true)=><button type="button" className="secondary-button"
    disabled={!enabled} aria-pressed={active===mode} onClick={()=>onHear(mode)}>{label}</button>;
  return <section className="branch-scores" aria-label="两条分轨的五线谱">
    <div className="branch-score-header"><p>同一拍、同一唱谱音色。先听原录音，再对照每条线的分轨和识别谱。轨名不是主唱身份。</p>{button('original','听原录音',available.original)}</div>
    {(['lead','backing'] as const).map(side=>{
      const score=scores[side],hasNotes=score.parts[0].notes.some(n=>n.start<hi-1e-6 && n.start+n.duration>lo+1e-6);
      return <figure key={side}><figcaption>{names[side]} · GAME 识别谱</figcaption>
        <Staff score={score} first={first} last={last}/>
        {!hasNotes && <small>这条分轨在本段没有识别音；不是对原唱休止的确认。</small>}
        <div className="lead-phrase-buttons">{button(side,`听${names[side]}录音`,available[side])}
          {button(side==='lead'?'lead-score':'backing-score',`听${names[side]}唱谱`,hasNotes)}
          {onConsider && <button type="button" className="text-button" disabled={!hasNotes} onClick={()=>onConsider(side)}>选用{names[side]}这句…</button>}</div></figure>;
    })}
    <small>试听不会选定主唱、恢复已否决的音或更改编配。</small>
  </section>;
}
