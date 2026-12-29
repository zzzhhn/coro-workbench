import type { NoteEvent, ScorePart, ScoreProject } from './types';
import { GRACE_ATTACK, ORIGINAL_ATTACK, type PerformedNote } from './graceNotes';
import { validateProject } from './music';
import { noteAttackAccent, noteGateRatio, notePlaybackLevel } from './dynamics';
import { closingRelease, heldExpression } from './symbolPerformance';
import { performanceNotes } from './performance';
import { scoreClock } from './scoreClock';
import { prepareChoirLoop } from './choirSustain';
import { scheduleDrumHit } from './drumKitAudio';
import { mouthColor, MOUTH_RATE, spokenAttack, vocalStroke } from './vocalPercussionAudio';
import { speakRhythm, SPEECH_RATE } from './spokenVoice';
import { carryVowels, mouthAttack, POP_LOOP, popEnvelope, popSample, vowelShape } from './popVoice';
import { onsetPreviewEnvelope, type OnsetPreviewClip } from './onsetPreview';
import { connectVowelTurns, turnEnvelope } from './vowelTurns';

type Context = AudioContext | OfflineAudioContext;
type Bank = Record<string, string>;
export type PlaybackMode = 'score' | 'source';
export interface PlaybackState {
  playing: boolean;
  beat: number;
  mode: PlaybackMode;
  peak: number;
}
export interface PlaybackOptions {
  mode: PlaybackMode;
  startBeat: number;
  loop: boolean;
  loopStart: number;
  loopEnd: number;
  /** One-shot score excerpt; leave the user's rehearsal loop unchanged. */
  stopAt?: number;
  metronome: boolean;
  countIn: boolean;
  sourceUrl?: string;
}

const bankPromises = new Map<string, Promise<Bank>>();
/** Seconds of music that must have decoded samples before score playback starts. */
export const PLAYBACK_READY_SECONDS = 2.5;
/** Release the audio device after this long without playback. */
export const IDLE_SUSPEND_MS = 20000;

// A listening preference, never rendered into downloads or saved part gains.
export const MONITOR_BOOST = 1.2;
let peakCurve: Float32Array<ArrayBuffer> | undefined;
export function connectMonitor(context: AudioContext, input: AudioNode, output: AudioNode, previous: number) {
  const gain = context.createGain();
  input.connect(gain);
  gain.gain.value = previous * MONITOR_BOOST;
  if (!context.createWaveShaper) {
    gain.connect(output);
    return;
  }
  // Leave headroom before the shaper: its input domain ends at ±1.
  // The transfer is linear below .88 and approaches .99 on hot peaks.
  gain.gain.value /= 2;
  const ceiling = context.createWaveShaper();
  ceiling.curve = peakCurve ??= Float32Array.from({ length: 4097 }, (_, i) => {
    const x = (i - 2048) / 1024;
    return Math.abs(x) <= .88 ? x : Math.sign(x) * (.88 + .11 * Math.tanh((Math.abs(x) - .88) / .11));
  });
  gain.connect(ceiling);
  ceiling.connect(output);
}
const sampleBuffers = new Map<string, { buffer: AudioBuffer; loop?: ReturnType<typeof prepareChoirLoop> }>();
const flatNames = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const nameForMidi = (midi: number) => `${flatNames[midi % 12]}${Math.floor(midi / 12) - 1}`;
const quarterBeats = (project: ScoreProject) => (project.timeSignature[0] * 4) / project.timeSignature[1];

function bankFor(part: ScorePart): string {
  if (part.instrument === 'pop_voice') return 'pop_voice';
  if (part.role !== 'instrument' && part.role !== 'percussion') {
    if (part.instrument.toLowerCase().includes('voice') || part.instrument.toLowerCase().includes('choir'))
      return 'choir_aahs';
  }
  if (part.program === 4) return 'electric_piano_1';
  if (part.program === 27) return 'electric_guitar_clean';
  if (part.program === 33) return 'electric_bass_finger';
  if (part.program === 98) return 'fx_3_crystal';
  if (part.program >= 52 && part.program <= 54) return 'choir_aahs';
  if (part.program >= 40 && part.program <= 41) return 'violin';
  if (part.program >= 42 && part.program <= 43) return 'cello';
  if (part.program >= 48 && part.program <= 51) return 'string_ensemble_1';
  if (part.program === 47) return 'timpani';
  if (part.program >= 24 && part.program <= 31) return 'acoustic_guitar_nylon';
  if (part.program >= 32 && part.program <= 39) return 'acoustic_bass';
  if (part.program === 57 || part.program === 58) return 'trombone';
  if (part.program === 60) return 'french_horn';
  if (part.program >= 56 && part.program <= 63) return 'trumpet';
  if (part.program >= 64 && part.program <= 67) return 'alto_sax';
  if (part.program === 68 || part.program === 69) return 'oboe';
  if (part.program === 70) return 'bassoon';
  if (part.program === 71) return 'clarinet';
  if (part.program >= 72 && part.program <= 79) return 'flute';
  if (part.program >= 16 && part.program <= 23) return 'church_organ';
  if (part.program >= 8 && part.program <= 10) return 'vibraphone';
  if (part.program === 11) return 'vibraphone';
  if (part.program === 12 || part.program === 13) return 'marimba';
  if (part.program === 14 || part.program === 15) return 'tubular_bells';
  if (part.program >= 80 && part.program <= 87) return 'lead_2_sawtooth';
  if (part.program >= 88 && part.program <= 99) return 'pad_2_warm';
  return 'acoustic_grand_piano';
}

export const sampleBankFor = bankFor;

function sampleFor(part: ScorePart, midi: number, lyric?: string): [string, number] {
  return part.instrument === 'pop_voice' ? popSample(part.role, midi, lyric) : [bankFor(part), midi];
}

function soundingNotes(project: ScoreProject, part: ScorePart, joinTurns = true) {
  const events = performanceNotes(part, project.tempo, project.measures * quarterBeats(project), project.key);
  if (part.instrument !== 'pop_voice') return events;
  // Carrying text first would turn an inherited vowel into a second written word.
  return carryVowels(joinTurns ? connectVowelTurns(project, part, events) : events);
}

