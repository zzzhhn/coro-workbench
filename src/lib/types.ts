import type { ArrangementEngine } from './arrangementEngines';
export type PartRole = 'lead' | 'harmony' | 'bass' | 'percussion' | 'instrument';
export type Clef = 'treble' | 'treble8' | 'bass' | 'alto' | 'percussion';
export type NoteOrigin = 'transcribed' | 'arranged' | 'manual' | 'demo';
export type NoteArticulation = 'staccato' | 'accent' | 'tenuto' | 'marcato';
export type NoteOrnament = 'trill' | 'upper-mordent' | 'lower-mordent' | 'turn' | 'inverted-turn';

/** The diatonic spelling and optional visible accidental of a MIDI pitch. */
export interface WrittenPitch {
  step: 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G';
  octave: number;
  alter: -2 | -1 | 0 | 1 | 2;
  explicit?: boolean;
}

/** An explicitly written grace head. No score beat is consumed by this head. */
export interface GraceNote {
  midi: number;
  /** Move the grace interval with a transposed host; absent for a rest. */
  hostMidi?: number;
  writtenPitch?: WrittenPitch;
  type?: 'whole' | 'half' | 'quarter' | 'eighth' | '16th' | '32nd' | '64th' | '128th';
  dots?: number;
  slash?: boolean;
  stealFollowing?: number;
  stealPrevious?: number;
  makeTimeBeats?: number;
  slurToHost?: boolean;
  /** A spelling edit retains the original sampled attack rather than shortening its envelope. */
  preserveAttack?: true;
}

/** Written rhythm of a MusicXML tuplet. The note's own time remains the playback clock. */
export interface SourceTuplet {
  group: string;
  index: number;
  count: number;
  actual: number;
  normal: number;
  type: string;
  dots: number;
  bracket?: boolean;
}

export interface NoteEvent {
  id: string;
  midi: number | null;
  /** A spoken attack has rhythm and text but no pitch target. midi retains
   * the reversible pitch proposal. null is reserved for a genuine rest. */
  vocalDelivery?: 'spoken';
  /** The recording had an unvoiced consonant before a sung onset. Only affects spoken playback. */
  unvoicedPickup?: boolean;
  writtenPitch?: WrittenPitch;
  /** Last pitch of a manually converted rest, restored when it becomes a note. */
  restMidi?: number;
  graceBefore?: GraceNote[];
  start: number;
  duration: number;
  velocity: number;
  lyric?: string;
  /** A singer's correction, distinct from the syllable used for playback and lyric search. */
  lyricReading?: string;
  confidence?: number;
  origin?: NoteOrigin;
  /** A manually annotated GAME lead can still be the same recognized acoustic event. */
  retainedLeadEvent?: { id: string; midi: number; start: number; duration: number };
  articulation?: NoteArticulation;
  ornament?: NoteOrnament;
  fermata?: boolean;
  /** End note ID of a phrase slur in this part. */
  slurTo?: string;
  /** Adjacent same-pitch continuation note ID in this part; one sustained attack. */
  tieTo?: string;
  arpeggio?: boolean;
  /** A printed arrow on the arpeggio. An unmarked direction plays upwards. */
  arpeggioDirection?: 'up' | 'down';
  /** MusicXML number joins or separates arpeggios on the same part and beat. */
  arpeggioNumber?: number;
  /** Duration of the printed attack in quarter-note beats, before any tied continuation. */
  arpeggioAttackDuration?: number;
  /** Measured attack delay from the start of the roll, in quarter-note beats. */
  arpeggioOffset?: number;
  dynamic?: 'pp' | 'p' | 'mp' | 'mf' | 'f' | 'ff';
  dynamicScope?: 'staff' | 'voice';
  staff?: number;
  voice?: string;
  sourceTuplet?: SourceTuplet;
  /** Stable reference to the recognized source note (OMR `<note id>`, e.g. "omr-0-12").
   * Kept through edits; inserted notes have none. Not written to MusicXML/MIDI export. */
  sourceRef?: string;
  /** An additional line never stands in for a missing note of the tune. */
  vocalTask?: 'countervoice' | 'recorded-lead' | 'lead-response' | 'recorded-harmony' | 'upper-answer' | 'inner-pulse'
    | 'opening-call';
}

