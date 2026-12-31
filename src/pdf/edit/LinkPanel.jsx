import { FailureMessage } from '../../shared/FailureMessage.jsx';
import { useMemo, useState } from 'react';
import { ArrowUpRight, Link2, MapPin, Pencil, Plus, ScanText, TextCursor, Trash2 } from 'lucide-react';
import { useScopedCopy } from '../../shared/use-scoped-copy.js';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, Loader, Pagination, Segmented } from '../../shared/ui.jsx';
import { pdfLinkHref } from '../pdf-link-url.js';
import { canChangePdfLink, matchPdfLinks, projectPdfLinks } from '../pdf-links.js';
import { findWebAddressesTitle } from '../tool-catalog.js';
import { usePdfRequest } from '../usePdfValue.js';
import { cancellable } from './session.js';
import './link-editor.css';

const none = [];
const pageSize = 16;

export function linkPageTitle(page, t) {
  const physical = page.index + 1;
  return page.label && page.label !== String(physical) ?
    t('第 {page} 页 · {label}', 'Page {page} · {label}', { page: physical, label: page.label }) :
    t('第 {page} 页', 'Page {page}', { page: physical });
}

export function linkTitle(link, t) {
  return link.contents?.trim() || link.subject?.trim() || t('未命名链接', 'Unnamed link');
}

export function destinationTitle(link, destination, t) {
  if (destination) return linkPageTitle(destination, t);
  if (link.target?.kind === 'uri') return link.target.uri;
  if (link.target?.kind === 'goto') return t('未找到目标页', 'Destination page unavailable');
  return link.target ? t('PDF 原有操作', 'Existing PDF action') : t('尚无跳转目标', 'No destination');
}

function PrintedLinkReview({ addresses, busy, show, add }) {
  const { t } = useLanguage();
  const [chosen, setChosen] = useState(() => new Set());
  const showLabel = t('在页面上显示此网址', 'Show address on page');
  function toggle(address) {
    setChosen((previous) => {
      const next = new Set(previous);
      if (next.has(address)) next.delete(address);
      else next.add(address);
      return next;
    });
  }
  return <fieldset className="pdf-link-addresses" disabled={busy}>
    <legend>{t('本页网址', 'Web addresses on this page')}</legend>
    <p className="muted">{t('选择要设为可点击链接的网址。', 'Choose the addresses to make clickable.')}</p>
    <ul>
      {addresses.map((address) => <li key={address.id}>
        <label><input type="checkbox" checked={chosen.has(address)} onChange={() => toggle(address)} />
          <span dir="ltr">{address.href}</span></label>
        <button type="button" className="icon-button" title={showLabel} aria-label={showLabel + ' ' + address.href}
          onClick={() => show(address)}><MapPin size={16} aria-hidden="true" /></button>
      </li>)}
    </ul>
    <Button icon={Link2} variant="primary" disabled={!chosen.size}
      onClick={() => add(addresses.filter((address) => chosen.has(address)))}>
      {t('添加所选链接', 'Add selected links')}
    </Button>
  </fieldset>;
}

