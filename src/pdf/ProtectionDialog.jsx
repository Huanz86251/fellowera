import { useEffect, useId, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowLeft, Copy, Eye, EyeOff, KeyRound, LockKeyhole, RotateCcw, ShieldCheck } from 'lucide-react';
import { saveCopy } from '../shared/io.js';
import { useScopedCopy } from '../shared/use-scoped-copy.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, IconButton, Loader, Segmented, useFocusRequest } from '../shared/ui.jsx';
import { runPdfProtection } from './protection-client.js';
import { createPdfPassword, defaultPermissions, protectionIssue } from './protection.js';
import './protection.css';

function PasswordField({ label, value, change, disabled, readOnly }) {
  const { t } = useLanguage();
  const [visible, setVisible] = useState(false);
  const id = useId();
  return <div className="field protection-field"><label htmlFor={id}>{label}</label>
    <span className="protection-password"><input id={id} type={visible ? 'text' : 'password'} value={value} onChange={change && ((event) => change(event.target.value))}
      autoComplete="off" autoCapitalize="off" spellCheck={false} disabled={disabled} readOnly={readOnly} maxLength={512} />
      <IconButton icon={visible ? EyeOff : Eye} aria-pressed={visible} disabled={disabled}
        label={(visible ? t('隐藏 ', 'Hide ') : t('显示 ', 'Show ')) + label} onClick={() => setVisible(!visible)} /></span>
  </div>;
}

function protectionFileName(name, action) {
  return name.replace(/(?:\.(?:protected|unprotected))?\.pdf$/i, '') + (action === 'remove' ? '.unprotected.pdf' : '.protected.pdf');
}

