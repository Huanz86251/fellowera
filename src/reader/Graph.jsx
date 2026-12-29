import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowRight, ArrowUp, ArrowUpRight, Braces, ChevronLeft, ChevronRight, CircleAlert, FileText, GripVertical, Hash, ImageDown, Layers, Link2, List, Minus, Plus, Scan, Table2, ToggleLeft, Type } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Empty, IconButton, Loader } from '../shared/ui.jsx';
import { connectionPath, fitTransform, graphGeometry, layoutTree, maximumGraphZoom, zoomTransform } from './graph-layout.js';
import { downloadDiagram, editableTreeSnapshot } from './graph-export.js';
import { branchCount, isBranch, isIssue, itemName, refKey } from './value.jsx';
import { StructuredDiagnostic } from './StructuredDiagnostic.jsx';
import './reading.css';

const openLimit = 24;
const branchTransfer = 'application/x-strata-branch';
const below = (parent, child) => Boolean(child) && parent.row === child.row &&
  parent.path.length <= child.path.length && parent.path.every((part, index) => part === child.path[index]);
function describeNode(node, t, formatNumber) {
  if (isIssue(node)) return t('这条记录无法读取', 'This record could not be read');
  if (isBranch(node)) return branchCount(node, t, formatNumber);
  return node.kind === 'null' ? t('空值', 'Empty value') : (node.preview || '“”') + (node.truncated ? '…' : '');
}

export function Graph(props) {
  const host = useRef(null);
  const [bounds, setBounds] = useState(null);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width && height) setBounds({ width, height });
    });
    observer.observe(host.current);
    return () => observer.disconnect();
  }, []);
  return <div ref={host} className="graph-host">{bounds && <Diagram {...props} bounds={bounds} />}</div>;
}

