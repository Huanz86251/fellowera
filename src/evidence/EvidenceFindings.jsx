import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useRef, useState } from 'react';
import { ArrowDownToLine, ArrowUpRight } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { downloadBlob } from '../shared/io.js';
import { Button, useFocusRequest } from '../shared/ui.jsx';
import { loadWebCapture, webEvidenceUrl } from './web-evidence.js';
import { WebAccessTime, WebCaptureEntry } from './WebCaptureEntry.jsx';

export function statusText(status, t) {
  const labels = {
    direct: ['直接摘录', 'Direct excerpt'], calculated: ['计算结果', 'Calculated result'], inferred: ['推定来源', 'Inferred source'],
    carried: ['随稿证据', 'Carried evidence'],
    insufficient: ['证据不足', 'Insufficient evidence'], 'read-failed': ['读取失败', 'Read failed'],
    supports: ['支持论断', 'Supports the claim'], unclear: ['支持关系待核对', 'Support needs review'], conflicts: ['与论断冲突', 'Conflicts with the claim'],
  };
  return t(...labels[status]);
}

export function WebEvidenceCitation({ capture, candidate, showHeading = true }) {
  const { t } = useLanguage();
  const { url: address, variant } = capture ?? candidate;
  const url = webEvidenceUrl(address);
  return <>
    {capture && <>
      {showHeading && <><strong>{capture.title}</strong><small>{t('网页摘录', 'Web excerpt')}</small></>}
      <WebAccessTime value={capture.accessedAt} />
      {capture.reader && <small>{capture.reader}</small>}
      <blockquote>{capture.excerpt}</blockquote>
    </>}
    {variant && <p>{t('规格', 'Variant')} · {variant}</p>}
    {url ? <a className="evidence-open-link" href={url} target="_blank" rel="noopener noreferrer">
      <ArrowUpRight size={15} aria-hidden="true" />{t('打开网页原件', 'Open original webpage')}
    </a> : <p className="muted">{t('保存的链接无法打开。', 'The saved web address is unavailable.')}</p>}
  </>;
}

export function EvidenceFindings({ selection }) {
  const { t } = useLanguage();
  const [findings, setFindings] = useState([]);
  const [reviewerNote, setReviewerNote] = useState('');
  const [status, setStatus] = useState('insufficient');
  const [url, setUrl] = useState('');
  const [variant, setVariant] = useState('');
  const [error, setError] = useState('');
  const [latest, focusLatest] = useFocusRequest();
  const count = useRef(0);
  const fileRead = useRef(0);

  function append(value) {
    const id = ++count.current;
    setFindings((current) => [...current, { id, target: selection.target, ...value }]);
    focusLatest();
  }

  function add(event) {
    event.preventDefault();
    setError('');
    const note = reviewerNote.trim();
    const link = status === 'inferred' ? webEvidenceUrl(url.trim()) : null;
    if (!note) return;
    if (status === 'inferred' && !link) {
      setError(t('请输入完整的网页链接。', 'Enter a complete web address.'));
      return;
    }
    append({ status, note, ...(link && { candidate: { url: link, variant: variant.trim() } }) });
    setReviewerNote('');
    setUrl('');
    setVariant('');
  }

  async function importCapture(file) {
    const task = ++fileRead.current;
    setError('');
    try {
      const capture = await loadWebCapture(file);
      if (task !== fileRead.current) return false;
      append({ status: 'direct', capture });
      return true;
    } catch (failure) {
      if (task === fileRead.current) setError(failure.message);
      return false;
    }
  }

  function download() {
    const body = { version: 1, targets: [...new Map(
      findings.map(({ target }) => [JSON.stringify(target), target]),
    ).values()], findings };
    downloadBlob(new Blob([JSON.stringify(body, null, 2)], { type: 'application/json' }), 'review-findings.json');
  }

  return <section className="evidence-findings" aria-label={t('评审发现', 'Review findings')}>
    {findings.map(({ id, status: kind, note, capture, candidate }) => (
      <article key={id} className="evidence-excerpt">
        <strong tabIndex="-1" ref={id === findings.at(-1).id ? latest : undefined}>{statusText(kind, t)}</strong>
        {note && <p>{note}</p>}
        {(capture || candidate) && <WebEvidenceCitation capture={capture} candidate={candidate} />}
      </article>
    ))}
    <details className="evidence-findings-input">
      <summary>{t('添加发现或网页出处', 'Add a finding or web source')}</summary>
      <form onSubmit={add}>
        <label>{t('核对意见', 'Finding')}<textarea rows={2} required maxLength={4000} value={reviewerNote}
          onChange={(event) => setReviewerNote(event.target.value)} /></label>
        <label>{t('证据状态', 'Evidence status')}
          <select value={status} aria-label={t('证据状态', 'Evidence status')} onChange={(event) => setStatus(event.target.value)}>
            {['insufficient', 'inferred', 'read-failed'].map((kind) => <option key={kind} value={kind}>{statusText(kind, t)}</option>)}
          </select>
        </label>
        {status === 'inferred' && <>
          <label>{t('网页链接', 'Web address')}<input type="url" value={url} onChange={(event) => setUrl(event.target.value)} required /></label>
          <label>{t('对应规格', 'Variant')}<input type="text" value={variant} onChange={(event) => setVariant(event.target.value)} maxLength={200} /></label>
        </>}
        <Button type="submit">{t('记录发现', 'Save finding')}</Button>
      </form>
      <WebCaptureEntry onCapture={importCapture} />
      <label className="evidence-file-picker">{t('导入带访问时间的网页摘录', 'Import a dated web capture')}
        <input type="file" accept=".json" onChange={(event) => {
          const file = event.target.files[0];
          event.target.value = '';
          if (file) void importCapture(file);
        }} />
      </label>
    </details>
    {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
    {findings.length > 0 && <Button icon={ArrowDownToLine} onClick={download}>{t('下载核对记录', 'Download findings')}</Button>}
  </section>;
}
