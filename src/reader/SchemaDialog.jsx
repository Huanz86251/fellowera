import { useEffect, useId, useRef, useState } from 'react';
import { Braces, Check, Copy } from 'lucide-react';
import { limits, pathLabel } from '../data/json.js';
import { copyText } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, IconButton, Loader } from '../shared/ui.jsx';
import { StructuredDiagnostic } from './StructuredDiagnostic.jsx';
import { recordMessage } from './ReaderFeedback.jsx';
import { recordLabel } from './value.jsx';

function schemaError(issue, t, formatNumber) {
  switch (issue) {
    case 'unreadable':
    case 'selection-syntax': return t('这行没有可定位的 JSON 字段。', 'This line has no JSON fields.');
    case 'timeout': return t('检查超时。请简化规则或选择更小的分支。', 'The check timed out. Simplify the schema or select a smaller branch.');
    case 'schema-size': return t('请选择不超过 {count} 个字符的 JSON 内容。', 'Choose JSON content up to {count} characters.', { count: formatNumber(limits.editChars) });
    case 'json-depth': return recordMessage(issue, t);
    case 'schema-syntax': return t('规则不是有效的 JSON。请修正语法后重试。', 'The schema is not valid JSON. Correct its syntax and try again.');
    case 'schema-type': return t('JSON Schema 必须是对象或布尔值。', 'A JSON Schema must be an object or a boolean.');
    case 'schema-number': return t('请在规则和选区中使用浏览器能准确处理的数字。', 'Use numbers the browser can represent safely in the schema and selection.');
    case 'schema-reference': return t('请将引用的定义放在当前规则的 $defs 中。', 'Put referenced definitions in $defs in this schema.');
    case 'schema-dynamic-ref': {
      const [before, after] = t('{keyword} 需要支持动态引用的验证器。', '{keyword} requires a validator with dynamic reference support.').split('{keyword}');
      return <>{before}<bdi dir="ltr">Draft 2020-12 $dynamicRef</bdi>{after}</>;
    }
    case 'schema-rule': return t('无法应用规则。请检查规则的取值和内部引用。', 'The schema could not be applied. Check its rule values and local references.');
    case 'copy': return t('无法复制规则。请选中文字后手动复制。', 'Could not copy the schema. Select and copy its text manually.');
    default: return t('无法运行结构检查。', 'The schema check could not run.');
  }
}

function ruleIssue(issue, t) {
  switch (issue.keyword) {
    case 'unreadable': return recordMessage(issue.recordIssue, t);
    case 'required': return t('缺少必填字段。', 'A required field is missing.');
    case 'type': return t('该值的类型与规则不符。', 'The value has a different type than the schema expects.');
    case 'minimum': return t('该值低于允许的最小值。', 'The value is below the allowed minimum.');
    case 'maximum': return t('该值高于允许的最大值。', 'The value is above the allowed maximum.');
    case 'format': return t('格式有误', 'Invalid format');
    case 'additionalProperties':
    case 'unevaluatedProperties': return t('不允许额外字段。', 'Extra fields are not allowed.');
    case 'uniqueItems': return t('数组中有重复条目。', 'The array contains duplicate items.');
    default: return t('该值不符合 {rule} 规则。', 'The value fails the {rule} rule.', { rule: issue.keyword });
  }
}

function SchemaIssue({ issue, prefix, go }) {
  const { t, formatNumber } = useLanguage();
  const { error, instanceLocation, keyword, keywordLocation, row, path, detail } = issue;
  const [copyStatus, setCopyStatus] = useState('');
  const ref = row === undefined ? { path: [...prefix, ...path] } : { row, path };

  async function copyLocation() {
    try {
      await copyText(instanceLocation);
      setCopyStatus(t('已复制位置。', 'Copied path.'));
    } catch {
      setCopyStatus(t('无法复制路径。请选中路径后手动复制。', 'Could not copy the path. Select and copy it manually.'));
    }
  }

  return <li>
    {row !== undefined && <>{recordLabel(row, t, formatNumber)} · </>}
    <bdi dir="ltr"><code>{pathLabel(ref.path)}</code></bdi> {ruleIssue(issue, t)} {detail !== undefined && <bdi dir="ltr"><code>{detail}</code></bdi>}
    {go && <Button onClick={() => go(ref, keyword === 'unreadable' ? 'text' : 'list')}>{t('定位', 'Locate')}</Button>}
    <StructuredDiagnostic message={error} rulePath={keywordLocation}>
      <div>{t('位置', 'Location')} <IconButton icon={Copy} label={t('复制这个位置', 'Copy selected path')} onClick={copyLocation} />
        <p role="status" className={copyStatus ? undefined : 'sr-only'}>{copyStatus}</p>
        <div><bdi dir="ltr"><code>{instanceLocation}</code></bdi></div>
      </div>
    </StructuredDiagnostic>
  </li>;
}