function Diagram({ client, revision, root, title, refocus, selection, onInspect, onTable, onEdit, onCopyDrawing, drag, onMove, moving, compact = false, font = 17, bounds }) {
  const { t, formatNumber } = useLanguage();
  const rootId = refKey(root);
  const [loaded, setLoaded] = useState(null);
  const [open, setOpen] = useState(new Map());
  const [horizontal, setHorizontal] = useState(false);
  const geometry = useMemo(() => graphGeometry(bounds.width, compact, font, bounds.height, horizontal),
    [bounds.width, bounds.height, compact, font, horizontal]);
  const { perBranch: rootPageSize, nestedPageSize } = geometry;
  const [error, setError] = useState('');
  const currentRequests = useRef(new Map());
  const revisionRef = useRef(revision);
  const latestOpen = useRef(open);
  latestOpen.current = open;
  revisionRef.current = revision;

  function load(ref, offset = 0, reveal, edit = true) {
    const id = refKey(ref);
    const ticket = Symbol(id);
    currentRequests.current.set(id, ticket);
    return client.call('describe', { ref, offset, limit: id === rootId ? rootPageSize : nestedPageSize, reveal }).then((details) => {
      if (!edit || currentRequests.current.get(id) !== ticket || revisionRef.current !== revision) return details;
      setOpen((previous) => {
        const next = new Map(previous);
        next.delete(id);
        next.set(id, details);
        if (next.size > openLimit) {
          // Keep the route to the new node and discard the oldest unrelated window.
          const oldest = [...next].find(([key, branch]) => key !== rootId && !below(branch.ref, ref) && !below(branch.ref, selection));
          if (oldest) {
            for (const [key, branch] of next) if (below(oldest[1].ref, branch.ref)) next.delete(key);
          }
        }
        return next;
      });
      return details;
    });
  }

  // Read the current selection and open branches only when a new page is needed.
  // A click or a completed load alone must not start another fetch.
  const refreshBranches = useEffectEvent(() => {
    const scope = new Map();
    currentRequests.current = scope;
    let watching = true;
    const sameRoot = loaded?.client === client && loaded.rootId === rootId;
    const previous = sameRoot ? open : new Map();
    // A resize changes page capacity. Keep the current cards mounted while fetching
    // their new windows so keyboard focus and an in-progress double click survive.
    if (!sameRoot || loaded.revision !== revision) {
      setLoaded(null);
      setOpen(new Map());
    }
    setError('');
    const initial = async () => {
      const reveal = below(root, selection) ? selection.path[root.path.length] : undefined;
      const details = await load(root, pageOffset(previous.get(rootId)?.offset, rootPageSize), reveal);
      if (!watching) return;
      if (!isIssue(details.node) && previous.size <= 1 && !compact && !refocus) {
        const first = !horizontal && bounds.height >= geometry.height * 3 + geometry.gapY * 2 + 88 &&
          details.children.find((child) => isBranch(child) && child.count && details.children.length - 1 + Math.min(child.count, nestedPageSize) <= nestedPageSize);
        if (first) await load({ ...root, path: [...root.path, first.key] }).catch(() => {});
      }
      if (!watching) return;
      setLoaded({ client, revision, rootId, details });
      if (isIssue(details.node)) return;
      // Paging a branch moves its entry to the end. The root need not be first.
      for (const [id, branch] of previous) {
        if (!watching) return;
        if (id !== rootId && below(root, branch.ref)) await load(branch.ref, pageOffset(branch.offset, nestedPageSize)).catch(() => {});
      }
    };
    initial().catch((failure) => {
      if (watching && failure.name !== 'AbortError') setError(failure.message);
    });
    return () => { watching = false; scope.clear(); };
  });
  useEffect(() => refreshBranches(), [client, revision, rootId, rootPageSize, nestedPageSize]);

  useEffect(() => {
    if (!refocus || !loaded || loaded.revision !== revision || loaded.rootId !== rootId || !below(root, selection)) return;
    const paths = selection.path;
    let active = true;
    (async () => {
      for (let depth = root.path.length; depth < paths.length && active; depth++) {
        const ref = { ...root, path: paths.slice(0, depth) };
        const current = latestOpen.current.get(refKey(ref));
        if (!current?.children.some(({ key }) => key === paths[depth])) await load(ref, 0, paths[depth]);
      }
    })().catch((failure) => {
      if (active && failure.name !== 'AbortError') setError(failure.message);
    });
    return () => { active = false; };
  }, [refocus, loaded, revision, rootId]);

  const layout = useMemo(() => {
    const details = loaded?.details;
    if (!details || loaded.rootId !== rootId || loaded.revision !== revision) return layoutTree(null);
    function project(ref, node, label, level, parent) {
      const id = refKey(ref);
      const branch = open.get(id);
      return {
        id, ref, node, label, level, parent, branch,
        children: (branch?.children ?? []).map((child) =>
          project({ ...ref, path: [...ref.path, child.key] }, child, itemName(child.key, t, formatNumber), level + 1, ref)),
      };
    }
    const label = compact && !root.path.length ? details.reading?.title ?? title : title;
    return layoutTree(project(root, details.node, label, 0, null), horizontal, geometry);
  }, [open, loaded, rootId, revision, title, t, formatNumber, compact, horizontal, geometry]);

  function toggle(point) {
    if (point.branch && point.id !== rootId) {
      setOpen((previous) => {
        const next = new Map(previous);
        for (const [id, branch] of next) if (below(point.ref, branch.ref)) next.delete(id);
        return next;
      });
    } else if (!point.branch) {
      load(point.ref).catch((failure) => { if (failure.name !== 'AbortError') setError(failure.message); });
    }
  }
  function page(point, next) {
    load(point.ref, next).catch((failure) => { if (failure.name !== 'AbortError') setError(failure.message); });
  }
  const closed = layout.nodes.filter((point) => !point.branch && isBranch(point.node) && point.node.count);
  function expandLevel() {
    const focus = layout.nodes.find((point) => point.id === refKey(selection));
    for (const point of (focus && closed.includes(focus) ? [focus] : closed.slice(0, 8))) toggle(point);
  }
  if (error && !layout.nodes.length) return <Empty icon={CircleAlert} title={t('无法显示这部分', 'This branch is unavailable')}
    action={<StructuredDiagnostic message={error} />} />;
  if (!layout.nodes.length) return <div className="graph-loading"><Loader>{t('正在展开结构…', 'Opening the diagram…')}</Loader></div>;
  const describe = (node) => describeNode(node, t, formatNumber);
  return <Viewport layout={layout} compact={compact} selected={refKey(selection)} refocus={refocus} error={error} font={font}
    turn={() => setHorizontal(!horizontal)} expand={closed.length ? expandLevel : null}
    download={() => downloadDiagram(layout, font, layout.nodes[0].label, describe).catch((failure) => setError(failure.message))}
    copyDrawing={onCopyDrawing && (() => onCopyDrawing(editableTreeSnapshot(layout, font, describe)))}
    render={(point) => <GraphCard key={point.id} point={point} geometry={geometry} windowSize={point.id === rootId ? rootPageSize : nestedPageSize} selected={point.id === refKey(selection)}
      toggle={toggle} page={page} onInspect={onInspect} onTable={onTable} onEdit={onEdit} drag={drag} onMove={onMove} moving={moving} />} />;
}

