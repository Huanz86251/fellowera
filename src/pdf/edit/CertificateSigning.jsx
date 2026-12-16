import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, BadgeCheck, Eye, EyeOff, LockKeyhole, SquareDashed, X } from 'lucide-react';
import { saveCopy } from '../../shared/io.js';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, Dialog, Loader } from '../../shared/ui.jsx';
import { samePage } from './session.js';
import './certificate-signing.css';

export function CertificateSigningPanel({ inventory, pages, target, placing, busy, place, invisible, select, proceed }) {
  const { t } = useLanguage();
  const [limit, setLimit] = useState(18);
  const data = inventory.value;
  const candidates = data?.fields ?? [];
  return <section className="pdf-tool-section certificate-targets" aria-label={t('选择签署位置', 'Choose signature placement')}>
    <h3>{t('使用证书签署', 'Sign with a certificate')}</h3>
    {inventory.pending && <Loader>{t('正在读取签名字段…', 'Reading signature fields…')}</Loader>}
    {inventory.error && <p className="error-text" role="alert">{t('无法读取此文件的签名字段。', 'The signature fields could not be read.')}</p>}
    {candidates.length > 0 && <div className="certificate-field-list">
      {candidates.slice(0, limit).map((field) => {
        const page = pages.find((page) => samePage(page.ref, field.widget?.page));
        const selected = target?.kind === 'existing' && target.name === field.fieldName;
        return <button type="button" key={field.field.objectNumber} aria-pressed={selected} disabled={!field.ready || busy}
          onClick={() => select(field, page)}>
          <strong dir="auto">{field.fieldName || t('签名字段', 'Signature field')}</strong>
          <span>{!field.ready ? t('签名字段已锁定', 'Locked signature field') : page ?
            t('第 ' + (page.index + 1) + ' 页', 'Page ' + (page.index + 1)) : t('无可见位置', 'No visible placement')}</span>
        </button>;
      })}
      {candidates.length > limit && <Button disabled={busy} onClick={() => setLimit(limit + 18)}>{t('显示更多字段', 'Show more fields')}</Button>}
    </div>}
    {data?.create && <div className="certificate-placement-actions">
      <Button icon={SquareDashed} disabled={busy} aria-pressed={placing} onClick={place}>{t('在页面放置签名框', 'Place a signature box')}</Button>
      <Button icon={EyeOff} disabled={busy} aria-pressed={target?.kind === 'new' && !target.placement}
        onClick={invisible}>{t('签署但不加可见标记', 'Sign without a visible mark')}</Button>
    </div>}
    {placing && <p>{t('在页面点击或拖出签名框。也可以用键盘选择「放在中间」。',
      'Click or drag a box on the page. You can also choose “Place in the middle” with the keyboard.')}</p>}
    {!inventory.pending && data && !data.create && !candidates.some(({ ready }) => ready) &&
      <p>{t('该文件没有可签署的字段。', 'This PDF has no available signature fields.')}</p>}
    {target && <div className="certificate-target-selected">
      <span>{target.visible ? t('签名位置 · 第 ' + (target.page + 1) + ' 页', 'Signature placement · Page ' + (target.page + 1)) :
        t('将使用不可见签名', 'Invisible signature selected')}</span>
      <Button icon={LockKeyhole} variant="primary" disabled={busy} onClick={proceed}>{t('选择证书', 'Choose certificate')}</Button>
    </div>}
  </section>;
}

