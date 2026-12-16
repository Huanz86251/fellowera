import { useMemo } from 'react';
import { ChevronDown } from 'lucide-react';
import { sourceLines } from './authoring.js';

export function SourceExcerpt({ value, line, before = 1, after = 1, label, range }) {
  const first = Math.max(1, line - before);
  const rows = useMemo(() => typeof value === 'string' ? sourceLines(value).slice(first - 1, line + after) : [],
    [value, first, line, after]);
  return <pre className="latex-source-excerpt" aria-label={label} role={label ? 'region' : undefined} tabIndex={label ? 0 : undefined}>
    {rows.map(({ raw, start }, index) => {
      const number = first + index;
      const active = number === line;
      const from = active && range ? range.from - start : -1;
      const to = range ? range.to - start : -1;
      return <span key={start} data-active={active}>{number + '  '}
        {from >= 0 && to > from && to <= raw.length ? <>
          {raw.slice(0, from)}<mark>{raw.slice(from, to)}</mark>{raw.slice(to)}
        </> : raw}{'\n'}</span>;
    })}
  </pre>;
}

function sourcePathLabel(path, files) {
  const parts = path.split('/');
  const peers = Object.keys(files).filter((name) => name !== path && name.split('/').at(-1) === parts.at(-1));
  for (let count = 1; count <= parts.length; count++) {
    const suffix = parts.slice(-count).join('/');
    if (peers.some((name) => name === suffix || name.endsWith('/' + suffix))) continue;
    return count === 1 || count === parts.length ? suffix : '…/' + suffix;
  }
  // This path also occurs as the tail of a longer path. Show its project-relative origin.
  return './' + path;
}

export function SourceLocationDisclosure({ path, line, files, label, reading, showLabel = false }) {
  const shortPath = sourcePathLabel(path, files);
  const split = shortPath.lastIndexOf('/') + 1;
  const file = shortPath.slice(split);
  const dot = file.lastIndexOf('.');
  const extensionStart = dot > 0 ? dot : file.length;
  const full = path + ':' + line;
  return <details className="latex-source-location">
    <summary aria-label={[label, reading, full].filter(Boolean).join(' · ')}>
      {showLabel && <span className="latex-source-location-reading"><small>{label}</small>{reading && <> · <code>{reading}</code></>}</span>}
      <span className="latex-source-location-path" aria-hidden="true">
        {split > 0 && <code>{shortPath.slice(0, split)}</code>}
        <code className="latex-source-location-file"><span>{file.slice(0, extensionStart)}</span>{file.slice(extensionStart)}</code>
        <code>:{line}</code>
        <ChevronDown size={14} focusable="false" />
      </span>
    </summary>
    <small className="latex-source-location-full"><code>{full}</code></small>
  </details>;
}