function SchemaErrors({ errors, prefix, go }) {
  const { t, formatNumber } = useLanguage();
  const groups = new Map();
  errors.forEach((issue, index) => {
    const shape = issue.path.map((part) => typeof part === 'number' ? null : part);
    const key = issue.row !== undefined ? 'row:' + issue.row :
      shape.includes(null) ? JSON.stringify([shape, issue.keyword, issue.detail, issue.keywordLocation]) : 'issue:' + index;
    if (!groups.has(key)) groups.set(key, { issues: [], shape });
    groups.get(key).issues.push(issue);
  });
  return <ul className="schema-errors">{[...groups].map(([key, { issues, shape }]) => {
    const first = issues[0];
    if (issues.length === 1) return <SchemaIssue key={key} issue={first} prefix={prefix} go={go} />;
    const label = pathLabel(prefix) + shape.map((part) => part === null ? '[*]' : pathLabel([part]).slice(1)).join('');
    return <li key={key}><details>
      <summary>{first.row !== undefined ? recordLabel(first.row, t, formatNumber) :
        <><bdi dir="ltr"><code>{label}</code></bdi> {ruleIssue(first, t)}</>} · {formatNumber(issues.length)}</summary>
      <ul>{issues.map((issue, index) => <SchemaIssue key={index} issue={issue} prefix={prefix} go={go} />)}</ul>
    </details></li>;
  })}</ul>;
}

