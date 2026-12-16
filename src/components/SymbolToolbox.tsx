import { FieldSelect } from './rehearsal/GlideSelect';
import { memo, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CaretDown,
  CaretLeft,
  CaretRight,
  MagnifyingGlass,
  Playlist,
  Plus,
  X,
} from '@phosphor-icons/react';
import { cleanChordText } from '../lib/chordSymbols';
import {
  lookupSymbol,
  SYMBOL_TOOL_GROUPS,
  type SymbolTool,
  type SymbolToolGroupId,
} from '../lib/symbolTools';
import { SymbolToolIcon } from './SymbolToolIcon';
import './symbol-toolbox.css';

type SymbolToolboxProps = {
  activeToolId?: string | null;
  onChoose: (tool: SymbolTool) => void;
};

function keepButtonActivation(event: KeyboardEvent<HTMLElement>) {
  if (event.target instanceof HTMLButtonElement && (event.key === ' ' || event.key === 'Enter')) {
    event.stopPropagation();
  }
}

const FRETBOARDS_PER_PAGE = 24;
const TEXT_TOOL_ORDER = ['lyrics', 'text'];
const BASIC_DYNAMICS = ['dynamic-p', 'dynamic-mp', 'dynamic-mf', 'dynamic-f'];
const DYNAMIC_SPANS = ['crescendo', 'diminuendo'];
const DEFAULT_COLLAPSED = SYMBOL_TOOL_GROUPS.map(({ id }) => id).filter(
  (id) => id !== 'text' && id !== 'dynamics',
);

function pickTools(tools: readonly SymbolTool[], ids: readonly string[]) {
  return ids.flatMap((id) => tools.filter((tool) => tool.id === id));
}

const shortLabels: Readonly<Record<string, string>> = {
  'clef-treble': '高音',
  'clef-bass': '低音',
  'clef-alto': '中音',
  'clef-tenor': '次中音',
  'clef-treble8': '低八度高音',
  'clef-tab': '吉他六线谱',
  'clef-percussion': '打击乐',
  'meter-none': '无拍号',
  'glissando-straight': '直线',
  'glissando-wavy': '波线',
  portamento: '连续',
  'guitar-vibrato': '颤音',
};

function visibleLabel(tool: SymbolTool) {
  if (tool.icon.kind === 'key') return tool.label.split(' ')[0];
  if (
    tool.icon.kind === 'text' ||
    tool.icon.kind === 'word' ||
    tool.id === 'crescendo' ||
    tool.id === 'diminuendo'
  ) {
    return tool.label.split(' (')[0];
  }
  return shortLabels[tool.id];
}

function ToolTile({ tool, activeToolId, onChoose }: SymbolToolboxProps & { tool: SymbolTool }) {
  const label = visibleLabel(tool);
  return (
    <button
      type="button"
      className="symbol-toolbox-tile"
      title={tool.label}
      aria-label={tool.label}
      data-symbol-tool={tool.id}
      aria-pressed={tool.id === activeToolId}
      onClick={() => onChoose(tool)}
    >
      <SymbolToolIcon tool={tool} />
      {label && <span className="symbol-toolbox-tile-label">{label}</span>}
    </button>
  );
}

type ToolGroupProps = SymbolToolboxProps & { tools: readonly SymbolTool[] };

function ToolGrid({
  tools,
  columns,
  activeToolId,
  onChoose,
  id,
  hidden,
}: ToolGroupProps & { columns: 2 | 3 | 4; id?: string; hidden?: boolean }) {
  return (
    <div className="symbol-toolbox-grid" data-columns={columns} id={id} hidden={hidden}>
      {tools.map((tool) => (
        <ToolTile key={tool.id} tool={tool} activeToolId={activeToolId} onChoose={onChoose} />
      ))}
    </div>
  );
}

function DynamicsTools({ tools, activeToolId, onChoose }: ToolGroupProps) {
  const extraId = useId();
  const extra = tools.filter(({ id }) => !BASIC_DYNAMICS.includes(id) && !DYNAMIC_SPANS.includes(id));
  const activeExtra = extra.find(({ id }) => id === activeToolId);
  const [expanded, setExpanded] = useState(() => Boolean(activeExtra));

  return (
    <>
      <ToolGrid
        tools={pickTools(tools, BASIC_DYNAMICS)}
        columns={4}
        activeToolId={activeToolId}
        onChoose={onChoose}
      />
      <ToolGrid
        tools={pickTools(tools, DYNAMIC_SPANS)}
        columns={2}
        activeToolId={activeToolId}
        onChoose={onChoose}
      />
      <button
        type="button"
        className="symbol-toolbox-more"
        aria-expanded={expanded}
        aria-controls={extraId}
        onClick={() => setExpanded((value) => !value)}
      >
        {expanded ? <CaretDown size={12} aria-hidden="true" /> : <CaretRight size={12} aria-hidden="true" />}
        <span>更多力度</span>
        {activeExtra && !expanded && (
          <span className="symbol-toolbox-extra-active">当前 {activeExtra.notation}</span>
        )}
      </button>
      <ToolGrid
        tools={extra}
        columns={3}
        id={extraId}
        hidden={!expanded}
        activeToolId={activeToolId}
        onChoose={onChoose}
      />
    </>
  );
}

