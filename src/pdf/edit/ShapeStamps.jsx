import { useEffect, useRef, useState } from 'react';
import { ImagePlus } from 'lucide-react';
import { Button } from '../../shared/ui.jsx';
import { canvasPng } from '../../shared/io.js';
import { useLanguage } from '../../shared/locale.jsx';
import { loadSigningFonts, paintSignatureName } from './signature-type.js';

// The native Stamp carries its own transparent appearance, so the recipient
// does not need the fonts used for the localised text or date.
async function stampArtwork(value, color, direction) {
  const text = document.createElement('canvas');
  await loadSigningFonts(value, 'simple');
  if (!paintSignatureName(text, { value, color, direction, style: 'simple' })) throw new Error();
  const canvas = document.createElement('canvas');
  canvas.width = text.width + 128;
  canvas.height = text.height + 96;
  const context = canvas.getContext('2d');
  context.strokeStyle = color;
  context.lineWidth = 10;
  context.lineJoin = 'round';
  context.strokeRect(8, 8, canvas.width - 16, canvas.height - 16);
  context.drawImage(text, 64, 48);
  return { width: canvas.width, height: canvas.height, blob: await canvasPng(canvas), initialWidth: .23, label: value, contents: value };
}

export function ShapeStamps({ place, upload, disabled }) {
  const { locale, direction, t } = useLanguage();
  const active = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const options = [
    [t('已批准', 'Approved'), '#127359'], [t('已拒绝', 'Rejected'), '#b6363c'],
    [t('草稿', 'Draft'), '#495973'], [t('机密', 'Confidential'), '#a0284b'],
    [t('已审阅', 'Reviewed'), '#5058aa'], [new Intl.DateTimeFormat(locale).format(new Date()), '#12648e'],
  ];
  async function select(label, color) {
    setPending(true);
    setError(false);
    try {
      const artwork = await stampArtwork(label, color, direction);
      if (active.current) place(artwork);
    } catch { if (active.current) setError(true); }
    finally { if (active.current) setPending(false); }
  }
  return <>
    <h4>{t('图章', 'Stamps')}</h4>
    <div className="pdf-button-grid edit-stamps">
      {options.map(([label, color]) => <Button key={label} disabled={pending || disabled} onClick={() => select(label, color)}>
        <span style={{ color }}>{label}</span>
      </Button>)}
    </div>
    <Button icon={ImagePlus} disabled={pending || disabled} onClick={upload}>{t('自定义图章', 'Custom stamp')}</Button>
    {error && <p role="alert">{t('无法加载本地字体。', 'The local signing fonts could not be loaded.')}</p>}
  </>;
}
