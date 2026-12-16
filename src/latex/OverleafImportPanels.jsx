import { useRef, useState } from 'react';
import { FileArchive } from 'lucide-react';
import { downloadBlob } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog } from '../shared/ui.jsx';
import { engineNames } from './project.js';
import './overleaf-import.css';

const introKey = 'strata.latex.overleaf-intro.v1';

export function shouldShowOverleafIntro() {
  try { return localStorage.getItem(introKey) !== 'dismissed'; }
  catch { return true; }
}

export function OverleafUploadDialog({ choose, importFile, dismiss }) {
  const { t } = useLanguage();
  const [failure, setFailure] = useState(false);
  const chooseControl = useRef(null);
  return <Dialog title={t('从 Overleaf 导入', 'Import from Overleaf')} className="latex-overleaf-upload" dismiss={dismiss}
    initialFocus={chooseControl} onDragOver={event => {
      if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.stopPropagation(); }
    }} onDrop={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.stopPropagation();
      const [file, extra] = event.dataTransfer.files;
      if (file && !extra && /\.zip$/iu.test(file.name)) void importFile(file);
      else setFailure(true);
    }}>
    <p>{t('在 Overleaf 中打开项目，选择菜单 → 下载 → 源文件。', 'In Overleaf, open your project and choose Menu → Download → Source.')}</p>
    <p>{t('源码 ZIP 不包含 Overleaf 的批注或版本历史。', 'The source ZIP does not include Overleaf comments or version history.')}</p>
    <div className="latex-overleaf-drop">
      <p>{t('将一个源码 ZIP 拖到这里。', 'Drop one source ZIP here.')}</p>
      <Button ref={chooseControl} icon={FileArchive} variant="primary" onClick={choose}>
        {t('选择 Overleaf ZIP', 'Choose Overleaf ZIP')}
      </Button>
    </div>
    {failure && <p className="error-text" role="alert">{t('请选择一个 ZIP 文件。', 'Choose one ZIP file.')}</p>}
  </Dialog>;
}

function sizeLabel(bytes, formatNumber, t) {
  return bytes >= 1024 * 1024
    ? t('{size} MiB', '{size} MiB', { size: formatNumber(Math.round(bytes / 1024 / 1024 * 10) / 10) })
    : t('{size} KiB', '{size} KiB', { size: formatNumber(Math.ceil(bytes / 1024)) });
}

const packageGroups = [
  { states: ['included', 'bundled'], label: ['已提供的宏包和文档类', 'Included packages and document classes'] },
  { states: ['download'], label: ['编译时下载的宏包和文档类', 'Packages and document classes downloaded on compile'] },
  { states: ['unverified', 'unsupported'], label: ['需核对的宏包和文档类', 'Packages and document classes to check'] },
];

function packageStatus(state, t) {
  if (state === 'included') return t('ZIP 中的文件', 'Included in the ZIP');
  if (state === 'bundled') return t('浏览器 TeX 发行包提供', 'Included in the browser TeX distribution');
  if (state === 'download') return t('首次使用时下载', 'Downloads on first use');
  if (state === 'unsupported') return t('浏览器中不支持', 'Unsupported in the browser');
  return t('尚未核实此编译器的可用性', 'Availability for this compiler is unverified');
}

function issueText(issue, t) {
  switch (issue.kind) {
    case 'minted': return t('minted 需要浏览器中不可用的 shell-escape。可以改用 listings。', 'minted requires shell-escape, which the browser cannot run. Use listings instead.');
    case 'shell-escape': return t('浏览器编译器不会运行外部命令。', 'The browser compiler cannot run external commands.');
    case 'latexmkrc-unread': return t('无法可靠解读 latexmkrc。请核对主文档和编译器。', 'The latexmkrc settings could not be read reliably. Check the main document and compiler.');
    case 'latexmkrc-ambiguous': return t('找到两个 latexmkrc 文件。请核对主文档和编译器。', 'Two latexmkrc files were found. Check the main document and compiler.');
    case 'latexmkrc-engine': return t('浏览器未提供 latexmkrc 选择的编译方式。', 'The browser does not provide the compile mode selected by latexmkrc.');
    case 'latexmkrc-main': return t('ZIP 中没有 latexmkrc 指定的主文档。', 'The main document named in latexmkrc is missing from the ZIP.');
    case 'latexmkrc-command': return t('浏览器不会运行 latexmkrc 中自定义的编译命令。', 'The browser cannot run the custom compiler command in latexmkrc.');
    case 'external-bibliography': return t('请把外部参考文献库保存为项目中的 .bib 文件。', 'Save the external bibliography as a .bib file in the project.');
    case 'bibliography-file': return t('找不到本地参考文献文件 {item}。', 'The local bibliography file {item} is missing.', { item: issue.detail });
    case 'biber-engine': return t('当前浏览器的 XeLaTeX 路线不会运行 Biber。请添加兼容的 .bbl，或选择可运行 Biber 的编译器。',
      'The current browser XeLaTeX route cannot run Biber. Add a compatible .bbl or choose a compiler that can run Biber.');
    case 'font-file': return t('找不到字体文件 {item}。', 'The font file {item} is missing.', { item: issue.detail });
    case 'font-outside-project': return t('浏览器编译无法打开项目外的字体文件 {item}。请把字体文件加入项目。',
      'The browser compiler cannot open the font file {item} outside the project. Add the font file to the project.', { item: issue.detail });
    case 'font-name': return t('字体 {item} 尚未确认。浏览器不能读取系统字体，请附上字体文件或改用 TeX 自带的字体。',
      'Font {item} is unverified. The browser cannot read fonts installed on your computer. Attach a font file or choose one supplied with TeX.', { item: issue.detail });
    default: return '';
  }
}

