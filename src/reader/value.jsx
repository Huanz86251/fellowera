import { ArrowUpRight, Braces, Brackets, Hash, Type, ToggleRight, TriangleAlert } from 'lucide-react';
import { pathLabel } from '../data/json.js';
import { useLanguage } from '../shared/locale.jsx';

const kinds = {
  object: { icon: Braces }, array: { icon: Brackets }, number: { icon: Hash }, string: { icon: Type },
  boolean: { icon: ToggleRight }, null: { short: '∅' }, invalid: { icon: TriangleAlert },
  blank: { short: '–' }, oversize: { icon: TriangleAlert },
};

export const isBranch = (value) => value?.kind === 'array' || value?.kind === 'object';
export const isIssue = (value) => ['invalid', 'blank', 'oversize'].includes(value?.kind);
export const refKey = (ref) => ref ? JSON.stringify([ref.row, ...ref.path]) : '';
export const pathKey = (segment) => typeof segment === 'number' ? '[' + segment + ']' : segment || '""';
export const itemName = (segment, t, formatNumber) => typeof segment === 'number' ?
  t('第 {count} 项', 'Item {count}', { count: formatNumber(segment + 1) }) : pathKey(segment);
export const recordLabel = (row, t, formatNumber) => t('第 {count} 条记录', 'Record {count}', { count: formatNumber(row + 1) });

export function columnNames(columns, { valueLabel = 'Value', indexLabel } = {}) {
  const names = new Map();
  const occupied = new Set(indexLabel ? [indexLabel] : []);
  const repeated = new Set();
  for (const { id, label } of columns) {
    if (names.has(id)) continue;
    const name = id === 'value' ? valueLabel : label;
    if (occupied.has(name)) repeated.add(name);
    occupied.add(name);
    names.set(id, name);
  }
  for (const { id, path } of columns) {
    if (!repeated.has(names.get(id))) continue;
    const full = pathLabel(path);
    let name = full;
    for (let suffix = 2; occupied.has(name); suffix++) name = full + ' (' + suffix + ')';
    occupied.add(name);
    names.set(id, name);
  }
  return names;
}

export function branchCount(node, t, formatNumber) {
  const count = formatNumber(node.count);
  return node.kind === 'array' ? t('项目（{count}）', 'Items ({count})', { count }) :
    t('字段（{count}）', 'Fields ({count})', { count });
}

function kindName(kind, t) {
  switch (kind) {
    case 'object': return t('对象', 'object');
    case 'array': return t('数组', 'array');
    case 'number': return t('数字', 'number');
    case 'string': return t('字符串', 'string');
    case 'boolean': return t('布尔值', 'boolean');
    case 'null': return t('空值', 'null');
    case 'invalid': return t('无效的 JSON', 'Invalid JSON');
    case 'blank': return t('空行', 'Blank line');
    case 'oversize': return t('过长的行', 'Oversize line');
    default: return undefined;
  }
}

export function TypeMark({ kind, label = false }) {
  const { t } = useLanguage();
  const spec = kinds[kind];
  if (!spec) return null;
  const Icon = spec.icon;
  const name = kindName(kind, t);
  return <span className={'type-mark type-' + kind + (label ? ' labelled' : '')} title={name}>
    {Icon ? <Icon size={13} aria-hidden="true" /> : <span aria-hidden="true">{spec.short}</span>}{label && name}
  </span>;
}

export function Value({ node, column, tight = false }) {
  const { t, formatNumber } = useLanguage();
  if (!node) return <span className="missing" title={t('缺少字段', 'Field missing')}>—</span>;
  const { kind, preview, count, truncated, link, xml } = node;
  if (kind === 'object' || kind === 'array') return <span className={'branch-value type-' + kind} dir="ltr">
    {kind === 'object' ? '{' + formatNumber(count) + '}' : '[' + formatNumber(count) + ']'}</span>;
  if (isIssue(node)) return <TypeMark kind={kind} label />;
  if (link) return <a className="value-link" href={link} target="_blank" rel="noopener noreferrer" title={link} onClick={(event) => event.stopPropagation()}>
    <span>{preview}</span><ArrowUpRight size={13} aria-hidden="true" /></a>;
  if (column === 'status' && ['deployed', 'warning', 'queued', 'failed', 'success', 'error', 'running'].includes(preview)) {
    return <span className={'state-chip state-' + preview}><i />{preview}</span>;
  }
  return <span className={'value type-' + kind + (tight ? ' tight' : '')}
    title={truncated ? t('选中后可查看完整内容', 'Select to inspect the full value') : undefined}>
    {xml && tight ? <span className="xml-chip">XML</span> : null}<bdi>{kind === 'string' && preview === '' ? '""' : preview}{truncated && '…'}</bdi>
  </span>;
}

export function Syntax({ text, language = 'json', wrap = false }) {
  const pieces = [];
  if (text.length <= 220_000) {
    const pattern = language === 'xml' ?
      /<!--[\s\S]*?-->|<[^>]*>|&(?:#\w+|\w+);/g :
      /"(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?|\b(?:true|false|null)\b/g;
    let through = 0;
    for (const item of text.matchAll(pattern)) {
      const [fragment] = item;
      const position = item.index;
      if (position > through) pieces.push(text.slice(through, position));
      const kind = language === 'xml' ? 'tag' : fragment.startsWith('"') ?
        (/^\s*:/.test(text.slice(position + fragment.length, position + fragment.length + 64)) ? 'key' : 'string') :
        fragment === 'null' ? 'null' : ['true', 'false'].includes(fragment) ? 'boolean' : 'number';
      pieces.push(<span key={position} className={'syntax-' + kind}>{fragment}</span>);
      through = position + fragment.length;
    }
    if (through < text.length) pieces.push(text.slice(through));
  }
  return <pre className={'syntax' + (wrap ? ' wrap' : '')} dir="ltr"><code>{pieces.length ? pieces : text}</code></pre>;
}
