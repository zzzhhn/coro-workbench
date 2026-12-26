import { DocumentTabs } from './components/DocumentTabs';
import GlideSelect, { FieldSelect } from './components/rehearsal/GlideSelect';
import SwipeToast from './components/rehearsal/flow/SwipeToast';
import { RangeClearButton } from './components/rehearsal/flow/RangeClearButton';
import './components/rehearsal/flow/flow-controls.css';
import { SettingSwitch } from './components/rehearsal/SquishSwitch';
import { SymbolToolbox } from './components/SymbolToolbox';
import { SymbolEntryDialog } from './components/SymbolEntryDialog';
import type { SymbolTool } from './lib/symbolTools';
import { isSpanSymbol, lookupSymbol, placeStaffSymbol, type SymbolTarget } from './lib/staffSymbols';
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { auditionPart, auditionProject, isVocalBacking, type BackgroundTimbre } from './lib/auditionTimbre';
import {
  ArrowDown,
  ArrowElbowDownLeft,
  ArrowLeft,
  ArrowRight,
  CaretDown,
  CaretLeft,
  CaretRight,
  Check,
  CheckCircle,
  CircleNotch,
  Copy,
  DotsThree,
  FilePlus,
  Crosshair,
  FileArrowDown,
  FolderOpen,
  Headphones,
  Info,
  Keyboard,
  List,
  Minus,
  MusicNotes,
  NotePencil,
  Plus,
  SlidersHorizontal,
  Sparkle,
  Translate,
  UploadSimple,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import type { ArrangementOptions, NoteEvent, ScorePart, ScoreProject } from './lib/types';
import type { Selection } from './lib/editor';
import { beatsPerBar, pitchName, toMusicXml, fromMusicXml } from './lib/music';
import { scoreWindow } from './lib/scoreWindow';
import {
  DURATION_KEYS,
  appendNote,
  selectedNoteAccidental,
  setNoteAccidental,
  setNoteDots,
  commitLyric,
  crossPartNote,
  diatonicStep,
  letterPitch,
  neighbourNote,
  navigableIssues,
  nextIssue,
  reviewIssues,
  sameIssue,
  type ReviewIssue,
  type ReviewKind,
  setNoteEntryValue,
  setNotePitch,
  toggleDot,
  toggleTriplet,
  type Accidental,
  type DurationChange,
} from './lib/noteInput';
import { generateArrangementVersion, generateRecommendedVersion } from './lib/arrangementVersions';
import { comparisonWindow, rememberChoir } from './lib/arrangementAdvisor';
import { reviseArrangement } from './lib/arrangementFeedback';
import AdjustArrangementDialog from './components/AdjustArrangementDialog';
import { mapArrangementBeat, sourceMeasureNumbers } from './lib/arrangementForm';
import { createBlankProject, createDemoProject } from './lib/demo';
import {
  changePart,
  deleteNote,
  duplicateMeasure,
  editId,
  insertNote,
  modifyNote,
  setVocalDelivery,
} from './lib/editor';
import { isVocalStaff } from './lib/vocalDelivery';
import {
  PlaybackEngine,
  readWaveform,
  renderProjectAudio,
  sourceBeatLength,
  waveformPeaks,
  type PlaybackMode,
  type PlaybackState,
} from './lib/audio';
import {
  downloadFile,
  getLocalAudio,
  inspectWorkspace,
  saveLocalAudio,
  saveWorkspace,
  serializeProject,
  registerLocalAssetUrl,
  type WorkspaceState,
} from './lib/storage';
import { getHealth } from './lib/api';
import ScoreView, { type ScoreFocus } from './components/ScoreView';
import ListeningReview from './components/ListeningReview';
import { sameListeningScore } from './lib/listeningMarks';
import SourceRegionPanel from './components/SourceRegionPanel';
import ChordInlineEditor from './components/ChordInlineEditor';
import { measureOfBeat } from './lib/sourceMap';
import { parseChord, setChordAt } from './lib/chordSymbols';
import { layoutOf, setRepeatRule, togglePageBreak, toggleSystemBreak } from './lib/layout';
import type { RepeatRule } from './lib/types';
import { placeNote } from './lib/mouseEntry';
import { changeMeter, deleteMeasures, insertMeasures, type MeasureChange } from './lib/measures';
import {
  TUPLET_PRESETS,
  attacksBetween,
  fitOneBeatTriplet,
  makeTuplet,
  reflowOnsets,
  removeTuplet,
  type RhythmChange,
  type TupletSpec,
} from './lib/tuplets';
import {
  clearRange,
  copyRange,
  extendRange,
  notesInRange,
  pasteClip,
  rangeBetween,
  rangeFromHits,
  setVoice,
  voiceLane,
  voiceNumber,
  type Clip,
  type PasteMode,
  type RangeSelection,
} from './lib/rangeEdit';
import Inspector from './components/Inspector';
import ScoreEntryPalette, { EntryModeControls, type EntryMode, type PaperTool } from './components/ScoreEntryPalette';
import { setNoteArticulation, setNoteOrnament } from './lib/noteMarks';
import { applyRecognizedGrace, graceEditFor, restoreRecognizedGrace } from './lib/recognizedGrace';
import { setWheelArpeggio, toggleNoteFermata, wheelChord } from './lib/scoreWheelEdits';
import ScoreNoteWheel, { type NoteWheelHandle, type NoteWheelTarget } from './components/ScoreNoteWheel';
import { usePaperPointer } from './components/usePaperPointer';
import { canConnectTie, noteConnections, sameNoteLane } from './lib/noteConnections';
import EnsemblePanel from './components/EnsemblePanel';
import PracticePanel from './components/PracticePanel';
import SourceReference from './components/SourceReference';
import TransportBar from './components/TransportBar';
import { usePanelFocus } from './components/usePanelFocus';
import { MAX_ZOOM, MIN_ZOOM, useScoreZoom } from './components/useScoreZoom';
import { useWorkspaceMotion } from './components/useWorkspaceMotion';
import SourceEvidence from './components/SourceEvidence';
import LeadPhraseDialog from './components/LeadPhraseDialog';
import OnsetPreview from './components/OnsetPreview';
import { markRejectedLeadRange, omitLeadInterval, setWholeLeadHold } from './lib/leadOwnership';
import { confirmBranchPhrase, forgetBranchPhrase } from './lib/confirmedBranch';
import { recallRepeatedLead, withoutRecalledLead } from './lib/repeatedLeadFeedback';
import { leadPhraseReviewOf } from './lib/leadPhraseReview';
import ScoreTools from './components/ScoreTools';
import RepairDialog from './components/RepairDialog';
import LibraryDialog from './components/LibraryDialog';
import { archiveWorkspace, preserveImportCollision } from './lib/library';
import { notationReadabilitySummary } from './lib/readability';
import { recommendLeadPart, reuniteDivisi } from './lib/arrange';
import { dividedSections } from './lib/sectionUnison';
import { canReadLyrics } from './lib/lyricReadings';
import ImportDialog, { PENDING_ANALYSIS_KEY } from './components/ImportDialog';
import ArrangeDialog from './components/ArrangeDialog';
import ArrangementVersionBar from './components/ArrangementVersionBar';
import ExportDialog from './components/ExportDialog';
import Modal from './components/Modal';
import { readOriginalFile, resolveLocalAsset } from './lib/projectBundle';
import type { LoadedAudition } from './lib/auditionLink';
import PitchReviewDialog from './components/PitchReviewDialog';
import FixedBeatTripletDialog, { type BeatTripletEdit } from './components/FixedBeatTripletDialog';
import VocalRebuildDialog from './components/VocalRebuildDialog';
import { readPendingVocalRebuild, vocalRebuildSourceId } from './lib/vocalRebuild';

type ActiveDocument = 'source' | 'arrangement';
type Dialog =
  | 'import'
  | 'arrange'
  | 'adjust-arrangement'
  | 'export'
  | 'help'
  | 'project'
  | 'library'
  | 'source'
  | 'source-evidence'
  | 'lead-phrases'
  | 'grace-spelling'
  | 'beat-triplet'
  | 'audio-comparison'
  | 'delete-part'
  | 'repair'
  | 'pitch-review'
  | 'vocal-rebuild'
  | 'audition-exit'
  | undefined;
type History = { past: ScoreProject[]; future: ScoreProject[] };
const newHistory = (): Record<ActiveDocument, History> => ({
  source: { past: [], future: [] },
  arrangement: { past: [], future: [] },
});
const cleanError = (error: unknown) => (error instanceof Error ? error.message : '操作未完成，请重试。');
const scoreDuration = (project: ScoreProject) =>
  (project.measures * beatsPerBar(project) * 60) / project.tempo;
const defaultPageSize = 4;

export default function App({
  initialWorkspace,
  audition,
  resumePendingImport = true,
}: {
  initialWorkspace?: WorkspaceState;
  resumePendingImport?: boolean;
  audition?: LoadedAudition & { exit: (next?: WorkspaceState) => void };
} = {}) {
  const initial = useMemo(() => audition?.workspace ?? initialWorkspace, []);
  const [source, setSource] = useState<ScoreProject>(initial?.source ?? createDemoProject());
  const [arrangement, setArrangement] = useState<ScoreProject | undefined>(initial?.arrangement);
  const [comparison, setComparison] = useState<ScoreProject | undefined>(initial?.comparison);
  const [active, setActive] = useState<ActiveDocument>(
    initial?.active === 'arrangement' && initial?.arrangement ? 'arrangement' : 'source',
  );
  const project = active === 'arrangement' && arrangement ? arrangement : source;
  const hasDivisi = useMemo(() => dividedSections(project.parts).length > 0, [project.parts]);
  const defaultTimbre = initial?.backgroundTimbre ?? (audition ? 'original' : 'piano');
  const [backgroundTimbre, setBackgroundTimbre] = useState<BackgroundTimbre>(defaultTimbre);
  const [selectedPartId, setSelectedPartId] = useState(project.parts[0].id);
  const [selection, setSelection] = useState<Selection>();
  const [noteWheel, setNoteWheel] = useState<NoteWheelTarget>();
  const noteWheelRef = useRef<NoteWheelHandle>(null);
  const scoreScroll = useRef<HTMLDivElement>(null);
  const dismissNoteWheel = useCallback(() => setNoteWheel(undefined), []);
  const [visiblePart, setVisiblePart] = useState('all');
  const [entryVoiceRange,setEntryVoiceRange]=useState(audition?.request.voiceRange);
  const [dialog, setDialog] = useState<Dialog>(() =>
    audition ? (audition.request.voiceRange ? 'lead-phrases' : undefined) : readPendingVocalRebuild(localStorage) ? 'vocal-rebuild' : resumePendingImport && localStorage.getItem(PENDING_ANALYSIS_KEY) ? 'import' : undefined,
  );
  const [openPanel, setOpenPanel] = useState<'parts' | 'inspector' | undefined>();
  usePanelFocus(openPanel, setOpenPanel);
  const [tab, setTab] = useState<'workbench' | 'practice'>('workbench');
  useWorkspaceMotion(tab, active, source.id);
  const [exportFromLibrary, setExportFromLibrary] = useState(false);
  const [practiceListen, setPracticeListen] = useState<{ projectId: string; partId: string }>();
  const listenId = tab === 'practice' && practiceListen?.projectId === project.id
    && project.parts.some(p => p.id === practiceListen.partId) ? practiceListen.partId : undefined;
  const playbackProject = useMemo(() => {
    const score = auditionProject(project, backgroundTimbre);
    if (!listenId) return score;
    return { ...score, parts: score.parts.map(p => ({ ...p, solo: p.id === listenId, muted: p.id !== listenId })) };
  }, [project, backgroundTimbre, listenId]);
  const playbackMixer = useRef(playbackProject.parts);
  const [practicePartId, setPracticePartId] = useState('all');
  const sourceOpen = dialog === 'audio-comparison';
  const availablePhraseReview = useMemo(() => leadPhraseReviewOf(source), [source]);
  const canReviewLead = availablePhraseReview || (source.source.kind==='audio' && source.parts.some(p=>p.id==='game-vocals'));
  const [chordNavOpen, setChordNavOpen] = useState(false);
  const [arrangeFocusLocks, setArrangeFocusLocks] = useState(false);
  const draftWorker = useRef<Worker | undefined>(undefined);
  useEffect(()=>()=>draftWorker.current?.terminate(),[]);
  const [sourceRegionOpen, setSourceRegionOpen] = useState(false);
  const [range, setRange] = useState<RangeSelection>();
  const [clearReceipt, setClearReceipt] = useState<{
    before: ScoreProject; after: ScoreProject; range: RangeSelection; doc: ActiveDocument; id: number;
  }>();
  const clearId = useRef(0);
  /** First/last notes of a rhythm span in one lane (⌥-click), for tuplets and re-onset. */
  const [span, setSpan] = useState<{ anchor: Selection; last: Selection }>();
  const [beatTriplet, setBeatTriplet] = useState<BeatTripletEdit>();
  const clipboard = useRef<Clip | undefined>(undefined);
  const [entryVoice, setEntryVoice] = useState<1 | 2 | 3 | 4>(1);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [palettePanel, setPalettePanel] = useState<'entry' | 'symbols'>('entry');
  const [activeSymbolTool, setActiveSymbolTool] = useState<SymbolTool>();
  const [symbolAnchor, setSymbolAnchor] = useState<SymbolTarget>();
  const [inspectedSymbol, setInspectedSymbol] = useState<{tool: SymbolTool; at: SymbolTarget; text?: string}>();
  const [symbolDialog, setSymbolDialog] = useState<{tool: SymbolTool; at: SymbolTarget; initial: string}>();
  const cancelSymbolTool = () => { setActiveSymbolTool(undefined); setSymbolAnchor(undefined); setSymbolDialog(undefined); setInspectedSymbol(undefined); };
  const palette = useRef<HTMLDivElement>(null);
  const paletteButton = useRef<HTMLButtonElement>(null);
  const [entryMode, setEntryMode] = useState<EntryMode>('closed');
  const [paperTool, setPaperTool] = useState<PaperTool>('select');
  const [toolAnchor, setToolAnchor] = useState<Selection & { fromWheel?: boolean }>();
  const entryToolsOpen = entryMode !== 'closed';
  const placing = entryMode === 'placing';
  const stepEntry = entryMode === 'step';
  const entryToggle = useRef<HTMLButtonElement>(null);
  const entryControls = useRef<HTMLDivElement>(null);
  const [placeRest, setPlaceRest] = useState(false);
  const [repairEntry, setRepairEntry] = useState<'staff' | 'beat'>('staff');
  const [pitchReviewSeconds, setPitchReviewSeconds] = useState(0);
  const [inspectorTab, setInspectorTab] = useState<'note' | 'check'>('note');
  const [toast, setToast] = useState<{ text: string; error: boolean; id: number }>();
  const toastId = useRef(0);
  const [saved, setSaved] = useState<'saved' | 'saving' | 'error'>('saved');
  const [audioBusy, setAudioBusy] = useState(false);
  const [listening, setListening] = useState(!!audition?.request.review);
  const reviewPack = useMemo(() => listening && audition && sameListeningScore(project, audition.workspace.arrangement)
    ? audition.request : undefined, [listening, project, audition]);
  const [playingState, setPlayingState] = useState<PlaybackState>({
    playing: false,
    beat: audition?.request.review?.at ?? 0,
    mode: 'score',
    peak: 0,
  });
  const [playbackMode, setPlaybackMode] = useState<PlaybackMode>('score');
  const [stem, setStem] = useState<{ url: string; name: string }>();
  const [waveform, setWaveform] = useState<{ url: string; peaks: number[] }>();
  const [metronome, setMetronome] = useState(false);
  const [countIn, setCountIn] = useState(false);
  const [loop, setLoop] = useState(false);
  const [loopStart, setLoopStart] = useState(1);
  const [loopEnd, setLoopEnd] = useState(Math.min(4, project.measures));
  const { zoom, changeZoom } = useScoreZoom(scoreScroll);
  const { onClickCapture: onPaperClick, ...paperPointer } = usePaperPointer(tab === 'workbench' ? paperTool : 'select', changeZoom);
  const [pageSize, setPageSize] = useState<4 | 8 | 'all'>(audition ? 'all' : defaultPageSize);
  const [hideEmptyParts, setHideEmptyParts] = useState(false);
  const [showReadings, setShowReadings] = useState(true);
  const hasReadings = useMemo(() => canReadLyrics(project.parts), [project.parts]);
  // A reading aid must not dirty an audition, switch the take, or restart audio.
  const readingScore = useMemo(() => !hasReadings || (project.layout?.lyricGuides !== false) === showReadings
    ? project : { ...project, layout: { ...layoutOf(project), lyricGuides: showReadings } },
    [hasReadings, project, showReadings]);
  const [followPlayback, setFollowPlayback] = useState(() => localStorage.getItem('coro.follow-playback') !== 'off');
  const [browsedBar, setBrowsedBar] = useState(1);
  const [scoreFocus, setScoreFocus] = useState<ScoreFocus>();
  const [pendingFullScore, setPendingFullScore] = useState<{ projectId: string } | undefined>(
    audition ? { projectId: project.id } : undefined,
  );
  const [barDraft, setBarDraft] = useState<string>();
  const [printing, setPrinting] = useState(false);
  const [showConfidence, setShowConfidence] = useState(true);
  const [entryDuration, setEntryDuration] = useState(1);
  const [entryPreview, setEntryPreview] = useState<{
    project: ScoreProject;
    selection: Selection;
    view: string;
    duration: number;
    rest: boolean;
  }>();
  const [, setHistoryVersion] = useState(0);
  const [engineReady, setEngineReady] = useState<boolean | undefined>();
  const [xmlDraft, setXmlDraft] = useState('');
  const [xmlError, setXmlError] = useState('');
  const [chordEdit, setChordEdit] = useState<number>();
  /** Inline chord editor on the paper: the beat being edited and where to draw the field. */
  const [chordInline, setChordInline] = useState<{ beat: number; x: number; y: number }>();
  const [chordInlineDraft, setChordInlineDraft] = useState('');
  const [chordDraft, setChordDraft] = useState('');
  const engine = useRef<PlaybackEngine | null>(null);
  const pendingPlayback = useRef<{ startBeat: number } | undefined>(undefined);
  const clearPlaybackRequest = useCallback(() => {
    if (!pendingPlayback.current) return;
    pendingPlayback.current = undefined;
    setAudioBusy(false);
  }, []);
  const stopPlayback = useCallback((beat?: number) => {
    clearPlaybackRequest();
    if (beat === undefined) engine.current?.pause();
    else engine.current?.seek(beat);
  }, [clearPlaybackRequest]);
  const history = useRef(newHistory());
  // Carry opaque workspace fields through editing, archiving and export.
  const loadedWorkspace = useRef(initial);
  const workspaceSnapshot = { ...loadedWorkspace.current, source, arrangement, comparison, active };
  const workspaceRef = useRef(workspaceSnapshot);
  workspaceRef.current = workspaceSnapshot;
  const generatedDemo = useRef<string | undefined>(undefined);
  const localAudioUrls = useRef<Map<string, string>>(new Map());
  const switchingWorkspace = useRef(false);
  const [workspaceSwitching, setWorkspaceSwitching] = useState(false);
  const [savedAudition, setSavedAudition] = useState<Pick<WorkspaceState, 'source' | 'arrangement' | 'comparison'>>();
  const auditionSwapped = Boolean(audition?.workspace.comparison &&
    arrangement === audition.workspace.comparison && comparison === audition.workspace.arrangement);
  const auditionChanged = Boolean(audition &&
    (source !== audition.workspace.source || (!auditionSwapped &&
      (arrangement !== audition.workspace.arrangement || comparison !== audition.workspace.comparison))));
  const auditionDirty = auditionChanged &&
    (source !== savedAudition?.source || arrangement !== savedAudition?.arrangement || comparison !== savedAudition?.comparison);
  const auditionLabel = audition?.request.filename.replace(/\.coro$/i, '');
  const auditionStatus = auditionChanged ? '试听副本 · 已修改'
    : auditionSwapped && active === 'arrangement' ? '已切换到包内对照版'
    : active !== audition?.request.document ? (active === 'source' ? '已切换到包内原谱' : '已切换到包内编配')
      : playbackMode !== 'score' ? '试听 · 已切换音源'
        : backgroundTimbre !== defaultTimbre ? '试听 · 已切换音色'
          : '固定试听 · 已核验';
  useEffect(() => {
    if (location.pathname !== '/' && location.pathname !== '/index.html') return;
    const title = source.title.split(' / ')[0].trim() || '未命名乐谱';
    document.title = auditionLabel ? `${title} · ${auditionLabel} | Coro` : `${title} | Coro`;
  }, [source.title, auditionLabel]);
  const [savingAudition, setSavingAudition] = useState(false);
  const [auditionSaveError, setAuditionSaveError] = useState('');
  const pendingAssetSignature = [source, arrangement]
    .filter((item): item is ScoreProject => Boolean(item))
    .flatMap((item) => [...item.parts.map((part) => part.stemUrl), ...(item.source.pages ?? [])])
    .filter((url) => url?.startsWith('local:'))
    .join('|');
  const part =
    project.parts.find((part) => part.id === (selection?.partId ?? selectedPartId)) ?? project.parts[0];
  const selectedNote = part.notes.find((note) => note.id === selection?.noteId);
  const selectedEntryNote = selectedNote ?? (selection?.writtenRest && { ...selection.writtenRest, midi: null });
  const canOpenNoteWheel = tab === 'workbench' && paperTool === 'select' && !entryToolsOpen && !activeSymbolTool &&
    !dialog && !symbolDialog && !inspectedSymbol && chordEdit === undefined && !chordInline &&
    !playingState.playing && !printing && !workspaceSwitching;
  const noteWheelVisible = Boolean(canOpenNoteWheel && selectedEntryNote && selection && noteWheel && !range && !span &&
    noteWheel.partId === selection.partId && noteWheel.noteId === selection.noteId);
  const graceEdit=useMemo(()=>active==='source' && selection && !range && !span ? graceEditFor(project,selection) : undefined,
    [active,project,selection,range,span]);
  const [graceBorrow,setGraceBorrow]=useState<'following'|'previous'>('following');
  const graceControl=graceEdit ? {label:graceEdit.action==='combine'?'校订为倚音':'还原为两音',onClick:()=>{
    stopPlayback();dismissNoteWheel();setGraceBorrow(graceEdit.donor?'previous':'following');setDialog('grace-spelling');
  }} : undefined;
  useEffect(() => {
    if (noteWheel && !noteWheelVisible) dismissNoteWheel();
  }, [noteWheel, noteWheelVisible, dismissNoteWheel]);
  const wheelActions = useMemo(() => {
    if (!noteWheelVisible || !selectedNote || selectedNote.midi === null) return;
    return {
      arpeggio: wheelChord(part, selectedNote).length > 0,
      tie: part.notes.some(note => canConnectTie(selectedNote, note) || canConnectTie(note, selectedNote)),
      slur: part.notes.some(note => note.midi !== null && note.start !== selectedNote.start && sameNoteLane(selectedNote, note)),
    };
  }, [noteWheelVisible, part, selectedNote]);
  const barLength = beatsPerBar(project);
  const totalBeats = project.measures * barLength;
  const currentBar = Math.max(1, Math.min(project.measures, Math.floor(playingState.beat / barLength) + 1));
  const readingBar = followPlayback ? currentBar : Math.min(project.measures, browsedBar);
  const soloGapReason = useMemo(() => {
    const report = project.arrangement?.report.leadOwnership;
    if (active !== 'arrangement' || !report || project.arrangement?.locks?.some(l=>l.first<=readingBar && readingBar<=l.last)) return;
    const originalBar = sourceMeasureNumbers(project)[readingBar-1];
    if (!originalBar) return;
    if (report.branchPhrases?.some(p=>p.firstBar<=originalBar && originalBar<=p.lastBar)) return;
    const length = beatsPerBar(source), lo=(originalBar-1)*length, hi=originalBar*length;
    const held=report.intervals.filter(x=>omitLeadInterval(x,report.policy) && x.startBeat<hi && x.endBeat>lo);
    if (held.some(x=>x.reason==='listener-track-held')) return '听者已停用这版自动主线';
    if (held.length) return held.some(x=>x.reason==='listener-rejected')?'听者否决了原识别声线':held.some(x=>x.reason==='reanalysis-changed')?'先前否决的时段出现新识别音，尚未核准':'模型无法核准这些音的主唱归属';
  }, [project,source,active,readingBar]);
  const measureRange = pageSize === 'all' ? undefined : scoreWindow(project.measures, readingBar, pageSize);
  const openingFullScore = pageSize === 'all' && pendingFullScore?.projectId === project.id;
  const visibleMeasures = openingFullScore ? scoreWindow(project.measures, readingBar, defaultPageSize) : measureRange;
  const visibleChords = project.chords.flatMap((chord, index) => {
    const bar = Math.floor(chord.start / barLength) + 1;
    return !visibleMeasures || (bar >= visibleMeasures.start && bar <= visibleMeasures.end) ? [{ chord, index, bar }] : [];
  });
  const partsOpen = openPanel === 'parts';
  const inspectorOpen = openPanel === 'inspector';
  const recording = project.originalAudio;
  const comparisonStems = useMemo(() => {
    const namesByUrl = new Map<string, string[]>();
    for (const { stemUrl, name } of project.parts) {
      if (!stemUrl || stemUrl.startsWith('local:')) continue;
      const names = namesByUrl.get(stemUrl);
      if (names) names.push(name);
      else namesByUrl.set(stemUrl, [name]);
    }
    return Array.from(namesByUrl, ([url, names]) => ({ url, name: names.join('、') }));
  }, [project.parts]);
  const availableOriginal = Boolean(recording?.url && !recording.url.startsWith('local:'));
  const canCompareAudio = active === 'source' && tab === 'workbench' && (availableOriginal || comparisonStems.length > 0 || Boolean(stem));
  const sourceTempo = project.originalAudio?.tempo ?? project.tempo;
  const sourceLength = project.originalAudio?.duration ?? scoreDuration(project);
  const readabilityKey = useMemo(() => project.source.kind === 'audio' && project.tempo < 90 ? JSON.stringify({ tempo: project.tempo, meter: project.timeSignature, key: project.key, measures: project.measures, audioTempo: project.originalAudio?.tempo, audioOffset: project.originalAudio?.offsetSeconds, parts: project.parts.map(item => ({ id: item.id, role: item.role, roleSource: item.roleSource, notes: item.notes, staves: item.staves, clef: item.clef })) }) : '', [project]);
  const readableHint = useMemo(
    () =>
      project.source.kind === 'audio' && project.tempo < 90
        ? notationReadabilitySummary(project, [recommendLeadPart(project)?.id ?? project.parts[0].id])
        : undefined,
    [readabilityKey],
  );
  const sourceFraction = Math.max(
    0,
    Math.min(
      1,
      ((playingState.beat * 60) / sourceTempo + (project.originalAudio?.offsetSeconds ?? 0)) / sourceLength,
    ),
  );

  const notify = useCallback((text: string, error = false) => setToast({ text, error, id: ++toastId.current }), []);
  useEffect(() => {
    if (!toast?.error) return;
    const timer = setTimeout(() => setToast(current => current?.id === toast.id ? undefined : current), 9000);
    return () => clearTimeout(timer);
  }, [toast]);
  const displayPlayback = useEffectEvent((player: PlaybackEngine, state: PlaybackState) => {
    setPlayingState(listening && state.playing ? { ...state, beat: player.positionAt() } : state);
  });
  useEffect(() => {
    const player = new PlaybackEngine();
    engine.current = player;
    player.subscribe(state => displayPlayback(player, state));
    if (audition?.request.review) player.seek(audition.request.review.at);
    player.onOutputProblem = (message) => notify(message, true);
    // Do not keep the browser's audio device busy from a hidden tab, and close
    // it on unload: a lingering Web Audio output is what Safari has to hand
    // over on a Bluetooth route change.
    const hidden = () => {
      if (document.visibilityState !== 'hidden') return;
      if (pendingPlayback.current) stopPlayback();
      player.handlePageHidden();
    };
    const unload = () => {
      clearPlaybackRequest();
      player.dispose();
    };
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', unload);
    return () => {
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', unload);
      pendingPlayback.current = undefined;
      player.dispose();
      engine.current = null;
    };
  }, [clearPlaybackRequest, notify, stopPlayback]);
  useEffect(() => {
    const beforePrint = () => flushSync(() => {
      setPendingFullScore(undefined);
      setPrinting(true);
    });
    const afterPrint = () => setPrinting(false);
    window.addEventListener('beforeprint', beforePrint);
    window.addEventListener('afterprint', afterPrint);
    return () => {
      window.removeEventListener('beforeprint', beforePrint);
      window.removeEventListener('afterprint', afterPrint);
    };
  }, []);
  useEffect(() => {
    if (!openingFullScore || playingState.playing || audioBusy || chordInline || dialog) return;
    const score = document.querySelector('.score-scroll');
    const activity = ['pointerdown', 'pointermove', 'pointerup', 'wheel', 'scroll'] as const;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expand = () => {
      if (score?.matches(':active') || score?.querySelector('.rubber-band')) {
        schedule();
        return;
      }
      setPendingFullScore(current => current === pendingFullScore ? undefined : current);
    };
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(expand, 120);
    };
    // Paint the opening, then wait for a quiet interval of score interaction.
    for (const event of activity) score?.addEventListener(event, schedule, { passive: true });
    const frame = requestAnimationFrame(schedule);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      for (const event of activity) score?.removeEventListener(event, schedule);
    };
  }, [openingFullScore, pendingFullScore, playingState.playing, audioBusy, chordInline, dialog]);
  useEffect(() => {
    let live = true;
    const check = () =>
      void getHealth()
        .then((health) => {
          if (live) setEngineReady(health.status === 'ok');
        })
        .catch(() => {
          if (live) setEngineReady(false);
        });
    check();
    const timer = setInterval(check, 30000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    if (audition) return;
    setSaved('saving');
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const state = { ...workspaceRef.current, savedAt: new Date().toISOString() };
        saveWorkspace(state);
        await archiveWorkspace(state);
        if (!cancelled) setSaved('saved');
      } catch {
        if (!cancelled) setSaved('error');
      }
    }, 500);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [audition, source, arrangement, comparison, active]);
  useEffect(() => {
    if (audition) return;
    const flush = () => {
      try { saveWorkspace({ ...workspaceRef.current, savedAt: new Date().toISOString() }); }
      catch { setSaved('error'); }
    };
    window.addEventListener('pagehide', flush);
    return () => window.removeEventListener('pagehide', flush);
  }, [audition]);
  useEffect(() => {
    if (!auditionDirty) return;
    const keepEdits = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', keepEdits);
    return () => window.removeEventListener('beforeunload', keepEdits);
  }, [auditionDirty]);
  useLayoutEffect(() => {
    playbackMixer.current = playbackProject.parts;
    engine.current?.updateMixer(playbackProject.parts);
  }, [playbackProject.parts]);
  useEffect(() => {
    // Decode this score's instrument samples in the background, so pressing
    // play (also after jumping to a bar) does not wait for a full decode.
    const timer = setTimeout(() => engine.current?.prime(playbackProject), 400);
    return () => clearTimeout(timer);
    // Re-warm when another score or part set is opened, not on every note edit.
  }, [project.id, project.parts.length, backgroundTimbre]);
  useEffect(() => {
    engine.current?.setMetronome(metronome);
  }, [metronome]);
  useEffect(() => {
    if (practicePartId !== 'all' && !project.parts.some((item) => item.id === practicePartId))
      setPracticePartId('all');
  }, [project.parts, practicePartId]);
  useEffect(() => {
    const url = project.originalAudio?.url;
    if (!sourceOpen || !url || url.startsWith('local:') || waveform?.url === url) return;
    let live = true;
    void readWaveform(url).then(peaks => {
      if (live) setWaveform({ url, peaks });
    }).catch(() => {
      if (live) setWaveform({ url, peaks: [] });
    });
    return () => { live = false; };
  }, [sourceOpen, project.originalAudio?.url, waveform?.url]);
  useEffect(() => {
    const audio = source.originalAudio;
    if (audio?.url.startsWith('local:')) {
      const id = audio.url.slice(6);
      void getLocalAudio(id)
        .then((blob) => {
          if (!blob) {
            notify('原音频缓存不在此浏览器中。工程乐谱仍可使用，请重新导入原音频。', true);
            return;
          }
          const url = localAudioUrls.current.get(id) ?? URL.createObjectURL(blob);
          localAudioUrls.current.set(id, url);
          registerLocalAssetUrl(url, id);
          setSource((previous) =>
            previous.id === source.id && previous.originalAudio
              ? { ...previous, originalAudio: { ...previous.originalAudio, url } }
              : previous,
          );
          setArrangement((previous) =>
            previous?.originalAudio?.url === audio.url
              ? { ...previous, originalAudio: { ...previous.originalAudio, url } }
              : previous,
          );
          setComparison((previous) => previous?.originalAudio?.url === audio.url
            ? { ...previous, originalAudio: { ...previous.originalAudio, url } } : previous);
        })
        .catch(() => notify('无法恢复本地音频缓存；乐谱不受影响。', true));
    }
  }, [source.id, source.originalAudio?.url, notify]);
  useEffect(() => {
    const projects = [source, arrangement].filter((item): item is ScoreProject => Boolean(item));
    const urls = [
      ...new Set(
        projects
          .flatMap((item) => [...item.parts.map((part) => part.stemUrl), ...(item.source.pages ?? [])])
          .filter((url): url is string => Boolean(url?.startsWith('local:'))),
      ),
    ];
    if (!urls.length) return;
    let live = true;
    void Promise.all(urls.map(async (url) => [url, await resolveLocalAsset(url)] as const))
      .then((entries) => {
        if (!live) {
          entries.forEach(([, url]) => URL.revokeObjectURL(url));
          return;
        }
        const map = new Map(entries);
        const resolve = (project: ScoreProject): ScoreProject => ({
          ...project,
          parts: project.parts.map((part) =>
            part.stemUrl && map.has(part.stemUrl) ? { ...part, stemUrl: map.get(part.stemUrl) } : part,
          ),
          source: { ...project.source, pages: project.source.pages?.map((url) => map.get(url) ?? url) },
        });
        setSource((previous) => resolve(previous));
        setArrangement((previous) => (previous ? resolve(previous) : previous));
      })
      .catch((error) => notify(error instanceof Error ? error.message : '本地素材恢复失败', true));
    return () => {
      live = false;
    };
  }, [source.id, arrangement?.id, pendingAssetSignature]);
  useEffect(() => {
    if (audition || workspaceSwitching || source.source.kind !== 'demo' || source.originalAudio || generatedDemo.current === source.id) return;
    generatedDemo.current = source.id;
    const original = createDemoProject();
    void renderProjectAudio(original)
      .then(async (rendered) => {
        const blob = new Blob([Uint8Array.from(rendered.bytes)], { type: 'audio/wav' });
        try {
          await saveLocalAudio(source.id, blob);
        } catch {
          notify('示例音频已生成，但浏览器未允许离线缓存。', true);
        }
        // Finishing the demo is not an edit. Don't change the outgoing
        // snapshot during archival, or attach its recording to a new score.
        // If the switch fails, the effect can run again on the same demo.
        if (switchingWorkspace.current || workspaceRef.current.source.id !== source.id) {
          if (generatedDemo.current === source.id) generatedDemo.current = undefined;
          return;
        }
        const url = URL.createObjectURL(blob);
        localAudioUrls.current.set(source.id, url);
        const audio = {
          name: 'Blue Hour · 原创合成示例.wav',
          url,
          duration: rendered.buffer.duration,
          offsetSeconds: 0,
          tempo: original.tempo,
        };
        setSource((previous) =>
          previous.id === source.id ? { ...previous, originalAudio: audio } : previous,
        );
        setArrangement((previous) =>
          previous && previous.source.kind === 'demo' ? { ...previous, originalAudio: audio } : previous,
        );
        setWaveform({ url, peaks: waveformPeaks(rendered.buffer) });
      })
      .catch((error) => {
        generatedDemo.current = undefined;
        notify(`示例音频生成失败：${cleanError(error)}`, true);
      });
  }, [audition, workspaceSwitching, source.id, source.source.kind, source.originalAudio, notify]);

  const updateProject = useCallback((next: ScoreProject, record = true, stop = true) => {
    const current =
      workspaceRef.current.active === 'arrangement'
        ? (workspaceRef.current.arrangement ?? workspaceRef.current.source)
        : workspaceRef.current.source;
    if (next === current) return;
    setClearReceipt(undefined);
    if (record) {
      const stack = history.current[workspaceRef.current.active];
      stack.past.push(current);
      if (stack.past.length > 60) stack.past.shift();
      stack.future = [];
      setHistoryVersion((value) => value + 1);
    }
    if (stop) stopPlayback();
    if (workspaceRef.current.active === 'arrangement') setArrangement(next);
    else setSource(next);
  }, [stopPlayback]);
  const stageFullScore = (next: ScoreProject) => {
    const large = pageSize === 'all' &&
      (next.measures > 32 || next.parts.reduce((count, part) => count + part.notes.length, 0) > 768);
    setPendingFullScore(large ? { projectId: next.id } : undefined);
  };
  const resetEditor = (next: ScoreProject) => {
    setClearReceipt(undefined);
    setPaletteOpen(false);
    cancelSymbolTool();
    closeNoteEntry();
    stopPlayback(0);
    setBrowsedBar(1);
    setScoreFocus(undefined);
    setVisitedIssue(undefined);
    setIssueFilter(undefined);
    stageFullScore(next);
    setBarDraft(undefined);
    setSelectedPartId(next.parts[0].id);
    setSelection(undefined);
    setVisiblePart('all');
    setPracticePartId('all');
    setPracticeListen(undefined);
    setChordNavOpen(false);
    setRange(undefined);
    setSpan(undefined);
    setSourceRegionOpen(false);
    setLoop(false);
    setLoopStart(1);
    setLoopEnd(Math.min(4, next.measures));
    setStem(undefined);
    setPlaybackMode('score');
    setOpenPanel(undefined);
  };
  const saveAuditionCopy = async () => {
    const snapshot = workspaceRef.current;
    await archiveWorkspace({ ...snapshot, savedAt: new Date().toISOString() }, `试听副本 · ${auditionLabel}`);
    setSavedAudition(snapshot);
  };
  const exitAudition = () => {
    if (auditionDirty) setDialog('audition-exit');
    else audition?.exit();
  };
  const saveAndExitAudition = async () => {
    setSavingAudition(true);
    setAuditionSaveError('');
    try {
      await saveAuditionCopy();
      audition?.exit();
    } catch {
      setAuditionSaveError('无法保存试听副本。可以留在工作台，使用导出保留改动。');
    } finally {
      setSavingAudition(false);
    }
  };
  const stash = async (next: WorkspaceState, imported: boolean) => {
    try {
      const snapshot = workspaceRef.current;
      const personal = audition ? inspectWorkspace() : undefined;
      if (personal?.kind === 'unreadable' || personal?.kind === 'unavailable') {
        notify('无法读取原工程。请先回到工程并恢复原有缓存。', true);
        return false;
      }
      if (audition) {
        if (personal?.kind === 'ready')
          await archiveWorkspace(personal.workspace, '试听切换前的原工程');
        if (auditionDirty) await saveAuditionCopy();
      } else await archiveWorkspace({ ...snapshot, savedAt: new Date().toISOString() });
      if (imported) await preserveImportCollision(next);
      if (workspaceRef.current.source !== snapshot.source || workspaceRef.current.arrangement !== snapshot.arrangement ||
          workspaceRef.current.comparison !== snapshot.comparison) {
        notify('保存期间工程有新修改，请再试一次切换。', true);
        return false;
      }
      if (personal) {
        const latest = inspectWorkspace();
        if (latest.kind !== personal.kind || (latest.kind === 'ready' && personal.kind === 'ready' && latest.raw !== personal.raw)) {
          notify('保存期间原工程有新修改，请再试一次切换。', true);
          return false;
        }
        // Persist the authorized switch before mounting the ordinary workbench.
        saveWorkspace(next);
      }
      return true;
    } catch {
      notify('未能保存当前工程，已取消切换。请先导出备份并检查浏览器存储空间或权限。', true);
      return false;
    }
  };
  const importProject = async (next: ScoreProject, newAudio = false) => {
    if (switchingWorkspace.current) return false;
    switchingWorkspace.current = true;
    setWorkspaceSwitching(true);
    try {
    const recall = newAudio ? recallRepeatedLead(workspaceRef.current.source,next) : {project:next,count:0,reviewCount:0};
    next = recall.project;
    const incoming: WorkspaceState = { source: next, active: 'source', savedAt: new Date().toISOString() };
    if (!await stash(incoming, true)) return false;
    if (audition) { audition.exit(incoming); return true; }
    if (loadedWorkspace.current?.backgroundTimbre) setBackgroundTimbre('piano');
    loadedWorkspace.current = incoming;
    setSource(next);
    setArrangement(undefined);
    setComparison(undefined);
    setActive('source');
    history.current = newHistory();
    setHistoryVersion((value) => value + 1);
    resetEditor(next);
    setDialog(undefined);
    notify(`已导入「${next.title}」${recall.count ? `；已沿用你对此录音 ${recall.count} 个相同识别音的否决。` : ''}${recall.reviewCount ? `另有 ${recall.reviewCount} 个新识别音待复核。` : ''}`);
    return true;
    } finally {
      switchingWorkspace.current = false;
      setWorkspaceSwitching(false);
    }
  };
  const openWorkspace = async (next: WorkspaceState, imported = false) => {
    if (switchingWorkspace.current) return false;
    switchingWorkspace.current = true;
    setWorkspaceSwitching(true);
    try {
    if (!await stash(next, imported)) return false;
    if (audition) { audition.exit(next); return true; }
    if (next.backgroundTimbre || loadedWorkspace.current?.backgroundTimbre)
      setBackgroundTimbre(next.backgroundTimbre ?? 'piano');
    loadedWorkspace.current = next;
    setSource(next.source);
    setArrangement(next.arrangement);
    setComparison(next.comparison);
    setActive(next.active);
    history.current = newHistory();
    setHistoryVersion((value) => value + 1);
    resetEditor(next.active === 'arrangement' && next.arrangement ? next.arrangement : next.source);
    setDialog(undefined);
    return true;
    } finally {
      switchingWorkspace.current = false;
      setWorkspaceSwitching(false);
    }
  };
  const openArrangement = (editLocks = false) => {
    stopPlayback();
    setArrangeFocusLocks(editLocks);
    setDialog('arrange');
  };
  // Keep the same source phrase when one version has a shorter instrumental break.
  const alignDeskPosition = (next: ScoreProject) => {
    const beat = Math.min(mapArrangementBeat(project, next, playingState.beat), next.measures * beatsPerBar(next) - 0.001);
    const measure = Math.min(next.measures, measureOfBeat(next, mapArrangementBeat(project, next, (readingBar - 1) * barLength)));
    const first = Math.min(next.measures, measureOfBeat(next, mapArrangementBeat(project, next, (loopStart - 1) * barLength)));
    const endBeat = mapArrangementBeat(project, next, loopEnd * barLength);
    const last = Math.min(next.measures, Math.max(first, Math.ceil(endBeat / beatsPerBar(next))));
    const enabled = loop && endBeat > (first - 1) * beatsPerBar(next);
    stopPlayback(beat);
    setBrowsedBar(measure);
    setBarDraft(undefined);
    setScoreFocus({ measure });
    setVisitedIssue(undefined);
    setLoop(enabled);
    setLoopStart(first);
    setLoopEnd(last);
    return { beat, rehearsal: { loop: enabled, loopStart: (first - 1) * beatsPerBar(next), loopEnd: last * beatsPerBar(next) } };
  };
  const switchDocument = (next: ActiveDocument) => {
    if (next === 'arrangement' && !arrangement) {
      openArrangement();
      return;
    }
    if (next === active) return;
    setActive(next);
    const target = next === 'source' ? source : arrangement!;
    resetEditor(target);
    if (project.arrangement?.measureMap || target.arrangement?.measureMap) alignDeskPosition(target);
  };
  const acceptDraft = ({ project: next, identical }: ReturnType<typeof generateArrangementVersion>) => {
      stopPlayback();
      if (arrangement) {
        if (!identical && !comparison?.arrangement?.preferred) setComparison(arrangement);
        history.current.arrangement.past.push(arrangement);
        history.current.arrangement.future = [];
        setHistoryVersion(v => v + 1);
      }
      setArrangement(next);
      setActive('arrangement');
      resetEditor(next);
      if (active === 'arrangement' || next.arrangement?.measureMap) {
        alignDeskPosition(next);
        if (next.parts.some(p => p.id === visiblePart)) {
          setVisiblePart(visiblePart);
          setSelectedPartId(visiblePart);
        }
      }
      setDialog(undefined);
      notify(identical ? '这次生成的音符相同，已保留试听对照。' : '阿卡贝拉谱已生成。可在「试听与调整」里听重点段落。');
  };
  const arrange = async (options: ArrangementOptions, automatic = false) => {
    const inputs = [source, options, arrangement, comparison] as const;
    if (automatic && options.policy && typeof Worker !== 'undefined') {
      const worker = new Worker(new URL('./lib/draft.worker.ts',import.meta.url),{type:'module'});
      draftWorker.current = worker;
      try {
        const result = await new Promise<ReturnType<typeof generateArrangementVersion>>((resolve,reject)=>{
          worker.onmessage = ({data})=>data.error ? reject(Error(data.error)) : resolve(data.result);
          worker.onerror = () => reject(Error('编配模块载入失败，请刷新工作台后重试。'));
          worker.postMessage(inputs);
        });
        if (draftWorker.current !== worker || workspaceRef.current.source !== source ||
          workspaceRef.current.arrangement !== arrangement) throw Error('工程已变更，请重新生成。');
        acceptDraft(result);
      } finally {
        worker.terminate();
        if (draftWorker.current === worker) draftWorker.current = undefined;
      }
    } else acceptDraft((automatic ? generateRecommendedVersion : generateArrangementVersion)(...inputs));
    if (options.ensemble && options.preset==='solo-satb') rememberChoir(options.ensemble);
  };
  const undo = () => {
    const stack = history.current[active];
    const previous = stack.past.pop();
    if (!previous) return;
    if (active === 'arrangement' && previous.id !== project.id) setComparison(project);
    stack.future.push(project);
    updateProject(previous, false);
    setSelection(undefined);
    setHistoryVersion((value) => value + 1);
  };
  const redo = () => {
    const stack = history.current[active];
    const next = stack.future.pop();
    if (!next) return;
    if (active === 'arrangement' && next.id !== project.id) setComparison(project);
    stack.past.push(project);
    updateProject(next, false);
    setSelection(undefined);
    setHistoryVersion((value) => value + 1);
  };
  const visibleIds = tab === 'practice' ? undefined : visiblePart === 'all' ? undefined : [visiblePart];
  const selectNote = (next: Selection, beat?: number, extend = false, spanClick = false, fromScore = false) => {
    const note = project.parts
      .find((part) => part.id === next.partId)
      ?.notes.find((note) => note.id === next.noteId);
    if (tab === 'practice') {
      if (note) seekBeat(beat ?? note.start);
      return;
    }
    if (next.writtenRest && (paperTool !== 'select' || placing || stepEntry || extend || spanClick)) return;
    if (paperTool === 'barline') return;
    if (paperTool === 'triplet' || paperTool === 'beat-triplet' || paperTool === 'slur' || paperTool === 'tie') {
      pickLinkEndpoint(paperTool, next);
      return;
    }
    if (paperTool === 'zoom' || paperTool === 'pan') return;
    // ⌥-click: a note span in the anchor's lane (Crescendo's tuplet tool picks first and last note).
    if (spanClick && selectedNote && selection && selection.partId === next.partId) {
      setRange(undefined);
      setSpan({ anchor: span?.anchor ?? selection, last: next });
      return;
    }
    setSpan(undefined);
    // Shift-click: whole bars from the anchor note to this one, across the parts between.
    if (extend && selection) {
      const spanned = rangeBetween(project, selection, next, visibleIds);
      if (spanned) {
        setRange(spanned);
        return;
      }
    }
    setRange(undefined);
    const lane = note ?? next.writtenRest;
    const noteVoice = lane ? voiceNumber(lane) : undefined;
    if (noteVoice) setEntryVoice(noteVoice as 1 | 2 | 3 | 4);
    setSelection(next);
    setSelectedPartId(next.partId);
    setScoreFocus(undefined);
    setVisitedIssue(undefined);
    setInspectorTab('note');
    const openWheel = Boolean(fromScore && lane && canOpenNoteWheel && !extend && !spanClick);
    if (openWheel) {
      setNoteWheel({ ...next, beat });
      scoreScroll.current?.focus({ preventScroll: true });
    } else dismissNoteWheel();
    if (note && !playingState.playing) {
      setBrowsedBar(measureOfBeat(project, beat ?? note.start));
      stopPlayback(beat ?? note.start);
    }
  };
  const changeNote = (patch: Partial<NoteEvent>) => {
    if (!selection) return;
    try {
      const next = 'vocalDelivery' in patch
        ? setVocalDelivery(project, [selection], patch.vocalDelivery)
        : modifyNote(project, selection, patch);
      updateProject(next);
      if (patch.start !== undefined) {
        const moved = next.parts.find((item) => item.id === selection.partId)?.notes
          .find((note) => note.id === selection.noteId);
        if (moved) stopPlayback(moved.start);
      }
      if (patch.midi !== undefined && patch.midi !== null)
        void engine.current?.audition(auditionPart(part, backgroundTimbre), patch.midi).catch((error) => notify(cleanError(error), true));
    } catch (error) {
      notify(cleanError(error), true);
    }
  };
  const removeNote = () => {
    if (selection) {
      if (selectedNote) updateProject(deleteNote(project, selection));
      setSelection(undefined);
    }
  };
  const addNote = (midi: number | null = part.clef === 'bass' ? 48 : 60, duration = entryDuration) => {
    const start =
      stepEntry && selectedNote
        ? selectedNote.start + selectedNote.duration
        : Math.round(playingState.beat * 4) / 4;
    try {
      // Step entry continues in the selected note's staff/voice lane.
      const result = appendNote(
        project,
        part.id,
        start,
        duration,
        midi,
        voiceLane(part, stepEntry ? selectedNote?.staff : undefined, entryVoice),
      );
      updateProject(result.project);
      setSelection(result.selection);
      stopPlayback(start);
      if (midi !== null)
        void engine.current?.audition(auditionPart(part, backgroundTimbre), midi).catch((error) => notify(cleanError(error), true));
    } catch (error) {
      notify(cleanError(error), true);
    }
  };
  const rangeKeys = useMemo(
    () => (range ? new Set(notesInRange(project, range).map((item) => `${item.partId}\0${item.noteId}`)) : undefined),
    [project, range],
  );
  const describeRange = (value: RangeSelection) =>
    `第 ${value.startBar}${value.endBar > value.startBar ? `–${value.endBar}` : ''} 小节 · ${value.partIds.length} 个声部`;
  const copySelection = (cut = false) => {
    if (!range) return;
    clipboard.current = copyRange(project, range);
    if (cut) updateProject(clearRange(project, range));
    notify(`已${cut ? '剪切' : '复制'}${describeRange(range)}。点选目标小节的音符后按 ⌘V 覆盖，⌘⇧V 插入。`);
  };
  const pasteSelection = (mode: PasteMode) => {
    const clip = clipboard.current;
    if (!clip) {
      notify('剪贴板是空的：先框选或 ⇧ 点击选择小节，再按 ⌘C。', true);
      return;
    }
    // Paste point: the bar of the selected note, else the first bar of the range, else the playhead bar.
    const partId = selection?.partId ?? range?.partIds[0] ?? selectedPartId;
    const bar = selectedNote
      ? measureOfBeat(project, selectedNote.start)
      : (range?.startBar ?? currentBar);
    try {
      const result = pasteClip(project, clip, partId, bar, mode, visibleIds);
      updateProject(result.project);
      setSelection(undefined);
      setRange(result.range);
      notify(
        [`已${mode === 'insert' ? '插入' : '覆盖粘贴'}到${describeRange(result.range)}。`, ...result.warnings].join(' '),
        result.warnings.length > 0,
      );
    } catch (error) {
      notify(cleanError(error), true);
    }
  };
  const deleteSelection = () => {
    if (!range) return;
    if (!rangeKeys?.size) {
      const clip = copyRange(project, range);
      if (!clip.chords?.length && !clip.parts.some(p => p.symbols?.length || p.pedals?.length || p.pedalSustain?.length)) return;
    }
    const next = clearRange(project, range);
    updateProject(next);
    setClearReceipt({ before: project, after: next, doc: active, range, id: ++clearId.current });
    notify(`已清空${describeRange(range)}的音符；小节保留。`);
  };
  // A contextual undo may consume only its own entry, never a newer edit.
  const clearIsCurrent = clearReceipt && active === clearReceipt.doc && range === clearReceipt.range &&
    project === clearReceipt.after && history.current[active].past.at(-1) === clearReceipt.before;
  useEffect(() => { if (!clearIsCurrent && clearReceipt) setClearReceipt(undefined); }, [clearIsCurrent, clearReceipt]);
  const applyVoice = (voice: 1 | 2 | 3 | 4) => {
    setEntryVoice(voice);
    const targets = placing || stepEntry || paperTool !== 'select' || activeSymbolTool
      ? []
      : range ? notesInRange(project, range) : selection ? [selection] : [];
    if (!targets.length) {
      notify(`之后输入的音符写入声部 ${voice}。`);
      return;
    }
    const next = setVoice(project, targets, voice);
    if (next !== project) {
      updateProject(next);
      notify(`${targets.length} 个音符移到声部 ${voice}；音高与节奏不变。`);
    }
  };
  const spanTargets = useMemo(
    () => (span ? attacksBetween(project, span.anchor, span.last) : undefined),
    [project, span],
  );
  const spanKeys = useMemo(
    () => {
      if (!spanTargets) return undefined;
      const part = project.parts.find((item) => item.id === spanTargets[0]?.partId);
      const starts = new Set(
        spanTargets.map((target) => part?.notes.find((note) => note.id === target.noteId)?.start),
      );
      // Highlight chord tones too, since they move with their attack.
      return new Set(
        (part?.notes ?? []).filter((note) => starts.has(note.start)).map((note) => `${part!.id}\0${note.id}`),
      );
    },
    [project, spanTargets],
  );
  const spanDelivery = useMemo(() => {
    if (!spanTargets?.length || part.id !== spanTargets[0].partId || !isVocalStaff(part)) return;
    const ids = new Set(spanTargets.map(target => target.noteId));
    const attacks = part.notes.filter(n => n.midi !== null && ids.has(n.id));
    if (attacks.length) return attacks.every(n => n.vocalDelivery) ? 'sung' : 'spoken';
  }, [spanTargets, part]);
  const applyRhythm = (change: RhythmChange, what: string) => {
    if (!change.changed) {
      notify(`${what}：没有需要改动的音符。`);
      return;
    }
    updateProject(change.project);
    notify([`${what}：${change.attacks} 个起音，${change.changed} 个音符已调整。`, ...change.warnings].join(' '), change.warnings.length > 0);
  };
  const tupletAction = (spec: TupletSpec | 'remove' | 'reflow') => {
    const targets = spanTargets ?? (selection ? [selection] : []);
    if (targets.length < 2) {
      notify('先点选第一个音符，再按住 ⌥ 点选最后一个音符（同一声部）。', true);
      return;
    }
    try {
      if (spec === 'remove') applyRhythm(removeTuplet(project, targets), '还原普通时值');
      else if (spec === 'reflow') applyRhythm(reflowOnsets(project, targets), '重排起拍');
      else applyRhythm(makeTuplet(project, targets, spec), `${spec.actual}:${spec.normal} 连音`);
    } catch (error) {
      notify(cleanError(error), true);
    }
  };
  const reviewBeatTriplet = (targets: Selection[]) => {
    try {
      const change = fitOneBeatTriplet(project, targets);
      if (!change.changed) {
        notify('这三个音已经均分一拍。');
        return true;
      }
      stopPlayback();
      setBeatTriplet({ source: project, targets, change });
      setDialog('beat-triplet');
      return true;
    } catch (error) {
      notify(cleanError(error), true);
      return false;
    }
  };
  const toggleNoteTie = (part: ScorePart, from: NoteEvent, to: NoteEvent): boolean => {
    const linked = from.tieTo === to.id;
    if (!linked && !canConnectTie(from, to)) {
      notify('延音线只能连接相邻的同音高音符。', true);
      return false;
    }
    if (!linked && noteConnections(part.notes, 'tieTo').some(({ to: end }) => end.id === to.id)) {
      notify('这个末音已有延音线，请先移除原连线。', true);
      return false;
    }
    updateProject(modifyNote(project, { partId: part.id, noteId: from.id }, { tieTo: linked ? undefined : to.id }));
    notify(`已${linked ? '移除' : '添加'}延音线。`);
    return true;
  };
  const pickLinkEndpoint = (tool: 'triplet' | 'beat-triplet' | 'slur' | 'tie', next: Selection) => {
    const nextPart = project.parts.find((item) => item.id === next.partId);
    const note = nextPart?.notes.find((item) => item.id === next.noteId);
    if (!note || (tool !== 'triplet' && note.midi === null)) {
      notify('请选择有音高的音符作为连接端点。', true);
      return;
    }
    if (!toolAnchor) {
      setToolAnchor(next);
      setSelection(next);
      setSelectedPartId(next.partId);
      setScoreFocus(undefined);
      return;
    }

    const anchor = nextPart?.notes.find((item) => item.id === toolAnchor.noteId);
    if (toolAnchor.partId !== next.partId || !nextPart || !anchor || !sameNoteLane(anchor, note)) {
      notify('请在同一谱表、同一记谱声部选择末音。', true);
      return;
    }
    if (anchor.start === note.start) {
      notify('请选择不同起拍的音符。', true);
      return;
    }

    const [first, last] = anchor.start < note.start ? [anchor, note] : [note, anchor];
    const firstSelection = { partId: next.partId, noteId: first.id };
    const lastSelection = { partId: next.partId, noteId: last.id };
    try {
      if (tool === 'triplet' || tool === 'beat-triplet') {
        const targets = attacksBetween(project, firstSelection, lastSelection);
        if (targets.length !== 3) {
          notify('三连音需要正好三个起音，请重新点选末音。', true);
          return;
        }
        if (tool === 'beat-triplet') {
          if (!reviewBeatTriplet(targets)) return;
          setPaperTool('select');
        } else applyRhythm(makeTuplet(project, targets), '三连音');
      } else {
        if (tool === 'tie' && !toggleNoteTie(nextPart, first, last)) return;
        if (tool === 'slur') {
          const linked = first.slurTo === last.id;
          updateProject(modifyNote(project, firstSelection, { slurTo: linked ? undefined : last.id }));
          notify(`已${linked ? '移除' : '添加'}圆滑线。`);
        }
      }
      setToolAnchor(undefined);
      if (toolAnchor.fromWheel) setPaperTool('select');
      setSelection(undefined);
    } catch (error) {
      notify(cleanError(error), true);
    }
  };
  const placeAt = (target: { partId: string; staffNumber: number; midi: number; beat: number }) => {
    if (switchingWorkspace.current) return;
    try {
      const result = placeNote(project, {
        ...target,
        midi: placeRest ? null : target.midi,
        duration: entryDuration,
        voice: entryVoice,
      });
      if (result.kind !== 'existing') updateProject(result.project);
      setRange(undefined);
      setSelection(result.selection);
      setSelectedPartId(result.selection.partId);
      const placedPart = result.project.parts.find((item) => item.id === target.partId)!;
      if (!placeRest) void engine.current?.audition(auditionPart(placedPart, backgroundTimbre), target.midi).catch(() => undefined);
      stopPlayback(target.beat);
      if (result.kind === 'replaced-rest') notify('已替换该位置的休止符。');
      else if (result.kind === 'chord') notify('与同一拍的音合成和弦（沿用其时值）。');
    } catch (error) {
      notify(cleanError(error), true);
    }
  };
  /** Bars the measure commands act on: the selected range, else the selected note's bar, else the playhead bar. */
  const targetBars = (): [number, number] =>
    range
      ? [range.startBar, range.endBar]
      : selectedNote
        ? [measureOfBeat(project, selectedNote.start), measureOfBeat(project, selectedNote.start)]
        : [currentBar, currentBar];
  const applyMeasures = (change: MeasureChange, message: string, focusBar: number) => {
    updateProject(change.project);
    setSelection(undefined);
    setRange(undefined);
    goToMeasure(Math.min(focusBar, change.project.measures));
    notify([message, ...change.warnings].join(' '), change.warnings.some((warning) => warning.includes('原音频')));
  };
  const insertBar = (bar: number, after: boolean) => {
    try {
      applyMeasures(insertMeasures(project, bar), `已在第 ${bar - (after ? 1 : 0)} 小节${after ? '后' : '前'}插入一个空小节。`, bar);
    } catch (error) {
      notify(cleanError(error), true);
    }
  };
  const insertBarAfter = (bar: number) => insertBar(bar + 1, true);
  const insertBars = (after: boolean) => {
    const [start, end] = targetBars();
    insertBar(after ? end + 1 : start, after);
  };
  const deleteBars = () => {
    const [start, end] = targetBars();
    try {
      applyMeasures(
        deleteMeasures(project, start, end),
        `已删除第 ${start}${end > start ? `–${end}` : ''} 小节（全部声部）。`,
        start,
      );
    } catch (error) {
      notify(cleanError(error), true);
    }
  };
  /** Bar a break applies to: start of the selected range, else the selected note's bar, else the playhead bar. */
  const breakBar = () =>
    range ? range.startBar : selectedNote ? measureOfBeat(project, selectedNote.start) : currentBar;
  const toggleBreak = (kind: 'system' | 'page') => {
    const bar = breakBar();
    try {
      const next = kind === 'system' ? toggleSystemBreak(project, bar) : togglePageBreak(project, bar);
      updateProject(next, true, false);
      const on = (kind === 'system' ? layoutOf(next).systemBreaks : layoutOf(next).pageBreaks).includes(bar);
      notify(`第 ${bar} 小节${on ? '起' : '不再强制'}${kind === 'system' ? '换行' : '换页'}。`);
    } catch (error) {
      notify(cleanError(error), true);
    }
  };
  const issues = useMemo(() => reviewIssues(project), [project]);
  const verticalAnchor = useRef<(Selection & { beat: number }) | undefined>(undefined);
  const applyDuration = (change: DurationChange) => {
    updateProject(change.project);
    const savedSelection = change.selection;
    if (savedSelection) {
      setSelection(savedSelection);
      setNoteWheel(target => target && { ...savedSelection, beat: target.beat });
    }
    if (change.overlaps)
      notify(`新时值覆盖了后面 ${change.overlaps} 个音符的起拍；后续音符未移动，已列入待校对。`, true);
  };
  const setPitch = (midi: number | null) => {
    if (!selection) return;
    try {
      if (selection.writtenRest) {
        applyDuration(setNoteEntryValue(project, selection, selection.writtenRest.duration, midi === null, midi ?? undefined));
        return;
      }
      updateProject(setNotePitch(project, selection, midi));
      if (midi !== null)
        void engine.current?.audition(auditionPart(part, backgroundTimbre), midi).catch((error) => notify(cleanError(error), true));
    } catch (error) {
      notify(cleanError(error), true);
    }
  };
  const applySelectedAccidental = (value: Accidental | 'key') => {
    if (!selection || !selectedNote || selectedNote.vocalDelivery || part.role === 'percussion') return;
    try {
      const next = setNoteAccidental(project, selection, value);
      updateProject(next);
      const pitch = next.parts.find(p => p.id === part.id)?.notes.find(n => n.id === selectedNote.id)?.midi;
      if (pitch != null) void engine.current?.audition(auditionPart(part, backgroundTimbre), pitch).catch(error => notify(cleanError(error), true));
    } catch (error) { notify(cleanError(error), true); }
  };
  const [issueFilter, setIssueFilter] = useState<ReviewKind>();
  const [visitedIssue, setVisitedIssue] = useState<ReviewIssue>();
  const activeIssueFilter = sourceRegionOpen ? issueFilter : undefined;
  const queue = useMemo(() => navigableIssues(issues, activeIssueFilter)
    .filter(issue => visiblePart === 'all' || !issue.partId || issue.partId === visiblePart), [issues, activeIssueFilter, visiblePart]);
  const reviewPosition = visitedIssue ? queue.findIndex(issue => sameIssue(issue, visitedIssue)) + 1 : 0;
  const visitIssue = (issue: ReviewIssue, fromInspector = false) => {
    dismissNoteWheel();
    setVisitedIssue(issue);
    setRange(undefined);
    setSpan(undefined);
    if (!fromInspector) setOpenPanel(undefined);
    if (issue.measure === undefined) {
      setScoreFocus(undefined);
      stopPlayback();
      setSourceRegionOpen(true);
      return;
    }
    const target = { measure: issue.measure, partId: issue.partId, noteId: issue.noteId, review: true };
    setBarDraft(undefined);
    setBrowsedBar(target.measure);
    setScoreFocus(target);
    if (issue.partId) {
      setSelectedPartId(issue.partId);
      if (visiblePart !== 'all') setVisiblePart(issue.partId);
    }
    const selected = issue.partId && issue.noteId ? { partId: issue.partId, noteId: issue.noteId } : undefined;
    setSelection(selected);
    const targetPart = project.parts.find(p => p.id === issue.partId);
    const note = selected && targetPart?.notes.find(n => n.id === selected.noteId);
    const voice = note && voiceNumber(note);
    if (voice) setEntryVoice(voice as 1 | 2 | 3 | 4);
    stopPlayback(issue.beat ?? (target.measure - 1) * barLength);
    const where = [`第 ${target.measure} 小节`, targetPart?.name, note?.vocalDelivery ? '念白' : note?.midi != null && pitchName(note.midi)].filter(Boolean);
    if (!fromInspector) notify(`${where.join(' · ')} · ${issue.message}`);
  };
  const goToIssue = (direction: 1 | -1) => {
    const start = readingBar === currentBar ? playingState.beat : (readingBar - 1) * barLength;
    const anchor = selectedNote && measureOfBeat(project, selectedNote.start) === readingBar ? selection : undefined;
    const issue = nextIssue(project, queue, anchor, start, direction, visitedIssue);
    if (!issue) {
      notify(activeIssueFilter ? '当前筛选下没有可定位的谱面问题。' : '当前谱面没有待校对项。');
      return;
    }
    visitIssue(issue);
  };
  const hasSourcePages = Boolean(project.source.pages?.length);
  const focusMeasure = selectedNote
    ? measureOfBeat(project, selectedNote.start)
    : (visitedIssue?.measure ?? currentBar);
  const focusPartIndex = project.parts.findIndex(
    (item) => item.id === (selection?.partId ?? visitedIssue?.partId ?? selectedPartId),
  );
  const jumpFromSource = (target: { measure: number; partId?: string; noteId?: string }) => {
    setVisitedIssue(undefined);
    const measureStart = (target.measure - 1) * barLength;
    const partId = target.partId && project.parts.some((item) => item.id === target.partId) ? target.partId : undefined;
    // Make sure the part is visible in the score before selecting into it.
    if (visiblePart !== 'all' && partId && visiblePart !== partId) setVisiblePart('all');
    const notes = partId ? project.parts.find((item) => item.id === partId)!.notes : [];
    const note =
      (target.noteId && notes.find((item) => item.id === target.noteId)) ||
      notes.find((item) => item.start >= measureStart - 1e-6 && item.start < measureStart + barLength - 1e-6);
    if (partId && note) selectNote({ partId, noteId: note.id }, note.start);
    else {
      setSelection(undefined);
      goToMeasure(target.measure);
    }
  };
  const stepLyric = (text: string, direction: 1 | -1) => {
    if (!selection) return;
    const step = commitLyric(project, selection, text, direction);
    if (step.project !== project) updateProject(step.project, true, false);
    if (step.next) selectNote(step.next);
  };
  const duplicateSelected = () => {
    if (!selectedNote) return;
    const result = insertNote(
      project,
      part.id,
      selectedNote.start + selectedNote.duration,
      selectedNote.duration,
      selectedNote.midi,
    );
    const newNote = result.project.parts
      .find((p) => p.id === part.id)!
      .notes.find((n) => n.id === result.selection.noteId)!;
    Object.assign(newNote, {
      lyric: selectedNote.lyric,
      vocalDelivery: selectedNote.vocalDelivery,
      dynamic: selectedNote.dynamic,
      articulation: selectedNote.articulation,
      ornament: selectedNote.ornament,
      fermata: selectedNote.fermata,
      writtenPitch: selectedNote.writtenPitch,
    });
    updateProject(result.project);
    setSelection(result.selection);
    stopPlayback(newNote.start);
  };
  const beginPlayback = async (
    startBeat = playingState.beat,
    mode = playbackMode,
    sourceUrl: string | null = stem?.url ?? null,
    score = playbackProject,
    rehearsal: {loop:boolean;loopStart:number;loopEnd:number;stopAt?:number} = { loop, loopStart: (loopStart - 1) * barLength, loopEnd: loopEnd * barLength },
  ) => {
    const player = engine.current;
    if (!player) return;
    const request = { startBeat };
    pendingPlayback.current = request;
    setAudioBusy(true);
    try {
      await player.play(score, {
        mode,
        startBeat,
        ...rehearsal,
        metronome: !listening && metronome,
        countIn: !listening && countIn,
        sourceUrl: mode === 'source' ? (sourceUrl ?? undefined) : undefined,
      });
      // The score's gain nodes are rebuilt after sample decoding.
      if (mode === 'score' && pendingPlayback.current === request) player.updateMixer(playbackMixer.current);
    } catch (error) {
      if (pendingPlayback.current === request) notify(cleanError(error), true);
    } finally {
      if (pendingPlayback.current === request) clearPlaybackRequest();
    }
  };
  const togglePlay = (shouldPlay = !playingState.playing && !pendingPlayback.current) => {
    if (!shouldPlay) stopPlayback();
    else if (!pendingPlayback.current) {
      setScoreFocus(undefined);
      setVisitedIssue(undefined);
      void beginPlayback();
    }
  };
  const revealBar = (bar: number, highlight = false) => {
    const measure = Math.max(1, Math.min(project.measures, Math.round(bar)));
    setBarDraft(undefined);
    setBrowsedBar(measure);
    setScoreFocus({ measure, highlight });
    setVisitedIssue(undefined);
    return measure;
  };
  const seekBeat = (beat: number) => {
    const next = Math.max(
      0,
      Math.min((playbackMode === 'source' ? sourceBeatLength(project) : totalBeats) - 0.001, beat),
    );
    revealBar(measureOfBeat(project, next));
    if (playingState.playing || pendingPlayback.current) void beginPlayback(next);
    else stopPlayback(next);
  };
  const goToMeasure = (bar: number, highlight = false) => {
    const target = revealBar(bar, highlight);
    const beat = (target - 1) * barLength;
    if (
      (playingState.playing || pendingPlayback.current) &&
      (!loop || (target >= loopStart && target <= loopEnd)) &&
      (playbackMode === 'score' || beat < sourceBeatLength(project))
    ) void beginPlayback(beat);
    else stopPlayback(beat);
  };
  const browseToMeasure = (bar: number, highlight = false) => {
    if (!followPlayback && (playingState.playing || pendingPlayback.current)) revealBar(bar, highlight);
    else goToMeasure(bar, highlight);
  };
  const toggleFollowPlayback = () => {
    if (followPlayback) setBrowsedBar(currentBar);
    else revealBar(currentBar);
    setFollowPlayback(!followPlayback);
    localStorage.setItem('coro.follow-playback', followPlayback ? 'off' : 'on');
  };
  const seekSource = (fraction: number) => {
    const next =
      (Math.max(0, fraction * sourceLength - (project.originalAudio?.offsetSeconds ?? 0)) * sourceTempo) / 60;
    setPlaybackMode('source');
    setStem(undefined);
    // React has not committed setStem yet; explicitly seek the original recording.
    if (playingState.playing || pendingPlayback.current) void beginPlayback(next, 'source', null);
    else stopPlayback(next);
  };
  const setTempo = (tempo: number) => {
    if (!Number.isFinite(tempo) || tempo < 30 || tempo > 240 || tempo === project.tempo) return;
    try {
      engine.current?.retime(tempo);
      const originalAudio = project.originalAudio;
      updateProject({ ...project, tempo, originalAudio: originalAudio && { ...originalAudio, tempo: originalAudio.tempo ?? project.tempo },
        updatedAt: new Date().toISOString() }, true, Boolean(pendingPlayback.current));
    } catch (error) { notify(cleanError(error), true); return false; }
  };
  const changeWorkspaceMode = (mode: 'workbench' | 'practice') => {
    if (mode === tab) return;
    cancelSymbolTool();
    setPaletteOpen(false);
    if (mode === 'practice') {
      setPracticePartId(visiblePart);
      if (playbackMode === 'source') changePlaybackMode('score');
      setSelection(undefined);
      closeNoteEntry();
    } else {
      setVisiblePart(practicePartId);
      if (practicePartId !== 'all') setSelectedPartId(practicePartId);
      setPracticeListen(undefined);
    }
    setTab(mode);
    if (followPlayback) revealBar(currentBar);
    setOpenPanel(mode === 'practice' && window.innerWidth > 950 ? 'parts' : undefined);
  };
  useEffect(() => {
    if (!paletteOpen) return;
    palette.current?.querySelector<HTMLButtonElement>('.desk-palette-switch [aria-pressed="true"]')?.focus({ preventScroll: true });
    const dismiss = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && !target.closest('.entry-modes') &&
          !palette.current?.contains(target) && !paletteButton.current?.contains(target)) {
        setPaletteOpen(false);
      }
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [paletteOpen]);
  const dismissPalette = useCallback(() => {
    if (palette.current?.contains(document.activeElement) && paletteButton.current?.getClientRects().length) {
      paletteButton.current.focus({ preventScroll: true });
    }
    setPaletteOpen(false);
  }, []);
  const closeNoteEntry = useCallback((returnFocus = false) => {
    setEntryMode('closed');
    setPaperTool('select');
    setToolAnchor(undefined);
    if (returnFocus || entryControls.current?.contains(document.activeElement)) {
      entryToggle.current?.focus({ preventScroll: true });
    }
  }, []);
  const chooseSymbolTool = useCallback((tool: SymbolTool) => {
    closeNoteEntry();
    setSymbolAnchor(undefined);
    setActiveSymbolTool(current => current?.id === tool.id ? undefined : tool);
    dismissPalette();
  }, [closeNoteEntry, dismissPalette]);
  const placeDeskSymbol = (target: SymbolTarget) => {
    const tool = activeSymbolTool;
    if (!tool) return;
    const at = { ...target };
    const owner = project.parts.find(p => p.id === at.partId);
    if (!owner) return;
    if (tool.id === 'lyrics' && !at.noteId) { notify('请点击要填词的音符。'); return; }
    if (tool.group === 'text' || tool.group === 'time-signatures' || tool.id === 'fretboard-custom') {
      const initial = tool.id === 'lyrics' ? owner.notes.find(n => n.id === at.noteId)?.lyric
        : owner.symbols?.find(m => m.tool === tool.id && m.staff === at.staffNumber && Math.abs(m.beat - at.beat) < 1e-5)?.text;
      setSymbolDialog({ tool, at, initial: initial ?? '' }); return;
    }
    if (isSpanSymbol(tool)) {
      if (!symbolAnchor) { setSymbolAnchor(at); return; }
      if (at.partId !== symbolAnchor.partId || at.staffNumber !== symbolAnchor.staffNumber || at.beat <= symbolAnchor.beat) {
        notify('请选择同一谱表上较晚的结束拍。'); return;
      }
    }
    try {
      const start = symbolAnchor ?? at;
      updateProject(placeStaffSymbol(project, tool, start, symbolAnchor ? { endBeat: at.beat } : {}));
      setSymbolAnchor(undefined);
    } catch (cause) { notify((cause as Error).message, true); }
  };
  const changeEntryMode = (mode: EntryMode) => {
    if (mode === 'closed') {
      closeNoteEntry(true);
      return;
    }
    cancelSymbolTool();
    setPaperTool('select');
    setToolAnchor(undefined);
    if (mode === 'step') setPlaceRest(false);
    setEntryMode(mode);
    if (entryControls.current?.contains(document.activeElement)) {
      entryToggle.current?.focus({ preventScroll: true });
    }
  };
  const choosePaperTool = (tool: PaperTool) => {
    dismissPalette();
    cancelSymbolTool();
    closeNoteEntry();
    if (tool === 'tie' && paperTool === 'select' && !placing && !stepEntry && selectedNote && !range) {
      const linked = part.notes.find(note => note.id === selectedNote.tieTo);
      const adjacent = linked ?? part.notes.find(note => canConnectTie(selectedNote, note));
      if (adjacent) {
        try {
          toggleNoteTie(part, selectedNote, adjacent);
        } catch (error) {
          notify(cleanError(error), true);
        }
        return;
      }
    }
    setPaperTool(paperTool === tool ? 'select' : tool);
    if (tool !== 'select') {
      setRange(undefined);
      setSpan(undefined);
    }
  };
  const selectedDurationTarget = tab === 'workbench' && paperTool === 'select' && !placing && !stepEntry &&
    !activeSymbolTool && !range && !span && selectedEntryNote ? selection : undefined;
  const entryPreviewView = `${active}|${visiblePart}|${measureRange?.start}|${measureRange?.end}|${zoom}`;
  const canPreviewEntry = selectedDurationTarget && !playingState.playing && !workspaceSwitching &&
    !printing && !dialog && !chordInline && !symbolDialog && !inspectedSymbol;
  // Attaching the background recording replaces the project object while the
  // pointer is still over a duration. Keep the preview until the score changes.
  const activeEntryPreview = canPreviewEntry && entryPreview?.project.id === project.id &&
    entryPreview.project.parts === project.parts && entryPreview.project.updatedAt === project.updatedAt &&
    entryPreview.selection === selectedDurationTarget && entryPreview.view === entryPreviewView ? entryPreview : undefined;
  const previewDuration = (duration: number, rest: boolean) => {
    if (canPreviewEntry) setEntryPreview({ project, selection: selectedDurationTarget, view: entryPreviewView, duration, rest });
  };
  const clearEntryPreview = () => setEntryPreview(undefined);
  useEffect(() => {
    if (entryPreview && !activeEntryPreview) setEntryPreview(undefined);
  }, [entryPreview, activeEntryPreview]);
  const commitSelectedDuration = (duration: number, rest: boolean) => {
    if (!selectedDurationTarget) return false;
    clearEntryPreview();
    try {
      applyDuration(setNoteEntryValue(project, selectedDurationTarget, duration, rest));
    } catch (error) {
      notify(cleanError(error), true);
    }
    return true;
  };
  const toggleSelectedRest = () => {
    if (selectedEntryNote) commitSelectedDuration(selectedEntryNote.duration, selectedEntryNote.midi !== null);
  };
  const chooseDuration = (duration: number, rest: boolean) => {
    dismissPalette();
    if (commitSelectedDuration(duration, rest)) return;
    setEntryDuration(duration);
    if (stepEntry) {
      if (rest) addNote(null, duration);
    } else {
      setPlaceRest(rest);
      changeEntryMode('placing');
    }
  };
  const openInspector = (mode: 'note' | 'check' = 'note') => {
    setTab('workbench');
    setInspectorTab(mode);
    setOpenPanel('inspector');
  };
  const startWheelLink = (tool: 'slur' | 'tie') => {
    if (!selection) return;
    closeNoteEntry();
    dismissNoteWheel();
    setPaperTool(tool);
    setToolAnchor({ ...selection, fromWheel: true });
    scoreScroll.current?.focus({ preventScroll: true });
    notify(tool === 'tie' ? '点前后相邻的同音，连接或取消延音线。' : '点同声部前面或后面的音符，连接或取消圆滑线。');
  };
  const setRehearsalRange = (start: number, end: number, enable = false) => {
    stopPlayback();
    setLoopStart(Math.max(1, Math.min(project.measures, start)));
    setLoopEnd(Math.max(start, Math.min(project.measures, end)));
    if (enable) {
      setLoop(true);
      stopPlayback((start - 1) * barLength);
    }
  };
  const changePlaybackMode = (mode: PlaybackMode, nextStem?: { url: string; name: string }) => {
    if (mode === playbackMode && nextStem?.url === stem?.url) return;
    if (mode === 'source' && !nextStem && !availableOriginal) return;
    setPlaybackMode(mode);
    setStem(nextStem);
    const pending = pendingPlayback.current;
    if (playingState.playing || pending)
      void beginPlayback(pending?.startBeat ?? playingState.beat, mode, nextStem?.url ?? null);
  };
  const addPart = () => {
    if (project.parts.length >= 16) {
      notify('MVP 最多支持 16 个声部。', true);
      return;
    }
    const id = editId();
    const newPart: ScorePart = {
      id,
      name: `新声部 ${project.parts.length + 1}`,
      shortName: `V${project.parts.length + 1}`,
      instrument: active === 'arrangement' ? 'choir_aahs' : 'acoustic_grand_piano',
      program: active === 'arrangement' ? 52 : 0,
      role: 'harmony',
      clef: 'treble',
      color: '#6b8068',
      notes: [],
      muted: false,
      solo: false,
      volume: 0.72,
    };
    updateProject({ ...project, parts: [...project.parts, newPart] });
    setSelectedPartId(id);
    setSelection(undefined);
    setVisiblePart('all');
  };
  const downloadOriginal = async () => {
    if (!project.originalAudio?.url) return;
    try {
      downloadFile(await readOriginalFile(project.originalAudio), project.originalAudio.name);
    } catch (error) {
      notify(cleanError(error), true);
    }
  };
  const editChord = (index: number) => {
    setChordEdit(index);
    setChordDraft(project.chords[index].symbol);
  };
  const applyChord = () => {
    if (chordEdit === undefined) return;
    try {
      const result = setChordAt(project, project.chords[chordEdit].start, chordDraft);
      updateProject(result.project);
      setChordEdit(undefined);
      notify('和弦已修改；生成新编配时会采用此和声，已有音符不自动改变。');
    } catch (error) {
      notify(cleanError(error), true);
    }
  };
  const chordLabelBox = (beat: number) => {
    const label = document.querySelector<SVGElement>(`[data-chord-beat="${beat}"]`);
    const surface = document.querySelector('.notation-surface')?.getBoundingClientRect();
    const r = label?.getBoundingClientRect();
    return label && surface && r ? { x: r.left - surface.left, y: r.top - surface.top } : undefined;
  };
  const openChordInline = (beat: number, box: { x: number; y: number }) => {
    setChordInline({ beat, x: box.x, y: box.y });
    setChordInlineDraft(project.chords.find((chord) => Math.abs(chord.start - beat) < 1e-6)?.symbol ?? '');
  };
  /** Commit the inline field; Tab / ⇧Tab move to the next / previous chord change (or one beat on). */
  const commitChordInline = (move?: 1 | -1) => {
    if (!chordInline) return;
    let next = project;
    try {
      const result = setChordAt(project, chordInline.beat, chordInlineDraft);
      if (result.project !== project) {
        updateProject(result.project, true, false);
        next = result.project;
      }
    } catch (error) {
      notify(cleanError(error), true);
      return;
    }
    if (!move) {
      setChordInline(undefined);
      return;
    }
    const starts = [...new Set(next.chords.map((chord) => chord.start))].sort((a, b) => a - b);
    const target =
      move > 0
        ? starts.find((start) => start > chordInline.beat + 1e-6)
        : [...starts].reverse().find((start) => start < chordInline.beat - 1e-6);
    const beat = target ?? Math.max(0, chordInline.beat + move);
    setChordInline({ ...chordInline, beat, x: chordInline.x + move * 60 });
    setChordInlineDraft(next.chords.find((chord) => Math.abs(chord.start - beat) < 1e-6)?.symbol ?? '');
    // After re-engraving, snap the field onto the label of that chord if it is drawn.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const box = chordLabelBox(beat);
        if (box) setChordInline({ beat, ...box });
      }),
    );
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (listening) return;
      const target = event.target as HTMLElement;
      if (
        switchingWorkspace.current ||
        target.closest('dialog[open], [role=combobox], [role=slider], [role=switch], [role=radiogroup], [role=listbox], .queue-detail, .swipe-toast') ||
        target.isContentEditable ||
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) ||
        dialog ||
        symbolDialog || inspectedSymbol ||
        chordEdit !== undefined ||
        chordInline !== undefined
      )
        return;
      const command = event.metaKey || event.ctrlKey;
      if (command && event.key.toLowerCase() === 'o') {
        event.preventDefault();
        setDialog('import');
        return;
      }
      if (command && tab === 'workbench' && ['c', 'x', 'v', 'a'].includes(event.key.toLowerCase())) {
        const key = event.key.toLowerCase();
        if (key === 'a') {
          event.preventDefault();
          setSelection(undefined);
          setRange({
            partIds: project.parts.filter((item) => !visibleIds || visibleIds.includes(item.id)).map((item) => item.id),
            startBar: 1,
            endBar: project.measures,
          });
          return;
        }
        if ((key === 'c' || key === 'x') && range) {
          event.preventDefault();
          copySelection(key === 'x');
          return;
        }
        if (key === 'v' && (clipboard.current || range || selection)) {
          event.preventDefault();
          pasteSelection(event.shiftKey ? 'insert' : 'overwrite');
          return;
        }
      }
      if (noteWheelVisible && event.altKey && !command && !event.shiftKey && /^Digit[1-7]$/.test(event.code) &&
          noteWheelRef.current?.openCategory(Number(event.code.slice(5)))) {
        event.preventDefault();
        return;
      }
      if (event.altKey && !command && tab === 'workbench' && /^Digit[1-4]$/.test(event.code)) {
        event.preventDefault();
        applyVoice(Number(event.code.slice(5)) as 1 | 2 | 3 | 4);
        return;
      }
      if (command && tab === 'workbench' && event.code === 'KeyB') {
        // Crescendo uses ⌘B to append a measure; Coro inserts after the target bar (⇧ = before).
        event.preventDefault();
        insertBars(!event.shiftKey);
        return;
      }
      if (command && tab === 'workbench' && (event.key === 'Backspace' || event.key === 'Delete')) {
        event.preventDefault();
        deleteBars();
        return;
      }
      if (event.altKey && !command && tab === 'workbench' && event.key === 'Enter') {
        event.preventDefault();
        toggleBreak(event.shiftKey ? 'page' : 'system');
        return;
      }
      if (command && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (tab === 'practice') return;
        event.shiftKey ? redo() : undo();
        return;
      }
      if (command && event.key.toLowerCase() === 's') {
        event.preventDefault();
        downloadFile(
          serializeProject(project),
          `${project.title.replace(/[\\/]/g, '-')}.coro.json`,
          'application/json',
        );
        return;
      }
      if (event.code === 'Space') {
        if (target.closest('button, a[href], summary')) return;
        event.preventDefault();
        if (!event.repeat) togglePlay();
        return;
      }
      if (event.key === '?') {
        event.preventDefault();
        setDialog('help');
        return;
      }
      if (event.key === 'Enter' && !command && !event.altKey && !event.shiftKey && canOpenNoteWheel && !activeEntryPreview &&
          selectedEntryNote && selection && !range && !span && !target.closest('button, a[href], summary')) {
        event.preventDefault();
        if (!event.repeat) {
          const cursor = playingState.beat;
          const beat = noteWheel?.beat ?? (cursor >= selectedEntryNote.start && cursor < selectedEntryNote.start + selectedEntryNote.duration
            ? cursor : selectedEntryNote.start);
          setNoteWheel({ ...selection, beat, focusControls: true });
        }
        return;
      }
      if (event.key === 'Escape') {
        if (activeEntryPreview) {
          event.preventDefault();
          clearEntryPreview();
          return;
        }
        if (noteWheelVisible) {
          event.preventDefault();
          if (noteWheelRef.current?.back()) return;
          dismissNoteWheel();
          if (target.closest('.score-note-wheel')) scoreScroll.current?.focus({ preventScroll: true });
          return;
        }
        if (activeSymbolTool) { cancelSymbolTool(); return; }
        if (paletteOpen && paletteButton.current?.getClientRects().length) {
          event.preventDefault();
          closeNoteEntry();
          setPaletteOpen(false);
          paletteButton.current.focus({ preventScroll: true });
          return;
        }
        if (entryToolsOpen || paperTool !== 'select') {
          closeNoteEntry();
          return;
        }
        setSelection(undefined);
        setRange(undefined);
        setSpan(undefined);
        stopPlayback();
        return;
      }
      if (tab === 'practice') {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault();
          seekBeat(playingState.beat + (event.key === 'ArrowRight' ? 1 : -1) * barLength);
        }
        return;
      }
      if (!command && !event.altKey && !event.shiftKey && !stepEntry &&
          (event.code === 'KeyS' || (event.code === 'KeyB' && !selectedEntryNote))) {
        event.preventDefault();
        if (!event.repeat) choosePaperTool(event.code === 'KeyS' ? 'slur' : 'barline');
        return;
      }
      if (!command && !event.altKey && !selection && !stepEntry && (event.code === 'KeyL' || event.code === 'KeyT')) {
        const tool = lookupSymbol(event.code === 'KeyL' ? 'lyrics' : 'text');
        if (tool) { event.preventDefault(); chooseSymbolTool(tool); return; }
      }
      if (event.code === 'KeyK' && !command && tab === 'workbench' && selectedNote) {
        // K: chord symbol above the selected note (edit the change that starts there).
        event.preventDefault();
        const surface = document.querySelector('.notation-surface')?.getBoundingClientRect();
        const glyph = document.querySelector<SVGElement>('.notation .selected-note')?.getBoundingClientRect();
        const box = chordLabelBox(selectedNote.start) ?? (surface && glyph ? { x: glyph.left - surface.left, y: glyph.top - surface.top - 46 } : undefined);
        if (box) openChordInline(selectedNote.start, box);
        return;
      }
      if (event.code === 'KeyP' && !command && !event.altKey) {
        event.preventDefault();
        if (event.repeat) return;
        if (event.shiftKey) {
          changeEntryMode('placing');
          setPlaceRest((value) => !value);
        } else if (placing) closeNoteEntry();
        else changeEntryMode('placing');
        return;
      }
      if (event.key.toLowerCase() === 'n' && !command && !event.altKey) {
        event.preventDefault();
        if (event.repeat) return;
        if (stepEntry) closeNoteEntry();
        else changeEntryMode('step');
        return;
      }
      if (event.key.toLowerCase() === 'o' && !command && hasSourcePages) {
        event.preventDefault();
        setSourceRegionOpen((value) => !value);
        return;
      }
      if (event.key === ']' || event.key === '[') {
        event.preventDefault();
        goToIssue(event.key === ']' ? 1 : -1);
        return;
      }
      if (event.key.toLowerCase() === 'l' && !command && selectedNote) {
        // Lyric entry: focus the field; Space/Tab/- advance there.
        event.preventDefault();
        dismissNoteWheel();
        openInspector('note');
        requestAnimationFrame(() =>
          document.querySelector<HTMLInputElement>('input[aria-label="音符歌词"]')?.focus(),
        );
        return;
      }
      // Both input and in-place correction use the same note/rest value as the palette.
      const digit = /^Digit([1-7])$/.exec(event.code)?.[1] ??
        (event.code.startsWith('Numpad') && /^[1-7]$/.test(event.key) ? event.key : undefined);
      if (digit && !command && !event.altKey && !event.isComposing) {
        event.preventDefault();
        if (!event.repeat && (!range && !span || placing || stepEntry)) {
          chooseDuration(DURATION_KEYS[digit], event.shiftKey);
        }
        return;
      }
      if (event.key === '.' && selection && !command) {
        event.preventDefault();
        applyDuration(toggleDot(project, selection));
        return;
      }
      if (spanTargets && !command && event.code === 'KeyT') {
        event.preventDefault();
        tupletAction(event.altKey ? 'remove' : { actual: 3, normal: 2 });
        return;
      }
      if (spanTargets && !command && event.altKey && event.code === 'KeyR') {
        event.preventDefault();
        tupletAction('reflow');
        return;
      }
      if (event.altKey && !command && selection && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        // ⌥←→ grows the note span by one attack in the same lane.
        event.preventDefault();
        const from = span?.last ?? selection;
        const target = neighbourNote(project, from, event.key === 'ArrowRight' ? 1 : -1);
        if (target) setSpan({ anchor: span?.anchor ?? selection, last: target });
        return;
      }
      if (event.key.toLowerCase() === 't' && selection && !command) {
        event.preventDefault();
        applyDuration(toggleTriplet(project, selection));
        return;
      }
      if (event.key.toLowerCase() === 'r' && !command) {
        event.preventDefault();
        if (selection) toggleSelectedRest();
        else addNote(null);
        return;
      }
      const accidental: Accidental | undefined =
        event.key === '=' || event.key === '+'
          ? 'sharp'
          : event.key === '-'
            ? 'flat'
            : event.key === '0'
              ? 'natural'
              : undefined;
      if (accidental && selectedNote && selectedNote.midi !== null && !command) {
        event.preventDefault();
        applySelectedAccidental(accidental);
        return;
      }
      if ((event.key === 'Backspace' || event.key === 'Delete') && range) {
        event.preventDefault();
        deleteSelection();
        return;
      }
      if (event.shiftKey && !command && (event.key === 'ArrowLeft' || event.key === 'ArrowRight') && (range || selection)) {
        // ⇧←→ grows or shrinks the bar range from the anchor note's bar.
        event.preventDefault();
        const base =
          range ??
          (selectedNote && selection
            ? { partIds: [selection.partId], startBar: measureOfBeat(project, selectedNote.start), endBar: measureOfBeat(project, selectedNote.start) }
            : undefined);
        if (base) setRange(extendRange(project, base, event.key === 'ArrowRight' ? 1 : -1));
        return;
      }
      if ((event.key === 'Backspace' || event.key === 'Delete') && selection) {
        event.preventDefault();
        removeNote();
        return;
      }
      if (selection && command && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        event.preventDefault();
        // Keep the original beat while moving vertically, so ⌘↓ ⌘↑ is a round trip.
        const anchor =
          verticalAnchor.current?.partId === selection.partId && verticalAnchor.current.noteId === selection.noteId
            ? verticalAnchor.current.beat
            : selectedNote?.start;
        const target = crossPartNote(project, selection, event.key === 'ArrowUp' ? -1 : 1, visibleIds, anchor);
        if (target) {
          selectNote(target, anchor);
          verticalAnchor.current = { ...target, beat: anchor ?? 0 };
        }
        return;
      }
      if (selectedNote && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        event.preventDefault();
        if (selectedNote.midi === null || selectedNote.vocalDelivery) return;
        const direction = event.key === 'ArrowUp' ? 1 : -1;
        // ↑↓ move one staff position in the key (the usual OMR line/space misread);
        // ⌥ is chromatic, ⇧ an octave.
        setPitch(
          event.shiftKey
            ? selectedNote.midi + direction * 12
            : event.altKey
              ? selectedNote.midi + direction
              : diatonicStep(selectedNote.midi, project.key, direction),
        );
        return;
      }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        if (selection) {
          const note = neighbourNote(project, selection, event.key === 'ArrowRight' ? 1 : -1);
          if (note) selectNote(note);
        } else seekBeat(playingState.beat + (event.key === 'ArrowRight' ? 1 : -1) * barLength);
        return;
      }
      if (/^[a-g]$/i.test(event.key) && !command && !event.altKey && (stepEntry || selectedEntryNote)) {
        event.preventDefault();
        const reference = selectedNote?.midi ??
          ((selection?.writtenRest?.clef ?? part.clef) === 'bass' ? 48 : selection?.writtenRest ? 66 : 64);
        const midi = letterPitch(event.key, project.key, reference);
        if (stepEntry) addNote(midi);
        else setPitch(midi);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (listening) return (
    <ListeningReview
      key={project.id}
      project={project}
      parts={playbackProject.parts}
      source={source}
      pack={reviewPack}
      state={playingState}
      busy={audioBusy}
      error={toast?.error ? toast.text : undefined}
      position={timestamp => engine.current?.positionAt(timestamp) ?? playingState.beat}
      onPlay={(beat, clip) => {
        const score = { ...playbackProject, parts: playbackMixer.current };
        void beginPlayback(beat, 'score', null, score, {
          loop: !!clip?.loop, loopStart: clip?.from ?? 0, loopEnd: clip?.to ?? totalBeats,
          stopAt: clip && !clip.loop ? clip.to : undefined,
        });
      }}
      onStop={stopPlayback}
      onMix={parts => {
        playbackMixer.current = parts;
        engine.current?.updateMixer(parts);
      }}
      onExit={() => {
        stopPlayback(engine.current?.positionAt());
        playbackMixer.current = playbackProject.parts;
        engine.current?.updateMixer(playbackProject.parts);
        revealBar(currentBar);
        setListening(false);
        const url = new URL(location.href);
        for (const param of ['review','at','origin','through']) url.searchParams.delete(param);
        window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
      }}
    />
  );

  return (
    <div
      data-workspace-mode={tab}
      className={`app-shell ${tab === 'practice' ? 'practice-mode' : ''} ${openPanel ? `show-${openPanel}` : ''} ${partsOpen ? '' : 'parts-collapsed'} ${inspectorOpen ? '' : 'inspector-collapsed'}`}
    >
      <a className="skip-link" href="#score-workspace">
        跳到乐谱
      </a>
      <header className="app-header">
        <button className="brand" onClick={() => setDialog('library')} aria-label="Coro 合声，打开工程库">
          <span className="brand-mark" aria-hidden="true">C</span>
          <span className="brand-word">
            coro<span className="brand-chinese">合声</span>
          </span>
        </button>
        <div className="header-project">
          <button className="project-title" title="编辑工程信息" onClick={() => setDialog('project')}>
            <h1>{source.title.split(' / ')[0]}</h1>
            <CaretDown size={13} />
          </button>
          <span>
            {project.key} {project.key.endsWith('m') ? '小调' : '大调'}
            <i />
            {project.timeSignature.join('/')}
            <i />
            {project.measures} 小节
          </span>
          {audition && (
            <p className="audition-identity" title={`${auditionStatus} · ${auditionLabel}`}>
              <strong>{auditionStatus}</strong>{auditionLabel}
            </p>
          )}
        </div>
        <div className="header-right">
          {active === 'arrangement' && tab === 'workbench' && (
            <button className="header-import listening-open" aria-label="看谱听评" title="看谱听评 · 按声部标记" onClick={() => {
              if (playbackMode !== 'score' || loop || pendingPlayback.current || metronome || countIn) stopPlayback();
              setPlaybackMode('score');
              setStem(undefined);
              setOpenPanel(undefined);
              setListening(true);
            }}><Headphones size={17} /><span>听评</span></button>
          )}
          {audition ? (
            <button className="header-import" aria-label="回到工程" title="回到工程" onClick={exitAudition}>
              <ArrowLeft size={17} /><span>回到工程</span>
            </button>
          ) : (
            <button className="header-import" aria-label="导入乐谱或音频" title="导入乐谱或音频" onClick={() => setDialog('import')}>
              <UploadSimple size={17} /><span>导入</span>
            </button>
          )}
          {!audition && saved === 'error' && <button className="save-error" onClick={() => {
            setExportFromLibrary(true);
            setDialog('export');
          }}><WarningCircle size={15} />保存失败，备份工程</button>}
          {!audition && saved !== 'error' && <span className="save-status">
            {workspaceSwitching ? (
              <CircleNotch className="spin" size={14} />
            ) : saved === 'saved' ? (
              <CheckCircle size={14} />
            ) : saved === 'saving' ? (
              <CircleNotch className="spin" size={14} />
            ) : (
              <WarningCircle size={14} />
            )}
            {workspaceSwitching ? '切换乐谱中' : saved === 'saved' ? '已保存' : '保存中'}
          </span>}
          <button
            className="icon-button help-button"
            title="帮助与快捷键 (?)"
            aria-label="帮助与快捷键"
            onClick={() => setDialog('help')}
          >
            <Keyboard size={20} />
          </button>
          <button className="primary-button compact" onClick={() => { setExportFromLibrary(false); setDialog('export'); }}>
            <ArrowDown size={16} />
            导出
          </button>
        </div>
      </header>

      <button className="desk-corner parts-corner" aria-controls="parts-panel" aria-expanded={partsOpen}
        aria-label={partsOpen ? '收起声部面板' : '显示声部面板'}
        onClick={() => setOpenPanel(partsOpen ? undefined : 'parts')}>
        <List size={18} />声部
      </button>
      {tab === 'workbench' && (
        <button className="desk-corner inspector-corner" aria-controls="score-inspector" aria-expanded={inspectorOpen}
          aria-label={inspectorOpen ? '收起编辑面板' : '显示编辑面板'}
          onClick={() => setOpenPanel(inspectorOpen ? undefined : 'inspector')}>
          <SlidersHorizontal size={18} />属性
        </button>
      )}
      <aside id="parts-panel" className="parts-sidebar" aria-label={tab === 'practice' ? '排练面板' : '编配面板'}>
        <div className="workspace-heading">
          <button onClick={() => setDialog('library')}>
            <FolderOpen size={17} />
            工程库
          </button>
          <button
            className="icon-button"
            aria-label="新建空白乐谱"
            title="新建空白乐谱"
            disabled={workspaceSwitching}
            onClick={() => importProject(createBlankProject())}
          >
            <FilePlus size={17} />
          </button>
          <button
            className="icon-button mobile-close"
            aria-label="关闭声部面板"
            onClick={() => setOpenPanel(undefined)}
          >
            <X size={18} />
          </button>
        </div>
        {tab === 'practice' ? (
          <PracticePanel
            project={project}
            focusPartId={practicePartId}
            loop={loop}
            loopStart={loopStart}
            loopEnd={loopEnd}
            onFocus={(id) => {
              setPracticePartId(id);
              if (window.innerWidth <= 950) setOpenPanel(undefined);
            }}
            onSolo={(id) => {
              setPracticeListen(undefined);
              const target = project.parts.find((item) => item.id === id)!;
              updateProject(changePart(project, id, { solo: !target.solo }), false, false);
            }}
            onSection={(start, end) => setRehearsalRange(start, end, true)}
            onWhole={() => {
              stopPlayback();
              setLoop(false);
            }}
          />
        ) : (
          <EnsemblePanel
            project={project}
            selectedPartId={part.id}
            visiblePartId={visiblePart}
            sourceMode={playbackMode === 'source'}
            onSelect={(id) => {
              setSelectedPartId(id);
              setSelection(undefined);
              openInspector('note');
            }}
            onLevel={(id, volume) => {
              const mix = playbackMixer.current.map(item => item.id === id ? { ...item, volume } : item);
              playbackMixer.current = mix;
              engine.current?.updateMixer(mix);
            }}
            onMix={(id, patch) => updateProject(changePart(project, id, patch), false, false)}
            onView={(id) => {
              setVisiblePart(visiblePart === id ? 'all' : id);
              setSelectedPartId(id);
              setSelection(undefined);
            }}
            onAdd={addPart}
          />
        )}
      </aside>

      <main
        className="workbench"
        id="score-workspace"
        tabIndex={-1}
        aria-label={tab === 'practice' ? '排练阅谱' : '编配乐谱'}
        aria-busy={workspaceSwitching}
      >
        {!audition && dialog !== 'import' && localStorage.getItem(PENDING_ANALYSIS_KEY) && (
          <div className="pending-analysis-banner">
            <CircleNotch size={16} />
            <span>有待查看的本地识别任务，当前乐谱仍可编辑。</span>
            <button onClick={() => setDialog('import')}>
              查看进度 <ArrowRight size={14} />
            </button>
          </div>
        )}
        <div className="desk-navigation">
          <div className="document-bar">
            <DocumentTabs active={active} hasArrangement={Boolean(arrangement)} onSwitch={switchDocument} />
            <div className="document-tools">
              {tab === 'workbench' && active === 'source' && <OnsetPreview source={source} onBeforePlay={()=>stopPlayback()} />}
              {tab === 'workbench' && active === 'source' && canReviewLead &&
                <button className="text-button lead-phrase-open" type="button" onClick={() => { stopPlayback(); setDialog('lead-phrases'); }}>主旋律疑句</button>}
              {tab === 'workbench' && <div className="desk-reading-actions">
                <div className="score-review-tools">
                  {queue.length > 0 && <button
                    className="text-tool next-review-issue"
                    aria-label="下一处待校对"
                    aria-keyshortcuts="]"
                    title="定位到下一处音符或小节。按 ] 向后，按 [ 向前。"
                    onClick={() => goToIssue(1)}
                  >
                    下一处 <span className="issue-count">{reviewPosition ? `${reviewPosition}/` : ''}{queue.length}</span>
                  </button>}
                  <span className="tool-divider" />
                  <div className="tool-group zoom-tools">
                    <button
                      className="icon-button"
                      aria-label="缩小谱面"
                      disabled={zoom <= MIN_ZOOM}
                      onClick={() => changeZoom(-1)}
                    >
                      <Minus size={15} />
                    </button>
                    <button className="zoom-value" onClick={() => changeZoom(0)} title="恢复缩放">
                      {zoom}%
                    </button>
                    <button
                      className="icon-button"
                      aria-label="放大谱面"
                      disabled={zoom >= MAX_ZOOM}
                      onClick={() => changeZoom(1)}
                    >
                      <Plus size={15} />
                    </button>
                  </div>
                  <ScoreTools
                    showConfidence={showConfidence}
                    onConfidenceChange={setShowConfidence}
                    chordNavigation={project.chords.length ? {
                      open: chordNavOpen,
                      toggle: () => setChordNavOpen((value) => !value),
                    } : undefined}
                    onReview={() => openInspector('check')}
                    onRecognitionDetails={project.source.kind === 'audio' && project.source.analysis
                      ? () => setDialog('source-evidence')
                      : undefined}
                    source={hasSourcePages ? {
                      open: sourceRegionOpen,
                      toggle: () => setSourceRegionOpen((value) => !value),
                      details: () => setDialog('source-evidence'),
                    } : undefined}
                    onRepair={() => {
                      setRepairEntry('staff');
                      setDialog('repair');
                    }}
                    notationSuggestion={readableHint ? {
                      targetTempo: readableHint.targetTempo,
                      open: () => {
                        setRepairEntry('beat');
                        setDialog('repair');
                      },
                    } : undefined}
                    onEditXml={() => {
                      setXmlDraft(toMusicXml(project));
                      setXmlError('');
                      setDialog('source');
                    }}
                  />
                </div>
              </div>}
              {tab === 'workbench' && active === 'arrangement' && <details className="desk-versions">
                <summary aria-label="编配版本与试听">试听<span>与调整</span></summary>
                {active === 'arrangement' && arrangement?.arrangement && (
                  <ArrangementVersionBar source={source} current={arrangement} previous={comparison}
                    onKeep={()=>{
                      setArrangement({...arrangement,arrangement:{...arrangement.arrangement!,preferred:true}});
                      if (comparison?.arrangement?.preferred)
                        setComparison({...comparison,arrangement:{...comparison.arrangement,preferred:false}});
                      document.querySelector<HTMLDetailsElement>('.desk-versions')?.removeAttribute('open');
                      notify(`已选用 V${arrangement.arrangement?.revision ?? 1}，下次调整保留此版作对照。${audition?'请导出副本保存。':''}`);
                    }}
                    onAdjust={()=>{ stopPlayback(); setDialog('adjust-arrangement'); }}
                    onListen={()=>{
                      const clip = comparisonWindow(arrangement,comparison);
                      document.querySelector<HTMLDetailsElement>('.desk-versions')?.removeAttribute('open');
                      setPlaybackMode('score');
                      setStem(undefined);
                      revealBar(clip.first);
                      void beginPlayback((clip.first-1)*barLength,'score',null,playbackProject,
                        {loop:false,loopStart:0,loopEnd:clip.last*barLength,stopAt:clip.last*barLength});
                    }}
                    onEditLocks={() => openArrangement(true)}
                    onVariant={() => {
                      const options = arrangement.arrangement!.options;
                      void arrange({ ...options, variant: (options.variant ?? 0) + 1 }).catch(e=>notify(cleanError(e),true));
                    }}
                    onSwitch={() => {
                      if (!comparison) return;
                      const { beat, rehearsal } = alignDeskPosition(comparison);
                      stageFullScore(comparison);
                      setComparison(arrangement);
                      setArrangement(comparison);
                      history.current.arrangement = { past: [], future: [] };
                      setHistoryVersion(v => v + 1);
                      setSelection(undefined);
                      setStem(undefined);
                      setPlaybackMode('score');
                      if (!comparison.parts.some(p => p.id === selectedPartId)) setSelectedPartId(comparison.parts[0].id);
                      if (!comparison.parts.some(p => p.id === visiblePart)) setVisiblePart('all');
                      if (playingState.playing) void beginPlayback(beat, 'score', null, auditionProject(comparison, backgroundTimbre), rehearsal);
                    }} />
                )}
              </details>}

              {tab === 'workbench' && (!arrangement || active === 'arrangement') && (
                <button className="arrange-cta" onClick={() => openArrangement()}>
                  <Sparkle size={15} /><span>{arrangement ? '重新编配' : '生成阿卡贝拉'}</span>
                </button>
              )}
              <button className="document-practice" aria-label={tab === 'practice' ? '返回编辑' : '排练室'}
                onClick={() => changeWorkspaceMode(tab === 'practice' ? 'workbench' : 'practice')}>
                {tab === 'practice' ? <NotePencil size={16} /> : <Headphones size={16} />}
                <span>{tab === 'practice' ? '返回编辑' : '排练'}</span>
              </button>
            </div>
          </div>
          <div className="measure-rail" aria-label="小节导航">
            <div className="measure-pages">
              <button
                className="icon-button"
                aria-label="上一段小节"
                title="上一段小节"
                disabled={!measureRange || measureRange.start <= 1}
                onClick={() => measureRange && pageSize !== 'all' && browseToMeasure(measureRange.start - pageSize)}
              >
                <CaretLeft size={15} />
              </button>
              <span className="measure-range" aria-live="polite">
                {openingFullScore ? '展开全曲…' : measureRange
                  ? `${measureRange.start}–${measureRange.end} / ${project.measures}`
                  : `全曲 · ${project.measures} 小节`}
              </span>
              <button
                className="icon-button"
                aria-label="下一段小节"
                title="下一段小节"
                disabled={!measureRange || measureRange.end >= project.measures}
                onClick={() => measureRange && browseToMeasure(measureRange.end + 1)}
              >
                <CaretRight size={15} />
              </button>
            </div>
            <form className="measure-jump" onSubmit={(event) => {
              event.preventDefault();
              const target = Number(barDraft ?? readingBar);
              if (Number.isFinite(target)) browseToMeasure(target, true);
            }}>
              <input
                type="number"
                min={1}
                max={project.measures}
                required
                enterKeyHint="go"
                aria-label="跳转小节"
                value={barDraft ?? readingBar}
                onFocus={(event) => event.currentTarget.select()}
                onChange={(event) => setBarDraft(event.target.value)}
              />
              <button type="submit" title="跳转到输入的小节">跳转</button>
            </form>
            <FieldSelect
              className="measure-page-size"
              aria-label="每段显示小节"
              value={pageSize}
              onChange={(event) => {
                setPendingFullScore(undefined);
                setPageSize(event.target.value === 'all' ? 'all' : event.target.value === '8' ? 8 : defaultPageSize);
              }}
            >
              <option value={4}>每段 4 小节</option>
              <option value={8}>每段 8 小节</option>
              <option value="all">全曲</option>
            </FieldSelect>
            <GlideSelect className="score-scope-select" ariaLabel="谱面声部" size="sm" radius={6} menuWidth={220}
              accentColor="var(--accent)" surfaceColor="var(--panel)" highlightColor="var(--selection-bg)" textColor="var(--ink)"
              options={[{ value: 'all', label: '完整总谱', tag: 'ALL' }, ...project.parts.map(item => ({
                value: item.id, label: item.name, tag: item.shortName,
              }))]}
              value={tab === 'practice' ? practicePartId : visiblePart}
              onChange={id => {
                setVisitedIssue(undefined);
                setScoreFocus(undefined);
                if (tab === 'practice') setPracticePartId(id);
                else {
                  setVisiblePart(id);
                  setSelection(undefined);
                  if (id !== 'all') setSelectedPartId(id);
                }
              }} />
            {project.parts.length > 1 && (tab === 'practice' ? practicePartId : visiblePart) === 'all' && (
              <SettingSwitch className="score-rest-toggle" label="隐藏休止声部" ariaLabel="隐藏休止声部"
                title="仅隐藏本行全程休止的声部，不影响播放和导出" checked={hideEmptyParts} onChange={setHideEmptyParts} />
            )}
            {hasReadings && <button className="score-follow lyric-guide-toggle" type="button" aria-label="歌词注音"
              aria-pressed={showReadings} onClick={() => setShowReadings(show => !show)}
              title={showReadings ? '隐藏歌词下的读音，保留原词' : '显示韩文、日文假名和手填读音'}>
              <Translate size={15} aria-hidden="true" />注音
            </button>}
            <button className="score-follow" type="button" aria-label="跟随播放" aria-pressed={followPlayback}
              title={followPlayback ? '关闭自动滚谱，可以自由翻谱' : '开启自动滚谱，回到当前播放位置'}
              onClick={toggleFollowPlayback}>
              <Crosshair size={15} aria-hidden="true" /><span>跟随<span className="follow-detail">播放</span></span>
            </button>
            {tab === 'workbench' && (
              <button type="button" className="palette-launcher" ref={paletteButton}
                aria-label="谱面工具箱" title="谱面工具箱" aria-controls="desk-palettes" aria-expanded={paletteOpen}
                onClick={() => setPaletteOpen(open => !open)}>
                <MusicNotes size={17} aria-hidden="true" />
              </button>
            )}
            {tab === 'workbench' && <details className="measure-tools" onBlur={event => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) event.currentTarget.open = false;
            }} onKeyDown={event => {
              if (event.key === 'Escape') { event.stopPropagation(); event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus(); }
            }}>
              <summary aria-label="小节操作" title="小节操作"><DotsThree size={19} weight="bold" /></summary>
              <div className="measure-menu" onClick={event => {
                if (event.target instanceof Element && event.target.closest('button')) {
                  const menu = event.currentTarget.closest('details');
                  if (menu) { menu.open = false; menu.querySelector('summary')?.focus(); }
                }
              }}>
            {hasDivisi && <button className="icon-button measure-edit-action" type="button"
              title="全曲中整小节休止的分部跟唱同部，保留锁定段落和领唱。可撤销。"
              onClick={() => {
                const result = reuniteDivisi(project);
                if (!result.additions.length) return notify('没有可齐唱的空小节。锁定段落、手写休止和超出音域的旋律会保留原样。');
                updateProject(result.project);
                const count = result.additions.reduce((total, entry) => total + entry.last - entry.first + 1, 0);
                notify(`已让分部跟唱同部，共补入 ${count} 个声部小节。可撤销。`);
              }}>
              <MusicNotes size={15} />全曲同部齐唱
            </button>}
            <button
              className="icon-button measure-edit-action"
              aria-label="在后面插入小节"
              title="在当前小节后插入一个空小节 (⌘B；⇧⌘B 插在前面)"
              onClick={() => insertBars(true)}
            >
              <Plus size={15} />插入小节
            </button>
            <button
              className={`icon-button measure-edit-action ${layoutOf(project).systemBreaks.includes(breakBar()) ? 'active-tool' : ''}`}
              aria-label="从此小节换行"
              aria-pressed={layoutOf(project).systemBreaks.includes(breakBar())}
              title="从当前小节（或所选范围起点）开始新的一行 (⌥↵)"
              disabled={breakBar() < 2}
              onClick={() => toggleBreak('system')}
            >
              <ArrowElbowDownLeft size={15} />从此小节换行
            </button>
            <button
              className={`icon-button measure-edit-action ${layoutOf(project).pageBreaks.includes(breakBar()) ? 'active-tool' : ''}`}
              aria-label="从此小节换页"
              aria-pressed={layoutOf(project).pageBreaks.includes(breakBar())}
              title="从当前小节开始新的一页（PDF 导出）(⌥⇧↵)"
              disabled={breakBar() < 2}
              onClick={() => toggleBreak('page')}
            >
              <FileArrowDown size={15} />从此小节换页
            </button>
            <button
              className="icon-button measure-edit-action"
              aria-label="删除小节"
              title="删除当前小节或所选范围的小节（全部声部，⌘⌫）"
              disabled={project.measures <= 1}
              onClick={deleteBars}
            >
              <Minus size={15} />删除小节
            </button>
            <button
              className="icon-button duplicate-bar measure-edit-action"
              aria-label="复制当前小节"
              title="在后方复制当前小节"
              onClick={() => updateProject(duplicateMeasure(project, currentBar))}
            >
              <Copy size={15} />复制小节
            </button>
              </div>
            </details>}
            {tab === 'workbench' && (
              <EntryModeControls
                tool={paperTool}
                mode={entryMode}
                rest={placeRest}
                hasAnchor={Boolean(toolAnchor)}
                canUndo={Boolean(history.current[active].past.length)}
                canRedo={Boolean(history.current[active].future.length)}
                entryToggle={entryToggle}
                entryControls={entryControls}
                onMode={changeEntryMode}
                onInsert={(rest) => rest ? addNote(null) : addNote()}
                onUndo={undo}
                onRedo={redo}
              />
            )}
          </div>
        </div>
        {tab === 'practice' && (
          <div className="practice-banner">
            <div>
              <span className="practice-mode-tag">看谱</span>
              <strong>
                {practicePartId === 'all'
                  ? '完整总谱'
                  : project.parts.find((item) => item.id === practicePartId)?.name.split(' · ')[0]}
              </strong>
              <span>{loop ? `循环 ${loopStart}–${loopEnd} 小节` : '全曲练习'}</span>
            </div>
            <div className="practice-listening">
              <Headphones size={15} aria-hidden="true" />
              <span>{playbackMode === 'source' ? stem?.name ?? '原音频' : listenId
                ? `单听 · ${project.parts.find(p => p.id === listenId)?.shortName}`
                : project.parts.some(p => p.solo) ? '独奏混音' : project.parts.some(p => p.muted) ? '声部混音' : '全体声部'}</span>
              {playbackMode === 'score' && (listenId || practicePartId !== 'all') && <button
                aria-pressed={Boolean(listenId && listenId === practicePartId)}
                onClick={() => setPracticeListen(listenId && (listenId === practicePartId || practicePartId === 'all')
                  ? undefined : { projectId: project.id, partId: practicePartId })}>
                {listenId && (listenId === practicePartId || practicePartId === 'all') ? '恢复混音' : '单听此部'}
              </button>}
            </div>
            <div className="practice-zoom">
              <button
                className="icon-button"
                aria-label="缩小谱面"
                disabled={zoom <= MIN_ZOOM}
                onClick={() => changeZoom(-1)}
              >
                <Minus size={15} />
              </button>
              <button className="zoom-value" title="恢复缩放" onClick={() => changeZoom(0)}>
                {zoom}%
              </button>
              <button
                className="icon-button"
                aria-label="放大谱面"
                disabled={zoom >= MAX_ZOOM}
                onClick={() => changeZoom(1)}
              >
                <Plus size={15} />
              </button>
            </div>
          </div>
        )}
        {spanTargets && tab === 'workbench' && (
          <div className="range-bar span-bar" role="status" aria-label="已选音符段">
            <strong>
              {project.parts.find((item) => item.id === spanTargets[0]?.partId)?.shortName} · {spanTargets.length} 个起音
            </strong>
            <span>⌥ 点击或 ⌥←→ 调整末尾</span>
            {spanDelivery && <button type="button" onClick={() => {
              try {
                updateProject(setVocalDelivery(project, spanTargets, spanDelivery === 'spoken' ? 'spoken' : undefined));
              } catch (error) { notify(cleanError(error), true); }
            }}>{spanDelivery === 'spoken' ? '改为节奏念白' : '改为按音高唱'}</button>}
            {spanTargets.length === 3 && (
              <button type="button" onClick={() => reviewBeatTriplet(spanTargets)} title="保持整拍首尾，先比较两种唱法">一拍内三等分…</button>
            )}
            {TUPLET_PRESETS.map((preset) => (
              <button key={preset.label} onClick={() => tupletAction(preset)}>
                {preset.label}
                {preset.actual === 3 && preset.normal === 2 ? ' T' : ''}
              </button>
            ))}
            <button onClick={() => tupletAction('remove')}>还原 ⌥T</button>
            <button onClick={() => tupletAction('reflow')}>重排起拍 ⌥R</button>
            <button className="range-close" aria-label="取消音符段" onClick={() => setSpan(undefined)}>
              Esc
            </button>
          </div>
        )}
        {range && tab === 'workbench' && (
          <div className="range-bar" role="status" aria-label="已选范围">
            <strong>{describeRange(range)}</strong>
            <span>{rangeKeys?.size ?? 0} 个音符</span>
            <button onClick={() => copySelection()}>复制 ⌘C</button>
            <button onClick={() => copySelection(true)}>剪切 ⌘X</button>
            <button disabled={!clipboard.current} onClick={() => pasteSelection('overwrite')}>
              覆盖粘贴 ⌘V
            </button>
            <button disabled={!clipboard.current} onClick={() => pasteSelection('insert')}>
              插入粘贴 ⌘⇧V
            </button>
            <RangeClearButton receipt={clearIsCurrent ? clearReceipt.id : undefined} context={describeRange(range)}
              onClear={deleteSelection} onUndo={() => {
                if (!clearIsCurrent) return;
                undo(); notify(`已撤销清空${describeRange(range)}。`);
              }} onExpire={id => setClearReceipt(current => current?.id === id ? undefined : current)} />
            <button onClick={deleteBars} title="连同小节一起删除，后面的小节前移（全部声部）">删除小节 ⌘⌫</button>
            <button className="range-close" aria-label="取消范围选择" onClick={() => setRange(undefined)}>
              Esc
            </button>
          </div>
        )}
        {soloGapReason && <div className="solo-ownership-note" role="note" aria-label="主唱未分配提示">
          <strong>第 {readingBar} 小节 · Solo 有音符未分配</strong>　{soloGapReason}。谱面留空不等于原曲休止。
        </div>}
        <div className="score-desk-frame">
        {activeSymbolTool && tab === 'workbench' && <div className="desk-symbol-status" role="status">
          <span>{activeSymbolTool.label} · {symbolAnchor ? '点同一谱表的结束拍' : activeSymbolTool.id === 'lyrics' ? '点音符填词' : isSpanSymbol(activeSymbolTool) ? '点起始拍，再点结束拍' : '点击谱面放置'}</span>
          <button onClick={cancelSymbolTool}>退出 <kbd>Esc</kbd></button>
        </div>}
          {tab === 'workbench' && (
            <div id="desk-palettes" className={`desk-palettes${paletteOpen ? ' is-open' : ''}`}
              data-panel={palettePanel} ref={palette}
              onKeyDown={event => {
                if (event.key === 'Escape' && paletteOpen && paletteButton.current?.getClientRects().length) {
                  event.stopPropagation();
                  dismissPalette();
                }
              }}>
              <div className="desk-palette-switch">
                <div role="group" aria-label="选择谱面工具栏">
                  <button type="button" aria-pressed={palettePanel === 'entry'} onClick={() => setPalettePanel('entry')}>写谱</button>
                  <button type="button" aria-pressed={palettePanel === 'symbols'} onClick={() => setPalettePanel('symbols')}>谱面标记</button>
                </div>
                <button type="button" className="icon-button" aria-label="收起谱面工具箱" onClick={dismissPalette}>
                  <X size={15} aria-hidden="true" />
                </button>
              </div>
              <ScoreEntryPalette
                tool={paperTool}
                mode={entryMode}
                duration={entryDuration}
                rest={placeRest}
                voice={entryVoice}
                symbolActive={Boolean(activeSymbolTool)}
                onTool={choosePaperTool}
                onDuration={chooseDuration}
                onPreviewDuration={previewDuration}
                onClearPreview={clearEntryPreview}
                previewing={Boolean(activeEntryPreview)}
                replacing={Boolean(selectedDurationTarget)}
                onVoice={applyVoice}
              />
              <div className="reading-palette">
                <SymbolToolbox activeToolId={activeSymbolTool?.id ?? null} onChoose={chooseSymbolTool}/>
              </div>
            </div>
          )}
          <div className={`score-split ${sourceRegionOpen && hasSourcePages && tab === 'workbench' ? 'with-source' : ''}`}>
            <div className="score-scroll" data-testid="score-scroll" ref={scoreScroll} tabIndex={-1} inert={workspaceSwitching} {...paperPointer}
              data-inspect-symbols={tab === 'workbench' && !activeSymbolTool && !placing && paperTool === 'select' ? 'true' : undefined}
              onClickCapture={event => {
                onPaperClick(event);
                if (!event.currentTarget.dataset.inspectSymbols || !(event.target instanceof Element)) return;
                const el = event.target.closest<SVGGElement>('[data-coro-symbol]');
                const tool = lookupSymbol(el?.dataset.coroSymbol ?? '');
                if (!tool || !el) return;
                event.stopPropagation();
                const at = { partId: el.dataset.symbolOwner!, beat: Number(el.dataset.symbolBeat), staffNumber: Number(el.dataset.symbolStaff) };
                const mark = project.parts.find(p => p.id === at.partId)?.symbols?.find(m => m.staff === at.staffNumber && m.tool === tool.id && m.beat === at.beat);
                if (mark) setInspectedSymbol({tool, at, text: mark.text});
              }}
              onContextMenu={event => {
                if (tab === 'workbench' && (activeSymbolTool || paperTool !== 'select' || entryToolsOpen)) {
                  event.preventDefault(); cancelSymbolTool(); closeNoteEntry();
                }
              }}
              data-paper-tool={tab === 'workbench' ? paperTool : undefined}>
              <ScoreView
                project={readingScore}
                visiblePartIds={
                  tab === 'practice'
                    ? practicePartId === 'all'
                      ? undefined
                      : [practicePartId]
                    : visiblePart === 'all'
                      ? undefined
                      : [visiblePart]
                }
                selection={selection}
                entryPreview={activeEntryPreview}
                beat={playingState.beat}
                playing={playingState.playing}
                followPlayback={followPlayback}
                hideEmptyParts={hideEmptyParts && !printing}
                focus={scoreFocus}
                zoom={zoom}
                showConfidence={showConfidence}
                measureRange={printing ? undefined : visibleMeasures}
                onSelect={(next, beat, extend, spanClick) => {
                  if (!activeSymbolTool || tab !== 'workbench') return selectNote(next, beat, extend, spanClick, true);
                  const note = project.parts.find(p => p.id === next.partId)?.notes.find(n => n.id === next.noteId);
                  if (note) placeDeskSymbol({ ...next, staffNumber: note.staff ?? 1, beat: note.start });
                }}
                readingMode={tab === 'practice'}
                rangeKeys={tab === 'workbench' ? (spanKeys ?? rangeKeys) : undefined}
                placement={tab === 'workbench' && !workspaceSwitching
                  ? activeSymbolTool
                    ? { kind: 'symbol', grid: .25, onPlace: placeDeskSymbol }
                    : placing
                      ? { grid: Math.min(entryDuration, 1), onPlace: placeAt }
                      : paperTool === 'barline'
                        ? { grid: 1, kind: 'barline', onPlace: ({ beat }) => insertBarAfter(Math.round(beat / barLength)) }
                        : undefined
                  : undefined}
                onRubberBand={
                  tab === 'workbench' && paperTool === 'select' && !activeSymbolTool
                    ? (hits) => {
                        const next = rangeFromHits(project, hits, visibleIds);
                        if (next) {
                          setSelection(undefined);
                          setRange(next);
                        }
                      }
                    : undefined
                }
                onChordClick={tab === 'workbench' ? paperTool === 'select' && !placing && !activeSymbolTool ? openChordInline : undefined : (beat) => seekBeat(beat)}
                overlay={
                  chordInline && tab === 'workbench' ? (
                    <ChordInlineEditor
                      x={chordInline.x}
                      y={chordInline.y}
                      bar={Math.floor(chordInline.beat / barLength) + 1}
                      beat={+((chordInline.beat % barLength) + 1).toFixed(2)}
                      value={chordInlineDraft}
                      valid={!chordInlineDraft.trim() || Boolean(parseChord(chordInlineDraft))}
                      onChange={setChordInlineDraft}
                      onCommit={commitChordInline}
                      onCancel={() => setChordInline(undefined)}
                    />
                  ) : undefined
                }
              />
            </div>
            {noteWheelVisible && noteWheel && selection && selectedEntryNote && (
              <ScoreNoteWheel ref={noteWheelRef} target={noteWheel} scrollRef={scoreScroll} rest={selectedEntryNote.midi === null}
                duration={selectedEntryNote.duration} previewing={Boolean(activeEntryPreview)}
                onDismiss={dismissNoteWheel} onToggleRest={toggleSelectedRest}
                onDuration={(duration) => commitSelectedDuration(duration, selectedEntryNote.midi === null)}
                pitchedStaff={part.role !== 'percussion'}
                accidental={selectedNoteAccidental(project, selection)} articulation={selectedNote?.articulation} ornament={selectedNote?.ornament}
                fermata={Boolean(selectedNote?.fermata)} arpeggio={selectedNote?.arpeggio ? selectedNote.arpeggioDirection ?? 'up' : undefined}
                canArpeggiate={Boolean(wheelActions?.arpeggio)} canTie={Boolean(wheelActions?.tie)} canSlur={Boolean(wheelActions?.slur)}
                tied={Boolean(selectedNote?.tieTo)} slurred={Boolean(selectedNote?.slurTo)}
                onAccidental={applySelectedAccidental}
                onArticulation={value => updateProject(setNoteArticulation(project, selection, value))}
                onOrnament={value => updateProject(setNoteOrnament(project, selection, value))}
                graceEdit={graceControl}
                onFermata={() => {
                  try { applyDuration(toggleNoteFermata(project, selection)); }
                  catch (error) { notify(cleanError(error), true); }
                }}
                onDots={count => {
                  try { applyDuration(setNoteDots(project, selection, count)); }
                  catch (error) { notify(cleanError(error), true); }
                }}
                onArpeggio={direction => {
                  try { updateProject(setWheelArpeggio(project, selection, direction)); }
                  catch (error) { notify(cleanError(error), true); }
                }}
                onTie={() => startWheelLink('tie')}
                onSlur={() => startWheelLink('slur')} />
            )}
            {sourceRegionOpen && hasSourcePages && tab === 'workbench' && (
              <SourceRegionPanel
                project={project}
                measure={focusMeasure}
                partIndex={focusPartIndex >= 0 ? focusPartIndex : undefined}
                noteId={selection?.noteId}
                issues={issues}
                filter={issueFilter}
                onFilter={(kind) => {
                  setIssueFilter(kind);
                  setVisitedIssue(undefined);
                  setScoreFocus(undefined);
                }}
                currentIssue={visitedIssue}
                onIssue={visitIssue}
                onClose={() => setSourceRegionOpen(false)}
                onJump={jumpFromSource}
                onMessage={notify}
              />
            )}
          </div>
        </div>
        {tab === 'workbench' && chordNavOpen && visibleChords.length > 0 && (
          <div className="chord-strip">
            <span>和声</span>
            <div>
              {visibleChords.map(({ chord, index, bar }) => (
                <button
                  key={`${chord.start}-${index}`}
                  className={
                    playingState.beat >= chord.start && playingState.beat < chord.start + chord.duration
                      ? 'current'
                      : ''
                  }
                  title={`第 ${bar} 小节，点击编辑和弦`}
                  onClick={() => editChord(index)}
                >
                  <small>{bar}</small>
                  {chord.symbol}
                </button>
              ))}
            </div>
          </div>
        )}
        {sourceOpen && canCompareAudio && (
          <SourceReference
            onClose={() => setDialog(undefined)}
            original={availableOriginal ? recording?.name : undefined}
            stems={stem && !comparisonStems.some(item => item.url === stem.url) ? [...comparisonStems, stem] : comparisonStems}
            mode={playbackMode} stemUrl={stem?.url} onMode={changePlaybackMode}
            duration={sourceLength} progress={sourceFraction}
            peaks={waveform && waveform.url === recording?.url ? waveform.peaks : []}
            playing={playingState.playing} busy={audioBusy}
            onSeek={seekSource} onPlay={() => togglePlay()} onDownload={() => void downloadOriginal()}
          />
        )}
      {dialog === 'beat-triplet' && beatTriplet && (
        <FixedBeatTripletDialog edit={beatTriplet}
          onClose={() => { setBeatTriplet(undefined); setDialog(undefined); }}
          onApply={() => {
            if (project === beatTriplet.source) applyRhythm(beatTriplet.change, '一拍内三等分');
            else notify('原谱已变化，请重新选择这三个音。', true);
            setBeatTriplet(undefined);
            setDialog(undefined);
          }} />
      )}
      {dialog==='grace-spelling' && <Modal title={graceEdit?.action==='restore'?'还原为两个普通音？':'把识别出的前音校订为倚音？'} onClose={()=>setDialog(undefined)}>
        {graceEdit && selection ? <><p><strong>{part.name} · 第 {Math.floor(graceEdit.prefix.start/beatsPerBar(project))+1} 小节</strong></p>
          <p>{pitchName(graceEdit.prefix.midi!)} → {pitchName(graceEdit.host.midi!)}。{graceEdit.action==='restore'
            ?'恢复保存的两枚识别音和原有起拍。':'将前音写成后一音前的斜线小符头；这两个音的音高、实际起唱时间和收音不变。'}</p>
          {graceEdit.action==='combine' && <fieldset><legend>落音的书写拍位</legend>
            {graceEdit.donor && <label className="check-option"><input type="radio" name="grace-clock" checked={graceBorrow==='previous'} onChange={()=>setGraceBorrow('previous')}/>保持落音原拍：倚音从前一音借时</label>}
            <label className="check-option"><input type="radio" name="grace-clock" checked={graceBorrow==='following'} onChange={()=>setGraceBorrow('following')}/>在短音原拍写落音：倚音从落音借时</label>
          </fieldset>}
          <p>只改这一句的书写，不改变别的声部或已经生成的编配。这是你的校订，不是模型确认。</p>
          <div className="modal-actions"><button className="secondary-button" onClick={()=>setDialog(undefined)}>保持原样</button>
            <button className="primary-button" onClick={()=>{try{
              const restore=graceEdit.action==='restore';const next=restore?restoreRecognizedGrace(project,selection):applyRecognizedGrace(project,selection,graceBorrow);
              updateProject(next);setSelection({partId:selection.partId,noteId:restore?graceEdit.prefix.id:graceEdit.host.id});
              setDialog(undefined);notify(restore?'已恢复原识别的两枚音。':'已校订为倚音，原有两个起音都保留。');
            }catch(e){setDialog(undefined);notify(cleanError(e),true);}}}>{graceEdit.action==='restore'?'确认还原两音':'确认写成倚音'}</button></div></>
          : <><p>当前选中的音已变化，未改动乐谱。</p><button onClick={()=>setDialog(undefined)}>回到乐谱</button></>}
      </Modal>}
        {dialog === 'lead-phrases' && active === 'source' && canReviewLead && <LeadPhraseDialog source={source} initialScores={!!entryVoiceRange} initialRange={entryVoiceRange ?? (range?[range.startBar,range.endBar]:[readingBar,readingBar])}
          onReject={(first,last)=>updateProject(markRejectedLeadRange(source,first,last))}
          onTrackHold={hold=>updateProject(setWholeLeadHold(source,hold))}
          onChoose={(first,last,side)=>updateProject(confirmBranchPhrase(source,first,last,side))}
          onForgetChoice={(first,last)=>updateProject(forgetBranchPhrase(source,first,last))}
          onArrangeChoice={()=>{setEntryVoiceRange(undefined);openArrangement();}}
          onForgetRecalled={()=>updateProject(withoutRecalledLead(source))} onClose={() => {setEntryVoiceRange(undefined);setDialog(undefined);}} />}
        {dialog === 'source-evidence' && (
          <SourceEvidence
            project={project}
            onClose={() => setDialog(undefined)}
            onImportCopy={importProject}
            onMessage={notify}
            onReanalyze={() => {
              stopPlayback();
              setDialog('import');
            }}
            onVocalRebuild={vocalRebuildSourceId(source) ? () => {
              stopPlayback();
              setDialog('vocal-rebuild');
            } : undefined}
            onSeek={availableOriginal ? (seconds) => {
              setDialog('audio-comparison');
              seekSource(Math.max(0, Math.min(1, seconds / sourceLength)));
            } : undefined}
            onAudio={(url, name) => {
              changePlaybackMode('source', { url, name });
              setDialog('audio-comparison');
            }}
            onPitchReview={(seconds) => {
              stopPlayback();
              setPitchReviewSeconds(seconds);
              if (active !== 'source') stageFullScore(source);
              setActive('source');
              setTab('workbench');
              setOpenPanel(undefined);
              setDialog('pitch-review');
            }}
          />
        )}
      </main>

      {openPanel && (
        <button className="panel-scrim" tabIndex={-1} aria-label="关闭侧边面板" onClick={() => setOpenPanel(undefined)} />
      )}
      {tab === 'workbench' && <Inspector
        graceEdit={graceControl}
        onDismiss={openPanel === 'inspector' ? () => setOpenPanel(undefined) : undefined}
        project={project}
        part={part}
        tab={inspectorTab}
        onTabChange={setInspectorTab}
        selection={selection}
        onChangeNote={changeNote}
        onChangePart={(patch) => updateProject(changePart(project, part.id, patch))}
        onDelete={removeNote}
        onDuplicate={duplicateSelected}
        onAudition={(midi, delivery) => {
          void engine.current?.audition(auditionPart(part, backgroundTimbre), midi, delivery).catch((error) => notify(cleanError(error), true));
        }}
        reviewQueue={queue}
        reviewPosition={reviewPosition}
        onReviewLocate={issue => visitIssue(issue, true)}
        onReviewListen={(voice, midi, delivery) => {
          void engine.current?.audition(auditionPart(voice, backgroundTimbre), midi, delivery).catch(e => notify(cleanError(e), true));
        }}
        onSelect={selectNote}
        onLyricStep={stepLyric}
      />}

      <TransportBar
        project={project}
        backgroundTimbre={project.parts.some(isVocalBacking) ? backgroundTimbre : undefined}
        onBackgroundTimbre={(value) => { stopPlayback(); setBackgroundTimbre(value); }}
        state={playingState}
        mode={playbackMode}
        busy={audioBusy}
        onCompare={canCompareAudio ? () => setDialog('audio-comparison') : undefined}
        stemName={stem?.name}
        loop={loop}
        loopStart={loopStart}
        loopEnd={loopEnd}
        metronome={metronome}
        countIn={countIn}
        onPlay={togglePlay}
        onStop={() => { revealBar(1); stopPlayback(0); }}
        onSeekBar={bar => goToMeasure(bar, true)}
        onPrevious={() => seekBeat(Math.max(0, currentBar - 2) * barLength)}
        onTempo={setTempo}
        onMetronome={() => setMetronome((value) => !value)}
        onCountIn={setCountIn}
        onLoop={() => {
          stopPlayback();
          setLoop((value) => !value);
        }}
        onRange={setRehearsalRange}
      />

      {toast && (toast.error ? (
        <div className="toast error" role="alert">
          <WarningCircle size={19} />
          <span>{toast.text}</span>
          <button aria-label="关闭提示" onClick={() => setToast(undefined)}>
            <X size={15} />
          </button>
        </div>
      ) : <SwipeToast key={toast.id} className="toast" title={toast.text} closeButton icon={<CheckCircle size={18} />}
        duration={3800} slideMs={180} background="var(--panel)" color="var(--ink)" fuseColor="var(--accent)"
        onClose={() => setToast(current => current?.id === toast.id ? undefined : current)} />)}
      {inspectedSymbol && <Modal title={inspectedSymbol.text || inspectedSymbol.tool.label}
        onClose={() => setInspectedSymbol(undefined)}>
        <p>第 {measureOfBeat(project, inspectedSymbol.at.beat)} 小节 · 第 {+(inspectedSymbol.at.beat % barLength + 1).toFixed(2)} 拍</p>
        <div className="modal-actions">
          <button className="secondary-button" onClick={() => setInspectedSymbol(undefined)}>关闭</button>
          {inspectedSymbol.tool.id === 'text' && <button className="secondary-button" onClick={() => {
            setSymbolDialog({ ...inspectedSymbol, initial: inspectedSymbol.text ?? '' }); setInspectedSymbol(undefined);
          }}>编辑文字</button>}
          <button className="secondary-button" onClick={() => {
            const { at, tool } = inspectedSymbol;
            updateProject({ ...project, updatedAt: new Date().toISOString(), parts: project.parts.map(p => p.id !== at.partId ? p : {
              ...p, symbols: p.symbols?.filter(m => !(m.tool === tool.id && m.staff === at.staffNumber && m.beat === at.beat)),
            }) });
            setInspectedSymbol(undefined);
          }}>删除记号</button>
        </div>
      </Modal>}
      {symbolDialog && <SymbolEntryDialog tool={symbolDialog.tool} initial={symbolDialog.initial}
        onClose={() => setSymbolDialog(undefined)} onApply={(value, frets) => {
          updateProject(placeStaffSymbol(project, symbolDialog.tool, symbolDialog.at, { text: value, ...(frets ? { frets } : {}) }));
          setSymbolDialog(undefined);
        }}/>}
      {dialog === 'audition-exit' && (
        <Modal title="保留试听改动？" onClose={() => { if (!savingAudition) setDialog(undefined); }}>
          <p className="modal-description">可把改动保存为工程库里的命名版本，再回到原工程。</p>
          {auditionSaveError && <p className="error-message" role="alert">{auditionSaveError}</p>}
          <div className="modal-actions">
            <button className="text-button" disabled={savingAudition} onClick={() => setDialog(undefined)}>继续试听</button>
            <button className="secondary-button" disabled={savingAudition} onClick={() => audition?.exit()}>放弃改动并返回</button>
            <button className="primary-button" disabled={savingAudition} onClick={() => void saveAndExitAudition()}>
              {savingAudition ? '正在保存…' : '保存副本并返回'}
            </button>
          </div>
        </Modal>
      )}
      {dialog === 'import' && (
        <ImportDialog
          onClose={() => setDialog(undefined)}
          onImport={importProject}
          onAudioResult={next => importProject(next,true)}
          onWorkspace={state => openWorkspace(state, true)}
          onDemo={() => {
            generatedDemo.current = undefined;
            importProject(createDemoProject());
          }}
        />
      )}
      {dialog==='adjust-arrangement' && arrangement && <AdjustArrangementDialog current={arrangement}
        range={range ? {first:range.startBar,last:range.endBar}:undefined} onClose={()=>setDialog(undefined)}
        onApply={change=>acceptDraft(reviseArrangement(arrangement,change,comparison))}/>}
      {dialog === 'arrange' && (
        <ArrangeDialog
          project={source}
          focusLocks={arrangeFocusLocks}
          initialLockRange={arrangeFocusLocks ? { first: range?.startBar ?? readingBar, last: range?.endBar ?? readingBar } : undefined}
          initialOptions={arrangement?.arrangement?.options}
          current={arrangement}
          onLocksChange={locks => setArrangement(current => current?.arrangement
            ? { ...current, arrangement: { ...current.arrangement, locks } } : current)}
          onClose={() => { draftWorker.current?.terminate(); draftWorker.current=undefined; setDialog(undefined); }}
          onArrange={arrange}
        />
      )}
      {dialog === 'export' && (
        <ExportDialog
          initialFormat={exportFromLibrary ? 'bundle' : tab === 'practice' ? 'wav' : 'musicxml'}
          initialPartId={tab === 'practice' ? practicePartId : visiblePart}
          recordInLibrary={!audition}
          project={readingScore}
          workspace={{ ...workspaceSnapshot, savedAt: new Date().toISOString() }}
          onClose={() => setDialog(undefined)}
          onDone={notify}
        />
      )}
      {dialog === 'pitch-review' && (
        <PitchReviewDialog key={source.id} project={source} initialSeconds={pitchReviewSeconds} hasArrangement={Boolean(arrangement)}
          onClose={()=>setDialog(undefined)} onApply={async (draft)=>{
            const state = { ...workspaceRef.current, source: draft, savedAt: new Date().toISOString() };
            if (!audition) {
              await archiveWorkspace(state);
              saveWorkspace(state);
            }
            updateProject(draft);
            notify('原曲主唱修正已应用，可撤销；已有编配和模型证据保持不变。');
          }}/>
      )}
      {dialog === 'vocal-rebuild' && (
        <VocalRebuildDialog project={source} hasArrangement={Boolean(arrangement)}
          onBeforeStart={async () => {
            const state = { ...workspaceRef.current, savedAt: new Date().toISOString() };
            try {
              if (audition) {
                if (auditionDirty) await saveAuditionCopy();
              } else {
                await archiveWorkspace(state);
                saveWorkspace(state);
              }
            } catch {
              throw new Error('暂时无法安全保存旧工程，请先导出便携工程备份或释放浏览器空间，再重建主唱。');
            }
            setSaved('saved');
          }}
          onClose={() => setDialog(undefined)} onOpen={async (next) => {
            if (!await importProject(next)) return false;
            setTab('workbench');
            setVisiblePart('vocals');
            notify('已打开主唱重建副本。旧总谱和编配保留在工程库，其他声部与和弦保持不变。');
            return true;
          }} />
      )}
      {dialog === 'project' && (
        <Modal title="乐谱信息" eyebrow="PROJECT SETTINGS" onClose={() => setDialog(undefined)}>
          <div className="project-fields">
            <label className="field-label">
              标题
              <input
                aria-label="乐谱标题"
                value={project.title}
                maxLength={160}
                onChange={(event) => updateProject({ ...project, title: event.target.value })}
              />
            </label>
            <label className="field-label">
              作曲 / 编配
              <input
                aria-label="作曲者"
                value={project.composer}
                maxLength={100}
                onChange={(event) => updateProject({ ...project, composer: event.target.value })}
              />
            </label>
            <div className="field-pair">
              <label className="field-label">
                调号
                <FieldSelect
                  aria-label="调号"
                  value={project.key}
                  onChange={(event) => updateProject({ ...project, key: event.target.value })}
                >
                  {[
                    'Cb',
                    'Gb',
                    'Db',
                    'Ab',
                    'Eb',
                    'Bb',
                    'F',
                    'C',
                    'G',
                    'D',
                    'A',
                    'E',
                    'B',
                    'F#',
                    'C#',
                    'Abm',
                    'Ebm',
                    'Bbm',
                    'Fm',
                    'Cm',
                    'Gm',
                    'Dm',
                    'Am',
                    'Em',
                    'Bm',
                    'F#m',
                    'C#m',
                    'G#m',
                    'D#m',
                    'A#m',
                  ].map((key) => (
                    <option key={key}>{key}</option>
                  ))}
                </FieldSelect>
              </label>
              <label className="field-label">
                拍号
                <FieldSelect
                  aria-label="拍号"
                  value={project.timeSignature.join('/')}
                  onChange={(event) => {
                    const meter = event.target.value.split('/').map(Number) as [number, number];
                    try {
                      updateProject(changeMeter(project, meter));
                    } catch (error) {
                      notify(cleanError(error), true);
                    }
                  }}
                >
                  {['2/4', '3/4', '4/4', '5/4', '6/8', '7/8', '9/8', '12/8'].map((meter) => (
                    <option key={meter}>{meter}</option>
                  ))}
                </FieldSelect>
              </label>
            </div>
            <p className="subtle-note">
              调号决定记谱方式。全谱移调在「更多乐谱工具」的「整理与批量校正」里。修改拍号会重新划分小节，并重置换行和换页位置。
            </p>
            <fieldset className="layout-settings">
              <legend>排版：后续各行是否重复</legend>
              {(
                [
                  ['clef', '谱号'],
                  ['key', '调号'],
                  ['labels', '声部名'],
                ] as const
              ).map(([what, label]) => (
                <label key={what} className="field-label">
                  {label}
                  <FieldSelect
                    aria-label={`${label}重复`}
                    value={layoutOf(project).repeat[what]}
                    onChange={(event) => updateProject(setRepeatRule(project, what, event.target.value as RepeatRule))}
                  >
                    <option value="every">每一行</option>
                    <option value="page">每页第一行</option>
                    <option value="first">仅第一行</option>
                  </FieldSelect>
                </label>
              ))}
              <p className="subtle-note">
                换行 {layoutOf(project).systemBreaks.length} 处 · 换页 {layoutOf(project).pageBreaks.length} 处。
                在小节栏或范围条用 ↵ / ⇞ 按钮设置；识谱导入时保留原谱的换行换页。
              </p>
            </fieldset>
            <div className="settings-actions">
              <button
                className="secondary-button"
                onClick={() => {
                  setDialog(undefined);
                  try {
                    updateProject(insertMeasures(project, project.measures + 1).project);
                  } catch (error) {
                    notify(cleanError(error), true);
                  }
                }}
              >
                添加空白小节
              </button>
              <button
                className="text-button danger"
                disabled={project.parts.length <= 1}
                onClick={() => setDialog('delete-part')}
              >
                删除当前声部
              </button>
            </div>
          </div>
          <div className="modal-actions">
            <span className="subtle-note">改动自动保存，可撤销。</span>
            <button className="primary-button" onClick={() => setDialog(undefined)}>
              完成 <Check size={17} />
            </button>
          </div>
        </Modal>
      )}
      {dialog === 'library' && (
        <LibraryDialog workspace={{ ...workspaceSnapshot, savedAt: new Date().toISOString() }}
          onReviewChange={audition ? undefined : pending => setSource(current => ({
            ...current, updatedAt: new Date().toISOString(), source: { ...current.source, reviewPending: pending },
          }))}
          onClose={() => setDialog(undefined)} onOpen={openWorkspace} onImport={importProject}
          onNew={() => importProject(createBlankProject())}
          onDemo={() => { generatedDemo.current = undefined; return importProject(createDemoProject()); }}
          onExport={() => { setExportFromLibrary(true); setDialog('export'); }} onChooseImport={() => setDialog('import')} />
      )}
      {dialog === 'delete-part' && (
        <Modal title="删除这个声部？" onClose={() => setDialog(undefined)}>
          <p className="modal-description">
            将删除「{part.name}」及它的 {part.notes.length} 个音符。此操作可以通过撤销恢复，不影响原音频。
          </p>
          <div className="modal-actions">
            <button className="secondary-button" onClick={() => setDialog(undefined)}>
              保留
            </button>
            <button
              className="primary-button danger-background"
              onClick={() => {
                const next = { ...project, parts: project.parts.filter((item) => item.id !== part.id) };
                updateProject(next);
                setSelectedPartId(next.parts[0].id);
                setSelection(undefined);
                setVisiblePart('all');
                setDialog(undefined);
              }}
            >
              删除声部
            </button>
          </div>
        </Modal>
      )}
      {dialog === 'source' && (
        <Modal title="MusicXML 源码" eyebrow="ADVANCED EDITING" onClose={() => setDialog(undefined)} wide>
          <p className="modal-description">
            与当前乐谱同步的交换格式。应用后会重新导入，覆盖当前版本的音符；可撤销。复杂排版与变速记号仍受 MVP
            数据模型限制。
          </p>
          <textarea
            className="xml-editor"
            aria-label="MusicXML 源码"
            value={xmlDraft}
            spellCheck={false}
            onChange={(event) => setXmlDraft(event.target.value)}
          />
          {xmlError && (
            <p className="error-message" role="alert">
              {xmlError}
            </p>
          )}
          <div className="modal-actions">
            <button className="secondary-button" onClick={() => setDialog(undefined)}>
              取消
            </button>
            <button
              className="primary-button"
              onClick={() => {
                try {
                  const next = fromMusicXml(xmlDraft);
                  updateProject({ ...next, id: project.id, originalAudio: project.originalAudio });
                  setSelection(undefined);
                  setSelectedPartId(next.parts[0].id);
                  setVisiblePart('all');
                  setDialog(undefined);
                } catch (error) {
                  setXmlError(cleanError(error));
                }
              }}
            >
              应用到当前乐谱 <Check size={17} />
            </button>
          </div>
        </Modal>
      )}
      {chordEdit !== undefined && (
        <Modal
          title="编辑和弦"
          eyebrow={`BAR ${Math.floor(project.chords[chordEdit].start / barLength) + 1}`}
          onClose={() => setChordEdit(undefined)}
        >
          <label className="field-label">
            和弦符号
            <input
              autoFocus
              aria-label="和弦符号"
              value={chordDraft}
              onChange={(event) => setChordDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') applyChord();
              }}
            />
          </label>
          <p className="subtle-note">
            支持常见大小三和弦、七和弦、九和弦、sus、dim、aug
            与转位。修改和弦不会自动重写已有音符；可据此重新生成阿卡贝拉编配。
          </p>
          <div className="modal-actions">
            <button className="secondary-button" onClick={() => setChordEdit(undefined)}>
              取消
            </button>
            <button className="primary-button" onClick={applyChord}>
              应用 <Check size={17} />
            </button>
          </div>
        </Modal>
      )}
      {dialog === 'help' && <HelpDialog engineReady={engineReady} onClose={() => setDialog(undefined)} />}
      {dialog === 'repair' && (
        <RepairDialog
          project={project}
          partId={part.id}
          currentMeasure={currentBar}
          initialOperation={repairEntry}
          initialFactor={repairEntry === 'beat' ? 2 : 0.5}
          onApply={(next) => {
            updateProject(next);
            setSelection(undefined);
            setVisiblePart('all');
            setPracticePartId('all');
            if (next.tempo !== project.tempo || next.measures !== project.measures) {
              stopPlayback(0); setLoop(false); setLoopStart(1); setLoopEnd(Math.min(4, next.measures));
            }
            notify('整理已应用，可撤销。原始音频保持不变。');
          }}
          onClose={() => setDialog(undefined)}
        />
      )}
    </div>
  );
}