export function CertificateSigningDialog({ editor, source, name, loadFile, target, hasSigned, close, openResult, report }) {
  const { t, language } = useLanguage();
  const passwordInput = useRef(null);
  const task = useRef(null);
  const client = useRef(null);
  const [file, setFile] = useState(null);
  const [identities, setIdentities] = useState([]);
  const [selection, setSelection] = useState('');
  const [visible, setVisible] = useState(target.visible);
  const [certify, setCertify] = useState('0');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState('');
  const [issue, setIssue] = useState('');
  const [result, setResult] = useState(null);
  const [saved, setSaved] = useState(false);
  const identity = identities.find(({ fingerprint }) => fingerprint === selection);
  const live = source.signal;

  function releaseIdentity() {
    client.current?.close();
    client.current = null;
  }
  useEffect(() => () => { task.current?.abort(); releaseIdentity(); }, []);

  const describeIssue = (key) => ({
    size: t('请选择 8 MiB 以内的 P12 或 PFX 文件。', 'Choose a P12 or PFX file up to 8 MiB.'),
    password: t('密码不匹配或文件已损坏。请核对密码后重试。', 'The password did not match or the file is damaged. Check the password and try again.'),
    container: t('无法读取此证书文件。请从签名身份管理工具重新导出 P12 或 PFX 文件。', 'This certificate file could not be read. Export it again as P12 or PFX from your digital ID manager.'),
    identity: t('文件中没有能匹配证书的签署密钥。', 'No supported signing key matches a certificate in this file.'),
    expired: t('此签署证书已过期。请选择有效证书。', 'This signing certificate has expired. Choose a current certificate.'),
    future: t('此签署证书尚未生效。', 'This signing certificate is not yet valid.'),
    'key-usage': t('此证书的用途不包含文档签署。', 'This certificate does not allow document signing.'),
    field: t('无法确认这个签名字段。请关闭窗口并重新选择位置。', 'This signature field could not be confirmed. Close this window and choose the placement again.'),
    permissions: t('该 PDF 的签名或编辑权限限制了这次签署。', 'This PDF’s signature or editing permissions prevent the requested signing.'),
    'first-signature': t('只有第一份签名可以认证此 PDF。', 'Only the first signature can certify this PDF.'),
    verify: t('无法验证生成的签名。请重试。', 'The generated signature could not be verified. Try again.'),
    timeout: t('此操作超时，可以重新选择证书或重试。', 'This operation took too long. Choose the certificate again or retry.'),
    connection: t('本机签署工具未能加载，可以重试。', 'The local signer could not load. Try again.'),
    download: t('无法下载文件。签署结果仍可下载。', 'The download could not finish. The signed copy is still available.'),
    sign: t('签署未完成。签署前的文件仍留在编辑器。', 'Signing did not finish. The prior copy is still open in the editor.'),
  })[key];

  async function run(kind, action, done) {
    if (task.current || live.aborted) return;
    const controller = new AbortController();
    const deadline = AbortSignal.timeout(kind === 'sign' ? 90_000 : 60_000);
    const signal = AbortSignal.any([controller.signal, live, deadline]);
    task.current = controller;
    setIssue('');
    setBusy(kind);
    try {
      const value = await action(signal);
      signal.throwIfAborted();
      done(value);
    } catch (error) {
      if (!live.aborted && !controller.signal.aborted) {
        const denied = ['ProtectedDocument', 'PermissionDenied', 'Forbidden'].includes(error.code ?? error.name);
        setIssue(deadline.aborted ? 'timeout' : denied ? 'permissions' : describeIssue(error.message) ? error.message :
          kind === 'download' ? 'download' : 'sign');
        if (kind === 'unlock' || deadline.aborted) {
          releaseIdentity();
          setIdentities([]);
          setSelection('');
          passwordInput.current?.focus();
        }
      }
    } finally {
      if (task.current === controller) {
        task.current = null;
        if (!live.aborted) setBusy('');
      }
    }
  }

  function dismiss() {
    task.current?.abort();
    task.current = null;
    releaseIdentity();
    close();
  }

  function unlock(event) {
    event.preventDefault();
    if (!file || task.current) return;
    const password = passwordInput.current.value;
    passwordInput.current.value = '';
    void run('unlock', async (signal) => {
      releaseIdentity();
      let api;
      try { api = await import('../certificate-signing.js'); } catch { throw new Error('connection'); }
      signal.throwIfAborted();
      const clientController = new AbortController();
      const worker = api.openCertificateSigner(AbortSignal.any([live, clientController.signal]));
      client.current = { ...worker, close: () => { clientController.abort(); worker.close(); } };
      const stop = () => clientController.abort();
      signal.addEventListener('abort', stop, { once: true });
      try { return await worker.unlock(file, password); }
      finally { signal.removeEventListener('abort', stop); }
    }, (opened) => {
      setIdentities(opened);
      setSelection((opened.find(({ issue }) => !issue) ?? opened[0]).fingerprint);
      setFile(null);
    });
  }

  function changeFile() {
    releaseIdentity();
    setIdentities([]);
    setSelection('');
    setFile(null);
    setIssue('');
  }

  function finish(event) {
    event.preventDefault();
    const signer = client.current;
    if (!identity || identity.issue || !signer) return;
    void run('sign', async (signal) => {
      signal.addEventListener('abort', releaseIdentity, { once: true });
      try {
        const { signCertificateCopy } = await import('../certificate-signing.js');
        signal.throwIfAborted();
        const file = await loadFile();
        signal.throwIfAborted();
        return await signCertificateCopy(editor, { file, name, password: source.password }, target, identity, { visible,
          certify: Number(certify), reason: reason.trim(), label: t('数字签名', 'Digitally signed') }, signer.key(selection), signal);
      } finally { signal.removeEventListener('abort', releaseIdentity); }
    }, (value) => {
      releaseIdentity();
      setIdentities([]);
      setSelection('');
      setResult({ ...value, subject: identity.subject });
    });
  }

  function download() {
    void run('download', (signal) => saveCopy(result.file.name, result.file.size, () => result.file, signal), () => {
      setSaved(true);
      report(t('已下载签署后的 PDF。', 'Downloaded the signed PDF.'));
    });
  }

  const formatDate = (value) => new Intl.DateTimeFormat(language === 'zh' ? 'zh-CN' : 'en', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(value));
  return <Dialog title={t('使用证书签署 PDF', 'Sign PDF with a certificate')} className="certificate-signing-dialog" dismiss={dismiss}
    description={t('签署发生在本机。证书与密码仅用于这次签署。', 'Signing happens on this device. The signing identity and password are used for this session.')}>
    <div className="certificate-document"><strong dir="auto">{name}</strong>
      {target.visible && <span>{t('第 ' + (target.page + 1) + ' 页', 'Page ' + (target.page + 1))}</span>}</div>
    {issue && <p className="error-text" role="alert">{describeIssue(issue)}</p>}
    {!result && !identity && <form className="certificate-form" onSubmit={unlock}>
      <label className="field">{t('证书文件（P12 或 PFX）', 'Certificate file (P12 or PFX)')}
        <input type="file" accept=".p12,.pfx,application/x-pkcs12" disabled={Boolean(busy)} onChange={(event) => {
          setFile(event.currentTarget.files[0] ?? null);
          setIssue('');
          passwordInput.current?.focus();
        }} /></label>
      <label className="field">{t('证书密码', 'Certificate password')}
        <input type="password" ref={passwordInput} autoComplete="off" disabled={Boolean(busy)} /></label>
      <div className="dialog-actions"><Button onClick={dismiss}>{t('取消', 'Cancel')}</Button>
        <button className="button primary" disabled={!file || Boolean(busy)} type="submit">{t('读取证书', 'Unlock certificate')}</button></div>
    </form>}
    {!result && identity && <form className="certificate-form" onSubmit={finish}>
      {identities.length > 1 && <label className="field">{t('签署证书', 'Signing identity')}
        <select value={selection} onChange={(event) => setSelection(event.target.value)} disabled={Boolean(busy)}>
          {identities.map((entry) => <option key={entry.fingerprint} value={entry.fingerprint} disabled={Boolean(entry.issue)}>
            {entry.subject || entry.fingerprint.slice(0, 12)}</option>)}</select></label>}
      <div className="certificate-identity">
        <LockKeyhole size={19} aria-hidden="true" />
        <div><strong dir="auto">{identity.subject || identity.fingerprint.slice(0, 12)}</strong>
          <p dir="auto">{t('签发者', 'Issuer')} · {identity.issuer}</p>
          <p>{t('有效期至', 'Expires')} · {formatDate(identity.notAfter)}</p></div>
      </div>
      <details className="certificate-fingerprint"><summary>{t('证书指纹', 'Certificate fingerprint')}</summary>
        <code>{identity.fingerprint}</code></details>
      {identity.issue && <p className="error-text" role="alert">{describeIssue(identity.issue)}</p>}
      {!hasSigned && <label className="field">{t('签署方式', 'Signature permissions')}
        <select value={certify} onChange={(event) => setCertify(event.target.value)} disabled={Boolean(busy)}>
          <option value="0">{t('批准签名', 'Approval signature')}</option>
          <option value="1">{t('认证并锁定后续编辑', 'Certify and lock further changes')}</option>
          <option value="2">{t('认证后可填表和签署', 'Certify and allow form filling and signing')}</option>
          <option value="3">{t('认证后可填表、签署和批注', 'Certify and allow forms, signatures and comments')}</option>
        </select></label>}
      {target.visible && <label className="certificate-check"><input type="checkbox" checked={visible} disabled={Boolean(busy)}
        onChange={(event) => setVisible(event.target.checked)} />{t('在选中位置显示数字签名', 'Show a signature mark at the selected position')}</label>}
      <label className="field">{t('签署原因（选填）', 'Signing reason (optional)')}
        <input value={reason} maxLength={160} onChange={(event) => setReason(event.target.value)} disabled={Boolean(busy)} /></label>
      <div className="dialog-actions"><Button icon={X} disabled={Boolean(busy)} onClick={changeFile}>{t('更换证书', 'Change certificate')}</Button>
        <button className="button primary" type="submit" disabled={Boolean(busy || identity.issue)}>{t('签署 PDF', 'Sign PDF')}</button></div>
    </form>}
    {busy && <Loader>{busy === 'unlock' ? t('正在本机读取证书…', 'Unlocking the local certificate…') :
      busy === 'sign' ? t('正在签署并验证新副本…', 'Signing and verifying the new PDF…') : t('正在保存 PDF…', 'Saving the PDF…')}</Loader>}
    {result && <div className="certificate-result">
      <div className="certificate-identity" role="status"><BadgeCheck size={20} aria-hidden="true" />
        <div><strong>{t('新签名已通过本机校验', 'New signature verified on this device')}</strong>
          <p dir="auto">{result.subject} · {result.time}</p></div></div>
      <div className="dialog-actions"><Button icon={Eye} disabled={Boolean(busy)} onClick={() => openResult(result.file, !saved, target.page + 1)}>
        {t('打开签署版', 'Open signed PDF')}</Button>
        <Button icon={ArrowDownToLine} variant="primary" disabled={Boolean(busy)} onClick={download}>
          {t('下载签署版', 'Download signed PDF')}</Button></div>
    </div>}
  </Dialog>;
}
