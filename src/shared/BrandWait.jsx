import { useEffect, useMemo, useState } from 'react';
import { useLanguage } from './locale.jsx';
import { WaitProgress } from './ui.jsx';
import wordmark from './brand-wait-wordmark.json';
import './brand-wait.css';

const inlineAfterMs = 400;
const cardAfterMs = 2000;
const idleAfterMs = 15_000;

export function BrandWait({ label, phase, value, max, estimatedMs, startedAt: operationStartedAt, immediate = false, children }) {
  const { t } = useLanguage();
  const [startedAt] = useState(() => performance.now());
  const [mode, setMode] = useState(immediate ? 'inline' : null);
  const [idleActivity, setIdleActivity] = useState(null);
  const activity = useMemo(() => ({ phase, value, max }), [phase, value, max]);

  useEffect(() => {
    const inline = immediate ? undefined : setTimeout(() => setMode('inline'), inlineAfterMs);
    const card = setTimeout(() => setMode('card'), cardAfterMs);
    return () => { clearTimeout(inline); clearTimeout(card); };
  }, [immediate]);

  useEffect(() => {
    const idle = setTimeout(() => setIdleActivity(activity), idleAfterMs);
    return () => clearTimeout(idle);
  }, [activity]);

  if (!mode) return null;
  const card = mode === 'card';
  const measured = Number.isFinite(value) && Number.isFinite(max) && max > 0;
  return <div className={card ? 'brand-wait brand-wait-card' : 'brand-wait brand-wait-inline'}>
    {card && <svg className="brand-wait-wordmark" viewBox={wordmark.viewBox} aria-hidden="true" focusable="false">
      {wordmark.paths.map((d, index) => <path key={index} d={d} pathLength="1" style={{ '--brand-wait-letter': index }} />)}
    </svg>}
    <span className="brand-wait-label" role="status">
      {!card && <span className="brand-wait-spinner" aria-hidden="true" />}{label}
    </span>
    {(card || measured) && <WaitProgress label={label} phase={phase} value={value} max={max} estimatedMs={estimatedMs} startedAt={operationStartedAt ?? startedAt} />}
    {card && <>
      {idleActivity === activity && <p className="brand-wait-idle" role="status">
        {t('等待时间比平时长。', 'This is taking longer than usual.')}
      </p>}
      {children && <div className="brand-wait-actions">{children}</div>}
    </>}
  </div>;
}