/** A symbol placed on a specific staff, in quarter-note beats. */
export interface StaffSymbol {
  tool: string;
  staff: number;
  beat: number;
  endBeat?: number;
  text?: string;
  frets?: number[];
}
export interface ScorePart {
  symbols?: StaffSymbol[];
  id: string;
  sourceId?: string;
  name: string;
  shortName: string;
  instrument: string;
  role: PartRole;
  roleSource?: 'manual' | 'model';
  clef: Clef;
  program: number;
  color: string;
  notes: NoteEvent[];
  muted: boolean;
  solo: boolean;
  volume: number;
  pan?: number;
  range?: [number, number];
  stemUrl?: string;
  staves?: Array<{ number: number; clef: Clef }>;
  /** Measured sustain-pedal intervals in beats (keyboard). Notes keep finger
   * gates; the pedal carries their resonance in playback and is printed as Ped./*. */
  pedals?: Array<{ start: number; end: number }>;
  /** Measured pedal intervals in beats; playback resonance only (finer than the printed marks). */
  pedalSustain?: Array<{ start: number; end: number }>;
}

export interface ChordEvent {
  start: number;
  duration: number;
  symbol: string;
  pitches: number[];
  confidence?: number;
}

/** Pixel box on an original page image: [x0, y0, x1, y1], origin top-left. */
export type OmrBox = [number, number, number, number];

export type OmrIssueKind =
  | 'measure-overfull'
  | 'measure-underfull'
  | 'no-anchor'
  | 'page-part-mismatch'
  | 'text-discarded'
  | 'text-attached'
  | 'engine-warning';

export type LeadPhraseReasonCode =
  | 'voice-identity'
  | 'octave'
  | 'unstable-target'
  | 'reattack'
  | 'timing'
  | 'insufficient-evidence';

export interface LeadPhraseReviewItem {
  id: string;
  startBeat: number;
  endBeat: number;
  startSeconds: number;
  endSeconds: number;
  reasonCodes: LeadPhraseReasonCode[];
  evidence: string[];
}

export interface LeadPhraseReview {
  version: 'lead-phrases-1';
  partId: string;
  phrases: LeadPhraseReviewItem[];
  coverage: {
    inspectedNotes: number;
    totalNotes: number;
  };
}

/** Where recognized music sits on the original pages (interface decision 2026-11-15).
 * All positions are approximate: homr gives attention centres, not glyph boxes. */
export interface OmrReview {
  version: 1;
  engine: 'homr' | 'audiveris';
  /** `page` everywhere is the 0-based index into `source.pages`. */
  pages: Array<{ page: number; width: number; height: number; firstMeasure: number; measureCount: number }>;
  staves: Array<{ page: number; system: number; partIndex: number; box: OmrBox; grand: boolean }>;
  measures: Array<{
    partIndex: number;
    measure: number;
    page: number;
    system: number;
    box: OmrBox;
    edges: ['barline' | 'estimated', 'barline' | 'estimated'];
  }>;
  notes: Array<{
    ref: string;
    partIndex: number;
    measure: number;
    onsetBeats: number;
    staff: number;
    page: number;
    point: [number, number] | null;
    precision: 'approximate';
  }>;
  issues: Array<{
    kind: OmrIssueKind;
    severity: 'check' | 'info';
    page?: number;
    partIndex?: number;
    measure?: number;
    noteRef?: string;
    box?: OmrBox;
    message: string;
    evidence?: string;
  }>;
}

