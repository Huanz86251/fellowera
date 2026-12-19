import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, BadgeCheck, CircleAlert, GitCompareArrows, Shield, Upload } from 'lucide-react';
import { PDFDateString } from 'pdfjs-dist';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader } from '../shared/ui.jsx';
import { downloadBlob } from '../shared/io.js';
import { createFeatureLoader } from '../shared/feature-module.js';
import { signatureLimit } from './signature-ranges.js';
import { signatureReportContent } from './signature-report-content.js';
import { exportSignatureReport, signatureReportEvidence, signatureReviewHasContent } from './signature-report-client.js';
import { integrityLabels, signatureResultName, trustLabels, verificationFindings } from './signature-review-labels.js';
import { readSignatureCertificates, verifyPdfSignatures } from './verify-signatures.js';
import { SignatureLocations, SignedChangeReview } from './SignedChangeReview.jsx';
import { usePdfValue } from './usePdfValue.js';
import './signature-verification.css';

const loadSignedReview = createFeatureLoader('signed-review', ['reviewSignedPdf'], () => import('./signed-review.js'));

function SignatureResult({ result, file, compare, showLocation, review }) {
  const { t, locale, formatNumber } = useLanguage();
  const { signature, certificate, integrity, issue, signedEnd, laterRevisions, extraBytes, trust, hash, hasTimestamp } = result;
  const verified = integrity === 'verified';
  const invalid = integrity === 'invalid';
  const hasLaterBytes = extraBytes > 0 && !signature.coversWholeDocument;
  const StatusIcon = verified ? BadgeCheck : invalid ? CircleAlert : Shield;
  const formatDate = (date) => date && new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(date));
  const claimedTime = PDFDateString.toDateObject(signature.signingTime);
  const name = signatureResultName(result, t);
  const reviewEntry = review.value?.entries.get(signature.id);
  const signedCopy = () => new File([file.slice(0, signedEnd)], file.name.replace(/\.pdf$/i, '') + t('-签署版本.pdf', '-signed-revision.pdf'),
    { type: 'application/pdf' });
  return <article className="signature-result" aria-label={name}>
    <div className="signature-result-title"><h3 dir="auto">{name}</h3>
      <span className="signature-outcome" data-integrity={integrity}><StatusIcon size={16} aria-hidden="true" />
        {t(...integrityLabels[integrity])}</span>
    </div>
    {verified ? <dl className="signature-revision">
      <div><dt>{t('签署后的版本', 'After signing')}</dt><dd>{laterRevisions > 0 ?
        t('检测到 {count} 次后续修订。', laterRevisions === 1 ? '{count} later revision detected.' :
          '{count} later revisions detected.', { count: formatNumber(laterRevisions) }) : hasLaterBytes ?
          t('签署版本之后还有额外字节。', 'The file contains extra bytes after the signed revision.') : t('签名覆盖当前版本。', 'The signature covers the current revision.')}</dd></div>
      <div><dt>{t('证书信任', 'Certificate trust')}</dt><dd>{t(...trustLabels[trust])}</dd></div>
    </dl> : <p className="signature-finding">{t(...verificationFindings[issue])}</p>}
    {verified && <SignedChangeReview entry={reviewEntry} show={showLocation} later={hasLaterBytes}
      pending={review.pending} limited={review.value?.limited} />}
    {verified && reviewEntry?.locations.length > 0 && <div className="signature-field-location">
      <span>{t('签名位置', 'Signature location')}</span>
      <SignatureLocations places={reviewEntry.locations} label={name} show={showLocation} />
    </div>}
    {verified && hasLaterBytes && <div className="signature-result-actions">
      <Button icon={GitCompareArrows} onClick={() => compare(signedCopy())}>{t('对比签署版本', 'Compare signed revision')}</Button>
      <Button icon={ArrowDownToLine} onClick={() => { const copy = signedCopy(); downloadBlob(copy, copy.name); }}>
        {t('下载签署版本', 'Download signed revision')}</Button>
    </div>}
    <details className="signature-details">
      <summary>{t('签名与证书详情', 'Signature and certificate details')}</summary>
      <dl>
        <div><dt>{t('签名格式', 'Signature format')}</dt><dd>{signature.subFilter ?? t('未标明', 'Unspecified')}{hash && ` · ${hash}`}</dd></div>
        {signature.fieldName && <div><dt>{t('签名字段', 'Signature field')}</dt><dd dir="auto">{signature.fieldName.slice(0, 240)}</dd></div>}
        {claimedTime && <div><dt>{t('文件记录的签署日期', 'Recorded signing date')}</dt><dd>{formatDate(claimedTime)}</dd></div>}
        {certificate && <>
          <div><dt>{t('签发方', 'Issuer')}</dt><dd dir="auto">{certificate.issuer}</dd></div>
          <div><dt>{t('证书有效期', 'Certificate validity')}</dt><dd>{formatDate(certificate.notBefore)} – {formatDate(certificate.notAfter)}</dd></div>
          <div><dt>{t('SHA-256 指纹', 'SHA-256 fingerprint')}</dt><dd><code>{certificate.fingerprint}</code></dd></div>
        </>}
        {hasTimestamp && <div><dt>{t('时间戳', 'Timestamp')}</dt><dd>{t('附有时间戳，尚未验证。', 'An attached timestamp is present and has not been verified.')}</dd></div>}
        {signature.reason && <div><dt>{t('签署方填写的原因', 'Recorded reason')}</dt><dd dir="auto">{signature.reason.slice(0, 400)}</dd></div>}
      </dl>
    </details>
  </article>;
}

