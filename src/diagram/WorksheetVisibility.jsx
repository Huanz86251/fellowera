import { useLanguage } from '../shared/locale.jsx';

export function WorksheetVisibility({ page, checked, busy, onChange }) {
  const { t } = useLanguage();
  if (!page || (!checked && !page.hasHiddenRows && !page.hiddenColumns?.length)) return null;
  return <>
    <label className="diagram-check">
      <input type="checkbox" checked={checked} disabled={busy} onChange={event => onChange(event.target.checked)} />
      {t('包含隐藏行和隐藏列', 'Include hidden rows and columns')}
    </label>
    {!checked && (page.hiddenRows?.includes(0) || page.hiddenColumns?.length === page.cells[0].length) &&
      <p role="alert">{t('此范围内没有可见单元格。请选择其他范围。', 'No visible cells in this range. Choose a different range.')}</p>}
  </>;
}
