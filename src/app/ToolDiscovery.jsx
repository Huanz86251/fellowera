import { useLocationHash } from './LanguagePicker.jsx';
import { pdfEntryAction } from './pdf-directory.js';
import { searchHelp } from './search-help.js';
import { officeHref, officePages } from './office-pages.js';
import { createPortal } from 'react-dom';
import React, { useEffect, useId, useRef, useState } from 'react';
import { ArrowDown, ArrowDownToLine, ArrowLeft, ArrowRight, ArrowRightLeft, ArrowUpFromLine, BookOpen, Braces, ChevronDown, ChevronRight, ClipboardPaste, FileSpreadsheet, FileStack, FileText, Images, Layers3, Link2, ListOrdered, LockKeyhole, Search } from 'lucide-react';
import { fillMessage, LanguageProvider, useLanguage } from '../shared/locale.jsx';
import { CompressionPhoneTip } from '../pdf/CompressionAdvice.jsx';
import { batchCompressionLimits, compressionLimitFromLocation } from '../pdf/compression-target.js';
import { ocrLanguageNames, ocrLanguages } from '../pdf/ocr-languages.js';
import { worksheetPdfLimits } from '../spreadsheet/format.js';
import { pdfToolLabel, batchCompressionTitle, batchFillTitle, batchNumberingTitle, mergePdfTitle, formResponsesTitle, photoPdfTitle } from '../pdf/tool-catalog.js';
import { workbenchLabels } from './discovery-labels.js';
import { morePdfTools, pdfTaskLabel, popularPdfTools } from './navigation-tools.js';
import { HomeHero } from './HomeDiscovery.jsx';
import { WorkspaceHeader } from './WorkspaceHeader.jsx';
import { Button, sizeLabel } from '../shared/ui.jsx';
import { excelCsvExample, samples, weekendExportExample } from '../shared/samples.js';
import { jsonlColumnExportStep, latexReviewGuide, pdfTextExportStep, searchPublicToolPages } from './tool-copy.js';
import { converterAnchor, converterStarts, directoryHeadingId, excelRangePdfSectionId, isDirectoryAnchor, jsonlExampleSectionId, splitBookmarkSectionId, toolGroupHeadingId, toolGroups, toolPages } from './tool-pages.js';
import { latexWorkbenchHref, searchResultHref, toolHref, webLocale } from './web-locales.js';
import { latexToolFiles } from '../shared/latex-tool-file.js';

const tools = Object.entries(toolPages);
// Put single-purpose conversions first. The remaining tools offer a choice of
// exports, so keep the source links and workflow explanations for those.
const converterPairs = [
  'office-to-pdf', 'pdf-to-word', 'pdf-to-excel', 'pdf-to-pdfa',
  'csv-to-excel', 'excel-to-csv', 'yaml-json', 'pdf-to-text',
  'pdf-to-png', 'pdf-to-jpg', 'jpg-to-pdf', 'image-converter',
];
const sourceConversions = { structured: 'JSON / JSONL → CSV, XLSX', worksheet: 'Excel / CSV → JSON, PDF' };
const groupIcons = {
  pdf: FileText, structured: Braces, worksheet: FileSpreadsheet, converters: ArrowRightLeft, latex: BookOpen,
  'file-security': LockKeyhole, links: Link2,
};

function exportStep(page, locale, t, pdfGuideTitle) {
  if (!page.exportFormats) return null;
  const action = page.group === 'structured'
    ? t('下载其他格式', 'Download another format')
    : t('导出表格', 'Export table');
  const formats = new Intl.ListFormat(locale.tag, { type: 'disjunction' });
  const instruction = t('打开文件后，选择「{action}」，再选 {formats}。',
    'After opening a file, go to {action} and choose {formats}.', { action });
  if (!pdfGuideTitle) return instruction.replaceAll('{formats}', formats.format(page.exportFormats));
  const [before, after] = instruction.split('{formats}');
  return <>{before}{formats.formatToParts(page.exportFormats).map(({ type, value }) =>
    type === 'element' && value === 'PDF'
      ? <a key={value} href={'#' + excelRangePdfSectionId} aria-label={pdfGuideTitle}>{value}</a>
      : value)}{after}</>;
}

function DirectoryLink({ id, href, title, note, anchorId, hrefLang }) {
  const noteId = note ? 'tool-conversion-' + id : undefined;
  return <li className={note ? 'tool-converter' : undefined}>
    <a id={anchorId} href={href} hrefLang={hrefLang} lang={hrefLang} aria-describedby={noteId}>
      <span dir={hrefLang ? 'auto' : undefined}>{title}</span><ArrowRight size={14} aria-hidden="true" />
    </a>
    {note && <p id={noteId} className="tool-conversion-note">{note}</p>}
  </li>;
}

export function HomeActions({ picker, open, paste, examples }) {
  const { t } = useLanguage();
  const Choose = open ? 'button' : 'span';
  const Paste = open ? Button : ReservedAction;
  return <>
    <Choose className="welcome-drop home-open" type={open ? 'button' : undefined} ref={picker} onClick={open}>
      <ArrowUpFromLine size={20} aria-hidden="true" />{t('选择文件', 'Choose a file')}
    </Choose>
    <Paste icon={ClipboardPaste} onClick={paste}>{t('粘贴新内容', 'Paste new content')}</Paste>
    {examples ?? <details className="sample-options">
      <summary className="button"><span className="file-action-label">{t('试用样例', 'Try an example')}</span>
        <ChevronDown size={15} className="sample-chevron" aria-hidden="true" /></summary>
    </details>}
    <p className="file-drop-hint">{t('也可把文件拖到页面上。', 'You can also drop files on this page.')}</p>
  </>;
}

