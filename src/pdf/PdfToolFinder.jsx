import { useEffect, useId, useLayoutEffect, useState } from 'react';
import { ArrowDownToLine, ArrowRight, BadgeCheck, Layers, LockKeyhole, Pencil, Search, ShieldCheck, Wrench, X } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, IconButton, useFocusRequest } from '../shared/ui.jsx';
import { findPdfTools, pdfToolDetails, pdfToolGroups, pdfToolLabel } from './tool-catalog.js';
import './tool-finder.css';

const groupIcons = { organize: Layers, edit: Pencil, review: BadgeCheck, privacy: ShieldCheck, export: ArrowDownToLine };
const modifier = (navigator.userAgentData?.platform ?? navigator.platform).startsWith('Mac') ? '⌘' : 'Ctrl';

export function usePdfToolFinder(available) {
  const [open, setOpen] = useState(false);
  const [trigger, focusTrigger] = useFocusRequest();
  // The shortcut must be live in the same commit as the enabled toolbar button.
  useLayoutEffect(() => {
    if (!available) return;
    function shortcut(event) {
      if (event.defaultPrevented || event.isComposing || event.repeat || !(event.ctrlKey || event.metaKey) || event.altKey) return;
      // Some keyboards need Shift to type /. Keep the physical-key fallback unshifted.
      if (event.key !== '/' && (event.shiftKey || event.code !== 'Slash')) return;
      if (!open && document.querySelector('dialog[open]')) return;
      event.preventDefault();
      setOpen(!open);
      if (open) focusTrigger();
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [available, open, focusTrigger]);
  return { open, trigger, show: () => { if (available) setOpen(true); }, close: (restore = true) => {
    setOpen(false);
    if (restore) focusTrigger();
  } };
}

export function PdfToolButton({ show, disabled, trigger }) {
  const { t } = useLanguage();
  return <Button icon={Wrench} className="pdf-find-tool" aria-label={t('查找 PDF 工具', 'Find PDF tools')}
    aria-haspopup="dialog" aria-keyshortcuts="Control+/ Meta+/" onClick={show} disabled={disabled} ref={trigger}>
    <span className="pdf-find-full-label">{t('PDF 工具', 'PDF tools')}</span>
    <span className="pdf-find-compact-label">{t('工具', 'Tools')}</span>
    <kbd aria-hidden="true">{modifier} /</kbd>
  </Button>;
}

export function PdfToolFinder({ actions, encrypted, filename, search, update, close, exactActionTerms }) {
  const { t, direction, formatNumber } = useLanguage();
  const listId = useId();
  const [input, focusInput] = useFocusRequest();
  const [picked, setPicked] = useState(null);
  const { query, group } = search;
  // An explicit request to remove a password should never open the add-password form.
  const available = query.trim() && encrypted === false ? [...actions, { id: 'remove-protection', icon: LockKeyhole,
    disabled: ['这份 PDF 没有设置密码，可以直接使用。', 'This PDF has no password. You can use it as it is.'] }] : actions;
  const rows = findPdfTools(available, query, group, t, exactActionTerms);
  const count = formatNumber(rows.length);
  const canSearchAll = Boolean(group && !rows.length && findPdfTools(available, query, undefined, t, exactActionTerms).length);
  const enabled = rows.filter((row) => !row.disabled);
  const active = enabled.find(({ id }) => id === picked) ?? (rows[0]?.disabled ? undefined : rows[0]);
  const activeId = active?.id ?? null;
  const optionId = (id) => listId + '-' + id;
  const activeOption = active && optionId(active.id);

  // Keep the last query, but let a new keystroke replace it when the dialog reopens.
  useLayoutEffect(() => {
    if (input.current?.value) input.current.select();
  }, [input]);

  // Keep the highlighted tool when the reader finishes checking its permissions.
  useLayoutEffect(() => {
    if (picked !== activeId) setPicked(activeId);
  }, [picked, activeId]);
  useEffect(() => {
    if (activeOption) document.getElementById(activeOption)?.scrollIntoView({ block: 'nearest', inline: 'nearest', container: 'nearest' });
  }, [activeOption]);

  function change(next) {
    setPicked(null);
    update({ ...search, ...next });
  }

  function run(item) {
    if (!item || item.disabled) return;
    close(false);
    if (item.id === 'image-export') item.run(item.initialFormat);
    else item.run();
  }

  const textSearch = actions.find((item) => item.id === 'find-text' && !item.disabled);
  function findInDocument() {
    close(false);
    textSearch.run(query.trim());
  }
  function shortcut(event) {
    if (!textSearch || event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229 ||
        !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'f') return;
    event.preventDefault();
    if (!event.repeat) findInDocument();
  }

  function navigate(event) {
    if (event.isComposing || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter') { event.preventDefault(); run(active); return; }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' || !enabled.length) return;
    event.preventDefault();
    const index = enabled.findIndex(({ id }) => id === active?.id);
    const down = event.key === 'ArrowDown';
    const next = index < 0 ? (down ? 0 : enabled.length - 1) : Math.max(0, Math.min(enabled.length - 1, index + (down ? 1 : -1)));
    setPicked(enabled[next].id);
  }

  return <Dialog wide title={t('查找 PDF 工具', 'Find a PDF tool')} dismiss={close} className="pdf-tool-finder" initialFocus={input} dir={direction} onKeyDown={shortcut}>
    <p className="tool-finder-file" dir="auto">{filename}</p>
    <div className="tool-finder-field">
      <Search size={19} aria-hidden="true" />
      <input ref={input} role="combobox" aria-label={t('搜索 PDF 工具', 'Search PDF tools')}
        aria-controls={listId} aria-expanded={rows.length > 0} aria-autocomplete="list" aria-activedescendant={activeOption}
        placeholder={t('试试“压缩”或“转 Word”', 'Try “rotate” or “compress”')}
        value={query} maxLength={120} autoComplete="off" spellCheck={false} onChange={(event) => change({ query: event.target.value })} onKeyDown={navigate} />
      {query && <IconButton icon={X} label={t('清除工具搜索', 'Clear tool search')} onClick={() => { change({ query: '' }); focusInput(); }} />}
    </div>
    <div className="tool-finder-groups" role="group" aria-label={t('工具类别', 'Tool categories')}>
      {[['', ['全部', 'All']], ...Object.entries(pdfToolGroups)].map(([id, label]) =>
        <button key={id} type="button" aria-pressed={group === id} onClick={() => change({ group: id })}>
          {t(...label)}
        </button>)}
    </div>
    <div className="tool-finder-summary">
      <div className="tool-finder-count" role="status">{rows.length > 0 ?
        (rows.length === 1 ? t('{count} 个工具', '{count} tool', { count }) : t('{count} 个工具', '{count} tools', { count })) :
        t('没有符合条件的工具', 'No matching tools')}</div>
      {textSearch && <Button icon={Search} aria-keyshortcuts="Control+f Meta+f" onClick={findInDocument}>
        {t('查找 PDF 正文', 'Find text in PDF')} <kbd aria-hidden="true">{modifier} F</kbd>
      </Button>}
    </div>
    {!rows.length && <>
      {!canSearchAll && <p className="tool-finder-empty">{group ? t('试试减少关键词，或换个类别。', 'Try fewer words or choose another category.') :
        t('试试更短的描述，比如“加文字”或“裁白边”。', 'Try a shorter task, such as “add text” or “crop pages”.')}</p>}
      <Button className="tool-finder-search-all" onClick={() => {
        change({ query: canSearchAll ? query : '', group: '' });
        focusInput();
      }}>{t('搜索全部工具', 'Search all tools')}</Button>
    </>}
    <ul className="tool-finder-results" id={listId} role="listbox" aria-label={t('工具搜索结果', 'Matching PDF tools')} hidden={!rows.length}>
      {rows.map((item) => {
        const label = item.label ? t(...item.label) : pdfToolLabel(item.id, t);
        const detail = item.disabled || pdfToolDetails[item.id];
        const rowId = optionId(item.id);
        const opensEditor = !item.disabled && item.opensEditor;
        const name = rowId + '-name';
        const context = item.disabled ? rowId + '-detail' : opensEditor ? rowId + '-context' : null;
        const Icon = item.icon ?? groupIcons[item.group];
        return <li key={item.id} id={rowId} role="option" aria-disabled={Boolean(item.disabled)} aria-selected={active?.id === item.id}
          aria-labelledby={context ? name + ' ' + context : name}
          aria-describedby={!item.disabled && detail ? rowId + '-detail' : undefined}
          className="tool-finder-result" onClick={() => run(item)}>
          <span className="tool-finder-icon"><Icon size={17} aria-hidden="true" /></span>
          <span className="tool-finder-name">
            <span id={name}>{label}</span>
            {detail && <small id={rowId + '-detail'}>{t(...detail)}</small>}
          </span>
          {item.disabled ? <LockKeyhole size={15} aria-hidden="true" /> : opensEditor ?
            <span className="tool-finder-context" id={rowId + '-context'}>{t('进入编辑器', 'Opens editor')}</span> : <ArrowRight className="tool-finder-next" size={16} aria-hidden="true" />}
        </li>;
      })}
    </ul>
    <div className="tool-finder-keys" aria-hidden="true"><span><kbd>↑</kbd><kbd>↓</kbd> {t('选择', 'Move')}</span>
      <span><kbd>Enter</kbd> {t('打开', 'Open')}</span><span><kbd>Esc</kbd> {t('关闭', 'Close')}</span></div>
  </Dialog>;
}
