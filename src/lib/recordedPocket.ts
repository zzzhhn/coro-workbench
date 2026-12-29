import { scoreClock } from './scoreClock';
import type { NoteEvent, ScorePart, ScoreProject } from './types';
import { MIN_BREATH_SECONDS, phraseLimitSeconds, vocalPhrases } from './vocalBreathing';

const eps = 1e-6;
const on = (x: number, y: number) => Math.abs(x - y) < eps;
const at = (n: NoteEvent, beat: number) => on(n.start % 4, beat);
const kick = (n: NoteEvent) => n.midi === 36;
const backbeat = (n: NoteEvent) => n.midi === 38 && n.velocity >= 0.4 && (at(n, 1) || at(n, 3));
const third = (n: NoteEvent) => on(n.start * 3, Math.round(n.start * 3)) && !Number.isInteger(n.start);
const syllables = { 36: 'B', 37: 'ka', 38: 'pf', 42: 'ts', 46: 'tsi' } as const;
type Drum = keyof typeof syllables;

function describe(notes: NoteEvent[]) {
  const feet = notes.filter(kick);
  const backs = notes.filter(backbeat);
  const hands = notes.filter((n) => !kick(n) && !backbeat(n));
  const safe = notes.every(
    (n) =>
      n.origin === 'transcribed' &&
      n.velocity > 0 &&
      n.midi &&
      n.midi in syllables &&
      !n.articulation &&
      !n.tieTo &&
      !n.slurTo &&
      !n.sourceTuplet &&
      !n.graceBefore?.length &&
      !n.ornament,
  );
  return {
    notes,
    feet,
    hands,
    backs,
    safe,
    key: feet.map((n) => Math.round((n.start % 4) * 12)).join(':'),
    airy: hands.filter((n) => n.midi === 46 && n.start % 1 === 0.5).length,
    swing: hands.some(third),
  };
}
type Bar = ReturnType<typeof describe>;

// When the singer already supplies the syncopation, the beatboxer can
// mark the pulse or leave a breath after the last kick of a turnaround.
// Derive the steady foot from this kit. A tom fill or a swing feel wins.
function riffPocket(bars: Bar[], i: number, low: NoteEvent[], gap: number) {
  const bar = bars[i];
  if (!bar.safe || !low.length || low.some(n=>!n.id.startsWith('riff-b-')) || bar.swing) return;
  const straight = (b: Bar) => b.safe && !b.swing && b.notes.every(n => Number.isInteger(n.start*4)) &&
    b.hands.every(n => n.midi === 42 || n.midi === 46 || n.midi === 38 && n.velocity < .62);
  // The same bass anticipation can have a different snare flourish each
  // time. Only reduce it if the kick pattern itself establishes the break.
  const lastKick = bar.feet.at(-1);
  const push = lastKick && at(lastKick,1.5) && bar.feet.some(n=>at(n,.75)) && bar.backs.some(n=>at(n,1));
  const recurring = !!push && low.some(n=>at(n,1.5) && n.duration>=1) &&
    bar.hands.every(n=>n.midi===42 || n.midi===46 || n.midi===38 && n.start%4>=2) &&
    bar.hands.filter(n=>n.midi===38).length<=1 &&
    bars.filter(b=>b.key===bar.key && straight(b) && b.backs.some(n=>at(n,1))).length>=3;
  // If the fill itself is irregular, keep its attacks on the recording
  // clock. Move just the crowded kick to the nearest open hat position
  // under the bass vowel. Do not attach a recording id to a moved hit.
  const crowded = bar.feet.find(n=>bar.backs.some(b=>b.start>n.start && b.start-n.start<gap-eps));
  if (!recurring && crowded && bar.hands.some(n=>n.midi===38 || !Number.isInteger(n.start*4)) &&
      bar.notes.every(n=>!n.sourceTuplet && n.midi!==37) && low.some(n=>n.start<=crowded.start &&
        n.start+n.duration>=crowded.start+.25-eps)) {
    const shift = Math.floor(crowded.start)+.5;
    const hat = bar.hands.find(n=>n.start===shift && n.midi===42);
    if (shift < crowded.start && bar.feet.length>=2 && !bar.notes.some(n=>n!==hat && n!==crowded &&
        Math.abs(n.start-shift)<gap-eps)) {
      const sequence = bar.notes.filter(n=>n!==hat).map(n=>n===crowded ? {...n,start:shift}:n);
      return sequence.map((n,j)=>{
        const midi=n.midi as Drum;
        return {id:'pocket-fill-'+i+'-'+j,start:n.start,midi,velocity:n.velocity,origin:'arranged',
          lyric:syllables[midi],duration:Math.min(.5,(sequence[j+1]?.start??4*i+4)-n.start),
          ...(n.start===shift ? {} : {sourceRef:n.sourceRef??n.id})} satisfies NoteEvent;
      });
    }
  }
  if (!recurring && (!straight(bar) || !bar.feet.length || !bar.backs.length)) return;
  const near = bars.slice(Math.max(0,i-4),i+5).filter(b => straight(b) && b.backs.length===2);
  const model = near.filter(b => b.feet.length===2 && at(b.feet[0],0) && at(b.feet[1],2));
  if (!recurring && ((model.length<2 && !(crowded && model.length && low.some(n=>at(n,1.5)))) ||
      !near.some(b => b.hands.length>=2))) return;
  const release = recurring || push && low.some(n => at(n,1.5)) && near.some(b => b !== bar && b.key === bar.key);
  if (!release && !bar.backs.some(n => at(n,3)) && !bar.notes.some(n => n.start%4>=2.5)) return;
  const strokes: NoteEvent[] = [];
  for (let beat=0;beat<(release?2:4);beat+=.5) {
    const foot = beat===0 || beat===(release?1.5:2);
    const midi: Drum = foot ? 36 : Number.isInteger(beat) ? 38 : 42;
    const hit = bar.notes.find(n => n.midi===midi && at(n,beat));
    strokes.push({id:'pocket-'+i+'-'+beat*12, midi,start:4*i+beat,duration:.5,
      lyric:syllables[midi],velocity:hit?.velocity ?? (foot?.61:midi===38?.55:.33),origin:'arranged',
      ...(hit ? {sourceRef:hit.sourceRef ?? hit.id} : {})});
  }
  return strokes;
}