export function HomePdfActions({ combinePdfs, photos, compress, numberPdfs, collectForms, batchFill }) {
  const { t, locale } = useLanguage();
  const Action = combinePdfs ? Button : ReservedAction;
  return <div className="home-pdf-actions">
    <h4>{workbenchLabels[webLocale(locale).id].batch}</h4>
    <Action icon={Layers3} onClick={combinePdfs}>{t(...mergePdfTitle)}</Action>
    <Action className="welcome-photo-action" icon={Images} onClick={photos}>{t(...photoPdfTitle)}</Action>
    <Action icon={FileStack} onClick={compress}>{t(...batchCompressionTitle)}</Action>
    <Action icon={ListOrdered} onClick={numberPdfs}>{t(...batchNumberingTitle)}</Action>
    <Action icon={FileSpreadsheet} onClick={collectForms}>{t(...formResponsesTitle)}</Action>
    <Action icon={FileText} onClick={batchFill}>{t(...batchFillTitle)}</Action>
  </div>;
}

function PendingHome() {
  const { t } = useLanguage();
  return <div className="tool-starting" aria-busy="true" data-nosnippet="" style={{ display: 'none' }}>
    <div aria-hidden="true" inert>
      <div className="home-tool-search"><div className="home-tool-search-input" /></div>
      <div className="home-hero-actions"><HomeActions /></div>
    </div>
    <span role="status" data-message={t('正在加载…', 'Loading…')} />
  </div>;
}

function suggestedGroup(input) {
  if (/latex|overleaf|bibtex|tex\b/iu.test(input)) return 'latex';
  if (/json|yaml|ndjson/iu.test(input)) return 'structured';
  if (/xlsx?|excel|csv|tsv|sheet/iu.test(input)) return 'worksheet';
  return 'pdf';
}

export function HomeToolSearch({ locale, copy, inputRef, close }) {
  const { t } = useLanguage();
  const [input, setInput] = useState('');
  const inputId = useId();
  useEffect(() => {
    if (inputRef) return;
    function fillFromWorkbench() {
      if (!window.location.hash.startsWith('#search=')) return;
      setInput(new URLSearchParams(window.location.hash.slice(1)).get('search').slice(0, 200));
      document.getElementById(inputId)?.focus();
    }
    fillFromWorkbench();
    window.addEventListener('hashchange', fillFromWorkbench);
    return () => window.removeEventListener('hashchange', fillFromWorkbench);
  }, [inputId, inputRef]);
  const workbenchName = t('打开 LaTeX 工作台', 'Open LaTeX workbench');
  const { active, results, unsupported, fragment, unit, conversion, choose } = searchPublicToolPages(input, copy, workbenchName, locale.id);
  const searchLabel = t('搜索工具', 'Search tools');
  const href = (id) => {
    if (id === 'latex-workbench') return latexWorkbenchHref(locale.id, results.find(item => item.id === id)?.view);
    if (id === 'office-to-pdf') return officeHref(conversion?.edition, locale.id);
    const hash = id === 'yaml-json' && conversion?.direction ? '#' + conversion.direction :
      (id === 'compress-pdf' || id === 'pdf-editor' || id === 'latex-mcp') && fragment ? fragment : '';
    return searchResultHref(id, locale.id) + hash;
  };
  function resultNote(id) {
    if (id === 'pdf-editor' && fragment) return copy.tools[id][0];
    if (id === conversion?.id && conversion.legacy) {
      return t('请先将 {from} 文件另存为 {to} 格式，再选择新副本。', 'Save the {from} file as {to}, then choose the new copy.',
        { from: conversion.legacy, to: conversion.legacy + 'X' });
    }
    const match = id === conversion?.id ? conversion : conversion?.alternative;
    if (id === match?.id && match.output) {
      return exportStep({ ...toolPages[id], exportFormats: [match.output] }, locale, t);
    }
    if (id === match?.id && match.modern) return copy.tools[id][1];
    if (id === 'latex-workbench' && /overleaf/iu.test(input)) return copy.tools['latex-zip-to-pdf'][2];
    if (['office-to-pdf', 'pdf-to-pdfa', 'yaml-json', 'protect-pdf', 'unlock-pdf', 'latex-citations'].includes(id)) {
      return copy.tools[id][1];
    }
  }
  function suggestions() {
    const group = suggestedGroup(input);
    const options = group === 'pdf' ? popularPdfTools.slice(0, 6) :
      tools.filter(([, page]) => page.group === group).slice(0, 6).map(([id]) => id);
    return <div className="search-suggestions">
      {!unsupported && <><strong>{copy.groups[group]}</strong>
        {options.map(id => <a key={id} href={href(id)}>{group === 'pdf' ? pdfTaskLabel(id, copy, t) : copy.tools[id][0]}</a>)}
        <a href={toolHref(null, locale.id) + '#' + toolGroupHeadingId(group)}>{copy.groups[group]} →</a></>}
      <a href={toolHref(null, locale.id) + '#' + directoryHeadingId}>{copy.directory.label} →</a>
    </div>;
  }
  function noMatches() {
    const help = searchHelp(unsupported, locale.id, input);
    if (help) return <>{help.message} <a href={href(help.tool)}>{copy.tools[help.tool][0]}</a></>;
    if (unsupported === 'invalid-size') return unit === 'B'
      ? t('请输入正整数字节数。', 'Enter a positive whole number of bytes.')
      : t('请输入正数，最多三位小数。', 'Enter a positive size with up to three decimal places.');
    if (unsupported === 'multiple-pdfs') {
      return <>{t('一份 PDF', 'One PDF')} <a href={href('search-pdf')}>{copy.tools['search-pdf'][0]}</a></>;
    }
    if (unsupported === 'legacy-workbook') {
      const pdf = /pdf|пдф/iu.test(input);
      const target = pdf ? officeHref('excel-to-pdf', locale.id) : href('excel-to-csv');
      return <>{t('请先将文件另存为 XLSX 副本，然后重试。', 'Save the file as an XLSX copy in Excel and try again.')}
        {pdf || /csv/iu.test(input) ? <a href={target}>{copy.tools[pdf ? 'office-to-pdf' : 'excel-to-csv'][0]}</a> : null}</>;
    }
    const empty = t('找不到匹配的工具', 'No matching tools');
    return unsupported === 'unsupported-output' ? <>{empty} · <a href={href('csv-to-excel')}>XLSX</a></> : empty;
  }
  function followOnPage(href) {
    if (!close) return false;
    const target = new URL(href, location.href);
    // A tracking query on the current page must not turn a local shortcut
    // into a reload. Keep explicit destinations such as workbench views.
    if (target.origin !== location.origin || target.pathname !== location.pathname ||
        (target.search && target.search !== location.search)) return false;
    if (target.hash && target.hash !== location.hash) location.hash = target.hash;
    close();
    return true;
  }
  return <form className="home-tool-search" role="search" onClick={event => {
    if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest('a[href]');
    if (link && followOnPage(link.href)) event.preventDefault();
  }} onSubmit={(event) => {
    event.preventDefault();
    const [first, second] = results;
    if (!first) return;
    // Two equally good directions need a choice, never a default file picker.
    if (choose || conversion?.alternative || (first.score === second?.score &&
        [first, second].every(({ id }) => id === 'csv-to-excel' || id === 'excel-to-csv'))) {
      event.currentTarget.querySelector('.home-tool-results a')?.focus();
      return;
    }
    const destination = href(first.id);
    if (!followOnPage(destination)) window.location.assign(destination);
  }} onKeyDown={(event) => {
    // Candidate lists use these keys too. Some IMEs report only key code 229.
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.defaultPrevented ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'Escape' && input) {
      event.preventDefault();
      event.currentTarget.querySelector('input')?.focus();
      setInput('');
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    // Keep native link focus, Enter, Tab and context menus. Return to the
    // search box at either end without changing what the visitor typed.
    const items = [...event.currentTarget.querySelectorAll('input, .home-tool-results a, .search-suggestions a')];
    const current = items.indexOf(event.target);
    if (items.length < 2 || current < 0) return;
    event.preventDefault();
    const step = event.key === 'ArrowDown' ? 1 : -1;
    items[(current + step + items.length) % items.length].focus();
  }}>
    <label className="sr-only" htmlFor={inputId}>{searchLabel}</label>
    <div className="home-tool-search-input"><Search size={19} aria-hidden="true" />
      <input ref={inputRef} id={inputId} type="search" aria-describedby={active ? inputId + (results.length ? '-count' : '-none') : undefined} dir="auto" placeholder={searchLabel} value={input}
        aria-controls={active ? inputId + '-results' : undefined}
        aria-keyshortcuts={active ? 'ArrowDown ArrowUp' : undefined}
        onChange={(event) => setInput(event.target.value)} />
    </div>
    <div id={inputId + '-count'} role={active && results.length ? 'status' : undefined} aria-live="polite" aria-atomic="true" className="sr-only">
      {active && results.length > 0 && (locale.id === 'en' ?
        (results.length === 1 ? '1 tool found' : results.length + ' tools found') :
        t('找到 {count} 个工具', '{count} found', { count: results.length }))}
    </div>
    {active && (results.length ? <ul id={inputId + '-results'} className="home-tool-results" aria-label={searchLabel}>
      {results.map(({ id, name }) => <DirectoryLink key={id} id={'result-' + id} href={href(id)}
        hrefLang={id === 'latex-mcp' ? 'en' : undefined}
        title={id === 'office-to-pdf' && locale.id === 'en' ? officePages[conversion?.edition]?.[0] ?? name : name}
        note={resultNote(id)} />)}
    </ul> : <div id={inputId + '-results'} className="home-tool-results search-no-match">
      <div id={inputId + '-none'} role="status">{noMatches()}</div>{suggestions()}
    </div>)}
    {!active && inputRef && suggestions()}
  </form>;
}