export function metronomeGrid(project: Pick<ScoreProject, 'timeSignature'>): {
  step: number;
  measure: number;
} {
  const [numerator, denominator] = project.timeSignature;
  const measure = (numerator * 4) / denominator;
  const step = denominator === 8 && numerator > 3 && numerator % 3 === 0 ? 1.5 : 4 / denominator;
  return { step, measure };
}

export function normalizedLoop(project: ScoreProject, options: PlaybackOptions): PlaybackOptions {
  const total = project.measures * quarterBeats(project);
  const end = Math.max(0.001, Math.min(total, options.loopEnd));
  const start = Math.max(0, Math.min(end - 0.001, options.loopStart));
  return { ...options, loopStart: start, loopEnd: end };
}

export function sourceBeatLength(project: ScoreProject): number {
  const audio = project.originalAudio;
  return audio
    ? (Math.max(0.001, audio.duration - audio.offsetSeconds) * (audio.tempo ?? project.tempo)) / 60
    : project.measures * quarterBeats(project);
}

async function fetchBank(name: string): Promise<Bank> {
  if (!bankPromises.has(name))
    bankPromises.set(
      name,
      fetch(`/soundfonts/${name}.json`)
        .then(async (response) => {
          if (!response.ok) throw new Error(`本地音色 ${name} 未找到，请检查安装。`);
          return (await response.json()) as Bank;
        })
        .catch((error) => {
          bankPromises.delete(name);
          throw error;
        }),
    );
  return bankPromises.get(name)!;
}

async function decodeSample(context: Context, bank: string, midi: number): Promise<AudioBuffer> {
  const key = `${context.sampleRate}:${bank}:${midi}`;
  const existing = sampleBuffers.get(key);
  if (existing) return existing.buffer;
  const [file, layer] = bank.split(':');
  const samples = await fetchBank(file);
  const name = (layer ? layer + '-' : '') + nameForMidi(Math.max(21, Math.min(108, midi)));
  const data = samples[name];
  if (!data) throw new Error(`本地音色缺少 ${bank}/${name}`);
  const bytes = Uint8Array.from(atob(data.split(',')[1]), (c) => c.charCodeAt(0));
  const decoded = await context.decodeAudioData(bytes.buffer);
  const loop = bank === 'choir_aahs' ? prepareChoirLoop(decoded) : undefined;
  sampleBuffers.set(key, { buffer: decoded, loop });
  return decoded;
}

/** Distinct (bank, pitch) samples a project needs. With ``window`` only notes
 * sounding inside [from, to) beats are returned, in the order they first sound. */
export function sampleRequests(
  project: ScoreProject,
  window?: { from: number; to: number },
): Array<[string, number]> {
  const requests = new Map<string, { at: number; value: [string, number] }>();
  for (const part of project.parts) {
    if (part.role === 'percussion') continue;
    const notes = part.instrument === 'pop_voice' || part.notes.some(note => note.ornament || note.graceBefore?.length)
      ? soundingNotes(project, part)
      : part.notes;
    for (const note of notes) {
      if (note.midi === null || note.vocalDelivery === 'spoken') continue;
      if (window && (note.start >= window.to || note.start + note.duration <= window.from)) continue;
      const value = sampleFor(part, note.midi, note.lyric);
      const key = value.join(':');
      const at = Math.max(note.start, window?.from ?? 0);
      const known = requests.get(key);
      if (!known || at < known.at) requests.set(key, { at, value });
    }
  }
  return [...requests.values()].sort((a, b) => a.at - b.at).map((entry) => entry.value);
}

async function decodeAll(context: Context, queue: Array<[string, number]>, workers = 8): Promise<void> {
  const pending = [...queue];
  await Promise.all(
    Array.from({ length: Math.min(workers, pending.length) }, async () => {
      while (pending.length) {
        const [bank, midi] = pending.shift()!;
        await decodeSample(context, bank, midi);
      }
    }),
  );
}

export async function prepareSamples(context: Context, project: ScoreProject): Promise<void> {
  await decodeAll(context, sampleRequests(project));
}

export function samplesReady(context: Context, project: ScoreProject): boolean {
  return sampleRequests(project).every(([bank, midi]) => sampleBuffers.has(`${context.sampleRate}:${bank}:${midi}`));
}

const noiseBuffers = new WeakMap<Context, AudioBuffer>();
function noise(context: Context): AudioBuffer {
  let buffer = noiseBuffers.get(context);
  if (!buffer) {
    buffer = context.createBuffer(1, context.sampleRate, context.sampleRate);
    const data = buffer.getChannelData(0);
    let seed = 123456789;
    for (let i = 0; i < data.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      data[i] = (seed / 4294967296) * 2 - 1;
    }
    noiseBuffers.set(context, buffer);
  }
  return buffer;
}

function syllableNoise(context: Context, destination: AudioNode, note: NoteEvent, role: ScorePart['role'],
  time: number, level: number, duration: number): AudioScheduledSourceNode[] {
  const burst = mouthAttack(note, role);
  if (!burst) return [];
  const length = Math.min(duration * .32, burst.length);
  const air = context.createBufferSource();
  air.buffer = noise(context);
  const filter = context.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = burst.frequency;
  const gain = context.createGain();
  gain.gain.setValueAtTime(0, time);
  gain.gain.linearRampToValueAtTime(level * burst.level, time + length * .15);
  gain.gain.linearRampToValueAtTime(0, time + length);
  air.connect(filter).connect(gain).connect(destination);
  air.onended = () => { air.disconnect(); filter.disconnect(); gain.disconnect(); };
  air.start(time, Math.abs(note.start * .317) % .8);
  air.stop(time + length);
  return [air];
}