function bibliographyLabel(method, t) {
  if (method === 'bibtex') return 'BibTeX';
  if (method === 'biber') return 'BibLaTeX + Biber';
  if (method === 'manual') return t('文档中直接列出', 'Listed in the manuscript');
  if (method === 'unverified') return t('未确认工具', 'Tool unverified');
  return t('未发现参考文献命令', 'No bibliography commands found');
}

export function engineEvidenceLabel(report, t) {
  if (report.engineBasis === 'latexmkrc') {
    const { path, line } = report.engineEvidence;
    return t('来自 {path} 第 {line} 行。', 'From {path}, line {line}.', { path, line });
  }
  if (report.engineBasis === 'directive') return t('来自源码中的编译器声明。', 'From a compiler directive in the source.');
  if (report.engineBasis === 'source') return t('根据源码中使用的功能建议。', 'Suggested from features found in the source.');
  if (report.engineBasis === 'saved') return t('来自 ZIP 中保存的设置。', 'From the settings saved in the ZIP.');
  if (report.engineBasis === 'selected') return t('已手动选择。', 'Selected manually.');
  if (report.engineBasis === 'default') return t('未发现指定编译器的设置，已建议 pdfLaTeX。', 'No compiler setting was found. pdfLaTeX is suggested.');
  return t('选择主文档后会推荐编译器。', 'Choose the main document to see a suggested compiler.');
}

function downloadBytes(items) {
  const archives = new Map();
  for (const item of items) {
    if (item.bytes) archives.set(item.archive, item.bytes);
    for (const resource of item.requiredArchives ?? []) archives.set(resource.archive, resource.bytes);
  }
  return [...archives.values()].reduce((total, bytes) => total + bytes, 0);
}

