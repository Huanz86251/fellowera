import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useMemo, useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog } from '../shared/ui.jsx';
import { localFiles } from './archive.js';
import { diagnosticGuidance } from './diagnosticRepairs.js';
import { SourceChangePreview } from './SourceChangePreview.jsx';

export function RepairHint({ guide }) {
  const { t } = useLanguage();
  if (guide.type === 'spelling' || guide.type === 'syntax') return null;
  if (guide.type === 'index-entry') {
    if (guide.fixes.length) return <p>{t('如果要在索引中原样显示额外的 ', 'Apply this change if the extra ')}
      <code>{guide.separator}</code>{t('，可以应用下面的修改。', ' should appear in the printed index.')}</p>;
    if (guide.locations.length > 1) return <p>{t('多个源码位置与这个条目匹配。打开相关位置，确认要修改的那一处。', 'Several source locations match this entry. Open them to choose the intended one.')}</p>;
    return <p>{guide.locations.length
      ? t('打开匹配的源码，按编译器提示检查索引条目。', 'Open the matching source and check the index entry against the compiler message.')
      : t('查看生成的条目，在源码中核对写入它的命令。', 'Use the generated entry to find the command that wrote it.')}</p>;
  }
  if (guide.type === 'database') return <p>{t('编译器需要这个路径上的本地书目文件。请选择该数据库的原文件。',
    'The compiler needs a local bibliography at this path. Choose the original database file.')}</p>;
  if (guide.type === 'duplicate') return <p>{t('同一个标签有多处定义。打开相关章节，保留应指向的标签，其余请改成不同的键。',
    'This label has more than one definition. Inspect the relevant sections and give the other definitions distinct keys.')}</p>;
  if (guide.ambiguous) return <p>{t('找到多条同名定义。打开源文件确认要引用的条目，再为其他定义换一个键。',
    'Several definitions have this key. Check the source to identify the intended definition and give the others distinct keys.')}</p>;
  if (guide.library) return <p>{t('本地书目里已找到这个键。将书目登记给编译器后，可重新检查结果。',
    'The key is already in a local bibliography. Register that bibliography with the compiler and check the next build.')} <code>{guide.library}</code></p>;
  return <p>{guide.type === 'citation'
    ? t('检查引文键的拼写和当前编译使用的 .bib。可从已登记书目中选择正确的键。',
      'Check the citation spelling and the .bib files used by this build. Choose the intended key from a registered bibliography.')
    : t('检查引用键与目标位置的标签是否完全一致。', 'Check that the reference key matches the label on its target.')}</p>;
}

export function RepairEdits({ fixes, project, apply, trial, direct, scope, openSource }) {
  const { t } = useLanguage();
  const [selected, setSelected] = useState(0);
  if (!fixes.length) return null;
  const fix = fixes[selected] ?? fixes[0];
  return <div className="latex-repair-edits">
    {fixes.length > 1 && <label>{t('选择要修复的位置', 'Choose a source occurrence')}
      <select value={selected} onChange={(event) => setSelected(Number(event.target.value))}>
        {fixes.map(({ path, line, from }, index) => <option value={index} key={path + ':' + from}>
          {index + 1} / {fixes.length} · {path}:{line}
        </option>)}
      </select>
    </label>}
    {openSource ? <Button className="latex-repair-path latex-index-source-link" onClick={() => openSource(fix)}>{fix.path}:{fix.line}</Button>
      : <code className="latex-repair-path">{fix.path}:{fix.line}</code>}
    {scope?.(fix)}
    <SourceChangePreview source={project.files[fix.path]} from={fix.from} to={fix.to} insert={fix.insert}
      open inline={trial || direct} revisedLabel={direct ? t('修订后', 'Revised') : undefined} />
    <Button variant="primary" onClick={() => apply(fix)}>{trial
      ? t('修复并重新试编译', 'Fix and recompile trial')
      : direct ? t('应用修复', 'Apply repair') : t('应用修复并编译', 'Apply fix and compile')}</Button>
  </div>;
}

