import { isCompositionKey } from '../../shared/keyboard.js';
import { FailureMessage } from '../../shared/FailureMessage.jsx';
import { useMemo, useState } from 'react';
import { ArrowRight, Link2, MapPin, Trash2 } from 'lucide-react';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, Dialog, Loader, Segmented, useFocusRequest } from '../../shared/ui.jsx';
import { PdfPageJump } from '../PdfPageJump.jsx';
import { indexPageLabels } from '../page-label-navigation.js';
import { authoredLinkHref } from '../pdf-link-url.js';
import { createPageLink, linkDestinationPage, previewLinkKind } from '../pdf-links.js';
import { PagePlacementPreview } from './PagePlacementPreview.jsx';
import { destinationTitle, linkPageTitle, linkTitle } from './LinkPanel.jsx';

const types = {
  keep: ['保留原目标', 'Keep destination'],
  page: ['这份 PDF 的页面', 'Page in this PDF'],
  website: ['网页', 'Website'],
  email: ['电子邮件', 'Email address'],
  phone: ['电话', 'Phone number'],
};
const inputSettings = {
  website: { mode: 'url', placeholder: 'https://example.com' },
  email: { mode: 'email', placeholder: 'name@example.com' },
  phone: { mode: 'tel', placeholder: '+86 10 5555 0100' },
};

function DestinationPreview({ page, point, choose, preview, render, signal, revision }) {
  const { t } = useLanguage();
  const mark = point && { x: point.x, y: point.y, width: 0, height: 0 };
  if (preview.error) return <p role="alert"><FailureMessage failure={preview.error} fallback={t('无法预览这一页。', 'Could not preview this page.')} /></p>;
  return <div className="pdf-link-destination-preview">
    <PagePlacementPreview page={page} ready={preview.ready} revision={revision} render={render} signal={signal} mark={mark}
      choose={choose} alt={t('目标页面预览', 'Destination page preview')}
      label={t('在预览中选取跳转位置', 'Choose destination point on preview')}>
      {({ left, top }) => <span className="pdf-link-point" style={{ left, top }} aria-label={t('跳转位置', 'Destination point')}>
        <MapPin size={19} aria-hidden="true" /></span>}
    </PagePlacementPreview>
    <span className="muted">{linkPageTitle(page, t)}</span>
  </div>;
}

export function LinkEditorDialog({ draft, pages, preview, render, revision, signal, busy, error, close, save, remove, go }) {
  const { t } = useLanguage();
  if (draft.action === 'remove') return <Dialog title={t('删除这个链接？', 'Remove this link?')} className="pdf-link-dialog" dismiss={close}>
    <strong dir="auto">{linkTitle(draft.row.annotation, t)}</strong>
    <p>{t('删除页面上的可点击区域，可以在编辑器中撤销。', 'Remove the clickable area. You can undo this in the editor.')}</p>
    {error && <p className="error-text" role="alert">{error}</p>}
    <div className="pdf-link-action-row">
      <Button disabled={busy} onClick={close}>{t('取消', 'Cancel')}</Button>
      <Button icon={Trash2} variant="primary" disabled={busy} onClick={remove}>{t('删除链接', 'Remove link')}</Button>
    </div>
  </Dialog>;
  if (draft.action === 'preview') {
    const { row } = draft;
    const dest = row.annotation.target?.destination;
    const point = dest?.kind === 'xyz' && dest.x != null && dest.y != null ? dest : null;
    return <Dialog title={t('预览链接目标', 'Preview link destination')} className="pdf-link-dialog" dismiss={close}>
      <DestinationPreview page={row.destination} {...{ point, preview, render, signal, revision }} />
      <div className="pdf-link-action-row"><Button onClick={close}>{t('返回链接', 'Back to link')}</Button>
        <Button icon={ArrowRight} variant="primary" onClick={() => go(row.destination, dest)}>
          {t('在编辑器打开目标页', 'Open target page in editor')}</Button></div>
    </Dialog>;
  }
  return <LinkDetails {...{ draft, pages, preview, render, revision, signal, busy, error, close, save }} />;
}

