import { isCompositionKey } from '../shared/keyboard.js';
import React, { useEffect, useRef, useState } from 'react';
import { ArrowUpFromLine, ArrowUpRight, BookOpen, FileCode2, FileText, Search, ShieldCheck, Workflow } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { siteRecoveryHref } from '../shared/site-recovery.js';
import { Button, Dialog, IconButton } from '../shared/ui.jsx';
import { LanguagePicker } from './LanguagePicker.jsx';
import { guideChapters, mcpShortcuts } from './guide-links.js';
import { DiscoveryToolLinks } from './WorkspaceToolLinks.jsx';
import { WorkspaceAccount } from './WorkspaceAccountEntry.jsx';
import { publicAccountEnabled } from './workspaceAccount.js';
import { siteBrand } from './tool-copy.js';
import { isPublicPageAnchor } from './tool-pages.js';
import { latexWorkbenchHref, toolHref } from './web-locales.js';

export function WorkspaceHeader({ discovery, renderSearch, onDocuments, onDraw, onDirectory, onGuide, onPrivacy, onLanguage, locale, toolId, copy,
  accountEnabled, accountDialog, latexWorkbench, staticEntry, staticAccountPath, preserveAccountTab }) {
  const { t } = useLanguage();
  const [searching, setSearching] = useState(false);
  const searchInput = useRef(null);
  const searchLabel = t('搜索工具', 'Search tools');
  function showSearch(event) {
    const menu = event.currentTarget.closest?.('.discovery-compact-nav');
    if (menu) {
      menu.open = false;
      menu.querySelector('summary').focus({ preventScroll: true });
    }
    if (toolId) setSearching(true);
    else {
      const field = document.querySelector('.home-search-row input[type=search]');
      field?.focus();
      field?.select();
    }
  }
  useEffect(() => {
    if (!discovery || !renderSearch) return;
    function shortcut(event) {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.defaultPrevented ||
          isCompositionKey(event) || event.key.toLowerCase() !== 'k' || document.querySelector('dialog[open]') ||
          event.target.closest?.('input:not([type=search]), textarea, [contenteditable=true]')) return;
      event.preventDefault();
      showSearch(event);
    }
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [discovery, toolId, !!renderSearch]);
  // Some results open a different tool on this same page via a fragment.
  // Navigation won't unmount the dialog in that case.
  useEffect(() => {
    if (!searching) return;
    const close = () => setSearching(false);
    window.addEventListener('hashchange', close);
    return () => window.removeEventListener('hashchange', close);
  }, [searching]);
  const searchButton = discovery && renderSearch && <button type="button" className="discover-search-trigger"
    title={searchLabel} aria-label={searchLabel} aria-keyshortcuts="Control+k Meta+k"
    aria-haspopup={toolId ? 'dialog' : undefined} onClick={showSearch}>
    <Search size={17} aria-hidden="true" /><span>{searchLabel}</span>
  </button>;
  const guide = t('使用指南', 'Workspace guide');
  return <header className="topbar shared-tool-header">
    <div className="topbar-inner">
      <a className="brand" aria-label={siteBrand} href={toolHref(null, locale.id)} onClick={(event) => {
        if (!onDocuments || event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onDocuments();
      }}><span>{siteBrand}</span></a>
      <nav className="workspace-tabs discovery-tool-tabs" aria-label={t('工作区', 'Workspaces')}>
        <DiscoveryToolLinks searchButton={searchButton} locale={locale} toolId={toolId} copy={copy} onDraw={onDraw} onDirectory={onDirectory} latexWorkbench={latexWorkbench}
          directoryOnPage={discovery && !toolId} />
      </nav>
      <div className="workspace-utilities">
        {staticEntry && <span className="tool-header-space" aria-hidden="true" inert data-nosnippet="" style={{ display: 'none' }}>
          <span className="button workspace-guide-button"><BookOpen size={16} /><span>{guide}</span></span>
          <span className="icon-button"><ShieldCheck size={17} /></span>
        </span>}
        {onGuide && <Button icon={BookOpen} className="workspace-guide-button" aria-label={guide} title={guide}
          onClick={onGuide}><span>{guide}</span></Button>}
        {onPrivacy && <IconButton icon={ShieldCheck} label={t('本机处理说明', 'On-device processing')} onClick={onPrivacy} />}
        <LanguagePicker locale={locale} toolId={toolId} label={copy.site.language} onLanguage={onLanguage}
          preserveAnchor={(anchor) => isPublicPageAnchor(toolId, anchor)} />
        <WorkspaceAccount enabled={accountEnabled} DialogView={accountDialog} staticEntry={staticEntry || !publicAccountEnabled}
          staticAccountPath={staticAccountPath ?? latexWorkbenchHref(locale.id, 'account', latexWorkbench)} preserveTab={preserveAccountTab} />
      </div>
    </div>
    {searching && discovery && renderSearch && <Dialog className="tool-search-dialog" title={searchLabel}
      initialFocus={searchInput} dismiss={() => setSearching(false)}>
      {renderSearch(searchInput, () => setSearching(false))}
    </Dialog>}
  </header>;
}

function GuideChapters() {
  const { t, locale, direction } = useLanguage();
  const connect = guideChapters.find(({ id }) => id === 'connect');
  function link({ path, label }) {
    return <a href={'./' + path} target="_blank" rel="noopener noreferrer" hrefLang="en">
      {label}<ArrowUpRight size={15} aria-hidden="true" />
    </a>;
  }
  return <nav className="workspace-manual" aria-label="User manual" lang="en" dir="ltr">
    <h3>{link({ path: 'support/', label: 'User manual (English)' })}</h3>
    <p lang={locale} dir={direction}>{t('在新标签页中打开', 'Open in a new tab')}</p>
    <div className="workspace-manual-mcp">
      {link(connect)}
      <ul>{mcpShortcuts.map(item => <li key={item.id}>{link(item)}</li>)}</ul>
    </div>
    <ul>{guideChapters.filter(item => item !== connect).map(item => <li key={item.id}>{link(item)}</li>)}</ul>
  </nav>;
}

export function WorkspaceGuide({ close }) {
  const { t, locale } = useLanguage();
  const sections = [
    [FileText, t('文档', 'Documents'), t('打开 PDF、Excel、CSV、JSON 或 JSONL。打开后，在文件标题下方找到当前格式的编辑、查找和下载操作。',
      'Open PDF, Excel, CSV, JSON or JSONL. Find editing, search and download controls below the file heading.')],
    [Workflow, t('绘图工作台', 'Diagram Studio'), t('新建或继续本地绘图。用「图形库」和「模板」添加图形，用「导入」添加图片、表格、tldraw (.tldr)、Excalidraw、Visio、diagrams.net、Markdown、Mermaid 或 GraphML 文件。在「从文字生成」粘贴 Markdown 提纲或 Mermaid 流程图。',
      'Start or resume a local drawing. Use Shapes and Templates for artwork. Import pictures, worksheet windows, tldraw (.tldr), Excalidraw, Visio, diagrams.net, Markdown, Mermaid or GraphML files. Paste a Markdown outline or Mermaid flowchart in Build from text.')],
    [ArrowUpFromLine, t('保存与导出绘图', 'Save and export drawings'), t('下载可编辑文件用于恢复工程。要继续在幻灯片里修改，就导出 PPTX。只需要插图时，可下载或复制透明 PNG。',
      'Download an editable drawing to reopen it in FellowEra. Use PPTX for editable slides or a transparent PNG to insert as a picture.')],
    [FileCode2, 'LaTeX', t('在新标签页打开。可用模板新建项目，整理源文件，在浏览器里编译并下载 PDF。',
      'Open in a separate tab to start from a template, manage your source files, compile in the browser and download the PDF.')],
  ];
  return <Dialog title={t('使用指南', 'Workspace guide')} dismiss={close} className="workspace-guide-dialog">
    <div className="workspace-guide-content">
      <GuideChapters />
      <dl className="workspace-guide">
        {sections.map(([Icon, title, content]) => <div key={title}>
          <Icon aria-hidden="true" size={19} /><dt>{title}</dt><dd>{content}</dd>
        </div>)}
      </dl>
    </div>
    <div className="dialog-actions">
      <a className="button" target="_blank" rel="noopener noreferrer nofollow" href={siteRecoveryHref(locale)}>
        {t('打开站点恢复', 'Open site recovery')}
      </a>
      <Button onClick={close}>{t('关闭', 'Done')}</Button>
    </div>
  </Dialog>;
}