function PdfDirectory({ locale, copy, pdfActions }) {
  const { t } = useLanguage();
  // Guide availability varies by language and should never set the tool order.
  const others = tools.filter(([id, page]) => page.group === 'pdf' && !popularPdfTools.includes(id));
  const rest = others.filter(([id]) => !morePdfTools.includes(id));
  const featured = rest.filter(([id]) => copy.directory.featured?.[id]);
  const remaining = rest.filter(([id]) => !copy.directory.featured?.[id]);
  const link = (id) => <DirectoryLink key={id} id={'home-' + id} href={toolHref(id, locale.id)}
    title={<bdi>{pdfTaskLabel(id, copy, t)}</bdi>}
    note={id === 'jpg-to-pdf' ? <bdi dir="ltr">JPG · PNG · TIFF · WebP · AVIF</bdi> : copy.directory.featured?.[id]} />;
  return <>
    <ul className="home-popular-pdf">{popularPdfTools.map(link)}</ul>
    {pdfActions}
    <details className="home-more-pdf">
      <summary>{workbenchLabels[locale.id].more} <bdi>({new Intl.NumberFormat(locale.tag).format(others.length)})</bdi></summary>
      <ul className="home-more-first">{morePdfTools.map(link)}</ul>
      {featured.length > 0 && <ul className="home-featured-tools">{featured.map(([id]) => link(id))}</ul>}
      <ul>{remaining.map(([id]) => link(id))}</ul>
    </details>
  </>;
}