export function SignatureVerificationDialog({ file, reader, inventory, source, allowCopy, hidden, compare, showLocation, close }) {
  const { t, locale, formatNumber } = useLanguage();
  const [verification, setVerification] = useState(null);
  const [includeContent, setIncludeContent] = useState(false);
  const [proposed, setProposed] = useState(null);
  const [busy, setBusy] = useState(null);
  const [problem, setProblem] = useState('');
  const [cancelled, setCancelled] = useState(null);
  const [reviewAttempt, setReviewAttempt] = useState(0);
  const task = useRef(null);
  const trustInput = useRef(null);
  const signatures = inventory.value;
  const results = verification?.results;
  const anchors = verification?.anchors ?? [];
  const canVerify = Boolean(globalThis.crypto?.subtle);
  const verified = results?.filter(({ integrity }) => integrity === 'verified');
  const reviewKey = verified?.length ? JSON.stringify([reviewAttempt, ...verified.map(({ signature, signedEnd }) => [signature.id, signedEnd])]) : null;
  const review = usePdfValue(reviewKey, () => {
    const controller = new AbortController();
    const signal = AbortSignal.any([source.signal, controller.signal, AbortSignal.timeout(90_000)]);
    const request = loadSignedReview(signal).then(({ reviewSignedPdf }) => reviewSignedPdf(source, verified, signal));
    request.abort = () => controller.abort();
    return request;
  });
  const reportContentAvailable = allowCopy && signatureReviewHasContent(review.value);
  const reportProblem = problem === 'report' || problem === 'report-timeout';

  useEffect(() => () => { task.current?.abort(); task.current = null; }, []);
  useEffect(() => { if (canVerify && signatures?.length) check([]); }, [signatures, canVerify]);

  async function run(kind, operation, done) {
    if (task.current) return;
    const controller = new AbortController();
    const deadline = AbortSignal.timeout(90_000);
    const signal = AbortSignal.any([source.signal, controller.signal, deadline]);
    task.current = controller;
    setProblem('');
    setCancelled(null);
    setBusy({ kind, done: 0 });
    try {
      const value = await operation(signal);
      signal.throwIfAborted();
      done(value);
    } catch {
      if (!source.signal.aborted && !controller.signal.aborted) {
        setProblem(deadline.aborted ? (kind === 'report' ? 'report-timeout' : 'timeout') : kind);
      }
    } finally {
      if (task.current === controller) { task.current = null; if (!source.signal.aborted) setBusy(null); }
    }
  }

  function check(selected = anchors) {
    const checkedAt = new Date().toISOString();
    run('verify', (signal) => verifyPdfSignatures({ reader, file, signatures, anchors: selected, checkedAt, signal,
      progress: (done, total) => { if (!signal.aborted) setBusy({ kind: 'verify', done, total }); } }), (value) => {
      setProposed(null);
      setVerification({ checkedAt, anchors: selected, results: value });
    });
  }

  function downloadReport() {
    run('report', (signal) => {
      const evidence = signatureReportEvidence({
        verification, review, inventoryCount: signatures.length, allowCopy, includeContent: reportContentAvailable && includeContent,
        recordedDate: (value) => PDFDateString.toDateObject(value)?.toISOString(),
      });
      return exportSignatureReport(file, signatureReportContent(file, evidence, t, locale), signal);
    }, (pdf) => downloadBlob(pdf, file.name.replace(/\.pdf$/i, '') + t('-验签报告.pdf', '-verification-report.pdf')));
  }

  function choose(files) {
    if (!files.length) return;
    run('certificates', (signal) => readSignatureCertificates(files, signal), (choices) => {
      const unique = new Map([...anchors, ...choices].map((entry) => [entry.fingerprint, entry]));
      if (unique.size > 24) { setProblem('certificates'); return; }
      setProposed([...unique.values()]);
    });
  }

  function cancel() {
    task.current?.abort();
    task.current = null;
    setBusy(null);
    setCancelled(busy?.kind);
  }

  return <Dialog wide active={!hidden} title={t('验证 PDF 签名', 'Verify PDF signatures')} dismiss={close} className="signature-verification-dialog">
    <p className="signature-file" dir="auto">{file.name}</p>
    {inventory.pending && <Loader>{t('正在读取签名字段…', 'Reading signature fields…')}</Loader>}
    {inventory.error && <p className="error-text" role="alert">{t('无法读取 PDF 的签名字段。', 'The PDF signature fields could not be read.')}</p>}
    {signatures?.length === 0 && <p>{t('从表单字段中没有读到证书签名。', 'No certificate signatures were read from the PDF’s form fields.')}</p>}
    {signatures?.length > 0 && !canVerify && <p role="status">{t('签名验真需要 HTTPS 或本地回环地址。', 'Signature verification requires HTTPS or a local loopback address.')}</p>}
    {signatures?.length > signatureLimit && <p className="muted">{t('共读到 {count} 份签名，本次检查最近的 {limit} 份。',
      '{count} signatures found. This check covers the latest {limit}.',
      { count: formatNumber(signatures.length), limit: formatNumber(signatureLimit) })}</p>}
    {busy && <div className="signature-verification-progress">
      <Loader value={busy.done} max={busy.total} phase={busy.kind}
        progressLabel={busy.kind === 'verify' ? t('已检查的签名', 'Signatures checked') : undefined}>
        {busy.kind === 'verify' ? t('正在本机核验签名…', 'Verifying signatures on this device…') : busy.kind === 'report' ?
        t('正在本机生成报告…', 'Preparing the report on this device…') : t('正在读取证书…', 'Reading certificates…')}</Loader>
      <Button onClick={cancel}>{t('取消', 'Cancel')}</Button>
    </div>}
    {problem && <p role="alert" className="error-text">{reportProblem ? t('未能生成核验报告。可以重新下载。',
      'The verification report could not be created. You can try downloading it again.') : problem === 'certificates' ? t('请选择有效的 PEM 或 DER 证书。最多 24 张，每个文件不超过 256 KiB。',
      'Choose valid PEM or DER certificates. Use up to 24 certificates in files of 256 KiB or less.') : problem === 'timeout' ?
        t('签名检查超时，可以再试一次。', 'The check timed out. You can try again.') : t('签名检查未完成，可以再试一次。', 'The signature check did not finish. You can try again.')}</p>}
    {cancelled && <p role="status">{cancelled === 'report' ? t('已取消生成报告。', 'Report cancelled.') : t('已取消本次检查。', 'Check cancelled.')}</p>}
    {!busy && canVerify && signatures?.length > 0 && ((problem && !reportProblem) || (cancelled && cancelled !== 'report')) &&
      <Button onClick={() => check()}>{t('重新验证', 'Verify again')}</Button>}
    {(!busy || busy.kind === 'report') && results?.length > 0 && !review.pending && <div className="signature-report-controls">
      <Button icon={ArrowDownToLine} aria-disabled={Boolean(busy)} onClick={downloadReport}>{t('下载 PDF 验签报告', 'Download PDF verification report')}</Button>
      {reportContentAvailable && <label><input type="checkbox" checked={includeContent} disabled={Boolean(busy)} onChange={(event) => setIncludeContent(event.target.checked)} />
        {t('包括表单值和批注文字', 'Include form values and comment text')}</label>}
    </div>}
    {(!busy || busy.kind === 'report') && results && <div className="signature-results">{results.map((result) =>
      <SignatureResult key={result.signature.id} result={result} file={file} compare={compare} showLocation={showLocation} review={review} />)}</div>}
    {!busy && review.pending && <Loader>{t('正在本机核对签署后的版本和签名位置…', 'Reviewing later revisions and signature locations on this device…')}</Loader>}
    {!busy && review.error && <Button onClick={() => setReviewAttempt((value) => value + 1)}>
      {t('重新检查签署后的改动和位置', 'Retry revision and location review')}</Button>}
    {!busy && results?.some(({ integrity }) => integrity === 'verified') && <section className="signature-trust" aria-label={t('本次证书信任设置', 'Certificate trust for this check')}>
      <p>{t('仅在本机检查证书链。撤销状态和可信时间戳需要另外核对。', 'Certificate chains are checked locally. Revocation and trusted timestamps require separate checks.')}</p>
      <p className="muted">{t('如需确认身份，请选择从可信来源单独取得的签署人证书或根证书。', 'To confirm an identity, select a signer or root certificate from a source you already trust.')}</p>
      {proposed && <ul className="signature-anchors">{proposed.map(({ subject, fingerprint }) => <li key={fingerprint}>
        <span dir="auto">{subject}</span><code>{fingerprint}</code></li>)}</ul>}
      <input ref={trustInput} type="file" accept=".pem,.cer,.crt,.der,application/pkix-cert" multiple hidden
        onChange={(event) => { const files = Array.from(event.currentTarget.files); event.currentTarget.value = ''; choose(files); }} />
      <div className="signature-result-actions">
        <Button icon={Upload} onClick={() => trustInput.current?.click()}>{t('选择可信证书', 'Choose trusted certificates')}</Button>
        {anchors.length > 0 && <Button onClick={() => check([])}>{t('清除所选证书', 'Clear selected certificates')}</Button>}
        {proposed && <Button variant="primary" onClick={() => check(proposed)}>{t('用这些证书核验', 'Check with these certificates')}</Button>}
      </div>
    </section>}
  </Dialog>;
}