export type LeadOwnershipInterval = {
  startBeat: number;
  endBeat: number;
  noteIds: string[];
} & (
  | { reason: 'backing-dominant' | 'competing-voices' | 'reanalysis-changed' | 'separator-disagreement' | 'listener-track-held' }
  | { reason: 'listener-rejected'; firstBar: number; lastBar: number; via?: 'identical-upload' }
);

/** Model evidence and explicit listener decisions, keyed to the original GAME notes. */
export interface LeadOwnership {
  version: 'lead-ownership-1';
  partId: 'game-vocals';
  intervals: LeadOwnershipInterval[];
}

export type SeparatorConflictReview =
  | {version:'separator-conflict-1'; status:'unavailable'|'failed'}
  | {version:'separator-conflict-1'; status:'checked'; durationSeconds:number; windows:number;
     covered:[number,number][]; intervals:[number,number][]; sourceVocalSha256?:string; uploadSha256?:string};

export interface BranchWrittenNote {
  id: string; midi: number; start: number; duration: number; sourceStartMs: number; sourceEndMs: number;
  vocalDelivery?: NoteEvent['vocalDelivery'];
}
export type VocalReviewSide = 'lead'|'backing'|'x'|'y';
export interface AnonymousDuetReview {
  version:'anonymous-duet-review-1'; uploadSha256:string; originalAudioSha256:string; sourceVocalSha256:string; receiptSha256:string; modelSha256:string;
  notation:string; bpm:number; offsetSeconds:number; durationSeconds:number; key:string; timeSignature:[number,number];
  x:{sha256:string;audioUrl?:string;notes:BranchWrittenNote[]}; y:{sha256:string;audioUrl?:string;notes:BranchWrittenNote[]};
}
export interface ConfirmedBranchPhrase {
  firstBar:number; lastBar:number; branch:VocalReviewSide; uploadSha256:string;
  /** Exact snapshots of the written source and the proposed phrase, not a whole-stem preference. */
  sourceSnapshot:string; branchSnapshot:string;
}
export type BranchScoreReview =
  | {version:'vocal-branch-scores-1'; status:'failed'}
  | {version:'vocal-branch-scores-1'; status:'ready'; uploadSha256:string; bpm:number; offsetSeconds:number;
     durationSeconds:number; key:string; timeSignature:[number,number]; lead:BranchWrittenNote[]; backing:BranchWrittenNote[];
     stemSha256?:{vocals:string;lead:string;backing:string}};

export interface LeadOnsetGesture {
  noteId: string;
  /** Concert MIDI of the measured landing; older uploads may carry it only in leadEventAnchors. */
  targetMidi?: number;
  startBeat: number;
  durationBeats: number;
  direction: 'up' | 'down';
  /** Measured seconds from note onset and cents relative to the written pitch. */
  points: Array<{ seconds: number; cents: number }>;
}

export interface LeadOnsetPreviewData {
  version: 'lead-onset-preview-1';
  partId: 'game-vocals';
  gestures: LeadOnsetGesture[];
}

export interface VocalNotationPair {
  noteId: string; midi: number; startBeat: number; durationBeats: number;
  raw: Array<{ id: string; midi: number; startMs: number; endMs: number }>;
}

/** Beat-domain observations only. The source score and its audible guide stay separate. */
export interface BackingPhrase {
  kind: 'parallel' | 'turn' | 'swell';
  anchors: Pick<NoteEvent, 'id' | 'start' | 'duration' | 'midi'>[];
  notes: { start: number; duration: number; midi: number; observed: boolean }[];
}

