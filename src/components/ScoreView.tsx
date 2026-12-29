import { guitarStringAtY, openGuitarStrings } from '../lib/guitarTab';
import { signatureAt, lookupSymbol } from '../lib/staffSymbols';
import { engraveStaffSymbols } from '../lib/engraveStaffSymbols';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import abcjs from 'abcjs';
import type { AbcVisualParams, TuneObject } from 'abcjs';
import type { ScoreProject } from '../lib/types';
import type { Selection } from '../lib/editor';
import { beatsPerBar, pitchName, toAbc } from '../lib/music';
import { layoutOf } from '../lib/layout';
import { beatAtX, pitchAtStep, stepAtY, type BeatAnchor } from '../lib/mouseEntry';
import type { Clef } from '../lib/types';
import { alignEngravingArpeggios, alignEngravingNoteMarks, alignEngravingStaffNames, fitEngravingSystems, prepareEngravingTune, systemStaffMap } from '../lib/engraving';
import { readScoreSystems, scorePlayhead, type ScoreSystem } from '../lib/scorePlayhead';
import type { MeasureRange } from '../lib/scoreWindow';
import { overlapsUncertainSource } from './workspaceView';
import { showEntryPreview, type EntryPreview } from './scoreEntryPreview';
import { chordHeadSelector, markSelectedChordTone, tagChordHeads } from './scoreChordHeads';
import { drawListeningPins } from './listeningPins';
import type { ListeningMark } from '../lib/listeningMarks';

/** An explicit navigation gesture, independent of the continuously moving transport. */
export interface ScoreFocus {
  measure: number;
  partId?: string;
  noteId?: string;
  review?: boolean;
  highlight?: boolean;
}

interface Props {
  project: ScoreProject;
  visiblePartIds?: string[];
  selection?: Selection;
  entryPreview?: EntryPreview;
  beat: number;
  playing: boolean;
  followPlayback?: boolean;
  hideEmptyParts?: boolean;
  focus?: ScoreFocus;
  zoom: number;
  showConfidence: boolean;
  readingMode?: boolean;
  listeningMarks?: ListeningMark[];
  measureRange?: MeasureRange;
  onSelect: (selection: Selection, beat?: number, extend?: boolean, span?: boolean) => void;
  /** Click on an engraved chord symbol: its beat and its box on the surface, for an inline editor. */
  onChordClick?: (beat: number, box: { x: number; y: number; width: number; height: number }) => void;
  /** Absolutely positioned content drawn over the paper (surface coordinates), e.g. an inline editor. */
  overlay?: React.ReactNode;
  /** Note ids (part\0note) inside the active range, highlighted as a block. */
  rangeKeys?: Set<string>;
  /** Rubber-band selection: glyphs whose boxes intersect the dragged rectangle. */
  onRubberBand?: (hits: Array<{ partId: string; start: number }>) => void;
  /** Click-to-place entry: when set, clicks on empty staff space place a note there. */
  placement?: {
    grid: number;
    kind?: 'barline' | 'symbol';
    onPlace: (target: { partId: string; staffNumber: number; clef: Clef; midi: number; beat: number }) => void;
  };
}

export interface StaffHit {
  partId: string;
  staffNumber: number;
  clef: Clef;
  step: number;
  tabString?: number;
  midi: number;
  beat: number;
  /** Ghost marker position in surface pixels. */
  x: number;
  y: number;
}

interface GlyphSpan {
  node: SVGElement;
  start: number;
  end: number;
}

interface GlyphSpanIndex {
  span: GlyphSpan;
  maxEnd: number;
  left?: GlyphSpanIndex;
  right?: GlyphSpanIndex;
}

const mobileScoreQuery = '(max-width: 760px)';

const scoreAbcLayout = (mobile: boolean, measureRange?: MeasureRange) =>
  ({ barsPerSystem: mobile ? 2 : 4, staffSep: 37, systemSep: 34, measureRange });

function scoreVisualOptions(notation: HTMLElement, staffWidth: number): AbcVisualParams {
  return {
    add_classes: true,
    responsive: 'resize',
    expandToWidest: true,
    staffwidth: staffWidth,
    paddingtop: 0,
    paddingbottom: 30,
    paddingleft: 10,
    paddingright: 16,
    scale: 1,
    oneSvgPerLine: true,
    selectionColor: getComputedStyle(notation).getPropertyValue('--score-selection').trim() || '#b45a39',
    selectTypes: ['note'],
    format: {
      stretchlast: '1',
      titlefont: 'Newsreader 27',
      composerfont: 'DM Sans 11',
      voicefont: 'DM Sans 11',
      gchordfont: 'DM Sans 12',
      vocalfont: 'DM Sans 12',
      measurefont: 'DM Mono 9',
    },
  };
}

function revealInScore(scroll: HTMLElement, area: DOMRect, bounds: DOMRect, fixedTop?: number) {
  const margin = 14;
  const delta = (start: number, end: number, near: number, far: number) => {
    if (start < near + margin || end - start > far - near - 2 * margin) return start - near - margin;
    return Math.max(0, end - far + margin);
  };
  scroll.scrollTo({
    top: fixedTop ?? scroll.scrollTop + delta(bounds.top, bounds.bottom, area.top, area.bottom),
    left: scroll.scrollLeft + delta(bounds.left, bounds.right, area.left, area.right),
    behavior: 'instant',
  });
}

// A balanced tree ordered by start beat can skip both future notes and entire
// branches whose notes have already ended. Forward playback and seeks use the same lookup.
function indexGlyphSpans(spans: GlyphSpan[], first = 0, end = spans.length): GlyphSpanIndex | undefined {
  if (first >= end) return undefined;
  const middle = Math.floor((first + end) / 2);
  const span = spans[middle];
  const left = indexGlyphSpans(spans, first, middle);
  const right = indexGlyphSpans(spans, middle + 1, end);
  return { span, maxEnd: Math.max(span.end, left?.maxEnd ?? -Infinity, right?.maxEnd ?? -Infinity), left, right };
}