function scheduleNote(
  context: Context,
  destination: AudioNode,
  part: ScorePart,
  note: NoteEvent,
  time: number,
  duration: number,
  offsetSeconds = 0,
  onset?: ReadonlyArray<{ seconds: number; cents: number }>,
  clock?: Pick<ReturnType<typeof scoreClock>, 'seconds'>,
): AudioScheduledSourceNode[] {
  if (note.midi === null || duration <= 0) return [];
  const volume = notePlaybackLevel(note);
  const attackVolume = volume * noteAttackAccent(note);
  if (volume <= 0) return [];
  const pop = part.instrument === 'pop_voice';
  const spoken = note.vocalDelivery === 'spoken';
  if (offsetSeconds > .03 && (spoken || part.role === 'percussion')) return [];
  if (spoken && !pop) return spokenAttack(context, destination, time, attackVolume, duration, noise(context), note.start);
  const wave = spoken ? speakRhythm(note, duration * noteGateRatio(note))
    : part.role === 'percussion' && part.instrument === 'pop_vp' ? mouthColor(note.midi, note.lyric, duration) : undefined;
  if (wave) {
    if (wave.length < 3) return [];
    const source = context.createBufferSource();
    source.buffer = context.createBuffer(1, wave.length, spoken ? SPEECH_RATE : MOUTH_RATE);
    source.buffer.getChannelData(0).set(wave);
    const gain = context.createGain();
    gain.gain.value = attackVolume;
    source.connect(gain).connect(destination);
    source.onended = () => { source.disconnect(); gain.disconnect(); };
    source.start(time);
    return [source];
  }
  if (part.role === 'percussion') {
    return part.instrument === 'vocal_percussion' || part.instrument === 'pop_vp'
      ? vocalStroke(context, destination, note.midi, time, attackVolume, duration, noise(context), part.instrument === 'pop_vp')
      : scheduleDrumHit(context, destination, note.midi, time, attackVolume);
  }
  const [bank, root] = sampleFor(part, note.midi, note.lyric);
  const sample = sampleBuffers.get(`${context.sampleRate}:${bank}:${root}`);
  if (!sample) return [];
  const { buffer, loop } = sample;
  const source = context.createBufferSource();
  const clamped = Math.max(21, Math.min(108, root));
  source.buffer = buffer;
  source.playbackRate.value = Math.pow(2, (note.midi - clamped) / 12);
  onset ??= turnEnvelope(note, offsetSeconds, duration);
  if (onset?.length) {
    source.detune.setValueAtTime(onset[0].cents, time);
    for (const point of onset) source.detune.linearRampToValueAtTime(point.cents, time + point.seconds);
  }
  const sustained = pop || [
    'violin',
    'cello',
    'flute',
    'choir_aahs',
    'string_ensemble_1',
    'trumpet',
    'trombone',
    'french_horn',
    'clarinet',
    'oboe',
    'bassoon',
    'alto_sax',
    'church_organ',
    'lead_2_sawtooth',
    'pad_2_warm',
  ].includes(bank);
  if (sustained && buffer.duration > 0.8) {
    source.loop = true;
    source.loopStart = pop ? POP_LOOP.start : (loop?.start ?? buffer.duration * 0.35);
    source.loopEnd = pop ? POP_LOOP.end : (loop?.end ?? buffer.duration * 0.7);
  }
  const gain = context.createGain();
  const performed=note as PerformedNote;
  const ornamental = note.ornament || (performed[GRACE_ATTACK] && !performed[ORIGINAL_ATTACK]);
  const gate = note.articulation === undefined || note.articulation === 'accent' ? .94 : noteGateRatio(note);
  const shape = pop ? popEnvelope(duration, gate, note) : undefined;
  const attack = shape?.attack ?? Math.min(sustained ? 0.045 : 0.005, ornamental ? duration * .2 : Infinity);
  const tail = clock && sustained && !ornamental ? closingRelease(part, note, clock, offsetSeconds, duration) : 0;
  const hold = tail ? duration - tail : shape?.hold ?? Math.max(attack, duration * gate);
  const release = tail || (shape?.release ?? (ornamental ? Math.min(.025, duration * .35) : bank === 'acoustic_grand_piano' ? 0.2 : 0.09));
  gain.gain.setValueAtTime(0, time);
  gain.gain.linearRampToValueAtTime(
    attackVolume,
    time + Math.min(attack, hold),
  );
  if (pop) {
    gain.gain.linearRampToValueAtTime(volume * .87, time + Math.min(.083, hold * .55));
    gain.gain.linearRampToValueAtTime(volume * .76, time + hold);
  } else gain.gain.setValueAtTime(volume, time + hold);
  gain.gain.linearRampToValueAtTime(0, time + hold + release);
  const mouth = pop && !ornamental ? vowelShape(note) : undefined;
  let formant: BiquadFilterNode | undefined;
  if (mouth && (mouth.close || (!offsetSeconds && mouth.open))) {
    formant = context.createBiquadFilter();
    formant.type = 'lowpass';
    formant.Q.value = -.5;
    const f = formant.frequency;
    const beginClosed = mouth.open && !offsetSeconds;
    f.setValueAtTime(beginClosed ? 710 : 8200, time);
    if (beginClosed) f.exponentialRampToValueAtTime(8200, time + Math.min(.084, hold * .36));
    if (mouth.close) {
      f.setValueAtTime(8200, time + hold - Math.min(.095, hold * .40));
      f.exponentialRampToValueAtTime(710, time + hold - Math.min(.030, hold * .12));
    }
    source.connect(formant).connect(gain);
  } else source.connect(gain);
  const expression = clock && sustained && !ornamental ? heldExpression(part, note, clock, offsetSeconds, hold) : [];
  const contour = expression.length ? context.createGain() : undefined;
  if (contour) {
    gain.connect(contour).connect(destination);
    for (const [i, point] of expression.entries()) {
      if (i === 0) contour.gain.setValueAtTime(point.factor, time + point.time);
      else contour.gain.linearRampToValueAtTime(point.factor, time + point.time);
    }
  } else gain.connect(destination);
  source.onended = () => { formant?.disconnect(); contour?.disconnect(); gain.disconnect(); };
  const offset =
    sustained && offsetSeconds
      ? source.loopStart
      : Math.min(offsetSeconds, Math.max(0, buffer.duration - 0.05));
  source.start(time, offset);
  source.stop(time + hold + release + 0.01);
  return pop && !offsetSeconds && !ornamental
    ? [source, ...syllableNoise(context, destination, note, part.role, time, attackVolume, hold)]
    : [source];
}