export function ToolDirectory({ locale, copy, pdfActions }) {
  const { t } = useLanguage();
  const choices = new Intl.ListFormat(locale.tag, { type: 'disjunction' });
  const directory = useRef(null);
  useEffect(() => {
    const nav = directory.current;
    const document = nav.ownerDocument;
    const id = document.defaultView.location.hash.slice(1);
    if (!isDirectoryAnchor(id)) return;
    const anchor = document.getElementById(id);
    if (nav.contains(anchor)) anchor.scrollIntoView({ block: 'start' });
  }, [locale.id]);
  return <nav className="tool-directory" aria-labelledby={directoryHeadingId} ref={directory}>
    <h2 id={directoryHeadingId}>{copy.directory.label}</h2>
    <ul className="tool-directory-index">{toolGroups.map(([group]) =>
      <li key={group}><a href={'#' + toolGroupHeadingId(group)}>{copy.groups[group]}</a></li>)}</ul>
    <div className="tool-directory-groups">{toolGroups.map(([group]) => {
      const Icon = groupIcons[group];
      const heading = toolGroupHeadingId(group);
      const title = <h3 id={heading}><Icon size={18} aria-hidden="true" />{copy.groups[group]}</h3>;
      if (group === 'pdf') return <section className="tool-group" key={group} aria-labelledby={heading}>
        {title}
        <PdfDirectory locale={locale} copy={copy} pdfActions={pdfActions} />
      </section>;
      const converters = group === 'converters';
      const featured = Object.entries(copy.directory.featured ?? {}).filter(([id]) => toolPages[id].group === group);
      const remaining = tools.filter(([id, page]) => (!converters || !converterPairs.includes(id)) &&
        (page.alsoIn === group || (page.group === group && !copy.directory.featured?.[id])));
      return <section className="tool-group" key={group} aria-labelledby={heading}>
        {title}
        {group === 'latex' && <p className="home-review-note">{t(...latexReviewGuide)}</p>}
        {converters && <ul className="converter-source-links">{Object.keys(converterStarts).map((source) =>
          <li key={source}><a href={'#' + converterAnchor(source)}><bdi dir="ltr">{sourceConversions[source]}</bdi><ArrowDown size={14} aria-hidden="true" /></a></li>,
        )}</ul>}
        {converters && <ul className="converter-pairs">
          {converterPairs.map((id) => <DirectoryLink key={id} id={id} href={toolHref(id, locale.id)}
            title={id === 'jpg-to-pdf' ? t(...photoPdfTitle) : copy.tools[id][0]} note={copy.tools[id][1]} />)}
        </ul>}
        {featured.length > 0 && <ul className="home-featured-tools">
          {featured.map(([id, note]) => <DirectoryLink key={id} id={'home-' + id} href={toolHref(id, locale.id)}
            title={copy.tools[id][0]} note={note} />)}
        </ul>}
        {remaining.length > 0 && <ul>
          {remaining.map(([id, page]) => {
            const [title, description] = copy.tools[id];
            const note = !converters ? null : page.input === 'diagram' ?
              t('打开绘图文件（如 {examples}）或本机图稿，从「{action}」选择 {formats}。',
                'Open a drawing file such as {examples} or a saved local drawing. Choose {formats} from {action}.', {
                  examples: choices.format(['Visio (.vsdx)', 'draw.io (.drawio)', 'XMind (.xmind)', 'SVG (.svg)', 'Mermaid (.mmd, .mermaid)', 'GraphML (.graphml, .graphmlz)', 'DXF (.dxf, 2D)']),
                  action: t('导出', 'Export'),
                  formats: choices.format(['SVG', 'PNG', 'PDF', 'PowerPoint (PPTX)']),
                }) + ' ' + copy.site.privacy : exportStep(page, locale, t) ?? description;
            const anchorId = converters && converterStarts[page.group] === id ? converterAnchor(page.group) : undefined;
            const outputs = page.input === 'diagram' ? ['SVG', 'PNG', 'PDF', 'PPTX'] : page.exportFormats;
            const linkTitle = converters && outputs
              ? <>{page.input === 'diagram' ? t('绘图工作台', 'Diagram Studio') : title} · {t('导出', 'Export')} <bdi dir="ltr">{outputs.join(' / ')}</bdi></>
              : title;
            return <DirectoryLink key={id} id={id} href={toolHref(id, locale.id)} title={linkTitle} note={note} anchorId={anchorId} />;
          })}
        </ul>}
      </section>;
    })}</div>
  </nav>;
}

const guideCodePatterns = {
  'latex-pdf-appendix': /(\\usepackage\{pdfpages\}|\\includepdf\[pages=\{2,1\}\]\{appendix\.pdf\}|\\end\{document\}|appendix\.pdf|2,1|pdfLaTeX|\.tex)/u,
  'extract-pdf-pages': /(7, 2, 1|๗, ๒, ๑)/u,
  'json-diff': /(\[1,2\]|\[2,1\])/u,
};

function toolInstruction(id, step, t, index) {
  if (id === 'ocr-pdf') {
    return fillMessage(step, {
      recognize: t('识别扫描文字', 'Recognize scanned text'),
      download: t('下载可搜索 PDF', 'Download searchable PDF'),
    });
  }
  if (id === 'latex-citations') {
    return fillMessage(step, {
      add: t('添加到项目', 'Add to project'),
      link: t('登记、插入并编译', 'Link, insert and compile'),
    });
  }
  if (id === 'latex-zip-to-pdf') {
    return fillMessage(step, {
      log: t('查看原始日志', 'Raw log'),
      diagnostics: t('英文诊断', 'English diagnostics'),
    });
  }
  if (id === 'edit-pdf-text' || id === 'batch-replace-pdf-text') {
    return fillMessage(step, {
      find: t('查找原有文字', 'Find original text'),
      text: t('替换后的文字', 'Replacement text'),
      replace: t('替换这一处', 'Replace this match'),
      confirm: t('确认替换', 'Confirm replacement'),
      with: t('替换为', 'Replace with'),
      matches: t('查找匹配', 'Find matches'),
      preview: t('预览所选替换', 'Preview selected replacements'),
      apply: t('应用所选替换', 'Apply selected replacements'),
      download: t('下载 PDF', 'Download PDF'),
    });
  }
  if (id === 'compare-pdf') {
    return fillMessage(step, {
      revised: t('修订版本', 'Revised'),
      swap: t('交换版本', 'Swap versions'),
      compare: t('开始对比', 'Compare versions'),
      report: t('导出报告', 'Export report'),
      download: t('下载报告 PDF', 'Download report PDF'),
    });
  }
  if (id === 'merge-pdf') {
    if (index === 0) return <>
      <strong><bdi>{toolFileLabel(toolPages[id], t)}</bdi> › <bdi>{t('添加文件', 'Add files')}</bdi></strong><br />
      {step}
    </>;
    return fillMessage(step, {
      review: t('预览合并结果', 'Review combined PDF'),
      download: t('下载合并后的 PDF', 'Download combined PDF'),
    });
  }
  if (id === 'latex-pdf-appendix') {
    step = fillMessage(step, {
      settings: t('编译设置', 'Compiler settings'),
      add: t('添加文件', 'Add files'),
      pages: t('页码', 'Pages'),
      append: t('作为 PDF 附录插入', 'Insert as PDF appendix'),
      compile: t('编译', 'Compile'),
      pdf: t('下载 PDF', 'Download PDF'),
      source: t('下载源码 ZIP', 'Download source ZIP'),
    });
  }
  const pattern = guideCodePatterns[id];
  const codeStyle = id === 'extract-pdf-pages' || id === 'json-diff' ? { whiteSpace: 'nowrap' } : undefined;
  return pattern ? step.split(pattern).map((part, index) =>
    index % 2 ? <bdi dir="ltr" key={index}><code style={codeStyle}>{part}</code></bdi> : part) : step;
}

