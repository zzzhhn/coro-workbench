/** Synthesized mouth-percussion cues for rehearsal. The score and its GM
 * export retain the kick, backbeat, tom and hat gestures. */
export function vocalStroke(context: BaseAudioContext, destination: AudioNode, midi: number,
  time: number, volume: number, gate: number, breathNoise: AudioBuffer): AudioScheduledSourceNode[] {
  const voiced = midi === 36 || midi === 45;
  const lip = midi === 36 || midi === 38;
  const open = midi === 46;
  const tail = Math.min(Math.max(0.045, gate), open ? 0.24 : lip ? 0.14 : voiced ? 0.17 : 0.065);
  const nodes: AudioScheduledSourceNode[] = [];
  if (voiced || midi === 38) {
    const body = context.createOscillator();
    const envelope = context.createGain();
    body.type = 'sine';
    const pitch = midi === 36 ? 155 : midi === 45 ? 215 : 190;
    body.frequency.setValueAtTime(pitch, time);
    body.frequency.exponentialRampToValueAtTime(pitch * (midi === 36 ? 0.34 : 0.58), time + tail);
    envelope.gain.setValueAtTime(volume * (midi === 38 ? 0.22 : 0.74), time);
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
  filter.frequency.setValueAtTime(hiss ? 7100 : lip ? 1900 : 1150, time);
  filter.frequency.exponentialRampToValueAtTime(hiss ? 4500 : lip ? 1050 : 750, time + tail);
  filter.Q.value = hiss ? 0.9 : 1.3;
  const breath = context.createGain();
  const release = voiced ? Math.min(tail, 0.03) : tail;
  breath.gain.setValueAtTime(Math.max(0.0001, volume * (voiced ? 0.27 : 0.9)), time);
  breath.gain.exponentialRampToValueAtTime(0.0001, time + release);
  air.connect(filter).connect(breath).connect(destination);
  air.onended = () => { air.disconnect(); filter.disconnect(); breath.disconnect(); };
  air.start(time); air.stop(time + release);
  nodes.push(air);
  return nodes;
}
