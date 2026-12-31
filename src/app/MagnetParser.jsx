import { useRef, useState } from 'react';
import { Copy } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { useScopedCopy } from '../shared/use-scoped-copy.js';
import { Button } from '../shared/ui.jsx';
import { parseMagnetLink } from './magnet-link.js';
import './magnet-parser.css';

function Address({ value }) {
  const { t } = useLanguage();
  const clipboard = useScopedCopy(value);
  const [status, setStatus] = useState('');
  return <div className="magnet-address">
    <code dir="ltr">{value}</code>
    <Button icon={Copy} disabled={clipboard.pending} onClick={async () => {
      setStatus('');
      try {
        if (await clipboard.copy(value)) setStatus(t('已复制', 'Copied'));
      } catch {
        setStatus(t('复制失败。', 'Copy failed.'));
      }
    }}>{t('复制', 'Copy')}</Button>
    <span role="status">{status}</span>
  </div>;
}

export function MagnetParser() {
  const { t } = useLanguage();
  const field = useRef(null);
  const [input, setInput] = useState('');
  const [result, setResult] = useState(undefined);
  const sourceLabels = {
    ws: t('Web 种子 (ws)', 'Web seed (ws)'),
    as: t('备用来源 (as)', 'Alternate source (as)'),
    xs: t('确切来源 (xs)', 'Exact source (xs)'),
  };

  return <form className="magnet-parser" onSubmit={(event) => {
    event.preventDefault();
    setResult(parseMagnetLink(input));
  }}>
    <label>{t('磁力链接', 'Magnet link')}
      <textarea ref={field} dir="ltr" rows={3} placeholder="magnet:?" spellCheck={false} autoCapitalize="off" autoCorrect="off"
        value={input} onChange={(event) => { setInput(event.target.value); setResult(undefined); }} />
    </label>
    <div className="magnet-actions">
      <Button type="submit" variant="primary" disabled={!input.trim()}>{t('解析链接', 'Parse link')}</Button>
      <Button disabled={!input} onClick={() => {
        setInput('');
        setResult(undefined);
        field.current?.focus();
      }}>{t('清除', 'Clear')}</Button>
    </div>
    {result === null && <p role="alert" className="error-text">
      {t('无效或过长的磁力链接。', 'Invalid or oversized magnet link.')}
    </p>}
    {result && <dl className="magnet-result" aria-live="polite">
      <div><dt>{t('原地址', 'Original address')}</dt><dd><Address value={result.address} /></dd></div>
      {result.name && <div><dt>{t('显示名称', 'Display name')}</dt><dd dir="auto">{result.name}</dd></div>}
      <div><dt>{t('信息哈希', 'Info hashes')}</dt>
        {result.topics.map((topic) => <dd key={topic}><code dir="ltr">{topic}</code></dd>)}
      </div>
      {result.trackers.length > 0 && <div><dt>{t('追踪器', 'Trackers')}</dt>
        {result.trackers.map((tracker) => <dd key={tracker}><code dir="ltr">{tracker}</code></dd>)}
      </div>}
      {result.sources.length > 0 ? result.sources.map(({ kind, url }) => <div key={kind + ':' + url}>
        <dt>{sourceLabels[kind]}</dt><dd><Address value={url} /></dd>
      </div>) : <div><dt>{t('HTTP 来源', 'HTTP sources')}</dt>
        <dd>{t('该链接未提供 HTTP 来源。', 'This link includes no HTTP sources.')}</dd>
      </div>}
    </dl>}
  </form>;
}
