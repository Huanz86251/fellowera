import { useRef, useState } from 'react';
import { copyText } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog } from '../shared/ui.jsx';

export function CompileDiagnosticQuestion({ question, current, isCurrent, dismiss }) {
  const { t } = useLanguage();
  const label = t('向 AI 提问', 'Ask AI');
  const textarea = useRef(null);
  const liveCheck = useRef(isCurrent);
  liveCheck.current = isCurrent;
  const [copied, setCopied] = useState(null);

  async function copy() {
    const element = textarea.current;
    const active = () => Boolean(element?.isConnected && liveCheck.current());
    if (!active()) return;
    try {
      await copyText(question, { allowFallback: active, exactText: true });
      if (active()) setCopied(true);
    } catch {
      if (active()) setCopied(false);
    }
  }

  return <Dialog title={label} initialFocus={textarea} dismiss={dismiss} className="latex-diagnostic-question">
    <textarea ref={textarea} aria-label={label} value={question} readOnly dir="auto" rows={7} />
    <div className="dialog-actions">
      <Button type="button" variant="primary" disabled={!current} onClick={copy}>{t('复制', 'Copy')}</Button>
      {copied !== null && <span role="status">{copied ? t('已复制', 'Copied') : t('无法复制诊断。', 'Could not copy diagnostics.')}</span>}
    </div>
  </Dialog>;
}
