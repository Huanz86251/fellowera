import { useEffect, useId, useRef, useState } from 'react';
import { ArrowUpRight, FileArchive, FileText, FolderOpen, Plus } from 'lucide-react';
import { webLocale } from '../app/web-locales.js';
import { useLanguage } from '../shared/locale.jsx';
import { publicSiteName } from '../shared/site-name.js';
import { latexReviewGuide } from '../app/tool-copy.js';
import { findToolNameInPhrase } from '../shared/tool-search.js';
import { Button, Dialog } from '../shared/ui.jsx';
import { engineNames } from './project.js';
import { publisherTemplates, templates, templateSearchTerms } from './templates.js';
import { chineseAcademicFontReference, prefetchChineseTemplateFonts } from './publicFont.js';
import { LatexLanguageMenu } from './LatexLanguageMenu.jsx';
import galleryCopy from './template-gallery-copy.json' with { type: 'json' };

const commonTemplates = ['blank', 'sample', 'paper', 'journal', 'zh', 'slides']
  .map(id => templates.find(entry => entry.id === id));

function TemplatePreview({ id, compact = false }) {
  const [unavailable, setUnavailable] = useState(false);
  if (unavailable) return compact && id !== 'blank' ? <FileText size={26} aria-hidden="true" /> : null;
  return <img className={compact ? 'latex-template-thumbnail' : 'latex-template-preview'}
    src={`../images/latex-templates/${id}.webp`} alt="" loading="lazy" decoding="async"
    onError={() => setUnavailable(true)} />;
}

function templateLabel(entry, t, locale) {
  if (!entry.language) return t(...entry.title);
  const localName = new Intl.DisplayNames(locale, { type: 'language' }).of(entry.language);
  const [nativeName] = entry.title;
  return localName === nativeName ? nativeName : localName + ' · ' + nativeName;
}

function matchingTemplates(query, t, locale) {
  const keyword = query.trim().normalize('NFKC');
  const localizedKeyword = keyword.toLocaleLowerCase(locale);
  const baseKeyword = keyword.toLowerCase();
  return templates.filter((entry) => {
    const localized = [templateLabel(entry, t, locale), t(...entry.detail)].join(' ').normalize('NFKC').toLocaleLowerCase(locale);
    const base = [entry.id, ...entry.title, ...entry.detail, entry.className, engineNames[entry.engine ?? 'pdflatex']]
      .join(' ').normalize('NFKC').toLowerCase();
    return localized.includes(localizedKeyword) || base.includes(baseKeyword);
  });
}

function templateStartupQuery(query, t, locale) {
  if (!query || matchingTemplates(query, t, locale).length) return query;
  return findToolNameInPhrase(query, templateSearchTerms) ?? '';
}

export function suggestedTitle(name, drafts) {
  const taken = new Set(drafts.map(item => item.title.trim().normalize()));
  let title = name;
  for (let i = 2; taken.has(title.normalize()); i++) title = name + ' (' + i + ')';
  return title;
}

