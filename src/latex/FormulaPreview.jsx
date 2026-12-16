import { useEffect, useRef, useState } from 'react';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { useLanguage } from '../shared/locale.jsx';
import { previewMathCurrency } from './mathPalette.js';

export default function FormulaPreview({ value, compact = false, inline = false, showHint = true }) {
  const { t } = useLanguage();
  const target = useRef(null);
  const [status, setStatus] = useState('');
  useEffect(() => {
    const output = target.current;
    output.replaceChildren();
    setStatus('');
    if (!value) return;
    if (value.length > 3500) {
      setStatus('long');
      return;
    }
    const timer = setTimeout(() => {
      try {
        katex.render(previewMathCurrency(value), output, {
          displayMode: !inline, output: 'htmlAndMathml', throwOnError: true,
          trust: false, maxExpand: 200, maxSize: 8, strict: 'ignore',
        });
        setStatus('rendered');
      } catch {
        setStatus('unsupported');
      }
    }, 140);
    return () => clearTimeout(timer);
  }, [value, inline]);

  const hint = status === 'long' || status === 'unsupported';
  return <div className={'latex-formula-fast' + (compact ? ' latex-formula-compact' : '')}
    hidden={Boolean(value) && !showHint && status !== 'rendered'}
    aria-hidden={compact || undefined} aria-label={compact ? undefined : t('公式即时预览', 'Live formula preview')}>
    <div ref={target} className="latex-formula-typeset" />
    {!value && <p>{t('输入公式或选一个公式模板后会在这里显示。', 'Type math or choose a pattern to preview it here.')}</p>}
    {showHint && hint && <p role="status">{status === 'long'
      ? t('此公式较长，可插入后通过项目编译查看。', 'This formula is long. Insert it to preview with the project compiler.')
      : t('即时预览暂不能渲染这段公式。项目自定义命令可插入后再编译。', 'The quick preview cannot render this yet. Insert and compile to use your project macros.')}</p>}
  </div>;
}
