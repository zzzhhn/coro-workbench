type DrumContext = AudioContext | OfflineAudioContext;

interface DrumBody {
  level: number;
  startHz: number;
  endHz: number;
  pitchDecay: number;
  decay: number;
  overtone: number;
}

interface DrumTexture {
  level: number;
  lowHz: number;
  highHz: number;
  decay: number;
  rebounds?: readonly number[];
}

interface DrumMetal {
  level: number;
  frequencies: readonly number[];
  decay: number;
}

interface DrumVoice {
  length: number;
  body?: DrumBody;
  texture: DrumTexture;
  metal?: DrumMetal;
}

const kicks = new Map<number, DrumVoice>([
  [
    35,
    {
      length: 0.24,
      body: { level: 0.74, startHz: 106, endHz: 52, pitchDecay: 0.033, decay: 0.056, overtone: 0.08 },
      texture: { level: 0.16, lowHz: 250, highHz: 2200, decay: 0.012 },
    },
  ],
  [
    36,
    {
      length: 0.24,
      body: { level: 0.78, startHz: 122, endHz: 47, pitchDecay: 0.026, decay: 0.054, overtone: 0.12 },
      texture: { level: 0.25, lowHz: 440, highHz: 3900, decay: 0.009 },
    },
  ],
]);
const shell = { level: 0.37, startHz: 238, endHz: 173, pitchDecay: 0.025, decay: 0.038, overtone: 0.27 };
const hatModes = [3245, 4331, 6133, 7699];
const rideModes = [986, 1687, 2291, 3511, 5547];
const crashModes = [1287, 2381, 3613, 4957, 6449, 8179];

const voices = new Map<number, DrumVoice>([
  [
    37,
    {
      length: 0.09,
      body: { ...shell, level: 0.34, startHz: 672, endHz: 640, decay: 0.015 },
      texture: { level: 0.42, lowHz: 950, highHz: 5800, decay: 0.012 },
    },
  ],
  [38, { length: 0.23, body: shell, texture: { level: 0.68, lowHz: 590, highHz: 6300, decay: 0.043 } }],
  [
    39,
    {
      length: 0.18,
      texture: { level: 0.59, lowHz: 710, highHz: 6500, decay: 0.023, rebounds: [0.01, 0.021, 0.034] },
    },
  ],
  [
    40,
    {
      length: 0.2,
      body: { ...shell, endHz: 197, decay: 0.025 },
      texture: { level: 0.72, lowHz: 1100, highHz: 7100, decay: 0.031 },
    },
  ],
  [
    42,
    {
      length: 0.09,
      texture: { level: 0.39, lowHz: 4100, highHz: 13700, decay: 0.016 },
      metal: { level: 0.14, frequencies: hatModes, decay: 0.015 },
    },
  ],
  [
    44,
    {
      length: 0.07,
      texture: { level: 0.31, lowHz: 2800, highHz: 10400, decay: 0.012 },
      metal: { level: 0.13, frequencies: hatModes, decay: 0.01 },
    },
  ],
  [
    46,
    {
      length: 0.34,
      texture: { level: 0.42, lowHz: 3400, highHz: 12200, decay: 0.083 },
      metal: { level: 0.19, frequencies: hatModes, decay: 0.072 },
    },
  ],
  [
    49,
    {
      length: 0.77,
      texture: { level: 0.37, lowHz: 2050, highHz: 10500, decay: 0.185 },
      metal: { level: 0.2, frequencies: crashModes, decay: 0.18 },
    },
  ],
  [
    51,
    {
      length: 0.64,
      texture: { level: 0.23, lowHz: 2300, highHz: 10400, decay: 0.096 },
      metal: { level: 0.29, frequencies: rideModes, decay: 0.19 },
    },
  ],
  [
    52,
    {
      length: 0.65,
      texture: { level: 0.37, lowHz: 1450, highHz: 9000, decay: 0.145 },
      metal: { level: 0.2, frequencies: crashModes, decay: 0.162 },
    },
  ],
  [
    53,
    {
      length: 0.51,
      texture: { level: 0.23, lowHz: 2700, highHz: 11500, decay: 0.042 },
      metal: { level: 0.36, frequencies: rideModes, decay: 0.14 },
    },
  ],
  [
    54,
    {
      length: 0.29,
      texture: { level: 0.38, lowHz: 1900, highHz: 10400, decay: 0.034, rebounds: [0.012, 0.027, 0.051] },
      metal: { level: 0.27, frequencies: [2213, 3121, 3911, 5381, 6971], decay: 0.065 },
    },
  ],
  [
    55,
    {
      length: 0.38,
      texture: { level: 0.32, lowHz: 3300, highHz: 12500, decay: 0.08 },
      metal: { level: 0.18, frequencies: crashModes, decay: 0.07 },
    },
  ],
  [
    57,
    {
      length: 0.82,
      texture: { level: 0.37, lowHz: 1800, highHz: 9700, decay: 0.2 },
      metal: { level: 0.22, frequencies: crashModes, decay: 0.22 },
    },
  ],
  [
    59,
    {
      length: 0.7,
      texture: { level: 0.27, lowHz: 2000, highHz: 9700, decay: 0.11 },
      metal: { level: 0.29, frequencies: rideModes, decay: 0.2 },
    },
  ],
]);