export function TemplateGallery({ drafts = [], create, importZip, importTemplateZip, importOverleaf, openZipWithOptions, importActivity, openFolder, dismiss, error, onLanguage, publicLinks, accountControl,
  initialQuery = '', onDragOver, onDrop }) {
  const { t, formatNumber, locale } = useLanguage();
  const current = webLocale(locale);
  const labels = galleryCopy[current.id];
  const categories = [
    ['common', t('常用', 'Common')],
    ['starter', labels.starter],
    ['research', labels.research],
    ['education', labels.education],
    ['business', t('更多', 'More') + ' · ' + labels.office],
    ['language', labels.languages],
  ];
  const [category, setCategory] = useState('common');
  const [choice, setChoice] = useState('blank');
  const [title, setTitle] = useState('');
  const [startSearch] = useState(() => templateStartupQuery(initialQuery, t, locale));
  const [query, setQuery] = useState(startSearch);
  const [busy, setBusy] = useState(false);
  const firstChoice = useRef(null);
  const searchField = useRef(null);
  const detailId = useId();

  const searching = Boolean(query.trim());
  const visible = searching ? matchingTemplates(query, t, locale)
    : category === 'common' ? commonTemplates : category === 'language'
      ? templates.filter(entry => entry.language || entry.id === 'zh')
      : templates.filter(entry => entry.category === category);
  const selected = visible.find(({ id }) => id === choice) ?? visible[0];
  const defaultTitle = selected ? suggestedTitle(selected.id === 'sample' ? selected.projectName : templateLabel(selected, t, locale), drafts) : '';
  const chineseStarter = selected?.publicFont === chineseAcademicFontReference;
  useEffect(() => {
    if (chineseStarter) void prefetchChineseTemplateFonts().catch(() => {});
  }, [chineseStarter]);

  async function submit(event) {
    event.preventDefault();
    if (!selected || busy) return;
    setBusy(true);
    try { await create(selected.id, title.trim() || defaultTitle); }
    finally { setBusy(false); }
  }

  return <Dialog title={t('新建 LaTeX 项目', 'New LaTeX project')} wide dismiss={dismiss} initialFocus={startSearch ? searchField : firstChoice}
    className="latex-template-dialog" onDragOver={onDragOver} onDrop={onDrop}>
    {(accountControl || publicLinks) && <div className="latex-account-entry">
      {publicLinks}
      {accountControl}
    </div>}
    <form className="latex-template-form" onSubmit={submit}>
      <div className="latex-template-toolbar">
        {publicSiteName === 'fellowera.com' && <p className="latex-help">{t(
          '无需登录。打开 .tex 文件或项目 ZIP，或从模板开始，即可在浏览器中编译和下载 PDF。',
          'Open a .tex file or project ZIP, or start from a template. Compile and download a PDF in your browser without signing in.',
        )} {t(...latexReviewGuide)}</p>}
        <input ref={searchField} className="latex-template-search" type="search" aria-label={t('搜索模板', 'Search templates')}
          placeholder={t('搜索模板，如作业、简报或 IEEE', 'Search for homework, brief, IEEE…')} value={query}
          onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === 'Enter') event.preventDefault();
            if (event.key === 'Escape') {
              event.preventDefault();
              dismiss();
            }
          }} />
        {onLanguage && <LatexLanguageMenu onLanguage={onLanguage} />}
        <details className="latex-template-sources">
          <summary>{t('出版社官方模板', 'Official publisher templates')}</summary>
          <p>{t('下载投稿源码 ZIP，可直接打开并核对主文档和编译器。', 'Download the publisher’s source ZIP, then check its main document and compiler here.')}</p>
          <div>{publisherTemplates.map(([name, href]) => <a key={name} href={href} target="_blank" rel="noreferrer">{name}<ArrowUpRight size={14} /></a>)}</div>
          <Button icon={FileArchive} onClick={importTemplateZip}>{t('导入模板 ZIP', 'Import template ZIP')}</Button>
        </details>
      </div>
      <div className="latex-template-options">
        <div className="latex-template-categories" role="group" aria-label={labels.categories}>
          {categories.map(([id, label]) => <Button key={id} aria-pressed={!searching && category === id}
            onClick={() => { setCategory(id); setQuery(''); }}>{label}</Button>)}
        </div>
        <fieldset className="latex-template-grid">
          <legend className="latex-template-count">{t('选择模板 · {count} 个', 'Choose a template · {count} available', { count: formatNumber(visible.length) })}</legend>
          {visible.map(entry => {
            const { id } = entry;
            const label = templateLabel(entry, t, locale);
            return <label className="latex-template-card" key={id}>
              <input className="sr-only" name="latex-template" type="radio" value={id} checked={selected?.id === id}
                ref={id === 'blank' ? firstChoice : undefined} aria-label={label}
                aria-describedby={selected?.id === id ? detailId : undefined} onChange={() => setChoice(id)} />
              <span className="latex-template-page">
                <TemplatePreview id={id} compact />
                {id === 'blank' && <Plus size={18} aria-hidden="true" />}
              </span>
              <span>
                <strong dir="auto">{label}</strong>
                {id === 'sample' && <small style={{ display: 'block' }}>{t(...entry.detail)}</small>}
              </span>
            </label>;
          })}
          {!visible.length && <p className="latex-help latex-template-no-match" role="status">{labels.noMatches}</p>}
        </fieldset>
        {selected && <aside className="latex-template-detail" aria-label={t('详情', 'Details')}>
          <strong dir="auto">{templateLabel(selected, t, locale)}</strong>
          <p id={detailId}>{t(...selected.detail)}</p>
          <dl>
            <dt>{t('编译器', 'Compiler')}</dt><dd><code dir="ltr">{engineNames[selected.engine ?? 'pdflatex']}</code></dd>
            <dt>{labels.documentClass}</dt><dd><code dir="ltr">{selected.className}</code></dd>
          </dl>
          <TemplatePreview key={selected.id} id={selected.id} />
        </aside>}
      </div>
      {error && <p role="alert" className="error-text latex-template-error">{error}</p>}
      {importActivity}
      <div className="latex-template-actions">
        <label>{t('项目名称（可选）', 'Project name (optional)')}
          <input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120}
            placeholder={defaultTitle} />
        </label>
        <Button icon={FileArchive} type="button" onClick={importZip}>{t('打开 ZIP / .tex', 'Open ZIP / .tex')}</Button>
        {importOverleaf && <Button icon={FileArchive} onClick={importOverleaf}>{t('从 Overleaf 导入', 'Import from Overleaf')}</Button>}
        {openFolder && <Button icon={FolderOpen} onClick={openFolder}>{t('打开项目文件夹', 'Open project folder')}</Button>}
        <Button icon={Plus} type="submit" variant="primary" disabled={busy || !selected}>{busy ? t('正在准备…', 'Preparing…') : t('创建项目', 'Create project')}</Button>
      </div>
      {openZipWithOptions && <button className="latex-link-button" type="button" onClick={openZipWithOptions}>
        {t('按文件名选项打开 ZIP', 'Open ZIP with file name options')}
      </button>}
    </form>
  </Dialog>;
}