// One mouth cannot always release a kick in time for the next snare.
// If Bass actually sings the anticipation through the pulse, give VP a
// less crowded foot pattern heard repeatedly in the same run. Only the
// choice of feet changes: provenance is looked up in the *local* kit.
function shareFoot(bars: Bar[], index: number, low: NoteEvent[], gap: number) {
  const straight = (b?: Bar) => b?.safe && b.backs.length === 2 && b.hands.length &&
    b.hands.every(n => n.midi === 42 || n.midi === 46) &&
    b.notes.every(n => Number.isInteger(n.start * 4));
  const bar = bars[index];
  if (!low.length || !straight(bar)) return;
  const { feet, backs } = bar;
  const j = feet.findIndex(n => backs.some(b => b.start > n.start && b.start - n.start < gap - eps));
  if (j < 1) return;
  const push = feet[j - 1], tight = feet[j];
  const pulse = Math.floor(tight.start);
  if (push.start !== pulse - .5 || !low.some(n => n.midi != null && n.velocity > 0 &&
      Math.abs(n.start - push.start) <= .125 && n.start + n.duration >= pulse + .25)) return;
  const near: Bar[] = [];
  for (const step of [-1, 1]) for (let d = 1; d <= 6; d++) {
    const b = bars[index + d * step];
    if (!straight(b)) break;
    near.push(b);
  }
  if (!near.some(b => b.key === bar.key)) return;
  const result = [...feet];
  result.splice(j - 1, 2, { ...tight, start: pulse, velocity: Math.min(push.velocity, tight.velocity) });
  if (near.filter(b => b.feet.length === result.length &&
      b.feet.every((n, i) => at(n, result[i].start % 4))).length >= 2) return result;
}

