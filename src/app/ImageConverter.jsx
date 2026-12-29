import { isCompositionKey } from '../shared/keyboard.js';
import { useEffect, useId, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowUpFromLine, RefreshCw } from 'lucide-react';
import { createWorkerClient } from '../data/client.js';
import { downloadBlob, fitSuggestedFilename } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, DownloadCopyNotice, WaitProgress, sizeLabel, useFocusRequest } from '../shared/ui.jsx';
import { imageConversionAccept, imageConversionFormats, imageConversionLimits, imageConversionQuality,
  imageConversionSetting } from './image-conversion.js';
import './image-converter.css';

function conversionFailure(error, t) {
  switch (error.issue?.code) {
    case 'animation': return t('请选择静态图片，转换器暂不支持动画。', 'Choose a static image. Animated images are unsupported.');
    case 'orientation': return t('此 PNG 或 WebP 包含当前无法保留的旋转或镜像设置。', 'This PNG or WebP has an unsupported rotation or mirror setting.');
    case 'format': return t('请选择 PNG、JPEG 或 WebP 图片。', 'Choose a PNG, JPEG, or WebP image.');
    case 'bytes': return t('请选择不超过 16 MiB 的图片。', 'Choose an image up to 16 MiB.');
    case 'dimensions': return t('请选择不超过 1250 万像素、单边不超过 4096 像素的图片。', 'Choose an image up to 12.5 megapixels and 4096 pixels per side.');
    case 'resized': return t('浏览器无法保留原始像素尺寸。', 'The browser could not keep the original pixel dimensions.');
    case 'input': return t('无法读取这张图片。', 'This image could not be read.');
    case 'encoder': return t('浏览器无法编码所选格式。', 'The browser could not encode the selected format.');
    default: return t('无法转换这张图片。', 'The image could not be converted.');
  }
}

function openConversionWorker() {
  return createWorkerClient(new Worker(new URL('./image-conversion.worker.js', import.meta.url), { type: 'module' }));
}