const toms = [41, 43, 45, 47, 48, 50];
const cymbalFallback: DrumVoice = {
  length: 0.09,
  texture: { level: 0.26, lowHz: 4700, highHz: 12900, decay: 0.016 },
};

function voiceFor(midi: number): DrumVoice {
  const configured = voices.get(midi) ?? kicks.get(midi <= 35 ? 35 : midi);
  if (configured) return configured;
  const tom = toms.indexOf(midi);
  if (tom < 0) return cymbalFallback;
  const endHz = 78 * 2 ** (tom / 6);
  return {
    length: 0.27,
    body: { level: 0.58, startHz: endHz * 1.48, endHz, pitchDecay: 0.04, decay: 0.064, overtone: 0.18 },
    texture: { level: 0.28, lowHz: 240, highHz: 4800, decay: 0.013 },
  };
}

/** Deterministic, local drum source with separate membrane, wire and metal layers. */
export function synthesizeDrumHit(midi: number, sampleRate: number): Float32Array {
  const voice = voiceFor(midi);
  const samples = new Float32Array(Math.ceil(sampleRate * voice.length));
  const dt = 1 / sampleRate;
  const phaseStep = 2 * Math.PI * dt;
  const texture = voice.texture;
  const lowCoefficient = 1 - Math.exp(-phaseStep * Math.min(texture.lowHz, sampleRate * 0.42));
  const highCoefficient = 1 - Math.exp(-phaseStep * Math.min(texture.highHz, sampleRate * 0.46));
  const metal = voice.metal;
  const modes = metal?.frequencies.filter((frequency) => frequency < sampleRate * 0.44) ?? [];
  const body = voice.body;
  let seed = (123456789 ^ (midi * 2654435761)) >>> 0;
  let phase = 0;
  let lowState = 0;
  let highState = 0;
  for (let i = 0; i < samples.length; i++) {
    const time = i * dt;
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const noise = seed / 2147483648 - 1;
    lowState += lowCoefficient * (noise - lowState);
    highState += highCoefficient * (noise - highState);
    let decay = Math.exp(-time / texture.decay);
    for (const [index, delay] of (texture.rebounds ?? []).entries()) {
      if (time >= delay) decay += 0.52 ** (index + 1) * Math.exp(-(time - delay) / (texture.decay * 0.57));
    }
    let value = (highState - lowState) * decay * texture.level * 2.5;
    if (body) {
      phase += phaseStep * (body.endHz + (body.startHz - body.endHz) * Math.exp(-time / body.pitchDecay));
      value +=
        (Math.sin(phase) + body.overtone * Math.sin(phase * 2.27)) *
        body.level *
        Math.exp(-time / body.decay);
    }
    if (metal && modes.length) {
      let ring = 0;
      for (const frequency of modes) ring += Math.sin(2 * Math.PI * time * frequency);
      value += (ring / Math.sqrt(modes.length)) * metal.level * Math.exp(-time / metal.decay);
    }
    const edge = Math.min(1, time / 0.001, (voice.length - time) / 0.012);
    samples[i] = Math.tanh(value * edge);
  }
  return samples;
}

const buffers = new WeakMap<DrumContext, Map<number, AudioBuffer>>();

export function scheduleDrumHit(
  context: DrumContext,
  destination: AudioNode,
  midi: number,
  time: number,
  volume: number,
): AudioScheduledSourceNode[] {
  let kit = buffers.get(context);
  if (!kit) {
    kit = new Map();
    buffers.set(context, kit);
  }
  let buffer = kit.get(midi);
  if (!buffer) {
    const samples = synthesizeDrumHit(midi, context.sampleRate);
    buffer = context.createBuffer(1, samples.length, context.sampleRate);
    buffer.getChannelData(0).set(samples);
    kit.set(midi, buffer);
  }
  const gain = context.createGain();
  gain.gain.setValueAtTime(volume, time);
  gain.connect(destination);
  const source = context.createBufferSource();
  source.buffer = buffer;
  source.connect(gain);
  source.onended = () => {
    source.disconnect();
    gain.disconnect();
  };
  source.start(time);
  return [source];
}
