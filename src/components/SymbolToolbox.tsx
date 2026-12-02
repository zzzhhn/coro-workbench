import { memo, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { MagnifyingGlass, Plus } from '@phosphor-icons/react';
import { cleanChordText } from '../lib/chordSymbols';
import { SYMBOL_TOOL_GROUPS, type SymbolTool, type SymbolToolGroupId } from '../lib/symbolTools';
import { SymbolToolIcon } from './SymbolToolIcon';
import './symbol-toolbox.css';

type SymbolToolboxProps = {
  activeToolId?: string | null;
  onChoose: (tool: SymbolTool) => void;
};

function ToolboxArrow({ direction }: { direction: 'down' | 'up' | 'open' | 'closed' }) {
  const paths = {
    down: 'M7 2v9m-4-4 4 4 4-4',
    up: 'M7 12V3M3 7l4-4 4 4',
    open: 'M3 5l4 4 4-4',
    closed: 'M5 3l4 4-4 4',
  };
  return (
    <svg viewBox="0 0 14 14" width="14" height="14" aria-hidden="true" focusable="false">
      <path
        d={paths[direction]}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function keepButtonActivation(event: KeyboardEvent<HTMLElement>) {
  if (event.target instanceof HTMLButtonElement && (event.key === ' ' || event.key === 'Enter')) {
    event.stopPropagation();
  }
}

const FRETBOARDS_PER_PAGE = 24;

function ToolTile({ tool, activeToolId, onChoose }: SymbolToolboxProps & { tool: SymbolTool }) {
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
    </button>
  );
}

function FretboardBrowser({
  tools,
  activeToolId,
  onChoose,
}: SymbolToolboxProps & { tools: readonly SymbolTool[] }) {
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

  function toggleFilter() {
    setFilterOpen((value) => !value);
    setQuery('');
    setPage(0);
  }

  return (
    <>
      <div className="symbol-toolbox-fret-controls" role="group" aria-label="和弦浏览">
        <button
          type="button"
          disabled={page === 0}
          aria-label="上一页和弦"
          title="上一页和弦"
          onClick={() => setPage(page - 1)}
        >
          <ToolboxArrow direction="up" />
        </button>
        <button
          type="button"
          aria-label="添加自定义和弦"
          title="添加自定义和弦"
          data-symbol-tool={addChord.id}
          onClick={() => onChoose(addChord)}
        >
          <Plus size={15} aria-hidden="true" />
        </button>
        <button
          type="button"
          disabled={page + 1 >= pageCount}
          aria-label="下一页和弦"
          title="下一页和弦"
          onClick={() => setPage(page + 1)}
        >
          <ToolboxArrow direction="down" />
        </button>
        <button
          type="button"
          aria-label="筛选和弦"
          title="筛选和弦"
          data-symbol-tool="fretboard-browse"
          aria-expanded={filterOpen}
          aria-controls={searchId}
          onClick={toggleFilter}
        >
          <MagnifyingGlass size={15} aria-hidden="true" />
        </button>
        <output className="symbol-toolbox-page-number" aria-live="polite" aria-label="和弦页码">
          {page + 1}/{pageCount}
        </output>
      </div>
      <div className="symbol-toolbox-fret-search" id={searchId} hidden={!filterOpen}>
        <input
          ref={search}
          type="search"
          aria-label="按名称筛选和弦"
          placeholder="如 C#、m7"
          value={query}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setPage(0);
          }}
        />
      </div>
      {chords.length > 0 ? (
        <div className="symbol-toolbox-grid" data-columns="3">
          {chords.slice(page * FRETBOARDS_PER_PAGE, (page + 1) * FRETBOARDS_PER_PAGE).map((tool) => (
            <ToolTile key={tool.id} tool={tool} activeToolId={activeToolId} onChoose={onChoose} />
          ))}
        </div>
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
  const [collapsed, setCollapsed] = useState<ReadonlySet<SymbolToolGroupId>>(() => new Set());
  const [selectedGroup, setSelectedGroup] = useState<SymbolToolGroupId>(SYMBOL_TOOL_GROUPS[0].id);
  const [jump, setJump] = useState<{ id: SymbolToolGroupId }>();
  const [movement, setMovement] = useState('');
  const scroll = useRef<HTMLDivElement>(null);
  const sections = useRef(new Map<SymbolToolGroupId, HTMLElement>());
  const groups = order.map((id) => SYMBOL_TOOL_GROUPS.find((group) => group.id === id)!);

  useLayoutEffect(() => {
    if (!jump) return;
    const section = sections.current.get(jump.id);
    if (section && scroll.current) scroll.current.scrollTop = section.offsetTop;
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
    setSelectedGroup(id);
    setGroupExpanded(id, true);
    setJump({ id });
  }

  function moveGroup(index: number, step: -1 | 1) {
    const destination = index + step;
    if (destination < 0 || destination >= order.length) return;
    const next = [...order];
    [next[index], next[destination]] = [next[destination], next[index]];
    setOrder(next);
    setSelectedGroup(order[index]);
    setJump({ id: order[index] });
    setMovement(`${groups[index].label}已移至第 ${destination + 1} 项`);
  }

  return (
    <div className="symbol-toolbox" role="region" aria-label="符号工具箱" onKeyDown={keepButtonActivation}>
      <div className="symbol-toolbox-jump">
        <select
          aria-label="跳转符号分类"
          value={selectedGroup}
          aria-controls={`${controlId}-groups`}
          onChange={(event) => jumpToGroup(event.currentTarget.value as SymbolToolGroupId)}
        >
          {groups.map(({ id, label }) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
        <ToolboxArrow direction="open" />
      </div>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {movement}
      </div>
      <div ref={scroll} className="symbol-toolbox-groups" id={`${controlId}-groups`}>
        {groups.map(({ id, label, columns, tools }, index) => {
          const expanded = !collapsed.has(id);
          const headingId = `${controlId}-${id}-heading`;
          const gridId = `${controlId}-${id}-grid`;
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
                <button
                  type="button"
                  className="symbol-toolbox-toggle"
                  id={headingId}
                  aria-expanded={expanded}
                  aria-controls={gridId}
                  onClick={() => setGroupExpanded(id, !expanded)}
                >
                  <ToolboxArrow direction={expanded ? 'open' : 'closed'} />
                  <span>{label}</span>
                </button>
                <button
                  type="button"
                  className="symbol-toolbox-reorder"
                  aria-disabled={index === groups.length - 1}
                  aria-label={`下移${label}分类`}
                  title={`下移${label}分类`}
                  onClick={() => moveGroup(index, 1)}
                >
                  <ToolboxArrow direction="down" />
                </button>
                <button
                  type="button"
                  className="symbol-toolbox-reorder"
                  aria-disabled={index === 0}
                  aria-label={`上移${label}分类`}
                  title={`上移${label}分类`}
                  onClick={() => moveGroup(index, -1)}
                >
                  <ToolboxArrow direction="up" />
                </button>
              </div>
              {id === 'fretboards' ? (
                <div id={gridId} hidden={!expanded}>
                  <FretboardBrowser tools={tools} activeToolId={activeToolId} onChoose={onChoose} />
                </div>
              ) : (
                <div className="symbol-toolbox-grid" data-columns={columns} id={gridId} hidden={!expanded}>
                  {tools.map((tool) => (
                    <ToolTile key={tool.id} tool={tool} activeToolId={activeToolId} onChoose={onChoose} />
                  ))}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
});