function LinkDetails({ draft, pages, preview, render, revision, signal, busy, error, close, save }) {
  const { t } = useLanguage();
  const original = draft.row?.annotation;
  const oldTarget = original?.target;
  const oldKind = previewLinkKind(oldTarget);
  const oldPage = linkDestinationPage(oldTarget, pages);
  const oldPoint = oldTarget?.destination?.kind === 'xyz' ? oldTarget.destination : null;
  const [kind, setKind] = useState(original ? 'keep' : 'website');
  const [label, setLabel] = useState(original?.contents ?? '');
  const [entry, setEntry] = useState(() => ({
    website: oldKind === 'website' ? oldTarget.uri : '',
    email: oldKind === 'email' ? oldTarget.uri.slice(7).split('?')[0] : '',
    phone: oldKind === 'phone' ? oldTarget.uri.slice(4) : '',
  }));
  const [targetPage, setTargetPage] = useState(oldPage ? oldPage.index + 1 : Math.min(draft.page.index + 2, pages.length));
  const [pendingPage, setPendingPage] = useState(false);
  const [pageView, setPageView] = useState(oldPoint ? 'position' : 'fit');
  const [point, setPoint] = useState(oldPoint?.x != null && oldPoint?.y != null ? oldPoint : null);
  const [zoom, setZoom] = useState(oldPoint?.zoom ?? 0);
  const [pageQuery, focusPageQuery] = useFocusRequest();
  const [destinationInput, focusDestination] = useFocusRequest();
  const labels = useMemo(() => indexPageLabels(pages.map((item) => item.label)), [pages]);
  const target = pages[targetPage - 1];
  const href = entry[kind] && authoredLinkHref(kind, entry[kind]);
  const targetValue = kind === 'page' ? !pendingPage && target && (pageView === 'fit' || point) &&
    createPageLink(target, pageView === 'position' ? point : null, zoom) :
    href ? { kind: 'uri', uri: href } : undefined;
  function changeKind(nextKind) {
    setKind(nextKind);
    if (nextKind === 'page') focusPageQuery();
    if (inputSettings[nextKind]) focusDestination();
  }

  function submit() {
    if (busy || kind !== 'keep' && !targetValue) return;
    const patch = {};
    if (label.trim() !== (original?.contents ?? '')) patch.contents = label.trim() || null;
    if (kind !== 'keep') patch.target = targetValue;
    if (Object.keys(patch).length) save(patch);
    else close();
  }
  const settings = inputSettings[kind];
  const positionZoom = [0, .75, 1, 1.25, 1.5, 2, 2.5];
  if (!positionZoom.includes(zoom)) positionZoom.push(zoom);

  return <Dialog title={original ? t('编辑 PDF 链接', 'Edit PDF link') : t('添加 PDF 链接', 'Add PDF link')}
    className="pdf-link-dialog" dismiss={close} initialFocus={original ? undefined : destinationInput}>
    <div className="pdf-link-context"><Link2 size={17} aria-hidden="true" />
      <span>{linkPageTitle(draft.page, t)}</span>
      {!original && draft.rects.length > 1 && <span>{t('{count} 个文字区域', '{count} text areas', { count: draft.rects.length })}</span>}</div>
    <label className="field"><span>{t('链接标签（可选）', 'Link label (optional)')}</span>
      <input value={label} maxLength={180} disabled={busy} onChange={(event) => setLabel(event.target.value)} /></label>
    <label className="field"><span>{t('点击后打开', 'Link destination')}</span>
      <select value={kind} disabled={busy} onChange={(event) => changeKind(event.target.value)}>
        {Object.entries(types).filter(([key]) => key !== 'keep' || original).map(([key, localized]) =>
          <option key={key} value={key}>{t(...localized)}</option>)}
      </select></label>
    {kind === 'keep' && <p className="pdf-link-address" dir="auto">{destinationTitle(original, oldPage, t)}</p>}
    {settings && <label className="field"><span>{t(...types[kind])}</span>
      <input ref={destinationInput} value={entry[kind]} placeholder={settings.placeholder} inputMode={settings.mode}
        spellCheck={false} autoComplete="off" maxLength={2000} disabled={busy}
        aria-invalid={Boolean(entry[kind] && !href) || undefined}
        onKeyDown={(event) => {
          if (isCompositionKey(event)) return;
          if (event.key === 'Enter') submit();
        }}
        onChange={(event) => setEntry({ ...entry, [kind]: event.target.value })} />
      {entry[kind] && !href && <span className="error-text">{t('请输入有效的目标地址。', 'Enter a valid destination.')}</span>}
      {href && href !== entry[kind] && <span className="muted pdf-link-address">{href}</span>}
    </label>}
    {kind === 'page' && target && <div className="pdf-link-page-target">
      <div className="pdf-link-page-fields">
        <PdfPageJump current={targetPage} pages={pages.length} index={labels} inputRef={pageQuery} disabled={busy}
          label={t('目标页码或页标', 'Target page or label')} submitLabel={t('选用此页', 'Use page')}
          onDraft={setPendingPage} go={(number) => { if (number !== targetPage) { setTargetPage(number); setPoint(null); } }} />
        {pendingPage && <p className="muted">{t('选用此页后即可保存链接。', 'Choose the typed page before saving the link.')}</p>}
        <Segmented label={t('打开页面时', 'Page destination view')} value={pageView} onChange={setPageView} items={[
          { id: 'fit', label: t('显示整页', 'Show whole page'), disabled: busy },
          { id: 'position', label: t('定位到一点', 'Start at a point'), disabled: busy },
        ]} />
        {pageView === 'position' && <label className="field"><span>{t('目标缩放', 'Destination zoom')}</span>
          <select value={zoom} disabled={busy} onChange={(event) => setZoom(Number(event.target.value))}>
            {positionZoom.map((value) => <option key={value} value={value}>{value ? Math.round(value * 100) + '%' :
              t('沿用阅读时的缩放', 'Keep current zoom')}</option>)}</select>
        </label>}
        {pageView === 'position' && <p className="muted">{point ? t('已选取位置，可点击预览重新选取。', 'Point selected. Select the preview again to move it.') :
          t('点在目标处。键盘用户可按回车选取页面中心。', 'Select the destination on the preview. Press Enter to use the page center.')}</p>}
      </div>
      <DestinationPreview page={target} point={pageView === 'position' ? point : null} {...{ preview, render, signal, revision }}
        choose={pageView === 'position' && !busy ? setPoint : undefined} />
    </div>}
    {busy && <Loader>{t('正在保存链接…', 'Saving link…')}</Loader>}
    {error && <p role="alert" className="error-text">{error}</p>}
    <div className="pdf-link-action-row pdf-link-footer">
      <Button onClick={close} disabled={busy}>{t('取消', 'Cancel')}</Button>
      <Button icon={Link2} variant="primary" disabled={busy || kind !== 'keep' && !targetValue}
        onClick={submit}>{t('保存链接', 'Save link')}</Button>
    </div>
  </Dialog>;
}
