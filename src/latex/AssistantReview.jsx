import { useRef, useState } from 'react';
import { Copy, ExternalLink, Plug } from 'lucide-react';
import { mcpShortcuts } from '../app/guide-links.js';
import { mcpGuidePath, webLocale } from '../app/web-locales.js';
import { accountApiUrl } from '../shared/account-api.js';
import { copyText } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog } from '../shared/ui.jsx';
import strings from './assistant-review-copy.json' with { type: 'json' };

export function assistantReviewCopy(locale) {
  return strings[webLocale(locale).id] ?? strings.en;
}

export function McpGuideLink({ onClick }) {
  const { locale } = useLanguage();
  return <a className="latex-mcp-guide" href={'../' + mcpGuidePath + '#connect'} hrefLang="en"
    target="_blank" rel="noopener noreferrer" onClick={onClick}>
    <ExternalLink size={16} aria-hidden="true" />
    {assistantReviewCopy(locale).guide}{webLocale(locale).id !== 'en' && ' (English)'}
  </a>;
}

// OAuth starts in the assistant. Do not mint a manual task token or send a local draft.
export function AssistantReview({ dismiss, manageApps, createCopy, reviewTasks, openProjects }) {
  const { t, locale } = useLanguage();
  const copy = assistantReviewCopy(locale);
  const [copied, setCopied] = useState(null);
  const introduction = useRef(null);
  const address = useRef(null);
  const endpoint = accountApiUrl('/mcp');
  async function copyEndpoint() {
    const active = () => address.current?.isConnected;
    try {
      await copyText(endpoint, { allowFallback: active });
      if (active()) setCopied(true);
    } catch {
      if (active()) setCopied(false);
    }
  }
  return <Dialog title={copy.review} dismiss={dismiss} className="latex-assistant-review" initialFocus={introduction}>
    <p ref={introduction} tabIndex={-1}>{copy.cloud}</p>
    {openProjects && <Button variant="primary" onClick={openProjects} aria-haspopup="dialog">{t('在线项目', 'Online projects')}</Button>}
    {createCopy && <Button onClick={createCopy} aria-haspopup="dialog">{t('创建云端副本', 'Create cloud copy')}</Button>}
    {endpoint.startsWith('https://') && <>
      <p>{copy.connect}</p>
      <div className="latex-inline-actions">
        <code ref={address} dir="ltr">{endpoint}</code>
        <Button icon={Copy} onClick={copyEndpoint}>{t('复制', 'Copy')}</Button>
        {copied && <span role="status">{t('已复制。', 'Copied.')}</span>}
      </div>
      {copied === false && <p role="alert">{t('无法写入剪贴板。请重试复制。', 'Clipboard access is unavailable. Try copying again.')}</p>}
    </>}
    <nav className="latex-assistant-guides" aria-label={copy.guide}>
      <McpGuideLink />
      {mcpShortcuts.map(({ id, path, label }) => <a key={id} href={'../' + path} lang="en" hrefLang="en"
        target="_blank" rel="noopener noreferrer">{label}</a>)}
    </nav>
    {(manageApps || reviewTasks) && <div className="dialog-actions">
      {manageApps && <Button icon={Plug} onClick={manageApps} aria-haspopup="dialog">{t('AI 连接', 'AI connections')}</Button>}
      {reviewTasks && <Button variant="primary" onClick={reviewTasks}>{t('AI 任务', 'AI tasks')}</Button>}
    </div>}
  </Dialog>;
}
