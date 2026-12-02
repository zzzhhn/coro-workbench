import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import abcjs from 'abcjs';
import type { TuneObject } from 'abcjs';
import type { ScoreProject } from '../lib/types';
import type { Selection } from '../lib/editor';
import { beatsPerBar, pitchName, toAbc } from '../lib/music';
import { layoutOf } from '../lib/layout';
import { beatAtX, pitchAtStep, stepAtY, type BeatAnchor } from '../lib/mouseEntry';
import type { Clef } from '../lib/types';
import { alignEngravingArpeggios, alignEngravingStaffNames, fitEngravingSystems, prepareEngravingTune } from '../lib/engraving';
import type { MeasureRange } from '../lib/scoreWindow';
import { overlapsUncertainSource } from './workspaceView';

interface Props {
  project: ScoreProject;
  visiblePartIds?: string[];
  selection?: Selection;
  beat: number;
  playing: boolean;
  zoom: number;
  showConfidence: boolean;
  readingMode?: boolean;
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
    onPlace: (target: { partId: string; staffNumber: number; clef: Clef; midi: number; beat: number }) => void;
  };
}

export interface StaffHit {
  partId: string;
  staffNumber: number;
  clef: Clef;
  step: number;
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

function systemAtMeasure(starts: number[], measure: number) {
  let first = 0;
  let end = starts.length;
  while (first < end) {
    const middle = Math.floor((first + end) / 2);
    if (starts[middle] <= measure) first = middle + 1;
    else end = middle;
  }
  return Math.max(0, first - 1);
}

export default function ScoreView({
  project,
  visiblePartIds,
  selection,
  beat,
  playing,
  zoom,
  showConfidence,
  readingMode = false,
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
  const lastScrolledSystem = useRef(-1);
  const previousReadingMode = useRef(readingMode);
  const playbackNotation = useRef<{
    glyphs?: GlyphSpanIndex;
    sounding: Set<SVGElement>;
    systems: SVGSVGElement[];
  }>(undefined);
  const [width, setWidth] = useState(1000);
  const [engravedWidth, setEngravedWidth] = useState(0);
  const [mobile, setMobile] = useState(() => typeof window !== 'undefined' && window.matchMedia(mobileScoreQuery).matches);
  const singlePart = visiblePartIds?.length === 1;
  const staffWidth = mobile ? (singlePart ? 300 : 425) : Math.max(650, Math.min(1120, width - 48));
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
          { barsPerSystem: mobile ? 2 : 4, staffSep: 37, systemSep: 34, measureRange },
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
      const maxWidth = Number.parseFloat(paperStyle.maxWidth) || Infinity;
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
    // A preview uses coordinates from one engraving and one placement grid.
    setGhost(undefined);
  }, [project.id, abcResult, staffWidth, placement?.grid]);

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
      const rendered = abcjs.renderAbc(notation, abcResult.abc, {
        add_classes: true,
        responsive: 'resize',
        staffwidth: staffWidth,
        paddingtop: 0,
        paddingbottom: 30,
        paddingleft: 10,
        paddingright: 16,
        scale: 1,
        oneSvgPerLine: true,
        afterParsing: (tune) => prepareEngravingTune(tune, abcResult),
        selectionColor:
          getComputedStyle(notation).getPropertyValue('--score-selection').trim() || '#b45a39',
        selectTypes: ['note'],
        format: {
          titlefont: 'Newsreader 27',
          composerfont: 'DM Sans 11',
          voicefont: 'DM Sans 11',
          gchordfont: 'DM Sans 12',
          vocalfont: 'DM Sans 12',
          measurefont: 'DM Mono 9',
        },
        clickListener: (element, _tune, _classes, _analysis, _drag, mouseEvent?: MouseEvent) => {
          if (element.startChar === undefined) return;
          const mapped = abcResult.noteMap[element.startChar];
          const extend = Boolean(mouseEvent?.shiftKey ?? shiftDown.current);
          const span = Boolean(mouseEvent?.altKey ?? altDown.current);
          const segment = abcResult.noteSegments?.[element.startChar];
          if (mapped) onSelectRef.current(mapped, segment?.measured?.start ?? segment?.start, extend, span);
        },
        ariaLabel: `${project.title}，可交互五线谱。点击音符编辑，键盘上下键改变音高。`,
      });
      tune.current = rendered[0] ?? null;
      const systems = [...notation.querySelectorAll<SVGSVGElement>('svg')];
      // abcjs places multi-voice staff names above their staff; recentre on the staff itself.
      alignEngravingStaffNames(systems);
      alignEngravingArpeggios(systems, tune.current, abcResult ?? undefined);
      const boxes = fitEngravingSystems(systems);
      setEngravedWidth(Math.ceil(Math.max(0, ...boxes.map((box) => box.width))));
      // Mark systems that start because of a forced line or page break.
      const layout = layoutOf(project);
      for (const [index, svg] of systems.entries()) {
        const startBar = abcResult.systemMeasures?.[index];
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
        const mapped = character === undefined ? undefined : abcResult.noteMap[character];
        if (!mapped || !item.svgEl) continue;
        item.svgEl.dataset.noteId = mapped.noteId;
        item.svgEl.dataset.partId = mapped.partId;
        const found = noteLookup.get(`${mapped.partId}\0${mapped.noteId}`);
        const segment = character === undefined ? undefined : abcResult.noteSegments?.[character];
        if (found) {
          item.svgEl.dataset.start = String(segment?.start ?? found.note.start);
          item.svgEl.dataset.end = String(
            segment ? segment.start + segment.duration : found.note.start + found.note.duration,
          );
          if (segment) {
            item.svgEl.dataset.noteIds = JSON.stringify(segment.noteIds);
            item.svgEl.dataset.exactSegment = 'true';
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
        const lane = abcResult.staffMap.flatMap((staff) => staff.voiceIds).indexOf(abcResult.harmonyVoiceId);
        const bar = beatsPerBar(project);
        systems.forEach((svg, system) => {
          const first = (abcResult.systemMeasures?.[system] ?? (firstMeasure ?? 1) + system * (mobile ? 2 : 4)) - 1;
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
      playbackNotation.current = { glyphs: indexGlyphSpans(spans), sounding: new Set(), systems };
      // A new part/layout changes scroll coordinates even at the same beat.
      lastScrolledSystem.current = -1;
      setRenderVersion((value) => value + 1);
    } catch (cause) {
      if (import.meta.env.DEV) console.error('Score engraving failed', cause);
      setError(cause instanceof Error ? cause.message : '乐谱渲染失败，请检查音符数据。');
    }
    return () => {
      playbackNotation.current = undefined;
      tune.current = null;
    };
  }, [abcResult, staffWidth, mobile, firstMeasure]);

  useEffect(() => {
    const nodes = container.current?.querySelectorAll<SVGElement>('[data-note-id]');
    let selectedGlyph: SVGElement | undefined;
    nodes?.forEach((node) => {
      const selected =
        node.dataset.partId === selection?.partId &&
        (node.dataset.noteId === selection?.noteId ||
          Boolean(
            selection &&
            node.dataset.noteIds &&
            (JSON.parse(node.dataset.noteIds) as string[]).includes(selection.noteId),
          ));
      node.classList.toggle('selected-note', selected);
      if (selected && (!selectedGlyph || (beat >= Number(node.dataset.start) && beat < Number(node.dataset.end))))
        selectedGlyph = node;
    });
    // Keep keyboard selection visible on a low staff when it crosses into a new window.
    const scroll = container.current?.closest<HTMLElement>('.score-scroll');
    if (!scroll || !selectedGlyph || playing) return;
    const bounds = selectedGlyph.getBoundingClientRect();
    const area = scroll.getBoundingClientRect();
    if (bounds.top < area.top || bounds.bottom > area.bottom) {
      const offset = bounds.top < area.top ? bounds.top - area.top - 14 : bounds.bottom - area.bottom + 14;
      scroll.scrollTo({ top: scroll.scrollTop + offset, behavior: 'instant' });
    }
  }, [selection, renderVersion]);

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
    const voiceOwner: Array<{ partId: string; staffNumber: number; clef: Clef }> = [];
    for (const staff of abcResult.staffMap)
      for (const _ of staff.voiceIds) voiceOwner.push({ partId: staff.partId, staffNumber: staff.staffNumber, clef: staff.clef });
    const systems = [...container.current.querySelectorAll<SVGSVGElement>('svg')];
    let best: { distance: number; svg: SVGSVGElement; index: number; top: number; bottom: number; owner: (typeof voiceOwner)[number] } | undefined;
    systems.forEach((svg, index) => {
      for (const staff of svg.querySelectorAll<SVGGElement>('.abcjs-staff')) {
        const voice = Number(/abcjs-v(\d+)/.exec(staff.getAttribute('class') ?? '')?.[1]);
        const owner = voiceOwner[voice];
        const lines = [...staff.querySelectorAll('path')].map((line) => line.getBoundingClientRect());
        if (!owner || lines.length < 2) continue;
        const top = lines[0].top + lines[0].height / 2;
        const bottom = lines.at(-1)!.top + lines.at(-1)!.height / 2;
        const left = Math.min(...lines.map((line) => line.left));
        const right = Math.max(...lines.map((line) => line.right));
        const reach = ((bottom - top) / 8) * 7; // up to three ledger lines
        if (clientX < left || clientX > right || clientY < top - reach || clientY > bottom + reach) continue;
        const distance = clientY < top ? top - clientY : clientY > bottom ? clientY - bottom : 0;
        if (!best || distance < best.distance) best = { distance, svg, index, top, bottom, owner };
      }
    });
    if (!best || best.owner.clef === 'percussion') return undefined;
    const bar = beatsPerBar(project);
    const firstBar = (abcResult.systemMeasures?.[best.index] ?? (firstMeasure ?? 1) + best.index * (mobile ? 2 : 4)) - 1;
    const anchors: BeatAnchor[] = [];
    for (const node of best.svg.querySelectorAll<SVGElement>('[data-note-id]')) {
      const head = node.querySelector('.abcjs-notehead, .abcjs-rest') ?? node;
      const r = head.getBoundingClientRect();
      if (r.width) anchors.push({ x: r.left + r.width / 2, beat: Number(node.dataset.start) });
    }
    for (const line of best.svg.querySelectorAll<SVGElement>('.abcjs-bar')) {
      const m = Number(/abcjs-m(\d+)/.exec(line.getAttribute('class') ?? '')?.[1]);
      const r = line.getBoundingClientRect();
      if (Number.isFinite(m) && r.height) anchors.push({ x: r.left + r.width / 2, beat: (firstBar + m + 1) * bar });
    }
    // System start: after the clef / key / time signature (abcjs "staff-extra"), at the first bar's start.
    const extras = [...best.svg.querySelectorAll<SVGElement>('.abcjs-staff-extra')].map((item) => item.getBoundingClientRect().right);
    if (extras.length) anchors.push({ x: Math.max(...extras) + 4, beat: firstBar * bar });
    const beat = beatAtX(anchors, clientX, placement.grid);
    if (beat === undefined) return undefined;
    const step = stepAtY(clientY, best.top, best.bottom);
    const half = (best.bottom - best.top) / 8;
    return {
      ...best.owner,
      step,
      midi: pitchAtStep(best.owner.clef, step, project.key),
      beat,
      x: clientX - surface.left,
      y: best.top + step * half - surface.top,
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
    if (!onRubberBand || event.button !== 0 || (event.target as Element).closest('[data-note-id]')) return;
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
    if (document.fonts.status === 'loaded') return;
    let live = true;
    void document.fonts.ready.then(() => {
      if (!live || !container.current) return;
      const systems = [...container.current.querySelectorAll<SVGSVGElement>('svg')];
      alignEngravingStaffNames(systems);
      alignEngravingArpeggios(systems, tune.current, abcResult ?? undefined);
      const boxes = fitEngravingSystems(systems);
      setEngravedWidth(Math.ceil(Math.max(0, ...boxes.map((box) => box.width))));
      lastScrolledSystem.current = -1;
      setRenderVersion((value) => value + 1);
    });
    return () => {
      live = false;
    };
  }, [abcResult]);

  useEffect(() => {
    const notation = playbackNotation.current;
    if (!notation) return;
    const modeChanged = previousReadingMode.current !== readingMode;
    previousReadingMode.current = readingMode;
    const sounding = new Set<SVGElement>();
    if (playing && Number.isFinite(beat)) collectSoundingGlyphs(notation.glyphs, beat, sounding);
    for (const node of notation.sounding) {
      if (!sounding.has(node)) node.classList.remove('sounding-note');
    }
    for (const node of sounding) {
      if (!notation.sounding.has(node)) node.classList.add('sounding-note');
    }
    notation.sounding = sounding;
    const currentBar = Math.max(0, Math.min(project.measures - 1, Math.floor(beat / beatsPerBar(project))));
    const systemIndex = abcResult?.systemMeasures?.length
      ? systemAtMeasure(abcResult.systemMeasures, currentBar + 1)
      : Math.floor(currentBar / (mobile ? 2 : 4));
    if (!modeChanged && lastScrolledSystem.current === systemIndex) return;
    const system = notation.systems[systemIndex];
    const scroll = container.current?.closest<HTMLElement>('.score-scroll');
    if (scroll && system) {
      const bounds = system.getBoundingClientRect();
      const area = scroll.getBoundingClientRect();
      const atStart = beat < 0.05;
      if (atStart && !selection) scroll.scrollTo({ top: 0, left: 0, behavior: 'instant' });
      else if (modeChanged || bounds.bottom < area.top + 20 || bounds.top > area.bottom - 100) {
        scroll.scrollTo({
          top: scroll.scrollTop + bounds.top - area.top - 20,
          behavior:
            !modeChanged && playing && !window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant',
        });
      }
      lastScrolledSystem.current = systemIndex;
    }
  }, [beat, playing, renderVersion, project.id, mobile, abcResult, readingMode]);

  const measure = Math.min(project.measures, Math.floor(beat / beatsPerBar(project)) + 1);
  // Dense systems can exceed the requested staff width on any screen. Pan the
  // score instead of shrinking every staff to the widest system's ratio.
  const minimumWidth = Math.max(mobile ? (singlePart ? 330 : 465) : 690, engravedWidth + (mobile ? 36 : 60));
  return (
    <div
      className={`score-paper ${showConfidence ? 'show-confidence' : ''} ${readingMode ? 'reading-score' : ''}`}
      style={{
        width: `${zoom}%`,
        minWidth: `${Math.max(minimumWidth, (minimumWidth * zoom) / 100)}px`,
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
            <i />
            <span>
              {pitchName(ghost.midi)} · 第 {Math.floor(ghost.beat / beatsPerBar(project)) + 1} 小节第{' '}
              {+((ghost.beat % beatsPerBar(project)) + 1).toFixed(2)} 拍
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
      <div className="paper-foot">
        <span>
          {project.arrangement
            ? '合唱采样用于音高排练，非真人演唱。'
            : project.source.kind === 'demo'
              ? '原创合成示例 · 非音频识别结果'
              : '自动转谱请先校对，再交给歌者。'}
        </span>
      </div>
      <div className="sr-only" aria-live="off">
        当前第 {measure} 小节
      </div>
    </div>
  );
}