// A soft pickup into a strong foot can be sung with a dry lip release.
// Listen for recurring pairs, not a lone syncopation or two equal kicks.
// Keep the drum identity and timing in the score and MIDI export.
function lipPickups(p: ScoreProject, bars: Bar[], line: NoteEvent[]) {
  const pairs = bars.map(({ safe, feet, backs }, i) => {
    if (!safe || backs.length || feet.filter(n => Number.isInteger(n.start)).length < 3) return [];
    const next = bars[i + 1];
    const anchors = [...feet, ...(next?.safe ? next.feet.slice(0, 1) : [])];
    return feet.filter((n, j) => {
      const strong = anchors[j + 1];
      return strong && Number.isInteger(strong.start) && strong.start - n.start <= .5 &&
        !Number.isInteger(n.start) && n.velocity <= .75 * strong.velocity;
    });
  });
  const light = new Set(pairs.flatMap((group, i) =>
    group.length >= 2 && (pairs[i - 1]?.length >= 2 || pairs[i + 1]?.length >= 2)
      ? group.map(n => n.id) : []));
  if (!light.size) return line;
  let count = 0;
  const result = line.map((n, i) => {
    const next = line[i + 1];
    if (!light.has(n.sourceRef ?? '') || !kick(n) || !next || !kick(next) ||
        next.start !== Math.ceil(n.start) || n.sourceTuplet || n.articulation) return n;
    count++;
    return { ...n, lyric: 'p' };
  });
  if (count) p.arrangement!.report.changes.push('VP 将 ' + count + ' 个轻弱起改用短唇音 p，正拍保留底鼓 B。');
  return result;
}

