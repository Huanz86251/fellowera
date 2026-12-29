import { useId, useState } from 'react';
import { ArrowDownToLine, Check, FileText } from 'lucide-react';
import { saveCopy } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, DownloadCopyNotice, Loader, Segmented, useFocusRequest } from '../shared/ui.jsx';
import { OpeningViewFields, openingValueLabel } from './OpeningViewFields.jsx';
import { pdfTitleLimit, propertySettings } from './document-properties-settings.js';
import { qpdfRuntimeUrl } from './qpdf-runtime.js';
import { usePdfCopySource } from './usePdfCopySource.js';
import './document-properties.css';

const names = {
  title: ['文档标题', 'Document title'],
  legacyTitle: ['旧版阅读器中的标题', 'Title in older readers'],
  language: ['主要语言', 'Primary language'],
  displayTitle: ['阅读器显示文档标题', 'Display the document title in PDF readers'],
  openingTarget: ['打开的位置', 'Opening location'],
  openingPanel: ['打开时显示', 'Navigation on open'],
  openingLayout: ['页面排列', 'Page layout'],
};
const unavailable = {
  encrypted: ['请打开一个未加密的副本再修改文档属性。', 'Open an unencrypted copy to edit its properties.'],
  signed: ['此 PDF 带有数字签名。请在签署前修改文档属性。', 'This PDF has a digital signature. Change its properties before signing.'],
  'too-large': ['文档属性编辑支持不超过 128 MiB 的文件。', 'Document properties editing supports files up to 128 MiB.'],
  version: ['这项操作支持 PDF 1.4 及更新版本。', 'This tool supports PDF 1.4 and later.'],
};
const validation = {
  title: ['请输入有实际含义的标题，最多 240 个字符。', 'Enter a descriptive title of up to 240 characters.'],
  language: ['请输入有效的语言代码，例如 en、zh-Hans 或 fr-CA。', 'Enter a language code such as en, zh-Hans or fr-CA.'],
  openingTarget: ['请输入 1 到 6400 之间的缩放百分比。', 'Enter a zoom percentage from 1 to 6400.'],
};
const languages = [
  ['zh-Hans', '简体中文', 'Simplified Chinese'], ['zh-Hant', '繁体中文', 'Traditional Chinese'],
  ['en', '英语', 'English'], ['es', '西班牙语', 'Spanish'], ['fr', '法语', 'French'],
  ['de', '德语', 'German'], ['pt-BR', '葡萄牙语（巴西）', 'Portuguese (Brazil)'],
  ['ar', '阿拉伯语', 'Arabic'], ['hi', '印地语', 'Hindi'], ['ja', '日语', 'Japanese'], ['ko', '韩语', 'Korean'],
];

function PropertyChanges({ original, after, settings, focusRef }) {
  const { t, formatNumber } = useLanguage();
  function value(key, values) {
    if (key === 'displayTitle') return values[key] ? t('显示标题', 'Show title') : t('显示文件名', 'Show filename');
    if (key.startsWith('opening')) return openingValueLabel(key, values, t, formatNumber);
    return values[key] || t('未设置', 'Unset');
  }
  const fields = Object.keys(settings);
  if (original.legacyTitle && original.legacyTitle !== after.legacyTitle) fields.splice(fields.indexOf('title') + 1, 0, 'legacyTitle');
  return <section className="document-properties-result" ref={focusRef} tabIndex={-1} aria-label={t('已核对的更改', 'Verified changes')}>
    <h3><Check size={16} aria-hidden="true" />{t('已核对副本', 'Copy checked')}</h3>
    <dl>{fields.map((key) => <div key={key}>
      <dt>{t(...names[key])}</dt><dd>
        <span><small>{t('原件', 'Original')}</small><bdi>{value(key, original)}</bdi></span>
        <span><small>{t('副本', 'Copy')}</small><bdi>{value(key, after)}</bdi></span>
      </dd>
    </div>)}</dl>
  </section>;
}

