import { useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowDownToLine, Droplets, Eye, Image, Type } from 'lucide-react';
import { saveCopy } from '../shared/io.js';
import { pastePageRange } from './delivery.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, DiagnosticDetails, Loader, Segmented, number, useBlobUrl, useFocusRequest } from '../shared/ui.jsx';
import { DeliveryComparison } from './DeliveryComparison.jsx';
import { processPhotoFile } from './edit/photo-processor.js';
import { isPhotoInput, photoInputAccept } from './edit/photo-settings.js';
import { reusablePdfProcessor, runPdfTask } from './pdf-task-client.js';
import { LabelNumberInput, labelFileProblem } from './running-label-ui.jsx';
import { runningLabelRange } from './running-labels.js';
import { usePdfCopyOperation } from './usePdfCopyOperation.js';
import { usePdfCopySource } from './usePdfCopySource.js';
import { usePdfExtractionSource } from './usePdfExtractionSource.js';
import { defaultWatermark, watermarkPageLimit, watermarkPages, watermarkSettings } from './watermark.js';
import { WatermarkPlacement } from './WatermarkPlacement.jsx';

const labels = { section: ['核对水印后的 PDF', 'Review the watermarked PDF'], copy: ['修改后', 'Updated'],
  divider: ['对照水印修改前后', 'Compare pages before and after the watermark'] };
const positions = [
  ['左上', 'Top left'], ['上方居中', 'Top center'], ['右上', 'Top right'],
  ['左侧居中', 'Middle left'], ['页面中央', 'Center'], ['右侧居中', 'Middle right'],
  ['左下', 'Bottom left'], ['下方居中', 'Bottom center'], ['右下', 'Bottom right'],
];
const makeWorker = reusablePdfProcessor(() => new Worker(new URL('./watermark.worker.js', import.meta.url), { type: 'module' }));
const titleFor = ({ settings }) => settings.kind === 'text' ? settings.text.split('\n')[0] : settings.imageName;

export function WatermarkDialog(props) {
  const [attempt, setAttempt] = useState(0);
  return <WatermarkSource key={attempt} {...props} retry={() => setAttempt(attempt + 1)} />;
}

function WatermarkSource({ source, loadFile, encrypted, retry, actions, ...props }) {
  const { t } = useLanguage();
  const { scan, original, error } = usePdfCopySource({ encrypted, source, loadFile, createWorker: makeWorker, inspectOnly: true });
  if (scan?.status === 'ready' && original) return <WatermarkWorkspace {...props} source={source} original={original} scan={scan} actions={actions} />;
  const message = error || (scan && (labelFileProblem(t, scan) || t('无法读取此 PDF 的水印。', 'This PDF could not be checked for watermarks.')));
  return <>
    {message ? <p role="alert" className="error-text">{message}</p> : <Loader>{t('正在读取本机 PDF…', 'Reading the local PDF…')}</Loader>}
    {error && actions && createPortal(<Button variant="primary" onClick={retry}>{t('重试', 'Retry')}</Button>, actions)}
  </>;
}