export function ProtectionDialog({ mode, filename, source, loadFile, close, report, encrypted }) {
  const { t, direction } = useLanguage();
  const [prepared, setPrepared] = useState(null);
  const [action, setAction] = useState(!encrypted ? 'add' : mode === 'remove-protection' ? 'remove' : 'change');
  const [currentPassword, setCurrentPassword] = useState('');
  const [openPassword, setOpenPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [ownerPassword, setOwnerPassword] = useState(createPdfPassword);
  const [requireOpening, requirePassword] = useState(true);
  const [options, setOptions] = useState(defaultPermissions);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  const [result, setResult] = useState(null);
  const clipboard = useScopedCopy(result, { signal: source.signal });
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const life = useRef(null);
  const job = useRef(null);
  const [readyHeading, focusReady] = useFocusRequest();
  const active = Boolean(progress || saving);
  const errors = {
    size: t('一次可处理不超过 128 MiB 的 PDF。', 'Password protection supports PDF files up to 128 MiB.'),
    signed: t('此 PDF 含数字签名。重新写入文件会使签名失效。', 'This PDF has a digital signature. Rewriting the file would invalidate it.'),
    unsupported: t('此文件的结构或保护方式暂不支持。', 'This PDF structure or protection type could not be processed.'),
    engine: t('本机加密组件没有启动。请重新打开此工具。', 'The local encryption engine could not start. Reopen this tool to try again.'),
    source: t('原文件的保护状态和当前操作不匹配。请重新打开 PDF。', 'The source protection does not match this operation. Reopen the PDF.'),
    current: t('请输入当前管理密码。', 'Enter the current permissions password.'),
    new: t('密码不能为空，最多 127 个 UTF-8 字节，且不能包含换行或控制字符。', 'Use a nonempty password of up to 127 UTF-8 bytes, without line breaks or control characters.'),
    mismatch: t('两次输入的打开密码不同。', 'The two opening passwords differ.'),
    distinct: t('打开密码和管理密码需要不同。', 'Use different opening and permissions passwords.'),
    incorrect: t('当前密码无法打开文件。请核对管理密码。', 'The password cannot open this file. Check the current permissions password.'),
    owner: t('当前密码可以打开 PDF。要更改保护，请输入管理密码。', 'This password opens the PDF. Enter the permissions password to change its protection.'),
    noRestrictions: t('请选择至少一项权限限制，或开启打开密码。', 'Choose at least one restriction or require an opening password.'),
    verification: t('未通过副本校验。请尝试重新设置密码。', 'The copy did not pass verification. Try setting the passwords again.'),
    write: t('无法写入加密副本。', 'The encrypted copy could not be written.'),
    download: t('下载未完成。可再试一次。', 'The download did not finish. Try again.'),
    clipboard: t('剪贴板不可用。可显示密码后手动复制。', 'Clipboard access is unavailable. You can reveal and copy the password manually.'),
  };

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([source.signal, controller.signal]);
    life.current = signal;
    (async () => {
      const file = await loadFile();
      signal.throwIfAborted();
      const reference = file !== source.file ? source.file : undefined;
      await runPdfProtection('inspect', { file, reference, encrypted }, signal);
      signal.throwIfAborted();
      setPrepared({ file, reference });
    })().catch((issue) => { if (!signal.aborted) setError(issue.message); });
    return () => controller.abort();
  }, []);

  function option(key, value) {
    setOptions((current) => ({ ...current, [key]: value }));
    setError('');
  }

  async function prepare(event) {
    event.preventDefault();
    if (!prepared || job.current) return;
    const settings = { action, currentPassword, requireOpening, openPassword, ownerPassword, ...options };
    const issue = protectionIssue(settings);
    if (issue) { setError(issue); return; }
    if (action !== 'remove' && requireOpening && openPassword !== confirm) { setError('mismatch'); return; }
    const controller = new AbortController();
    const signal = AbortSignal.any([life.current, controller.signal]);
    job.current = controller;
    setError('');
    setProgress('source');
    try {
      const saved = await runPdfProtection('save', { ...prepared, settings }, signal, setProgress);
      signal.throwIfAborted();
      setResult({ ...saved, name: protectionFileName(filename, action), action });
      setCurrentPassword('');
      setOpenPassword('');
      setConfirm('');
      focusReady();
    } catch (issue) { if (!signal.aborted) setError(issue.message); }
    finally {
      job.current = null;
      if (!life.current.aborted) setProgress('');
    }
  }

  async function download() {
    if (!result || saving) return;
    const signal = life.current;
    setSaving(true);
    setError('');
    try {
      await saveCopy(result.name, result.blob.size, () => result.blob, signal);
      if (!signal.aborted) report(t('已下载 PDF 副本。', 'Downloaded the PDF copy.'));
    } catch (issue) { if (!signal.aborted && issue.name !== 'AbortError') setError('download'); }
    finally { if (!signal.aborted) setSaving(false); }
  }

  async function copyOwner() {
    try { if (await clipboard.copy(ownerPassword)) setCopied(true); }
    catch { setError('clipboard'); }
  }

  const title = t('PDF 密码保护', 'PDF password protection');
  const openingLabel = t('打开密码', 'Opening password');
  const ownerLabel = t('管理密码', 'Permissions password');
  const edits = {
    all: t('允许所有修改', 'Allow all editing'), comments: t('批注和填写表单', 'Comment and fill forms'),
    forms: t('只填写现有表单', 'Fill existing forms only'), pages: t('只整理页面', 'Organize pages only'), none: t('禁止修改', 'No editing'),
  };
  const printing = { full: t('允许高分辨率打印', 'Allow full resolution'), low: t('仅低分辨率打印', 'Low resolution only'), none: t('禁止打印', 'No printing') };
  const phases = { source: t('正在检查原文件…', 'Checking the source PDF…'), write: t('正在加密副本…', 'Encrypting the copy…'),
    verify: t('正在验证密码和权限…', 'Verifying passwords and permissions…') };
  return <Dialog wide className="pdf-protection-dialog" dir={direction} title={title} dismiss={close}>
    <div className="protection-document"><LockKeyhole size={17} aria-hidden="true" /><strong>{filename}</strong>
      <span className="protection-local"><ShieldCheck size={15} aria-hidden="true" />{t('本机处理', 'On this device')}</span></div>
    {!prepared && !error && <Loader>{t('正在检查 PDF…', 'Checking the PDF…')}</Loader>}
    {prepared && !result && <form className="protection-form" onSubmit={prepare}>
      {encrypted && <Segmented label={t('保护操作', 'Protection action')} value={action} onChange={(value) => { setAction(value); setError(''); }}
        items={[{ id: 'change', label: t('更改保护', 'Change protection'), disabled: active },
          { id: 'remove', label: t('移除保护', 'Remove protection'), disabled: active }]} />}
      <div className="protection-columns">
        <div className="protection-main">
          {encrypted && <>
            <PasswordField label={t('当前管理密码', 'Current permissions password')} value={currentPassword} change={setCurrentPassword} disabled={active} />
            <p className="muted">{t('管理密码用于更改保护。有些文件使用单独的打开密码。', 'The permissions password authorizes protection changes. Some files use a separate opening password.')}</p>
          </>}
          {action !== 'remove' ? <>
            <label className="protection-check"><input type="checkbox" checked={requireOpening} disabled={active} onChange={(event) => { requirePassword(event.target.checked); setError(''); }} />
              {t('打开 PDF 时要求密码', 'Require a password to open the PDF')}</label>
            {requireOpening && <>
              <PasswordField label={openingLabel} value={openPassword} change={setOpenPassword} disabled={active} />
              <PasswordField label={t('确认打开密码', 'Confirm opening password')} value={confirm} change={setConfirm} disabled={active} />
            </>}
            {!requireOpening && <p className="muted">{t('副本仍会加密，打开时无需输入密码。请至少选择一项权限限制。', 'The copy stays encrypted and opens without a password. Choose at least one permission restriction.')}</p>}
          </> : <p className="protection-info">{t('生成可直接打开的副本，同时移除原 PDF 的打印、复制和修改限制。',
            'Create a copy that opens directly and removes the PDF printing, copying, and editing restrictions.')}</p>}
        </div>
        {action !== 'remove' && <div className="protection-side">
          <h3>{t('打开后的权限', 'Permissions after opening')}</h3>
          <label className="field">{t('打印', 'Printing')}<select aria-label={t('打印', 'Printing')} disabled={active} value={options.print} onChange={(event) => option('print', event.target.value)}>
            {Object.entries(printing).map(([key, value]) => <option value={key} key={key}>{value}</option>)}</select></label>
          <label className="field">{t('修改', 'Editing')}<select aria-label={t('修改', 'Editing')} disabled={active} value={options.edit} onChange={(event) => option('edit', event.target.value)}>
            {Object.entries(edits).map(([key, value]) => <option value={key} key={key}>{value}</option>)}</select></label>
          <label className="protection-check"><input type="checkbox" checked={options.copy} disabled={active} onChange={(event) => option('copy', event.target.checked)} />
            {t('允许复制和提取内容', 'Allow copying and extracting content')}</label>
          <p className="muted">{t('这些权限由支持 PDF 权限的阅读器执行。', 'These permissions are applied by PDF viewers that support them.')}</p>
          <details className="protection-owner" open={!requireOpening ? true : undefined}>
            <summary>{t('查看或设置管理密码', 'View or set the permissions password')}</summary>
            <PasswordField label={ownerLabel} value={ownerPassword} change={setOwnerPassword} disabled={active} />
            <Button icon={RotateCcw} disabled={active} onClick={() => setOwnerPassword(createPdfPassword())}>{t('生成新的管理密码', 'Generate a new permissions password')}</Button>
          </details>
        </div>}
      </div>
      {error && <p className="error-text" role="alert">{errors[error] ?? errors.unsupported}</p>}
      <div className="dialog-actions protection-actions">
        {active ? <><Loader phase={progress}>{phases[progress]}</Loader><Button onClick={() => job.current?.abort()}>{t('取消处理', 'Cancel operation')}</Button></> :
          <><Button onClick={close}>{t('关闭', 'Close')}</Button><button type="submit" className="button primary"><KeyRound size={16} aria-hidden="true" />
            {action === 'remove' ? t('生成无保护副本', 'Prepare unlocked copy') : t('生成加密副本', 'Prepare protected copy')}</button></>}
      </div>
    </form>}
    {result && <div className="protection-result">
      <div className="protection-result-heading"><ShieldCheck size={23} aria-hidden="true" /><div>
        <h3 ref={readyHeading} tabIndex={-1}>{result.action === 'remove' ? t('无保护副本已就绪', 'Unlocked copy is ready') : t('加密副本已验证', 'Protected copy is verified')}</h3>
        <p>{result.name} · {result.pages} {t('页', result.pages === 1 ? 'page' : 'pages')}</p></div></div>
      {result.action !== 'remove' && <>
        <div className="protection-summary"><span>AES-256</span><span>{requireOpening ? t('打开时需要密码', 'Password required to open') : t('可直接打开', 'Opens without a password')}</span>
          <span>{printing[options.print]}</span><span>{edits[options.edit]}</span><span>{options.copy ? t('允许复制', 'Copying allowed') : t('禁止复制', 'Copying restricted')}</span></div>
        <div className="protection-result-secret">
          <p>{t('保存管理密码。以后更改权限或移除保护时会用到。', 'Keep the permissions password for future changes or removal.')}</p>
          <div><PasswordField label={ownerLabel} value={ownerPassword} readOnly disabled={saving} />
            <Button icon={Copy} disabled={saving} onClick={copyOwner}>{t('复制管理密码', 'Copy permissions password')}</Button></div>
          {copied && <small role="status">{t('已复制到剪贴板。', 'Copied to the clipboard.')}</small>}
        </div>
      </>}
      {error && <p className="error-text" role="alert">{errors[error] ?? errors.unsupported}</p>}
      <div className="dialog-actions protection-actions"><Button icon={ArrowLeft} disabled={saving} onClick={() => {
        setResult(null); setError(''); setCopied(false); setOwnerPassword(createPdfPassword());
      }}>{t('返回设置', 'Back to settings')}</Button>
        <Button icon={ArrowDownToLine} variant="primary" disabled={saving} onClick={download}>{t('下载 PDF 副本', 'Download PDF copy')}</Button></div>
    </div>}
    {!prepared && error && <p className="error-text" role="alert">{errors[error] ?? errors.unsupported}</p>}
  </Dialog>;
}
