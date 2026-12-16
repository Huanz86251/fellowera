import { useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Dialog } from '../shared/ui.jsx';
import { findLatexShortcuts, formatLatexShortcut, latexShortcutGroups, latexShortcutLabel, latexShortcutPlatform, latexShortcutText } from './shortcuts.js';
import { sourceFoldText } from './sourceFolding.js';
import { compileDiagnosticTranslator } from './diagnosticPresentation.js';

export function LatexShortcutDialog({ dismiss }) {
  const { t, locale } = useLanguage();
  const input = useRef(null);
  const [query, setQuery] = useState('');
  const platform = latexShortcutPlatform();
  const diagnosticText = compileDiagnosticTranslator(locale, t);
  const label = (zh, en) => latexShortcutText(locale, en) ?? sourceFoldText(locale, en) ?? diagnosticText(zh, en);
  const matches = findLatexShortcuts(query, label, platform);

  return <Dialog title={t(...latexShortcutLabel('keyboard-shortcuts'))} dismiss={dismiss} initialFocus={input}
    className="latex-tool-finder latex-shortcut-dialog">
    <div className="latex-tool-field">
      <Search aria-hidden="true" size={18} />
      <input ref={input} role="searchbox" inputMode="search" aria-label={t('搜索键盘快捷键', 'Search keyboard shortcuts')}
        value={query} onChange={(event) => setQuery(event.target.value)} autoComplete="off" maxLength={120} />
    </div>
    {!matches.length && <p role="status" className="latex-tool-empty">{t('没有匹配的快捷键。', 'No matching shortcuts.')}</p>}
    {Object.entries(latexShortcutGroups).map(([group, heading]) => {
      const commands = matches.filter((shortcut) => shortcut.group === group);
      return commands.length > 0 && <section key={group}>
        <h3>{label(...heading)}</h3>
        <ul>{commands.map((shortcut) => <li key={shortcut.id}>
          <span>{label(...shortcut.label)}
            {shortcut.scope === 'editor' && <small>{shortcut.requiresSelection
              ? t('选中源码文字时', 'With source text selected') : t('焦点在源码中时', 'When source has focus')}</small>}
            {shortcut.scope === 'pdf' && <small>{shortcut.requiresSelection
              ? label('选中 PDF 文字时', 'With PDF text selected') : t('焦点在 PDF 预览中时', 'When the PDF preview has focus')}</small>}
            {shortcut.scope === 'pdf-inline' && <small>{label('在 PDF 预览中编辑时', 'When editing in the PDF preview')}</small>}
            {shortcut.scope === 'tree' && <small>{label(...(shortcut.context ??
              ['焦点在文件或文件夹上时', 'When a file or folder has focus']))}</small>}
            {shortcut.scope === 'splitter' && <small>{label('焦点在面板分隔条时', 'When a pane separator has focus')}</small>}
            {shortcut.isNew && <small>{t('新', 'New')}</small>}
          </span>
          <kbd dir="ltr">{formatLatexShortcut(shortcut[platform])}</kbd>
        </li>)}</ul>
      </section>;
    })}
  </Dialog>;
}
