import { vpSources } from './arrangeVocalPercussion';
import { currentVocalLayers } from './independentVocals';
import { beatsPerBar } from './music';
import { recordingBasis } from './recordingArrangement';
import { strummedPulse } from './recordingBass';
import { vocalPulse } from './recordingPulse';
import { recurringStrums } from './strumSection';
import { hasPitch } from './vocalDelivery';
import type { EnsembleProfile, ScorePart, ScoreProject } from './types';

export function choirSize(p: EnsembleProfile) {
  return p.Solo + p.S + p.A + p.T + (p.Bar ?? 0) + p.B + p.VP;
}

export function sameChoir(a: EnsembleProfile, b: EnsembleProfile) {
  return (['Solo', 'S', 'A', 'T', 'Bar', 'B', 'VP'] as const).every((v) => (a[v] ?? 0) === (b[v] ?? 0));
}

// The recording can suggest work for a singer, not identify the people on stage.
// Use current, still anchored phrases. A cluster of short pickups shouldn't
// allocate a second lead or divert half the melody to them.
export function recordingChoir(p: ScoreProject, lead: ScorePart) {
  if (
    p.source.kind !== 'audio' ||
    !p.source.analysis?.quality?.arrangementDraftVersion ||
    lead.role !== 'lead'
  )
    return;
  const sung = lead.notes.filter((n) => hasPitch(n) && n.velocity > 0);
  if (!sung.length) return;
  const bar = beatsPerBar(p);
  const activeBars = new Set(sung.map((n) => Math.floor(n.start / bar))).size;
  const beats = sung.reduce((a, n) => a + n.duration, 0);
  const layers = p.source.analysis.rhythm?.bpm === p.tempo ? currentVocalLayers(p, lead) : [];
  const duets = layers.filter((l) => l.kind === 'duet');
  // Only the time that both singers are sounding justifies a second lead.
  const overlap = duets.map((l) => {
    let duration = 0;
    for (const n of l.notes)
      for (const m of l.anchors) {
        if (m.midi == null || m.vocalDelivery === 'spoken') continue;
        duration += Math.max(
          0,
          Math.min(n.start + n.duration, m.start + m.duration) - Math.max(n.start, m.start),
        );
      }
    return duration;
  });
  const sustained = overlap.filter((d) => d >= bar / 2).length;
  const pair = sustained >= 3 && overlap.reduce((a, b) => a + b, 0) >= beats / 6;
  const band = recordingBasis(p, lead);
  const kit = !!band?.driven && vpSources(p).some((v) => !v.muted && v.volume > 0);
  const bass = band?.bass;
  const gestures =
    bass && !bass.muted && bass.volume > 0 && strummedPulse(p, bass).size
      ? recurringStrums(p, bass).filter((g) => g.strum.offsets.length >= 4)
      : [];
  // A low pulse plus a recurring, syncopated chord needs both hands.
  // Give the downbeat to Bar and the offbeats to divided upper desks.
  const strum = gestures.length >= Math.max(4, activeBars / 3);
  if (!strum && band?.driven && bass && vocalPulse(p, lead, bass)) {
    const profile: EnsembleProfile = { Solo: 1, S: 2, A: 2, T: 2, B: 1, VP: 0 };
    return {
      profile,
      rhythm: kit ? { ...profile, T: 1, VP: 1 as const } : undefined,
      reason: '录音里有反复的短和弦和持续铺底。女高、女低和男高分组接唱，低音带节奏，主唱保留完整旋律。',
    };
  }
  const lowLine =
    strum &&
    gestures.filter((g) => g.chords.some((c) => new Set(c.pitches.map((m) => m % 12)).size >= 4)).length >=
      gestures.length / 2;
  const answers = new Set(layers.flatMap((l) => l.notes.map((n) => Math.floor(n.start / bar))));
  // A sparse second line may still require a dedicated singer. Look for
  // both jobs: a sustained overlap and replies that recur between phrases.
  // Don't count a doubled octave, a lone pickup or echoes of the same bar.
  const replyBars = new Set(
    layers
      .filter((l) => l.kind === 'response' && l.notes.length >= 2)
      .map((l) => Math.floor(l.notes[0].start / bar)),
  );
  const counterBars = new Set(
    layers
      .filter((l) => l.kind !== 'response')
      .flatMap((l) =>
        l.notes
          .filter((n) =>
            l.anchors.some(
              (m) =>
                m.midi != null &&
                m.vocalDelivery !== 'spoken' &&
                (m.midi - n.midi) % 12 !== 0 &&
                Math.min(m.start + m.duration, n.start + n.duration) - Math.max(m.start, n.start) >= 0.5,
            ),
          )
          .map((n) => Math.floor(n.start / bar)),
      ),
  );
  const independent = replyBars.size >= 2 && counterBars.size >= 3 && sustained > 0;
  const split = pair || strum || (kit && (independent || answers.size >= Math.max(3, activeBars / 6)));
  const profile: EnsembleProfile = {
    Solo: pair ? 2 : 1,
    S: split ? 2 : 1,
    A: pair || strum ? 2 : 1,
    T: strum ? 2 : 1,
    ...(lowLine && { Bar: 1 as const }),
    B: 1,
    VP: kit && !lowLine ? 1 : 0,
  };
  const rhythm: EnsembleProfile | undefined = lowLine && kit ? { ...profile, T: 1, VP: 1 } : undefined;
  const reason = [
    pair ? '多处叠唱持续半小节以上，两位主唱分句接唱。' : '主旋律由一位歌手唱完。',
    strum
      ? lowLine
        ? '男中音唱正拍，分部接吉他扫弦的弱拍。'
        : '分部轮流接吉他的弱拍。'
      : independent && kit && !pair
        ? '长音上有独立和声，句间又有多次应答，女高分成两部接唱。'
        : split
          ? '两条女高轮流接答句和高音。'
          : '合唱用四条声线托住主旋律。',
    profile.VP ? 'VP 跟低音一起带节奏。' : '',
  ].join('');
  return { profile, rhythm, reason };
}
