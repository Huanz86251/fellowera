import { RecognitionLoader } from '../RecognitionLoader.jsx';
import { useMemo, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, ScanLine, X } from 'lucide-react';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, IconButton, number } from '../../shared/ui.jsx';
import { pageSelection, pastePageRange } from '../delivery.js';
import { OcrLanguage } from '../OcrLanguage.jsx';
import { defaultOcrLanguage } from '../ocr-languages.js';
import './form-detection.css';

const types = {
  text: ['单行文字', 'Text input'],
  multiline: ['多行文字', 'Multiline text'],
  checkbox: ['复选框', 'Checkbox'],
  radio: ['单选组', 'Radio group'],
};
const kindName = (kind, t) => t(...types[kind]);

export function FormDetection({ state, page, pages, selected, pending, busy, error, scan, cancelScan, close, open, openPage, update, selectPage, apply, clearSelection }) {
  const { t, locale } = useLanguage();
  const [scope, setScope] = useState('current');
  const [range, setRange] = useState('');
  const [ocr, setOcr] = useState(() => defaultOcrLanguage(locale));
  const targets = useMemo(() => scope === 'current' ? [page] :
    scope === 'all' ? Array.from({ length: pages }, (_, index) => index + 1) : pageSelection(range, pages), [scope, page, pages, range]);
  const scanning = state.phase === 'scanning';
  const review = state.phase === 'review';
  return <section className="pdf-tool-section form-detection" aria-label={t('识别表单字段', 'Form field detection')}>
    <div className="form-detection-head">
      <h3>{review ? t('识别出的字段', 'Detected fields') : t('识别表单字段', 'Detect form fields')}</h3>
      {!scanning && <IconButton icon={X} label={t('关闭字段识别', 'Close field detection')} disabled={Boolean(busy)} onClick={close} />}
    </div>
    {review ? <DetectionReview {...{ state, page, selected, busy, error, open, openPage, update, selectPage, apply, close, clearSelection }} /> :
      <div className="form-detection-body">
        {scanning ? <>
          <RecognitionLoader ocrLoad={state.ocrLoad} value={state.scanned} max={state.total} progressLabel={t('字段识别进度', 'Form detection progress')}>
            {state.recognizing ? t('正在读取第 {page} 页扫描文字…', 'Reading labels on scanned page {page}…', { page: state.page }) :
            t('正在检查第 {page} 页…', 'Checking page {page}…', { page: state.page })}</RecognitionLoader>
          <p>{t('已检查 {count} / {total} 页', '{count} of {total} pages checked', { count: state.scanned, total: number(state.total) })}</p>
          <Button onClick={cancelScan}>{t('取消识别', 'Cancel detection')}</Button>
        </> :
          <form className="form-detection-fields" onSubmit={(event) => {
            event.preventDefault();
            if (targets?.length && !busy && !pending) scan(targets, ocr);
          }}>
            <p>{t('查找空白填写位置，核对之后再加到 PDF。', 'Find blank areas to fill, then review them before adding fields to the PDF.')}</p>
            <label className="field">{t('检查页面', 'Pages to check')}
              <select value={scope} onChange={(event) => setScope(event.target.value)}>
                <option value="current">{t('当前第 {page} 页', 'Current page ({page})', { page })}</option>
                <option value="all">{t('全部 {pages} 页', 'All {pages} pages', { pages: number(pages) })}</option>
                <option value="range">{t('指定页码', 'Page range')}</option>
              </select></label>
            {scope === 'range' && <label className="field">{t('页码范围', 'Page range')}
              <input value={range} onPaste={pastePageRange} aria-invalid={Boolean(range.trim() && !targets)}
                onChange={(event) => setRange(event.target.value)} placeholder="1, 3–5" required /></label>}
            {scope === 'range' && range.trim() && !targets &&
              <p className="error-text" role="status">{t('请输入有效页码范围。', 'Enter a valid page range.')}</p>}
            <OcrLanguage label={t('扫描页的标签语言', 'Language for scanned labels')} value={ocr} change={setOcr}>
              <option value="">{t('只查找形状', 'Find shapes only')}</option>
            </OcrLanguage>
            <button type="submit" className="button primary" disabled={!targets?.length || Boolean(busy || pending)}>
              <ScanLine size={16} aria-hidden="true" />{t('开始识别', 'Find fields')}</button>
          </form>}
        {error && <p role="alert" className="error-text">{error}</p>}
      </div>}
  </section>;
}