export function ImageConverter({ initialFile, title, close }) {
  const { direction, t, locale, formatNumber } = useLanguage();
  const [file, setFile] = useState(initialFile);
  const [format, setFormat] = useState('png');
  const [maxEdge, setMaxEdge] = useState('');
  const [quality, setQuality] = useState('');
  const [phase, setPhase] = useState('');
  const [result, setResult] = useState(null);
  const [failure, setFailure] = useState(null);
  const [stopped, setStopped] = useState(false);
  const active = useRef(null);
  const picker = useRef(null);
  const formatField = useRef(null);
  const [convertButton, focusConvert] = useFocusRequest();
  const settingId = useId();
  const formatLabel = t('输出格式', 'Output format');
  const settings = [{ key: 'maxEdge', label: t('图像最长边像素上限', 'Maximum image edge in pixels'),
    value: maxEdge, max: imageConversionLimits.side, change: setMaxEdge, placeholder: t('留空保持尺寸', 'Blank keeps size') }];
  if (format !== 'png') settings.push({ key: 'quality', label: `${t('图片质量', 'Image quality')} (%)`,
    value: quality, max: imageConversionQuality.max, change: setQuality, placeholder: formatNumber(imageConversionQuality.initial) });
  const parsed = Object.fromEntries(settings.map(({ key, value, max }) =>
    [key, imageConversionSetting(value, max, formatNumber)]));
  const fields = settings.map((setting) => ({ ...setting, invalid: Number.isNaN(parsed[setting.key]) }));
  const hasInvalidSettings = fields.some(({ invalid }) => invalid);

  useEffect(() => () => { active.current?.close(); active.current = null; }, []);

  function reset({ reportInterrupted = false } = {}) {
    const worker = active.current;
    active.current = null;
    worker?.close();
    setResult(null);
    setFailure(null);
    setStopped((wasStopped) => reportInterrupted && (wasStopped || Boolean(worker)));
    setPhase('');
  }

  function chooseFile(event) {
    const next = event.currentTarget.files[0];
    event.currentTarget.value = '';
    if (next) { reset(); setFile(next); }
  }

  async function convert(event) {
    event.preventDefault();
    if (active.current || hasInvalidSettings) return;
    const document = event.currentTarget.ownerDocument;
    const startedWithConvertFocus = document.activeElement === convertButton.current;
    reset();
    let worker;
    try { worker = openConversionWorker(); }
    catch (error) { setFailure(error); return; }
    active.current = worker;
    setPhase('preparing');
    try {
      const output = await worker.call('convert', { file, format, settings: parsed }, ({ phase: step }) => {
        if (active.current === worker) setPhase(step);
      });
      if (active.current === worker) setResult(output);
    } catch (error) {
      if (active.current === worker) {
        setFailure(error);
        if (startedWithConvertFocus && document.activeElement === document.body) focusConvert();
      }
    } finally {
      worker.close();
      if (active.current === worker) { active.current = null; setPhase(''); }
    }
  }

  function save() {
    if (!result) return;
    const base = file.name.replace(/\.[^.]+$/, '') || 'image';
    const name = fitSuggestedFilename(base, '-converted.' + imageConversionFormats[format].extension);
    downloadBlob(result.blob, name);
    setResult({ ...result, requestedName: name });
  }

  return <Dialog className="image-converter" dir={direction} title={title} initialFocus={formatField} dismiss={close}>
    <form onSubmit={convert}>
      <div className="image-conversion-source">
        <strong className="clip-text" title={file.name} dir="auto">{file.name}</strong>
        <input type="file" ref={picker} aria-label={t('选择图片文件', 'Choose an image file')} className="sr-only" tabIndex={-1}
          accept={imageConversionAccept} onChange={chooseFile} />
        <Button icon={ArrowUpFromLine} onClick={() => picker.current.click()}>{t('换一张图片', 'Choose another image')}</Button>
      </div>
      <label className="field">{formatLabel}
        <select ref={formatField} value={format} aria-label={formatLabel}
          onChange={(event) => { reset({ reportInterrupted: true }); setFormat(event.target.value); }}>
          {Object.entries(imageConversionFormats).map(([id, option]) => <option value={id} key={id}>{option.label}</option>)}
        </select>
      </label>
      {format === 'jpeg' && <p className="muted">{t('转换为 JPEG 时，透明区域会变为白底。', 'Transparent areas become white in JPEG.')}</p>}
      <div className="image-conversion-options">
        {fields.map(({ key, label, value, max, change, placeholder, invalid }) => {
          const helpId = `${settingId}-${key}`;
          return <label className="field" key={key}>{label}
            <input type="text" inputMode="numeric" dir="ltr" value={value} placeholder={placeholder}
              aria-label={label} aria-invalid={invalid || undefined} aria-describedby={invalid ? helpId : undefined}
              onChange={(event) => { reset({ reportInterrupted: true }); change(event.target.value); }} />
            {invalid && <small id={helpId}>{t('请输入 {min} 至 {max} 之间的整数，或留空。',
              'Enter a whole number from {min} to {max}, or leave it blank.', { min: formatNumber(1), max: formatNumber(max) })}</small>}
          </label>;
        })}
      </div>
      <div aria-live="polite" role="status" data-conversion-phase={phase} className="image-conversion-result">
        {phase && t('正在转换图片…', 'Converting image…')}
        {stopped && t('转换已停止。', 'Conversion stopped.')}
        {result && <><bdi>{formatNumber(result.width)} × {formatNumber(result.height)} px</bdi><span>{sizeLabel(result.blob.size, locale)}</span></>}
        {result?.requestedName && <p className="image-download-notice muted"><DownloadCopyNotice name={result.requestedName} /></p>}
      </div>
      {phase && <WaitProgress phase={phase} label={t('正在转换图片…', 'Converting image…')} />}
      {failure && <p className="error-text" role="alert">{conversionFailure(failure, t)}</p>}
      <div className="dialog-actions">
        {phase ? <Button key="stop" onClick={(event) => { event.preventDefault(); reset(); setStopped(true); focusConvert(); }}>{t('停止', 'Stop')}</Button> :
          <Button key="convert" ref={convertButton} icon={RefreshCw} type="submit" variant="primary"
            onKeyDown={(event) => {
              // Stop restores focus here while Enter can still be held.
              if (isCompositionKey(event)) return;
              if (event.key === 'Enter' && event.repeat) event.preventDefault();
            }}
            disabled={hasInvalidSettings}>{t('转换图片', 'Convert image')}</Button>}
        <Button icon={ArrowDownToLine} onClick={save} disabled={!result}>{t('下载图片', 'Download image')}</Button>
      </div>
    </form>
  </Dialog>;
}
