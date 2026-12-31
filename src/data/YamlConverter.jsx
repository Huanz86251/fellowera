import { textareaDiagnosticRange } from '../shared/text-segments.js';
import { useLocalFiles } from '../shared/use-local-files.js';
import { yamlInputBytes as limit } from './yaml-limits.js';
import { recordToolSuccess } from '../shared/tool-success.js';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowLeftRight, Braces, Copy, FileUp, Play } from 'lucide-react';
import { downloadBlob, fitSuggestedFilename } from '../shared/io.js';
import { useScopedCopy } from '../shared/use-scoped-copy.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, DownloadCopyNotice, sizeLabel } from '../shared/ui.jsx';
import { readStructuredText } from './json-text.js';
import './yaml-converter.css';

const sample = {
  yaml: '# Keep leading zeros\nstation: "0042"\nlocation: "Pier"\nactive: true\nlevels:\n  - 1.25\n  - 1.43\n',
  json: '{\n  "station": "0042",\n  "location": "Pier",\n  "active": true,\n  "levels": [1.25, 1.43]\n}\n',
};
const textProps = { autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false, dir: 'ltr', rows: 10, wrap: 'off' };

function problemText(issue, t) {
  switch (issue) {
    case 'json-syntax': return t('请检查此处的 JSON 语法。', 'Check the JSON syntax at this position.');
    case 'yaml-syntax': return t('请检查 YAML 语法与缩进。', 'Check the YAML syntax and indentation.');
    case 'yaml-key': return t('请使用不重复的文本键。布尔值和 null 用作键时请加引号。',
      'Use unique text keys. Quote boolean and null keys.');
    case 'yaml-alias': return t('别名必须指向之前已定义的完整值。', 'An alias must refer to a completed value above it.');
    case 'yaml-number': return t('JSON 不支持无穷大或 NaN。', 'JSON cannot represent infinity or NaN.');
    case 'yaml-merge': return t('只能合并映射或映射列表。', 'Merge a mapping or a list of mappings.');
    case 'yaml-unsupported': return t('请检查 YAML 版本或标签。', 'Check the YAML version or tag.');
    case 'export-size': return t('请缩小输入或减少嵌套。输入上限为 2 MiB。', 'Reduce the input size or nesting. Input limit 2 MiB.');
    case 'export-unpaired-surrogate':
    case 'json-intake-encoding': return t('请使用有效的 UTF-8 文本。', 'Use valid UTF-8 text.');
    case 'open': return t('文件打开失败', 'Could not open file');
    case 'runtime': return t('运行环境暂时不可用', 'Runtime temporarily unavailable');
    default: return t('格式无效', 'Invalid format');
  }
}

function conversionNote(note, t) {
  switch (note) {
    case 'keys': return t('数字键已转为字符串。', 'Numeric keys became strings.');
    case 'merge': return t('已展开合并字段。', 'Merged fields were expanded.');
    case 'documents': return t('多个 YAML 文档已转为数组。', 'YAML documents became an array.');
    case 'tags': return t('自定义标签已转为对象的键。', 'Custom tags became object keys.');
    case 'legacy': return t('已应用 YAML 1.1 规则。', 'YAML 1.1 rules applied.');
  }
}

function linkedDirection(hash = globalThis.location?.hash) {
  if (hash === '#json-to-yaml') return 'json';
  if (hash === '#yaml-to-json') return 'yaml';
}