// Only reduce a run where the kit repeatedly states both backbeats.
// Foot patterns identify related bars without assuming a verse length or
// even that two consecutive bars share a feel. Silence is not missing data.
function pocket(bars: Bar[], index: number, beforeVoice: boolean, triplets: boolean, shared?: NoteEvent[]) {
  const bar = bars[index];
  const { notes, hands, backs, safe } = bar;
  const feet = shared ?? bar.feet;
  if (!safe || !notes.length) return;
  const near = bars
    .slice(Math.max(0, index - 4), index + 5)
    .filter((b) => b.safe && b.backs.length && b !== bar);
  const family = near.filter((b) => b.key === bar.key);
  const supports = (test: (b: Bar) => boolean) =>
    family.filter(test).length >= Math.max(1, family.length / 2);
  const strokes: NoteEvent[] = [];
  const add = (beat: number, midi: Drum, velocity: number, length = 0.5) => {
    const start = index * 4 + beat;
    const direct = notes.find((n) => on(n.start, start) && n.midi === midi);
    strokes.push({
      id: 'pocket-' + index + '-' + Math.round(12 * beat),
      start,
      duration: length,
      midi,
      velocity,
      lyric: syllables[midi],
      origin: 'arranged',
      ...(direct ? { sourceRef: direct.sourceRef ?? direct.id } : {}),
    });
  };
  if (!backs.length && !feet.length) {
    // A short, quiet cluster between two established grooves is often
    // spill in a stop. A recurring fill or an audible accent wins.
    if (
      notes.length <= 2 &&
      notes.every((n) => n.midi === 46 && n.velocity < 0.3) &&
      notes.at(-1)!.start - notes[0].start < 0.5 &&
      bars[index - 1]?.backs.length === 2 &&
      bars[index + 1]?.backs.length === 2 &&
      !bars.some(
        (b) =>
          b !== bar && !b.feet.length && !b.backs.length && b.notes.some((n) => at(n, notes[0].start % 4)),
      )
    )
      return [];
    const tap = (b?: Bar) =>
      b?.safe &&
      b.notes.length > 0 &&
      b.notes.length <= 2 &&
      b.notes.every((n) => n.midi === 37 && n.velocity < 0.4 && n.start % 1 === 0.5);
    if (tap(bar) && (tap(bars[index - 1]) || tap(bars[index + 1]))) {
      for (const n of notes) add(n.start % 4, n.start % 2 > 1 ? 42 : 37, 0.35);
      return strokes;
    }
    // A repeated rim loop before the bass needs an answering breath,
    // not four equally loud copies of the click under the vocal pickup.
    const rim = (b: Bar) =>
      b.safe &&
      b.notes.length >= 3 &&
      b.notes.every((n) => n.start % 1 === 0.5 && (n.midi === 37 || n.midi === 38));
    if (
      !beforeVoice ||
      !rim(bar) ||
      !((bars[index - 1] && rim(bars[index - 1])) || (bars[index + 1] && rim(bars[index + 1])))
    )
      return;
    const open = bars[index - 1] && rim(bars[index - 1]) && bars[index + 1] && rim(bars[index + 1]);
    for (const n of notes) {
      const strong = n.start % 2 > 1;
      if (strong || (open && n.velocity >= 0.5)) {
        const click = strong && (open || n.start % 4 < 2);
        add(n.start % 4, click ? 37 : 42, click ? 0.44 : 0.3);
      }
    }
    return strokes;
  }
  if (
    near.length < 2 ||
    !backs.length ||
    !hands.length ||
    notes.length < 4 ||
    hands.some((n) => n.midi === 38 && n.velocity >= 0.62) ||
    feet.some((n) => !Number.isInteger(n.start * 2) && !third(n))
  )
    return;
  if (backs.length === 1 && !near.some((b) => b.backs.length === 2)) return;
  // A long gap at the end can be a real stop, not an accidentally lost snare.
  const complete = backs.length === 2 || notes.some((n) => n.start % 4 >= 2.5) || family.length >= 2;
  if (!complete && !(beforeVoice && near.length >= 3)) return;
  const pickupRoll = beforeVoice && near.filter((b) => b.swing).length >= 2;
  const sparseRoll =
    !feet.length &&
    family.length >= 2 &&
    (bar.swing || family.some((b) => b.swing)) &&
    hands.some((n) => n.midi === 46 || third(n));
  const rolling = triplets && !feet.some(third) && ((beforeVoice && (bar.swing || pickupRoll)) || sparseRoll);
  const earlier = bars.slice(Math.max(0, index - 2), index).filter((b) => b.backs.length);
  const build = rolling && beforeVoice && !feet.length ? (2 - earlier.length) * 2 : 0;
  const floating = feet.length === 1 && supports((b) => b.airy >= 2);
  const rush = feet.some(third);
  if (rush && (!triplets || !family.length)) return;
  const push = feet.some((n) => n.start % 1 === 0.5);
  const tail = bars[index + 1];
  const breakAfter = !tail || (!tail.backs.length && !tail.feet.length);
  const useHat = hands.length >= 2 || supports((b) => b.hands.length >= 2);
  for (let beat = 0; beat < 4; beat++) {
    const step = feet.filter((n) => Math.floor(n.start % 4) === beat);
    const toe = step.find((n) => at(n, beat));
    const late = step.find((n) => !at(n, beat));
    const snare = beat % 2 === 1;
    if ((toe && snare) || step.length > Number(!!toe) + Number(!!late) || (late && late.start % 1 > 0.51))
      return;
    const air = beat === 3 && rolling && !feet.length && !!tail?.feet.length;
    const roll =
      rolling &&
      !air &&
      beat >= build &&
      !late &&
      !breakAfter &&
      (beat < 2 || !feet.length || snare) &&
      !(beat === 3 && (!beforeVoice || tail.feet.some(third) || (!tail.swing && tail.feet.length === 1))) &&
      !(beat === 2 && hands.some((n) => at(n, beat + 0.5)));
    const lilt = late && third(late);
    const start = strokes.length;
    const gate = roll || lilt ? 1 / 3 : 0.5;
    if (toe) add(beat, 36, toe.velocity, gate);
    else if (snare) add(beat, 38, backs.find((n) => at(n, beat))?.velocity ?? 0.6, air ? 0.25 : gate);
    else if (floating)
      add(beat, 38, 0.44); // quiet lip accent between open hats
    else if (roll) add(beat, 46, 0.4, gate);
    else if (
      (late && !rolling) ||
      (!feet.length && !beforeVoice && hands.some((n) => at(n, beat))) ||
      (!rolling && feet.length && hands.some((n) => at(n, beat)))
    )
      add(beat, 42, 0.36);
    if (late) add(late.start % 4, 36, late.velocity, lilt ? 2 / 3 : 0.5);
    else if (roll) {
      add(beat + 1 / 3, 42, 0.32, beat < 2 ? 1 / 3 : 2 / 3);
      if (beat < 2) add(beat + 2 / 3, 37, 0.4, 1 / 3);
    } else if (
      !air &&
      useHat &&
      !(beat === 3 && ((push && feet.some((n) => at(n, 0.5))) || breakAfter)) &&
      (floating ||
        (!feet.length && beforeVoice) ||
        hands.some((n) => at(n, beat + 0.5)) ||
        (snare && (feet.length || rolling)) ||
        (beat === 0 && supports((b) => b.hands.some((n) => at(n, 0.5)))))
    ) {
      const open = floating || (beat === 3 && !rolling && bar.hands.some((n) => n.midi === 46));
      add(beat + 0.5, open ? 46 : 42, open ? 0.48 : 0.32);
    }
    if (roll || lilt) {
      const group = strokes.slice(start);
      if (group.length < 2) return;
      group.forEach((n, i) => {
        n.sourceTuplet = {
          group: 'vp-roll-' + (index * 4 + beat),
          index: i,
          count: group.length,
          actual: 3,
          normal: 2,
          type: n.duration < 0.5 ? 'eighth' : 'quarter',
          dots: 0,
          bracket: true,
        };
      });
    }
  }
  return strokes;
}

