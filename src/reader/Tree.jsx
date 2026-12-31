import { useEffect, useRef, useState } from 'react';
import { Braces, ChevronDown, ChevronRight, CornerDownRight, FileWarning, Plus } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Empty, Loader, Pagination, useRemote } from '../shared/ui.jsx';
import { TypeMark, Value, branchCount, isBranch, isIssue, itemName, refKey } from './value.jsx';
import { RecordNotice } from './ReaderFeedback.jsx';
import { StructuredDiagnostic } from './StructuredDiagnostic.jsx';

const windowSize = 50;
const collectionPreviewSize = 20;
const expandedPreviewItems = 3;

export function Tree({ client, revision, root, title, selected, select, onEdit, append, previewCollections }) {
  const { t } = useLanguage();
  const resource = useRemote(client, 'describe', root ? revision + ':' + refKey(root) : null, { ref: root, limit: 0 });
  if (!root) return <Empty icon={Braces} title={t('没有可读的记录', 'No records to inspect')} action={append && <button type="button" className="button" onClick={append}><Plus size={16} />{t('新增记录', 'Add record')}</button>} />;
  if (resource.pending) return <div className="pane-loading"><Loader>{t('正在读取内容…', 'Reading selection…')}</Loader></div>;
  if (resource.error) return <Empty icon={FileWarning} title={t('无法打开此内容', 'Value unavailable')}
    action={<StructuredDiagnostic message={resource.error} />} />;
  const details = resource.value;
  if (isIssue(details.node)) return <Empty icon={FileWarning} title={t('可在原文中查看这条记录', 'Open the original text for this record')}
    action={<RecordNotice details={details} />} />;
  return <div className="tree-scroll pane-scroll"><div className="tree" aria-label={t('JSON 逐项阅读', 'JSON tree')}>
    <TreeNode key={refKey(root)} client={client} revision={revision} node={details.node} target={root} label={title ?? '$'}
      selected={selected} select={select} onEdit={onEdit} depth={0}
      previewCollections={previewCollections} expandObjects={details.node.kind === 'object' && details.node.count <= 10} />
  </div></div>;
}

function TreeNode({ client, revision, node, target, label, selected, select, onEdit, depth, expandObjects, previewCollections, previewArray, previewItem }) {
  const { t, formatNumber } = useLanguage();
  const key = refKey(target);
  const focus = refKey(selected);
  const exact = focus === key;
  const contains = selected && selected.row === target.row && selected.path.length > depth &&
    target.path.every((part, index) => part === selected.path[index]);
  const [choice, setChoice] = useState(null);
  const [page, setPage] = useState(null);
  const openByDefault = depth === 0 || contains || previewArray || previewItem ||
    (expandObjects && depth === 1 && node.kind === 'object' && node.count <= 8);
  const open = isBranch(node) && node.count > 0 && (choice?.focus === focus ? choice.open : openByDefault);
  const limit = previewArray ? collectionPreviewSize : windowSize;
  const reveal = contains && page?.focus !== focus ? selected.path[depth] : undefined;
  const offset = page?.focus === focus ? page.offset : 0;
  const branch = useRemote(client, 'describe', open ? JSON.stringify([revision, key, offset, limit, reveal]) : null, {
    ref: target, offset, limit, reveal,
  });
  const firstCollection = previewCollections && expandObjects
    ? branch.value?.children.find(({ kind, count }) => kind === 'array' && count > 0)
    : null;
  const row = useRef(null);
  useEffect(() => {
    if (exact && depth > 0) row.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [exact, depth]);
  return <div className="tree-node">
    <div ref={row} className={'tree-row' + (exact ? ' selected' : '')} style={{ '--depth': Math.min(36, depth) }}>
      {isBranch(node) && node.count > 0 ? <button className="tree-toggle" aria-label={open ? t('收起 {name}', 'Collapse {name}', { name: label }) :
        t('展开 {name}', 'Expand {name}', { name: label })}
        aria-expanded={open} type="button" onClick={() => setChoice({ focus, open: !open })}>
        {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}</button> : <span className="tree-indent" />}
      <button className="tree-key" type="button" aria-current={exact ? 'true' : undefined} title={label} onClick={() => select(target)}>
        <TypeMark kind={node.kind} /><span>{label}</span>
      </button>
      <div className="tree-value" onDoubleClick={(event) => { if (!event.target.closest('a') && !isBranch(node)) onEdit(target); }}>
        <Value node={node} tight />
      </div>
      {isBranch(node) && <span className="tree-count">{branchCount(node, t, formatNumber)}</span>}
    </div>
    {open && <div className="tree-children">
      {branch.pending && <div className="tree-message" style={{ '--depth': Math.min(36, depth + 1) }}><Loader>{t('正在读取字段…', 'Reading fields…')}</Loader></div>}
      {branch.error && <div className="tree-message error-text">{t('无法打开此内容', 'Value unavailable')}
        <StructuredDiagnostic message={branch.error} /></div>}
      {branch.value?.children.map((child) =>
        <TreeNode key={child.key} client={client} revision={revision} node={child} target={{ ...target, path: [...target.path, child.key] }}
          label={itemName(child.key, t, formatNumber)} selected={selected} select={select} onEdit={onEdit} depth={depth + 1} expandObjects={expandObjects}
          previewArray={child === firstCollection} previewItem={previewArray && child.key < expandedPreviewItems &&
            child.kind === 'object' && child.count <= 8} />)}
      {branch.value && node.count > limit && <div className="tree-pages" style={{ '--depth': Math.min(36, depth + 1) }}>
        <CornerDownRight size={15} />
        <Pagination offset={branch.value.offset} total={node.count} size={limit} onChange={(next) => setPage({ focus, offset: next })} countLabel={t('个字段', 'fields')} />
      </div>}
    </div>}
  </div>;
}