export function LinkPanel({ doc, pages, page, revision, notes, signal, mode, chooseMode, selected, selectionCount,
  activate, edit, inspect, remove, newFromText, error, busy, report, editButton, sourceButton, focusSource, linkGeometry,
  findAddresses, addressRead, addressReadKey, addressTrigger, showAddress, addAddresses, revisionAction }) {
  const { t, direction, formatNumber } = useLanguage();
  const [scope, setScope] = useState('page');
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [attempt, retry] = useState(0);
  const all = usePdfRequest(scope === 'all' ? [doc.id, revision, attempt].join(':') : null, signal,
    (request) => cancellable(doc.annotations.list(), request), doc.id);
  const snapshot = scope === 'all' ? all : notes;
  const annotations = snapshot.value?.annotations ?? none;
  const rows = useMemo(() => projectPdfLinks(annotations, pages), [annotations, pages]);
  const matches = useMemo(() => matchPdfLinks(rows, query), [rows, query]);
  const start = Math.min(offset, Math.max(0, Math.ceil(matches.length / pageSize) - 1) * pageSize);
  const source = rows.find(({ key }) => key === selected);
  const external = source?.annotation.target?.kind === 'uri' && pdfLinkHref(source.annotation.target.uri);
  const inactive = busy || snapshot.pending;
  const clipboard = useScopedCopy(selected, { signal, active: !inactive, format: external });
  const changeable = source && canChangePdfLink(source.annotation) && !inactive;
  const addModes = [
    { id: 'link-select', label: t('选择', 'Select') },
    { id: 'link-box', label: t('圈选区域', 'Draw area'), icon: Plus },
    { id: 'link-text', label: t('选中文字', 'Select text'), icon: TextCursor },
  ];
  const instructions = {
    'link-select': t('点一下页面上的框，或在列表中选中链接。', 'Select a link on the page or in the list.'),
    'link-box': t('拖出可点击区域。也可以点一下放置，再调整大小。', 'Drag to define a clickable area, or tap to place one and resize it.'),
    'link-text': t('拖选页面上的文字，再使用选区。', 'Drag over page text, then use that selection.'),
  };

  return <section className="pdf-tool-section pdf-link-panel" aria-label={t('PDF 链接', 'PDF links')} dir={direction}>
    <div className="pdf-link-heading"><Link2 size={17} aria-hidden="true" /><h3>{t('PDF 链接', 'PDF links')}</h3></div>
    <Segmented label={t('链接编辑方式', 'Link editing mode')} items={addModes.map((item) => ({ ...item, disabled: busy }))}
      value={mode} onChange={(next) => { chooseMode(next); focusSource(); }} />
    <p className="muted" tabIndex={-1} ref={sourceButton}>{instructions[mode]}</p>
    {mode === 'link-text' && selectionCount > 0 && <Button icon={Link2} variant="primary" disabled={busy} onClick={newFromText}>
      {t('用所选文字添加链接', 'Link selected text')}</Button>}
    {findAddresses && <div className="pdf-link-discovery">
      <Button ref={addressTrigger} icon={ScanText} disabled={busy} aria-disabled={addressRead.pending || undefined} onClick={findAddresses}>
        {t(...findWebAddressesTitle)}
      </Button>
      {addressRead.pending && <Loader>{t('正在查找网址…', 'Looking for web addresses…')}</Loader>}
      {(addressRead.error || addressRead.value?.status === 'unsupported') &&
        <p className="error-text" role="alert">{t('无法检查本页的网址。', 'Could not check this page for web addresses.')}</p>}
      {addressRead.value?.status === 'ready' && (addressRead.value.addresses.length ?
        <PrintedLinkReview key={addressReadKey} addresses={addressRead.value.addresses} busy={busy} show={showAddress} add={addAddresses} /> :
        <p className="muted" role="status">{t('本页没有找到可添加链接的网址。', 'No eligible web addresses were found on this page.')}</p>)}
    </div>}
    {revisionAction}
    {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
    {source && <div className="pdf-link-selection">
      <strong dir="auto">{linkTitle(source.annotation, t)}</strong>
      <span title={destinationTitle(source.annotation, source.destination, t)} dir="auto">
        {destinationTitle(source.annotation, source.destination, t)}</span>
      {!canChangePdfLink(source.annotation) && <small>{t('此链接受保护。', 'This link is protected.')}</small>}
      {canChangePdfLink(source.annotation) && (linkGeometry.pending ?
        <Loader>{t('正在检查链接区域…', 'Checking link area…')}</Loader> : !linkGeometry.value &&
        <small>{t('此链接的区域固定，仍可编辑跳转目标。', 'The link area is fixed. Its destination is editable.')}</small>)}
      <div className="pdf-link-action-row">
        <Button ref={editButton} icon={Pencil} variant="primary" disabled={!changeable} onClick={() => edit(source)}>
          {t('编辑链接', 'Edit link')}</Button>
        <Button icon={Trash2} disabled={!changeable} onClick={() => remove(source)}>{t('删除', 'Remove link')}</Button>
        {source.destination && <Button icon={MapPin} disabled={inactive} onClick={() => inspect(source)}>
          {t('预览目标', 'Preview destination')}</Button>}
        {external && <a className="button" href={external} target="_blank" rel="noopener noreferrer">
          <ArrowUpRight size={15} aria-hidden="true" />{t('打开目标', 'Open destination')}</a>}
        {external && <Button disabled={inactive} onClick={async () => {
          try {
            if (await clipboard.copy(external)) report(t('已复制链接。', 'Link copied.'));
          } catch (failure) { report(<FailureMessage failure={failure} />, true); }
        }}>{t('复制链接', 'Copy link')}</Button>}
      </div>
    </div>}
    <div className="pdf-link-inventory">
      <Segmented label={t('链接列表范围', 'Link list scope')} value={scope} items={[
        { id: 'page', label: t('本页', 'This page') }, { id: 'all', label: t('整份 PDF', 'Whole PDF') },
      ]} onChange={(value) => { setScope(value); setOffset(0); }} />
      <input type="search" aria-label={t('搜索链接', 'Search links')} placeholder={t('标签、地址或页码', 'Label, address or page')}
        value={query} onChange={(event) => { setQuery(event.target.value); setOffset(0); }} />
      {snapshot.pending && <Loader>{t('正在读取链接…', 'Reading links…')}</Loader>}
      {snapshot.error && <><p role="alert" className="error-text"><FailureMessage failure={snapshot.error} /></p>
        {scope === 'all' && <Button onClick={() => retry(attempt + 1)}>{t('重试', 'Retry')}</Button>}</>}
      {!snapshot.pending && !snapshot.error && !matches.length && <p className="muted">
        {query ? t('没有找到匹配的链接。', 'No links match your search.') :
          scope === 'all' ? t('这份 PDF 还没有链接。', 'This PDF has no links yet.') :
            t('第 {page} 页还没有链接。', 'Page {page} has no links yet.', { page: formatNumber(page.index + 1) })}</p>}
      {matches.length > 0 && <>
        {matches.length > 1 && <div className="pdf-link-list-count">
          {t('链接 {count} 个', '{count} links', { count: formatNumber(matches.length) })}</div>}
        <ul className="pdf-link-list" aria-label={t('PDF 链接列表', 'PDF link list')}>
          {matches.slice(start, start + pageSize).map((row) => <li key={row.key}><button type="button"
            aria-pressed={row.key === selected} disabled={inactive} onClick={() => activate(row)}>
            <strong dir="auto">{linkTitle(row.annotation, t)}</strong>
            <span>{scope === 'all' ? linkPageTitle(row.source, t) + ' · ' : ''}{destinationTitle(row.annotation, row.destination, t)}</span>
          </button></li>)}
        </ul>
        {matches.length > pageSize && <Pagination offset={start} size={pageSize} total={matches.length} onChange={setOffset}
          countLabel={t('个链接', 'links')} />}
      </>}
    </div>
  </section>;
}