type VocalAnchor = Pick<NoteEvent, 'id' | 'start' | 'duration' | 'midi' | 'vocalDelivery'>;
export type UpperContour = Pick<VocalLayer, 'anchors' | 'backingAnchors'> & {
  notes: Array<Omit<VocalLayer['notes'][number], 'pairedFrames'> & { independentFrames: number; reattack?: boolean }>;
};
export interface VocalLayer {
  kind: 'duet' | 'harmony' | 'response';
  /** Paired: both decoders heard the attack; the partner pitch comes
   * from two simultaneous fundamentals moving in opposite directions. */
  branch: 'lead' | 'backing' | 'stereo' | 'paired';
  /** A stereo-supported pad can be shorter than its full backing guide. */
  register?: {
    main: number;
    distinctFrames: number;
    guideId?: string;
    /** A separate lead contour and a shared-stem observation are alternative witnesses. */
    contourFrames?: number;
    sharedFrames?: number;
  };
  anchors: VocalAnchor[];
  backingAnchors: VocalAnchor[];
  notes: Array<{
    id: string; start: number; duration: number; midi: number;
    sourceStartMs: number; sourceEndMs: number; supportFrames: number; pairedFrames: number;
  }>;
}

/** A recurring arpeggio has pitch evidence. An instrumental swell only
 * suggests an entry and pitch classes, leaving the actual line to the choir. */
export type InstrumentalFigure = { start: number; anchors: BackingPhrase['anchors'] } & (
  | { kind: 'roll'; pitches: number[] }
  | { kind: 'answer'; colours: number[][]; approach?: number; sustained?: number[][] }
);

