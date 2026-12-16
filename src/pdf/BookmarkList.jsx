import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, Bookmark, ChevronDown, ChevronRight, GripVertical, Search } from 'lucide-react';
import { IconButton, Pagination } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { bookmarkMove, bookmarkParents, visibleBookmarks } from './bookmarks.js';
import './bookmarks.css';

const pageSize = 72;

export function BookmarkList({ tree, selected, reveal, excluded, open, canOpen, move, leading, detail, inspectLinks,
  selectionDisabled = false, locked = false }) {
  const { t, formatNumber } = useLanguage();
  const [expanded, setExpanded] = useState(new Map());
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [drop, setDrop] = useState(null);
  const dragged = useRef(null);
  const rowsRef = useRef(null);
  const [appliedReveal, setAppliedReveal] = useState(null);
  const { rows, matches } = useMemo(() => visibleBookmarks(tree, query, expanded, excluded), [tree, query, expanded, excluded]);
  const start = Math.min(offset, Math.max(0, Math.floor((rows.length - 1) / pageSize) * pageSize));
  const filtering = Boolean(query.trim());
  useEffect(() => {
    if (reveal == null || reveal === appliedReveal || !tree.nodes.has(reveal.id)) return;
    const ancestors = bookmarkParents(tree, reveal.id);
    setExpanded((current) => new Map([...current, ...[...ancestors].map((id) => [id, true])]));
  }, [reveal, tree, appliedReveal]);
  useEffect(() => {
    if (reveal == null || reveal === appliedReveal) return;
    const index = rows.findIndex(({ node }) => node.id === reveal.id);
    if (index >= 0) {
      const offset = Math.floor(index / pageSize) * pageSize;
      if (start !== offset) { setOffset(offset); return; }
      const row = rowsRef.current?.querySelector(`[data-bookmark-id="${reveal.id}"]`);
      row?.scrollIntoView({ block: 'nearest', inline: 'nearest', container: 'nearest' });
      setAppliedReveal(reveal);
    }
  }, [reveal, rows, start, appliedReveal]);

  function dragStart(event, node) {
    dragged.current = node;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', node.title);
  }
  function dragEnd() {
    dragged.current = null;
    setDrop(null);
  }
  function dropPlacement(event) {
    const row = event.currentTarget.getBoundingClientRect();
    const fraction = (event.clientY - row.top) / row.height;
    return fraction < .24 ? 'before' : fraction > .76 ? 'after' : 'child';
  }
  function hover(event, target) {
    const item = dragged.current;
    const placement = dropPlacement(event);
    if (locked || !item || !bookmarkMove(tree, item, target, placement)) { setDrop(null); return; }
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    setDrop((current) => current?.id === target.id && current.placement === placement ? current : { id: target.id, placement });
  }
  function release(event, target) {
    if (!dragged.current) return;
    event.preventDefault();
    const item = dragged.current;
    const placement = dropPlacement(event);
    if (!locked && bookmarkMove(tree, item, target, placement)) move(item, target, placement);
    dragEnd();
  }

  return <div className="pdf-bookmarks">
    {tree.nodes.size > 1 && <label className="pdf-bookmark-search">
      <Search size={15} aria-hidden="true" />
      <input type="search" aria-label={t('搜索书签', 'Search bookmarks')} placeholder={t('搜索书签…', 'Search bookmarks…')}
        value={query} onChange={(event) => { setQuery(event.target.value); setOffset(0); }} />
      {filtering && <span role="status">{t('{count} 项', '{count} found', { count: formatNumber(matches) })}</span>}
    </label>}
    {rows.length > pageSize && <Pagination offset={start} total={rows.length} size={pageSize} onChange={setOffset}
      countLabel={t('个书签', 'bookmarks')} />}
    <ul ref={rowsRef} className="pdf-bookmark-list" aria-label={t('书签列表', 'Bookmark list')} onDragLeave={(event) => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDrop(null);
    }}>
      {rows.slice(start, start + pageSize).map(({ node, level, hasChildren, open: expandedBranch }) => {
        const title = node.title || t('未命名书签', 'Untitled bookmark');
        const label = expandedBranch ? t('收起 {title}', 'Collapse {title}', { title }) : t('展开 {title}', 'Expand {title}', { title });
        const toggle = () => setExpanded((current) => new Map(current).set(node.id, !expandedBranch));
        const available = !canOpen || canOpen(node);
        const group = !available && hasChildren;
        const style = { color: node.color ?? undefined, fontWeight: node.bold ? 680 : undefined, fontStyle: node.italic ? 'italic' : undefined };
        const content = <><Bookmark size={15} aria-hidden="true" /><span style={style}>{title}</span>
          {node.pageNumber && <small aria-label={t('第 {page} 页', 'Page {page}', { page: formatNumber(node.pageNumber) })}>
            {formatNumber(node.pageNumber)}</small>}</>;
        return <li key={node.id} className="pdf-bookmark-row" style={{ '--indent': Math.min(level, 6) }}
          data-bookmark-id={node.id} data-bookmark-depth={level} data-selected={node.id === selected || undefined}
          data-drop={drop?.id === node.id ? drop.placement : undefined}
          onDragOver={move ? (event) => hover(event, node) : undefined} onDrop={move ? (event) => release(event, node) : undefined}>
          {move && <span className="pdf-bookmark-drag" draggable={!locked} onDragStart={(event) => dragStart(event, node)} onDragEnd={dragEnd}
            title={t('拖动调整顺序', 'Drag to move')} aria-hidden="true"><GripVertical size={15} /></span>}
          {hasChildren ? <IconButton icon={expandedBranch ? ChevronDown : ChevronRight} label={label} aria-expanded={expandedBranch}
            onClick={toggle} disabled={filtering} /> :
            <span className="pdf-bookmark-spacer" />}
          {leading?.(node)}
          {node.href && !inspectLinks ? <a href={node.href} target="_blank" rel="noopener noreferrer" title={title} className="pdf-bookmark-name">
            <ArrowUpRight size={15} aria-hidden="true" /><span style={style}>{title}</span></a> :
            <button type="button" className="pdf-bookmark-name" title={title} aria-label={title} aria-pressed={selected == null ? undefined : node.id === selected}
              aria-expanded={group ? expandedBranch : undefined} disabled={group ? filtering : !available}
              aria-disabled={(!group && selectionDisabled) || undefined}
              onClick={group ? toggle : (event) => { if (!selectionDisabled) open(node, event.currentTarget); }}>
              {detail ? <span className="pdf-bookmark-detail">
                <span style={style}>{title}</span>{detail(node)}
              </span> : content}
            </button>}
        </li>;
      })}
    </ul>
    {!rows.length && <p className="muted pdf-bookmark-empty">{filtering ? t('找不到匹配的书签。', 'No matching bookmarks.') :
      t('这份 PDF 没有内置书签。', 'This PDF has no embedded bookmarks.')}</p>}
  </div>;
}
