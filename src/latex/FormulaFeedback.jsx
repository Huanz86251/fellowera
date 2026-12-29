import { isCompositionKey } from '../shared/keyboard.js';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { CompilerExcerpt } from './CompileLogDisclosure.jsx';
import { SourceExcerpt } from './SourceExcerpt.jsx';

function MacroDefinitionDisclosure({ definition }) {
  const { t } = useLanguage();
  function close(event) {
    const details = event.currentTarget;
    if (event.key !== 'Escape' || (!details.open && !event.repeat) || event.defaultPrevented || isCompositionKey(event)) return;
    event.preventDefault();
    event.stopPropagation();
    details.open = false;
    details.querySelector('summary').focus();
  }

  return <details className="latex-reference-format-source latex-formula-definition" onKeyDown={close}
    onToggle={({ currentTarget }) => {
      if (!currentTarget.open) return;
      const reveal = { block: 'nearest', inline: 'nearest', behavior: 'instant' };
      currentTarget.scrollIntoView(reveal);
      const source = currentTarget.querySelector('pre');
      source?.focus({ preventScroll: true });
      source?.querySelector('mark')?.scrollIntoView(reveal);
    }}>
    <summary onClick={({ currentTarget }) => currentTarget.focus({ preventScroll: true })}>
      <span>{t('查看宏定义', 'Review macro definition')}</span> <code>{definition.name}</code>
    </summary>
    <p><code>{definition.path + ':' + definition.line}</code></p>
    <SourceExcerpt value={definition.value} line={definition.line} range={definition.range}
      label={t('试编译时匹配的宏源码', 'Matching macro source at failed trial')} />
  </details>;
}

export function FormulaTrialDetails({ log, definition, children }) {
  return <>
    <CompilerExcerpt log={log}>{children}</CompilerExcerpt>
    {definition && <MacroDefinitionDisclosure definition={definition} />}
  </>;
}

export function FormulaFeedback({ issue, onConvert, notice, editParameters, parameterButton }) {
  const { t } = useLanguage();
  return <div className="latex-formula-feedback" ref={notice} tabIndex={notice ? -1 : undefined}>
    <p className="error-text" role="alert">{issue.message}
      {issue.correction?.command && <> {t('出错命令', 'Command')} <code>{issue.correction.command}</code></>}
    </p>
    <FormulaTrialDetails log={issue.correction?.excerpt} definition={issue.correction?.definition}>
      {editParameters && <Button type="button" ref={parameterButton} onClick={editParameters}>
        {t('修改公式参数', 'Edit parameters')}</Button>}
      {issue.inline && <Button type="button" onClick={() => onConvert(issue.inline)}>
        {t('改为行内', 'Convert to inline')}</Button>}
    </FormulaTrialDetails>
  </div>;
}

export function FormulaDraftNavigation({ remaining, move }) {
  const { t } = useLanguage();
  const previous = t('上一空位', 'Previous blank');
  const next = t('下一空位', 'Next blank');
  const keepFocus = (event) => event.preventDefault();
  return <div className="latex-math-slots latex-formula-blanks" role="group" aria-label={t('公式空位', 'Formula blanks')}>
    <Button icon={ChevronLeft} aria-label={previous} title={previous} onPointerDown={keepFocus} onClick={() => move(-1)} />
    <small role="status">{t('{count} 个空位', '{count} blanks', { count: remaining }, '{count} blank')}</small>
    <Button icon={ChevronRight} aria-label={next} title={next} onPointerDown={keepFocus} onClick={() => move(1)} />
  </div>;
}