const pageOffset = (offset = 0, size) => Math.floor(offset / size) * size;

function Viewport({ layout, selected, refocus, compact, error, render, font, turn, expand, download, copyDrawing }) {
  const { t, locale } = useLanguage();
  const zoomLabel = useMemo(() => new Intl.NumberFormat(locale, { style: 'percent' }).format, [locale]);
  const view = useRef(null);
  const [{ width, height }, setBounds] = useState({ width: 0, height: 0 });
  const [transform, setTransform] = useState({ x: 0, y: 0, scale: 1 });
  const [dragging, setDragging] = useState(false);
  const prior = useRef(null);
  const lastFocus = useRef(0);
  const pointers = useRef(new Map());
  const pan = useRef(null);
  const current = useRef(transform);
  current.current = transform;
  const root = layout.nodes[0];
  const card = layout.geometry;

  function setPosition(next) { current.current = next; setTransform(next); }
  function zoom(factor, x = width / 2, y = height / 2) {
    const position = current.current;
    setPosition(zoomTransform(position, position.scale * factor, x, y));
  }
  function center(overview = false) {
    setPosition(fitTransform(layout, width, height, overview));
  }
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([{ contentRect }]) => {
      setBounds({ width: contentRect.width, height: contentRect.height });
    });
    observer.observe(view.current);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (!width || !height || !root) return;
    const previous = prior.current;
    const rotated = previous?.horizontal !== layout.horizontal;
    const notices = refocus && (refocus !== lastFocus.current || rotated && previous);
    const target = notices ? layout.nodes.find((point) => point.id === selected) : null;
    if (target && target.id !== root.id) {
      const scale = Math.max(.85, current.current.scale);
      setPosition({ scale, x: width / 2 - (target.x + card.width / 2) * scale, y: height * .45 - (target.y + card.height / 2) * scale });
      lastFocus.current = refocus;
    } else if (target) {
      center(false);
      lastFocus.current = refocus;
    } else if (!previous || rotated || previous.width !== width || previous.height !== height || previous.root.id !== root.id) {
      center(false);
    } else if (previous.root !== root) {
      const now = current.current;
      const anchor = layout.nodes.find((node) => node.id === selected) ?? root;
      const before = previous.nodes.find((node) => node.id === anchor.id) ?? previous.root;
      setPosition({ ...now, x: now.x + (before.x - anchor.x) * now.scale, y: now.y + (before.y - anchor.y) * now.scale });
    }
    prior.current = { root, width, height, horizontal: layout.horizontal, nodes: layout.nodes };
  }, [layout, width, height, compact, refocus, selected]);

  useEffect(() => {
    const element = view.current;
    const wheel = (event) => {
      event.preventDefault();
      const position = current.current;
      const speed = event.deltaMode === 1 ? 14 : 1;
      if (event.ctrlKey || event.metaKey) {
        const rect = element.getBoundingClientRect();
        const factor = Math.exp(-event.deltaY * speed / 485);
        setPosition(zoomTransform(position, position.scale * factor, event.clientX - rect.left, event.clientY - rect.top));
      } else {
        setPosition({ ...position, x: position.x - speed * (event.shiftKey && !event.deltaX ? event.deltaY : event.deltaX),
          y: position.y - (event.shiftKey && !event.deltaX ? 0 : speed * event.deltaY) });
      }
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, []);

  function down(event) {
    if (event.button !== 0 || event.target.closest('.node-card')) return;
    const viewport = view.current;
    viewport.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    pan.current = gesture(pointers.current);
    setDragging(true);
  }
  function move(event) {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const before = pan.current;
    const next = gesture(pointers.current);
    const position = current.current;
    const delta = { ...position, x: position.x + next.x - before.x, y: position.y + next.y - before.y };
    if (before.distance && next.distance) {
      const rect = view.current.getBoundingClientRect();
      setPosition(zoomTransform(delta, delta.scale * next.distance / before.distance, next.x - rect.left, next.y - rect.top));
    } else setPosition(delta);
    pan.current = next;
  }
  function up(event) {
    pointers.current.delete(event.pointerId);
    pan.current = gesture(pointers.current);
    if (!pan.current) setDragging(false);
  }
  function keyboard(event) {
    if (event.target !== view.current) return;
    const key = event.key;
    if (key === '+' || key === '=') zoom(1.15);
    else if (key === '-') zoom(1 / 1.15);
    else if (key === 'Home') center(true);
    else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key)) {
      const now = current.current;
      setPosition({ ...now, x: now.x + (({ ArrowLeft: 44, ArrowRight: -44 })[key] ?? 0), y: now.y + (({ ArrowUp: 44, ArrowDown: -44 })[key] ?? 0) });
    } else return;
    event.preventDefault();
  }
  return <>
    <div ref={view} className={'tree-canvas' + (dragging ? ' panning' : '')} tabIndex={0}
      role="region" aria-label={t('可拖动的树状图', 'Pannable tree diagram')} data-scale={transform.scale.toFixed(2)}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up} onKeyDown={keyboard}>
      <div className="tree-world" dir="ltr" style={{ width: layout.width, height: layout.height,
        transform: 'translate3d(' + transform.x + 'px,' + transform.y + 'px,0) scale(' + transform.scale + ')',
        '--node-font': font + 'px' }}>
        <svg className="tree-connections" width={layout.width} height={layout.height} aria-hidden="true">
          {layout.edges.map((edge) => <path key={edge.id} d={connectionPath(edge, layout.horizontal)} />)}
        </svg>
        {layout.nodes.map(render)}
      </div>
      {error && <div className="graph-error" role="alert">{t('无法完成树图操作。', 'The diagram action could not be completed.')}
        <StructuredDiagnostic message={error} /></div>}
    </div>
    <div className="graph-controls">
      <div className="zoom-pill">
        <IconButton icon={Minus} label={t('缩小树图', 'Zoom out')} onClick={() => zoom(1 / 1.18)} />
        <output aria-label={t('缩放比例', 'Diagram zoom')} data-max-label={zoomLabel(maximumGraphZoom)}>
          <span>{zoomLabel(transform.scale)}</span>
        </output>
        <IconButton icon={Plus} label={t('放大树图', 'Zoom in')} onClick={() => zoom(1.18)} />
        <span />
        <IconButton icon={Scan} label={t('调整到舒适视野', 'Fit visible tree')} onClick={() => center(true)} />
        {!compact && <>
          <IconButton icon={layout.horizontal ? ArrowDown : ArrowRight} label={layout.horizontal ? t('纵向布局', 'Arrange top to bottom') : t('横向布局', 'Arrange left to right')} onClick={turn} />
          <IconButton icon={Layers} label={t('展开附近分支', 'Expand nearby branches')} onClick={expand ?? undefined} disabled={!expand} />
          <IconButton icon={ImageDown} label={t('下载当前树图图片', 'Download visible diagram as PNG')} onClick={download} />
        </>}
      </div>
      {copyDrawing && <Button icon={ArrowUpRight} className="graph-copy-action" onClick={copyDrawing}>
        {t('在绘图工作台中继续编辑', 'Continue editing in Diagram Studio')}
      </Button>}
      {!compact && <span className="graph-tip">{t('拖动空白处浏览，拖动卡片调整分支', 'Drag the background to move, or drag a card to move a branch')}</span>}
    </div>
  </>;
}

