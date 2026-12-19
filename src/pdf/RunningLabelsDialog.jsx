import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, Eye, Pencil, Rows3 } from 'lucide-react';
import { saveCopy } from '../shared/io.js';
import { pastePageRange } from './delivery.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, Segmented, number, useFocusRequest } from '../shared/ui.jsx';
import { localCalendarDate } from './form-date.js';
import { DeliveryComparison } from './DeliveryComparison.jsx';
import { preparePageLabels, runningLabelWorker } from './running-label-client.js';
import { LabelNumberInput, RunningLabelAppearance, runningLabelPositions as slotNames, runningLabelProblem } from './running-label-ui.jsx';
import { decimalLabelFormats, defaultRunningNumberFormat, runningNumber, defaultRunningLabels, runningLabelFormats, runningLabelPages, runningLabelRange, runningLabelSettings, runningLabelText } from './running-labels.js';
import { usePdfCopySource } from './usePdfCopySource.js';
import './running-labels.css';

const formatSample = format => [1, 2, 3].map(number => runningNumber(number, format)).join(['arab', 'arabext'].includes(format) ? '، ' : ', ');
const labels = { section: ['页眉页脚预览', 'Header and footer preview'], copy: ['修改后', 'Updated'],
  divider: ['原件和修改后的对照分界', 'Original and updated page divider'] };