function JsonlColumnExportStep({ example }) {
  const { t } = useLanguage();
  const step = t(...jsonlColumnExportStep, {
    columns: t('列路径 · 每行一列，留空自动选择', 'Columns · One field per line, or leave empty'),
  });
  return <li>{step.split(/(\{(?:field|location|pointer)\})/u).map((part, index) =>
    index % 2 ? <bdi dir="ltr" key={index}><code>{example[part.slice(1, -1)]}</code></bdi> : part)}</li>;
}

function ToolGuideSection({ id, className, title, children }) {
  const heading = useRef(null);
  useEffect(() => {
    const element = heading.current;
    if (element.ownerDocument.defaultView.location.hash === '#' + id) {
      element.scrollIntoView({ block: 'start' });
    }
  }, [id]);
  return <section className={'tool-guide-section ' + className} aria-labelledby={id}>
    <h3 id={id} ref={heading}>{title}</h3>
    {children}
  </section>;
}

function WorksheetCsvExample() {
  const { t } = useLanguage();
  return <ToolGuideSection id="csv-cell-values" className="tool-value-example"
    title={t('样例', 'Example') + ' · ' + t('单元格值', 'Cell values')}>
    <table>
      <caption><bdi dir="ltr">CSV · UTF-8</bdi></caption>
      <thead><tr>
        <th scope="col">{t('原始值', 'Raw values')}</th>
        <th scope="col">{t('显示值', 'Displayed values')}</th>
      </tr></thead>
      <tbody>{[['17', '00017'], ['46350', '24/11/2026']].map(([raw, shown]) =>
        <tr key={raw}><td><bdi dir="ltr">{raw}</bdi></td><td><bdi dir="ltr">{shown}</bdi></td></tr>)}</tbody>
    </table>
  </ToolGuideSection>;
}

const places = ['{"id":1,"city":"York"}', '{"id":2,"city":"Bath",}', '{"id":3,"city":"Cardiff"}'];
const lineExample = {
  id: 'places', mode: 'lines',
  create: () => new File([places.join('\n') + '\n'], 'places.ndjson', { type: 'application/x-ndjson' }),
};

function JsonlRepairExample({ controls, page }) {
  const { t, formatNumber } = useLanguage();
  return <figure className="tool-jsonl-repair">
    <figcaption><bdi dir="ltr">places.ndjson</bdi><span>{t('第 {count} 条记录', 'Record {count}', { count: formatNumber(2) })} · {t('格式有误', 'Invalid format')}</span></figcaption>
    <ol dir="ltr">{places.map((line, index) => <li key={line}><code>
      {index === 1 ? <>{line.slice(0, -2)}<mark>,</mark>{'}'}</> : line}
    </code></li>)}</ol>
    <button type="button" className="button" disabled={!controls} onClick={(event) => controls.openExample(lineExample, page, event.currentTarget)}>
      {t('试用样例', 'Try an example')} · <bdi dir="ltr">places.ndjson</bdi>
    </button>
  </figure>;
}

function JsonlExportPreview({ example }) {
  const { t } = useLanguage();
  const { days, field, pointer, rows } = example;
  return <ToolGuideSection id={jsonlExampleSectionId} className="tool-jsonl-example"
    title={t('样例', 'Example') + ' · ' + t('周末路线', 'Weekend plans')}>
    <p>{t('筛选', 'Filter')} · <bdi dir="ltr"><code>{days} = 1</code></bdi></p>
    <table>
      <caption>{t('当前筛选结果', 'Current results')} · <bdi dir="ltr">CSV / XLSX</bdi></caption>
      <thead><tr>{[field, pointer].map((name) =>
        <th scope="col" key={name}><bdi dir="ltr"><code>{name}</code></bdi></th>)}</tr></thead>
      <tbody>{rows.map(([city, amount]) =>
        <tr key={city}><td><bdi dir="ltr">{city}</bdi></td><td>{amount}</td></tr>)}</tbody>
    </table>
  </ToolGuideSection>;
}

function SplitBookmarkGuide() {
  const { t } = useLanguage();
  const mode = t('按顶层书签', 'By top-level bookmarks');
  const opening = t('前置页', 'Opening pages');
  return <ToolGuideSection id={splitBookmarkSectionId} className="tool-bookmark-split" title={mode}>
    <p>{t('打开 PDF 后，选择「{mode}」。顶层书签确定分章位置，子书签标记的页面保留在各自章节中。首章之前的页面单独打包为 ZIP 内的「{opening}」PDF。',
      'Open the PDF and choose {mode}. Top-level bookmarks set the chapter boundaries, so sections marked by child bookmarks stay with their chapters. Any pages before the first chapter go into a separate {opening} PDF in the ZIP.', { mode, opening })}</p>
    <p>{t('需要一个指向首页之后的顶层书签才能拆分。', 'A top-level bookmark after the first page is needed to split here.')}</p>
  </ToolGuideSection>;
}

function WorksheetRangePdfGuide({ title, chooseWorksheet }) {
  const { t, formatNumber } = useLanguage();
  return <ToolGuideSection id={excelRangePdfSectionId} className="tool-excel-pdf-range" title={title}>
    {chooseWorksheet && <p>{t('选择要导出的工作表。', 'Choose the worksheet.')}</p>}
    <p>{t('在「{export}」中选择 PDF 和「{range}」。在「{address}」中输入范围，例如 {example}，再选择「{download}」。也可以选择「{view}」或「{sheet}」。',
      'In {export}, select PDF and {range}. Enter a range such as {example} in {address}, then choose {download}. You can also select {view} or {sheet}.', {
        export: t('导出表格', 'Export table'),
        range: t('指定单元格范围', 'Cell range'),
        address: t('范围地址', 'Range address'),
        example: 'B2:C3',
        download: t('下载导出文件', 'Download export'),
        view: t('当前视图', 'Current view'),
        sheet: t('完整工作表', 'Entire sheet'),
      })}</p>
    <p>{t('最多 {rows} 行、{columns} 列、{cells} 个单元格。宽表格会跨页排版。', 'Up to {rows} rows, {columns} columns, and {cells} cells. Wide tables continue on more pages.', {
      rows: formatNumber(worksheetPdfLimits.rows), columns: formatNumber(worksheetPdfLimits.columns), cells: formatNumber(worksheetPdfLimits.cells),
    })}</p>
  </ToolGuideSection>;
}