export function SchemaDialog({ client, target, lines = false, go, close, generateOnly = false, showSyntaxResult = false }) {
  const { t, direction, formatNumber } = useLanguage();
  const [schema, setSchema] = useState('');
  const [draftBasis, setDraftBasis] = useState(null);
  const basisId = useId();
  const [scope, setScope] = useState(lines ? 'all' : 'selection');
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(null);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [copiedSchema, setCopiedSchema] = useState(null);
  const work = useRef(null);
  const copyRequest = useRef(null);

  function cancel() {
    const operation = work.current;
    if (!operation) return;
    work.current = null;
    operation.worker?.terminate();
    clearTimeout(operation.timer);
    if (operation.source && !operation.sourceFinished) void client.call('cancelOperation').catch(() => {});
  }
  useEffect(() => () => {
    cancel();
    copyRequest.current = null;
  }, []);

  function clearCopyFeedback() {
    copyRequest.current = null;
    setCopiedSchema(null);
  }

  function run(action) {
    if ((!target && scope !== 'all') || work.current) return;
    const operation = {};
    work.current = operation;
    setRunning(true);
    setProgress(null);
    setResult(null);
    setError(null);
    clearCopyFeedback();
    const finish = ({ value, basis, error: problem }) => {
      if (work.current !== operation) return;
      cancel();
      setRunning(false);
      if (problem) setError(problem);
      else if (action === 'infer') {
        setSchema(value);
        setDraftBasis(lines && basis ? { ...basis, row: scope === 'record' ? target.row : undefined } : null);
      } else setResult(value);
    };
    const wait = () => {
      clearTimeout(operation.timer);
      operation.timer = setTimeout(() => finish({ error: { issue: 'timeout' } }), 10_000);
    };
    try {
      const worker = new Worker(new URL('../data/schema.worker.js', import.meta.url), { type: 'module' });
      operation.worker = worker;
      const channel = new MessageChannel();
      worker.onmessage = ({ data }) => {
        if (work.current !== operation) return;
        if (data.progress) { wait(); setProgress(data.progress); }
        else finish(data);
      };
      worker.onerror = worker.onmessageerror = () => finish({ error: {} });
      worker.postMessage({ action, schema, port: channel.port2 }, [channel.port2]);
      wait();
      operation.source = client.call('schemaSource', { ref: target, scope, port: channel.port1 }, undefined, [channel.port1]);
      operation.source.then(() => { operation.sourceFinished = true; }, (error) => {
        operation.sourceFinished = true;
        finish({ error });
      });
    } catch (error) { finish({ error }); }
  }

  async function copySchema() {
    const request = {};
    copyRequest.current = request;
    const isCurrent = () => copyRequest.current === request;
    setCopiedSchema(null);
    try {
      await copyText(schema, { allowFallback: isCurrent });
      if (!isCurrent()) return;
      setCopiedSchema(schema);
      setError((current) => current?.issue === 'copy' ? null : current);
    } catch {
      if (isCurrent()) setError({ issue: 'copy' });
    }
  }

  const invalidSchema = ['schema-syntax', 'schema-type', 'schema-rule', 'schema-reference', 'schema-dynamic-ref'].includes(error?.issue);
  const prefix = lines ? [] : target?.path ?? [];
  const noRecords = lines && result && result.checked + result.unreadable === 0;
  return <Dialog wide className="structured-dialog" dir={direction} dismiss={close}
    title={generateOnly ? t('生成 JSON Schema', 'Generate JSON Schema') : t('按规则检查结构', 'Check against a schema')}
    description={generateOnly ? t('从选中的 JSON 创建一份 Schema 草稿。', 'Create a starter JSON Schema from the selected JSON.') :
      showSyntaxResult ? <strong>{t('JSON 语法正确。可按需使用 JSON Schema 检查结构。', 'JSON syntax is valid. Checking against a schema is optional.')}</strong> :
      !lines ? t('检查当前选中内容，也可以从这个例子生成一份 JSON Schema。', 'Check the current selection, or make a starter JSON Schema from it.') : undefined}>
    {lines && <label className="field-row">
      {t('范围', 'Scope')}
      <select value={scope} disabled={running} onChange={(event) => {
        setScope(event.target.value);
        setResult(null);
        setError(null);
        clearCopyFeedback();
      }}>
        <option value="all">{t('整个文件', 'Entire file')}</option>
        {target?.row !== undefined && <option value="record">{recordLabel(target.row, t, formatNumber)}</option>}
      </select>
    </label>}
    <div className="edit-toolbar">
      <label htmlFor="schema-input">JSON Schema</label>
      <Button icon={Braces} variant={generateOnly ? 'primary' : ''} disabled={running} onClick={() => run('infer')}>
        {t('从例子生成规则', 'Generate from this example')}
      </Button>
    </div>
    <textarea id="schema-input" className="code-editor" dir="ltr" maxLength={limits.editChars} value={schema} spellCheck={false} disabled={running}
      aria-describedby={draftBasis ? basisId : undefined}
      aria-invalid={invalidSchema || undefined} placeholder={generateOnly ? undefined : '{"type": "object", "required": ["title"]}'}
      onChange={(event) => {
        setSchema(event.target.value);
        setDraftBasis(null);
        setResult(null);
        setError(null);
        clearCopyFeedback();
      }} />
    {draftBasis && <p id={basisId} className="muted">
      <bdi>{draftBasis.row === undefined ? t('整个文件', 'Entire file') : recordLabel(draftBasis.row, t, formatNumber)}</bdi>
      {' · '}
      {t('生成此草稿时使用的可读记录（共 {total} 条，使用 {used} 条）。', 'Readable records used for this draft ({used} of {total}).',
        { used: formatNumber(draftBasis.used), total: formatNumber(draftBasis.total) })}
    </p>}
    {running && <Loader value={progress?.scanned} max={progress?.total}>
      {generateOnly ? t('正在生成 JSON Schema…', 'Generating JSON Schema…') : t('正在检查结构…', 'Checking the structure…')}
    </Loader>}
    {error && <div role="alert" className="error-text structured-error">
      <p>{schemaError(error.issue, t, formatNumber)}</p>
      {error.issue === 'schema-number' && error.details && <p>
        {error.details.row !== undefined && <>{recordLabel(error.details.row, t, formatNumber)} · </>}
        <bdi dir="ltr"><code>{pathLabel([...prefix, ...error.details.path])}</code></bdi> · <bdi dir="ltr"><code>{error.details.keyword}</code></bdi>
        {go && <Button onClick={() => go({ row: error.details.row, path: [...prefix, ...error.details.path] }, 'list')}>{t('定位', 'Locate')}</Button>}
      </p>}
      {error.message && (!error.issue || ['schema-syntax', 'schema-rule', 'schema-number', 'schema-source'].includes(error.issue)) &&
        <StructuredDiagnostic message={error.message} />}
    </div>}
    <section className={result ? 'batch-preview' : 'sr-only'} aria-label={result ? t('结构检查结果', 'Schema check results') : undefined}>
      {lines && result && <p>{t('记录', 'Records')} <bdi>{formatNumber(result.checked + result.unreadable)}</bdi> · {' '}
        {t('有问题的记录', 'Records with issues')} <bdi>{formatNumber(result.failed + result.unreadable)}</bdi>
        {result.unreadable > 0 && <> · {t('格式有误（{count}）', 'Invalid ({count})', { count: formatNumber(result.unreadable) })}</>}
      </p>}
      <strong aria-live="polite" aria-atomic="true">{result && (noRecords ? t('没有记录', 'No records') : result.valid ? t('内容符合当前规则。', 'The content matches this schema.') :
        t('规则问题（{count}）', 'Schema issues ({count})', { count: formatNumber(result.total) }))}</strong>
      {result && result.errors.length > 0 && <SchemaErrors errors={result.errors} prefix={prefix} go={go} />}
      {result && result.total > result.errors.length && <small>{t('显示前 {count} 个问题。', 'Showing the first {count} issues.',
        { count: formatNumber(result.errors.length) })}</small>}
    </section>
    <div className="muted" role="status" style={{ minBlockSize: '1lh' }}>{copiedSchema === schema && t('已复制规则。', 'Schema copied.')}</div>
    <div className="dialog-actions">
      <Button onClick={close}>{running ? t('停止', 'Stop') : t('关闭', 'Close')}</Button>
      <Button icon={Copy} disabled={!schema.trim() || running} onClick={copySchema}>{t('复制规则', 'Copy schema')}</Button>
      {!generateOnly && <Button icon={Check} variant="primary" disabled={!schema.trim() || running} onClick={() => run('validate')}>
        {lines ? t('按规则检查结构', 'Check against a schema') : t('检查结构', 'Validate selection')}
      </Button>}
    </div>
  </Dialog>;
}
