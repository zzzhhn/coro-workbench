export const MOUTH_RATE = 24000;

/** The same GM gesture can be sung differently. Only explicit syllables on
 * the pop VP bank opt in. These short air and tongue sounds have no note
 * target and use identical excitation for offline and live comparisons. */
export function mouthColor(midi: number, lyric: string | undefined, gate: number): Float32Array | undefined {
  if (midi !== 36 && midi !== 37 && midi !== 46) return;
  const text = lyric?.trim().toLowerCase();
  if (midi === 36 && text === 'p') {
    // Closed lips part briefly. Low-pass the air burst instead of triggering
    // a second pitched kick so the approaching downbeat keeps its weight.
    const size = Math.floor(MOUTH_RATE * Math.min(gate, .075));
    if (!(size > 2)) return;
    const wave = new Float32Array(size);
    let seed = 47, low = 0, body = 0;
    for (let i = 0; i < size; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      low += .39 * (seed / 2147483648 - 1 - low);
      body += .26 * (low - body);
      wave[i] = Math.min(1, i / 18, (size - i - 1) / 48) *
        (.5 * low + .86 * body) * Math.exp(-i / (MOUTH_RATE * .014));
    }
    return wave;
  }
  const hiss = midi === 46 && text === 'tsi';
  if (!hiss && !(midi === 37 && text === 'ka')) return;
  const size = Math.floor(MOUTH_RATE * Math.min(gate, hiss ? .178 : .085));
  if (!(size > 2)) return;
  const wave = new Float32Array(size);
  let seed = 27, previous = 0;
  for (let i = 0; i < size; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const air = seed / 2147483648 - 1;
    const t = i / MOUTH_RATE;
    const angle = 2 * Math.PI * t;
    // A narrow, airy 'ts' with a trailing sibilant versus a short hollow
    // click. Slide the click down during the release of the tongue.
    const sound = hiss
      ? .24 * (air - previous) + .09 * Math.sin(angle * 9620) + .07 * Math.sin(angle * 4780)
        + .06 * Math.sin(angle * 7640) + .05 * Math.sin(angle * 3820)
      : .16 * air + .28 * Math.sin(angle * (2580 - 1800 * t)) + .22 * Math.sin(angle * (993 - 1100 * t))
        + .13 * Math.sin(angle * 2840);
    previous = air;
    const edge = Math.min(1, i / 20, (size - i - 1) / 60);
    wave[i] = edge * sound * Math.exp(-t / (hiss ? .057 : .017));
  }
  return wave;
}

/** Synthesized mouth-percussion cues for rehearsal. The score and its GM
 * export retain the kick, backbeat, tom and hat gestures. */
export function vocalStroke(context: BaseAudioContext, destination: AudioNode, midi: number,
  time: number, volume: number, gate: number, breathNoise: AudioBuffer, pop = false): AudioScheduledSourceNode[] {
  const voiced = midi === 36 || midi === 45;
  const lip = midi === 36 || midi === 38;
  const open = midi === 46;
  const tail = Math.min(Math.max(0.045, gate), open ? 0.24 : pop && voiced ? .19 : lip ? 0.14 : voiced ? 0.17 : 0.065);
  const nodes: AudioScheduledSourceNode[] = [];
  if (voiced || midi === 38) {
    const body = context.createOscillator();
    const envelope = context.createGain();
    body.type = 'sine';
    const pitch = midi === 36 ? 155 : midi === 45 ? 215 : 190;
    body.frequency.setValueAtTime(pitch, time);
    // Reach the low register while there's still energy in the kick.
    if (pop && midi === 36) body.frequency.exponentialRampToValueAtTime(65, time + Math.min(.033, tail * .5));
    body.frequency.exponentialRampToValueAtTime(pitch * (midi === 36 ? 0.34 : 0.58), time + tail);
    envelope.gain.setValueAtTime(volume * (midi === 38 ? 0.22 : 0.74), time);
    if (pop) envelope.gain.exponentialRampToValueAtTime(Math.max(.0001, volume * (voiced ? .28 : .09)), time + tail * .35);
    envelope.gain.exponentialRampToValueAtTime(0.0001, time + tail);
    body.connect(envelope).connect(destination);
    body.onended = () => { body.disconnect(); envelope.disconnect(); };
    body.start(time); body.stop(time + tail);
    nodes.push(body);
  }
  const air = context.createBufferSource();
  air.buffer = breathNoise;
  const filter = context.createBiquadFilter();
  filter.type = 'bandpass';
  const hiss = open || midi === 42;
  filter.frequency.setValueAtTime(hiss ? 7100 : pop && midi === 38 ? 3400 : lip ? 1900 : 1150, time);
  filter.frequency.exponentialRampToValueAtTime(hiss ? 4500 : lip ? 1050 : 750, time + tail);
  filter.Q.value = hiss ? 0.9 : 1.3;
  const breath = context.createGain();
  const release = voiced ? Math.min(tail, 0.03) : tail;
  breath.gain.setValueAtTime(Math.max(0.0001, volume * (voiced ? 0.27 : 0.9)), time);
  if (pop && midi === 38) {
    // A short pair of breath impulses gives the backbeat a clap-like edge.
    // They share one release and stay inside one written stroke.
    breath.gain.exponentialRampToValueAtTime(Math.max(.0001, volume * .33), time + release * .08);
    breath.gain.linearRampToValueAtTime(volume * .94, time + release * .115);
    breath.gain.linearRampToValueAtTime(volume * .49, time + release * .38);
  } else if (pop && !voiced) breath.gain.exponentialRampToValueAtTime(Math.max(.0001, volume * .28), time + release * .36);
  breath.gain.exponentialRampToValueAtTime(0.0001, time + release);
  air.connect(filter).connect(breath).connect(destination);
  air.onended = () => { air.disconnect(); filter.disconnect(); breath.disconnect(); };
  air.start(time); air.stop(time + release);
  nodes.push(air);
  return nodes;
}

/** Whispered rhythm cue, mixed against choir_aahs, not the much shorter VP
 * attacks. Move the vowel resonances gently without a periodic pitch source. */
export function spokenAttack(context: BaseAudioContext, destination: AudioNode, time: number,
  level: number, gate: number, noise: AudioBuffer, beat: number): AudioScheduledSourceNode[] {
  const length = Math.min(gate * .92, .22);
  const air = context.createBufferSource();
  air.buffer = noise;
  const nodes: AudioNode[] = [];
  const shade = Math.sin(beat * 2.3);
  for (const [from, to, strength, seconds] of [
    [650 + shade * 95, 485, .19, length],
    [1450 - shade * 240, 1190, .079, length * .92],
    [3150, 2350, .025, length * .64],
  ]) {
    const formant = context.createBiquadFilter();
    formant.type = 'bandpass';
    formant.Q.value = 5;
    formant.frequency.setValueAtTime(from, time);
    formant.frequency.exponentialRampToValueAtTime(to, time + seconds);
    const gain = context.createGain();
    gain.gain.setValueAtTime(0, time);
    gain.gain.linearRampToValueAtTime(level * strength, time + seconds * .23);
    gain.gain.linearRampToValueAtTime(level * strength * .72, time + seconds * .53);
    gain.gain.linearRampToValueAtTime(level * strength * .12, time + seconds * .87);
    gain.gain.linearRampToValueAtTime(0, time + seconds);
    air.connect(formant).connect(gain).connect(destination);
    nodes.push(formant, gain);
  }
  air.onended = () => { air.disconnect(); nodes.forEach(node => node.disconnect()); };
  air.start(time, Math.abs(beat * .371) % .7);
  air.stop(time + length);
  return [air];
}
