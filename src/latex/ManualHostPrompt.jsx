import { useId, useLayoutEffect, useRef } from 'react';
import { useLanguage } from '../shared/locale.jsx';

export function ManualHostPrompt({ text, label, launcher }) {
  const { t } = useLanguage();
  const hint = useId();
  const field = useRef(null);
  useLayoutEffect(() => {
    if (document.hasFocus() && document.activeElement === launcher.current) field.current?.focus();
  }, [launcher]);
  return <div className="latex-cloud-manual-prompt">
    <p id={hint} role="status">{t('无法复制原文。请选中文字后手动复制。', 'Could not copy the original text. Select and copy it manually.')}</p>
    <textarea aria-label={label} aria-describedby={hint} ref={field} readOnly rows={4} dir="auto"
      value={text} onFocus={(event) => event.currentTarget.select()} />
  </div>;
}