function DetectionReview({ state, page, selected, busy, error, open, openPage, update, selectPage, apply, close, clearSelection }) {
  const { t } = useLanguage();
  const items = state.suggestions;
  const foundPages = [...new Set(items.map((item) => item.page))].sort((a, b) => a - b);
  const visible = items.filter((item) => item.page === page);
  const count = items.reduce((total, item) => total + Number(item.checked), 0);
  const chosen = visible.find((item) => item.id === selected);
  const allSelected = visible.length && visible.every(({ checked }) => checked);
  const next = foundPages.find((number) => number > page);
  const previous = foundPages.findLast((number) => number < page);
  return <><div className="form-detection-body">
    {state.skipped > 0 && <p className="muted">{t('{count} 页未能读取。', '{count} pages could not be checked.', { count: state.skipped })}</p>}
    {state.ocrFailed && <p className="muted">{t('扫描文字识别未能完成，框线结果仍可核对。', 'Reading scanned labels did not finish. The shape suggestions are available to review.')}</p>}
    {!items.length ? <><p>{t('所选页没有找到可用的空白字段。', 'No blank fields were found on the selected pages.')}</p>
      <Button onClick={close}>{t('返回手动添加', 'Back to manual placement')}</Button></> : <>
      <p className="form-detection-count" aria-live="polite">{t('已选 {count} / {total} 个字段', '{count} of {total} fields selected', { count, total: number(items.length) })}</p>
      <div className="form-detection-navigation">
        <IconButton icon={ChevronLeft} label={t('上一处识别结果', 'Previous page with fields')} disabled={!previous || Boolean(busy)} onClick={() => openPage(previous)} />
        <select aria-label={t('核对页面', 'Review page')} value={page} disabled={Boolean(busy)} onChange={(event) => openPage(Number(event.target.value))}>
          {!visible.length && <option value={page}>{t('第 {page} 页（无结果）', 'Page {page} (no suggestions)', { page })}</option>}
          {foundPages.map((number) => <option key={number} value={number}>{t('第 {page} 页', 'Page {page}', { page: number })}</option>)}
        </select>
        <IconButton icon={ChevronRight} label={t('下一处识别结果', 'Next page with fields')} disabled={!next || Boolean(busy)} onClick={() => openPage(next)} />
      </div>
      {visible.length > 0 && !chosen && <>
        <div className="form-detection-list">
          {visible.map((item) => <div className="form-detection-row" key={item.id} data-focused={selected === item.id || undefined}>
            <input type="checkbox" aria-label={t('添加 {name}', 'Include {name}', { name: item.name })} checked={item.checked}
              disabled={Boolean(busy)} onChange={(event) => update(item.id, { checked: event.target.checked })} />
            <button type="button" aria-pressed={selected === item.id} disabled={Boolean(busy)} onClick={() => open(item)}>
              <span>{item.name}</span><small>{kindName(item.kind, t)}</small>
            </button>
          </div>)}
        </div>
        {visible.length > 1 && <Button className="form-detection-select" disabled={Boolean(busy)} onClick={() => selectPage(page, !allSelected)}>
          {allSelected ? t('取消本页全选', 'Clear selection on this page') : t('选择本页全部', 'Select all on this page')}</Button>}
      </>}
      {!visible.length && <p>{t('这页没有识别结果。可切换到有结果的页面。', 'There are no suggestions on this page. Select another page to review its fields.')}</p>}
      {chosen && <div className="form-detection-fields form-detection-properties">
        <Button icon={ChevronLeft} className="form-detection-select" onClick={clearSelection} disabled={Boolean(busy)}>{t('返回本页字段', 'Back to field list')}</Button>
        <label className="check-label"><input type="checkbox" checked={chosen.checked} disabled={Boolean(busy)}
          onChange={(event) => update(chosen.id, { checked: event.target.checked })} />{t('添加这个字段', 'Include this field')}</label>
        <label className="field">{t('字段名称', 'Detected field name')}
          <input value={chosen.name} maxLength={80} disabled={Boolean(busy)} onChange={(event) => update(chosen.id, { name: event.target.value })} /></label>
        {chosen.kind === 'radio' ? chosen.widgets.map(({ choice }, index) => <label className="field" key={index}>
          {t('选项 {choice}', 'Choice {choice}', { choice: index + 1 })}
          <input value={choice} maxLength={120} disabled={Boolean(busy)} onChange={(event) => update(chosen.id, {
            widgets: chosen.widgets.map((widget, i) => i === index ? { ...widget, choice: event.target.value } : widget),
          })} /></label>) :
          <label className="field">{t('字段类型', 'Detected field type')}
            <select value={chosen.kind} disabled={Boolean(busy)} onChange={(event) => update(chosen.id, { kind: event.target.value })}>
              {['text', 'multiline', 'checkbox'].map((kind) => <option key={kind} value={kind}>{kindName(kind, t)}</option>)}
            </select></label>}
        <label className="check-label"><input type="checkbox" checked={Boolean(chosen.required)} disabled={Boolean(busy)}
          onChange={(event) => update(chosen.id, { required: event.target.checked })} />{t('必填', 'Required')}</label>
      </div>}
    </>}
    {error && <p role="alert" className="error-text">{error}</p>}
  </div>
    {items.length > 0 && <div className="form-detection-footer">
      <Button icon={Check} variant="primary" disabled={!count || Boolean(busy)} onClick={apply}>
        {t('添加 {count} 个字段', 'Add {count} fields', { count }, 'Add {count} field')}</Button>
    </div>}
  </>;
}
