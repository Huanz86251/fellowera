import { useEffect, useMemo, useState } from 'react';
import { Button, useFocusRequest } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { BibliographyTitle } from './BibliographyTitle.jsx';
import { bibliographyFieldComparison, bibliographyFieldGroups } from './bibliographyReuse.js';

function ComparedField({ field, checked, onChange, t }) {
  const label = field.name;
  return <li className="latex-intake-field">
    {field.available ? <label className="latex-checkbox">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      <span>{t('采用导入值 ', 'Use incoming ')}<code>{label}</code></span>
    </label> : <p>{t('请在源码中审阅 ', 'Review in source ')}<code>{label}</code></p>}
    <dl>
      <div><dt>{t('项目中', 'In project')}{field.previousName && field.previousName !== label && <> · <code>{field.previousName}</code></>}</dt>
        <dd>{field.before === undefined ? <span>{t('待补充', 'Missing')}</span> : <code>{field.before}</code>}</dd></div>
      <div><dt>{t('本次导入', 'Incoming')}</dt><dd><code>{field.incoming}</code></dd></div>
    </dl>
    {field.localCommands && <small className="latex-help">
      {t('包含依赖其项目定义的 TeX 命令。', 'Contains TeX commands that can depend on project definitions.')}
    </small>}
  </li>;
}

export function BibliographyMatchReview({ project, row, stale, busy, error, back, refresh, apply }) {
  const { t } = useLanguage();
  const [heading, focusHeading] = useFocusRequest();
  const [index, setIndex] = useState(row.reusable.length === 1 ? '0' : '');
  const [chosen, setChosen] = useState([]);
  const match = index === '' ? null : row.reusable[Number(index)];
  const comparison = useMemo(() => match ? bibliographyFieldComparison(project, row, match) : null, [project, row, match]);
  const missing = comparison?.fields.filter(({ fills }) => fills) ?? [];
  const usable = match && !stale && !busy;
  useEffect(() => { focusHeading(); }, [focusHeading]);

  function choose(name, checked) {
    setChosen((names) => checked ? [...names, name] : names.filter((value) => value !== name));
  }

  function confirm(select) {
    if (!usable) return;
    apply({ project, path: match.path, key: match.key, groups: bibliographyFieldGroups(comparison, chosen) }, select);
  }

  return <div className="latex-dialog-form latex-content-form latex-reference-form latex-reference-intake"
    onKeyDown={(event) => {
      if (event.key !== 'Escape' || event.target.tagName === 'SELECT') return;
      event.preventDefault();
      event.stopPropagation();
      back();
    }}>
    <div className="latex-content-fields">
      <h3 className="latex-intake-heading" ref={heading} tabIndex={-1}>{t('核对已有文献', 'Review existing reference')}</h3>
      <p className="latex-help">{t('匹配 DOI ', 'Matching DOI ')}<code>{row.details.doi}</code></p>
      {row.reusable.length > 1 && <label>{t('选择项目条目', 'Choose project entry')}
        <select value={index} onChange={(event) => { setIndex(event.target.value); setChosen([]); }}>
          <option value="">{t('请选择已有条目', 'Select an existing entry')}</option>
          {row.reusable.map((item, position) => <option value={position} key={item.path + ':' + item.key}>
            {(item.title ? item.title + ' · ' : '') + item.key + ' · ' + item.path}
          </option>)}
        </select>
      </label>}
      {stale && <div className="latex-intake-notice">
        <p role="status">{t('项目已变化，请重新核对条目后再保存。', 'The project changed. Refresh the match before saving.')}</p>
        <Button disabled={busy} onClick={refresh}>{t('重新核对项目', 'Refresh project comparison')}</Button>
      </div>}
      {comparison && <>
        <div className="latex-intake-match">
          <strong><BibliographyTitle parts={match.titleParts}>{match.title || match.key}</BibliographyTitle></strong>
          <code>{match.key} · {match.path}</code>
          <p className="latex-help">{t('选中的字段写入这个条目，引用仍用原键名。', 'Selected fields update this entry and keep its citation key.')}</p>
        </div>
        {comparison.fields.length > 0 ? <>
          {missing.length > 0 && <Button disabled={!usable} onClick={() => setChosen((names) => [...new Set([...names, ...missing.map(({ name }) => name)])])}>
            {t('选择待补充的字段', 'Select missing fields')}
          </Button>}
          <ul className="latex-intake-field-list" aria-label={t('可核对的 BibTeX 字段', 'BibTeX field comparison')}>
            {comparison.fields.map((field) => <ComparedField key={field.name} field={field} t={t} checked={chosen.includes(field.name)}
              onChange={(checked) => choose(field.name, checked)} />)}
          </ul>
          {comparison.fields.some(({ available }) => !available) && <p className="latex-help">
            {t('使用宏、重复字段或另一种字段写法时，请在 .bib 源码中处理。', 'Expressions, duplicate fields and related spellings can be edited in the .bib source.')}
          </p>}
        </> : <p className="latex-help">{t('没有可补充或不同的字段。', 'No missing or differing fields to review.')}</p>}
      </>}
    </div>
    <div className="latex-reference-footer">
      {error && <p className="error-text latex-refs-error" role="alert">{error}</p>}
      {chosen.length > 0 && <p role="status" className="latex-help">{t('已选 {count} 个字段', '{count} fields selected', { count: chosen.length })}</p>}
      <div className="dialog-actions latex-intake-match-actions">
        <Button onClick={back}>{t('返回导入列表', 'Back to import')}</Button>
        {chosen.length > 0 && <Button disabled={!usable} onClick={() => confirm(false)}>{t('保存字段', 'Save fields')}</Button>}
        <Button variant="primary" disabled={!usable} onClick={() => confirm(true)}>{chosen.length
          ? t('保存字段并选择引用', 'Save fields and select citation') : t('选择已有引用', 'Use existing citation')}</Button>
      </div>
    </div>
  </div>;
}