export default function YamlConverter() {
  const { t, locale, formatNumber } = useLanguage();
  const [from, setFrom] = useState(() => linkedDirection() ?? 'yaml');
  const [source, setSource] = useState('');
  const [filename, setFilename] = useState('');
  const [output, setOutput] = useState('');
  const [notes, setNotes] = useState([]);
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const field = useRef(null);
  const clipboard = useScopedCopy(output);
  const picker = useRef(null);
  const task = useRef(null);
  const to = from === 'yaml' ? 'json' : 'yaml';
  const target = to.toUpperCase();
  const name = fitSuggestedFilename(filename.replace(/\.[^.]+$/u, '') || 'converted', '.' + to);
  const location = failure?.details;
  const receiving = useLocalFiles('yaml', open, () => setFailure({ issue: 'open' }));
  useEffect(() => () => task.current?.abort(), []);

  function stop() {
    task.current?.abort();
    task.current = null;
    setBusy(false);
  }
  function reset() {
    clipboard.cancel();
    stop();
    setFailure(null);
    setOutput('');
    setNotes([]);
    setNotice('');
  }
  function replace(text, type, file = '') {
    reset();
    setSource(text);
    setFilename(file);
    setFrom(type);
    // A direction button, file or reversed result can supersede a deep link.
    // Preserve the current history entry and leave unrelated anchors alone.
    if (type !== from && (!window.location.hash || linkedDirection())) {
      const hash = type === 'json' ? '#json-to-yaml' : '#yaml-to-json';
      window.history.replaceState(window.history.state, '', hash);
    }
  }
  const followDirection = useEffectEvent(event => {
    const backToDefault = !window.location.hash && event.oldURL && linkedDirection(new URL(event.oldURL).hash);
    const direction = backToDefault ? 'yaml' : linkedDirection();
    if (!direction || direction === from) return;
    reset();
    setFrom(direction);
  });
  useEffect(() => {
    const follow = event => followDirection(event);
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, []);

  async function open(files) {
    const file = files[0];
    if (!file) return;
    reset();
    if (files.length !== 1 || !/\.(?:ya?ml|json)$/iu.test(file.name)) return setFailure({ issue: 'open' });
    if (file.size > limit) return setFailure({ issue: 'export-size' });
    const controller = new AbortController();
    task.current = controller;
    setBusy(true);
    try {
      const { text } = await readStructuredText(file, { signal: controller.signal });
      if (!controller.signal.aborted) replace(text, /\.json$/iu.test(file.name) ? 'json' : 'yaml', file.name);
    } catch (error) {
      if (!controller.signal.aborted) {
        stop();
        setFailure({ issue: error.issue || 'open' });
      }
    }
  }

  function convert(event) {
    event.preventDefault();
    if (busy || !source.trim()) return;
    reset();
    if (source.length > limit) return setFailure({ issue: 'export-size' });
    try {
      const worker = new Worker(new URL('./yaml-conversion.worker.js', import.meta.url), { type: 'module' });
      const finish = (result) => {
        if (task.current !== controller) return;
        stop();
        if (result.output) {
          setOutput(result.output);
          recordToolSuccess();
          setNotes(result.notices);
        } else setFailure(result);
      };
      const timer = setTimeout(() => finish({ issue: 'export-size' }), 30_000);
      const controller = new AbortController();
      controller.signal.addEventListener('abort', () => { clearTimeout(timer); worker.terminate(); });
      task.current = controller;
      setBusy(true);
      worker.onmessage = ({ data }) => finish(data);
      worker.onerror = worker.onmessageerror = () => finish({ issue: 'runtime' });
      worker.postMessage({ source, from });
    } catch {
      stop();
      setFailure({ issue: 'runtime' });
    }
  }
  function handleDrag(event) {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.type === 'dragover') event.dataTransfer.dropEffect = 'copy';
    if (event.type === 'drop') void open(event.dataTransfer.files);
  }
  function jump() {
    field.current.focus();
    field.current.setSelectionRange(...textareaDiagnosticRange(source, field.current.value, location.offset));
  }
  async function copy() {
    try {
      if (await clipboard.copy(output, true)) setNotice(t('已复制', 'Copied'));
    } catch { setNotice(t('复制失败。', 'Copy failed.')); }
  }
  function download() {
    clipboard.cancel();
    downloadBlob(new Blob([output], { type: 'application/' + to }), name);
    setNotice(<DownloadCopyNotice name={name} />);
  }

  if (receiving) return <p role="status">{t('正在打开文件', 'Opening document')}</p>;
  return <form className="yaml-converter" onSubmit={convert} onDragEnter={handleDrag} onDragOver={handleDrag} onDrop={handleDrag}>
    <div className="yaml-actions">
      <div className="yaml-directions" dir="ltr">
        {['yaml', 'json'].map((type) => <button type="button" key={type} aria-pressed={from === type}
          onClick={() => { if (type !== from) replace(source, type, filename); }}>
          {type === 'yaml' ? 'YAML → JSON' : 'JSON → YAML'}
        </button>)}
      </div>
      <input type="file" hidden ref={picker} accept=".yaml,.yml,.json" onChange={(event) => {
        void open(event.target.files);
        event.target.value = '';
      }} />
      <Button icon={FileUp} onClick={() => picker.current.click()}>{t('打开文件', 'Open file')}</Button>
      {source ? <Button onClick={() => { replace('', from); field.current.focus(); }}>{t('清除', 'Clear')}</Button> :
        <Button icon={Braces} onClick={() => replace(sample[from], from)}>{t('试用示例', 'Try an example')}</Button>}
    </div>
    <div className="yaml-editors">
      <div className="yaml-panel">
        <label><span><bdi>{from.toUpperCase()}</bdi> <bdi>{filename || (source === sample[from] ? t('示例', 'Example') : '')}</bdi></span>
          <textarea {...textProps} ref={field} value={source} aria-label={from.toUpperCase()} aria-invalid={Boolean(failure)}
            placeholder={t('粘贴文本', 'Paste text') + ' · ' + from.toUpperCase()} onChange={(event) => replace(event.target.value, from, filename)} />
        </label>
        <div className="yaml-actions">
          {busy ? <Button type="button" onClick={(event) => {
            // React reuses this button for Submit before the browser runs the default click action.
            event.preventDefault();
            stop();
          }}>{t('停止', 'Stop')}</Button> :
            <Button icon={Play} variant="primary" type="submit" disabled={!source.trim()}>
              {t('转为 {format}', 'Convert to {format}', { format: target })}
            </Button>}
          <span role="status" dir="auto">{busy ? t('加载中…', 'Loading…') : <bdi dir="ltr">2 MiB · UTF-8</bdi>}</span>
        </div>
        {failure && <div role="alert" className="error-text">{problemText(failure.issue, t)}{' '}
          {location?.line && <button type="button" onClick={jump}>{t('第 {line} 行，第 {column} 列。', 'Line {line}, column {column}.', {
            line: formatNumber(location.line), column: formatNumber(location.column),
          })}</button>}
        </div>}
      </div>
      <div className="yaml-panel">
        <label><span><bdi>{target}</bdi> {t('结果', 'Results')}</span>
          <textarea {...textProps} aria-label={target} value={output} readOnly />
        </label>
        <div className="yaml-actions">
          <Button icon={Copy} disabled={!output} onClick={copy}>{t('复制', 'Copy')}</Button>
          <Button icon={ArrowDownToLine} disabled={!output} onClick={download}>{t('下载 {name}', 'Download {name}', { name: target })}</Button>
          {output && <Button icon={ArrowLeftRight} onClick={() => replace(output, to, name)}>
            {t('将结果作为输入', 'Use result as input')}
          </Button>}
        </div>
        <div role="status">
          {notice || (output && sizeLabel(new Blob([output]).size, locale))}
          {notes.length > 0 && <ul className="yaml-notes">
            {notes.map(note => <li key={note}>{conversionNote(note, t)}</li>)}
          </ul>}
        </div>
      </div>
    </div>
  </form>;
}
