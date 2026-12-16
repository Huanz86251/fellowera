import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronDown, Copy, Search, X } from 'lucide-react';
import { copyText } from '../shared/io.js';
import { Button, IconButton, useFocusRequest } from '../shared/ui.jsx';
import { FormulaTrialDetails } from './FormulaFeedback.jsx';
import { isCompositionKey } from '../shared/keyboard.js';
import { useLanguage } from '../shared/locale.jsx';
import { fillMathParameters, mathPackages } from './compose.js';
import { mathGroups, searchMathChoices } from './mathPalette.js';
import FormulaPreview from './FormulaPreview.jsx';

const pageSize = 8;
const columns = 2;

function focusResult(control) {
  if (!control) return;
  control.focus({ preventScroll: true });
  control.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function MathSourceSample({ entry }) {
  const { t } = useLanguage();
  const [copyStatus, setCopyStatus] = useState('');
  const sample = useRef(null);
  const source = useRef(null);
  const feedback = useRef(null);
  const latestCopy = useRef(null);
  const name = t(entry.zh, entry.en);
  const packages = mathPackages(entry.source);
  useEffect(() => {
    sample.current?.scrollIntoView({ block: 'nearest' });
  }, []);
  useLayoutEffect(() => {
    if (sample.current?.contains(document.activeElement)) {
      feedback.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [copyStatus]);

  async function copySource(event) {
    event.currentTarget.focus({ preventScroll: true });
    const code = source.current;
    const focused = document.activeElement;
    const request = Symbol();
    latestCopy.current = request;
    const isCurrent = () => code?.isConnected && latestCopy.current === request && document.activeElement === focused;
    try {
      await copyText(entry.source, { allowFallback: isCurrent });
      if (isCurrent()) setCopyStatus('copied');
    } catch {
      if (!isCurrent()) return;
      const selection = window.getSelection();
      if (selection) {
        const range = document.createRange();
        range.selectNodeContents(code);
        selection.removeAllRanges();
        selection.addRange(range);
        setCopyStatus('selected');
      } else {
        setCopyStatus('unavailable');
      }
    }
  }

  const copyMessage = {
    copied: t('已复制 LaTeX 源码', 'LaTeX source copied'),
    selected: t('已选中源码，可用系统复制命令。', 'Source selected. Use your system copy command.'),
    unavailable: t('剪贴板不可用，可以选中源码手动复制。', 'Clipboard unavailable. You can select and copy the source.'),
  }[copyStatus];

  return <section ref={sample} className="latex-math-source-sample" aria-label={t(name + '的 LaTeX 源码', name + ' LaTeX source')}>
    <div className="latex-math-source-heading">
      <strong>{name}</strong>
      <Button icon={Copy} onClick={copySource}>{t('复制源码', 'Copy source')}</Button>
    </div>
    <pre dir="ltr"><code ref={source}>{entry.source}</code></pre>
    {packages && <p className="latex-help">{t('使用的宏包', 'Packages used')} <code>{packages.replaceAll(',', ', ')}</code></p>}
    {copyMessage && <p ref={feedback} className="latex-help" role="status">{copyMessage}</p>}
  </section>;
}

function MathParameterEditor({ entry, argument = '', initialValues, guideFocus, apply, back, backToFormula, correction, excerpt, definition }) {
  const { t } = useLanguage();
  const [values, setValues] = useState(() => initialValues ?? entry.slots.map(({ from, to }, index) =>
    index === 0 && argument.trim() ? argument : entry.source.slice(from, to)));
  const [checked, setChecked] = useState(false);
  const [applyIssue, setApplyIssue] = useState('');
  const controls = useRef([]);
  const firstSelection = useRef(correction);
  const manualReview = backToFormula && !correction;
  const focusIndex = correction?.index ?? 0;
  const errorId = useId();
  const reviewId = useId();
  const name = t(entry.zh, entry.en);
  const draft = fillMathParameters(entry, values);
  const command = '\\' + (draft.command ?? '');
  const issues = {
    empty: t('请填写这个参数。', 'Enter a value for this field.'),
    expression: t('请输入一个完整的数学表达式。', 'Enter one complete math expression.'),
    superscript: t('请在 ^ 后补全上标，例如 x^{2}。', 'Enter a superscript after ^, as in x^{2}.'),
    subscript: t('请在 _ 后补全下标，例如 x_{2}。', 'Enter a subscript after _, as in x_{2}.'),
    argument: t('请补全 ' + command + ' 的参数。', 'Complete the argument for ' + command + '.'),
  };

  function useFormula() {
    if (draft.issue) {
      setChecked(true);
      const control = controls.current[draft.index];
      control.focus();
      if (draft.at !== undefined) control.setSelectionRange(draft.at, draft.at);
      return;
    }
    const failure = apply({ ...entry, source: draft.source, slots: [] },
      { parameters: { entry, values, source: draft.source, ranges: draft.ranges } });
    if (failure) setApplyIssue(failure);
  }

  function keys(event) {
    if (isCompositionKey(event)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      back();
    } else if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
      event.preventDefault();
      useFormula();
    }
  }

  return <section className="latex-math-parameters" aria-label={t(name + '的参数', name + ' parameters')}
    aria-describedby={manualReview ? reviewId : undefined} onKeyDown={keys}>
    <header>
      <Button icon={ArrowLeft} onClick={back}>
        {backToFormula ? t('返回公式', 'Back to formula') : t('返回模板', 'Back to templates')}</Button>
      <strong>{name}</strong>
    </header>
    {manualReview && <p className="latex-help" id={reviewId} ref={guideFocus} tabIndex={-1}>
      {t('需要手动核对参数。请选择要检查的字段。', 'Review the parameters manually. Choose a field to inspect.')}
    </p>}
    <div className="latex-math-parameter-fields">
      {entry.slots.map(({ field }, index) => {
        const invalid = checked && draft.index === index;
        return <div key={index}>
          <label>{t(...field)}
            <input ref={(node) => {
              controls.current[index] = node;
              if (!manualReview && index === focusIndex) guideFocus.current = node;
            }} dir="ltr" value={values[index]} maxLength={18000} autoCapitalize="off" spellCheck={false}
              aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined}
              onFocus={(event) => {
                if (firstSelection.current?.index === index) {
                  const { from, to } = firstSelection.current;
                  firstSelection.current = null;
                  event.currentTarget.setSelectionRange(from, to);
                } else if (!manualReview) event.currentTarget.select();
              }}
              onChange={(event) => {
                const next = event.target.value;
                setValues((current) => current.map((value, at) => at === index ? next : value));
                setChecked(false);
                setApplyIssue('');
              }} />
          </label>
          {invalid && <p className="error-text" id={errorId} role="alert">{issues[draft.issue]}</p>}
        </div>;
      })}
    </div>
    {manualReview && <FormulaTrialDetails log={excerpt} definition={definition} />}
    {draft.source && <FormulaPreview value={draft.source} showHint={!manualReview || !excerpt} />}
    {applyIssue && <p className="error-text" role="alert">{applyIssue}</p>}
    <Button variant="primary" onClick={useFormula}>{t('使用此公式', 'Use formula')}</Button>
  </section>;
}

export default function MathPalette({ choose, back, parameterArgument, resume, correction, excerpt, definition, initialQuery = '', referenceOnly = false }) {
  const { t } = useLanguage();
  const [query, setQuery] = useState(initialQuery);
  const [group, setGroup] = useState('');
  const [visible, setVisible] = useState(pageSize);
  const [expandedId, setExpandedId] = useState(null);
  const [guide, setGuide] = useState(referenceOnly ? null : resume);
  const [guideOriginId, setGuideOriginId] = useState(null);
  const [guideOrigin, focusGuideOrigin] = useFocusRequest();
  const [guideFocus, focusGuide] = useFocusRequest();
  const [search, focusSearch] = useFocusRequest();
  const libraryStart = useRef(null);
  const sourceButton = useRef(null);
  const results = useRef(null);
  const filterChanged = useRef(false);
  const disclosurePrefix = useId();
  const searchId = useId();
  const matches = searchMathChoices(query, group);
  const entries = matches.slice(0, visible);
  const rows = Array.from({ length: Math.ceil(entries.length / columns) }, (_, index) =>
    entries.slice(index * columns, (index + 1) * columns));
  useLayoutEffect(!referenceOnly && resume ? focusGuide : focusSearch, [referenceOnly, resume, focusGuide, focusSearch]);
  useLayoutEffect(() => {
    if (!filterChanged.current) return;
    filterChanged.current = false;
    libraryStart.current?.scrollIntoView({ block: 'start', inline: 'nearest' });
    results.current?.firstElementChild?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [query, group]);

  function filter(value, category = group) {
    filterChanged.current = true;
    setQuery(value);
    setGroup(category);
    setVisible(pageSize);
    setExpandedId(null);
  }

  function activateEntry(entry, fromSearch = false) {
    if (!referenceOnly) return choose(entry);
    setGuide({ entry });
    setGuideOriginId(fromSearch ? null : entry.id);
    focusGuide();
  }

  function openGuide(entry) {
    setGuide({ entry, argument: parameterArgument() });
    setGuideOriginId(entry.id);
    focusGuide();
  }

  function closeGuide() {
    setGuide(null);
    if (guideOriginId) focusGuideOrigin();
    else focusSearch();
  }

  function libraryKeys(event) {
    if (event.key !== 'Escape' || event.defaultPrevented || isCompositionKey(event) ||
        event.target.matches('select:is(:open)')) return;
    if (referenceOnly && guide) {
      event.preventDefault();
      event.stopPropagation();
      closeGuide();
      return;
    }
    if (!expandedId && event.target !== search.current) return;
    event.preventDefault();
    event.stopPropagation();
    if (expandedId) {
      setExpandedId(null);
      focusResult(sourceButton.current);
    } else back();
  }

  function searchKeys(event) {
    if (isCompositionKey(event)) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (entries.length) activateEntry(entries[0], true);
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      focusResult(results.current?.querySelector('.latex-math-choice'));
    }
  }

  function resultKeys(event) {
    if (!['ArrowDown', 'ArrowUp'].includes(event.key) || !event.target.matches('.latex-math-choice')) return;
    const buttons = [...results.current.querySelectorAll('.latex-math-choice')];
    const next = buttons.indexOf(event.target) + (event.key === 'ArrowDown' ? 1 : -1);
    event.preventDefault();
    if (next < 0) search.current?.focus(); else focusResult(buttons[next]);
  }

  if (referenceOnly && guide) return <section className="latex-math-library" onKeyDown={libraryKeys}>
    <header><Button icon={ArrowLeft} ref={guideFocus} onClick={closeGuide}>{t('返回', 'Back')}</Button></header>
    <MathSourceSample entry={guide.entry} />
  </section>;

  if (guide) return <MathParameterEditor entry={guide.entry} argument={guide.argument} initialValues={guide.values}
    guideFocus={guideFocus} apply={choose} back={resume ? back : closeGuide} backToFormula={Boolean(resume)}
    correction={correction} excerpt={excerpt} definition={definition} />;

  return <section className="latex-math-library" aria-label={t('符号与公式模板', 'Symbols and equation patterns')} onKeyDown={libraryKeys}>
    {!referenceOnly && <header ref={libraryStart}><Button icon={ArrowLeft} onClick={back}>
      {t('返回公式', 'Back to formula')}
    </Button></header>}
    <div className="latex-math-filters" ref={referenceOnly ? libraryStart : undefined}>
      <div className="latex-math-query">
        <label htmlFor={searchId}>{t('搜索符号与公式', 'Search symbols and equations')}</label>
        <div className="latex-math-search">
          <Search size={16} aria-hidden="true" />
          <input type="search" id={searchId} ref={search} value={query} autoComplete="off" autoCapitalize="off" spellCheck={false}
            placeholder={t('名称、含义或命令，如「矩阵」', 'Name, meaning or command, such as matrix')}
            onChange={(event) => filter(event.target.value)} onKeyDown={searchKeys} />
          {query && <IconButton icon={X} label={t('清除公式搜索', 'Clear equation search')} onClick={() => { filter(''); focusSearch(); }} />}
        </div>
      </div>
      <label>{t('公式分类', 'Equation category')}
        <select value={group} onChange={(event) => filter(query, event.target.value)}>
          <option value="">{t('全部', 'All')}</option>
          {mathGroups.map(([id, zh, en]) => <option key={id} value={id}>{t(zh, en)}</option>)}
        </select>
      </label>
    </div>
    <p className="latex-help" role="status">{t('找到 ' + matches.length + ' 项', matches.length + (matches.length === 1 ? ' match' : ' matches'))}</p>
    <div className="latex-math-results" ref={results} onKeyDown={resultKeys}>
      {rows.map((row) => <div className="latex-math-result-row" data-single={row.length === 1 || undefined} key={row[0].id}>
        {row.map((entry) => {
          const name = t(entry.zh, entry.en);
          const expanded = entry.id === expandedId;
          const fields = referenceOnly ? [] : entry.slots.map(({ field }) => t(...field));
          const fieldId = disclosurePrefix + '-fields-' + entry.id;
          return <div className="latex-math-result" key={entry.id}>
            <button className="latex-math-choice" type="button" aria-label={name}
              ref={referenceOnly && entry.id === guideOriginId ? guideOrigin : undefined}
              aria-describedby={fields.length ? fieldId : undefined} onClick={() => activateEntry(entry)}>
              <span className="latex-math-choice-name">{name}</span>
              <FormulaPreview value={entry.source} compact showHint={!referenceOnly} />
              {fields.length > 0 && <span className="latex-math-choice-fields" id={fieldId}>{fields.join(' · ')}</span>}
            </button>
            {!referenceOnly && <div className="latex-math-result-actions">
              <Button className="latex-math-source-toggle" icon={ChevronDown}
                aria-label={expanded ? t('收起' + name + '源码', 'Hide ' + name + ' source') : t('查看' + name + '源码', 'Show ' + name + ' source')}
                aria-expanded={expanded} aria-controls={disclosurePrefix + '-' + entry.id} onClick={(event) => {
                  sourceButton.current = event.currentTarget;
                  setExpandedId(expanded ? null : entry.id);
                }}>
                {fields.length ? t('源码', 'Source') : expanded ? t('收起源码', 'Hide source') : t('查看源码', 'Show source')}
              </Button>
              {fields.length > 0 && <Button className="latex-math-guide" ref={entry.id === guideOriginId ? guideOrigin : undefined}
                aria-label={t('填写' + name + '参数', 'Fill ' + name + ' parameters')} onClick={() => openGuide(entry)}>
                {t('填写公式参数', 'Fill parameters')}
              </Button>}
            </div>}
          </div>;
        })}
        {!referenceOnly && row.map((entry) => <div key={entry.id} id={disclosurePrefix + '-' + entry.id} className="latex-math-source-panel"
          hidden={entry.id !== expandedId}>
          {entry.id === expandedId && <MathSourceSample entry={entry} />}
        </div>)}
      </div>)}
    </div>
    {!matches.length && <p className="latex-help">{t('试试另一种名称、符号或 LaTeX 命令。', 'Try another name, symbol or LaTeX command.')}</p>}
    {visible < matches.length && <Button onClick={() => setVisible((count) => count + pageSize)}>
      {t('再显示 ' + Math.min(pageSize, matches.length - visible) + ' 项', 'Show ' + Math.min(pageSize, matches.length - visible) + ' more')}
    </Button>}
  </section>;
}
