import { useLanguage } from '../shared/locale.jsx';
import { Button } from '../shared/ui.jsx';

export function TrialSource({ issue, project, edit, focus, preview }) {
  const { t } = useLanguage();
  const lines = typeof project.files[issue.path] === 'string' ? project.files[issue.path].split('\n') : [];
  const from = Math.max(0, issue.line - 2);
  const title = issue.path + ':' + issue.line;
  const hasLine = lines.length >= issue.line;
  return <div className="latex-review-trial-source">
    <strong ref={hasLine ? undefined : focus} tabIndex={hasLine ? undefined : -1}>{title}</strong>
    {hasLine && <pre tabIndex={0} aria-label={title}><code>
      {lines.slice(from, issue.line + 1).map((text, index) => {
        const errorLine = from + index + 1 === issue.line;
        return <span key={index} data-at-error={errorLine} ref={errorLine ? focus : undefined} tabIndex={errorLine ? -1 : undefined}>
          <span aria-hidden="true">{from + index + 1}</span>{text}
        </span>;
      })}
    </code></pre>}
    {(edit || preview) && <div className="latex-inline-actions">
      {preview && <Button onClick={preview}>{t('在 PDF 中查看这一行', 'Show this line in PDF')}</Button>}
      {edit && <Button onClick={edit}>{t('调整这个文件的采纳选项', 'Adjust choices for this file')}</Button>}
    </div>}
  </div>;
}
