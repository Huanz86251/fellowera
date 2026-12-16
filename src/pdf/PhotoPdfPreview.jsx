import { GeneratedPdfPreview } from './GeneratedPdfPreview.jsx';
import { number } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { recognitionPreviewLimit } from './ocr.js';

export function PhotoPdfPreview({ result, signal, focusRef }) {
  const { t } = useLanguage();
  const recognizedCount = result.recognized?.filter(Boolean).length;
  return <GeneratedPdfPreview file={result.blob} total={result.pages} initialUrl={result.previewUrl} signal={signal} focusRef={focusRef} className="photo-pdf-result"
    caption={(page) => t('实际 PDF 页面：', 'Actual PDF page: ') + result.photoNames[page - 1]}>
    {(page) => {
      if (!result.recognized) return null;
      const recognized = result.recognized[page - 1];
      return <details className="photo-pdf-ocr-review">
        <summary>{t('查看本页识别文字', 'Review recognized text on this page')}</summary>
        <p className="muted">{t('在 ' + number(result.pages) + ' 页中识别到 ' + number(recognizedCount) + ' 页文字。',
          'Text found on ' + number(recognizedCount) + ' of ' + number(result.pages) + ' pages.')}</p>
        {recognized ? <pre tabIndex={0} aria-label={t('识别文字', 'Recognized text')}>{recognized.slice(0, recognitionPreviewLimit)}</pre> :
          <p>{t('这页没有识别到文字。', 'No text found on this page.')}</p>}
        {recognized?.length > recognitionPreviewLimit && <p>{t('此处仅显示开头。打开 PDF 可选择其余文字。',
          'This preview shows the beginning. Open the PDF to select the remaining text.')}</p>}
      </details>;
    }}
  </GeneratedPdfPreview>;
}