function HelpDialog({ engineReady, onClose }: { engineReady?: boolean; onClose: () => void }) {
  return (
    <Modal title="使用与能力边界" eyebrow="CORO GUIDE" onClose={onClose} wide>
      <p>工程和音频保存在本机。{engineReady === false ? '本地分析引擎离线，已导入的谱面仍可播放。' : engineReady ? '本地分析引擎已连接。' : ''}</p>
      <div className="help-columns">
        <section>
          <h3>从乐谱到排练</h3>
          <ol className="help-steps">
            <li>
              <strong>导入</strong>
              <p>打开 PDF、图片、MIDI、MusicXML 或已有工程，也可从录音开始转谱。</p>
            </li>
            <li>
              <strong>校对</strong>
              <p>确认速度、拍号、旋律、和声及音符时值。低置信音符以琥珀色高亮。</p>
            </li>
            <li>
              <strong>编配</strong>
              <p>选择 SATB、SSAA 或 TTBB。检查音域、换气与主旋律，修改拟声音节。</p>
            </li>
            <li>
              <strong>排练</strong>
              <p>
                切到排练室，先选要看的声部，再选循环片段。选谱不改变混音，按 S
                才独奏；排练模式不会用快捷键改音符。
              </p>
            </li>
          </ol>
        </section>
        <section>
          <h3>常用快捷键</h3>
          <p className="subtle-note">
            编辑快捷键仅在编配工作台生效。排练室保留空格播放、左右切小节和 Esc 停止。
          </p>
          <div className="shortcut-list">
            {[
              ['空格', '播放 / 暂停'],
              ['← / →', '同一声部的上 / 下一个音符（无选中时切小节）'],
              ['⌘ ↑ / ↓', '跳到上方 / 下方声部同一拍的音符'],
              ['↑ / ↓', '按调内音级移动一格（线↔间）'],
              ['⌥ ↑ / ↓ · ⇧ ↑ / ↓', '半音 / 八度'],
              ['A–G', '改为该音名（按调号，取最近八度）；逐步模式下为追加'],
              ['= · - · 0', '升号 / 降号 / 还原号'],
              ['1–7', '从全音符到六十四分音符。单选时替换该音或休止符，空选时连续点谱输入'],
              ['⇧ 1–7', '对应七档休止符。单选时原位替换，逐步输入时在光标追加'],
              ['Enter', '重开所选音符或休止符的轮盘。⌥ 加数字选择类别，方向键选项，Enter 确认，Esc 返回上一层'],
              ['B', '无选中音符时，启用小节线工具。在已显示的小节边界插入空小节'],
              ['S', '圆滑线工具。点选首音与末音'],
              ['.  ·  T', '附点 / 三连音（再按取消）'],
              ['R', '音符 ↔ 休止符'],
              ['L', '为选中音符输入歌词：空格 / Tab 下一音，- 连字符，⇧Tab 上一音'],
              ['[ · ]', '上一处 / 下一处待校对（含识谱可疑项，按当前筛选）'],
              ['O', '并排显示原谱对应小节；点击原谱小节跳回谱面'],
              ['拖框 · ⇧ 点击 · ⇧ ← →', '选择整小节范围（跨所经声部）'],
              ['⌘ C · ⌘ X · ⌘ A', '复制 / 剪切范围 · 全选'],
              ['⌘ V · ⌘ ⇧ V', '在选中音符所在小节覆盖粘贴 / 插入粘贴'],
              ['⌥ 1–4', '记谱声部 1–4：移入选中音符或范围，或设为输入声部'],
              ['⌘ B · ⇧ ⌘ B', '在当前小节（或所选范围）后 / 前插入空小节'],
              ['K · 点击和弦', '在选中音符上方加 / 改和弦；Tab / ⇧Tab 下一个 / 上一个，清空删除，N.C. 无和弦'],
              ['⌘ ⌫', '删除当前小节或所选范围的小节（全部声部）'],
              ['⌥ ↵ · ⌥ ⇧ ↵', '从当前小节起换行 / 换页（再按取消）；重复规则在乐谱设置'],
              ['⌥ 点击 · ⌥ ← →', '选同一声部的音符段（首音到末音）'],
              ['T · ⌥ T · ⌥ R', '音符段：做成 3:2 三连音 / 还原普通时值 / 首尾相接重排起拍'],
              ['P · ⇧ P', '鼠标放音：点谱表按位置放音（按调号，吸附到拍点） / 改为放休止符'],
              ['N', '切换逐步输入'],
              ['Delete', '删除选中音符'],
              ['⌘ Z / ⌘ ⇧ Z', '撤销 / 重做'],
              ['⌘ S', '下载 Coro 工程'],
              ['Esc', '取消选择 / 停止 / 退出逐步输入'],
            ].map(([key, label]) => (
              <div key={key}>
                <kbd>{key}</kbd>
                <span>{label}</span>
              </div>
            ))}
          </div>
        </section>
      </div>
      <div className="help-boundaries">
        <h3>
          <Info size={18} />
          关于这个 MVP，请知道这些
        </h3>
        <p>
          <strong>真实模型，不是万能扒谱。</strong> Basic Pitch 识别音高与起止，Demucs 分为六类声源，AudioSet
          模型仅给音色候选；不能可靠地把“其余”中的每种管弦乐器逐一拆出。谱面里的数值不是已校准准确率。
        </p>
        <p>
          <strong>自动编配，不等于自动可演出。</strong>{' '}
          生成的是基于声域、和声连接、换气和音型规则的草稿。没有自动转写歌词，没有真人音色克隆，合唱播放是本地
          Ah 采样；打击乐为合成排练音。
        </p>
        <p>
          <strong>编辑核心已打通，尚非 Crescendo 全量替代。</strong>{' '}
          可编辑音高、时值、休止、歌词、力度、演奏法、调号、拍号与声部，支持撤销和交换格式。复杂变速、反复、跨声部连线和出版排版需要专业打谱软件继续处理。
        </p>
        <p>
          <strong>隐私与版权。</strong> 本地浏览器保存谱面，本地 data
          目录保存上传音频；不上传、不训练。仅处理你有权改编的内容。清除浏览器数据会删除乐谱缓存，请定期导出。
        </p>
        <p className="credits">
          Notation: abcjs · Audio transcription: Basic Pitch / Demucs · Soundfonts: FluidR3_GM, Frank Wen and
          contributors, CC BY 3.0, via paulrosen / gleitz. 部分离线音色与谱面经验复用自 ChordHold。
        </p>
      </div>
      <div className="modal-actions">
        <span className="subtle-note">本地版需要同时运行前端和音频服务：npm start</span>
        <button className="primary-button" onClick={onClose}>
          开始创作 <ArrowRight size={17} />
        </button>
      </div>
    </Modal>
  );
}