export interface SourceInfo {
  /** Library tag. Older audio and OMR drafts start pending until the musician clears it. */
  reviewPending?: boolean;
  /** Optional marked form of this written score, on its current measure clock. */
  arrangementSections?: ArrangementSectionPlan[];
  kind: 'demo' | 'audio' | 'midi' | 'musicxml' | 'manual' | 'omr';
  filename?: string;
  engine?: string;
  warnings: string[];
  detectedInstruments?: Array<{ name: string; confidence: number; method: string }>;
  analysis?: {
    /** Ordered accompaniment peaks in eight half-beat windows, before octave folding. */
    ensembleColours?: {
      version: 'ensemble-colours-1';
      partId: string;
      bpm: number;
      offsetSeconds: number;
      bars: Array<{ start: number; pitches: number[][]; chords: ChordEvent[];
        strum?: { version:'strum-attacks-1'; offsets:number[]; chroma:number[] };
        /** Sounding key, relative strength, observed onset in recording ms (null for a sustain). */
        piano?: { version: 'keyboard-gestures-1'; keys: [number, number, number | null][][] };
        bass: Array<VocalAnchor & { velocity: number }> }>;
    };
    /** Chord stabs on the selected recording's bass clock, not sung notes. */
    comping?: {
      version: 'detached-chords-1';
      partId: string;
      bpm: number;
      offsetSeconds: number;
      bars: Array<{
        start: number;
        chords: ChordEvent[];
        accents: Array<VocalAnchor & { velocity: number; sourceStartMs: number; sourceEndMs: number; pitches: number[] }>;
      }>;
    };
    /** A measured loop before any tune. No inferred note or chord is a source event. */
    openingTexture?: {
      version: 'exposed-loop-1';
      backingPartId: string;
      backing: VocalAnchor[];
      bpm: number;
      offsetSeconds: number;
      start: number;
      end: number;
      attacks: number[];
      leadShare: number;
      pitchedShare: number;
      repeatDistance: number;
      contrast: number;
    };
    /** Repeated vocal attacks heard under the opening. Rhythm only. */
    openingRhythm?: {
      version: 'opening-rhythm-1';
      backingPartId: string;
      bpm: number;
      offsetSeconds: number;
      until: number;
      opening: VocalAnchor[];
      backing: VocalAnchor[];
      pulses: { start: number; sourceStartMs: number; distance: number; accent: boolean }[];
    };
    independentVocals?: {
      version: 'independent-vocals-1';
      partId: string;
      backingPartId: string;
      bpm: number;
      offsetSeconds: number;
      phrases: VocalLayer[];
      /** Two independently supported pitches after the paired voice releases. */
      releaseTurns?: Array<{
        guide: VocalAnchor;
        pickup: number;
        notes: Array<{
          start: number;
          duration: number;
          midi: number;
          sourceStartMs: number;
          sourceEndMs: number;
          supportFrames: number;
        }>;
      }>;
      /** Partial upper contours for composing answers, never singer assignments. */
      upperTurns?: UpperContour[];
      /** Additional candidates above a moving lower guide. Not a soloist or a duet. */
      stackedTurns?: UpperContour[];
    };
    backingPhrases?: {
      version: 'sung-phrases-1';
      partId: string;
      phrases: BackingPhrase[];
      figures?: InstrumentalFigure[];
    };
    rhythm?: {
      bpm: number;
      offsetSeconds: number;
      beatTimesSeconds?: number[];
      downbeatTimesSeconds?: number[];
      method: string;
      confidence?: number;
      notationUnitFactor?: number;
      detectedBpm?: number;
      beatTrackerOffsetSeconds?: number;
      onsetPhaseCorrectionSeconds?: number;
      onsetPhaseSupportPrograms?: number[];
    };
    transforms: string[];
    rawProjectUrl?: string;
    quality?: Record<string, number | string | boolean | null>;
    uncertaintyIntervals?: Array<{
      partId: string;
      startSeconds: number;
      endSeconds: number;
      reason: string;
      alternatives?: string[];
    }>;
    leadPhraseReview?: LeadPhraseReview;
    leadOnsetPreview?: LeadOnsetPreviewData;
    notationPairReview?: { version:'vocal-pair-review-1'; partId:'game-vocals'; uploadSha256:string;
      sourceVocalSha256:string; pairs:VocalNotationPair[] };
    groupResponses?: Array<{ events: Array<{id:string; midi:number; start:number; duration:number}>;
      width:number; contrast:number }>;
    leadOwnership?: LeadOwnership;
    separatorConflictReview?: SeparatorConflictReview;
    branchScoreReview?: BranchScoreReview;
    /** Offline full-vocal duet hypotheses; never implicitly replace the labelled KARA2 pair. */
    anonymousDuetReview?: AnonymousDuetReview;
    confirmedBranchPhrases?: {version:'listener-branch-phrases-1'; phrases:ConfirmedBranchPhrase[]};
    /** Only for reversing an explicit local spelling edit. Not acoustic evidence or a new singer assignment. */
    graceSpellings?: {version:'reviewed-grace-spelling-1'; pairs:Array<{partId:string; prefix:NoteEvent; host:NoteEvent; donor?:NoteEvent}>};
    /** Optional offline ASR. Placed only on the same attack after form and lead assignment. */
    sungWords?: { version: 'sung-words-1'; partId: 'game-vocals'; uploadSha256: string;
      words: Array<{noteId:string; text:string; start:number; duration:number; midi:number; support:number; spoken?:boolean}> };
    leadEventAnchors?: { version: 'lead-event-anchors-1'; partId: 'game-vocals'; uploadSha256: string;
      notes: Array<{noteId: string; midi: number; startMs: number; endMs: number; vowelFrom?: string}> };
    /** Other pitched material on the separated foreground branch, not a replacement melody. */
    leadIdentityDisputes?: {version:'lead-identity-disputes-1';partId:'game-vocals';
      intervals:Array<{startBeat:number;endBeat:number;startSeconds:number;endSeconds:number;reason:'competing-line';noteIds:string[];leadBranchPitches:number[];evidence:string[]}>;
      coverage:{totalNotes:number;sharedNotes:number;testedNotes:number;conflictNotes:number;disputedNotes:number}};
    game?: Record<string, unknown>;
  };
  pages?: string[];
  /** OMR page geometry and review reasons; saved with the project, never exported. */
  omrReview?: OmrReview;
  analysisStartSeconds?: number;
  /** Which local pipeline produced this transcription (absent before v5). */
  pipeline?: {
    generation: string;
    revision?: string | null;
    codeHash?: string | null;
    scoreRhythm?: string;
    singingScore?: string;
    sourceRuntime?: string;
    jobId?: string;
  };
}

