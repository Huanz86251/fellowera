import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Dialog, Loader, number, useFocusRequest } from '../../shared/ui.jsx';
import { useLanguage } from '../../shared/locale.jsx';
import { DeliveryComparison } from '../DeliveryComparison.jsx';
import { usePdfRequest } from '../usePdfValue.js';
import { PagePlacementPreview } from './PagePlacementPreview.jsx';
import {
  appearancePreviewBounds, commonAppearanceValue, formAppearanceHasMark, formAppearanceHasText,
  formAppearancePlan, formBorderStyles, formMarkStyles,
} from './form-appearance.js';
import { fieldLabel } from './form-values.js';
import { pageKey } from './session.js';
import './form-appearance.css';

const comparisonLabels = {
  section: ['字段外观对照', 'Field appearance comparison'],
  copy: ['修改后', 'Edited'],
  divider: ['字段外观对照滑块', 'Field appearance comparison slider'],
  region: ['查看修改区域', 'Show styled area'],
};
const borders = [
  ['实线', 'Solid'], ['虚线', 'Dashed'], ['浮雕', 'Beveled'], ['凹陷', 'Inset'], ['下划线', 'Underline'],
];
const marks = [
  ['勾号', 'Check'], ['叉号', 'Cross'], ['星形', 'Star'], ['圆形', 'Circle'], ['方形', 'Square'], ['菱形', 'Diamond'],
];
const fontLabel = (name) => name.replace(/-/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());

function ColorSetting({ label, value, fallback, clearLabel, disabled, change, inputRef }) {
  const { t } = useLanguage();
  return <div className="form-appearance-color">
    <label className="field">{label}
      <input ref={inputRef} type="color" value={value ?? fallback} disabled={disabled}
        onChange={(event) => change(event.target.value)} />
    </label>
    {value === undefined && <small className="muted">{t('各位置不同', 'Mixed')}</small>}
    {clearLabel && <label className="check-label">
      <input type="checkbox" checked={value === null} disabled={disabled}
        onChange={(event) => change(event.target.checked ? null : fallback)} />{clearLabel}
    </label>}
  </div>;
}

function NumberSetting({ label, value, disabled, invalid, change }) {
  const { t } = useLanguage();
  const display = Number.isFinite(value) ? Number(value.toFixed(4)) : value;
  return <label className="field">{label}
    <input value={display ?? ''} inputMode="decimal" disabled={disabled} aria-invalid={invalid || undefined}
      placeholder={value === undefined ? t('各位置不同', 'Mixed') : undefined}
      onChange={(event) => change(event.target.value)} />
  </label>;
}