function collectSoundingGlyphs(index: GlyphSpanIndex | undefined, beat: number, sounding: Set<SVGElement>) {
  if (!index || beat >= index.maxEnd) return;
  collectSoundingGlyphs(index.left, beat, sounding);
  if (beat < index.span.start) return;
  if (beat < index.span.end) sounding.add(index.span.node);
  collectSoundingGlyphs(index.right, beat, sounding);
}

interface PlaybackViewport {
  system: ScoreSystem;
  scroll: HTMLElement;
  originX: number;
  scaleX: number;
  width: number;
}

export default function ScoreView({
  project,
  visiblePartIds,
  selection,
  entryPreview,
  beat,
  playing,
  followPlayback = true,
  hideEmptyParts = false,
  focus,
  zoom,
  showConfidence,
  readingMode = false,
  listeningMarks,
  measureRange,
  onSelect,
  rangeKeys,
  onRubberBand,
  placement,
  onChordClick,
  overlay,
}: Props) {
  const container = useRef<HTMLDivElement>(null);
  const tune = useRef<TuneObject | null>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  // abcjs' click callback does not expose modifier keys; track Shift ourselves.
  const shiftDown = useRef(false);
  const altDown = useRef(false);
  const [band, setBand] = useState<{ x0: number; y0: number; x1: number; y1: number }>();
  const bandStart = useRef<{ x: number; y: number; active: boolean }>(undefined);
  const [ghost, setGhost] = useState<StaffHit>();
  const chordPress = useRef<{ el: SVGElement; x: number; y: number }>(undefined);
  const [error, setError] = useState('');
  const [renderVersion, setRenderVersion] = useState(0);
  const playbackViewport = useRef<PlaybackViewport>(undefined);
  const playbackNotation = useRef<{
    glyphs?: GlyphSpanIndex;
    sounding: Set<SVGElement>;
    systems: ScoreSystem[];
    line: SVGLineElement;
    active?: ScoreSystem;
  }>(undefined);
  const [width, setWidth] = useState(1000);
  const [engravedWidth, setEngravedWidth] = useState(0);
  const [mobile, setMobile] = useState(() => typeof window !== 'undefined' && window.matchMedia(mobileScoreQuery).matches);
  const singlePart = visiblePartIds?.length === 1;
  const listening = listeningMarks !== undefined;
  const [fitWidth, setFitWidth] = useState<number>();
  // The paper scales the whole SVG. Keep the engraving width independent of
  // the review sidebar so a sparse opening and a dense chorus share a margin.
  const staffWidth = mobile ? (singlePart ? 300 : 425) : listening
    ? (project.parts.length >= 7 ? 1390 : 1060) : Math.max(650, Math.min(1120, width - 48));
  const notationProject = useMemo(
    () => ({
      ...project,
      title: '',
      composer: '',
      updatedAt: '',
      originalAudio: undefined,
      parts: project.parts.map((part) => ({
        ...part,
        name: mobile ? part.shortName : part.name.split(' · ')[0],
        muted: false,
        solo: false,
        volume: 1,
        pan: 0,
      })),
    }),
    [project, mobile],
  );
  // Mixing is independent of engraving; moving a fader must not rebuild the score.
  const signature = useMemo(() => JSON.stringify(notationProject), [notationProject]);
  const visibleSignature = visiblePartIds?.join('|');
  const firstMeasure = measureRange?.start;
  const lastMeasure = measureRange?.end;
  const renderData = useMemo(() => {
    try {
      return {
        result: toAbc(
          notationProject,
          visiblePartIds?.filter((id) => project.parts.some((part) => part.id === id)),
          scoreAbcLayout(mobile, measureRange),
        ),
        error: '',
      };
    } catch (cause) {
      return { result: undefined, error: cause instanceof Error ? cause.message : '乐谱数据无效。' };
    }
  }, [signature, visibleSignature, mobile, firstMeasure, lastMeasure]);
  const abcResult = renderData.result;
  const noteLookup = useMemo(
    () =>
      new Map(
        project.parts.flatMap((part) =>
          part.notes.map((note) => [`${part.id}\0${note.id}`, { note, part }] as const),
        ),
      ),
    [project],
  );

  useLayoutEffect(() => {
    const media = window.matchMedia(mobileScoreQuery);
    const update = () => setMobile(media.matches);
    media.addEventListener('change', update);
    update();
    return () => media.removeEventListener('change', update);
  }, []);

  useLayoutEffect(() => {
    const scroll = container.current?.closest<HTMLElement>('.score-scroll');
    const paper = container.current?.closest<HTMLElement>('.score-paper');
    if (!scroll || !paper) return;
    const workspace = scroll.closest('.app-shell');
    // The current paper can scale to fit workspace panels without replacing its
    // SVGs. Only a change to the workspace's outer width calls for new spacing.
    let lastOuterWidth: number | undefined;
    const observer = new ResizeObserver((entries) => {
      const outerWidth = Math.floor(entries[0].contentRect.width);
      if (outerWidth === lastOuterWidth) return;
      lastOuterWidth = outerWidth;
      const paperStyle = getComputedStyle(paper);
      const maxWidth = Number.parseFloat(paperStyle.getPropertyValue('--paper-limit')) || Infinity;
      const insets = Number.parseFloat(paperStyle.paddingLeft) + Number.parseFloat(paperStyle.paddingRight)
        + Number.parseFloat(paperStyle.borderLeftWidth) + Number.parseFloat(paperStyle.borderRightWidth);
      const scrollStyle = getComputedStyle(scroll);
      const available = scroll.clientWidth - Number.parseFloat(scrollStyle.paddingLeft) - Number.parseFloat(scrollStyle.paddingRight);
      const value = Math.floor(Math.min(available, maxWidth) - insets);
      setWidth((previous) => (Math.abs(previous - value) > 5 ? value : previous));
    });
    observer.observe(workspace ?? scroll);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    container.current?.closest<HTMLElement>('.score-scroll')?.scrollTo({ top: 0 });
  }, [project.id, firstMeasure]);

  useLayoutEffect(() => {
    const notation = container.current;
    const scroll = notation?.closest<HTMLElement>('.score-scroll');
    if (!notation || !scroll) return;
    const observer = new ResizeObserver(() => { playbackViewport.current = undefined; });
    observer.observe(notation);
    observer.observe(scroll);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    // A preview uses coordinates from one engraving and one placement grid.
    setGhost(undefined);
  }, [project.id, abcResult, staffWidth, placement?.grid, placement?.kind]);

  useLayoutEffect(() => {
    const notation = container.current;
    if (!notation) return;
    if (!abcResult) {
      notation.replaceChildren();
      setError('');
      setEngravedWidth(0);
      return;
    }
    try {
      setError('');
      // abcjs empties the notation before measuring the replacement SVGs.
      // That intermediate layout clamps a long score's scroll offsets to zero.
      const viewport = notation.closest<HTMLElement>('.score-scroll');
      const previousTop = viewport?.scrollTop ?? 0;
      const previousLeft = viewport?.scrollLeft ?? 0;
      const middle = viewport && viewport.getBoundingClientRect().top + viewport.clientHeight / 2;
      const visibleSystem = previousTop && middle
        ? [...notation.querySelectorAll<SVGSVGElement>(':scope > div > svg')].find(svg => svg.getBoundingClientRect().bottom >= middle)
        : undefined;
      const oldTop = visibleSystem?.getBoundingClientRect().top;
      const measure = visibleSystem?.dataset.firstMeasure;
      const rendered = abcjs.renderAbc(notation, abcResult.abc, {
        ...scoreVisualOptions(notation, staffWidth),
        afterParsing: (tune) => prepareEngravingTune(tune, abcResult, hideEmptyParts),
        clickListener: (element, _tune, _classes, analysis, _drag, mouseEvent?: MouseEvent) => {
          if (element.startChar === undefined) return;
          const mapped = abcResult.noteMap[element.startChar] ?? abcResult.writtenRests?.[element.startChar];
          const extend = Boolean(mouseEvent?.shiftKey ?? shiftDown.current);
          const span = Boolean(mouseEvent?.altKey ?? altDown.current);
          const segment = abcResult.noteSegments?.[element.startChar];
          const head = mouseEvent?.target instanceof Element
            ? mouseEvent.target.closest<SVGElement>('[data-chord-note-id]') : undefined;
          const noteId = head && analysis.selectableElement.contains(head) ? head.dataset.chordNoteId : undefined;
          if (mapped) onSelectRef.current(noteId && segment?.noteIds.includes(noteId) ? { ...mapped, noteId } : mapped,
            segment?.measured?.start ?? segment?.start ?? abcResult.writtenRests?.[element.startChar]?.writtenRest.start, extend, span);
        },
        ariaLabel: listeningMarks
          ? `${project.title}，听评五线谱。点击音符定位并选择一位歌手。`
          : `${project.title}，可交互五线谱。点击音符编辑，键盘上下键改变音高。`,
      });
      tune.current = rendered[0] ?? null;
      const systems = [...notation.querySelectorAll<SVGSVGElement>('svg')];
      // abcjs places multi-voice staff names above their staff; recentre on the staff itself.
      alignEngravingStaffNames(systems);
      alignEngravingArpeggios(systems, tune.current, abcResult);
      alignEngravingNoteMarks(systems, tune.current, abcResult);
      engraveStaffSymbols(systems, tune.current, abcResult, project, measureRange);
      const boxes = fitEngravingSystems(systems);
      setEngravedWidth(Math.ceil(Math.max(0, ...boxes.map((box) => box.width))));
      // Mark systems that start because of a forced line or page break.
      const layout = layoutOf(project);
      for (const [index, svg] of systems.entries()) {
        const startBar = abcResult.systemMeasures?.[index];
        if (startBar) svg.dataset.firstMeasure = String(startBar);
        svg.dataset.break = startBar && layout.pageBreaks.includes(startBar)
          ? 'page'
          : startBar && layout.systemBreaks.includes(startBar)
            ? 'system'
            : '';
        svg.setAttribute(
          'aria-label',
          `${project.title}，第 ${abcResult.systemMeasures?.[index] ?? (firstMeasure ?? 1) + index * (mobile ? 2 : 4)} 小节起`,
        );
      }
      const selectables = tune.current?.getSelectableArray() ?? [];
      const selectableByNode = new Map(selectables.map((item) => [item.svgEl, item.absEl]));
      for (const item of selectables) {
        const character = item.absEl?.abcelem?.startChar;
        if (character === undefined || !item.svgEl) continue;
        const generated = abcResult.writtenRests?.[character];
        if (generated) {
          const { writtenRest } = generated;
          item.svgEl.dataset.writtenRestId = generated.noteId;
          item.svgEl.dataset.partId = generated.partId;
          item.svgEl.dataset.start = String(writtenRest.start);
          item.svgEl.dataset.end = String(writtenRest.start + writtenRest.duration);
          item.svgEl.setAttribute('data-testid', 'score-written-rest');
          continue;
        }
        const mapped = abcResult.noteMap[character];
        if (!mapped || !item.svgEl) continue;
        item.svgEl.dataset.noteId = mapped.noteId;
        item.svgEl.dataset.partId = mapped.partId;
        const found = noteLookup.get(`${mapped.partId}\0${mapped.noteId}`);
        const segment = abcResult.noteSegments?.[character];
        if (found) {
          item.svgEl.dataset.start = String(segment?.start ?? found.note.start);
          item.svgEl.dataset.end = String(
            segment ? segment.start + segment.duration : found.note.start + found.note.duration,
          );
          if (segment) {
            item.svgEl.dataset.noteIds = JSON.stringify(segment.noteIds);
            item.svgEl.dataset.exactSegment = 'true';
            tagChordHeads(item.svgEl, item.absEl.abcelem.pitches, segment.noteIds);
            if (segment.measured) {
              item.svgEl.dataset.playbackStart = String(segment.measured.start);
              item.svgEl.dataset.playbackEnd = String(segment.measured.start + segment.measured.duration);
            }
          }
          if (found.note.confidence !== undefined && found.note.confidence < 0.6)
            item.svgEl.classList.add('low-confidence');
          if (
            overlapsUncertainSource(
              project,
              mapped.partId,
              segment?.start ?? found.note.start,
              segment?.duration ?? found.note.duration,
            )
          ) {
            item.svgEl.classList.add('uncertain-note');
            item.svgEl.dataset.uncertain = 'true';
          }
          item.svgEl.style.setProperty('--part-color', found.part.color);
          item.svgEl.setAttribute('data-testid', 'score-note');
        }
      }
      const occurrences = new Map<string, SVGElement[]>();
      const noteNodes = notation.querySelectorAll<SVGElement>('[data-note-id]');
      for (const node of noteNodes) {
        const key = `${node.dataset.partId}\0${node.dataset.noteId}`;
        const elements = occurrences.get(key) ?? [];
        elements.push(node);
        occurrences.set(key, elements);
      }
      // One event can be engraved as tied glyphs. Light only the time span of
      // each glyph, not all systems containing the underlying held note.
      for (const elements of occurrences.values()) {
        if (elements.length < 2 || elements.every((node) => node.dataset.exactSegment === 'true')) continue;
        const originalStart = Number(elements[0].dataset.start);
        let cursor = originalStart;
        for (const node of elements) {
          const element = selectableByNode.get(node);
          const raw = (element?.durationClass ?? element?.duration ?? 0) * 4;
          const triplet = element?.abcelem.tripletMultiplier ?? 1;
          const end = Math.min(Number(node.dataset.end), cursor + raw * triplet);
          if (end > cursor) {
            node.dataset.start = String(cursor);
            node.dataset.end = String(end);
            cursor = end;
          }
        }
      }
      // Chord symbols live in the silent harmony lane; tag each with its beat so a click can edit it.
      if (abcResult.harmonyVoiceId && abcResult.staffMap) {
        const harmony = abcResult.harmonyVoiceId;
        const bar = beatsPerBar(project);
        systems.forEach((svg, system) => {
          const first = (abcResult.systemMeasures?.[system] ?? (firstMeasure ?? 1) + system * (mobile ? 2 : 4)) - 1;
          const lane = systemStaffMap(tune.current, abcResult, system).flatMap(staff => staff.voiceIds).indexOf(harmony);
          // abcjs gives each chord text's measure (m) but not its beat inside the bar; take
          // the chords of that bar in order, the same order abcjs draws them.
          const perBar = new Map<number, SVGElement[]>();
          for (const text of svg.querySelectorAll<SVGElement>(`.abcjs-chord.abcjs-v${lane}`)) {
            const m = Number(/abcjs-m(\d+)/.exec(text.getAttribute('class') ?? '')?.[1]);
            perBar.set(m, [...(perBar.get(m) ?? []), text]);
          }
          for (const [m, texts] of perBar) {
            const from = (first + m) * bar;
            const here = project.chords.filter((chord) => chord.start >= from - 1e-6 && chord.start < from + bar - 1e-6);
            texts
              .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
              .forEach((text, index) => {
                if (!here[index]) return;
                text.dataset.chordBeat = String(here[index].start);
                text.setAttribute('data-testid', 'score-chord');
                text.setAttribute('role', 'button');
                text.setAttribute('aria-label', `和弦 ${here[index].symbol}，点击编辑`);
              });
          }
        });
      }
      const spans: GlyphSpan[] = [];
      for (const node of noteNodes) {
        // Preserve the existing early attack and release used by the playhead.
        const start = Number(node.dataset.playbackStart ?? node.dataset.start) - 0.03;
        const end = Number(node.dataset.playbackEnd ?? node.dataset.end) - 0.025;
        if (Number.isFinite(start) && Number.isFinite(end) && start < end) spans.push({ node, start, end });
      }
      spans.sort((a, b) => a.start - b.start);
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      line.classList.add('score-playhead-line');
      line.setAttribute('aria-hidden', 'true');
      line.setAttribute('data-testid', 'score-playhead');
      playbackNotation.current = {
        glyphs: indexGlyphSpans(spans),
        sounding: new Set(),
        systems: readScoreSystems(systems, tune.current, abcResult, project, measureRange),
        line,
      };
      if (viewport && (previousTop || previousLeft)) {
        const replacement = measure && systems.find(svg => svg.dataset.firstMeasure === measure);
        const top = replacement && oldTop !== undefined
          ? viewport.scrollTop + replacement.getBoundingClientRect().top - oldTop : previousTop;
        viewport.scrollTo({ top, left: previousLeft, behavior: 'instant' });
      }
      setRenderVersion((value) => value + 1);
    } catch (cause) {
      if (import.meta.env.DEV) console.error('Score engraving failed', cause);
      setError(cause instanceof Error ? cause.message : '乐谱渲染失败，请检查音符数据。');
    }
    return () => {
      const playback = playbackNotation.current;
      playback?.active?.svg.removeAttribute('data-playing-system');
      playback?.line.remove();
      for (const glyph of playback?.sounding ?? []) glyph.classList.remove('sounding-note');
      playbackViewport.current = undefined;
      playbackNotation.current = undefined;
      tune.current = null;
    };
  }, [abcResult, staffWidth, mobile, firstMeasure, hideEmptyParts]);

  useLayoutEffect(() => {
    const playback = playbackNotation.current;
    if (!listeningMarks?.length || !abcResult || !playback) return;
    return drawListeningPins(listeningMarks, playback.systems, project, tune.current, abcResult);
  }, [listeningMarks, renderVersion, project, abcResult]);

  // In the review room, 100% fits a complete system, including the last
  // singer. Use a single scale across the score so the lines don't jump.
  useLayoutEffect(() => {
    const scroll = container.current?.closest<HTMLElement>('.score-scroll');
    const systems = playbackNotation.current?.systems;
    if (!listening || !scroll || !systems?.length) return;
    const ratio = Math.max(...systems.map(({svg}) => svg.viewBox.baseVal.height / svg.viewBox.baseVal.width));
    const fit = () => setFitWidth(Math.max(mobile ? 310 : 540, Math.floor((scroll.clientHeight - 44) / ratio)));
    const observer = new ResizeObserver(fit);
    observer.observe(scroll);
    fit();
    return () => observer.disconnect();
  }, [listening, renderVersion, mobile]);

  useLayoutEffect(() => {
    const notation = container.current;
    const systems = playbackNotation.current?.systems;
    if (!entryPreview || !notation || !systems) return;
    let restore: (() => void) | undefined;
    const frame = requestAnimationFrame(() => {
      try {
        restore = showEntryPreview(entryPreview, {
          notation,
          systems,
          project: notationProject,
          hideEmptyParts,
          partIds: visiblePartIds?.filter(id => project.parts.some(part => part.id === id)),
          layout: scoreAbcLayout(mobile, measureRange),
          visual: scoreVisualOptions(notation, staffWidth),
        });
      } catch (cause) {
        if (import.meta.env.DEV) console.warn('Score entry preview could not be engraved', cause);
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      restore?.();
    };
  }, [entryPreview, notationProject, hideEmptyParts, renderVersion, staffWidth, mobile, visibleSignature, firstMeasure, lastMeasure]);

  useEffect(() => {
    const nodes = container.current?.querySelectorAll<SVGElement>('[data-note-id], [data-written-rest-id]');
    let selectedGlyph: SVGElement | undefined;
    nodes?.forEach((node) => {
      const selected =
        node.dataset.partId === selection?.partId &&
        ((node.dataset.noteId ?? node.dataset.writtenRestId) === selection?.noteId ||
          Boolean(
            selection &&
            node.dataset.noteIds &&
            (JSON.parse(node.dataset.noteIds) as string[]).includes(selection.noteId),
          ));
      node.classList.toggle('selected-note', selected);
      if (selected || node.classList.contains('selected-chord')) markSelectedChordTone(node, selected ? selection?.noteId : undefined);
      if (selected && (!selectedGlyph || (beat >= Number(node.dataset.start) && beat < Number(node.dataset.end))))
        selectedGlyph = node;
    });
    // Keep keyboard selection visible on a low staff when it crosses into a new window.
    const scroll = container.current?.closest<HTMLElement>('.score-scroll');
    if (!scroll || !selectedGlyph || playing || focus) return;
    const bounds = (selectedGlyph.querySelector('.selected-chord-tone') ?? selectedGlyph).getBoundingClientRect();
    const area = scroll.getBoundingClientRect();
    revealInScore(scroll, area, bounds);
  }, [selection, renderVersion]);

  const jump = useRef<{ focus: ScoreFocus; until: number } | undefined>(undefined);
  useEffect(() => {
    if (!focus) return;
    const system = playbackNotation.current?.systems.find(item => item.firstBar <= focus.measure && focus.measure <= item.lastBar);
    const scroll = container.current?.closest<HTMLElement>('.score-scroll');
    if (!system || !scroll) return;
    const area = scroll.getBoundingClientRect();
    const anchors = system.anchors[focus.measure - system.firstBar];
    const x = anchors[0].x;
    const end = anchors[anchors.length - 1].x;
    const owners = abcResult ? systemStaffMap(tune.current, abcResult, abcResult.systemMeasures?.indexOf(system.firstBar) ?? -1)
      .flatMap(staff => staff.voiceIds.map(() => staff.partId)) : [];
    const staves = [...system.svg.querySelectorAll<SVGGElement>('g.abcjs-staff')].filter(staff => {
      const voice = Number(/\babcjs-v(\d+)/.exec(staff.getAttribute('class') ?? '')?.[1]);
      return owners[voice] === focus.partId;
    });
    const boxes = staves.map(staff => staff.getBBox());
    const y = boxes.length ? Math.min(...boxes.map(b => b.y)) - 8 : system.top;
    const bottom = boxes.length ? Math.max(...boxes.map(b => b.y + b.height)) + 8 : system.bottom;
    const svg = system.svg;
    const marker = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    marker.setAttribute('x', String(x - 3));
    marker.setAttribute('y', String(y));
    marker.setAttribute('width', String(Math.max(1, end - x + 2)));
    marker.setAttribute('height', String(bottom - y));
    marker.setAttribute('aria-hidden', 'true');
    // Keep the original deadline if engraving or resizing replaces this SVG.
    if (focus.highlight && jump.current?.focus !== focus) {
      jump.current = { focus, until: performance.now() + 850 };
    }
    const remaining = jump.current?.focus === focus ? Math.max(0, jump.current.until - performance.now()) : 0;
    marker.classList.add(focus.review ? 'score-review-region' : 'score-jump-region');
    marker.dataset.measure = String(focus.measure);
    if (focus.partId) marker.dataset.partId = focus.partId;
    if (!focus.review && !remaining) marker.style.visibility = 'hidden';
    let removal: number | undefined;
    svg.prepend(marker);
    const bar = beatsPerBar(project);
    const start = (focus.measure - 1) * bar;
    const glyph = focus.noteId ? [...svg.querySelectorAll<SVGElement>('.selected-note')].find(node =>
      Number(node.dataset.end) > start + 0.000001 && Number(node.dataset.start) < start + bar - 0.000001,
    ) : undefined;
    const head = focus.noteId ? glyph?.querySelector(chordHeadSelector(focus.noteId)) : undefined;
    const bounds = (head || glyph || marker).getBoundingClientRect();
    if (focus.review) {
      const margin = 30;
      const offscreen = bounds.top < area.top + margin || bounds.bottom > area.bottom - margin;
      const centered = scroll.scrollTop + (bounds.top + bounds.bottom - area.top - area.bottom) / 2;
      revealInScore(scroll, area, bounds, offscreen ? centered : undefined);
    }
    else {
      // An explicit bar jump also works with playback paused or Follow switched off.
      const systemTop = focus.measure === 1 ? 0 : scroll.scrollTop + svg.getBoundingClientRect().top - area.top - 20;
      revealInScore(scroll, area, bounds, systemTop);
      if (remaining) {
        marker.style.animationDelay = (remaining - 850) + 'ms';
        removal = window.setTimeout(() => marker.remove(), remaining);
      } else marker.remove();
    }
    return () => {
      window.clearTimeout(removal);
      marker.remove();
    };
  }, [focus, renderVersion, abcResult]);

  useEffect(() => {
    container.current?.querySelectorAll<SVGElement>('[data-note-id]').forEach((node) => {
      const ids: string[] = node.dataset.noteIds ? JSON.parse(node.dataset.noteIds) : [node.dataset.noteId];
      node.classList.toggle(
        'range-note',
        Boolean(rangeKeys?.size && ids.some((id) => rangeKeys.has(`${node.dataset.partId}\0${id}`))),
      );
    });
  }, [rangeKeys, renderVersion]);

  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      shiftDown.current = event.shiftKey;
      altDown.current = event.altKey;
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', down);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', down);
    };
  }, []);

  // Click-to-place: find the staff under the pointer (with ledger room) and the beat from
  // the x positions of engraved attacks and barlines in the same system.
  const staffHit = (clientX: number, clientY: number, surface: DOMRect): StaffHit | undefined => {
    if (!placement || !container.current || !abcResult?.staffMap) return undefined;
    const systems = [...container.current.querySelectorAll<SVGSVGElement>(':scope > div > svg')];
    let best: { distance: number; svg: SVGSVGElement; index: number; top: number; bottom: number; owner: Pick<StaffHit, 'partId' | 'staffNumber' | 'clef'> } | undefined;
    systems.forEach((svg, index) => {
      const voiceOwner = systemStaffMap(tune.current, abcResult, index).flatMap(staff => staff.voiceIds.map(() => staff));
      for (const staff of svg.querySelectorAll<SVGGElement>('.abcjs-staff')) {
        const voice = Number(/abcjs-v(\d+)/.exec(staff.getAttribute('class') ?? '')?.[1]);
        const owner = voiceOwner[voice];
        const lines = [...staff.querySelectorAll('path:not([data-tab-sixth])')].map((line) => line.getBoundingClientRect());
        if (!owner || lines.length < 2) continue;
        const sixthString = [...staff.querySelectorAll('[data-tab-sixth]')]
          .map(line => line.getBoundingClientRect()).find(box => clientX >= box.left && clientX <= box.right);
        const top = lines[0].top + lines[0].height / 2;
        const base = sixthString ?? lines.at(-1)!;
        const bottom = base.top + base.height / 2;
        const left = Math.min(...lines.map((line) => line.left));
        const right = Math.max(...lines.map((line) => line.right));
        const reach = ((bottom - top) / 8) * 7; // up to three ledger lines
        const horizontalMargin = placement.kind === 'barline' ? 5 : 0;
        if (clientX < left - horizontalMargin || clientX > right + horizontalMargin ||
            clientY < top - reach || clientY > bottom + reach) continue;
        const distance = clientY < top ? top - clientY : clientY > bottom ? clientY - bottom : 0;
        if (!best || distance < best.distance) best = { distance, svg, index, top, bottom, owner };
      }
    });
    if (!best) return undefined;
    const bar = beatsPerBar(project);
    const hitSvg = best.svg;
    const scoreSystem = playbackNotation.current?.systems.find(system => system.svg === hitSvg);
    const firstBar = (scoreSystem?.firstBar ?? abcResult.systemMeasures?.[best.index] ??
      (firstMeasure ?? 1) + best.index * (mobile ? 2 : 4)) - 1;
    if (placement.kind === 'barline') {
      // A fixed meter supports an insertion on the printed boundary. Rhythmic snapping
      // inside a measure would silently insert a full measure at a different time.
      let closest: { measure: number; x: number; distance: number } | undefined;
      for (const stroke of best.svg.querySelectorAll<SVGPathElement>('.abcjs-bar path[data-name="bar"]')) {
        const group = stroke.closest('.abcjs-bar');
        const index = Number(/\babcjs-m(\d+)\b/.exec(group?.getAttribute('class') ?? '')?.[1]);
        if (!Number.isFinite(index)) continue;
        const bounds = stroke.getBoundingClientRect();
        const x = bounds.left + bounds.width / 2;
        const distance = Math.abs(clientX - x);
        if (bounds.height < 5 || distance > 5 || clientY < bounds.top - 3 || clientY > bounds.bottom + 3) continue;
        if (!closest || distance < closest.distance) closest = { measure: firstBar + index + 1, x, distance };
      }
      if (!closest || closest.measure > project.measures) return undefined;
      return { ...best.owner, step: 0, midi: 60, beat: closest.measure * bar,
        x: closest.x - surface.left, y: (best.top + best.bottom) / 2 - surface.top };
    }
    const anchors: BeatAnchor[] = [];
    for (const node of best.svg.querySelectorAll<SVGElement>('[data-note-id]')) {
      const head = node.querySelector('[data-tab-fret]') ?? node.querySelector('.abcjs-notehead, .abcjs-rest') ?? node;
      const r = head.getBoundingClientRect();
      if (r.width) anchors.push({ x: r.left + r.width / 2, beat: Number(node.dataset.start) });
    }
    for (const line of best.svg.querySelectorAll<SVGElement>('.abcjs-bar')) {
      const m = Number(/abcjs-m(\d+)/.exec(line.getAttribute('class') ?? '')?.[1]);
      const r = line.getBoundingClientRect();
      if (Number.isFinite(m) && r.height) anchors.push({ x: r.left + r.width / 2, beat: (firstBar + m + 1) * bar });
    }
    // System start: after the clef / key / time signature (abcjs "staff-extra"), at the first bar's start.
    const extras = [...best.svg.querySelectorAll<SVGElement>('.abcjs-staff-extra')]
      .filter(item => !/\babcjs-m[1-9]\d*\b/.test(item.getAttribute('class') ?? ''))
      .map(item => item.getBoundingClientRect().right);
    const initialStaff = best.svg.querySelector('.abcjs-staff')?.getBoundingClientRect();
    if (extras.length || initialStaff)
      anchors.push({ x: extras.length ? Math.max(...extras) + 4 : initialStaff!.left + 12, beat: firstBar * bar });
    const beat = beatAtX(anchors, clientX, placement.grid);
    if (beat === undefined) return undefined;
    const owner = best.owner;
    const ownerPart = project.parts.find(p => p.id === owner.partId);
    const staffMark = ownerPart && signatureAt(ownerPart, best.owner.staffNumber, beat, 'clefs');
    const keyMark = ownerPart && signatureAt(ownerPart, best.owner.staffNumber, beat, 'key-signatures');
    const key = keyMark ? lookupSymbol(keyMark.tool)!.notation : project.key;
    const clef = staffMark ? lookupSymbol(staffMark.tool)!.notation : best.owner.clef;
    if (clef === 'percussion' && !placement.kind) return undefined;
    const tabString = clef === 'tab' ? guitarStringAtY(clientY, best.top, best.bottom) : undefined;
    const step = tabString ?? stepAtY(clientY, best.top, best.bottom);
    return {
      ...best.owner,
      step,
      tabString,
      midi: tabString === undefined ? pitchAtStep(clef as Clef | 'tenor', step, key) : openGuitarStrings[tabString],
      beat,
      x: clientX - surface.left,
      y: best.top + step * (best.bottom - best.top) / (tabString === undefined ? 8 : 5) - surface.top,
    };
  };

  // Rubber band: drag on empty paper (not on a note) to select whole bars of the staves crossed.
  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    shiftDown.current = event.shiftKey;
    altDown.current = event.altKey;
    const chordText = (event.target as Element).closest<SVGElement>('[data-chord-beat]');
    chordPress.current =
      chordText && onChordClick && event.button === 0 ? { el: chordText, x: event.clientX, y: event.clientY } : undefined;
    if (placement && event.button === 0 && !(event.target as Element).closest('[data-note-id]')) {
      const hit = staffHit(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect());
      if (hit) {
        event.preventDefault();
        placement.onPlace(hit);
        return;
      }
    }
    if (!onRubberBand || event.button !== 0 || (event.target as Element).closest('[data-note-id], [data-written-rest-id]')) return;
    const box = event.currentTarget.getBoundingClientRect();
    bandStart.current = { x: event.clientX - box.left, y: event.clientY - box.top, active: false };
  };
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (placement && !bandStart.current) {
      const hit = (event.target as Element).closest('[data-note-id]')
        ? undefined
        : staffHit(event.clientX, event.clientY, event.currentTarget.getBoundingClientRect());
      setGhost((previous) =>
        previous?.beat === hit?.beat && previous?.midi === hit?.midi && previous?.partId === hit?.partId ? previous : hit,
      );
    }
    const start = bandStart.current;
    if (!start) return;
    const box = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - box.left;
    const y = event.clientY - box.top;
    if (!start.active && Math.hypot(x - start.x, y - start.y) < 6) return;
    if (!start.active) event.currentTarget.setPointerCapture(event.pointerId);
    start.active = true;
    setBand({ x0: Math.min(start.x, x), y0: Math.min(start.y, y), x1: Math.max(start.x, x), y1: Math.max(start.y, y) });
  };
  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = bandStart.current;
    bandStart.current = undefined;
    if (!start?.active || !band || !container.current) {
      setBand(undefined);
      return;
    }
    const origin = event.currentTarget.getBoundingClientRect();
    const hits: Array<{ partId: string; start: number }> = [];
    container.current.querySelectorAll<SVGElement>('[data-note-id]').forEach((node) => {
      const r = node.getBoundingClientRect();
      const left = r.left - origin.left;
      const top = r.top - origin.top;
      if (left < band.x1 && left + r.width > band.x0 && top < band.y1 && top + r.height > band.y0)
        hits.push({ partId: node.dataset.partId!, start: Number(node.dataset.start) });
    });
    setBand(undefined);
    onRubberBand?.(hits);
  };

  useEffect(() => {
    const playback = playbackNotation.current;
    const engravedTune = tune.current;
    if (!abcResult || !playback || !engravedTune || document.fonts.status === 'loaded') return;
    let live = true;
    void document.fonts.ready.then(() => {
      if (!live || !container.current || playbackNotation.current !== playback) return;
      const systems = [...container.current.querySelectorAll<SVGSVGElement>(':scope > div > svg')];
      alignEngravingStaffNames(systems);
      alignEngravingArpeggios(systems, engravedTune, abcResult);
      alignEngravingNoteMarks(systems, engravedTune, abcResult);
      engraveStaffSymbols(systems, engravedTune, abcResult, project, measureRange);
      // Keep the cursor out of the ink bounds used to fit the SVGs.
      playback.line.remove();
      const boxes = fitEngravingSystems(systems);
      setEngravedWidth(Math.ceil(Math.max(0, ...boxes.map((box) => box.width))));
      playback.systems = readScoreSystems(systems, engravedTune, abcResult, project, measureRange);
      playbackViewport.current = undefined;
      setRenderVersion((value) => value + 1);
    });
    return () => {
      live = false;
    };
  }, [abcResult, staffWidth]);

  useLayoutEffect(() => {
    playbackViewport.current = undefined;
  }, [readingMode, zoom, renderVersion]);

  useLayoutEffect(() => {
    const notation = playbackNotation.current;
    if (!notation) return;
    const sounding = new Set<SVGElement>();
    if (playing && Number.isFinite(beat)) collectSoundingGlyphs(notation.glyphs, beat, sounding);
    for (const node of notation.sounding) {
      if (!sounding.has(node)) node.classList.remove('sounding-note');
    }
    for (const node of sounding) {
      if (!notation.sounding.has(node)) node.classList.add('sounding-note');
    }
    notation.sounding = sounding;
    const position = scorePlayhead(notation.systems, beat, project);
    const system = position?.system;
    if (notation.active !== system) {
      notation.active?.svg.removeAttribute('data-playing-system');
      notation.active = system;
    }
    if (!position || !system || !system.svg.isConnected) {
      notation.line.remove();
      playbackViewport.current = undefined;
      return;
    }
    if (notation.line.parentNode !== system.svg) {
      system.svg.dataset.playingSystem = 'true';
      notation.line.setAttribute('y1', String(system.top));
      notation.line.setAttribute('y2', String(system.bottom));
      system.svg.appendChild(notation.line);
    }
    const x = String(position.x);
    if (notation.line.getAttribute('x1') !== x) {
      notation.line.setAttribute('x1', x);
      notation.line.setAttribute('x2', x);
    }
    if (!playing || !followPlayback) {
      playbackViewport.current = undefined;
      return;
    }

    // Read only the active system when playback reaches it or the viewport is
    // resized. The cached SVG transform also handles horizontally panned paper.
    let viewport = playbackViewport.current;
    let top: number | undefined;
    if (viewport?.system !== system) {
      const scroll = system.svg.closest<HTMLElement>('.score-scroll');
      const view = system.svg.viewBox.baseVal;
      if (!scroll?.clientWidth || !scroll.clientHeight || !view.width || !view.height) return;
      const area = scroll.getBoundingClientRect();
      const bounds = system.svg.getBoundingClientRect();
      const scaleY = bounds.height / view.height;
      const staffTop = bounds.top - area.top - scroll.clientTop + (system.top - view.y) * scaleY;
      const staffBottom = staffTop + (system.bottom - system.top) * scaleY;
      const margin = 16;
      const staffFits = staffBottom - staffTop <= scroll.clientHeight - margin * 2;
      if (staffTop < margin || staffTop >= scroll.clientHeight - margin || (staffFits && staffBottom > scroll.clientHeight - margin)) {
        top = scroll.scrollTop + staffTop - margin;
      }
      const scaleX = bounds.width / view.width;
      viewport = {
        system,
        scroll,
        width: scroll.clientWidth,
        scaleX,
        originX: bounds.left - area.left - scroll.clientLeft + scroll.scrollLeft - view.x * scaleX,
      };
      playbackViewport.current = viewport;
    }
    const { scroll, width, originX, scaleX } = viewport;
    let left: number | undefined;
    const cursorX = originX + position.x * scaleX - scroll.scrollLeft;
    if (cursorX < 0 || cursorX > width) {
      left = scroll.scrollLeft + cursorX - Math.min(100, width / 4);
    }
    if (top !== undefined || left !== undefined) scroll.scrollTo({ top, left, behavior: 'instant' });
  }, [beat, playing, followPlayback, renderVersion, project, abcResult, readingMode, zoom]);

  const measure = Math.min(project.measures, Math.floor(beat / beatsPerBar(project)) + 1);
  // Dense systems can exceed the requested staff width on any screen. Pan the
  // score instead of shrinking every staff to the widest system's ratio.
  const minimumWidth = Math.max(mobile ? (singlePart ? 330 : 465) : 690, engravedWidth + (mobile ? 36 : 60));
  return (
    <div
      className={`score-paper ${showConfidence ? 'show-confidence' : ''} ${readingMode ? 'reading-score' : ''}`}
      style={{
        width: `${zoom}%`,
        minWidth: `${(listening ? (mobile ? 320 : 530) : minimumWidth) * zoom / 100}px`,
        maxWidth: listening && fitWidth ? `${fitWidth * zoom / 100}px` : `calc(var(--paper-limit) * ${zoom / 100})`,
      }}
    >
      <div className="paper-heading">
        <div className="paper-identity">
          <div className="paper-credit">
            <span>{singlePart ? project.parts.find(p => p.id === visiblePartIds?.[0])?.name : project.arrangement ? '阿卡贝拉总谱' : '原曲总谱'}</span>
            {!singlePart && <span>{project.parts.length} 声部</span>}
          </div>
          <h2>{project.title}</h2>
          {project.composer && <p>{project.composer}</p>}
        </div>
        <div className="paper-folio" aria-label="当前谱段">
          <small>小节</small><strong>{String(firstMeasure ?? 1).padStart(2, '0')}<i>–</i>{String(lastMeasure ?? project.measures).padStart(2, '0')}</strong>
        </div>
      </div>
      {abcResult?.warnings?.length ? (
        <details className="engraving-notice">
          <summary>谱表布局说明（{abcResult.warnings.length}）</summary>
          <ul>
            {abcResult.warnings.map((warning, index) => (
              <li key={index}>{warning}</li>
            ))}
          </ul>
        </details>
      ) : null}
      {error || renderData.error ? (
        <div role="alert" className="score-error">
          {error || renderData.error}
        </div>
      ) : null}
      <div
        className="notation-surface"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onClick={(event) => {
          // A chord label opens its editor on a click (no drag), so a rubber band may start on one.
          const press = chordPress.current;
          chordPress.current = undefined;
          if (!press || !onChordClick || Math.hypot(event.clientX - press.x, event.clientY - press.y) > 5) return;
          const surface = event.currentTarget.getBoundingClientRect();
          const r = press.el.getBoundingClientRect();
          onChordClick(Number(press.el.dataset.chordBeat), {
            x: r.left - surface.left,
            y: r.top - surface.top,
            width: r.width,
            height: r.height,
          });
        }}
        onPointerCancel={() => {
          bandStart.current = undefined;
          setBand(undefined);
        }}
        onPointerLeave={() => setGhost(undefined)}
        data-placing={placement ? 'true' : undefined}
      >
        <div className="notation" ref={container} data-testid="score" />
        {placement && ghost && (
          <div
            className="placement-ghost"
            data-testid="placement-ghost"
            style={{ left: ghost.x, top: ghost.y }}
            aria-hidden="true"
          >
            <i className={placement.kind ? 'symbol-placement-marker' : undefined} />
            <span>
              {placement.kind === 'barline'
                ? `在第 ${Math.round(ghost.beat / beatsPerBar(project))} 小节后插入空小节`
                : `${placement.kind === 'symbol' ? '' : ghost.tabString === undefined ? `${pitchName(ghost.midi)} · ` : `${ghost.tabString + 1} 弦 0 品 · `}第 ${Math.floor(ghost.beat / beatsPerBar(project)) + 1} 小节第 ${+((ghost.beat % beatsPerBar(project)) + 1).toFixed(2)} 拍`}
            </span>
          </div>
        )}
        {overlay}
        {band && (
          <div
            className="rubber-band"
            data-testid="rubber-band"
            style={{ left: band.x0, top: band.y0, width: band.x1 - band.x0, height: band.y1 - band.y0 }}
          />
        )}
      </div>
      {project.source.kind === 'demo' && !project.arrangement && (
        <div className="paper-foot">原创合成示例</div>
      )}
      <div className="sr-only" aria-live="off">
        当前第 {measure} 小节
      </div>
    </div>
  );
}