const choosePdfs = ['选择多份 PDF', 'Choose PDFs'];
const pickerLabels = {
  pdf: ['选择 PDF', 'Choose PDF'],
  archive: ['选择 PDF', 'Choose PDF'],
  office: ['选择文件', 'Choose a file'],
  yaml: ['选择文件', 'Choose a file'],
  photos: ['添加照片', 'Add photos'],
  merge: ['选择要合并的文件', 'Choose files to merge'],
  'form-responses': ['选择响应文件', 'Choose response files'],
  json: ['选择 JSON 文件', 'Choose JSON file'],
  lines: ['选择 JSONL/NDJSON 文件', 'Choose JSONL/NDJSON file'],
  excel: ['选择 Excel 文件', 'Choose Excel file'],
  csv: ['选择 CSV 或 TSV 文件', 'Choose CSV or TSV file'],
  image: ['选择图片', 'Choose image'],
  'batch-compress': choosePdfs,
  'batch-numbering': choosePdfs,
};

export function comparisonFileHint(t) {
  return t('可选择或拖入一到两份 PDF。', 'Choose one or two PDFs, or drop them here.');
}

export function toolFileLabel(page, t) {
  if (latexToolFiles[page.input]) return t('选择文件', 'Choose a file');
  return t(...pickerLabels[page.input]);
}

export function toolPasteLabel(page, t) {
  return page?.input === 'json' ? t('粘贴 JSON', 'Paste JSON') :
    page?.input === 'lines' ? t('粘贴 JSONL/NDJSON', 'Paste JSONL/NDJSON') : null;
}

// Use the same localized widths and wrapping before the file controls become interactive.
function ReservedAction({ icon: Icon, variant = '', className = '', children }) {
  return <span className={'button ' + variant + ' ' + className}>{Icon && <span className="reserved-icon" />}{children}</span>;
}

export function ToolWalkthrough({ id, locale, content }) {
  const { heading, steps, example, result } = content;
  return <section className="tool-walkthrough" id="tool-walkthrough" data-tool={id} data-language={locale.id}>
    <h3>{heading}</h3>
    {example && <pre dir="ltr"><code>{example}</code></pre>}
    <ol>{steps.map(step => <li key={step}>{step}</li>)}</ol>
    <p>{result}</p>
  </section>;
}

// Only load an additional translation if someone switches language without leaving the page.
function TranslatedWalkthrough({ id, locale }) {
  const [translations, setTranslations] = useState(null);
  useEffect(() => {
    let current = true;
    const load = id === 'pdf-editor' ? import('./guides/pdf-start.js') : import('./guides/diagram-start.js');
    load.then(module => {
      if (current) setTranslations(module.default);
    }).catch(() => { /* The basic instructions and file controls remain available offline. */ });
    return () => { current = false; };
  }, [id]);
  return translations && <ToolWalkthrough id={id} locale={locale} content={translations[locale.id]} />;
}

// The article is part of the static page. Keep the original node when React mounts,
// including open questions and text selected before the app finished loading.
const initialArticle = typeof document !== 'undefined' && document.querySelector('#root .tool-landing > div > #tool-guide, #root .tool-instructions > div > #tool-walkthrough');
function PageGuide({ id, locale, article, controls, page }) {
  const node = initialArticle && locale.id === initialArticle.dataset.language && (initialArticle.dataset.guide ?? initialArticle.dataset.tool) === id && initialArticle;
  const mount = useRef(null);
  React.useLayoutEffect(() => {
    if (!node || !mount.current) return;
    mount.current.replaceChildren(node);
    if (location.hash === '#example') node.querySelector('#example')?.scrollIntoView({ block: 'start' });
  }, [node]);

  if (!article && !node && (id === 'pdf-editor' || id === 'diagram-editor')) {
    return <TranslatedWalkthrough key={id} id={id} locale={locale} />;
  }
  const sample = node && node.querySelector('[data-open-example]');
  return (article || node) ? <>
    <div ref={mount}>{article}</div>
    {sample && controls && createPortal(<Button onClick={event => controls.openExample({
      id: 'leading-zeros', mode: 'workbook',
      create: () => new File([node.querySelector('#example pre code').textContent + '\n'],
        'leading-zeros.csv', { type: 'text/csv' }),
    }, page, event.currentTarget)}>Open this example</Button>, sample)}
  </> : null;
}

function FileActions({ page, controls }) {
  const { t } = useLanguage();
  const Action = controls ? Button : ReservedAction;
  const sample = page.action === 'workbook-export-csv' ? excelCsvExample :
    page.sample && samples.find(({ id }) => id === page.sample);
  const paste = toolPasteLabel(page, t);
  return <div className="tool-page-actions">
    <Action ref={controls?.picker} icon={ArrowUpFromLine} variant="primary" onClick={controls?.openPicker}>
      {page.action === 'export-text' ? t('导出全文', 'Export PDF text') : toolFileLabel(page, t)}
    </Action>
    {paste && (controls?.formatter || <Action icon={ClipboardPaste} onClick={controls?.openPaste}>{paste}</Action>)}
    {sample && <Action onClick={(event) => controls.openExample(sample, page, event.currentTarget)}>
      {t('试用样例', 'Try an example')}
    </Action>}
    <p className="file-drop-hint">{page.action === 'compare' ? comparisonFileHint(t) :
      t('也可把文件拖到页面上。', 'You can also drop files on this page.')}</p>
  </div>;
}

