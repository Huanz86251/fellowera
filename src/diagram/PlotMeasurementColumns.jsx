import { X } from 'lucide-react';
import { IconButton } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { maxPlotSeries } from './worksheet-plot-source.js';

export function PlotMeasurementColumns({ choices, x, traces, setTraces, busy }) {
  const { t } = useLanguage();
  const ready = choices.filter(({ id }) => id !== x && !traces.some(({ y }) => y === id));

  function add(raw) {
    if (raw === '' || traces.length >= maxPlotSeries) return;
    const field = ready.find(({ id }) => id === Number(raw));
    if (!field) return;
    const name = field.header || field.address;
    setTraces([...traces, { y: field.id, name: name.slice(0, 40), lower: null, upper: null }]);
  }

  function update(y, field, raw) {
    const value = raw === '' ? null : Number(raw);
    setTraces(traces.map((trace) => trace.y === y ? { ...trace, [field]: value } : trace));
  }

  function bound(trace, field, label) {
    return <label className="field">{label}
      <select value={trace[field] ?? ''} disabled={busy} onChange={(event) => update(trace.y, field, event.target.value)}>
        <option value="">{t('不使用', 'None')}</option>
        {choices.filter(({ id }) => id !== x && id !== trace.y).map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
      </select>
    </label>;
  }

  return <div className="diagram-plot-column-sets">
    {traces.map((trace) => <div className="diagram-plot-column-set" key={trace.y}>
      <div>
        <span dir="auto">{choices.find(({ id }) => id === trace.y)?.label ?? trace.name}</span>
        <IconButton icon={X} label={t('移除系列 ', 'Remove series ') + trace.name} disabled={busy}
          onClick={() => setTraces(traces.filter(({ y }) => y !== trace.y))} />
      </div>
      <details>
        <summary>{t('此列的误差线', 'Error bars for this series')}</summary>
        <div className="diagram-workflow-mapping">
          {bound(trace, 'lower', t('误差下界', 'Lower bound'))}
          {bound(trace, 'upper', t('误差上界', 'Upper bound'))}
        </div>
      </details>
    </div>)}
    <label className="field">{t('添加测量列', 'Add measurement column')}
      <select value="" disabled={busy || traces.length >= maxPlotSeries || !ready.length} onChange={(event) => add(event.target.value)}>
        <option value="">{t('选择一列', 'Choose a column')}</option>
        {ready.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
      </select>
    </label>
  </div>;
}