function click(
  context: Context,
  destination: AudioNode,
  time: number,
  accent: boolean,
): AudioScheduledSourceNode {
  const osc = context.createOscillator();
  const gain = context.createGain();
  osc.type = 'sine';
  osc.frequency.value = accent ? 1600 : 1050;
  gain.gain.setValueAtTime(accent ? 0.32 : 0.21, time);
  gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.035);
  osc.connect(gain);
  gain.connect(destination);
  osc.onended = () => gain.disconnect();
  osc.start(time);
  osc.stop(time + 0.04);
  return osc;
}

/** Rate of the last real output context; before the first press we guess the
 * common Mac/Bluetooth rate. A wrong guess only means the real context decodes
 * its own copies later, as it did before warming existed. */
let lastDeviceRate = 48000;

export class PlaybackEngine {
  private context?: AudioContext;
  private master?: GainNode;
  private analyser?: AnalyserNode;
  private meter = new Float32Array(256);
  private timer?: ReturnType<typeof setInterval>;
  private generation = 0;
  private nodes = new Set<AudioScheduledSourceNode>();
  private partGains = new Map<string, GainNode>();
  private mixerLevels = new Map<string, number>();
  private project?: ScoreProject;
  private events: Array<{ part: ScorePart; note: NoteEvent }> = [];
  private index = 0;
  private nextClick = 0;
  private anchorBeat = 0;
  private anchorTime = 0;
  // The scheduler moves its anchor on each wrap, before the device finishes
  // playing the previous pass. Keep the start of this transport separately.
  private audibleStart = { time: 0, beat: 0 };
  private clock!: ReturnType<typeof scoreClock>;
  private beat = 0;
  private playing = false;
  private options?: PlaybackOptions;
  private source?: HTMLAudioElement;
  private sourceNode?: MediaElementAudioSourceNode;
  private mediaPlaybackGeneration?: number;
  private partPanners: StereoPannerNode[] = [];
  private listener?: (state: PlaybackState) => void;

