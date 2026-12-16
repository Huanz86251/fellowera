import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Copy, Download } from 'lucide-react';
import { copyText, downloadBlob } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { publicInfoLabels } from '../app/privacy-policy.js';
import { Button, Dialog } from '../shared/ui.jsx';
import { latexProblemCopy, latexProblemReportText, sendProblemReport } from './problemReport.js';

export function ProblemReportDialog({ metadata, readLog, dismiss }) {
  const { locale, t } = useLanguage();
  const labels = latexProblemCopy(locale);
  const [description, setDescription] = useState('');
  const [includeLog, setIncludeLog] = useState(false);
  const [copyStatus, setCopyStatus] = useState(null);
  const [submission, setSubmission] = useState({});
  const { pending, reportId, error } = submission;
  const request = useRef(null);
  const attempt = useRef(null);
  const input = useRef(null);
  const receipt = useRef(null);
  const preview = useRef(null);
  const warning = useId();
  const text = useMemo(() => latexProblemReportText(metadata, includeLog ? readLog?.() : undefined, description),
    [metadata, includeLog, readLog, description]);

  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => { if (reportId) receipt.current?.focus(); }, [reportId]);

  async function send() {
    if (request.current || reportId) return;
    const controller = new AbortController();
    request.current = controller;
    setCopyStatus(null);
    setSubmission({ pending: true });
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      // Keep retries of the same report idempotent even if its receipt was lost.
      if (attempt.current?.description !== description.trim()) {
        const bytes = crypto.getRandomValues(new Uint8Array(16));
        attempt.current = { description: description.trim(), id: Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('') };
      }
      const result = await sendProblemReport(metadata, description, attempt.current.id, controller.signal);
      if (result.reportId) {
        setIncludeLog(false);
        setCopyStatus(null);
      }
      setSubmission(result);
    } catch {
      setSubmission({ error: 'failed' });
    } finally {
      clearTimeout(timeout);
      request.current = null;
    }
  }

  async function copy(value, ref) {
    const element = ref.current;
    const active = () => ref.current === element && element?.textContent === value && element.closest('dialog')?.open;
    setCopyStatus(null);
    try {
      await copyText(value, { allowFallback: active, exactText: true });
      if (active()) setCopyStatus({ value, copied: true });
    } catch {
      if (active()) setCopyStatus({ value, copied: false });
    }
  }

  return <Dialog title={labels.report} className="latex-report-dialog" dismiss={dismiss} initialFocus={input}>
    <div className="latex-dialog-form latex-problem-report">
      {reportId ? <>
        <p className="latex-report-received" role="status"><CheckCircle2 size={18} aria-hidden="true" />{labels.sent}</p>
        <div className="latex-report-receipt">
          <span>{labels.receipt}</span>
          <code dir="ltr" tabIndex={-1} ref={receipt}>{reportId}</code>
          <Button icon={Copy} onClick={() => copy(reportId, receipt)}>{labels.copyId}</Button>
        </div>
      </> : <>
        <label>{labels.description}
          <textarea ref={input} dir="auto" rows={4} value={description} maxLength={2000} disabled={pending}
            placeholder={labels.placeholder} onChange={event => {
              setDescription(event.target.value);
              setCopyStatus(null);
              setSubmission({});
            }} />
        </label>
        <p className="latex-help">{labels.guidance} {labels.retention}</p>
      </>}
      <details onToggle={event => {
        if (!event.currentTarget.open && includeLog) {
          setIncludeLog(false);
          setCopyStatus(null);
        }
      }}>
        <summary>{labels.details} <code dir="ltr">{metadata.code}</code></summary>
        {readLog && <div>
          <label className="latex-checkbox">
            <input type="checkbox" checked={includeLog} aria-describedby={warning} onChange={(event) => {
              setIncludeLog(event.target.checked);
              setCopyStatus(null);
            }} />
            {labels.includeLog}
          </label>
          <p className="latex-help" id={warning}>{labels.logWarning}</p>
        </div>}
        <pre ref={preview} tabIndex={0} className="latex-paste-source" role="region" dir="ltr" lang="en" aria-label={labels.preview}>{text}</pre>
      </details>
      {copyStatus && <p role="status">{copyStatus.copied ? t('已复制', 'Copied') : labels.copyFailure}</p>}
      {error && <p role="alert" className="error-text">{labels[error]}{' '}
        <a href="../support/" hrefLang="en" target="_blank" rel="noopener noreferrer">{publicInfoLabels(locale)[0].label}</a>
      </p>}
      <div className="dialog-actions">
        <div className="latex-report-local">
          <Button icon={Copy} onClick={() => copy(text, preview)}>{t('复制', 'Copy')}</Button>
          <Button icon={Download} onClick={() => downloadBlob(new Blob([text], {
            type: 'application/json;charset=utf-8',
          }), 'fellowera-latex-issue.json')}>{labels.download}</Button>
        </div>
        <div className="latex-report-actions">
          <Button onClick={dismiss}>{reportId || pending ? t('关闭', 'Close') : t('取消', 'Cancel')}</Button>
          {!reportId && <Button variant="primary" disabled={pending} onClick={send}>
            {pending ? labels.sending : error ? labels.retry : labels.send}
          </Button>}
        </div>
      </div>
    </div>
  </Dialog>;
}