export function DocumentPropertiesDialog({ filename, source, loadFile, close, encrypted, currentPage, focusField = 'title' }) {
  const { t, direction } = useLanguage();
  const languageId = useId();
  const [field, focus] = useFocusRequest();
  const [resultFocus, focusResult] = useFocusRequest();
  const [changes, setChanges] = useState({});
  const [pendingPage, setPendingPage] = useState(false);
  const [section, showSection] = useState(() => focusField === 'openingTarget' ? 'opening' : 'details');
  const [result, setResult] = useState(null);
  const [phase, setPhase] = useState(null);
  const [downloadNotice, setDownloadNotice] = useState(null);
  const { scan, setScan, original, error, setError, request } = usePdfCopySource({ encrypted, source, loadFile,
    createWorker: () => new Worker(new URL('./document-properties.worker.js', import.meta.url), { type: 'module' }),
    onReady: () => { if (focusField !== 'openingTarget') focus(); } });
  const { issue, settings } = propertySettings(changes);
  const current = scan?.status === 'ready' ? scan : null;
  const status = unavailable[scan?.status];
  const titleSuggestion = current && !current.title && (current.alternativeTitle || current.legacyTitle);

  function edit(key, value, synchronize = false) {
    const next = { ...changes, [key]: value };
    const matches = key === 'openingTarget' ? JSON.stringify(current[key]) === JSON.stringify(value) &&
      (value !== null || current.openingAction === 'default') : current[key] === (typeof value === 'string' ? value.trim() : value);
    if (!synchronize && matches) delete next[key];
    setChanges(next);
    setResult(null);
    setDownloadNotice(null);
    setError('');
  }

  async function prepare(event) {
    event.preventDefault();
    if (phase || pendingPage || result || !settings || !Object.keys(settings).length) return;
    const { worker, signal } = request.current;
    setError('');
    setPhase('prepare');
    try {
      const built = await worker.call('fix', { engine: qpdfRuntimeUrl(), changes: settings });
      signal.throwIfAborted();
      if (built.status !== 'ready') { setScan(built); return; }
      setResult({ after: built.after, file: new Blob([built.bytes], { type: 'application/pdf' }) });
      focusResult();
    } catch {
      if (!signal.aborted) setError('unverified');
    } finally {
      if (!signal.aborted) setPhase(null);
    }
  }

  async function download() {
    if (!result || phase || pendingPage) return;
    const { signal } = request.current;
    setError('');
    setDownloadNotice(null);
    setPhase('download');
    try {
      const target = filename.replace(/(?:\.properties)?\.pdf$/i, '') + '.properties.pdf';
      const delivery = await saveCopy(target, result.file.size, () => result.file, signal);
      if (!signal.aborted) setDownloadNotice({ name: target, written: delivery === 'written' });
    } catch (error) {
      if (!signal.aborted && error.name !== 'AbortError') setError('download');
    } finally {
      if (!signal.aborted) setPhase(null);
    }
  }

  return <Dialog title={t('编辑文档属性', 'Edit document properties')} dismiss={close} dir={direction}
    className="document-properties-dialog" wide={section === 'opening'}
    description={t('核对设置后，在本机另存为 PDF 副本。', 'Review your settings and save a separate local PDF copy.')}>
    <p className="document-properties-filename" dir="auto">{filename}</p>
    {!scan && !error && <Loader>{t('正在读取文档属性…', 'Reading document properties…')}</Loader>}
    {status && <p role="status" className="muted">{t(...status)}</p>}
    {current && <>
      <Segmented label={t('文档属性', 'Document properties')} value={section} onChange={showSection} items={[
        { id: 'details', label: t('标题和语言', 'Title and language'), disabled: pendingPage },
        { id: 'opening', label: t('打开视图', 'Opening view') },
      ]} />
      {section === 'opening' ? <OpeningViewFields source={source} original={original} checked={result} current={current}
        changes={changes} edit={edit} currentPage={currentPage} disabled={Boolean(phase)} inputRef={field}
        pendingPage={pendingPage} setPendingPage={setPendingPage} focusEntry={result ? undefined : focus} /> : <fieldset disabled={Boolean(phase)}>
        <label className="document-properties-field">
          <span>{t(...names.title)}</span>
          <input ref={focusField === 'title' ? field : undefined} form={languageId + '-prepare'} dir="auto" value={changes.title ?? current.title}
            maxLength={pdfTitleLimit} disabled={!current.titleEditable} aria-invalid={issue === 'title'} autoComplete="off"
            onChange={(event) => edit('title', event.target.value)} />
        </label>
        {!current.titleEditable && <p className="muted">{t('无法安全编辑文件中现有的标题数据。', 'The existing title metadata could not be opened for editing.')}</p>}
        {titleSuggestion && current.titleEditable && !changes.title && <button type="button" className="subtle-button"
          onClick={() => edit('title', titleSuggestion.slice(0, pdfTitleLimit))}>
          {t('使用文件现有标题', 'Use existing title')} · <bdi>{titleSuggestion}</bdi>
        </button>}
        {current.legacyTitle && current.title && current.legacyTitle !== current.title && <>
          <p className="muted">{t(...names.legacyTitle)} · <bdi>{current.legacyTitle}</bdi></p>
          {current.titleEditable && !current.archiveFour && current.title.length <= pdfTitleLimit && !changes.title &&
            <button type="button" className="subtle-button" onClick={() => edit('title', current.title, true)}>
              {t('同步文档标题到旧版阅读器', 'Use the document title in older readers')}
            </button>}
        </>}
        <label className="document-properties-field">
          <span>{t(...names.language)}</span>
          <input ref={focusField === 'language' ? field : undefined} form={languageId + '-prepare'} value={changes.language ?? current.language} list={languageId}
            maxLength={128} aria-invalid={issue === 'language'} spellCheck={false} autoComplete="off" placeholder="en, zh-Hans, fr-CA"
            onChange={(event) => edit('language', event.target.value)} />
        </label>
        <datalist id={languageId}>{languages.map(([code, zh, en]) => <option key={code} value={code} label={t(zh, en)} />)}</datalist>
        <label className="document-properties-toggle">
          <input ref={focusField === 'displayTitle' ? field : undefined} type="checkbox" checked={changes.displayTitle ?? current.displayTitle}
            disabled={!current.displayEditable} onChange={(event) => edit('displayTitle', event.target.checked)} />
          <span>{t(...names.displayTitle)}</span>
        </label>
      </fieldset>}
      {issue && <p className="error-text" role="alert">{validation[issue] ? t(...validation[issue]) :
        t('请选择可用的打开视图。', 'Choose an available opening view.')}</p>}
      {error && <p className="error-text" role="alert">{error === 'download' ?
        t('无法保存副本，可以再试一次。', 'The copy could not be saved. Try again.') :
        t('未能核对这份修改后的副本。请重试或检查源文件。', 'The updated copy could not be verified. Try again or check the source file.')}</p>}
      {phase === 'prepare' && <Loader>{t('正在生成并核对 PDF 副本…', 'Preparing and checking the PDF copy…')}</Loader>}
      {result && <PropertyChanges original={current} after={result.after} settings={settings} focusRef={resultFocus} />}
      <p role="status" className={downloadNotice ? 'muted' : 'sr-only'}>
        {downloadNotice && <DownloadCopyNotice {...downloadNotice} />}
      </p>
      <form className="dialog-actions" id={languageId + '-prepare'} onSubmit={prepare}>
        <Button type="button" onClick={close}>{t('关闭', 'Close')}</Button>
        {result ? <Button type="button" variant="primary" icon={ArrowDownToLine} disabled={Boolean(phase || pendingPage)} onClick={download}>
          {t('下载修改后的副本', 'Download corrected copy')}</Button> :
          <Button type="submit" variant="primary" icon={FileText} disabled={Boolean(phase || pendingPage || issue) || !Object.keys(changes).length}>
            {t('核对修改后的副本', 'Review corrected copy')}</Button>}
      </form>
    </>}
    {!current && error && <p className="error-text" role="alert">{t('无法读取这份 PDF 的文档属性。', 'The PDF properties could not be read.')}</p>}
  </Dialog>;
}