export function downloadOverleafReport(title, report, t, formatNumber, format = 'text') {
  const name = title.replace(/[\\/:*?"<>|\u0000-\u001f]/gu, '-').trim() || 'LaTeX';
  if (format === 'json') {
    const payload = { schemaVersion: 1, projectTitle: title, ...report, estimatedDownloadBytes: downloadBytes(report.packages) };
    downloadBlob(new Blob([JSON.stringify(payload, null, 2) + '\n'], { type: 'application/json;charset=utf-8' }),
      name + '-compatibility.json');
    return;
  }
  const lines = [t('迁移兼容性报告', 'Import compatibility report'), title,
    t('主文档 · {name}', 'Main document · {name}', { name: report.main ?? '—' }),
    t('编译器 · {name}', 'Compiler · {name}', { name: engineNames[report.engine] ?? '—' }),
    engineEvidenceLabel(report, t),
    t('参考文献 · {method}', 'Bibliography · {method}', { method: bibliographyLabel(report.bibliography.method, t) }),
    ...report.bibliography.resources, ...(report.bibliography.supplied ? [report.bibliography.supplied] : []), ''];
  for (const group of packageGroups) {
    const packages = report.packages.filter(item => group.states.includes(item.state));
    if (!packages.length) continue;
    const bytes = downloadBytes(packages);
    lines.push(t(...group.label) + (bytes ? ' · ' + sizeLabel(bytes, formatNumber, t) : ''));
    for (const item of packages) {
      lines.push(item.name + ' · ' + packageStatus(item.state, t) + ' · ' + item.path + ':' + item.line);
    }
  }
  lines.push(...report.issues.map(issue => issueText(issue, t) + ' · ' + issue.path + (issue.line ? ':' + issue.line : '')));
  if (report.partial) lines.push(t('部分动态或过长的源码未能静态核实。', 'Some dynamic or long source could not be verified before compiling.'));
  downloadBlob(new Blob([lines.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' }), name + '-compatibility.txt');
}

function MintedRepairPreview({ repair, applied, toggle, saving }) {
  const { t } = useLanguage();
  const description = repair.kind === 'comment-unused'
    ? t('注释未使用的 minted 声明', 'Comment out the unused minted declaration')
    : t('改用 listings', 'Switch to listings');
  return <details className="latex-folder-inventory latex-overleaf-repair" open>
    <summary>{t('预览修复', 'Preview repair')} · {description}</summary>
    {repair.edits.map(({ path, line, before, after }) => <figure key={path + ':' + line}>
      <figcaption><bdi>{path}:{line}</bdi></figcaption>
      <pre dir="ltr"><del><code>{before}</code></del>{'\n'}<ins><code>{after}</code></ins></pre>
    </figure>)}
    {applied && <p role="status">{t('修复将保存在本机副本中。', 'The repair will be saved in the local copy.')}</p>}
    <div className="latex-inline-actions">
      <Button disabled={saving} onClick={toggle}>{applied ? t('撤销修复', 'Undo repair') : t('应用修复', 'Apply repair')}</Button>
    </div>
  </details>;
}

export function OverleafCompatibilityReport({ report, repair, applied, toggleRepair, saving }) {
  const { t, formatNumber } = useLanguage();
  if (!report.main) return null;
  return <section className="latex-overleaf-report" aria-label={t('迁移兼容性报告', 'Import compatibility report')}>
    <div className="latex-overleaf-bibliography">
      <strong>{t('参考文献', 'Bibliography')}</strong>
      <span>{bibliographyLabel(report.bibliography.method, t)}</span>
      {report.bibliography.supplied && <bdi>{report.bibliography.supplied}</bdi>}
    </div>
    {packageGroups.map(group => {
      const packages = report.packages.filter(item => group.states.includes(item.state));
      if (!packages.length) return null;
      const bytes = downloadBytes(packages);
      return <details key={group.states[0]} className="latex-folder-inventory">
        <summary>{t(...group.label)} · {formatNumber(packages.length)}{bytes ? ' · ' + sizeLabel(bytes, formatNumber, t) : ''}</summary>
        <ul>{packages.map(item => <li key={item.kind + item.name}>
          <code>{item.name}</code> · {packageStatus(item.state, t)}
          {item.bytes ? ' · ' + sizeLabel(item.bytes, formatNumber, t) : ''} · <bdi>{item.path}:{item.line}</bdi>
        </li>)}</ul>
      </details>;
    })}
    {report.issues.length > 0 && <ul className="latex-overleaf-issues">
      {report.issues.map((issue, index) => <li key={index}>{issueText(issue, t)}{' '}
        <small><bdi>{issue.path}{issue.line ? ':' + issue.line : ''}</bdi></small>
      </li>)}
    </ul>}
    {repair && <MintedRepairPreview repair={repair} applied={applied} toggle={toggleRepair} saving={saving} />}
    {report.partial && <p>{t('部分动态或过长的源码未能静态核实。', 'Some dynamic or long source could not be verified before compiling.')}</p>}
  </section>;
}

export function OverleafWelcome({ dismiss }) {
  const { t } = useLanguage();
  const start = useRef(null);
  function hideForever() {
    try { localStorage.setItem(introKey, 'dismissed'); } catch { /* This tab can still close the guide. */ }
    dismiss();
  }
  return <Dialog title={t('欢迎从 Overleaf 搬过来', 'Welcome from Overleaf')} className="latex-overleaf-upload" dismiss={dismiss} initialFocus={start}>
    <ol className="latex-help-list">
      <li>{t('按 Ctrl 或 ⌘ + Enter 编译。', 'Press Ctrl or ⌘ + Enter to compile.')}</li>
      <li>{t('用源码和 PDF 的定位按钮切换位置，或双击 PDF 跳回源码。', 'Use the source and PDF jump buttons or double-click the PDF to return to its source.')}</li>
      <li>{t('在「审阅」中可添加批注。', 'Use Review to add comments.')}</li>
      <li>{t('稿件保留在此浏览器中。下载源码 ZIP 可备份。', 'The draft stays in this browser. Download a source ZIP for a backup.')}</li>
    </ol>
    <div className="dialog-actions">
      <Button onClick={hideForever}>{t('不再显示', 'Don’t show again')}</Button>
      <Button ref={start} variant="primary" onClick={dismiss}>{t('开始', 'Start')}</Button>
    </div>
  </Dialog>;
}

export function OverleafGlossary() {
  const { t } = useLanguage();
  const terms = [
    ['Recompile', t('编译', 'Compile')], ['History', t('本机版本', 'Local versions')],
    ['Review', t('审阅', 'Review')], ['Share', t('分享', 'Share')], ['Menu → Settings', t('编译设置', 'Compiler settings')],
  ];
  return <details className="latex-folder-inventory">
    <summary>{t('从 Overleaf 搬过来', 'Moving from Overleaf')}</summary>
    <dl className="latex-overleaf-glossary">{terms.map(([original, current]) => <div key={original}>
      <dt lang="en" dir="ltr">{original}</dt><dd>{current}</dd>
    </div>)}</dl>
  </details>;
}
