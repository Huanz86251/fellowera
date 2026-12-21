import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, Check, Pencil, RotateCcw, Tag } from 'lucide-react';
import { sameSections } from '@embedpdf/engine-core';
import { createWorkerClient } from '../data/client.js';
import { saveCopy } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, Pagination, useFocusRequest } from '../shared/ui.jsx';
import { editPageLabelRange, formatPageLabel, isPhysicalPageLabels, pageLabelAt, standardPageLabels } from './pdf-page-labels.js';
import { LabelNumberInput, labelFileProblem } from './running-label-ui.jsx';
import { usePdfCopySource } from './usePdfCopySource.js';
import './page-labels.css';

const styles = [
  ['decimal', '数字（1, 2, 3）', 'Numbers (1, 2, 3)'],
  ['lowerRoman', '小写罗马数字（i, ii, iii）', 'Lowercase Roman (i, ii, iii)'],
  ['upperRoman', '大写罗马数字（I, II, III）', 'Uppercase Roman (I, II, III)'],
  ['lowerLetters', '小写字母（a, b, c）', 'Lowercase letters (a, b, c)'],
  ['upperLetters', '大写字母（A, B, C）', 'Uppercase letters (A, B, C)'],
  ['prefix', '固定文字', 'Fixed text'],
  ['continue', '延续前一页', 'Continue from the previous page'],
  ['physical', '使用实际页序', 'Use physical page numbers'],
];
const rangeWindow = 8;

function pageLabelWorker() {
  return new Worker(new URL('./page-labels.worker.js', import.meta.url), { type: 'module' });
}

function rangeAt(sections, total, page) {
  const rule = pageLabelAt(sections, page);
  return { first: rule.firstPage + 1, last: sections[sections.indexOf(rule) + 1]?.firstPage ?? total,
    style: rule.style ?? 'prefix', prefix: rule.prefix, start: rule.firstNumber };
}

