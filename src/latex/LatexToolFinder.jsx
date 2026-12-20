import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, Search, X } from 'lucide-react';
import { Feedback } from '../app/Feedback.jsx';
import { cachedWebCopy } from '../app/web-locale-loader.js';
import { directoryTools } from './directoryTools.js';
import { webLocale } from '../app/web-locales.js';
import { Button, Dialog, IconButton, scrollItemIntoView, useFocusRequest } from '../shared/ui.jsx';
import { fillMessage, useLanguage } from '../shared/locale.jsx';
import { findPaletteGroups } from './commandPalette.js';
import { cachedPaletteSymbols, scanPaletteSymbols } from './paletteSymbolsClient.js';
import { projectSearchPhrase } from './SearchProject.jsx';
import { formatLatexShortcut, latexShortcutKeys, latexShortcutLabel } from './shortcuts.js';
import paletteCopy from './command-palette-copy.json' with { type: 'json' };

const emptyProjectFiles = Object.freeze({});

export function LatexToolFinder({ commands, files = emptyProjectFiles, active, recent, dismiss, run, shown = true, help }) {
  const { t, locale, formatNumber } = useLanguage();
  const language = webLocale(locale).id;
  const messages = paletteCopy[language];
  const copy = (key, values) => fillMessage(messages?.[key] ?? paletteCopy.en[key] ?? key,
    values && Object.fromEntries(Object.entries(values).map(([placeholder, value]) =>
      [placeholder, typeof value === 'number' ? formatNumber(value) : value])));
  const [input, focusInput] = useFocusRequest();
  const list = useRef(null);
  const listId = useId();
  const hintId = useId();
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState(null);
  const [symbolRequest, setSymbolRequest] = useState(null);
  const [symbolResult, setSymbolResult] = useState(null);
  const latestSelection = useRef(null);
  const prefix = query.trimStart()[0]?.normalize('NFKC');
  const showResults = !help || Boolean(query.trim());
  const usesSymbols = shown && showResults && prefix !== '>' && prefix !== ':' && Object.keys(files).length > 0;
  const request = symbolRequest?.files === files ? symbolRequest : null;
  const settled = symbolResult?.request === request ? symbolResult : null;
  const cachedSymbols = cachedPaletteSymbols(files);
  const symbols = settled?.symbols ?? cachedSymbols ?? null;
  const searching = usesSymbols && !symbols && !settled;
  const failed = usesSymbols && !symbols && settled?.failed;

  useEffect(() => {
    if (!usesSymbols || request || cachedSymbols) return;
    const timer = setTimeout(() => setSymbolRequest({ files }), 160);
    return () => clearTimeout(timer);
  }, [files, request, usesSymbols, cachedSymbols]);

  useEffect(() => {
    if (!request || !shown) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function loadSymbols() {
      try {
        const symbols = await scanPaletteSymbols(request.files, signal);
        if (signal.aborted) return;
        const selected = latestSelection.current;
        if (selected) setPicked((current) => current ?? selected);
        setSymbolResult({ request, symbols });
      } catch {
        if (!signal.aborted) setSymbolResult({ request, failed: true });
      }
    }
    void loadSymbols();
    return () => controller.abort();
  }, [request, shown]);

  const { groups, notice } = showResults
    ? findPaletteGroups({ commands, files, active, recent, query, t, copy, symbols }) : { groups: [] };
  // A search inside Help should still reach its own entries. Keep explicit
  // command, symbol and line prefixes scoped to the regular palette.
  if (help && showResults && !['>', '@', '#', ':'].includes(prefix)) {
    const items = help.search(query);
    if (items.length) {
      const commands = groups.find(group => group.kind === 'command');
      if (commands) commands.items = commands.items.filter(command => !items.some(item => item.view === command.id));
      if (commands?.items.length === 0) groups.splice(groups.indexOf(commands), 1);
      const section = { kind: 'help', items };
      if (items[0].score === 0) groups.unshift(section);
      else groups.push(section);
    }
  }
  if (showResults && !['>', '@', '#', ':'].includes(prefix) && !notice && !/\.(?:tex|bib|sty|cls)(?::|$)/iu.test(query)) {
    const items = directoryTools(query, cachedWebCopy(webLocale(locale)), language);
    if (items.length) {
      const section = { kind: 'directory', items };
      const first = groups[0]?.items[0];
      // Keep exact in-project commands and file names ahead of general site matches.
      if (first?.score <= 1 || first?.displayLabel === query.trim()) groups.push(section);
      else groups.unshift(section);
    }
  }
  let index = 0;
  const sections = groups.map(({ kind, items }) => ({ kind, options: items.map((item) => ({
    item, key: kind + ':' + item.id, id: listId + '-option-' + index++,
  })) }));
  const matches = sections.flatMap(({ options }) => options);
  const enabled = matches.filter(({ item }) => !item.reason);
  const selected = enabled.find(({ key }) => key === picked) ?? (matches[0]?.item.reason ? undefined : matches[0]);
  const selectedId = selected?.id;
  const selectedKey = selected?.key;
  const groupNames = { directory: t('在新标签页中打开', 'Open in a new tab'), help: help?.title, recent: copy('Recently used'), command: copy('Commands'), file: t('文件', 'Files'),
    section: copy('Sections'), label: copy('Labels') };
  const prefixes = [[':40', t(...latexShortcutLabel('go-to-line'))], ['main.tex:40,5', groupNames.file], ['@', groupNames.section], ['#', groupNames.label], ['>', groupNames.command]];
  const searchStatus = searching ? projectSearchPhrase(locale, 'Searching locally…') :
    failed ? projectSearchPhrase(locale, 'Local search could not finish. Try again.') : null;

  useLayoutEffect(() => {
    latestSelection.current = selectedKey;
    if (selectedId && list.current) scrollItemIntoView(list.current, list.current.ownerDocument.getElementById(selectedId));
  }, [selectedId, selectedKey, query]);

  function update(value) {
    setPicked(null);
    setQuery(value);
    if (list.current) list.current.scrollTop = 0;
  }

  function select(option) {
    const item = option?.item;
    if (!item || item.reason) return;
    if (item.kind === 'directory') {
      window.open(item.href, '_blank', 'noopener,noreferrer');
      return;
    }
    if (item.kind === 'help') help.activate(item, input.current);
    else run(item);
  }

  function retrySymbols() {
    setSymbolRequest({ files });
    focusInput();
  }

  function navigate(event) {
    if (!showResults || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (symbols || (prefix !== '@' && prefix !== '#')) select(selected);
      return;
    }
    if (!enabled.length || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    event.preventDefault();
    const down = event.key === 'ArrowDown';
    const index = enabled.indexOf(selected);
    const next = index < 0 ? (down ? 0 : enabled.length - 1) :
      Math.max(0, Math.min(enabled.length - 1, index + (down ? 1 : -1)));
    setPicked(enabled[next].key);
  }

  return <Dialog title={help?.title ?? t(...latexShortcutLabel('tool-finder'))}
    dismiss={dismiss} active={shown} initialFocus={input} className={'latex-tool-finder' + (help ? ' latex-help-drawer' : '')}>
    <div className="latex-tool-field">
      <Search aria-hidden="true" size={18} />
      <input ref={input} role="combobox" aria-label={t('搜索工具', 'Search tools')}
        aria-controls={showResults ? listId : undefined} aria-expanded={matches.length > 0}
        aria-activedescendant={selectedId} aria-describedby={showResults ? hintId : undefined}
        aria-autocomplete="list" placeholder={help?.placeholder ?? copy('Open a file, section, label or command')}
        autoComplete="off" spellCheck={false} maxLength={120} dir="auto" value={query}
        onChange={(event) => update(event.target.value)} onKeyDown={navigate} />
      {query && <IconButton icon={X} label={t('清空工具搜索', 'Clear tool search')} onClick={() => { update(''); focusInput(); }} />}
    </div>
    {showResults ? <>
      <p id={hintId} className="sr-only">{copy('Use : for a line, @ for sections, # for labels, and > for commands.')} <bdi dir="ltr">main.tex:40,5</bdi></p>
      <div className="latex-tool-hints" aria-hidden="true">
        {prefixes.map(([prefix, label]) => <span key={prefix}><kbd dir="ltr">{prefix}</kbd>{label}</span>)}
      </div>
      {searchStatus && <div className="latex-tool-status">
        <span role={failed ? 'alert' : 'status'}>{searchStatus}</span>
        {failed && <Button onClick={retrySymbols}>{t('重试', 'Retry')}</Button>}
      </div>}
      {!searchStatus && (notice || !matches.length) && <p className="latex-tool-empty" role="status">
        {notice || copy('No matching commands or locations.')}
      </p>}
      <div ref={list} id={listId} role="listbox" aria-label={t('工具搜索结果', 'Matching tools')} className="latex-tool-results" hidden={!matches.length}>
        {sections.map(({ kind, options }) => <div key={kind} role="group" aria-label={groupNames[kind]} className="latex-tool-group">
          <div className="latex-tool-group-heading" aria-hidden="true">{groupNames[kind]}</div>
          {options.map((option) => {
            const { item, id, key } = option;
            const label = item.displayLabel ?? (Array.isArray(item.label) ? t(...item.label) : item.label);
            const accessible = item.position ? projectSearchPhrase(locale, 'Open {file}, line {line}, column {column}', {
              file: item.path, line: formatNumber(item.line), column: formatNumber(item.column),
            }) : label;
            const description = typeof item.reason === 'string' ? item.reason : item.description;
            const keys = item.kind === 'command' ? latexShortcutKeys(item.id) : [];
            const category = Array.isArray(item.group) ? t(...item.group) : null;
            return <div key={key} id={id} role="option" aria-label={accessible} className="latex-tool-option"
              aria-selected={id === selectedId} aria-disabled={Boolean(item.reason)}
              aria-describedby={description ? id + '-description' : undefined}
              aria-keyshortcuts={keys.join(' ') || undefined} onClick={() => select(option)}>
              <span><strong dir="auto">{label}</strong>{description && <small id={id + '-description'} dir="auto">{description}</small>}</span>
              {(keys.length > 0 || category) && <small className="latex-tool-section" aria-hidden="true">
                {keys.length ? keys.map((key) => <kbd dir="ltr" key={key}>{formatLatexShortcut(key)}</kbd>) : category}
              </small>}
              {!item.reason && <ArrowRight aria-hidden="true" size={15} />}
            </div>;
          })}
        </div>)}
      </div>
    </> : help.menu}
    {help && (import.meta.env.DEV || window.location.hostname === 'fellowera.com') &&
      <footer className="latex-help-feedback" onFocusCapture={event => {
        const card = event.target.closest('.feedback-card');
        if (card && !card.contains(event.relatedTarget)) card.scrollIntoView({ block: 'nearest' });
      }}>
        <Feedback locale={language} tool="latex-editor" invite={false} hidden={!shown || showResults} />
      </footer>}
  </Dialog>;
}
