import { useEffect, useMemo, useRef, useState } from 'react';
import abcjs from 'abcjs';
import Modal from './Modal';
import { PlaybackEngine } from '../lib/audio';
import { beatsPerBar, toAbc } from '../lib/music';
import type { Selection } from '../lib/editor';
import type { ScoreProject } from '../lib/types';
import { tripletAuditionScore, type RhythmChange } from '../lib/tuplets';
import './fixed-beat-triplet.css';

function Staff({ score, part, bar, name }: { score: ScoreProject; part: string; bar: number; name: string }) {
  const el = useRef<HTMLDivElement>(null),
    [failed, setFailed] = useState(false);
  useEffect(() => {
    const node = el.current;
    if (!node) return;
    try {
      // The dialog already names the part. Repeating it inside each short staff squeezes the noteheads.
      const paper = {
        ...score,
        title: '',
        composer: '',
        parts: score.parts.map((p) => (p.id === part ? { ...p, name: '', shortName: '' } : p)),
      };
      const { abc } = toAbc(paper, [part], {
        measureRange: { start: bar, end: bar },
        barsPerSystem: 1,
      });
      node.replaceChildren();
      abcjs.renderAbc(node, abc, {
        responsive: 'resize',
        staffwidth: 315,
        add_classes: true,
        paddingleft: 4,
        paddingright: 9,
        paddingtop: 3,
        paddingbottom: 5,
      });
      setFailed(!node.querySelector('svg'));
    } catch {
      node.replaceChildren();
      setFailed(true);
    }
    return () => node.replaceChildren();
  }, [score, part, bar]);
  return (
    <>
      <div ref={el} role="img" aria-label={`${name}五线谱`} />
      {failed && <small role="alert">五线谱未能显示，请不要据此校订。</small>}
    </>
  );
}

export interface BeatTripletEdit {
  source: ScoreProject;
  targets: Selection[];
  change: RhythmChange;
}

export default function FixedBeatTripletDialog({
  edit,
  onClose,
  onApply,
}: {
  edit: BeatTripletEdit;
  onClose: () => void;
  onApply: () => void;
}) {
  const player = useRef<PlaybackEngine | null>(null),
    session = useRef<{ side: 'before' | 'after'; started: boolean } | null>(null);
  const [active, setActive] = useState<'before' | 'after'>(),
    [problem, setProblem] = useState('');
  const { source, targets, change } = edit,
    part = source.parts.find((p) => p.id === targets[0].partId)!;
  const scores = useMemo(
    () => ({
      before: tripletAuditionScore(source, targets[0]),
      after: tripletAuditionScore(change.project, targets[0]),
    }),
    [source, targets, change],
  );
  const selected = new Set(targets.map((t) => t.noteId)),
    start = Math.min(...part.notes.filter((n) => selected.has(n.id)).map((n) => n.start));
  const meter = beatsPerBar(source),
    bar = 1 + Math.floor((start + 1e-6) / meter);
  function stop() {
    session.current = null;
    player.current?.pause();
    setActive(undefined);
  }
  useEffect(() => {
    const engine = new PlaybackEngine();
    player.current = engine;
    engine.onOutputProblem = (message) => {
      stop();
      setProblem(message);
    };
    const unsubscribe = engine.subscribe((state) => {
      const s = session.current;
      if (!s) return;
      if (state.playing) s.started = true;
      else if (s.started) {
        session.current = null;
        setActive(undefined);
      }
    });
    const hidden = () => {
      if (document.hidden) stop();
    };
    document.addEventListener('visibilitychange', hidden);
    return () => {
      session.current = null;
      document.removeEventListener('visibilitychange', hidden);
      unsubscribe();
      engine.onOutputProblem = undefined;
      engine.dispose();
      player.current = null;
    };
  }, []);
  async function play(side: 'before' | 'after') {
    if (session.current?.side === side) {
      stop();
      return;
    }
    stop();
    setProblem('');
    const s = { side, started: false };
    session.current = s;
    setActive(side);
    try {
      const end = Math.min(source.measures * meter, start + 2);
      await player.current?.play(scores[side], {
        mode: 'score',
        startBeat: start,
        stopAt: end,
        loop: false,
        loopStart: start,
        loopEnd: end,
        metronome: false,
        countIn: false,
      });
    } catch {
      if (session.current === s) {
        stop();
        setProblem('单轨唱谱未能播放，没有改播原声或其他声部。');
      }
    }
  }
  return (
    <Modal title="一拍内三等分" eyebrow="手工节奏校订" onClose={onClose} wide>
      <p>
        <strong>
          {part.name} · 第 {bar} 小节
        </strong>
        。把三个音的时值改为各 1/3 拍，保留这组音的首尾。音高、歌词和下一音的位置都不变。
      </p>
      <div className="fixed-beat-staves">
        {(['before', 'after'] as const).map((side) => {
          const name = side === 'before' ? '原写法' : '三等分';
          return (
            <figure key={side}>
              <figcaption>{name}</figcaption>
              <Staff score={scores[side]} part={part.id} bar={bar} name={name} />
              <button
                type="button"
                className="secondary-button"
                aria-pressed={active === side}
                onClick={() => void play(side)}
              >
                {active === side ? '停止' : '听'}
                {name}
              </button>
            </figure>
          );
        })}
      </div>
      <p>两段都只播所选声部，从同一拍起，带上后一拍作对照。三连音由你判断，不是新的识别结果。</p>
      {problem && <p role="alert">{problem}</p>}
      <div className="modal-actions">
        <button type="button" className="secondary-button" onClick={onClose}>
          保留原写法
        </button>
        <button
          type="button"
          className="primary-button"
          onClick={() => {
            stop();
            onApply();
          }}
        >
          确认均分这一拍
        </button>
      </div>
    </Modal>
  );
}