export function FormAppearanceDialog({ widget, placements, pages, page, fonts, source, ready, render, revision,
  busy, dismiss, prepare, apply }) {
  const { t } = useLanguage();
  const [scope, setScope] = useState('one');
  const [draft, setDraft] = useState({});
  const [request, setRequest] = useState(null);
  const [error, setError] = useState('');
  const [first, focusFirst] = useFocusRequest();
  const [comparisonRef, focusComparison] = useFocusRequest();
  const target = useMemo(() => scope === 'linked' ? placements : [widget], [scope, placements, widget]);
  const plan = useMemo(() => formAppearancePlan(target, draft), [target, draft]);
  const review = usePdfRequest(request, source.signal, (signal) => prepare(request.plan, signal, true));
  const prepared = review.value;
  const [comparisonReady, markComparisonReady] = useState(false);
  const openComparison = useRef(false);
  useEffect(focusFirst, [focusFirst]);
  useEffect(() => {
    if (!comparisonReady || !openComparison.current) return;
    openComparison.current = false;
    focusComparison();
  }, [comparisonReady, focusComparison]);

  const regions = useMemo(() => {
    const regions = new Map();
    const numbers = new Map(pages.map((entry) => [pageKey(entry.ref), entry.index + 1]));
    for (const { widget } of plan.changes) {
      const number = numbers.get(pageKey(widget.page));
      if (!number) continue;
      if (!regions.has(number)) regions.set(number, []);
      regions.get(number).push(widget);
    }
    return regions;
  }, [pages, plan]);
  const crop = useCallback((viewport, number) => {
    const widgets = regions.get(number);
    return widgets?.length ? appearancePreviewBounds(pages[number - 1], widgets, viewport) : undefined;
  }, [pages, regions]);
  const changedPages = [...regions.keys()].sort((a, b) => a - b);
  const initialPage = changedPages.includes(page.index + 1) ? page.index + 1 : changedPages[0];
  const value = (key) => Object.hasOwn(draft, key) ? draft[key] : commonAppearanceValue(target, key);
  const font = value('fontFamily');
  const size = value('fontSize');
  const automatic = size === 0;
  const hasText = formAppearanceHasText(widget.fieldInfo.kind);
  const hasMark = formAppearanceHasMark(widget.fieldInfo.kind);
  const canAlign = hasText && widget.fieldInfo.kind !== 'pushbutton';
  const families = (fonts.value?.fonts ?? []).filter(({ canChoose }) => canChoose).map(({ name }) => name);
  const disabled = Boolean(busy);
  const actionable = !plan.issue && plan.changes.length > 0 && !disabled;

  function clearPreview() {
    openComparison.current = false;
    setRequest(null);
    markComparisonReady(false);
    setError('');
  }
  function change(patch) {
    clearPreview();
    setDraft((previous) => ({ ...previous, ...patch }));
  }
  function borderColor(color) {
    if (color === null) change({ color: null, strokeWidth: '0' });
    else change({ color, ...(Number(value('strokeWidth')) === 0 && { strokeWidth: '1' }) });
  }
  function scopeChanged(next) {
    clearPreview();
    setScope(next);
  }
  function startPreview() {
    openComparison.current = true;
    markComparisonReady(false);
    setError('');
    setRequest({ plan });
  }
  return <Dialog wide className="form-appearance-dialog" title={t('字段外观', 'Field appearance')}
    dismiss={() => { if (!disabled) dismiss(); }}>
    <div className="form-appearance-heading">
      <strong>{fieldLabel(widget.fieldInfo)}</strong>
      <span className="muted">{t('第 ' + number(page.index + 1) + ' 页', 'Page ' + number(page.index + 1))}</span>
    </div>
    <div className="form-appearance-workspace">
      <div className="form-appearance-controls">
        {placements.length > 1 && <label className="field">{t('应用范围', 'Apply to')}
          <select ref={first} value={scope} disabled={disabled} onChange={(event) => scopeChanged(event.target.value)}>
            <option value="one">{t('这一处', 'This placement')}</option>
            <option value="linked">{t('全部 ' + number(placements.length) + ' 处联动位置', 'All ' + number(placements.length) + ' linked placements')}</option>
          </select>
        </label>}
        <fieldset className="form-appearance-group">
          <legend>{t('背景与边框', 'Background and border')}</legend>
          <div className="form-appearance-pair">
            <ColorSetting inputRef={placements.length === 1 ? first : undefined} label={t('背景色', 'Background color')}
              clearLabel={t('透明', 'Transparent')} value={value('interiorColor')} fallback="#ffffff" disabled={disabled}
              change={(interiorColor) => change({ interiorColor })} />
            <ColorSetting label={t('边框颜色', 'Border color')} clearLabel={t('无边框', 'No border')}
              value={String(value('strokeWidth')) === '0' ? null : value('color')}
              fallback="#315b48" disabled={disabled} change={borderColor} />
            <label className="field">{t('边框样式', 'Border style')}
              <select value={value('borderStyle') ?? ''} disabled={disabled} onChange={(event) => change({ borderStyle: event.target.value })}>
                <option value="" disabled>{t('各位置不同', 'Mixed')}</option>
                {formBorderStyles.map((style, index) => <option value={style} key={style}>{t(...borders[index])}</option>)}
              </select>
            </label>
            <NumberSetting label={t('边框粗细（磅）', 'Border width (pt)')} value={value('strokeWidth')} disabled={disabled}
              invalid={plan.issue === 'strokeWidth'} change={(strokeWidth) => change({ strokeWidth })} />
          </div>
        </fieldset>
        {hasText && <fieldset className="form-appearance-group">
          <legend>{t('文字', 'Text')}</legend>
          <div className="form-appearance-pair">
            <label className="field">{t('字体', 'Font')}
              <select value={font ?? ''} disabled={disabled || !families.length} onChange={(event) => change({ fontFamily: event.target.value })}>
                <option value="" disabled>{t('各位置不同', 'Mixed')}</option>
                {font && !families.includes(font) && <option value={font}>{fontLabel(font)}</option>}
                {families.map((family) => <option value={family} key={family}>{fontLabel(family)}</option>)}
              </select>
              {fonts.error && <small className="muted">{t('暂时无法读取可用字体。', 'Available fonts could not be loaded.')}</small>}
            </label>
            <div className="form-appearance-size">
              <NumberSetting label={t('字号（磅）', 'Font size (pt)')} value={size} disabled={disabled || automatic}
                invalid={plan.issue === 'fontSize'} change={(fontSize) => change({ fontSize })} />
              <label className="check-label">
                <input type="checkbox" checked={automatic} disabled={disabled}
                  onChange={(event) => change({ fontSize: event.target.checked ? 0 : '12' })} />
                {t('自动字号', 'Automatic font size')}
              </label>
            </div>
            <ColorSetting label={t('文字颜色', 'Text color')} value={value('fontColor')} fallback="#253b30" disabled={disabled}
              change={(fontColor) => change({ fontColor })} />
            {canAlign && <label className="field">{t('文字对齐', 'Text alignment')}
              <select value={value('textAlign') ?? ''} disabled={disabled} onChange={(event) => change({ textAlign: event.target.value })}>
                <option value="" disabled>{t('各位置不同', 'Mixed')}</option>
                <option value="left">{t('靠左', 'Left')}</option>
                <option value="center">{t('居中', 'Center')}</option>
                <option value="right">{t('靠右', 'Right')}</option>
              </select>
            </label>}
          </div>
        </fieldset>}
        {hasMark && <fieldset className="form-appearance-group">
          <legend>{t('选中标记', 'Selection mark')}</legend>
          <div className="form-appearance-pair">
            <label className="field">{t('标记形状', 'Mark shape')}
              <select value={value('checkStyle') === null ? 'default' : value('checkStyle') ?? ''} disabled={disabled}
                onChange={(event) => change({ checkStyle: event.target.value === 'default' ? null : event.target.value })}>
                <option value="" disabled>{t('各位置不同', 'Mixed')}</option>
                <option value="default">{t('字段默认', 'Field default')}</option>
                {formMarkStyles.map((style, index) => <option value={style} key={style}>{t(...marks[index])}</option>)}
              </select>
            </label>
            <ColorSetting label={t('标记颜色', 'Mark color')} value={value('fontColor')} fallback="#253b30" disabled={disabled}
              change={(fontColor) => change({ fontColor })} />
          </div>
        </fieldset>}
        {plan.issue && <p className="error-text" role="status">{plan.issue === 'strokeWidth'
          ? t('边框粗细请输入 0 到 100 磅。', 'Enter a border width from 0 to 100 points.')
          : t('请检查填写的外观设置。字号范围为 0 到 1,000 磅。', 'Check the appearance values. Font size ranges from 0 to 1,000 points.')}</p>}
        {Object.keys(draft).length > 0 && <Button disabled={disabled} onClick={() => { clearPreview(); setDraft({}); }}>
          {t('还原修改', 'Reset changes')}</Button>}
      </div>
      <div className="form-appearance-preview">
        {!prepared && <><h3>{t('当前页面上的字段', 'Field on the current page')}</h3>
          <PagePlacementPreview page={page} ready={ready} render={render} signal={source.signal} revision={revision}
            alt={t('字段的原始外观', 'Original field appearance')} mark={widget.rect} focusMark>
            {(style) => <span className="form-appearance-outline" style={style} aria-hidden="true" />}
          </PagePlacementPreview>
        </>}
        {prepared && <DeliveryComparison original={prepared.original} reader={prepared.reader} copy={prepared.copy}
          password={source.password} signal={source.signal} initialPage={initialPage} pages={pages.length}
          ready={markComparisonReady} labels={comparisonLabels} focusRef={comparisonRef}
          initialSplit={0} initialFullPage={false} region={crop} pageNavigation={false}
          pageChoices={changedPages.map((page) => ({ page, label: t('第 ' + number(page) + ' 页', 'Page ' + number(page)) }))} />}
        {review.pending && <Loader>{t('正在准备 PDF 外观预览…', 'Preparing the PDF appearance preview…')}</Loader>}
        {(review.error || error) && <p className="error-text" role="alert">{error || review.error}</p>}
      </div>
    </div>
    <div className="dialog-actions">
      <Button disabled={disabled} onClick={dismiss}>{t('取消', 'Cancel')}</Button>
      {review.pending ? <Button onClick={clearPreview}>{t('停止预览', 'Stop preview')}</Button> :
        <Button disabled={!actionable || Boolean(prepared)} onClick={startPreview}>{t('预览外观', 'Preview appearance')}</Button>}
      <Button variant="primary" disabled={!actionable || Boolean(review.pending)} onClick={() => apply(plan, prepared, setError)}>
        {busy ? t('正在应用…', 'Applying…') : t('应用外观', 'Apply appearance')}</Button>
    </div>
  </Dialog>;
}
