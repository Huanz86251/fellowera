import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, FileArchive, ListChecks, MessageSquare } from 'lucide-react';
import { webLocale } from '../app/web-locales.js';
import { useLanguage } from '../shared/locale.jsx';
import { runWorkbenchMenuAction } from './WorkbenchLayoutMenus.jsx';
import messages from './review-delivery-copy.json' with { type: 'json' };

export function reviewDeliveryLabel(locale) {
  return (messages[webLocale(locale).id] ?? messages.en).menu + ' · ZIP';
}

export function ReviewDeliveryMenu({ available, reviewRequest, archiveHint, download, evidence, evidenceReady, open }) {
  const { locale, t } = useLanguage();
  const copy = messages[webLocale(locale).id] ?? messages.en;
  const [shown, setShown] = useState(false);
  const trigger = useRef(null);
  const groupId = useId();
  useEffect(() => {
    const menu = trigger.current.closest('.latex-workbench-menu');
    const reset = () => { if (!menu.open) setShown(false); };
    menu.addEventListener('toggle', reset);
    return () => menu.removeEventListener('toggle', reset);
  }, []);
  useLayoutEffect(() => {
    if (shown) trigger.current.scrollIntoView({ block: 'start', inline: 'nearest' });
  }, [shown]);
  function action(label, hint, run, Icon = FileArchive, disabled = !available) {
    return <button type="button" disabled={disabled} aria-label={label} aria-description={hint}
      onClick={event => runWorkbenchMenuAction(event, run)}>
      <Icon size={16} aria-hidden="true" />
      <span className="latex-menu-caption">{label}<small>{hint}</small></span>
    </button>;
  }
  return <div className="latex-review-delivery" data-open={shown || undefined} onKeyDown={event => {
    if (!shown || event.key !== 'Escape' || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    event.stopPropagation();
    setShown(false);
    trigger.current.focus();
  }}>
    <button ref={trigger} type="button" className="latex-delivery-trigger" aria-expanded={shown} aria-controls={groupId}
      onClick={() => setShown(!shown)}>
      <FileArchive size={16} aria-hidden="true" />{reviewDeliveryLabel(locale)}<ChevronDown size={16} aria-hidden="true" />
    </button>
    <div id={groupId} role="group" aria-label={copy.menu} hidden={!shown}>
      {reviewRequest ? action(t('下载还稿 ZIP', 'Download return ZIP'),
        t('将你的源码改动、素材和批注打包。作者可以逐项选择采用。', 'Package your changes, assets and comments so the author can review them one at a time.'),
        () => open({ type: 'review-package', mode: 'return' }))
        : action(t('发出审阅 ZIP', 'Send a review ZIP'), copy.send, () => open({ type: 'review-package', mode: 'send' }))}
      {action(t('收回审阅修改', 'Review returned changes'),
        t('选择审阅者发回的 ZIP，之后可以逐项决定采纳哪些修改。', 'Choose the reviewer’s return ZIP, then decide which changes to use.'),
        () => open({ type: 'review-proposal' }))}
      {action(t('下载审阅 ZIP', 'Download review ZIP'), [copy.archive, archiveHint].filter(Boolean).join(' · '), download, MessageSquare)}
      {evidence && action(t('带证据的审阅 ZIP…', 'Review ZIP with evidence…'),
        evidenceReady ? t('导出带证据的稿件', 'Export manuscript with evidence')
          : t('编译当前稿件后，可导出带证据的 ZIP。', 'Compile this draft to export a ZIP with evidence.'), evidence, FileArchive, !evidenceReady)}
      {action(t('审阅记录', 'Review records'), copy.records, () => open({ type: 'review-records' }), ListChecks)}
      {action(t('准备投稿 ZIP', 'Prepare submission ZIP'), copy.submit, () => open({ type: 'submission' }))}
    </div>
  </div>;
}