function gesture(pointers) {
  const [a, b] = pointers.values();
  return !a ? null : b ? { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y) } : a;
}

function GraphCard({ point, geometry, windowSize, selected, toggle, page, onInspect, onTable, onEdit, drag, onMove, moving }) {
  const { t, formatNumber } = useLanguage();
  const { node, label, level, branch, ref, x, y, parent } = point;
  const [drop, setDrop] = useState('');
  const isRoot = level === 0;
  const folder = isBranch(node);
  const Icon = isIssue(node) ? CircleAlert : isRoot ? FileText : folder ? node.kind === 'array' ? List : Braces :
    node.link ? Link2 : node.kind === 'number' ? Hash : node.kind === 'boolean' ? ToggleLeft : Type;
  const description = describeNode(node, t, formatNumber);
  const branchRemove = ref.path.length > 0 && !isIssue(node);
  function placement(event) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const progress = (event.clientY - bounds.top) / bounds.height;
    return folder && (!parent || progress > .22 && progress < .78) ? 'inside' :
      parent ? progress < .5 ? 'before' : 'after' : '';
  }
  const numberShown = branch?.children.length ?? 0;
  return <div className={'node-card node-' + node.kind + (isRoot ? ' node-root' : '') + (selected ? ' node-selected' : '') + (drop ? ' node-drop-' + drop : '')}
    style={{ width: geometry.width, height: geometry.height, left: x, top: y }} data-node-label={label} draggable={branchRemove}
    onDragStart={(event) => {
      if (!branchRemove || event.target.closest('.node-fold, .node-pager')) { event.preventDefault(); return; }
      drag.current = ref;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData(branchTransfer, 'strata');
    }} onDragEnd={() => { drag.current = null; setDrop(''); }}
    onDragOver={(event) => {
      if (!drag.current || !event.dataTransfer.types.includes(branchTransfer) || below(drag.current, ref)) return;
      const candidate = placement(event);
      if (!candidate) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      setDrop(candidate);
    }} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setDrop(''); }} onDrop={(event) => {
      if (!drag.current) return;
      const target = placement(event);
      const source = drag.current;
      drag.current = null;
      setDrop('');
      if (!target || below(source, ref)) return;
      event.preventDefault();
      onMove(source, ref, target);
    }}>
    <button className="node-body" type="button" title={label} aria-current={selected ? 'true' : undefined}
      onDoubleClick={() => { if (!moving && !folder && !isIssue(node)) onEdit(ref); }}
      onClick={() => {
        if (moving && folder) onMove(moving, ref, 'inside');
        else onInspect(ref);
      }}>
      <span className="node-symbol"><Icon size={17} strokeWidth={1.8} /></span>
      <span className="node-copy"><strong dir="auto">{label}</strong><span dir="auto" title={description}>{description}</span></span>
    </button>
    {branchRemove && <button type="button" className="node-grip" aria-label={t('移动 {name}', 'Move {name}', { name: label })}
      onClick={() => onInspect(ref, true)}>
      <GripVertical size={16} />
    </button>}
    {folder && !isRoot && node.count > 0 && <IconButton className="node-fold" icon={branch ? Minus : Plus}
      label={branch ? t('折叠 {name}', 'Collapse {name}', { name: label }) : t('展开 {name}', 'Expand {name}', { name: label })}
      aria-expanded={Boolean(branch)} onClick={() => toggle(point)} />}
    {node.table && node.count > 0 && <IconButton className={'node-table' + (!isRoot ? ' beside-fold' : '')} icon={Table2}
      label={t('预览 {name} 的表格', 'Preview table for {name}', { name: label })} onClick={() => onTable(ref)} />}
    {node.link && <a className="icon-button node-table" href={node.link} draggable={false} target="_blank" rel="noopener noreferrer"
      aria-label={t('打开 {name} 的链接', 'Open link for {name}', { name: label })} title={node.link}><ArrowUpRight size={15} /></a>}
    {folder && branch && node.count > windowSize && <div className="node-pager">
      <IconButton icon={ChevronLeft} label={t('{name} 的上一组', 'Previous items in {name}', { name: label })} disabled={branch.offset <= 0} onClick={() => page(point, branch.offset - windowSize)} />
      <span>{formatNumber(branch.offset + 1)}–{formatNumber(branch.offset + numberShown)} / {formatNumber(node.count)}</span>
      <IconButton icon={ChevronRight} label={t('{name} 的下一组', 'Next items in {name}', { name: label })} disabled={branch.offset + numberShown >= node.count} onClick={() => page(point, branch.offset + windowSize)} />
    </div>}
    {drop && <span className="node-drop-hint">{drop === 'inside' ? t('放到这里面', 'Move inside') : drop === 'before' ?
      <><ArrowUp size={12} />{t('放到前面', 'Move before')}</> : <><ArrowDown size={12} />{t('放到后面', 'Move after')}</>}</span>}
  </div>;
}