export interface ArrangementSectionPlan {
  id: string;
  kind: 'intro' | 'verse' | 'prechorus' | 'chorus' | 'bridge' | 'interlude' | 'outro';
  label: string;
  startBar: number;
  bars: number;
  energy: 1 | 2 | 3 | 4 | 5;
  texture: 'bell' | 'pad' | 'sparse' | 'rhythm' | 'answer' | 'lyric';
  bass: 'sustain' | 'pulse' | 'groove';
  rationale?: string;
}

export interface ArrangementPlan {
  version: 2;
  planner: 'rule' | 'model' | 'manual';
  ensemble: 'solo+satb';
  sections: ArrangementSectionPlan[];
  model?: string;
}

export type ChoirVoice = 'S' | 'A' | 'T' | 'B';
export interface EnsembleProfile {
  Solo: 1 | 2;
  S: number;
  A: number;
  T: number;
  /** A low harmony singer, independent of bass divisi. */
  Bar?: 0 | 1;
  B: number;
  VP: 0 | 1;
  ranges?: Partial<Record<ChoirVoice | 'Solo' | 'Bar', [number, number]>>;
}

export interface ArrangementFeedback extends MeasureLock {
  kind: 'busy' | 'empty' | 'fragmented' | 'repeated' | 'harmony' | 'difficult';
  partId?: string;
}

export interface RecordingIntro {
  empty: number;
  repeat?: MeasureLock;
}

export interface ArrangementOptions {
  /** Resolved inputs only. Reopening never reruns the recommendation policy. */
  ensemble?: EnsembleProfile;
  policy?: 'local-1';
  /** Explicit opt-in on new drafts. Historical versions retain their writing. */
  vocalWriting?: 'ensemble-1' | 'ensemble-2';
  /** Frozen on recommendation. Only applies while the recorded anchors still match. */
  recordingFeel?: 'strummed' | 'flowing' | 'pedal';
  upperMelody?: boolean;
  trimIntroBars?: number;
  /** Whole bars on the recording clock, chosen before generating any voices. */
  recordingIntro?: RecordingIntro;
  /** Last source bar before a verified spoken-only coda. Absent keeps all speech. */
  omitNarrationAfter?: number;
  /** Additional singers within each SATB section. */
  divisi?: Array<'S' | 'A' | 'T' | 'B'>;
  /** When split voices reunite, sing the active line for whole resting bars. */
  sectionUnison?: boolean;
  /** The unpitched source part to reduce for one vocal percussionist. */
  vpSourceId?: string;
  balladPhrasing?: 'source-phrases' | 'comping' | 'phrase-groups' | 'vocal-layers';
  /** Source chants can retain the source form or turn long instrumental gaps into vocal transitions. */
  sourceInterludes?: 'preserve' | 'compact';
  /** Opt into phrase-responsive Soprano and Bass writing on the groove engine. */
  groovePhrasing?: 'responsive' | 'pulse';
  /** Vary recurring bass figures without changing the rest of the groove plan. */
  bassDevelopment?: 'phrase';
  /** Assign the lower written vocal layers to S2 and, when needed, the choir. */
  vocalSplit?: 'upper';
  /** Let S2 answer a recurring instrumental figure between written vocals. */
  sopranoRelay?: boolean;
  /** Last original bar to sing, inclusive. Never truncate the source score. */
  grooveEndBar?: number;
  /** Opt in to corroborated keyboard/bass changes in scores without chord symbols. */
  grooveHarmony?: 'written-blocks' | 'source-plan';
  /** With source-plan harmony, let the inner voices sing the band's written add9/6 colour;
   * 'open' skips a colour a semitone from the chord's third (minor add9). */
  harmonyColours?: 'printed' | 'open';
  /** Revoice one selected soprano phrase of the pulse arrangement. */
  sopranoPhrase?: MeasureLock;
  /** Extend the selected soprano writing to phrases separated by lead breaths. */
  sopranoDevelopment?: 'whole-song';
  /** Groove engine: move Soprano entries and releases onto nearby choir entries. */
  sopranoEnsemble?: 'choir' | 'plain';
  /** Groove engine: hold inner voices through chord changes ('static', the
   * old behaviour) or re-voice and re-articulate them so every chord is heard. */
  harmonyTexture?: 'static' | 'colored';
  /** Groove engine: 'source' keeps the source bass's own rests; unset fills a
   * chord that the source bass does not cover with that chord's bass note. */
  bassContinuity?: 'source' | 'chord';
  /** Frozen creative input for a reproducible groove or lyrical pilot. */
  formPlan?: { model: string; inputSHA256: string; sections: ArrangementSectionPlan[] };
  /** Zero (or omitted) uses the original voicing. */
  variant?: number;
  preset: 'satb' | 'ssaa' | 'ttbb' | 'solo-satb';
  style: 'pop' | 'choral' | 'jazz';
  difficulty: 'easy' | 'medium' | 'advanced';
  percussion: boolean;
  transpose: number;
  leadPartId?: string;
  /** Permission to sing model-flagged notes. Listener-rejected notes still stay unassigned. */
  assignGroupResponse?: boolean;
  leadOwnershipPolicy?: 'include-unverified';
  /** Solo + SATB only. Unset keeps the default arrangeV2 path. */
  engine?: ArrangementEngine;
  /** source-chant: source parts whose notes supply harmony evidence. */
  accompanimentIds?: string[];
  /** source-chant: part (or `partId::staff-N`) whose lowest notes are the bass. */
  bassPartId?: string;
}

