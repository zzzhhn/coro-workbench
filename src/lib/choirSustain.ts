/**
 * Prepare a decoded choir sample once, before it enters the shared cache.
 * Retain its attack. Match the vowel near the old loop boundary, then
 * blend into the frames *before* the loop start so the wrap is contiguous.
 */
export function prepareChoirLoop(buffer: AudioBuffer) {
  const { length, sampleRate: hz } = buffer;
  if (length <= 0.8 * hz) return;
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
  const start = Math.round(length * 0.35);
  const nominal = Math.round(length * 0.7);
  const radius = Math.round(hz * 0.012);
  const fade = Math.max(2, Math.round(hz * 0.04));
  const stride = Math.max(1, Math.floor(hz / 6000));
  let end = nominal;
  let best = Infinity;
  // Use one cut for both channels. Sample the correlation window sparsely,
  // but allow every frame as a cut so high voices stay in phase.
  for (let candidate = nominal - radius; candidate <= nominal + radius; candidate++) {
    let distance = 0;
    for (const samples of channels) {
      for (let i = 1; i <= fade; i += stride) {
        const d = samples[start - i] - samples[candidate - i];
        distance += d * d;
      }
    }
    if (distance < best || (distance === best && Math.abs(candidate - nominal) < Math.abs(end - nominal))) {
      best = distance;
      end = candidate;
    }
  }
  for (let i = 0; i < fade; i++) {
    const weight = 0.5 - 0.5 * Math.cos((Math.PI * i) / (fade - 1));
    for (const samples of channels) {
      const at = end - fade + i;
      samples[at] = (1 - weight) * samples[at] + weight * samples[start - fade + i];
    }
  }
  return { start: start / hz, end: end / hz };
}
