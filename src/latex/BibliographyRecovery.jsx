import { Fragment } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { Button } from '../shared/ui.jsx';

function bibliographyRecoveryText(template, path, keys = []) {
  const parts = {
    '{path}': <code><bdi>{path}</bdi></code>,
    '{keys}': <code>{keys.map((key, index) =>
      <Fragment key={key}>{index > 0 && ', '}<bdi>{key}</bdi></Fragment>)}</code>,
  };
  return template.split(/(\{path\}|\{keys\})/u).map((part, index) =>
    Object.hasOwn(parts, part) ? <Fragment key={index}>{parts[part]}</Fragment> : part);
}

export function BibliographyRecoveryDetails({ issue }) {
  const { t, formatNumber } = useLanguage();
  const keys = issue.keys?.slice(0, 3) || [];
  const more = (issue.keys?.length || 0) - keys.length;
  const detail = issue.kind === 'format'
    ? t('{path} 的书目格式与当前 BibLaTeX 不兼容。', '{path} uses an incompatible BibLaTeX bibliography format.')
    : more > 0
      ? t('{path} 未能解析引用 {keys} 及另外 {count} 条。', '{path} leaves {keys} and {count} more unresolved.', { count: formatNumber(more) })
      : t('{path} 未能解析引用 {keys}。', '{path} leaves {keys} unresolved.');
  return <>
    <p>{bibliographyRecoveryText(detail, issue.path, keys)}</p>
    {issue.missingPath && <p>{bibliographyRecoveryText(t('请先加入 {path}。', 'First add {path}.'), issue.missingPath)}</p>}
    {!issue.canRebuild && !issue.missingPath && <p>{t('加入项目所需的 .bib，或导入兼容的 .bbl。', 'Add the required project .bib files or import a compatible .bbl.')}</p>}
  </>;
}

export function BibliographyRecovery({ issue, rebuild }) {
  const { t } = useLanguage();
  return <aside className="latex-bibliography-recovery" aria-label={t('书目诊断', 'Bibliography diagnostics')}>
    <div role="status"><BibliographyRecoveryDetails issue={issue} /></div>
    {issue.canRebuild && <Button onClick={rebuild}>{t('改用项目 .bib 并编译', 'Use project .bib files and compile')}</Button>}
  </aside>;
}
