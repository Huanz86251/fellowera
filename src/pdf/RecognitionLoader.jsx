import { DownloadProgress } from '../shared/DownloadProgress.jsx';
import { Loader } from '../shared/ui.jsx';

// Keep the page or operation in view while the language files are loading.
// Core startup is worker-managed and has no reliable byte count.
export function RecognitionLoader({ ocrLoad, children, ...props }) {
  if (ocrLoad?.phase === 'download') return <DownloadProgress label={children} progress={ocrLoad} />;
  if (ocrLoad) return <Loader phase="ocr-start">{children} · Tesseract.js</Loader>;
  return <Loader {...props}>{children}</Loader>;
}
