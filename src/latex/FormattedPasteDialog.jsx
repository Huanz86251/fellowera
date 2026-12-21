import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useRef, useState } from 'react';
import { ClipboardPaste } from 'lucide-react';
import { Button, Dialog } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { readClipboard } from './clipboard.js';
import { formattedClipboard, formattedPastePlan } from './formattedPaste.js';
import { engineNames, sameTypesetting } from './project.js';
import { PreparedTrialDialog } from './ReferenceFormatReview.jsx';
import { locateInsertionTrial } from './preparedInsertTrial.js';
import { usePreparedTrial } from './usePreparedTrial.js';

export function FormattedPasteDialog({ initial, initialClipboard, location, opened, project, compile, busy, apply, dismiss }) {
  const { t } = useLanguage();
  const field = useRef(null);
  const [firstPlan, setFirstPlan] = useState(initial);
  const [clipboard, setClipboard] = useState(() => initialClipboard || { text: '' });
  const [mode, setMode] = useState('auto');
  const text = clipboard.text || clipboard.markdown || '';
  const [message, setMessage] = useState('');
  const stale = !sameTypesetting(opened, project);
  const { attempt, begin, clear } = usePreparedTrial(async (plan, signal) => locateInsertionTrial(plan, await compile(plan.draft, signal), signal));

  useEffect(() => {
    if (initial) void begin(initial);
    return clear;
  }, [initial]);

  function preview(data, choice = mode) {
    setClipboard(data);
    setMessage('');
    if (stale) return;
    try {
      const content = formattedClipboard(data, { mode: choice, acceptPlain: true });
      if (!content) {
        setMessage(t('请粘贴正文。表格和图片有各自的插入操作。', 'Paste manuscript text here. Use the table and image actions for those items.'));
        return;
      }
      const plan = formattedPastePlan(opened, location, content);
      if (plan) void begin(plan);
      else setMessage(t('选择可以插入这段内容的正文位置。', 'Choose a manuscript text position with room for this content.'));
    } catch (failure) { setMessage(failure.message); }
  }

  function cancel() {
    clear();
    dismiss();
  }

  function editInput() {
    clear();
    setFirstPlan(null);
    setMessage('');
  }

  function usePlainText() {
    editInput();
    setMode('plain');
    preview(clipboard, 'plain');
  }

  const checking = attempt ?? (firstPlan && { plan: firstPlan, pending: true });
  if (checking) {
    const { plan, problem } = checking;
    const omitted = plan.content.omitted;
    const changes = plan.changes[opened.main];
    const packages = changes?.map(({ insert }) => /^(?:\n)?\\usepackage\{([^}]+)}/.exec(insert)?.[1]).find(Boolean);
    const omittedNames = {
      tables: t('表格', 'tables'),
      media: t('图片或其他嵌入内容', 'images or other embedded content'),
      links: t('不支持的链接地址', 'unsupported link destinations'),
      math: t('无法转换的公式', 'unsupported math expressions'),
    };
    return <PreparedTrialDialog attempt={checking} stale={stale} busy={busy}
      title={t('粘贴内容预览', 'Formatted paste preview')}
      backLabel={t('取消粘贴', 'Cancel paste')} applyLabel={t('应用粘贴', 'Apply paste')}
      staleNotice={t('稿件已变化，请重新选择粘贴位置。', 'The manuscript changed. Choose the paste location again.')}
      failureMessage={problem?.unprinted ? t('这次试编译未排版所粘贴的位置。', 'The trial did not typeset the paste location.')
        : t('未能编译粘贴的内容。', 'The pasted content did not compile.')}
      back={cancel} retry={() => begin(plan)} apply={apply}
      locateText={plan.content.lead}
      downloadName="formatted-paste-trial.pdf" showDownloadLabel>
      <div className="latex-paste-context">
        <div className="latex-native-trial-context" role="group" aria-label={t('粘贴位置', 'Paste location')}>
          <ClipboardPaste size={18} aria-hidden="true" />
          <code title={plan.path + ':' + plan.line}>{plan.path}:{plan.line}</code>
        </div>
        {text.trim() && (plan.content.format === 'plain'
          ? <Button onClick={editInput} disabled={stale}>{t('粘贴选项', 'Paste options')}</Button>
          : <Button onClick={usePlainText} disabled={stale} aria-label={t('改用纯文本粘贴', 'Paste as plain text')}>
            {t('纯文本', 'Plain text')}
          </Button>)}
      </div>
      {plan.importSettings && <p className="latex-help">{t('编译器 · {name}', 'Compiler · {name}', { name: engineNames[plan.draft.engine] })}</p>}
      {omitted.length > 0 && <p className="latex-help">{t('本次粘贴略过 ', 'This paste skips ')}{omitted.map((kind) => omittedNames[kind]).join(t('、', ', '))}</p>}
      <details className="latex-reference-format-source">
        <summary>{t('查看待写入源码', 'Review source changes')}</summary>
        {packages && <small>{t('将加入宏包 ', 'Adds package ')}<code>{packages}</code></small>}
        <pre className="latex-paste-source">{plan.content.source}</pre>
      </details>
    </PreparedTrialDialog>;
  }

  return <Dialog title={t('粘贴带格式正文', 'Paste formatted text')} className="latex-writing-dialog" dismiss={cancel} initialFocus={field}>
    <form className="latex-dialog-form" onSubmit={(event) => { event.preventDefault(); preview(clipboard); }}>
      <label className="latex-field">{t('内容格式', 'Paste format')}
        <select value={mode} onChange={(event) => setMode(event.target.value)}>
          <option value="auto">{t('自动识别', 'Automatic')}</option>
          <option value="markdown">Markdown</option>
          <option value="plain">{t('纯文本', 'Plain text')}</option>
        </select>
      </label>
      <label className="latex-field">{t('粘贴 Word、网页或 Markdown 正文', 'Paste text from Word, a web page or Markdown')}
        <textarea ref={field} rows={4} value={text} onChange={(event) => setClipboard({ text: event.target.value })}
          onPaste={(event) => { event.preventDefault(); preview(readClipboard(event.clipboardData)); }} />
      </label>
      {message && <p role="alert" className="error-text"><FailureMessage failure={message} /></p>}
      {stale && <p role="status" className="latex-help">{t('稿件已变化，请重新打开粘贴工具。', 'The manuscript changed. Reopen the paste tool.')}</p>}
      <div className="dialog-actions">
        <Button onClick={cancel}>{t('取消', 'Cancel')}</Button>
        <Button type="submit" variant="primary" disabled={(!text.trim() && !clipboard.html) || stale}>{t('预览 PDF', 'Preview PDF')}</Button>
      </div>
    </form>
  </Dialog>;
}