function PendingTool({ page, copy }) {
  const { t } = useLanguage();
  return <>
    <noscript><p className="tool-script-note">{copy.site.script}</p></noscript>
    <div className="tool-starting" aria-busy="true" data-nosnippet="" style={{ display: 'none' }}>
      <div aria-hidden="true" inert>
        {page.input === 'magnet' ? <div className="magnet-parser">
          <label>{t('磁力链接', 'Magnet link')}<textarea rows={3} disabled /></label>
          <ReservedAction>{t('解析链接', 'Parse link')}</ReservedAction>
        </div> : <FileActions page={page} />}
      </div>
      <span role="status" data-message={t('正在加载…', 'Loading…')} />
    </div>
  </>;
}

function PdfSearchGuide({ locale, copy }) {
  const { t } = useLanguage();
  const names = ocrLanguageNames(t, locale.tag);
  const options = new Intl.ListFormat(locale.tag, { type: 'disjunction' });
  return <div className="pdf-search-guide">
    <dl>
      <div><dt>{t('搜索 PDF 文字', 'Find PDF text')}</dt><dd><kbd dir="ltr">Ctrl+F</kbd> <kbd dir="ltr">⌘F</kbd></dd></div>
      <div><dt>{t('下一处匹配', 'Next match')}</dt><dd><kbd dir="ltr">F3</kbd></dd></div>
      <div><dt>{t('上一处匹配', 'Previous match')}</dt><dd><kbd dir="ltr">Shift+F3</kbd></dd></div>
    </dl>
    <p><a href={toolHref('ocr-pdf', locale.id)}>{copy.tools['ocr-pdf'][0]}</a>
    </p>
    <details>
      <summary>{t('识别语言', 'Recognition language')}</summary>
      {options.format(ocrLanguages.map(code => names[code]))}
    </details>
  </div>;
}

function BatchCompressionLimits() {
  const { t, formatNumber, locale } = useLanguage();
  const { maxFiles, maxFileBytes, maxBatchBytes } = batchCompressionLimits;
  return <>{' '}{t('最多 {count} 份，每份 {each}，合计 {total}。',
    'Up to {count} files, {each} each, {total} total.', {
      count: formatNumber(maxFiles), each: sizeLabel(maxFileBytes, locale, { exact: true }), total: sizeLabel(maxBatchBytes, locale, { exact: true }),
    })}</>;
}

function CompressionLimitHint() {
  const { t, locale } = useLanguage();
  const [limit, setLimit] = useState(null);
  useEffect(() => {
    function refresh() { setLimit(compressionLimitFromLocation(window.location, locale)); }
    refresh();
    window.addEventListener('hashchange', refresh);
    return () => window.removeEventListener('hashchange', refresh);
  }, [locale]);
  if (!limit) return null;
  return <span className="tool-compression-limit">
    {t('文件大小上限（可选）', 'Maximum file size (optional)')}{' '}
    <strong><bdi dir="ltr">{limit.input} {limit.unit}</bdi></strong>
  </span>;
}

function WordExportExample() {
  const { t, formatNumber } = useLanguage();
  return <div className="tool-intro-sample" aria-hidden="true">
    <div className="word-example-source">
      <div className="word-example-sheet">
        <bdi dir="ltr">PDF</bdi>
        <i /><i /><i />
        <bdi dir="ltr">{formatNumber(1)}–{formatNumber(2)}</bdi>
      </div>
      <span>{t('转换页码', 'Pages to convert')}</span>
    </div>
    <ArrowRight className="word-example-arrow" size={22} />
    <div className="word-example-output">
      <div className="word-example-sheet">
        <bdi dir="ltr">DOCX</bdi>
        <i /><i /><i /><i />
      </div>
      <span>{t('Word 内容预览', 'Word content preview')}</span>
    </div>
  </div>;
}

