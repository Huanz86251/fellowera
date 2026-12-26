import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BookMarked, BookOpen, BookOpenCheck, ChevronRight, CircleHelp, ClipboardList, Info, Keyboard, LifeBuoy, Plug, Search, Shield, Sparkles } from 'lucide-react';
import { mcpGuideLabel, mcpGuidePath, privacyPolicyLabel, privacyPolicyPath, publicInfoLabels } from '../app/privacy-policy.js';
import { latexPackageReportFilename, webLocale } from '../app/web-locales.js';
import { Button, Dialog, Loader } from '../shared/ui.jsx';
import { fillMessage, useLanguage } from '../shared/locale.jsx';
import { prepareToolQuery, scoreToolNames } from '../shared/tool-search.js';
import { siteRecoveryHref } from '../shared/site-recovery.js';
import { loadMathTools } from './ContentDialog.jsx';
import { fileTreeCopy } from './fileTreeCopy.js';
import { LatexLanguageMenu } from './LatexLanguageMenu.jsx';
import { OverleafGlossary } from './OverleafImportPanels.jsx';
import { latexLoadedBuild, latexProblemCopy } from './problemReport.js';
import { latexShortcutLabel } from './shortcuts.js';
import { latexEditorTourText } from './latexEditorTourCopy.js';
import previewStatusCopy from './preview-status-copy.json' with { type: 'json' };
import labels from './help-menu-copy.json' with { type: 'json' };

export function latexHelpText(locale, key, values) {
  return fillMessage(labels[webLocale(locale).id]?.[key] ?? labels.en[key], values);
}

const helpTitle = {
  'help-start': 'Getting started',
  'help-reference': 'LaTeX quick reference',
  'help-updates': 'New features',
  'help-about': 'About FellowEra',
};

const starterLabels = {
  zh: 'LaTeX 编辑器入门', ja: 'LaTeX エディター入門', de: 'Einstieg in den LaTeX-Editor',
  nl: 'Aan de slag met LaTeX', 'pt-br': 'Primeiros passos no LaTeX', 'es-es': 'Primeros pasos con LaTeX',
};

export function editorGuideLabel(locale) {
  return starterLabels[webLocale(locale).id] ?? 'LaTeX editor guide';
}

export function EditorGuideDialog({ article, dismiss }) {
  const reader = useRef(null);
  const title = editorGuideLabel(article.dataset.language);
  useLayoutEffect(() => {
    // Keep links to other tools from navigating away from a working draft.
    for (const link of article.querySelectorAll('a[href]:not([href^="#"])')) {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    }
    reader.current.append(article);
    return () => article.remove();
  }, [article]);
  return <Dialog title={title} wide className="latex-editor-guide" dismiss={dismiss} initialFocus={reader}>
    <div ref={reader} className="latex-guide-reader" tabIndex={0} role="region" aria-label={article.dataset.language === 'en' ? 'Guide and frequently asked questions' : title} />
  </Dialog>;
}

export function latexHelpOptions({ t, locale, open, report, onLanguage, openEditorGuide }) {
  const copy = (key) => latexHelpText(locale, key);
  const items = [
    { id: 'palette', icon: Search, label: copy('Command palette'), view: 'tool-finder' },
    { id: 'shortcuts', icon: Keyboard, label: t(...latexShortcutLabel('keyboard-shortcuts')), view: 'keyboard-shortcuts' },
    { id: 'start', icon: BookOpenCheck, label: copy('Getting started'), view: 'help-start' },
    ...(openEditorGuide ? [{ id: 'editor-guide', icon: BookMarked, label: editorGuideLabel(locale), action: openEditorGuide }] : []),
    { id: 'mcp-guide', icon: Plug, label: mcpGuideLabel(webLocale(locale).id), hrefLang: 'en',
      href: new URL('../' + mcpGuidePath + '#connect', document.baseURI).href },
    { id: 'reference', icon: BookOpen, label: copy('LaTeX quick reference'), view: 'help-reference' },
    { id: 'updates', icon: Sparkles, label: copy('New features'), view: 'help-updates' },
    { id: 'report', icon: ClipboardList, label: latexProblemCopy(locale).report, action: report },
    { id: 'support', icon: LifeBuoy, label: publicInfoLabels(locale)[0].label, hrefLang: 'en',
      href: new URL('../support/', document.baseURI).href },
    { id: 'recovery', icon: CircleHelp, label: t('打开站点恢复', 'Open site recovery'), href: siteRecoveryHref(locale) },
    { id: 'privacy', icon: Shield, label: privacyPolicyLabel(locale), hrefLang: 'en',
      href: new URL('../' + privacyPolicyPath, document.baseURI).href },
    { id: 'about', icon: Info, label: copy('About FellowEra'), view: 'help-about' },
  ];
  const title = t('使用帮助', 'Help');
  const menu = <nav className="latex-help-navigation" aria-label={title}>
    <ul>
      <li><LatexLanguageMenu onLanguage={onLanguage} inHelp /></li>
      {items.map(({ id, icon: Icon, label, view, action, href, hrefLang }) => {
        const content = <><Icon size={17} aria-hidden="true" /><span>{label}</span><ChevronRight size={15} aria-hidden="true" /></>;
        return <li key={id}>
          {href ? <a data-latex-help-item={id} href={href} hrefLang={hrefLang} target="_blank" rel={id === 'recovery' ? 'noopener noreferrer nofollow' : 'noopener noreferrer'}>{content}</a>
            : <button data-latex-help-item={id} type="button" onClick={action ?? ((event) => open(view, event.currentTarget))}>{content}</button>}
        </li>;
      })}
    </ul>
  </nav>;
  function search(input) {
    const query = prepareToolQuery(input, new Set());
    if (!query.text) return [];
    return items.map(item => ({ ...item, kind: 'help', score: scoreToolNames(query, [item.label], '') }))
      .filter(item => item.score !== undefined).sort((a, b) => a.score - b.score);
  }
  function activate(item, launcher) {
    if (item.href) window.open(item.href, '_blank', 'noopener,noreferrer');
    else if (item.action) item.action({ currentTarget: launcher });
    else open(item.view, launcher);
  }
  return { title, placeholder: copy('Search tools, files, and sections'), menu, search, activate };
}

