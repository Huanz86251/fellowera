import { useState } from 'react';
import { ArrowDown, ArrowUp, Copy, Link2, Plus, Trash2 } from 'lucide-react';
import { Button, Dialog } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { canUsePageBackground, cleanPageName, maxDiagramPages, maxPageName, pageBackgrounds } from './pages.js';

export function DiagramPagesDialog({ pages, activeId, linkedPageIds, hasIncomingPageLinks, edit, close }) {
  const { t } = useLanguage();
  const index = pages.findIndex(({ id }) => id === activeId);
  const current = pages[index];
  const [name, setName] = useState(current.name);
  const [confirm, setConfirm] = useState(false);
  const full = pages.length >= maxDiagramPages;
  const clean = cleanPageName(name);
  const byId = new Map(pages.map((page) => [page.id, page]));
  const sources = pages.filter(({ id }) => canUsePageBackground(byId, activeId, id));
  const source = byId.get(current.backgroundPageId);
  const linked = pages.filter(({ id }) => linkedPageIds?.has(id));
  const usedAsBackground = pages.some(({ id }) => pageBackgrounds(byId, id).includes(current));
  const usedByLink = confirm && hasIncomingPageLinks(activeId);
  return <Dialog title={t('绘图页面', 'Drawing pages')} dismiss={close} className="diagram-pages-dialog">
    {confirm ? <>
      <p>{t('删除此页及其内容？', 'Delete this page and its contents?')} <strong dir="auto">{current.name}</strong></p>
      {usedAsBackground && <p className="muted">
        {t('使用这张底图的页面会移除这部分内容。', 'Pages using this background will lose its artwork.')}
      </p>}
      {usedByLink && <p className="muted">
        {t('其他页面指向此页的链接将失效。', 'Links from other pages to this page will stop working.')}
      </p>}
      <div className="dialog-actions">
        <Button onClick={() => setConfirm(false)}>{t('取消', 'Cancel')}</Button>
        <Button variant="danger" onClick={() => edit({ type: 'remove' })}>{t('确认删除此页', 'Delete this page')}</Button>
      </div>
    </> : <>
      <label className="field">{t('当前页', 'Current page')}
        <select value={activeId} onChange={(event) => edit({ type: 'open', id: event.target.value })}>
          {pages.map((page, position) => <option key={page.id} value={page.id}>{position + 1} · {page.name}</option>)}
        </select>
      </label>
      <div className="diagram-panel-actions">
        <Button icon={Plus} disabled={full} onClick={() => edit({ type: 'add' })}>{t('新建页面', 'New page')}</Button>
        <Button icon={Copy} disabled={full} onClick={() => edit({ type: 'duplicate' })}>{t('复制此页', 'Duplicate page')}</Button>
      </div>
      {full && <p className="muted" role="status">{t('此绘图已达到页面上限。', 'This drawing has reached its page limit.')}</p>}
      <form onSubmit={(event) => {
        event.preventDefault();
        if (clean && clean !== current.name) { edit({ type: 'rename', name: clean }); setName(clean); }
      }}>
        <label className="field">{t('页名', 'Page name')}
          <input maxLength={maxPageName} value={name} dir="auto" onChange={(event) => setName(event.target.value)} />
        </label>
        {name !== current.name && <button type="submit" className="button" disabled={!clean || clean === current.name}>
          {t('保存页名', 'Rename page')}
        </button>}
      </form>
      {pages.length > 1 && <div className="diagram-panel-actions">
        <Button icon={ArrowUp} disabled={index === 0} onClick={() => edit({ type: 'move', step: -1 })}>{t('前移', 'Move earlier')}</Button>
        <Button icon={ArrowDown} disabled={index === pages.length - 1} onClick={() => edit({ type: 'move', step: 1 })}>{t('后移', 'Move later')}</Button>
        <Button icon={Trash2} onClick={() => setConfirm(true)}>{t('删除页面', 'Remove page')}</Button>
      </div>}
      {linked.length > 0 && <details className="diagram-page-details">
        <summary>{t('分组和锁定图形中的链接', 'Links in groups and locked objects')}</summary>
        <div className="diagram-panel-actions">
          {linked.map(({ id, name }) => <Button key={id} icon={Link2} onClick={() => edit({ type: 'follow', id })}
            aria-label={t('打开链接页面 ', 'Open linked page ') + name}><span dir="auto">{name}</span></Button>)}
        </div>
      </details>}
      {(sources.length > 0 || source) && <details className="diagram-page-details diagram-background-settings">
        <summary>{t('共用底图', 'Shared background')}
          {source && <span className="diagram-background-name" dir="auto">{source.name}</span>}
        </summary>
        <label className="field">{t('底图页面', 'Background page')}
          <select value={source?.id ?? ''} onChange={(event) => edit({ type: 'background', id: event.target.value })}>
            <option value="">{t('无底图', 'No background')}</option>
            {sources.map((page) => <option key={page.id} value={page.id}>{pages.indexOf(page) + 1} · {page.name}</option>)}
          </select>
        </label>
        {source && <Button onClick={() => edit({ type: 'follow', id: source.id })}>{t('编辑底图页', 'Edit background page')}</Button>}
        <p className="muted">{t('可在这里共用图框、页眉或水印。修改底图页会更新使用它的页面。',
          'Share a frame, header or watermark. Changes to the source page update all pages using it.')}</p>
      </details>}
      <div className="dialog-actions"><Button variant="primary" onClick={close}>{t('完成', 'Done')}</Button></div>
    </>}
  </Dialog>;
}

export function PageLinkDialog({ item, pages, activeId, save, close }) {
  const { t } = useLanguage();
  const exists = pages.some(({ id }) => id !== activeId && id === item.targetPageId);
  const [target, setTarget] = useState(exists ? item.targetPageId : '');
  const changed = (target || undefined) !== item.targetPageId;
  return <Dialog title={t('页面链接', 'Page link')} dismiss={close}>
    <form onSubmit={(event) => {
      event.preventDefault();
      if (changed) save(target || undefined);
    }}>
      <label className="field">{t('目标页面', 'Destination page')}
        <select value={target} onChange={(event) => setTarget(event.target.value)}>
          <option value="">{t('无链接', 'No link')}</option>
          {pages.map(({ id, name }, position) => id !== activeId &&
            <option key={id} value={id}>{position + 1} · {name}</option>)}
        </select>
      </label>
      {item.targetPageId && !exists && <p className="muted" role="status">
        {t('原目标页不可用。可以选择另一页或清除链接。', 'The linked page is unavailable. Choose another page or clear the link.')}
      </p>}
      <div className="dialog-actions">
        <Button onClick={close}>{t('取消', 'Cancel')}</Button>
        <button type="submit" className="button primary" disabled={!changed}>{t('保存页面链接', 'Save page link')}</button>
      </div>
    </form>
  </Dialog>;
}
