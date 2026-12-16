import './delivery-comparison.css';

export function ComparisonSlider({ original, copy, width, height, detail, split, change, label, children, className = '' }) {
  return <>
    {original?.url && copy?.url && <div className="delivery-split-control" dir="ltr">
      <span dir="auto">{original.label}</span>
      <input type="range" min="0" max="100" value={split} aria-label={label} onChange={(event) => change(Number(event.target.value))} />
      <span dir="auto">{copy.label}</span>
    </div>}
    <div dir="ltr" className={'delivery-preview' + (detail ? ' detail' : '') + ' ' + className}>
      <div className="delivery-page" style={{ '--split': split + '%', '--page-width': width + 'px', '--page-aspect': width / height }}>
        {original?.url && <img src={original.url} width={width} height={height} alt={original.alt} />}
        {copy?.url && <img className={original?.url ? 'delivery-after' : undefined} src={copy.url} width={width} height={height} alt={copy.alt} />}
        {original?.url && copy?.url && split > 0 && split < 100 && <div className="delivery-divider" aria-hidden="true" />}
        {children}
      </div>
    </div>
  </>;
}