  subscribe(listener: (state: PlaybackState) => void) {
    this.listener = listener;
    return () => {
      this.listener = undefined;
    };
  }
  /** Read the beat at a UI gesture, independently of React or the 25 ms meter.
   * getOutputTimestamp accounts for the audio already queued to the device. */
  positionAt(timestamp = performance.now()) {
    const { context, options, project } = this;
    if (!this.playing || !context || !options || !project) return this.beat;
    if (options.mode === 'source' && this.source)
      return Math.max(0, (this.source.currentTime - (project.originalAudio?.offsetSeconds ?? 0)) *
        (project.originalAudio?.tempo ?? project.tempo) / 60);
    const stamp = context.getOutputTimestamp?.();
    const now = performance.now();
    const gesture = timestamp > 0 && timestamp <= now && now - timestamp < 1000 ? timestamp : now;
    const time = stamp?.performanceTime && stamp.contextTime && Math.abs(now - stamp.performanceTime) < 1000
      ? Math.min(context.currentTime, stamp.contextTime + (gesture - stamp.performanceTime) / 1000)
      : context.currentTime - (now - gesture) / 1000;
    const elapsed = Math.max(0, time - this.audibleStart.time);
    let seconds = this.clock.seconds(this.audibleStart.beat) + elapsed;
    if (options.loop) {
      const start = this.clock.seconds(options.loopStart);
      const end = this.clock.seconds(options.loopEnd);
      if (seconds >= end && end > start) seconds = start + (seconds - end) % (end - start);
    }
    return Math.min(this.clock.beat(seconds), options.stopAt ?? project.measures * quarterBeats(project));
  }
  private emit() {
    let peak = 0;
    if (this.playing && this.analyser) {
      this.analyser.getFloatTimeDomainData(this.meter);
      for (const n of this.meter) peak = Math.max(peak, Math.abs(n));
    }
    this.listener?.({ playing: this.playing, beat: this.beat, mode: this.options?.mode ?? 'score', peak });
  }
  private async ready() {
    // Safari can leave a context 'interrupted' (or closed) after an audio route
    // change, e.g. switching to AirPods; resume() then never produces sound.
    const state = this.context?.state as string | undefined;
    if (this.context && (state === 'closed' || state === 'interrupted')) {
      this.dropContext();
    }
    const context = this.context ?? this.createContext();
    if (context.state === 'suspended') await context.resume();
    return context;
  }
  private createContext(): AudioContext {
    const context = new AudioContext();
    lastDeviceRate = context.sampleRate;
    this.context = context;
    this.master = context.createGain();
    this.master.gain.value = 0.64;
    const compressor = context.createDynamicsCompressor();
    compressor.threshold.value = -14;
    compressor.knee.value = 14;
    compressor.ratio.value = 5;
    this.analyser = context.createAnalyser();
    this.analyser.fftSize = 512;
    this.master.connect(compressor);
    // Adjust monitoring after compression. Preview, playback and the click
    // share this bus, while the offline mix keeps its original level.
    connectMonitor(context, compressor, this.analyser, 1.2);
    this.analyser.connect(context.destination);
    return context;
  }
  /** One <audio> element and one MediaElementSource per audio context.
   * Creating a new element (and source node) on every play leaks live media
   * players in WebKit; the source URL is swapped on the same element instead. */
  private mediaFor(context: AudioContext, url: string): HTMLAudioElement {
    if (!this.source || !this.sourceNode || this.sourceNode.context !== context) {
      this.releaseMedia();
      const media = new Audio();
      media.preload = 'auto';
      this.source = media;
      this.sourceNode = context.createMediaElementSource(media);
      this.sourceNode.connect(this.master!);
    }
    const media = this.source;
    const absolute = new URL(url, window.location.href).href;
    if (media.src !== absolute) media.src = url;
    return media;
  }
  private releaseMedia() {
    if (this.source) {
      this.source.pause();
      this.source.removeAttribute('src');
      this.source.load();
    }
    this.sourceNode?.disconnect();
    this.source = undefined;
    this.sourceNode = undefined;
    this.mediaPlaybackGeneration = undefined;
  }
  private async playMedia(media: HTMLAudioElement, generation: number) {
    this.mediaPlaybackGeneration = generation;
    try {
      await media.play();
    } catch (error) {
      if (generation !== this.generation) return;
      this.mediaPlaybackGeneration = undefined;
      throw error;
    }
    // The same element may already belong to a newer play or seek request.
    if (generation !== this.generation &&
      (media !== this.source || this.mediaPlaybackGeneration !== this.generation)) media.pause();
  }
  private dropContext() {
    this.releaseMedia();
    for (const gain of this.partGains.values()) gain.disconnect();
    this.partGains.clear();
    this.partPanners.forEach((panner) => panner.disconnect());
    this.partPanners = [];
    void this.context?.close().catch(() => undefined);
    this.context = undefined;
    this.master = undefined;
    this.analyser = undefined;
  }
  /** Decode every sample of a project in the background (opening a score, or
   * after playback has started), so a later play or jump does not wait. */
  async warm(project: ScoreProject): Promise<void> {
    if (!this.context || this.context.state === 'closed') return;
    const context = this.context;
    if (samplesReady(context, project)) return;
    try {
      await decodeAll(context, sampleRequests(project, { from: this.beat, to: Infinity }), 4);
      await decodeAll(context, sampleRequests(project), 4);
    } catch {
      /* A missing bank surfaces as a play error; warming is best effort. */
    }
  }
  /** Decode a score's samples before the first press, without opening the
   * audio device. A live AudioContext created outside a user gesture is left
   * 'interrupted' by Safari, so warming uses a short-lived OfflineAudioContext
   * at the device rate; the buffers are reused by the real context later. */
  prime(project: ScoreProject) {
    if (this.context && this.context.state !== 'closed' && (this.context.state as string) !== 'interrupted') {
      void this.warm(project);
      return;
    }
    const offline = new OfflineAudioContext(1, 1, this.context?.sampleRate ?? lastDeviceRate);
    void decodeAll(offline, sampleRequests(project), 4).catch(() => undefined);
  }
  private track(nodes: AudioScheduledSourceNode[]) {
    for (const node of nodes) {
      this.nodes.add(node);
      const cleanup = node.onended;
      node.onended = (event) => {
        cleanup?.call(node, event);
        this.nodes.delete(node);
        node.disconnect();
      };
    }
  }
  async play(project: ScoreProject, options: PlaybackOptions): Promise<void> {
    this.pause();
    const errors = validateProject(project);
    if (errors.length) throw new Error(errors[0]);
    const generation = ++this.generation;
    const context = await this.ready();
    if (generation !== this.generation) return;
    this.project = project;
    this.clock = scoreClock(project);
    options = normalizedLoop(project, options);
    this.options = options;
    const total =
      options.mode === 'source' ? sourceBeatLength(project) : project.measures * quarterBeats(project);
    this.beat = Math.max(0, Math.min(options.startBeat, Math.max(0, total - 0.01)));
    if (options.loop && (this.beat < options.loopStart || this.beat >= options.loopEnd))
      this.beat = options.loopStart;
    if (options.mode === 'source') {
      const url = options.sourceUrl ?? project.originalAudio?.url;
      if (!url) throw new Error('当前工程没有原始音频。请先导入音频，或生成示例试听。');
      const media = this.mediaFor(context, url);
      const sourceTempo = project.originalAudio?.tempo ?? project.tempo;
      if (project.tempo / sourceTempo < 0.25 || project.tempo / sourceTempo > 4)
        throw new Error('原音频变速支持原速的 0.25–4 倍。请调整速度，或改用谱曲播放。');
      media.currentTime = Math.max(
        0,
        (project.originalAudio?.offsetSeconds ?? 0) + (this.beat * 60) / sourceTempo,
      );
      media.playbackRate = project.tempo / sourceTempo;
      media.preservesPitch = true;
      await this.playMedia(media, generation);
      if (generation !== this.generation) return;
    } else {
      // Only the opening seconds must be ready before the first note sounds.
      // Everything else keeps decoding while playback runs; the scheduler looks
      // 160 ms ahead, and a sample that is still decoding is skipped once rather
      // than delaying the whole start.
      const lead = (PLAYBACK_READY_SECONDS * project.tempo) / 60;
      await decodeAll(context, sampleRequests(project, { from: this.beat, to: this.beat + lead }));
      if (generation !== this.generation) return;
      void this.warm(project);
      for (const gain of this.partGains.values()) gain.disconnect();
      this.partPanners.forEach((panner) => panner.disconnect());
      this.partPanners = [];
      this.partGains.clear();
      for (const part of project.parts) {
        const gain = context.createGain();
        const panner = context.createStereoPanner();
        panner.pan.value = part.pan ?? 0;
        gain.connect(panner);
        panner.connect(this.master!);
        this.partGains.set(part.id, gain);
        this.partPanners.push(panner);
      }
      this.mixerLevels.clear();
      this.updateMixer(project.parts);
    }
    this.prepareEvents(project);
    this.anchorBeat = this.beat;
    const preRoll = options.countIn && options.mode === 'score' ? quarterBeats(project) : 0;
    this.anchorTime = context.currentTime + 0.065 + (preRoll * 60) / project.tempo;
    this.audibleStart = { time: this.anchorTime, beat: this.anchorBeat };
    if (preRoll)
      for (let i = 0; i < preRoll; i += metronomeGrid(project).step)
        this.track([
          click(context, this.master!, context.currentTime + 0.065 + (i * 60) / project.tempo, i === 0),
        ]);
    this.resetIndex();
    this.playing = true;
    this.timer = setInterval(() => this.tick(), 25);
    this.tick();
    if (options.mode === 'score') void this.checkOutputClock(project, options, generation);
  }
  /** If the audio clock does not move after starting, the browser's audio
   * output is stuck (seen in Safari after a Bluetooth route change). Rebuild
   * the context once and restart from the same beat; report if that fails. */
  private async checkOutputClock(project: ScoreProject, options: PlaybackOptions, generation: number) {
    const context = this.context;
    if (!context) return;
    const before = context.currentTime;
    await new Promise((resolve) => setTimeout(resolve, 600));
    if (generation !== this.generation || !this.playing || context !== this.context) return;
    if (context.currentTime - before > 0.05) {
      this.restartedForClock = false;
      return;
    }
    const beat = this.beat;
    this.pause();
    this.dropContext();
    if (this.restartedForClock) {
      this.restartedForClock = false;
      this.onOutputProblem?.('浏览器的音频输出卡住了（常见于 Safari 切换蓝牙耳机后）。刷新页面通常不够：请完全退出浏览器（⌘Q）再打开，或改用 Chrome。');
      return;
    }
    this.restartedForClock = true;
    // Recovery must use the latest faders, not the mix captured at Play.
    await this.play(this.project ?? project, { ...options, startBeat: beat, countIn: false });
  }
  private restartedForClock = false;
  /** Called with a user-facing message when audio output cannot be recovered. */
  onOutputProblem?: (message: string) => void;
  private prepareEvents(project: ScoreProject) {
    this.events = project.parts
      .flatMap((part) => soundingNotes(project, part).filter((note) => note.midi !== null).map((note) => ({ part, note })))
      .sort((a, b) => a.note.start - b.note.start);
  }
  private resetIndex() {
    this.index = this.events.findIndex(
      (event) => event.note.start + event.note.duration > this.anchorBeat + 1e-6,
    );
    if (this.index < 0) this.index = this.events.length;
    const step = this.project ? metronomeGrid(this.project).step : 1;
    this.nextClick = Math.ceil((this.anchorBeat - 1e-6) / step) * step;
  }
  private tick() {
    if (!this.playing || !this.context || !this.project || !this.options) return;
    const { context, project, options } = this;
    const total =
      options.mode === 'source' ? sourceBeatLength(project) : project.measures * quarterBeats(project);
    const clickGrid = metronomeGrid(project);
    const end = Math.min(total, options.loop ? options.loopEnd : options.stopAt ?? total);
    if (options.mode === 'source' && this.source) {
      const sourceTempo = project.originalAudio?.tempo ?? project.tempo;
      this.beat = Math.max(
        0,
        ((this.source.currentTime - (project.originalAudio?.offsetSeconds ?? 0)) * sourceTempo) / 60,
      );
      if (this.beat >= end || this.source.ended) {
        if (options.loop) {
          this.source.currentTime = Math.max(
            0,
            (project.originalAudio?.offsetSeconds ?? 0) + (options.loopStart * 60) / sourceTempo,
          );
          this.beat = options.loopStart;
          this.nextClick = Math.ceil(options.loopStart / clickGrid.step) * clickGrid.step;
          const generation = this.generation;
          void this.playMedia(this.source, generation).catch(() => {
            if (generation === this.generation) this.pause();
          });
        } else {
          this.pause();
          this.beat = 0;
          this.emit();
          return;
        }
      }
      if (options.metronome && this.beat >= this.nextClick) {
        this.track([
          click(
            context,
            this.master!,
            context.currentTime + 0.003,
            this.nextClick % quarterBeats(project) < 0.01,
          ),
        ]);
        this.nextClick = (Math.floor(this.beat / clickGrid.step) + 1) * clickGrid.step;
      }
      this.emit();
      return;
    }
    const now = context.currentTime;
    const clock = this.clock;
    let origin = this.anchorTime - clock.seconds(this.anchorBeat);
    this.beat = Math.max(this.anchorBeat, clock.beat(now - origin));
    if (this.beat >= end) {
      if (!options.loop) {
        this.pause();
        this.beat = options.stopAt === undefined ? 0 : options.startBeat;
        this.emit();
        return;
      }
      this.anchorTime = origin + clock.seconds(end);
      this.anchorBeat = options.loopStart;
      origin = this.anchorTime - clock.seconds(this.anchorBeat);
      this.beat = Math.max(this.anchorBeat, clock.beat(now - origin));
      this.resetIndex();
    }
    const horizon = clock.beat(now + 0.16 - origin);
    while (this.index < this.events.length) {
      const { part, note } = this.events[this.index];
      if (note.start >= end || note.start > horizon) break;
      this.index++;
      const start = Math.max(note.start, this.anchorBeat);
      const noteEnd = Math.min(note.start + note.duration, end);
      if (noteEnd <= start) continue;
      const time = origin + clock.seconds(start);
      const lateness = Math.max(0, now - time);
      this.track(
        scheduleNote(
          context,
          this.partGains.get(part.id)!,
          part,
          note,
          Math.max(now, time),
          Math.max(0, clock.seconds(noteEnd) - clock.seconds(start) - lateness),
          clock.seconds(start) - clock.seconds(note.start) + lateness,
          undefined, clock,
        ),
      );
    }
    if (options.metronome)
      while (this.nextClick <= horizon && this.nextClick < end) {
        const time = origin + clock.seconds(this.nextClick);
        if (time >= now - 0.015)
          this.track([
            click(context, this.master!, Math.max(now, time), this.nextClick % quarterBeats(project) < 0.01),
          ]);
        this.nextClick += clickGrid.step;
      }
    this.emit();
  }
  updateMixer(parts: ScorePart[]) {
    const solo = parts.some((part) => part.solo);
    const now = this.context?.currentTime ?? 0;
    const levels = new Map<string, number>();
    for (const part of parts) {
      const target = part.muted || (solo && !part.solo) ? 0 : part.volume;
      levels.set(part.id, target);
      const param = this.partGains.get(part.id)?.gain;
      if (!param || this.mixerLevels.get(part.id) === target) continue;
      // Supersede any unfinished drag. A finite end point also makes a
      // zero-volume channel truly silent after the short anti-click fade.
      param.cancelScheduledValues?.(now);
      param.setTargetAtTime(target, now, 0.015);
      param.setValueAtTime(target, now + 0.09);
    }
    this.mixerLevels = levels;
    if (this.project && this.project.parts !== parts && this.project.parts.length === parts.length &&
        this.project.parts.every((part, i) => part.id === parts[i].id)) {
      this.project = { ...this.project, parts };
    }
  }
  /** Retiming is one edit, not a fresh transport request: keep the active loop,
   * excerpt endpoint, mix and device (including the current source recording). */
  retime(tempo: number) {
    const project = this.project, context = this.context, options = this.options;
    if (!this.playing || !project || !context || !options) return;
    if (options.mode === 'source') {
      const sourceTempo = project.originalAudio?.tempo ?? project.tempo;
      const rate = tempo / sourceTempo;
      if (rate < 0.25 || rate > 4) throw new Error('原音频变速支持原速的 0.25–4 倍。');
      if (this.source) this.source.playbackRate = rate;
      this.project = { ...project, tempo, originalAudio: project.originalAudio && { ...project.originalAudio, tempo: sourceTempo } };
      return;
    }
    const now = context.currentTime;
    const beat = Math.max(this.anchorBeat, this.clock.beat(now - this.anchorTime + this.clock.seconds(this.anchorBeat)));
    this.clearScheduledNotes();
    this.project = { ...project, tempo };
    this.clock = scoreClock(this.project);
    this.prepareEvents(this.project);
    this.anchorTime = now;
    this.beat = this.anchorBeat = beat;
    this.audibleStart = { time: now, beat };
    this.resetIndex();
    this.tick();
  }
  setMetronome(enabled: boolean) {
    if (this.options) this.options.metronome = enabled;
    const step = this.project ? metronomeGrid(this.project).step : 1;
    this.nextClick = Math.ceil(this.beat / step) * step;
  }
  /** Stop and release the device when the page is hidden or unloaded. */
  handlePageHidden() {
    if (this.playing) this.pause();
    if (this.context?.state === 'running') void this.context.suspend().catch(() => undefined);
  }
  /** Suspend the audio device after a stretch of silence. A running Web Audio
   * graph holds Safari's output (and the Bluetooth route) open indefinitely;
   * play() resumes it. */
  private scheduleIdleSuspend() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      if (!this.playing && this.context?.state === 'running') void this.context.suspend().catch(() => undefined);
    }, IDLE_SUSPEND_MS);
  }
  private idleTimer?: ReturnType<typeof setTimeout>;
  private clearScheduledNotes() {
    for (const source of this.nodes) {
      try {
        source.stop();
        source.disconnect();
      } catch {
        /* Already ended. */
      }
    }
    this.nodes.clear();
  }
  pause() {
    this.generation++;
    this.mediaPlaybackGeneration = undefined;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.clearScheduledNotes();
    this.source?.pause();
    this.playing = false;
    this.scheduleIdleSuspend();
    this.emit();
  }
  seek(beat: number) {
    this.pause();
    this.beat = Math.max(0, beat);
    this.emit();
  }
  /** One user-requested tuning note; scrolling the pitch wheel is always silent. */
  async referencePitch(midi: number) {
    this.pause();
    const token = this.generation;
    const ctx = await this.ready();
    if (token !== this.generation) return;
    const osc = ctx.createOscillator(), gain = ctx.createGain(), at = ctx.currentTime;
    osc.type = 'triangle';
    osc.frequency.value = 440 * 2 ** ((midi - 69) / 12);
    osc.connect(gain); gain.connect(this.master!);
    gain.gain.setValueAtTime(.001, at);
    gain.gain.exponentialRampToValueAtTime(.13, at + .012);
    gain.gain.exponentialRampToValueAtTime(.001, at + .46);
    osc.onended = () => gain.disconnect();
    this.track([osc]); osc.start(at); osc.stop(at + .48);
    this.scheduleIdleSuspend();
  }
  async audition(part: ScorePart, midi: number, vocalDelivery?: NoteEvent['vocalDelivery']) {
    const context = await this.ready();
    if (part.role !== 'percussion' && !vocalDelivery) await decodeSample(context, ...sampleFor(part, midi));
    const preview = context.createGain();
    preview.gain.value = this.mixerLevels.get(part.id) ?? (part.muted ? 0 : part.volume);
    preview.connect(this.master!);
    this.track(
      scheduleNote(
        context,
        preview,
        part,
        { id: 'preview', midi, vocalDelivery, start: 0, duration: 1, velocity: 0.6 },
        context.currentTime + 0.01,
        0.45,
      ),
    );
  }
  dispose() {
    this.pause();
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.dropContext();
    this.listener = undefined;
  }
}

