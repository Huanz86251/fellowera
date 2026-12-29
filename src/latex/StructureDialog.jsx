import { previewPrefix } from '../shared/text-segments.js';
import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useId, useMemo, useRef, useState } from 'react';
import { ListPlus } from 'lucide-react';
import { Button, Dialog, Segmented } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { documentStructure, sections, structureInsertion } from './structure.js';
import { SourceChangePreview } from './SourceChangePreview.jsx';

export function StructureDialog({ project, location, context, stale, submit, select, dismiss }) {
  const { t } = useLanguage();
  const model = useMemo(() => context || documentStructure(project), [context, project]);
  const [kind, setKind] = useState('heading');
  const [title, setTitle] = useState('');
  const [level, setLevel] = useState(model.levels[0] ?? '');
  const [separate, setSeparate] = useState(false);
  const [unnumbered, setUnnumbered] = useState(context?.heading.starred ?? false);
  const [error, setError] = useState('');
  const titleInput = useRef(null);
  const destinationId = useId();
  const supportsChinese = /CJKsc|\\documentclass[^\n]*\{ctex/i.test(project.files[project.main] || '');
  const qualified = model.levels.length > 0 && (kind === 'abstract' || title.trim().length > 0);
  const proposal = useMemo(() => {
    if (!context || !qualified) return null;
    try { return structureInsertion(project, location, { kind, title, level, separate, unnumbered, context, model }); }
    catch { return null; }
  }, [context, qualified, project, location, kind, title, level, separate, unnumbered, model]);

  function pick(value) {
    setKind(value);
    setTitle(sections[value]?.[supportsChinese ? 0 : 1] ?? '');
    if (!context && value !== 'heading' && value !== 'abstract') setLevel(model.levels[0] ?? '');
    setError('');
    if (context) titleInput.current?.focus();
  }

  function insert(event) {
    event.preventDefault();
    if (stale) return;
    try {
      const plan = proposal ?? structureInsertion(project, location, { kind, title, level, separate, unnumbered, context, model });
      if (plan.existing) select(plan.existing);
      else submit({ ...plan, project });
      dismiss();
    } catch (failure) { setError(failure.message); }
  }

  const levels = {
    chapter: t('章', 'Chapter'), section: t('节', 'Section'),
    subsection: t('小节', 'Subsection'), subsubsection: t('下级小节', 'Subsubsection'),
  };
  const presets = [
    ...(model.abstract ? [['abstract', t('摘要', 'Abstract')]] : []),
    ...Object.entries(sections).map(([id, name]) => [id, t(...name)]),
  ];
  const presetButtons = <div className="latex-preset-buttons" aria-label={t('常用章节', 'Common sections')}>
    {presets.map(([id, name]) => <Button key={id} type="button" aria-pressed={kind === id} onClick={() => pick(id)}>{name}</Button>)}
    <Button type="button" aria-pressed={kind === 'heading'} onClick={() => pick('heading')}>{t('自定义', 'Custom heading')}</Button>
  </div>;
  const destination = context && (proposal?.existing ?? context.target);
  const patch = destination && proposal?.changes?.[destination.path]?.[0];
  const titleField = <label>{t('标题文字', 'Heading title')}
    <input ref={titleInput} value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} /></label>;

  return <Dialog title={t('插入章节', 'Insert section')} dismiss={dismiss} initialFocus={titleInput} wide
    className={'latex-writing-dialog' + (context ? ' latex-preview-section-dialog' : '')}>
    <form className="latex-dialog-form" onSubmit={insert}>
      {context && <>
        <div className="latex-section-anchor">
          <span>{t('当前标题', 'Current heading')}</span>
          <strong>{context.heading.title}</strong>
          <code>{context.heading.path + ':' + context.heading.line}</code>
        </div>
        <Segmented label={t('与当前章节的关系', 'Placement relative to current heading')} value={level} onChange={setLevel}

          items={model.levels.map((id, index) => ({ id, label: index ? t('作为下级', 'Add a child heading') : t('接在同级之后', 'After this section') }))} />
        {titleField}
        <details className="latex-section-presets">
          <summary>{t('使用章节预设', 'Use a section preset')}</summary>
          {presetButtons}
        </details>
      </>}
      {!context && Boolean(model.levels.length) && <>
        {presetButtons}
        {kind !== 'abstract' && <div className="latex-form-row">
          {titleField}
          <label>{t('标题级别', 'Heading level')}<select value={level} onChange={(event) => setLevel(event.target.value)}>
            {model.levels.map((key) => {
              const example = model.headings.find(({ type }) => type === key);
              return <option key={key} value={key}>{levels[key]}{example ? ' · ' + previewPrefix(example.title, 52) : ''}</option>;
            })}
          </select></label>
        </div>}
      </>}
      {Boolean(model.levels.length) && kind !== 'abstract' && <>
        {context && <label className="latex-checkbox"><input type="checkbox" checked={unnumbered} onChange={(event) => setUnnumbered(event.target.checked)} />
          {t('不编号', 'Unnumbered heading')}</label>}
        <label className="latex-checkbox"><input type="checkbox" checked={separate} onChange={(event) => setSeparate(event.target.checked)} />
          {t('把正文放到单独的 .tex 文件', 'Keep the section in a separate .tex file')}</label>
        {!context && <p className="latex-help">{t('同级标题沿用模板的字体、字号和编号。', 'Headings at the same level share the template’s font, size, and numbering.')}</p>}
      </>}
      {kind === 'abstract' && <p className="latex-help">{t('按文档类把摘要放在标题附近。已有摘要会直接打开。', 'The abstract goes near the title for this document class. An existing abstract opens in the editor.')}</p>}
      {!model.levels.length && <p className="latex-help">{t('信函模板以称呼和正文组织内容。', 'The letter template uses a salutation and body.')}</p>}
      {stale && <p className="error-text" role="status">
        {t('源码已更新。请重新编译，再从新的 PDF 选取标题。', 'The source changed. Recompile and pick the heading in the updated PDF.')}</p>}
      {error && <p role="alert" className="error-text"><FailureMessage failure={error} /></p>}
      {destination && <div className="latex-section-destination" id={destinationId}>
        <div><strong>{proposal?.existing ? t('已有标题', 'Existing heading') : t('源码插入点', 'Source insertion point')}</strong>
          <code>{destination.path + ':' + destination.line}</code></div>
        {!proposal?.existing && <div>
          <span>{t('位于下列内容之前', 'Before')}</span><span>{destination.before}</span>
          <code>{'\\' + level + (unnumbered ? '*' : '')}</code>
        </div>}
        {patch && separate && <div><span>{t('新建文件', 'New file')}</span><code>{proposal.path}</code></div>}
        {patch && <SourceChangePreview source={project.files[destination.path]} from={patch.from} to={patch.to} insert={patch.insert.trim()} />}
      </div>}
      <div className="dialog-actions"><Button type="button" onClick={dismiss}>{t('取消', 'Cancel')}</Button>
        <Button type="submit" icon={ListPlus} variant="primary" aria-describedby={destination ? destinationId : undefined} disabled={!qualified || stale}>
          {proposal?.existing ? t('打开已有标题', 'Open existing heading')
            : context ? t('插入并编译', 'Insert and compile') : t('插入', 'Insert')}</Button></div>
    </form>
  </Dialog>;
}