export function PageLabelsDialog({ filename, page, encrypted, source, loadFile, close, apply, report }) {
  const { t, formatNumber, direction } = useLanguage();
  const arrow = direction === 'rtl' ? '←' : '→';
  const [plan, setPlan] = useState(null);
  const [range, setRange] = useState(null);
  const [stashed, setStashed] = useState(null);
  const [offset, setOffset] = useState(0);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [prepared, setPrepared] = useState(null);
  const [editorHeading, focusEditor] = useFocusRequest();
  const task = useRef(null);

  const { scan, original, error, setError, request } = usePdfCopySource({ encrypted, source, loadFile,
    createWorker: pageLabelWorker, inspectOnly: true,
    onReady: (result) => selectRange(result.sections, result.total, page),
  });
  useEffect(() => () => task.current?.abort(), []);

  const total = scan?.total ?? 0;
  const sections = plan ?? scan?.sections;
  const pendingRange = range !== stashed;
  const proposal = useMemo(() => pendingRange && editPageLabelRange(sections, total, range), [sections, total, range, pendingRange]);
  const changed = useMemo(() => Boolean(plan && !sameSections(plan, scan.sections)), [plan, scan]);
  const canDeliver = changed && !pendingRange && !busy;
  const prefixOnly = range?.style === 'prefix';
  const explicit = range && range.style !== 'continue' && range.style !== 'physical';
  const unavailable = scan && labelFileProblem(t, scan);
  const examples = proposal?.sections && [...new Set([range.first, range.last])].map((target) => [
    target, formatPageLabel(pageLabelAt(proposal.sections, target), target),
  ]);
  const hint = {
    range: t('请输入这个文件内的实际起止页。', 'Enter a first and last physical page in this PDF.'),
    preceding: t('从第 2 页或之后开始，才能延续前一页。', 'Start on page 2 or later to continue from the preceding page.'),
    prefix: t('请输入固定文字，或调整前缀。', 'Enter fixed text or shorten the prefix.'),
    number: t('请调整起始编号或缩短页面范围。', 'Choose a smaller starting number or a shorter range.'),
  }[proposal?.error];

  function selectRange(rules, count, first) {
    const value = rangeAt(rules, count, first);
    setRange(value);
    setStashed(value);
    setOffset(Math.floor(rules.findIndex((rule) => rule.firstPage === value.first - 1) / rangeWindow) * rangeWindow);
  }

  function change(key, value) {
    setRange((current) => ({ ...current, [key]: value }));
    setError('');
    setNotice('');
  }

  function stage(rules, first, message = '') {
    setPlan(rules);
    selectRange(rules, total, first);
    setPrepared(null);
    setError('');
    setNotice(message);
  }

  async function finish(action) {
    if (!canDeliver || task.current) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, request.current.signal]);
    task.current = controller;
    setBusy(prepared ? action : 'prepare');
    setError('');
    setNotice('');
    try {
      let file = prepared;
      if (!file) {
        const worker = createWorkerClient(pageLabelWorker(), 'Navigation label preparation stopped. Try the same ranges again.');
        const stop = () => worker.close();
        signal.addEventListener('abort', stop, { once: true });
        try {
          const model = await worker.call('prepare', { file: original, original: source.file, sections });
          signal.throwIfAborted();
          if (model.status !== 'ready') throw new Error(labelFileProblem(t, model) ||
            t('无法准备此 PDF。', 'Unable to prepare this PDF.'));
          if (model.total !== total) throw new Error(t('PDF 的总页数发生了变化。', 'The PDF page count changed.'));
          file = new Blob([model.bytes], { type: 'application/pdf' });
          setPrepared(file);
        } finally {
          signal.removeEventListener('abort', stop);
          stop();
        }
      }
      signal.throwIfAborted();
      setBusy(action);
      if (action === 'apply') await apply(file, original.size, signal, setError);
      else {
        const name = filename.replace(/\.pdf$/iu, '') + '-navigation-labels.pdf';
        await saveCopy(name, file.size, () => file, signal);
        if (!signal.aborted) report(t('已下载带导航页标的 PDF。', 'Downloaded the PDF with navigation labels.'));
      }
    } catch (issue) {
      if (!request.current.signal.aborted) {
        if (controller.signal.aborted) setNotice(t('已停止准备。分段设置已保留。', 'Preparation stopped. Your staged ranges are still available.'));
        else setError(issue.message);
      }
    } finally {
      task.current = null;
      if (!request.current.signal.aborted) setBusy('');
    }
  }

  return <Dialog className="page-labels-dialog" wide dir={direction} title={t('阅读器页码标签', 'Reader page labels')}
    description={t('给封面、正文或附录设定页标。阅读时可按页标跳转，原页面画面会保留。', 'Name the cover, body, or appendix for quick navigation. The page artwork stays intact.')}
    dismiss={busy === 'apply' ? () => {} : close}>
    {!scan && !error && <Loader>{t('正在读取导航页标…', 'Reading navigation labels…')}</Loader>}
    {unavailable && <p className="error-text" role="status">{unavailable}</p>}
    {sections && range && <>
      <div className="page-labels-layout">
        <section className="page-labels-list" aria-label={t('分段一览', 'Label ranges')}>
          <div className="page-labels-summary"><h3>{t('分段一览', 'Label ranges')}</h3><span>{t('{count} 页', '{count} pages', { count: formatNumber(total) })}</span></div>
          <ul>{sections.slice(offset, offset + rangeWindow).map((rule, index) => {
            const first = rule.firstPage + 1;
            const last = sections[offset + index + 1]?.firstPage ?? total;
            const firstLabel = formatPageLabel(rule, first);
            const lastLabel = formatPageLabel(rule, last);
            const positions = first === last ? '#' + formatNumber(last) : '#' + formatNumber(first) + '–#' + formatNumber(last);
            return <li key={first}><Button icon={Pencil} aria-current={stashed.first === first ? 'true' : undefined}
              disabled={Boolean(pendingRange || busy)} onClick={() => {
              selectRange(sections, total, first);
              focusEditor();
            }}><span><small>{positions}</small><bdi>{firstLabel || '∅'}</bdi>
              {lastLabel !== firstLabel && <><span aria-hidden="true"> {arrow} </span><bdi>{lastLabel || '∅'}</bdi></>}</span></Button></li>;
          })}</ul>
          {sections.length > rangeWindow && <Pagination offset={offset} size={rangeWindow} total={sections.length} onChange={setOffset}
            countLabel={t('个分段', 'ranges')} />}
        </section>
        <section className="page-labels-range" aria-labelledby="page-label-range-heading">
          <h3 id="page-label-range-heading" tabIndex={-1} ref={editorHeading}>{t('设置一个范围', 'Set a range')}</h3>
          <fieldset disabled={Boolean(busy)} className="page-labels-fields">
            <LabelNumberInput label={t('实际起始页', 'First physical page')} value={range.first} min={1} max={total} set={(value) => change('first', value)} />
            <LabelNumberInput label={t('实际结束页', 'Last physical page')} value={range.last} min={1} max={total} set={(value) => change('last', value)} />
            <label className="field page-labels-style">{t('页标样式', 'Label style')}<select value={range.style} onChange={(event) => change('style', event.target.value)}>
              {styles.map(([value, zh, en]) => <option key={value} value={value}>{t(zh, en)}</option>)}
            </select></label>
            {explicit && <label className={'field' + (prefixOnly ? ' page-labels-style' : '')}>{prefixOnly ? t('文字', 'Text') : t('前缀（可选）', 'Prefix (optional)')}
              <input type="text" dir="auto" value={range.prefix} maxLength={160} placeholder={t('例如 A-', 'e.g. A-')} onChange={(event) => change('prefix', event.target.value)} /></label>}
            {explicit && !prefixOnly && <LabelNumberInput label={t('起始编号', 'Starting number')} value={range.start}
              min={1} set={(value) => change('start', value)} />}
          </fieldset>
          {examples && <div className="page-labels-examples" aria-label={t('页标预览', 'Label preview')}>
            {examples.map(([target, label]) => <span key={target}>#{formatNumber(target)} <span aria-hidden="true">{arrow}</span> <bdi>{label || '∅'}</bdi></span>)}
          </div>}
          {hint && <p className="error-text" role="status">{hint}</p>}
          <div className="page-labels-actions">
            <Button icon={Check} disabled={!examples || Boolean(busy)} onClick={() => stage(proposal.sections, range.first,
              t('已暂存此范围，可以继续设置其他范围。', 'Range staged. You can set another range.'))}>{t('暂存此范围', 'Stage range')}</Button>
            {pendingRange && <Button disabled={Boolean(busy)} onClick={() => setRange(stashed)}>{t('撤回范围更改', 'Revert range changes')}</Button>}
          </div>
        </section>
      </div>
      <div className="page-labels-actions page-labels-resets">
        <Button icon={RotateCcw} disabled={Boolean(busy) || isPhysicalPageLabels(sections) && !pendingRange}
          onClick={() => stage(standardPageLabels, 1)}>{t('全部恢复为实际页序', 'Use physical numbers throughout')}</Button>
        <Button disabled={Boolean(busy) || !changed && !pendingRange}
          onClick={() => stage(scan.sections, page)}>{t('恢复文件中的页标', 'Restore labels from the file')}</Button>
      </div>
      {notice && <p className="muted" role="status">{notice}</p>}
      {busy && <Loader>{t('正在本机准备 PDF…', 'Preparing the PDF on this device…')}</Loader>}
      <div className="dialog-actions">
        {busy === 'prepare' && <Button onClick={() => task.current?.abort()}>{t('停止准备', 'Stop preparation')}</Button>}
        <Button icon={ArrowDownToLine} disabled={!canDeliver} onClick={() => finish('download')}>{t('下载 PDF 副本', 'Download labelled PDF copy')}</Button>
        <Button className="primary" icon={Tag} disabled={!canDeliver} onClick={() => finish('apply')}>{t('应用到 PDF', 'Apply to PDF')}</Button>
      </div>
    </>}
    {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
  </Dialog>;
}