function GettingStarted({ locale, t }) {
  const packageReport = new URL('../' + latexPackageReportFilename(locale), document.baseURI);
  return <>
    <ul className="latex-help-list">
      <li>{(previewStatusCopy[webLocale(locale).id] ?? previewStatusCopy.en)[2]}</li>
      <li>{t('双击 PDF 可以跳到对应的源码。', 'Double-click the PDF to jump to its source.')}</li>
      <li>{t('在源码中按 Alt + M（macOS 用 Control + M）或从文件操作编辑或插入公式。',
        'Edit or insert a formula in source with Alt + M (Control + M on macOS) or from File actions.')}</li>
      <li>{t('源码里 Tab 缩进。先按 Esc 再按 Tab 可移到下一个控件。', 'Tab indents in source. Press Esc and then Tab to move to the next control.')}</li>
      <li>{t('在 \\cite 等命令的花括号里输入作者、标题或引文键。用方向键选择，按 Enter 插入，或按 Ctrl + Space 重新打开候选。',
        'Inside the braces of a citation command, type an author, title or key. Use the arrow keys and Enter to choose. Press Ctrl + Space to reopen suggestions.')}</li>
      <li>{t('点「编辑文字」后可修改能唯一定位的纯文本和表格单元格。', 'Use Edit text to modify uniquely mapped plain text and table cells.')}</li>
      <li>{t('在 PDF 上点排版块，选择「布局」可调整宽度、间距或位置。', 'Click a rendered content block in Edit text mode and choose Layout to adjust widths, spacing or position.')}</li>
      <li>{t('把 PNG、JPEG、PDF、XLSX、CSV 或 TSV 拖到预览区即可插入。', 'Drop PNG, JPEG, PDF, XLSX, CSV or TSV onto the preview to insert it.')}</li>
      <li>{t('用源码 ZIP 交给 Overleaf，用审阅 ZIP 把批注带到另一台电脑。', 'Use the source ZIP for Overleaf and the review ZIP to transfer comments to another device.')}</li>
      <li><a className="latex-link-button" href={packageReport.href} target="_blank" rel="noopener noreferrer">
        {t('支持的 LaTeX 宏包', 'Supported LaTeX packages')}</a></li>
    </ul>
    <OverleafGlossary />
  </>;
}

function QuickReference({ dismiss, t }) {
  const [Palette, setPalette] = useState(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void loadMathTools(signal).then(({ default: MathPalette }) => {
      if (!signal.aborted) setPalette(() => MathPalette);
    }).catch(() => { if (!signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [attempt]);
  if (Palette) return <Palette referenceOnly back={dismiss} />;
  if (failed) return <div className="latex-math-unavailable" role="status">
    <p>{t('公式工具未能加载。恢复网络后可以重试。', 'The equation tools could not load. Reconnect and retry.')}</p>
    <Button onClick={() => { setFailed(false); setAttempt((count) => count + 1); }}>
      {t('重试公式工具', 'Retry equation tools')}</Button>
  </div>;
  return <Loader>{t('正在加载公式工具…', 'Loading equation tools…')}</Loader>;
}

export function LatexHelpSection({ view, dismiss, onStartTour }) {
  const { t, locale } = useLanguage();
  const startTour = useRef(null);
  const copy = (key, values) => latexHelpText(locale, key, values);
  const build = view === 'help-about' ? latexLoadedBuild() : null;
  return <Dialog title={copy(helpTitle[view])} wide={view === 'help-reference'} dismiss={dismiss} className="latex-help-section"
    initialFocus={onStartTour ? startTour : undefined}>
    {view === 'help-start' && <>
      {onStartTour && <Button ref={startTour} variant="primary" onClick={onStartTour}>{latexEditorTourText(locale, 'start')}</Button>}
      <GettingStarted locale={locale} t={t} />
    </>}
    {view === 'help-reference' && <QuickReference dismiss={dismiss} t={t} />}
    {view === 'help-updates' && <dl className="latex-help-features">
      <dt>{copy('Project files and folders')}</dt>
      <dd>{[t('新建文件', 'New file'), fileTreeCopy(locale).newFolder, t('重命名', 'Rename'), t('复制', 'Copy')].join(' · ')}</dd>
      <dt>{copy('Find labels and equations')}</dt>
      <dd>{copy('Command palette')} · {copy('LaTeX quick reference')}</dd>
      <dt>{copy('Share a project for review')}</dt>
      <dd>{t('用源码 ZIP 交给 Overleaf，用审阅 ZIP 把批注带到另一台电脑。', 'Use the source ZIP for Overleaf and the review ZIP to transfer comments to another device.')}</dd>
    </dl>}
    {build && <p className="latex-help-build" data-latex-about-build={build}>
      {build === 'development' ? copy('Development build') : copy('Version {version}', { version: build })}
    </p>}
  </Dialog>;
}