function DatabaseInput({ path, apply, setError }) {
  const { t } = useLanguage();
  const file = useRef(null);
  const attempt = useRef(0);
  const [selected, setSelected] = useState(null);
  const [reading, setReading] = useState(false);
  async function stage(input) {
    if (!input) return;
    const id = ++attempt.current;
    setSelected(null);
    setReading(true);
    setError('');
    try {
      if (!/\.bib$/i.test(input.name)) throw new Error(t('请选择 .bib 文件。', 'Choose a .bib file.'));
      const [text] = Object.values(await localFiles([input]));
      if (typeof text !== 'string' || !text.trim()) throw new Error(t('书目文件为空或无法读取。', 'The bibliography file is empty or unreadable.'));
      if (id === attempt.current) setSelected({ name: input.name, text });
    } catch (failure) {
      if (id === attempt.current) setError(failure.message);
    } finally {
      if (id === attempt.current) setReading(false);
    }
  }
  return <div className="latex-repair-database">
    <input type="file" accept=".bib" className="sr-only" tabIndex={-1} ref={file}
      aria-label={t('选择本地 .bib', 'Select local .bib')}
      onChange={(event) => { void stage(event.currentTarget.files?.[0]); event.currentTarget.value = ''; }} />
    <Button icon={Upload} onClick={() => file.current?.click()} disabled={reading}>{t('选择 .bib 文件', 'Choose .bib file')}</Button>
    {selected && <>
      <p><strong>{t('将添加到', 'Add to')}</strong> <code>{path}</code><br />
        <small>{t('已选文件', 'Selected file')} <code>{selected.name}</code></small></p>
      <Button variant="primary" onClick={() => apply(selected.text)}>{t('添加书目并编译', 'Add bibliography and compile')}</Button>
    </>}
  </div>;
}

export function DiagnosticRepairDialog({ topic, project, select, repair, importDatabase, dismiss }) {
  const { t } = useLanguage();
  const [error, setError] = useState('');
  const guide = useMemo(() => diagnosticGuidance(project, topic), [project, topic]);
  const visible = guide.locations.slice(0, 6);
  const indexing = topic.type === 'index-entry';
  const direct = topic.type === 'spelling' || topic.type === 'syntax';
  const title = direct ? t('预览修改', 'Preview changes') : indexing ? t('检查索引条目', 'Review index entry')
    : topic.type === 'database' ? t('补齐本地书目', 'Add missing bibliography') : t('修复引用诊断', 'Repair reference diagnostic');
  return <Dialog title={title} dismiss={dismiss} className="latex-insertion-dialog latex-diagnostic-repair-dialog">
    <div className="latex-dialog-form">
      {!direct && <strong className="latex-repair-path"><code>{indexing ? topic.path + ':' + topic.line : topic.key || topic.path}</code></strong>}
      <RepairHint guide={guide} />
      {indexing && <details className="latex-index-evidence" open={!guide.fixes.length}>
        <summary>{t('MakeIndex 报告', 'MakeIndex report')}</summary>
        <p>{guide.nativeMessage}</p>
        {guide.row && <pre>{guide.row}</pre>}
      </details>}
      {topic.type === 'database'
        ? <DatabaseInput path={topic.path} setError={setError} apply={(text) => setError(importDatabase(topic.path, text) || '')} />
        : <>
          <RepairEdits fixes={guide.fixes} project={project} apply={(fix) => setError(repair(fix) || '')} direct={direct}
            openSource={indexing || direct ? (fix) => setError(select(visible.find(({ path, line }) => path === fix.path && line === fix.line) || fix) || '') : undefined} />
          {visible.length > 0 && !((indexing || direct) && guide.fixes.length) && <div className="latex-inline-actions latex-diagnostic-source-links">
            {[...new Map(visible.map((location) => [location.path + ':' + location.line, location]))].map(([name, location]) =>
              <Button key={name} onClick={() => setError(select(location) || '')}>{name}</Button>)}
          </div>}
        </>}
      {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
      <div className="dialog-actions"><Button onClick={dismiss}>{t('关闭', 'Close')}</Button></div>
    </div>
  </Dialog>;
}