export function ToolLanding({ id, locale, copy, actions, controls, latexWorkbench, article }) {
  const { t } = useLanguage();
  const page = toolPages[id];
  const Icon = groupIcons[page.group];
  const [title, description, ...steps] = copy.tools[id];
  const hash = useLocationHash();
  const action = id === 'pdf-editor' && pdfEntryAction(hash);
  const pdfTextExport = id === 'pdf-viewer' && t(...pdfTextExportStep, {
    tools: t('PDF 工具', 'PDF tools'),
    export: t('导出全文', 'Export PDF text'),
    ocr: copy.tools['ocr-pdf'][0],
    related: copy.site.related,
  });
  const pdfGuideTitle = id === 'excel-viewer' || id === 'csv-viewer'
    ? t('将单元格范围导出为 PDF', 'Export a cell range as PDF') : null;
  const exportGuide = exportStep(page, locale, t, pdfGuideTitle);
  const example = id === 'jsonl-viewer' && weekendExportExample(locale.base);
  const templates = page.input === 'latex-templates';
  const converter = ['office', 'archive', 'yaml'].includes(page.input);
  const inlineGuide = id === 'pdf-editor' || id === 'diagram-editor';
  const guide = <PageGuide id={id} locale={locale} article={article} controls={controls} page={page} />;
  return <article className="tool-landing">
    <div className="tool-breadcrumbs">
      <a className="tool-back" href={toolHref(null, locale.id) + '#' + directoryHeadingId}><ArrowLeft size={16} aria-hidden="true" />
        {copy.directory.label}</a>
      {(page.group === 'converters' || page.alsoIn === 'converters') &&
        <a className="tool-converters-back" href={toolHref(null, locale.id) + '#' + toolGroupHeadingId('converters')}>
          <ChevronRight size={16} aria-hidden="true" />{copy.groups.converters}
        </a>}
    </div>
    <div className={converter ? 'tool-intro tool-converter-panel' : 'tool-intro'}>
      <div className="tool-intro-copy">
        {action && <a href={toolHref(id, locale.id)}>{title}</a>}
        <h1>{action ? pdfToolLabel(action, t) : title}</h1>
        <p>{action === 'marks' ? t('自动识别明确标为水印的页面内容或图层。直接烧入扫描图的痕迹可用框选清除或扫描增强。',
          'Find explicitly marked watermark content or layers. For a mark printed into a scan, use region removal or scan enhancement.') : description}</p>
        {page.group === 'latex' ? <div className="tool-page-actions">
          {controls && <Button ref={controls.picker} icon={ArrowUpFromLine} variant="primary" onClick={controls.openPicker}>
            <span>{toolFileLabel(page, t)} <bdi dir="ltr">({latexToolFiles[page.input].accept.replaceAll(',', ', ')})</bdi></span>
          </Button>}
          <a className={controls ? 'button' : 'button primary'} href={latexWorkbenchHref(locale.id, page.workbenchView, latexWorkbench)}
            rel={page.workbenchView ? 'nofollow' : undefined}>
            {templates ? t('浏览 LaTeX 模板', 'Browse LaTeX templates') : t('打开 LaTeX 工作台', 'Open LaTeX workbench')}
            <ArrowRight size={16} aria-hidden="true" />
          </a>
          {controls && <p className="file-drop-hint">{t('也可把文件拖到页面上。', 'You can also drop files on this page.')}</p>}
        </div> : page.input === 'diagram' ? <div className="tool-page-actions">
          <a className="button primary" href={toolHref(id, locale.id) + '?tool=diagram&view=projects'} rel="nofollow">
            {t('绘图工作台', 'Diagram Studio')}<ArrowRight size={16} aria-hidden="true" />
          </a>
        </div> : actions ?? (controls ? <FileActions page={page} controls={controls} /> : <PendingTool page={page} copy={copy} />)}
        <p className="tool-local-note">
          {copy.site.privacy}
          {id === 'compress-pdf' && <CompressionLimitHint />}
          {id === 'batch-compress-pdf' && <BatchCompressionLimits />}
          {(id === 'compress-pdf' || id === 'batch-compress-pdf') && <CompressionPhoneTip />}
        </p>
      </div>
      {converter ? null : id === 'pdf-to-word' ? <WordExportExample /> : example ? <JsonlRepairExample controls={controls} page={page} /> :
        <div className="tool-intro-icon" aria-hidden="true"><Icon size={54} strokeWidth={1.25} /></div>}
    </div>
    <div className="tool-details">
      <section className="tool-instructions" aria-labelledby="tool-instructions-title">
        <h2 id="tool-instructions-title">{copy.site.instructions}</h2>
        <ol>
          {steps.map((step, index) => <li key={step}>{toolInstruction(id, step, t, index)}</li>)}
          {pdfTextExport && <li>{pdfTextExport}</li>}
          {exportGuide && <li>{exportGuide}</li>}
          {example && <JsonlColumnExportStep example={example} />}
        </ol>
        {id === 'protect-pdf' && <a href={toolHref('unlock-pdf', locale.id)}>{copy.tools['unlock-pdf'][0]} →</a>}
        {inlineGuide && guide}
        {id === 'search-pdf' && <PdfSearchGuide locale={locale} copy={copy} />}
        {example && <JsonlExportPreview example={example} />}
        {id === 'excel-to-csv' && <WorksheetCsvExample />}
        {id === 'split-pdf' && <SplitBookmarkGuide />}
        {pdfGuideTitle && <WorksheetRangePdfGuide title={pdfGuideTitle} chooseWorksheet={id === 'excel-viewer'} />}
      </section>
      {page.related.length > 0 && <nav className="tool-related" aria-labelledby="tool-related-title">
        <h2 id="tool-related-title">{copy.site.related}</h2>
        <ul>{page.related.map((related) => {
          const fragment = page.relatedFragments?.[related];
          const label = id === 'image-converter' && related === 'diagram-editor'
            ? <><bdi dir="ltr">SVG</bdi> · {t('绘图工作台', 'Diagram Studio')}</>
            : copy.tools[related][0];
          const summaryId = id === 'excel-viewer' || id === 'json-viewer' ? 'related-' + related : undefined;
          return <li key={related}><a href={toolHref(related, locale.id) + (fragment ? '#' + fragment : '')}
            aria-describedby={summaryId}>
            <span>{label}{summaryId &&
              <small id={summaryId} aria-hidden="true" className="tool-related-summary">{copy.tools[related][1]}</small>}</span>
            <ArrowRight size={14} aria-hidden="true" />
          </a></li>;
        })}</ul>
      </nav>}
    </div>
    {!inlineGuide && guide}
  </article>;
}

export function StaticToolEntry({ id, locale, copy, accountEnabled, latexWorkbench, staticAccountPath, article }) {
  const notice = <noscript><p className="tool-script-note"><ArrowDownToLine size={16} aria-hidden="true" />
    {copy.site.script}</p></noscript>;
  const recovery = <a rel="nofollow" href={'./site-recovery.html?lang=' + locale.id}>{copy.messages?.['Open site recovery'] ??
    (locale.base === 'zh' ? '打开站点恢复' : 'Open site recovery')}</a>;
  return <LanguageProvider language={locale.base} locale={locale.tag} direction={locale.dir} messages={copy.messages}>
    <div className={'shell reader-shell static-tool-shell public-discovery ' + (id ? 'public-tool' : 'public-home')}>
      <WorkspaceHeader discovery locale={locale} toolId={id} copy={copy} accountEnabled={accountEnabled} latexWorkbench={latexWorkbench}
        staticEntry staticAccountPath={staticAccountPath} />
      <div className="tool-script-note" hidden data-translation-error role="alert">
        <span data-message={copy.site.loadError} /><button className="button" type="button" data-message={copy.site.retry} />
      </div>
      <main className="workspace">
        <div className="discovery-scroll">
          {id ? <>
            <ToolLanding id={id} locale={locale} copy={copy} latexWorkbench={latexWorkbench} article={article} />
            {(toolPages[id].group === 'latex' || toolPages[id].input === 'diagram') && notice}
          </> : <>
            <HomeHero copy={copy} search={<PendingHome />} latexWorkbench={latexWorkbench} />
            <ToolDirectory locale={locale} copy={copy} pdfActions={<div className="home-pdf-space" data-nosnippet=""
              aria-hidden="true" inert style={{ display: 'none' }}><HomePdfActions /></div>} />
            {notice}
          </>}
          {recovery}
        </div>
      </main>
    </div>
  </LanguageProvider>;
}
