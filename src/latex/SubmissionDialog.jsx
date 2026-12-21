import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { FileArchive, Play } from 'lucide-react';
import { Button, Dialog, Loader, Segmented } from '../shared/ui.jsx';
import { webLocale } from '../app/web-locales.js';
import { useLanguage } from '../shared/locale.jsx';
import { exportSubmissionZip, submissionPlan } from './archive.js';
import { BibliographyRecoveryDetails } from './BibliographyRecovery.jsx';
import compileControlsCopy from './compile-controls-copy.json' with { type: 'json' };

export function SubmissionDialog({ project, engine, build, task, stage, compileProgress, failed, recovery, compile, rebuild, review, complete, dismiss, materializeProject }) {
  const { locale, t, formatNumber } = useLanguage();
  const [bibliography, setBibliography] = useState('compiled');
  const [writing, setWriting] = useState(null);
  const [error, setError] = useState('');
  const open = useRef(false);
  const pending = useRef(null);
  useEffect(() => {
    open.current = true;
    return () => { open.current = false; pending.current?.abort(); };
  }, []);

  const defaultPlan = useMemo(() => submissionPlan(project, build), [project, build]);
  const canChoose = Boolean(defaultPlan && defaultPlan.kind !== 'sources' && build.bibliographyCanRebuild);
  const mode = canChoose ? bibliography : 'compiled';
  const plan = useMemo(() => mode === 'sources' ? submissionPlan(project, build, true) : defaultPlan, [build, defaultPlan, mode, project]);
  const ready = Boolean(plan && !task && !failed);
  const issue = recovery || (defaultPlan && build.bibliographyRecovery);
  const files = useMemo(() => plan ? Object.keys(plan.files).sort((a, b) => a.localeCompare(b)) : [], [plan]);
  const warnings = ready ? build.issues?.filter(({ severity }) => severity === 'warning').length || 0 : 0;
  const fileCount = { count: formatNumber(files.length) };
  const warningCount = { count: formatNumber(warnings) };

  async function download() {
    pending.current?.abort();
    const job = new AbortController();
    pending.current = job;
    setWriting({ phase: 'prepare' });
    setError('');
    try {
      const draft = { ...project, files: plan.files };
      const hydrated = materializeProject ? await materializeProject(draft, { signal: job.signal }) : draft;
      const zip = await exportSubmissionZip(project, { ...plan, files: hydrated.files }, (progress) => {
        if (!job.signal.aborted && open.current) setWriting(progress);
      }, job.signal);
      if (!job.signal.aborted && open.current) complete(zip, project);
    } catch (failure) {
      if (!job.signal.aborted && open.current) setError(failure.message);
    } finally {
      if (!job.signal.aborted && open.current) setWriting(null);
      if (pending.current === job) pending.current = null;
    }
  }

  return <Dialog wide title={t('准备投稿 ZIP', 'Prepare submission ZIP')} dismiss={dismiss} className="latex-content-dialog latex-submission-dialog">
    <div className="latex-dialog-form latex-content-form">
      <div className="latex-content-fields">
        <dl className="latex-submission-info">
          <div><dt>{t('主文件', 'Main file')}</dt><dd><code>{project.main}</code></dd></div>
          <div><dt>{t('编译器', 'Compiler')}</dt><dd>{engine}</dd></div>
        </dl>
        {task ? <Loader {...compileProgress}>{stage}</Loader>
          : failed ? <p role="status" className="error-text">{t('编译失败。打开日志查看可修正的问题。', 'Compilation failed. Open the log for details.')}</p>
            : !ready && <p role="status">{t('先编译当前稿件，再准备投稿包。', 'Compile this revision to prepare its submission ZIP.')}</p>}
        {(ready || failed) && issue && <div className="latex-submission-warning">
          <BibliographyRecoveryDetails issue={issue} />
          {issue.canRebuild && <Button onClick={rebuild}>{t('改用项目 .bib 并编译', 'Use project .bib files and compile')}</Button>}
        </div>}
        {ready && <>
          {canChoose && <Segmented label={t('书目交付方式', 'Bibliography delivery')} items={[
            { id: 'compiled', label: t('随包附带 .bbl', 'Include .bbl') },
            { id: 'sources', label: t('由接收方用 .bib 编译', 'Rebuild from .bib') },
          ]} value={mode} onChange={setBibliography} />}
          {plan.kind === 'sources' ? <p className="latex-help">{mode === 'sources'
            ? t('压缩包包含项目 .bib，接收方将重新生成书目。', 'The destination will generate the bibliography from the project .bib files.')
            : t('压缩包包含当前稿件的源码和资源。', 'The ZIP contains the source and assets for this revision.')}</p>
            : <div className="latex-submission-bibliography">
              <p><code>{plan.path}</code>{plan.kind === 'generated' ? t(' 由此次编译生成。', ' was generated for this build.')
                : t(' 来自项目文件。', ' comes from the project.')}</p>
              {plan.replacesSupplied && <p className="latex-help">{t('只在此 ZIP 内替换项目已有的 .bbl。', 'The generated file replaces the supplied .bbl in this ZIP.')}</p>}
              {plan.format && <p className="latex-help">{t('BibLaTeX 格式 ', 'BibLaTeX format ')}<code>{plan.format}</code>{t('。请核对投稿方支持的版本。', '. Check the format accepted by the destination.')}</p>}
            </div>}
          <details className="latex-submission-files">
            <summary>{files.length === 1 ? t('查看 {count} 个文件', 'View {count} file', fileCount)
              : t('查看 {count} 个文件', 'View {count} files', fileCount)}</summary>
            <ul>{files.map((path) => <li key={path}><code>{path}</code></li>)}</ul>
          </details>
        </>}
        {(failed || warnings > 0) && <Button className="latex-submission-logs" onClick={review}>{failed
          ? t('查看编译日志', 'View compiler log')
          : warnings === 1 ? t('查看 {count} 条编译提示', 'View {count} compiler message', warningCount)
            : t('查看 {count} 条编译提示', 'View {count} compiler messages', warningCount)}</Button>}
      </div>
      <div className="latex-submission-footer">
        {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
        {writing && <Loader {...writing}>{writing.phase === 'font-assets'
          ? (compileControlsCopy[webLocale(locale).id] ?? compileControlsCopy.en).fontAssets
          : t('正在打包项目…', 'Preparing project ZIP…')}</Loader>}
        <div className="dialog-actions">
          {writing ? <Button onClick={() => { pending.current?.abort(); setWriting(null); }}>{t('取消', 'Cancel')}</Button>
            : <Button onClick={dismiss}>{t('关闭', 'Close')}</Button>}
          {ready
            ? <Button variant="primary" icon={FileArchive} disabled={Boolean(writing) || plan.needsRecovery} onClick={download}>
              {t('下载投稿 ZIP', 'Download submission ZIP')}
            </Button>
            : <Button variant="primary" icon={Play} disabled={Boolean(task)} onClick={compile}>{t('编译并检查', 'Compile and check')}</Button>}
        </div>
      </div>
    </div>
  </Dialog>;
}