export function encodeWav(buffer: AudioBuffer): Uint8Array {
  const channels = buffer.numberOfChannels;
  const dataLength = buffer.length * channels * 2;
  const bytes = new Uint8Array(44 + dataLength);
  const view = new DataView(bytes.buffer);
  const text = (at: number, value: string) => {
    for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i));
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + dataLength, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, buffer.sampleRate, true);
  view.setUint32(28, buffer.sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, dataLength, true);
  const channelData = Array.from({ length: channels }, (_, i) => buffer.getChannelData(i));
  for (let frame = 0; frame < buffer.length; frame++)
    for (let channel = 0; channel < channels; channel++) {
      const value = Math.max(-1, Math.min(1, channelData[channel][frame]));
      view.setInt16(44 + (frame * channels + channel) * 2, value < 0 ? value * 32768 : value * 32767, true);
    }
  return bytes;
}

/** Render the complete score without allocating an additional encoded WAV.
 * Consumers can stream or encode this buffer while preserving the same sampler.
 */
export async function renderProjectAudioBuffer(
  project: ScoreProject,
  partIds?: string[],
): Promise<AudioBuffer> {
  const errors = validateProject(project);
  if (errors.length) throw new Error(errors[0]);
  const hardEnd = project.arrangement?.options.grooveEndBar === project.measures;
  const clock = scoreClock(project);
  const duration = clock.seconds(project.measures * quarterBeats(project)) + (hardEnd ? 0.015 : 0.75);
  if (duration > 1200) throw new Error('离线音频导出最多支持 20 分钟，请先裁减工程。');
  const context = new OfflineAudioContext(2, Math.ceil(duration * 44100), 44100);
  const selected = {
    ...project,
    parts: project.parts.filter((part) => !partIds || partIds.includes(part.id)),
  };
  if (!selected.parts.length) throw new Error('请至少选择一个声部。');
  await prepareSamples(context, selected);
  const master = context.createGain();
  master.gain.value = 0.64;
  const compressor = context.createDynamicsCompressor();
  compressor.threshold.value = -14;
  compressor.ratio.value = 5;
  master.connect(compressor);
  compressor.connect(context.destination);
  for (const part of selected.parts) {
    const gain = context.createGain();
    gain.gain.value = part.volume;
    const panner = context.createStereoPanner();
    panner.pan.value = part.pan ?? 0;
    gain.connect(panner);
    panner.connect(master);
    for (const note of soundingNotes(project, part))
      scheduleNote(
        context,
        gain,
        part,
        note,
        clock.seconds(note.start) + 0.015,
        clock.seconds(note.start + note.duration) - clock.seconds(note.start),
        0, undefined, clock,
      );
  }
  const buffer = await context.startRendering();
  return buffer;
}

