import { useActionTooltip } from '../shared/ActionTooltip.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { Button } from '../shared/ui.jsx';
import { latexShortcutHint, latexShortcutLabel } from './shortcuts.js';
import { sourceZoomLevels, stepSourceZoom } from './viewPreferences.js';

export function SourceZoomSelect({ percent, change }) {
  const { locale, t } = useLanguage();
  const actionTooltip = useActionTooltip();
  const label = t('源码缩放', 'Source zoom');
  const format = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
  const currentIsLevel = sourceZoomLevels.includes(percent);

  return <select aria-label={label} value={currentIsLevel ? percent : 'legacy'}
    {...actionTooltip({ ...latexShortcutHint('source-zoom-in', t, { locale }), label })}
    onChange={(event) => {
      const value = event.target.value;
      const next = value === 'reset' ? 100 : Number(value);
      if (sourceZoomLevels.includes(next)) change(next);
    }}>
    {!currentIsLevel && <option value="legacy" disabled>{format.format(percent / 100)}</option>}
    {sourceZoomLevels.map((level) => <option key={level} value={level}>{format.format(level / 100)}</option>)}
    <option value="reset">{t('恢复 100%', 'Reset to 100%')}</option>
  </select>;
}

export function SourceZoomControls({ percent, change }) {
  const { t } = useLanguage();
  const smaller = stepSourceZoom(percent, -1);
  const larger = stepSourceZoom(percent, 1);
  const decreaseLabel = t(...latexShortcutLabel('source-zoom-out'));
  const increaseLabel = t(...latexShortcutLabel('source-zoom-in'));
  return <div className="latex-source-zoom" role="group" aria-label={t('源码缩放', 'Source zoom')}>
    <Button className="latex-source-zoom-step" aria-label={decreaseLabel} aria-disabled={smaller === undefined}
      tooltip={{ ...latexShortcutHint('source-zoom-out', t), label: decreaseLabel }}
      onClick={() => { if (smaller !== undefined) change(smaller); }}><span aria-hidden="true">A−</span></Button>
    <SourceZoomSelect percent={percent} change={change} />
    <Button className="latex-source-zoom-step" aria-label={increaseLabel} aria-disabled={larger === undefined}
      tooltip={{ ...latexShortcutHint('source-zoom-in', t), label: increaseLabel }}
      onClick={() => { if (larger !== undefined) change(larger); }}><span aria-hidden="true">A+</span></Button>
  </div>;
}
