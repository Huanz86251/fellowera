import { useMemo, useState } from 'react';
import { Loader, Pagination } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';

const windowSize = 24;

function layerRows(config) {
  const pending = [{ items: config?.getOrder() ?? [], index: 0, depth: 0 }];
  const rows = [];
  while (pending.length && rows.length < 4000) {
    const frame = pending.at(-1);
    if (frame.index === frame.items.length) { pending.pop(); continue; }
    const entry = frame.items[frame.index++];
    if (typeof entry === 'string') {
      const layer = config.getGroup(entry);
      if (layer) rows.push({ id: entry, label: layer.name, depth: frame.depth });
    } else if (Array.isArray(entry?.order) && frame.depth < 20) {
      if (entry.name) rows.push({ label: entry.name, depth: frame.depth });
      pending.push({ items: entry.order, index: 0, depth: frame.depth + 1 });
    }
  }
  return rows;
}

export function PdfLayerRail({ resource, change }) {
  const { t } = useLanguage();
  const [offset, setOffset] = useState(0);
  const rows = useMemo(() => layerRows(resource.value), [resource.value]);
  return <>
    <div className="pane-scroll pdf-layer-rail" aria-label={t('PDF 图层', 'PDF layers')}>
      {resource.pending && <Loader>{t('正在读取图层…', 'Reading layers…')}</Loader>}
      {resource.error && <p role="alert">{t('无法读取图层。', 'The layers could not be read.')}</p>}
      {resource.value && !rows.length && <p className="muted">{t('这份 PDF 没有可切换的图层。', 'This PDF has no switchable layers.')}</p>}
      {rows.slice(offset, offset + windowSize).map((row, index) => row.id ?
        <label key={offset + index} style={{ '--layer-depth': Math.min(6, row.depth) }}>
          <input type="checkbox" checked={resource.value.getGroup(row.id).visible} onChange={(event) => change(row.id, event.target.checked)} />
          <bdi>{row.label || t('未命名图层', 'Unnamed layer')}</bdi>
        </label> : <strong key={offset + index} style={{ '--layer-depth': Math.min(6, row.depth) }}><bdi>{row.label}</bdi></strong>)}
    </div>
    {rows.length > windowSize && <Pagination offset={offset} size={windowSize} total={rows.length} onChange={setOffset} countLabel={t('项', 'items')} />}
  </>;
}