export interface MeasureLock {
  first: number;
  last: number;
}

export interface ArrangementReport {
  warnings: string[];
  changes: string[];
  ranges: Array<{ partId: string; low: number; high: number; violations: number }>;
  /** Source beats and note IDs considered during generation, before restoring accepted bars. */
  leadOwnership?: LeadOwnership & { policy: 'omit-unverified' | 'include-unverified';
    branchPhrases?: {firstBar:number;lastBar:number;branch:VocalReviewSide;notes:number}[] };
  breathing?: Array<{
    partId: string;
    longestPhraseSeconds: number;
    phrasesOverTarget: number;
    targetSeconds: number;
    minimumBreathSeconds: number;
    plannedGaps?: Array<{ startBeat: number; resumeBeat: number; sourceNoteId: string; split: boolean }>;
  }>;
}

export type RepeatRule = 'first' | 'page' | 'every';

/** Printed layout: forced system / page starts and what each new system repeats. */
export interface ScoreLayout {
  /** False hides pronunciation guides from the current view and printout. */
  lyricGuides?: boolean;
  /** 1-based bars that begin a new system (bar 1 always does). */
  systemBreaks: number[];
  /** 1-based bars that begin a new page (implies a new system). */
  pageBreaks: number[];
  /** Clef, key signature and part names: first system only, first system of each page, or every system. */
  repeat: { clef: RepeatRule; key: RepeatRule; labels: RepeatRule };
}