function FretboardBrowser({ tools, activeToolId, onChoose }: ToolGroupProps) {
  const searchId = useId();
  const search = useRef<HTMLInputElement>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const filter = cleanChordText(query).toLowerCase();
  const chords = tools.filter(
    ({ icon, notation }) =>
      icon.kind === 'fretboard' &&
      (icon.name.toLowerCase().includes(filter) || notation.toLowerCase().includes(filter)),
  );
  const addChord = tools.find(({ id }) => id === 'fretboard-custom')!;
  const pageCount = Math.max(1, Math.ceil(chords.length / FRETBOARDS_PER_PAGE));

  useLayoutEffect(() => {
    if (filterOpen) search.current?.focus({ preventScroll: true });
  }, [filterOpen]);

  function updateQuery(value: string) {
    setQuery(value);
    setPage(0);
  }

  function toggleFilter() {
    setFilterOpen((value) => !value);
    updateQuery('');
  }

  return (
    <>
      <div className="symbol-toolbox-fret-actions">
        <button
          type="button"
          aria-label="筛选和弦"
          data-symbol-tool="fretboard-browse"
          aria-expanded={filterOpen}
          aria-controls={searchId}
          onClick={toggleFilter}
        >
          <MagnifyingGlass size={14} aria-hidden="true" />
          筛选
        </button>
        <button
          type="button"
          aria-label="添加自定义和弦"
          data-symbol-tool={addChord.id}
          aria-pressed={activeToolId === addChord.id}
          onClick={() => onChoose(addChord)}
        >
          <Plus size={14} aria-hidden="true" />
          自定义
        </button>
      </div>
      <div className="symbol-toolbox-fret-search" id={searchId} hidden={!filterOpen}>
        <input
          ref={search}
          type="search"
          aria-label="按名称筛选和弦"
          placeholder="如 C#、m7"
          value={query}
          onChange={(event) => updateQuery(event.currentTarget.value)}
        />
        {query && (
          <button
            type="button"
            aria-label="清除和弦筛选"
            onClick={() => {
              updateQuery('');
              search.current?.focus({ preventScroll: true });
            }}
          >
            <X size={14} aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="symbol-toolbox-fret-controls" role="group" aria-label="和弦分页">
        <button
          type="button"
          disabled={page === 0}
          aria-label="上一页和弦"
          title="上一页和弦"
          onClick={() => setPage(page - 1)}
        >
          <CaretLeft size={14} aria-hidden="true" />
        </button>
        <output className="symbol-toolbox-page-number" aria-live="polite" aria-label="和弦页码">
          {page + 1}/{pageCount}
        </output>
        <button
          type="button"
          disabled={page + 1 >= pageCount}
          aria-label="下一页和弦"
          title="下一页和弦"
          onClick={() => setPage(page + 1)}
        >
          <CaretRight size={14} aria-hidden="true" />
        </button>
      </div>
      {chords.length > 0 ? (
        <ToolGrid
          tools={chords.slice(page * FRETBOARDS_PER_PAGE, (page + 1) * FRETBOARDS_PER_PAGE)}
          columns={3}
          activeToolId={activeToolId}
          onChoose={onChoose}
        />
      ) : (
        <p className="symbol-toolbox-empty" role="status">
          没有匹配的和弦
        </p>
      )}
    </>
  );
}

export const SymbolToolbox = memo(function SymbolToolbox({ activeToolId, onChoose }: SymbolToolboxProps) {
  const controlId = useId();
  const [order, setOrder] = useState(() => SYMBOL_TOOL_GROUPS.map(({ id }) => id));
  const [collapsed, setCollapsed] = useState<ReadonlySet<SymbolToolGroupId>>(
    () => new Set(DEFAULT_COLLAPSED),
  );
  const [jump, setJump] = useState<{ id: SymbolToolGroupId; button?: HTMLButtonElement }>();
  const [movement, setMovement] = useState('');
  const scroll = useRef<HTMLDivElement>(null);
  const sections = useRef(new Map<SymbolToolGroupId, HTMLElement>());
  const groups = order.map((id) => SYMBOL_TOOL_GROUPS.find((group) => group.id === id)!);
  const activeTool = activeToolId ? lookupSymbol(activeToolId) : undefined;

  useLayoutEffect(() => {
    if (!jump) return;
    const section = sections.current.get(jump.id);
    if (!section || !scroll.current) return;
    const button = jump.button ?? section.querySelector<HTMLButtonElement>('.symbol-toolbox-toggle');
    button?.focus({ preventScroll: true });
    scroll.current.scrollTop = section.offsetTop;
  }, [jump]);

  function setGroupExpanded(id: SymbolToolGroupId, expanded: boolean) {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (expanded) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function jumpToGroup(id: SymbolToolGroupId) {
    setGroupExpanded(id, true);
    setJump({ id });
  }

  function moveGroup(index: number, step: -1 | 1, button: HTMLButtonElement) {
    const destination = index + step;
    if (destination < 0 || destination >= order.length) return;
    const next = [...order];
    [next[index], next[destination]] = [next[destination], next[index]];
    setOrder(next);
    setJump({ id: order[index], button });
    setMovement(`${groups[index].label}已移至第 ${destination + 1} 项`);
  }

  return (
    <section
      className="symbol-toolbox"
      aria-labelledby={`${controlId}-title`}
      onKeyDown={keepButtonActivation}
    >
      <h2 className="desk-palette-heading" id={`${controlId}-title`}>
        <Playlist size={16} aria-hidden="true" />
        <span>谱面标记</span>
      </h2>
      <div className="symbol-toolbox-jump">
        <FieldSelect
          aria-label="跳到分类"
          value=""
          aria-controls={`${controlId}-groups`}
          onChange={(event) => jumpToGroup(event.currentTarget.value as SymbolToolGroupId)}
        >
          <option value="" disabled>
            跳到分类
          </option>
          {groups.map(({ id, label }) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </FieldSelect>
        <CaretDown size={12} aria-hidden="true" />
      </div>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {movement}
      </div>
      <div ref={scroll} className="symbol-toolbox-groups" id={`${controlId}-groups`}>
        {groups.map(({ id, label, columns, tools }, index) => {
          const expanded = !collapsed.has(id);
          const headingId = `${controlId}-${id}-heading`;
          const gridId = `${controlId}-${id}-grid`;
          const activeMark = !expanded && activeTool?.group === id && activeTool;
          const activeId = `${controlId}-${id}-active`;
          return (
            <section
              className="symbol-toolbox-group"
              key={id}
              data-symbol-group={id}
              aria-labelledby={headingId}
              ref={(element) => {
                if (element) sections.current.set(id, element);
                else sections.current.delete(id);
              }}
            >
              <div className="symbol-toolbox-heading">
                <h3>
                  <button
                    type="button"
                    className="symbol-toolbox-toggle"
                    id={headingId}
                    aria-expanded={expanded}
                    aria-controls={gridId}
                    aria-describedby={activeMark ? activeId : undefined}
                    onClick={() => setGroupExpanded(id, !expanded)}
                  >
                    {expanded ? (
                      <CaretDown size={12} aria-hidden="true" />
                    ) : (
                      <CaretRight size={12} aria-hidden="true" />
                    )}
                    {tools.length > 0 && <span className="symbol-category-mark" aria-hidden="true">
                      <SymbolToolIcon tool={id === 'key-signatures' ? tools.find(t => t.id === 'key-d') ?? tools[0] : tools[0]} />
                    </span>}
                    <span>{label}</span>
                  </button>
                </h3>
                {activeMark && (
                  <span className="sr-only" id={activeId}>
                    当前标记 {activeMark.label}
                  </span>
                )}
                <div className="symbol-toolbox-reordering">
                  <button
                    type="button"
                    aria-disabled={index === 0}
                    aria-label={`上移${label}分类`}
                    title={`上移${label}分类`}
                    onClick={(event) => moveGroup(index, -1, event.currentTarget)}
                  >
                    <ArrowUp size={13} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-disabled={index === groups.length - 1}
                    aria-label={`下移${label}分类`}
                    title={`下移${label}分类`}
                    onClick={(event) => moveGroup(index, 1, event.currentTarget)}
                  >
                    <ArrowDown size={13} aria-hidden="true" />
                  </button>
                </div>
              </div>
              {id === 'fretboards' ? (
                <div id={gridId} hidden={!expanded}>
                  <FretboardBrowser tools={tools} activeToolId={activeToolId} onChoose={onChoose} />
                </div>
              ) : id === 'dynamics' ? (
                <div id={gridId} hidden={!expanded}>
                  <DynamicsTools tools={tools} activeToolId={activeToolId} onChoose={onChoose} />
                </div>
              ) : (
                <ToolGrid
                  tools={
                    id === 'text'
                      ? [
                          ...pickTools(tools, TEXT_TOOL_ORDER),
                          ...tools.filter((tool) => !TEXT_TOOL_ORDER.includes(tool.id)),
                        ]
                      : tools
                  }
                  columns={columns}
                  id={gridId}
                  hidden={!expanded}
                  activeToolId={activeToolId}
                  onChoose={onChoose}
                />
              )}
            </section>
          );
        })}
      </div>
    </section>
  );
});
