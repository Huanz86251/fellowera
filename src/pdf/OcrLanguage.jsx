import { useLanguage } from '../shared/locale.jsx';
import { ocrLanguageNames, ocrLanguages, ocrModelCodes, ocrSelection } from './ocr-languages.js';

export function OcrLanguage({ value, change, disabled, label: customLabel, children }) {
  const { t, locale } = useLanguage();
  const label = customLabel ?? t('识别语言', 'Recognition language');
  const additional = t('附加语言', 'Additional language');
  const names = ocrLanguageNames(t, locale);
  const [primary, secondary = ''] = !value || ocrLanguages.includes(value) ? [value] : ocrSelection(value);
  const collator = new Intl.Collator(locale);
  const options = (codes) => [...codes].sort((a, b) => collator.compare(names[a], names[b]))
    .map((code) => <option key={code} value={code}>{names[code]}</option>);
  return <div style={{ minWidth: 0 }}>
    <label className="field">{label}
      <select aria-label={label} value={primary} disabled={disabled} onChange={(event) => change(event.target.value)}>
        {options(ocrLanguages)}
        {children}
      </select>
    </label>
    {ocrModelCodes.includes(primary) && <label className="field">{additional}
      <select aria-label={additional} value={secondary} disabled={disabled}
        onChange={(event) => change([primary, event.target.value].filter(Boolean).join('+'))}>
        <option value="">—</option>
        {options(ocrModelCodes.filter((code) => code !== primary))}
      </select>
    </label>}
  </div>;
}