export interface ScoreProject {
  version: 1;
  id: string;
  title: string;
  composer: string;
  tempo: number;
  timeSignature: [number, number];
  meterDisplay?: 'common' | 'cut' | 'hidden';
  key: string;
  measures: number;
  parts: ScorePart[];
  chords: ChordEvent[];
  source: SourceInfo;
  originalAudio?: {
    name: string;
    url: string;
    fileUrl?: string;
    duration: number;
    offsetSeconds: number;
    /** Last source bar for which this recording still follows the score. */
    alignedThroughBar?: number;
    tempo?: number;
  };
  arrangement?: {
    options: ArrangementOptions; report: ArrangementReport; plan?: ArrangementPlan; revision?: number;
    decision?: { reason: string; considered: number; preview: MeasureLock };
    /** Explicit singer choice, independent of whichever version is being auditioned. */
    preferred?: boolean;
    feedback?: ArrangementFeedback[];
    /** Locked ranges use the displayed arrangement's measure numbers. */
    locks?: MeasureLock[];
    /** Read-only rehearsal timing shared by notation, playback and MIDI. The straight grid is legacy. */
    sungGrid?: 'straight-sixteenth' | 'vocal-sixteenth';
    /** Verified vowels on the condensed score before optional intro trimming. No recording data. */
    recordedTurns?: Array<{ head: string; tail: string; start: number; pivot: number; end: number; from: number; to: number }>;
    /** Source measure by displayed bar; null or a missing tail entry marks a newly added bar. */
    measureMap?: Array<number | null>;
  };
  createdAt: string;
  updatedAt: string;
  layout?: ScoreLayout;
  pitchReview?: {
    checkpoints: Record<string, 'pending' | 'confirmed' | 'modified' | 'uncertain'>;
    start: number;
    length: number;
    cursor: number;
  };
}

/** A visible rest supplied by engraving for an unfilled interval. */
export interface WrittenRest {
  start: number;
  duration: number;
  clef: Clef | 'tab';
  staff?: number;
  voice?: string;
}

export interface AbcRenderResult {
  abc: string;
  hasGraceHeads?: boolean;
  noteMap: Record<number, { partId: string; noteId: string }>;
  writtenRests?: Record<number, { partId: string; noteId: string; writtenRest: WrittenRest }>;
  /** Explicit event connections, separate from automatic duration-splitting ties. */
  connections?: Array<{ partId: string; fromId: string; toId: string; kind: 'tie' | 'slur' }>;
  /** Silent, timed chord-annotation lane, included in staffMap for ABC track mapping. */
  harmonyVoiceId?: string;
  staffMap?: Array<{ partId: string; staffNumber: number; clef: Clef; voiceIds: string[] }>;
  systemMeasures?: number[];
  /** Index into systemMeasures of each system that starts a printed page (always includes 0). */
  pageStarts?: number[];
  /** Clef / key / part-name repeat rules for later systems (absent = print on every system). */
  repeat?: { clef: RepeatRule; key: RepeatRule; labels: RepeatRule };
  staffLayout?: Array<{ partId: string; auxiliary: boolean }>;
  warnings?: string[];
  noteSegments?: Record<
    number,
    {
      partId: string;
      noteIds: string[];
      start: number;
      duration: number;
      midiPitches?: number[];
      graceHeads?: Array<{ type: NonNullable<GraceNote['type']>; duration: number; dots: number; slurToHost: boolean }>;
      graceHostIndex?: number;
      marks?: Array<{ noteId: string; articulation?: NoteArticulation; ornament?: NoteOrnament }>;
      arpeggioDirection?: NoteEvent['arpeggioDirection'];
      /** The original playback span when this glyph uses an inferred rhythm. */
      measured?: { start: number; duration: number };
    }
  >;
}

export interface OmrJob {
  id: string;
  status: 'queued' | 'running' | 'complete' | 'error' | 'cancelled';
  progress: number;
  stage: string;
  message: string;
  error?: string;
  musicxml?: string;
  warnings?: string[];
  pages?: number;
  source?: { filename: string; engine: string };
  downloadUrl?: string;
  pageUrls?: string[];
  statistics?: Record<string, number | string | boolean | null>;
  review?: OmrReview;
}

export interface AnalysisJob {
  id: string;
  status: 'queued' | 'running' | 'complete' | 'error' | 'cancelled';
  progress: number;
  stage: string;
  message: string;
  error?: string;
  project?: ScoreProject;
}