export type OnsetPreviewMode = 'written' | 'measured';

export async function renderOnsetPreviewBuffers(project: ScoreProject, part: ScorePart, clip: OnsetPreviewClip,
  sampleRate: number): Promise<Record<OnsetPreviewMode, AudioBuffer>> {
  const clock = scoreClock(project);
  const from = clock.seconds(clip.from);
  const end = clock.seconds(clip.to);
  const frames = Math.ceil((end - from + .16) * sampleRate);
  const contexts = {
    written: new OfflineAudioContext(1, frames, sampleRate),
    measured: new OfflineAudioContext(1, frames, sampleRate),
  };
  // This comparison addresses individual note IDs, including either side of a turn.
  const notes = soundingNotes(project, part, false)
    .filter(note => note.midi !== null && note.start < clip.to && note.start + note.duration > clip.from);
  const needed = new Map<string, [string, number]>();
  for (const note of notes) {
    if (note.midi === null || note.vocalDelivery || part.role === 'percussion') continue;
    const key = sampleFor(part, note.midi, note.lyric);
    needed.set(key.join(':'), key);
  }
  await decodeAll(contexts.written, [...needed.values()]);
  const recordedDuration = clip.gesture.durationBeats * 60 / (project.originalAudio?.tempo ?? project.tempo);
  const scheduledDuration = clock.seconds(clip.note.start + clip.note.duration) - clock.seconds(clip.note.start);
  const points = onsetPreviewEnvelope(clip.gesture, recordedDuration, scheduledDuration);
  for (const [mode, context] of Object.entries(contexts)) {
    const gain = context.createGain();
    gain.gain.value = .64 * part.volume;
    gain.connect(context.destination);
    for (const note of notes) {
      const attack = clock.seconds(note.start);
      const release = clock.seconds(note.start + note.duration);
      const start = Math.max(from, attack);
      const length = Math.min(end, release) - start;
      const envelope = mode === 'measured' && note.id === clip.note.id ? points : undefined;
      scheduleNote(context, gain, part, note, .015 + start - from, length, start - attack, envelope, clock);
    }
  }
  const [written, measured] = await Promise.all([contexts.written.startRendering(), contexts.measured.startRendering()]);
  return { written, measured };
}