export function RunningLabelsDialog({ filename, page, pages, encrypted, source, loadFile, close, apply, report }) {
  const { formatNumber, t, direction, locale } = useLanguage();
  const [draft, setDraft] = useState(() => ({ ...defaultRunningLabels, format: defaultRunningNumberFormat(locale),
    slots: defaultRunningLabels.slots.map((text, index) => index === 4 ? t('第 {page} 页 / 共 {total} 页', 'Page {page} of {total}') : text),
  }));
  const [range, setRange] = useState('1-'), [parity, setParity] = useState('all'), [mode, setMode] = useState('apply');
  const [clearOutside, setClearOutside] = useState(false), [activeSlot, setActiveSlot] = useState(4);
  const [busy, setBusy] = useState(''), [output, setOutput] = useState(null), [ready, setReady] = useState(false);
  const [notice, setNotice] = useState('');
  const task = useRef(null);
  const [previewRef, focusPreview] = useFocusRequest();
  const [scopeInput, focusScope] = useFocusRequest();
  const { scan, original, error, setError, request } = usePdfCopySource({ encrypted, source, loadFile,
    createWorker: runningLabelWorker, inspectOnly: true,
    onReady: (result) => {
      if (result.previous) setDraft(result.previous);
      if (result.labeled.length) setRange(runningLabelRange(result.labeled));
    },
  });
  useEffect(() => () => task.current?.abort(), []);

  const selection = runningLabelPages(range, pages, parity);
  const settings = mode === 'apply' ? runningLabelSettings(draft) : null;
  const remove = mode !== 'apply', removingSequence = mode === 'remove-sequence';
  const sequences = scan?.sequences ?? [];
  const existing = new Set((removingSequence ? sequences : scan?.labeled) ?? []);
  const unavailable = scan && runningLabelProblem(t, scan);
  const matchesRemoval = remove && selection?.some((index) => existing.has(index));
  let examples, sequenceError = '';
  if (settings && selection?.length) {
    try {
      const first = runningLabelText(settings, [selection[0]], pages)[0];
      const lastNumber = settings.count === 'selected' ? settings.first + selection.length - 1 : settings.first + selection.at(-1) - selection[0];
      const last = selection.length > 1 ? runningLabelText({ ...settings, first: lastNumber }, [selection.at(-1)], pages)[0] : null;
      examples = last ? [first, last] : [first];
    } catch (issue) { sequenceError = issue.message; }
  }
  const canPrepare = scan?.status === 'ready' && (remove ? matchesRemoval : Boolean(examples));

  function change(update) {
    update();
    setOutput(null);
    setReady(false);
    setError('');
    setNotice('');
  }
  function setting(key, value) { change(() => setDraft((old) => ({ ...old, [key]: value }))); }
  function changeMode(value) {
    change(() => {
      const targets = value === 'remove-sequence' ? sequences : scan?.labeled;
      if (value === 'remove-sequence' || removingSequence) {
        setRange(targets?.length ? runningLabelRange(targets) : '1-');
        setParity('all');
      }
      setMode(value);
    });
  }
  function editSlot(index, text) {
    change(() => { setActiveSlot(index); setDraft((old) => ({ ...old, slots: old.slots.map((value, i) => i === index ? text : value) })); });
  }
  function insert(token) {
    change(() => setDraft((old) => ({ ...old, date: token === '{date}' && !old.date ? localCalendarDate() : old.date,
      slots: old.slots.map((text, i) => i === activeSlot && text.length + token.length < 160 ? text + (text ? ' ' : '') + token : text) })));
  }

  async function preview() {
    if (!canPrepare || busy) return;
    const controller = new AbortController();
    task.current = controller;
    const signal = AbortSignal.any([controller.signal, request.current.signal]);
    setError('');
    setNotice('');
    setBusy('preview');
    try {
      const result = await preparePageLabels({ file: original, original: source.file, settings, selected: selection,
        remove, sequence: removingSequence, clearOutside, base: document.baseURI }, signal);
      if (result.status !== 'ready') {
        setError(runningLabelProblem(t, result) || t('所选页面没有可移除的标记。', 'The selected pages have no managed labels to remove.'));
        return;
      }
      setReady(false);
      setOutput({ file: new Blob([result.bytes], { type: 'application/pdf' }), size: result.effectiveSize, changed: result.changed,
        page: result.changed.includes(page) ? page : result.changed[0] });
      focusPreview();
    } catch (issue) {
      if (!request.current.signal.aborted) {
        if (controller.signal.aborted) setNotice(t('已停止预览。可继续调整当前设置。', 'Preview stopped. Your settings are still available.'));
        else setError(issue.message);
      }
    } finally {
      task.current = null;
      if (!request.current.signal.aborted) setBusy('');
    }
  }

  async function finish(action) {
    if (!ready || !output || busy) return;
    setBusy(action);
    setError('');
    const { signal } = request.current;
    try {
      if (action === 'apply') await apply(output.file, original.size, output.changed.length, output.page, signal, setError);
      else {
        const name = filename.replace(/\.pdf$/iu, '') + (removingSequence ? '-without-batch-numbers.pdf' : remove ? '-without-labels.pdf' : '-numbered.pdf');
        await saveCopy(name, output.file.size, () => output.file, signal);
        report(t('已下载预览中的 PDF 副本。', 'Downloaded the previewed PDF copy.'));
      }
    } catch (issue) {
      if (!signal.aborted && issue.name !== 'AbortError') setError(issue.message);
    } finally { if (!signal.aborted) setBusy(''); }
  }

  return <Dialog className={'running-label-dialog page-number-dialog' + (output ? ' prepared' : '')} wide dir={direction} title={t('页眉、页脚与页码', 'Headers, footers and page numbers')}
    description={t('把页码、日期或自定义文字放在页面边缘。先检查实际 PDF 的预览，再应用或下载。',
      'Place page numbers, dates or running text at the page edges. Review the actual PDF before applying or downloading.')}
    dismiss={busy === 'apply' ? () => {} : close}>
    {!scan && !error && <Loader>{t('正在检查当前 PDF…', 'Checking the current PDF…')}</Loader>}
    {unavailable && <p className="error-text" role="status">{unavailable}</p>}
    {scan?.status === 'ready' && <>
      <div className="running-label-scope">
        {(scan.labeled.length > 0 || sequences.length > 0) && <Segmented label={t('页眉页脚操作', 'Label operation')} value={mode} onChange={changeMode}
          items={[{ id: 'apply', label: t('添加或更新', 'Add or update'), disabled: Boolean(busy) },
            ...(scan.labeled.length ? [{ id: 'remove', label: t('移除已有设置', 'Remove FellowEra labels'), disabled: Boolean(busy) }] : []),
            ...(sequences.length ? [{ id: 'remove-sequence', label: t('移除批次编号', 'Remove batch numbers'), disabled: Boolean(busy) }] : [])]} />}
        {existing.size > 0 && <p className="muted">{removingSequence ?
          t(`${number(existing.size)} 页有 FellowEra 批次编号。`, `${number(existing.size)} pages have FellowEra batch numbers.`) :
          t(`${number(existing.size)} 页使用了 FellowEra 页眉页脚。`, `${number(existing.size)} pages have FellowEra headers or footers.`)}
          {!removingSequence && scan.variants > 1 && (' ' + t('这份文件有多组设置。可在所选页面应用一组新设置。', 'This file contains multiple designs. Apply one design to the selected pages.'))}</p>}
        <fieldset disabled={Boolean(busy)} className="running-page-fields">
          <label className="field">{remove ? t('移除页眉页脚的页面', 'Pages to clear') : t('应用页码范围', 'Pages to label')}
            <input ref={scopeInput} type="text" value={range} onPaste={pastePageRange} placeholder={t('例如 3-6 或 2, 5, 8-', 'e.g. 3-6 or 2, 5, 8-')}
              onChange={(event) => change(() => setRange(event.target.value))} /></label>
          <label className="field">{t('选择奇偶页', 'Page subset')}<select value={parity} onChange={(event) => change(() => setParity(event.target.value))}>
            <option value="all">{t('范围内所有页面', 'All in range')}</option>
            <option value="odd">{t('只选奇数页', 'Odd pages')}</option>
            <option value="even">{t('只选偶数页', 'Even pages')}</option>
          </select></label>
          <div className="running-page-presets">
            <Button onClick={() => change(() => { setRange('1-'); setParity('all'); })}>{t('所有页', 'All pages')}</Button>
            <Button onClick={() => change(() => { setRange(String(page)); setParity('all'); })}>{t('当前页', 'Current page')}</Button>
            {pages > 1 && <Button onClick={() => change(() => { setRange('2-'); setParity('all'); })}>{t('跳过封面', 'Skip cover')}</Button>}
          </div>
        </fieldset>
        <p className="muted" role="status">{selection?.length ?
          t('已选 {count} 页', '{count} pages selected', { count: formatNumber(selection.length) }) :
          t('请输入 1 到 {total} 之间的页码。', 'Choose pages between 1 and {total}.', { total: formatNumber(pages) })}</p>
      </div>
      <div className={'running-label-workspace' + (output ? ' has-preview' : '')}>
        {!remove && <fieldset className="running-label-settings" disabled={Boolean(busy)}>
          <div className="running-slot-rows">
            {['header', 'footer'].map((row, index) => <section key={row} aria-label={index ? t('页脚文字', 'Footer text') : t('页眉文字', 'Header text')}>
              <strong>{index ? t('页脚文字', 'Footer text') : t('页眉文字', 'Header text')}</strong>
              <div className="running-slot-grid" dir="ltr">
                {slotNames.slice(index * 3, index * 3 + 3).map((label, column) => {
                  const slot = index * 3 + column;
                  return <label key={slot} className="field" dir={direction}><span aria-hidden="true">{[t('左侧', 'Left'), t('居中', 'Center'), t('右侧', 'Right')][column]}</span>
                    <input aria-label={t(...label)} dir="auto" maxLength={160} value={draft.slots[slot]} placeholder={t('留空', 'Leave blank')}
                      onFocus={() => setActiveSlot(slot)} onChange={(event) => editSlot(slot, event.target.value)} /></label>;
                })}
              </div>
            </section>)}
          </div>
          <div className="running-insert">
            <span className="muted">{t('插入到', 'Insert into')} {t(...slotNames[activeSlot])}</span>
            <Button onClick={() => insert('{page}')}>{t('页码', 'Page number')}</Button>
            <Button onClick={() => insert('{total}')}>{t('总页数', 'Page total')}</Button>
            <Button onClick={() => editSlot(activeSlot, '{page} / {total}')}>{formatNumber(1)} / {formatNumber(pages)}</Button>
            <Button onClick={() => insert('{date}')}>{t('日期', 'Date')}</Button>
          </div>
          {draft.slots.some((text) => text.includes('{date}')) && <label className="field running-date">
            {t('页眉页脚日期', 'Printed date')}<input type="date" value={draft.date} onChange={(event) => setting('date', event.target.value)} /></label>}
          <details className="running-settings-detail" open>
            <summary>{t('编号方式', 'Numbering')}</summary>
            <div className="running-settings-grid">
              <LabelNumberInput label={t('起始数字', 'Starting number')} value={draft.first} min={1} max={999999999} set={(value) => setting('first', value)} />
              <label className="field">{t('编号格式', 'Number format')}<select value={draft.format} onChange={(event) => setting('format', event.target.value)}>
                {runningLabelFormats.map((format) => <option key={format} value={format} dir="ltr">{formatSample(format)}</option>)}</select></label>
              {decimalLabelFormats.includes(draft.format) && <LabelNumberInput label={t('补零位数', 'Minimum digits')} value={draft.padding} min={0} max={12} set={(value) => setting('padding', value)} />}
              <LabelNumberInput label={t('编号中的总页数', 'Printed total')} value={draft.total} min={1} max={999999999} optional={String(pages)} set={(value) => setting('total', value)} />
              <label className="field">{t('计数方式', 'Count by')}<select value={draft.count} onChange={(event) => setting('count', event.target.value)}>
                <option value="selected">{t('仅对所选页连续编号', 'Selected pages')}</option>
                <option value="physical">{t('计入跳过的页', 'Document positions')}</option>
              </select></label>
            </div>
          </details>
          <RunningLabelAppearance draft={draft} setting={setting} />
          {existing.size > 0 && <label className="running-check"><input type="checkbox" checked={clearOutside}
            onChange={(event) => change(() => setClearOutside(event.target.checked))} />{t('清除所选范围外的 FellowEra 页眉页脚', 'Clear FellowEra labels outside the selection')}</label>}
        </fieldset>}
        {output ? <section className="running-label-result">
          <Button className="running-label-edit" icon={Pencil} disabled={Boolean(busy)} onClick={() => { change(focusScope); }}>
            {t('返回设置', 'Edit settings')}</Button>
          <p className="running-preview-info" role="status">{t('预览中的修改页数：{count}', 'Changed pages in preview: {count}', { count: formatNumber(output.changed.length) })}
            {output.size && output.size < draft.size ? t(` · 实际字号 ${output.size} 点`, ` · Fitted to ${output.size} pt`) : ''}</p>
          <DeliveryComparison original={original} copy={output.file} signal={request.current.signal} initialPage={output.page}
            pages={pages} ready={setReady} labels={labels} focusRef={previewRef} initialSplit={0} />
        </section> : examples && <section className="running-label-example" aria-label={t('首末页编号样式', 'First and last labels')}>
          {examples.map(({ page, slots }) => <div key={page}><strong>{t('原第 {page} 页', 'Page {page}', { page: formatNumber(page) })}</strong>
            <span>{slots.filter(Boolean).join(' · ')}</span></div>)}
        </section>}
      </div>
      {remove && selection?.length > 0 && !matchesRemoval && <p className="muted">{removingSequence ?
        t('所选页没有 FellowEra 批次编号。', 'The selected pages have no FellowEra batch numbers.') :
        t('所选页没有 FellowEra 页眉页脚。', 'The selected pages have no FellowEra headers or footers.')}</p>}
      {!remove && !settings && <p className="muted" role="status">{t('请至少输入一处文字，并检查日期和数字设置。',
        'Enter at least one label and review its date and number settings.')}</p>}
    </>}
    {error || sequenceError ? <p className="error-text" role="alert">{error || sequenceError}</p> : null}
    {notice && <p className="muted" role="status">{notice}</p>}
    {busy === 'preview' && <Loader>{t('正在本机准备预览…', 'Preparing the preview on this device…')}</Loader>}
    <div className="dialog-actions">
      {busy === 'preview' ? <Button onClick={() => task.current?.abort()}>{t('停止预览', 'Stop preview')}</Button> :
        <Button disabled={Boolean(busy)} onClick={close}>{t('取消', 'Cancel')}</Button>}
      {output ? <>
        <Button icon={ArrowDownToLine} disabled={!ready || Boolean(busy)} onClick={() => void finish('download')}>{t('下载 PDF 副本', 'Download PDF copy')}</Button>
        <Button icon={Rows3} variant="primary" disabled={!ready || Boolean(busy)} onClick={() => void finish('apply')}>{t('应用到 PDF', 'Apply to PDF')}</Button>
      </> : <Button icon={Eye} variant="primary" disabled={!canPrepare || Boolean(busy)} onClick={() => void preview()}>{t('预览修改', 'Preview changes')}</Button>}
    </div>
  </Dialog>;
}
