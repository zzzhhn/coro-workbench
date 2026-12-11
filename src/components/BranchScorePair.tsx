import { useEffect, useRef, useState } from 'react';
import abcjs from 'abcjs';
import { beatsPerBar, toAbc } from '../lib/music';
import { reviewBranchNames } from '../lib/branchScoreReview';
import type { ScoreProject, VocalReviewSide } from '../lib/types';

export type ReviewListenMode = VocalReviewSide | 'original' | `${VocalReviewSide}-score`;
type Row={side:VocalReviewSide;score:ScoreProject;audioAvailable:boolean};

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

export default function BranchScorePair({rows,first,last,active,originalAvailable,onHear,onConsider}: {
  rows:Row[]; first:number; last:number; active?:string; originalAvailable:boolean;
  onHear:(mode:ReviewListenMode)=>void;
  onConsider?:(branch:VocalReviewSide)=>void;
}) {
  const bar=beatsPerBar(rows[0].score),lo=(first-1)*bar,hi=last*bar;
  const button=(mode:ReviewListenMode,label:string,enabled=true)=><button type="button" className="secondary-button"
    disabled={!enabled} aria-pressed={active===mode} onClick={()=>onHear(mode)}>{label}</button>;
  return <section className="branch-scores" aria-label="两条分轨的五线谱">
    <div className="branch-score-header"><p>同一拍、同一唱谱音色。先听原录音，再对照每条线的分轨和识别谱。轨名不是主唱身份。</p>{button('original','听原录音',originalAvailable)}</div>
    {rows.map(({side,score,audioAvailable})=>{
      const name=reviewBranchNames[side],hasNotes=score.parts[0].notes.some(n=>n.start<hi-1e-6 && n.start+n.duration>lo+1e-6);
      return <figure key={side}><figcaption>{name} · GAME 识别谱</figcaption>
        <Staff score={score} first={first} last={last}/>
        {!hasNotes && <small>这条分轨在本段没有识别音；不是对原唱休止的确认。</small>}
        <div className="lead-phrase-buttons">{button(side,`听${name}录音`,audioAvailable)}
          {button(`${side}-score`,`听${name}唱谱`,hasNotes)}
          {onConsider && <button type="button" className="text-button" disabled={!hasNotes} onClick={()=>onConsider(side)}>选用{name}这句…</button>}</div></figure>;
    })}
    <small>试听不会选定主唱、恢复已否决的音或更改编配。</small>
  </section>;
}
