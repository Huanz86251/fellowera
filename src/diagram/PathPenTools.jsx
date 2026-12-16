import { Check, Circle, X } from 'lucide-react';
import { Button } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';

export function PathPenTools({ canFinish, canClose, finish, cancel }) {
  const { t } = useLanguage();
  return <div className="diagram-path-tools diagram-pen-actions" role="group" aria-label={t('钢笔操作', 'Pen path actions')}>
    <Button icon={Check} variant="primary" disabled={!canFinish} aria-keyshortcuts="Enter"
      onClick={() => finish(false)}>{t('完成路径', 'Finish path')}</Button>
    <Button icon={Circle} disabled={!canClose} onClick={() => finish(true)}>{t('闭合路径', 'Close path')}</Button>
    <Button icon={X} aria-keyshortcuts="Escape" onClick={cancel}>{t('取消绘制', 'Cancel path')}</Button>
  </div>;
}

export function PathPenMarks({ anchors, pending, closing, unit }) {
  const last = pending?.tangent ? pending : anchors.at(-1);
  const r = 4 * unit;
  return <g aria-hidden="true" pointerEvents="none">
    {last?.tangent && [-1, 1].map((side) => {
      const [x, y] = last.point;
      const [dx, dy] = last.tangent;
      const end = [x + side * dx, y + side * dy];
      return <g key={side} className="diagram-pen-control">
        <line className="diagram-path-tangent" x1={x} y1={y} x2={end[0]} y2={end[1]} />
        <circle cx={end[0]} cy={end[1]} r={3 * unit} />
      </g>;
    })}
    {anchors.map(({ point: [x, y] }, index) => <rect key={index} data-pen-anchor={index} data-pen-first={index === 0 || undefined}
      data-pen-close={index === 0 && closing || undefined} x={x - r} y={y - r} width={r * 2} height={r * 2} rx={unit} />)}
    {pending && !closing && <rect data-pen-pending="" x={pending.point[0] - r} y={pending.point[1] - r}
      width={r * 2} height={r * 2} rx={unit} />}
  </g>;
}
