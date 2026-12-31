import { useState } from 'react';
import { ArrowRight, ArrowUpRight, Braces, CodeXml, Copy, FileWarning, ListTree, Pencil, Plus, ScanLine, Trash2 } from 'lucide-react';
import { Button, Empty, IconButton, Loader } from '../shared/ui.jsx';
import { useScopedCopy } from '../shared/use-scoped-copy.js';
import { useLanguage } from '../shared/locale.jsx';
import { jsonPointer, pathLabel } from '../data/json.js';
import { TypeMark, Value, branchCount, isBranch, isIssue, pathKey, recordLabel } from './value.jsx';
import { RecordExcerpt, RecordNotice } from './ReaderFeedback.jsx';
import { StructuredDiagnostic } from './StructuredDiagnostic.jsx';

export function Inspector({ active, details, lines, view, report, select, edit, show, writing, extra }) {
  const { t } = useLanguage();
  return <div className="pane-scroll inspector-scroll">
      {details.pending && <div className="pane-loading"><Loader>{t('正在读取内容…', 'Reading selection…')}</Loader></div>}
      {details.error && <Empty icon={FileWarning} title={t('这部分无法打开', 'Selection unavailable')}
        action={<StructuredDiagnostic message={details.error} />} />}
      {details.value && <DetailContent active={active} key={JSON.stringify(details.value.ref)} data={details.value} lines={lines} select={select}
        edit={edit} show={show} view={view} report={report} writing={writing} extra={extra} />}
      {!details.pending && !details.error && !details.value && <Empty icon={ScanLine} title={t('请选择内容', 'Select a value')} />}
    </div>;
}

function DetailContent({ active, data, lines, select, edit, show, report, view, writing, extra }) {
  const { t, formatNumber } = useLanguage();
  const clipboard = useScopedCopy(data, { active });
  const [more, setMore] = useState(false);
  const { node, ref, children, parentKind } = data;
  const last = ref.path.at(-1);
  const record = lines ? recordLabel(ref.row, t, formatNumber) : '';
  const rootLabel = lines ? data.reading?.title ?? record : t('整个文件', 'Entire file');
  const title = ref.path.length ? pathKey(last) : rootLabel;
  const path = pathLabel(ref.path);
  async function copyPath() {
    try {
      const pointer = jsonPointer(ref.path);
      if (await clipboard.copy(lines ? '#' + (ref.row + 1) + pointer : pointer || '$')) report(t('已复制位置。', 'Copied path.'));
    } catch { report(t('无法复制路径。请选中路径后手动复制。', 'Could not copy the path. Select and copy it manually.'), true); }
  }
  return <>
    <div className="inspect-intro">
      <div className="inspect-type"><TypeMark kind={node.kind} label />
        {isBranch(node) && <span>{branchCount(node, t, formatNumber)}</span>}
        {node.kind === 'string' && <span>{t('字符数（{count}）', 'Characters ({count})', { count: formatNumber(node.length) })}</span>}
      </div>
      <h2 title={title} dir="auto">{title}</h2>
      <div className="path-chip"><span>{record && <>{record} · </>}<bdi dir="ltr"><code title={path}>{path}</code></bdi></span>
        <IconButton icon={Copy} label={t('复制这个位置', 'Copy selected path')} onClick={copyPath} /></div>
      <div className="inspect-actions">
        <Button icon={Pencil} disabled={writing} onClick={() => edit('set')}>{isIssue(node) ? t('替换这行', 'Replace line') : t('修改内容', 'Edit')}</Button>
        {isBranch(node) && <Button icon={Plus} disabled={writing} onClick={() => edit('add')}>{node.kind === 'object' ? t('添加字段', 'Add field') : t('添加一项', 'Add item')}</Button>}
        {node.xml && <Button icon={CodeXml} disabled={writing} onClick={() => show('source', 'xml')}>{t('阅读 XML', 'View XML')}</Button>}
      </div>
    </div>
    {extra}
    {isIssue(node) ? <div className="inspector-group">
      <RecordNotice details={data} />
      {data.truncated && <p className="muted"><RecordExcerpt /> {t('下载时会保留未改动行的原始字节。', 'The download keeps the original bytes for unchanged lines.')}</p>}
      {view !== 'source' && <Button onClick={() => show('source')}>{t('查看原文', 'Original text')}</Button>}
    </div> : isBranch(node) ? <div className="inspector-group">
      <div className="group-label">{node.kind === 'object' ? t('包含字段', 'Fields') : t('包含条目', 'Items')}</div>
      {children.length === 0 && <span className="muted">{t('这里是空的', 'Empty')}</span>}
      <div className="property-list">
        {children.slice(0, more ? 24 : 7).map((child) => <div className="property-row" key={child.key}>
          <button className="property-key" type="button" title={pathKey(child.key)} onClick={() => select({ ...ref, path: [...ref.path, child.key] })}>
            <TypeMark kind={child.kind} /><bdi>{pathKey(child.key)}</bdi>
          </button>
          <div className="property-value"><Value node={child} tight /></div>
        </div>)}
      </div>
      {children.length > 7 && !more && <Button className="ghost" icon={Plus} onClick={() => setMore(true)}>{t('展开更多', 'Show more')}</Button>}
      {more && node.count > 24 && <Button className="ghost" icon={ListTree} onClick={() => show('tree')}>{t('回树图看全部内容', 'Browse all items in the diagram')}</Button>}
    </div> : <div className="inspector-group">
      <div className="group-label">{t('内容', 'Value')}</div>
      <div className="scalar-card"><Value node={node} /></div>
      {node.truncated && <Button className="ghost" icon={ArrowRight} onClick={() => show('source')}>{t('阅读全文', 'Read full value')}</Button>}
      {node.link && <a className="standalone-link" href={node.link} target="_blank" rel="noopener noreferrer">{t('打开链接', 'Open link')} <ArrowUpRight size={14} /></a>}
    </div>}
    <div className="inspector-group inspect-more">
      {parentKind === 'object' && <Button className="ghost" icon={Pencil} onClick={() => edit('rename')} disabled={writing}>{t('改字段名称', 'Rename field')}</Button>}
      {(lines || ref.path.length > 0) && <Button className="ghost text-danger" icon={Trash2} disabled={writing} onClick={() => edit('remove')}>
        {ref.path.length ? t('删除这个值', 'Remove selected value') : t('删除这条记录', 'Remove record')}
      </Button>}
      {view === 'table' && isBranch(node) && <Button className="ghost" icon={Braces} onClick={() => show('tree')}>{t('回到树图', 'Back to diagram')}</Button>}
    </div>
  </>;
}