// Reconsider a whole bar if it would crowd a retained stroke just outside it.
export function steadyPocket(p: ScoreProject, kit: ScorePart, line: NoteEvent[]) {
  const options = p.arrangement?.options;
  if (
    options?.vocalWriting !== 'ensemble-2' ||
    options.engine !== 'groove' ||
    options.difficulty === 'easy' ||
    p.timeSignature.join('/') !== '4/4' ||
    p.parts.some((v) => v.symbols?.some((m) => m.tool.startsWith('tempo-')))
  )
    return line;
  const firstLead = Math.min(
    ...p.parts
      .filter((v) => v.role === 'lead')
      .flatMap((v) => v.notes.filter((n) => n.midi !== null).map((n) => n.start)),
  );
  const bucket = (events: NoteEvent[]) => {
    const result = Array.from({ length: p.measures }, (): NoteEvent[] => []);
    for (const n of events) result[Math.floor(n.start / 4)]?.push(n);
    return result;
  };
  const bars = bucket(kit.notes).map(describe);
  line = lipPickups(p, bars, line);
  if (bars.filter((b) => b.safe && b.backs.length === 2 && b.hands.length).length < 4) return line;
  const original = bucket(line);
  const gap = ((options.difficulty === 'advanced' ? 0.115 : 0.165) * p.tempo) / 60;
  if (gap > 0.5) return line;
  const reduced: NoteEvent[] = [];
  const bass = options.difficulty === 'medium' && !kit.muted && kit.volume > 0
    ? p.parts.find(v => v.role === 'bass' && !v.muted && v.volume > 0) : undefined;
  const low = bucket(bass?.notes ?? []);
  let written = 0, paired = 0;
  for (let i = 0; i < bars.length; i++) {
    const shared = shareFoot(bars, i, low[i], gap);
    const phrase = riffPocket(bars, i, low[i], gap) ?? pocket(bars, i, i * 4 < firstLead, gap <= 1 / 3, shared);
    const prev = reduced.at(-1);
    const next = original[i + 1]?.[0];
    if (
      phrase &&
      phrase.every((n, j) => {
        const before = phrase[j - 1] ?? prev;
        return !before || n.start - before.start >= Math.max(gap, before.duration) - eps;
      }) &&
      (!phrase.length || !next || next.start - phrase.at(-1)!.start >= gap - eps)
    ) {
      reduced.push(...phrase);
      if (shared) paired++;
      written++;
    } else reduced.push(...original[i]);
  }
  if (!written) return line;
  const { seconds } = scoreClock(p);
  const limit = phraseLimitSeconds(options.difficulty);
  for (const span of vocalPhrases(reduced, seconds)) {
    let first = span.first;
    while (seconds(span.end) - seconds(reduced[first].start) > limit) {
      let place = -1;
      for (let j = first + 1; j < span.last; j++) {
        const n = reduced[j];
        if (seconds(n.start + 0.25) > seconds(reduced[first].start) + limit) break;
        const prev = reduced[j - 1];
        const fixed = prev.sourceTuplet || !prev.id.startsWith('pocket-');
        if (
          !n.id.startsWith('pocket-') ||
          n.sourceTuplet ||
          (n.midi !== 42 && n.midi !== 46) ||
          seconds(reduced[j + 1].start) - seconds(prev.start + (fixed ? prev.duration : 0.25)) <
            MIN_BREATH_SECONDS
        )
          continue;
        if (place < 0 || n.start % 4 === 3.5 || reduced[place].start % 4 !== 3.5) place = j;
      }
      if (place < 0) break;
      reduced[place].velocity = 0;
      const before = reduced[place - 1];
      if (before.id.startsWith('pocket-') && !before.sourceTuplet)
        before.duration = Math.min(before.duration, 0.25);
      first = place + 1;
    }
  }
  p.arrangement!.report.changes.push(
    'VP 按反复出现的底鼓和军鼓组织了 ' + written + ' 小节。弱拍和过门为单人口技改写，留出换气。',
  );
  if (paired) p.arrangement!.report.changes.push('有 ' + paired + ' 小节由 Bass 唱切分，VP 改用附近反复出现的底鼓节奏，给军鼓留出收音时间。');
  return reduced.filter((n) => n.velocity > 0);
}