function WatermarkWorkspace({ filename, source, original, scan, page, actions, apply, report }) {
  const { t, formatNumber } = useLanguage();
  const initialDraft = () => ({ ...defaultWatermark, text: t('草稿', 'DRAFT') });
  const [draft, setDraft] = useState(initialDraft);
  const [group, setGroup] = useState(null), [remove, setRemove] = useState(false);
  const [scope, setScope] = useState(scan.total > watermarkPageLimit ? 'current' : 'all');
  const [range, setRange] = useState(String(page)), [parity, setParity] = useState('all');
  const [photo, setPhoto] = useState(null);
  const [glyphDiagnostic, setGlyphDiagnostic] = useState('');
  const glyphAlertId = useId();
  const [glyphAlert, focusGlyphAlert] = useFocusRequest(), [imageInput, focusImageInput] = useFocusRequest();
  const [output, setOutput] = useState(null), [ready, setReady] = useState(false);
  const [previewRef, focusPreview] = useFocusRequest(), [settingsRef, focusSettings] = useFocusRequest();
  const [renderAttempt, setRenderAttempt] = useState(0);
  const { busy, error, setError, run, stop } = usePdfCopyOperation(source.signal);
  const { opened, sourceError, locked } = usePdfExtractionSource({ source, loadFile: () => original, attempt: renderAttempt });
  const picture = useBlobUrl(photo);
  const selection = watermarkPages(scope === 'all' ? 'all' : scope === 'current' ? String(page) : range, scan.total, parity);
  const actual = remove ? selection?.filter((index) => group.pages.includes(index)) : selection;
  const sample = actual?.includes(page) ? page : actual?.[0] ?? page;
  const settings = remove ? null : watermarkSettings(draft);
  const canPrepare = actual?.length && (remove || settings && (draft.kind === 'text' || photo || group?.settings.kind === 'image'));
  const outputName = filename.replace(/\.pdf$/iu, '') + (remove ? '-watermark-removed.pdf' : '-watermarked.pdf');
  const preset = positions.findIndex((_, index) => draft.x === index % 3 * 50 && draft.y === Math.floor(index / 3) * 50);

  function setting(key, value) {
    setDraft((old) => ({ ...old, [key]: value }));
    if (key === 'text') setGlyphDiagnostic('');
    setError('');
  }
  function useImageInstead() {
    setting('kind', 'image');
    focusImageInput();
  }
  function position(x, y) { setDraft((old) => ({ ...old, x, y })); setError(''); }
  function chooseGroup(id) {
    const existing = scan.groups.find((entry) => entry.id === id);
    setGroup(existing ?? null);
    setRemove(false); setPhoto(null); setError(''); setGlyphDiagnostic('');
    setDraft({ ...initialDraft(), ...existing?.settings });
    setScope(existing ? 'range' : scan.total > watermarkPageLimit ? 'current' : 'all');
    setRange(existing ? runningLabelRange(existing.pages) : String(page));
    setParity('all');
  }
  function choosePhoto(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!isPhotoInput(file)) { setError(t('请选择 PNG、JPG、WebP 或 AVIF 图片。', 'Choose a PNG, JPG, WebP or AVIF image.')); return; }
    run('photo', async (signal) => {
      const prepared = await processPhotoFile(file, undefined, { format: 'png' }, signal);
      signal.throwIfAborted();
      const name = file.name.replace(/[\u0000-\u001f\u007f-\u009f]/gu, '').trim().slice(0, 160);
      setPhoto(prepared.blob);
      setting('imageName', name || t('水印图片', 'Watermark image'));
    });
  }
  function preview() {
    if (!canPrepare || busy) return;
    run('preview', async (signal) => {
      setGlyphDiagnostic('');
      const result = await runPdfTask(makeWorker, 'The watermark processor stopped. Retry the preview.', 'prepare',
        { file: original, original: source.file, id: group?.id, settings, photo, remove, selected: selection, base: document.baseURI }, signal);
      if (result.status === 'missing-glyphs') {
        setGlyphDiagnostic(result.diagnostic);
        focusGlyphAlert();
        return;
      }
      if (result.status !== 'ready') {
        setError(labelFileProblem(t, result) || t('所选页面找不到此水印。请重新选择。', 'The selected pages do not contain this watermark. Choose another range.'));
        return;
      }
      const file = new File([result.bytes], outputName, { type: 'application/pdf' });
      setReady(false); setOutput({ file, sample, changed: result.changed.length, fitted: result.fitted });
      focusPreview();
    });
  }
  function download() {
    return run('download', async (signal) => {
      await saveCopy(outputName, output.file.size, () => output.file, signal);
      report(t('已准备好下载 PDF。', 'The PDF is ready to download.'));
    });
  }

  return <>
    {!output && <div className="watermark-workspace">
      <div className="watermark-settings">
        <h3 ref={settingsRef} tabIndex={-1}>{t('水印设置', 'Watermark settings')}</h3>
        {scan.groups.length > 0 && <label className="field">{t('选择水印', 'Choose watermark')}
          <select disabled={Boolean(busy)} value={group?.id ?? 'new'} onChange={(event) => chooseGroup(event.target.value)}>
            <option value="new">{t('添加新水印', 'Add a new watermark')}</option>
            {scan.groups.map((entry) => <option key={entry.id} value={entry.id}>
              {titleFor(entry).slice(0, 68)} · {t(`${number(entry.pages.length)} 页`, `${number(entry.pages.length)} pages`)}
            </option>)}
          </select>
        </label>}
        {group && <Segmented label={t('已有水印操作', 'Existing watermark action')} value={remove ? 'remove' : 'update'}
          onChange={(id) => { setRemove(id === 'remove'); setError(''); }}
          items={[{ id: 'update', label: t('更新', 'Update'), disabled: Boolean(busy) },
            { id: 'remove', label: t('移除', 'Remove'), disabled: Boolean(busy) }]} />}
        {!remove && <fieldset className="watermark-fieldset" disabled={Boolean(busy)}>
          <Segmented value={draft.kind} label={t('水印类型', 'Watermark type')} onChange={(kind) => setting('kind', kind)}
            items={[{ id: 'text', label: t('文字', 'Text'), icon: Type }, { id: 'image', label: t('图片', 'Image'), icon: Image }]} />
          {draft.kind === 'text' ? <>
            <label className="field">{t('水印文字', 'Watermark text')}
              <textarea dir="auto" rows={2} maxLength={320} value={draft.text} onChange={(event) => setting('text', event.target.value)}
                aria-invalid={glyphDiagnostic ? true : undefined} aria-describedby={glyphDiagnostic ? glyphAlertId : undefined} />
            </label>
            {glyphDiagnostic && <div className="watermark-glyph-recovery">
              <p id={glyphAlertId} ref={glyphAlert} tabIndex={-1} role="alert" className="error-text">
                {t('本机水印字体无法绘制一个或多个字符。请修改文字或改用图片。',
                  'The local watermark font cannot draw one or more characters. Edit the text or use an image.')}
              </p>
              <Button icon={Image} onClick={useImageInstead}>{t('改用图片', 'Use an image instead')}</Button>
              <DiagnosticDetails label={t('技术详情', 'Technical details')} message={glyphDiagnostic} />
            </div>}
          </> : <div className="watermark-image-input">
            {picture && <img src={picture} alt={t('所选水印图片', 'Selected watermark image')} />}
            <label className="field">{t(draft.imageName ? '替换图片' : '选择图片', draft.imageName ? 'Replace image' : 'Choose image')}
              <input ref={imageInput} type="file" accept={photoInputAccept} onChange={choosePhoto} />
            </label>
            {draft.imageName && <p className="muted">{draft.imageName}</p>}
          </div>}
          <div className="watermark-fields">
            {draft.kind === 'text' ? <>
              <LabelNumberInput label={t('字号（点）', 'Text size (pt)')} value={draft.size} min={6} max={350} step="any" set={(value) => setting('size', value)} />
              <label className="field">{t('文字颜色', 'Text color')}<input type="color" value={draft.color} onChange={(event) => setting('color', event.target.value)} /></label>
            </> : <LabelNumberInput label={t('图片宽度（占页宽 %）', 'Image width (% of page)')} value={draft.width} min={2} max={100}
              step="any" set={(value) => setting('width', value)} />}
            <LabelNumberInput label={t('不透明度（%）', 'Opacity (%)')} value={draft.opacity} min={1} max={100} step="any" set={(value) => setting('opacity', value)} />
            <LabelNumberInput label={t('顺时针旋转（°）', 'Clockwise rotation (°)')} value={draft.angle} min={-180} max={180} step="any"
              set={(value) => setting('angle', value)} />
            <label className="field">{t('与页面内容的层次', 'Layer')}
              <select value={draft.layer} onChange={(event) => setting('layer', event.target.value)}>
                <option value="front">{t('在页面内容上方', 'Over page content')}</option>
                <option value="behind">{t('在页面内容下方', 'Behind page content')}</option>
              </select>
            </label>
          </div>
          {draft.layer === 'behind' && <p className="muted">{t('页面上的不透明背景可能盖住水印。', 'Opaque page artwork can cover the watermark.')}</p>}
        </fieldset>}
        <fieldset className="watermark-scope" disabled={Boolean(busy)}>
          <legend>{t('作用页面', 'Pages to change')}</legend>
          <div className="watermark-fields">
            <label className="field">{t('页范围', 'Page scope')}<select value={scope} onChange={(event) => { setScope(event.target.value); setError(''); }}>
              <option value="all">{t('全部页面', 'All pages')}</option>
              <option value="current">{t('当前页', 'Current page')} ({formatNumber(page)})</option>
              <option value="range">{t('指定页码', 'Custom range')}</option>
            </select></label>
            <label className="field">{t('奇偶页', 'Page parity')}<select value={parity} onChange={(event) => { setParity(event.target.value); setError(''); }}>
              <option value="all">{t('奇偶页都包括', 'Odd and even pages')}</option>
              <option value="odd">{t('仅奇数页', 'Odd pages')}</option>
              <option value="even">{t('仅偶数页', 'Even pages')}</option>
            </select></label>
          </div>
          {scope === 'range' && <label className="field">{t('实际页序', 'Physical page numbers')}
            <input value={range} onPaste={pastePageRange} placeholder="2, 5–8" onChange={(event) => { setRange(event.target.value); setError(''); }} />
          </label>}
          <p className="watermark-count" role="status">{actual?.length ?
            t('选中 {count} 页，共 {total} 页', '{count} of {total} pages selected', {
              count: formatNumber(actual.length), total: formatNumber(scan.total),
            }) :
            t('请选择有效页码，每次最多 1,200 页。', 'Choose a matching range of up to 1,200 pages.')}</p>
          {group && !remove && <p className="muted">{t('更新后，此水印只会出现在新选中的页。', 'The updated watermark will appear on the new selection.')}</p>}
        </fieldset>
      </div>
      {!remove && <fieldset className="watermark-placement" disabled={Boolean(busy)}>
        <legend>{t('页面位置', 'Position on the page')}</legend>
        <WatermarkPlacement reader={opened} pageNumber={sample} x={Number(draft.x) || 0} y={Number(draft.y) || 0} change={position}
          disabled={Boolean(busy)} signal={source.signal}
          problem={sourceError || (locked ? t('此文件限制页面预览。', 'The source restricts the placement preview.') : '')} />
        {sourceError && <Button onClick={() => setRenderAttempt(renderAttempt + 1)}>{t('重画示例页', 'Retry sample page')}</Button>}
        <label className="field">{t('预设位置', 'Placement preset')}<select value={preset} onChange={(event) => {
          const index = Number(event.target.value);
          if (index >= 0) position(index % 3 * 50, Math.floor(index / 3) * 50);
        }}>
          <option value={-1}>{t('自定义位置', 'Custom position')}</option>
          {positions.map((value, index) => <option value={index} key={value[1]}>{t(...value)}</option>)}
        </select></label>
        <div className="watermark-fields">
          <LabelNumberInput label={t('横向位置（%）', 'Horizontal position (%)')} value={draft.x} min={0} max={100} step="any" set={(value) => setting('x', value)} />
          <LabelNumberInput label={t('纵向位置（%）', 'Vertical position (%)')} value={draft.y} min={0} max={100} step="any" set={(value) => setting('y', value)} />
        </div>
      </fieldset>}
    </div>}
    {output && <>
      <p role="status">{t('已修改页数：{count}', 'Pages changed: {count}', { count: formatNumber(output.changed) })}
        {output.fitted > 0 && <> · {t('为适应页面而缩小水印的页数：{count}', 'Pages with a watermark resized to fit: {count}', {
          count: formatNumber(output.fitted),
        })}</>}</p>
      <DeliveryComparison original={original} copy={output.file} reader={opened} signal={source.signal} initialPage={output.sample}
        pages={scan.total} ready={setReady} labels={labels} focusRef={previewRef} initialSplit={0} />
    </>}
    {error && <p role="alert" className="error-text">{error}</p>}
    {['photo', 'preview'].includes(busy) && <Loader>{busy === 'photo' ?
      t('正在处理水印图片…', 'Preparing the watermark image…') : t('正在本机生成 PDF 预览…', 'Preparing the PDF preview locally…')}</Loader>}
    {actions && createPortal(<>
      {['photo', 'preview'].includes(busy) ? <Button onClick={stop}>{t('停止', 'Stop')}</Button> : output ? <>
        <Button disabled={Boolean(busy)} onClick={() => { setOutput(null); setReady(false); setError(''); focusSettings(); }}>{t('调整设置', 'Change settings')}</Button>
        <Button icon={ArrowDownToLine} variant={apply ? '' : 'primary'} disabled={!ready || Boolean(busy)} onClick={download}>
          {t('下载 PDF', 'Download PDF')}</Button>
        {apply && <Button variant="primary" disabled={!ready || Boolean(busy)} onClick={() => run('apply', (signal) =>
          apply(output.file, original.size, output.changed, output.sample, signal, setError))}>
          {t('在编辑器中应用', 'Apply in editor')}</Button>}
      </> : <Button icon={remove ? Eye : Droplets} variant="primary" disabled={!canPrepare || Boolean(busy)} onClick={preview}>
        {remove ? t('预览移除结果', 'Preview removal') : t('预览水印结果', 'Preview watermark')}</Button>}
    </>, actions)}
  </>;
}