/** Both buffers share one clock. Only the selected buffer is audible. */
export class OnsetPreviewPlayer {
  private context?: AudioContext;
  private generation = 0;
  private mode: OnsetPreviewMode = 'written';
  private nodes?: Record<OnsetPreviewMode, { source: AudioBufferSourceNode; gain: GainNode }>;

  select(mode: OnsetPreviewMode) {
    this.mode = mode;
    if (!this.nodes || !this.context) return;
    for (const [name, node] of Object.entries(this.nodes))
      node.gain.gain.setValueAtTime(mode === name ? 1 : 0, this.context.currentTime);
  }

  async play(project: ScoreProject, part: ScorePart, clip: OnsetPreviewClip, onEnd: () => void) {
    this.stop();
    const token = this.generation;
    const state = this.context?.state as string | undefined;
    if (state === 'closed' || state === 'interrupted') {
      if (state === 'interrupted') void this.context?.close().catch(() => undefined);
      this.context = undefined;
    }
    const context = this.context ??= new AudioContext();
    // Claim the output before the first wait so this also works after a tap in Safari.
    if (context.state === 'suspended') await context.resume();
    if (token !== this.generation) return;
    const buffers = await renderOnsetPreviewBuffers(project, part, clip, context.sampleRate);
    if (token !== this.generation) return;
    const bus = context.createGain();
    connectMonitor(context, bus, context.destination, 1);
    const build = (mode: OnsetPreviewMode) => {
      const source = context.createBufferSource();
      source.buffer = buffers[mode];
      const gain = context.createGain();
      gain.gain.value = mode === this.mode ? 1 : 0;
      source.connect(gain);
      gain.connect(bus);
      return { source, gain };
    };
    this.nodes = { written: build('written'), measured: build('measured') };
    this.nodes.written.source.onended = () => {
      this.stop();
      onEnd();
    };
    const at = context.currentTime + .012;
    this.nodes.written.source.start(at);
    this.nodes.measured.source.start(at);
  }

  stop() {
    this.generation++;
    if (!this.nodes) return;
    for (const { source, gain } of Object.values(this.nodes)) {
      source.onended = null;
      source.stop();
      source.disconnect();
      gain.disconnect();
    }
    this.nodes = undefined;
  }

  dispose() {
    this.stop();
    if (this.context && this.context.state !== 'closed') void this.context.close().catch(() => undefined);
    this.context = undefined;
  }
}

export async function renderProjectAudio(
  project: ScoreProject,
  partIds?: string[],
): Promise<{ bytes: Uint8Array; buffer: AudioBuffer }> {
  const buffer = await renderProjectAudioBuffer(project, partIds);
  return { bytes: encodeWav(buffer), buffer };
}

export function waveformPeaks(buffer: AudioBuffer, count = 400): number[] {
  const channel = buffer.getChannelData(0);
  const stride = Math.max(1, Math.floor(channel.length / count));
  const peaks: number[] = [];
  for (let i = 0; i < count; i++) {
    let peak = 0;
    for (
      let j = i * stride;
      j < Math.min((i + 1) * stride, channel.length);
      j += Math.max(1, Math.floor(stride / 100))
    )
      peak = Math.max(peak, Math.abs(channel[j]));
    peaks.push(peak);
  }
  const max = Math.max(0.01, ...peaks);
  return peaks.map((value) => value / max);
}

export async function readWaveform(url: string): Promise<number[]> {
  const response = await fetch(url);
  if (!response.ok) throw new Error('无法读取原始音频。');
  const context = new OfflineAudioContext(1, 1, 22050);
  return waveformPeaks(await context.decodeAudioData(await response.arrayBuffer()));
}
