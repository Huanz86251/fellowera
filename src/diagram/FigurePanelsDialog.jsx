import { useId, useState } from 'react';
import { ArrowDownToLine, Focus, Scan, SquareDashed, Trash2 } from 'lucide-react';
import { Button, Dialog } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { normalizeDecimal } from '../shared/locale-number.js';
import { maxFigurePanels, maxPanelLabel, maxPanelName, validPanelBox } from './panels.js';

function coordinateValue(value, locale) {
  const decimal = normalizeDecimal(String(value), locale);
  return /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/iu.test(decimal) ? Number(decimal) : NaN;
}

function PanelDetails({ panel, draw, edit, remove, focus, download }) {
  const { t, locale } = useLanguage();
  const [draft, setDraft] = useState(panel);
  const boundsMessage = useId();
  const coordinates = [
    ['x', t('左边缘', 'Left edge')], ['y', t('上边缘', 'Top edge')],
    ['width', t('分图宽度', 'Panel width')], ['height', t('分图高度', 'Panel height')],
  ];
  const box = Object.fromEntries(coordinates.map(([key]) => [key, coordinateValue(draft[key], locale)]));
  const validBounds = validPanelBox(box);
  const valid = Boolean(draft.name.trim()) && validBounds;
  const changed = draft.name !== panel.name || draft.label !== panel.label || coordinates.some(([key]) => box[key] !== panel[key]);
  function apply(event) {
    event.preventDefault();
    if (valid && changed) {
      const updated = { ...panel, ...box, name: draft.name.trim(), label: draft.label.trim() };
      setDraft(updated);
      edit(updated);
    }
  }
  return <>
    <form className="diagram-panel-form" onSubmit={apply}>
      <div className="diagram-panel-names">
        <label className="field">{t('分图名称', 'Panel name')}
          <input maxLength={maxPanelName} value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
        </label>
        <label className="field">{t('图注标号', 'Panel label')}
          <input maxLength={maxPanelLabel} value={draft.label} onChange={(event) => setDraft({ ...draft, label: event.target.value })} />
        </label>
      </div>
      <details>
        <summary>{t('精确范围', 'Exact bounds')}</summary>
        <div className="diagram-panel-coordinates">
          {coordinates.map(([key, label]) => {
            const invalid = !validBounds && !validPanelBox({ ...panel, [key]: box[key] });
            return <label key={key} className="field">{label}
              <input type="text" inputMode="decimal" dir="ltr" value={draft[key]}
                aria-invalid={invalid || undefined} aria-describedby={invalid ? boundsMessage : undefined}
                onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} /></label>;
          })}
        </div>
        {!validBounds && <p className="error-text" id={boundsMessage} role="status">{t('请输入有效数字。', 'Enter a valid number.')}</p>}
      </details>
      {changed && <button type="submit" className="button" disabled={!valid}>{t('应用分图修改', 'Apply panel changes')}</button>}
    </form>
    <div className="diagram-panel-actions">
      <Button icon={Focus} onClick={() => focus(panel)}>{t('查看此分图', 'Fit panel in view')}</Button>
      <Button icon={Scan} onClick={() => draw(panel.id)}>{t('重画范围', 'Redraw bounds')}</Button>
      <Button icon={ArrowDownToLine} onClick={() => download(panel.id)}>{t('导出此分图', 'Export this panel')}</Button>
      <Button icon={Trash2} onClick={() => remove(panel.id)}>{t('移除分图框', 'Remove panel frame')}</Button>
    </div>
  </>;
}

export function FigurePanelsDialog({ panels, initial, guides, showGuides, selection, draw, frameSelection, edit, remove, focus, download, close }) {
  const { t } = useLanguage();
  const [chosen, choose] = useState(initial ?? panels[0]?.id);
  const panel = panels.find(({ id }) => id === chosen) ?? panels[0];
  const full = panels.length >= maxFigurePanels;
  return <Dialog title={t('论文分图', 'Figure panels')} dismiss={close} className="diagram-panels-dialog"
    description={t('在同一画布标出分图范围，可以单独导出，也可以按原位置拼成合图。', 'Mark areas on the canvas to export separately or together in their current arrangement.')}>
    <div className="diagram-panel-actions">
      <Button icon={SquareDashed} disabled={full} onClick={() => draw()}>{t('画分图框', 'Draw panel')}</Button>
      {selection && <Button icon={Scan} disabled={full} onClick={() => {
        const id = frameSelection();
        if (id !== undefined) choose(id);
      }}>{t('框住所选图形', 'Frame selection')}</Button>}
    </div>
    {panel && <>
      <label className="field">{t('管理分图', 'Manage panel')}
        <select value={panel.id} onChange={(event) => choose(Number(event.target.value))}>
          {panels.map((area) => <option key={area.id} value={area.id}>{area.name}</option>)}
        </select>
      </label>
      <PanelDetails key={panel.id}
        panel={panel} draw={draw} edit={edit} remove={remove} focus={focus} download={download} />
      <label className="diagram-check"><input type="checkbox" checked={guides} onChange={(event) => showGuides(event.target.checked)} />
        {t('在画布显示分图框', 'Show panel guides on canvas')}</label>
    </>}
    <div className="dialog-actions"><Button variant="primary" onClick={close}>{t('完成', 'Done')}</Button></div>
  </Dialog>;
}
