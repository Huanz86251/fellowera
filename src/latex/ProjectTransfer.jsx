import { useEffect, useRef, useState } from 'react';
import { ArrowRightLeft, CheckCircle2 } from 'lucide-react';
import { webLocale } from '../app/web-locales.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, useFocusRequest } from '../shared/ui.jsx';
import { projectTransferRequest, readProjectSharing } from './accountProjectSharing.js';
import strings from './project-transfer-copy.json' with { type: 'json' };

function message(code) {
  if (['transfer-changed', 'transfer-unavailable'].includes(code)) return 'changed';
  if (['account-quota-limit', 'working-draft-limit'].includes(code)) return 'quota';
  return code === 'transfer-unsupported' ? 'unsupported' : 'failed';
}

function editorLabel(person) {
  return [person.displayName, person.email].filter(Boolean).join(' · ');
}

export function ProjectTransferButton({ state, disabled, open, name }) {
  const { locale } = useLanguage();
  const copy = strings[webLocale(locale).id] ?? strings.en;
  return <Button icon={ArrowRightLeft} aria-haspopup="dialog" aria-describedby={name}
    disabled={disabled} onClick={open}>
    {copy[state === 'available' ? 'title' : state]}
  </Button>;
}

export function ProjectTransferDialog({ project, checkpointOwner, dismiss }) {
  const { t, locale, formatNumber } = useLanguage();
  const copy = strings[webLocale(locale).id] ?? strings.en;
  const [step, setStep] = useState(null);
  const [editors, setEditors] = useState([]);
  const [memberId, setMemberId] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [notice, focusNotice] = useFocusRequest();
  const active = useRef(null);
  const selected = editors.find(row => row.removalId === memberId);
  const state = step?.state;
  const incoming = state === 'incoming';
  const completed = ['sent', 'accepted', 'declined', 'cancelled'].includes(state);
  const review = incoming || state === 'preview';
  const canApprove = review && !error && !step.issue && /^[a-f0-9]{64}$/u.test(step.fingerprint) &&
    [step.totalBytes, step.afterBytes].every(n => Number.isSafeInteger(n) && n >= 0) && project.revision === step.revision;
  const dates = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
  const size = bytes => bytes < 1000 ? t('{bytes} 字节', '{bytes} bytes', { bytes: formatNumber(bytes) }) :
    new Intl.NumberFormat(locale, { style: 'unit', unit: bytes >= 1_000_000 ? 'megabyte' : 'kilobyte',
      maximumFractionDigits: 2 }).format(bytes / (bytes >= 1_000_000 ? 1_000_000 : 1000));

  async function request(body) {
    if (active.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setBusy(true);
    setError('');
    try {
      const result = await projectTransferRequest(project.id, checkpointOwner, signal, body);
      const expected = { preview: 'preview', offer: 'offered', cancel: 'cancelled', decline: 'declined', accept: 'accepted' };
      if (result?.projectId !== project.id || result.state !== (body ? expected[body.action] : project.transfer) ||
          (body?.id && body.id !== result.id)) throw Object.assign(new Error(), { code: 'transfer-changed' });
      if (result.state === 'available') {
        const sharing = await readProjectSharing(project.id, { checkpointOwner, signal });
        const people = sharing.members.filter(row => row.role === 'editor' && row.removalId && editorLabel(row));
        if (!signal.aborted) setEditors(people);
      }
      if (signal.aborted) return;
      setStep(body?.action === 'offer' ? { ...result, state: 'sent' } : result);
      if (result.issue) setError(message(result.issue));
      else if (result.revision !== undefined && result.revision !== project.revision) setError('changed');
    } catch (failure) {
      if (!signal.aborted) setError(message(failure.code));
    } finally {
      if (!signal.aborted) {
        active.current = null;
        setBusy(false);
        focusNotice();
      }
    }
  }

  useEffect(() => {
    void request();
    return () => { active.current?.abort(); active.current = null; };
  }, [project.id, checkpointOwner]);

  const close = () => dismiss(completed || Boolean(error) || Boolean(active.current));
  const person = selected ? editorLabel(selected) : step?.displayName;
  return <Dialog className="latex-transfer-dialog" title={project.transfer === 'incoming' ? copy.incoming : copy.title} dismiss={close}>
    <strong className="latex-transfer-title" tabIndex={-1} ref={notice}><bdi>{project.title || project.id}</bdi></strong>
    {busy && <Loader>{copy.inProgress}</Loader>}
    {error && <p className="error-text" role="alert">{copy[error]}</p>}
    {completed && <p className="latex-transfer-result" role="status"><CheckCircle2 size={18} />{copy[state]}</p>}
    {state === 'available' && !error && (editors.length ? <>
      <label>{copy.editor}
        <select disabled={busy} value={memberId} onChange={event => setMemberId(event.target.value)}>
          <option value="" disabled>{copy.editor}</option>
          {editors.map(row => <option key={row.removalId} value={row.removalId}>{editorLabel(row)}</option>)}
        </select>
      </label>
      <p className="muted">{copy.ownerNote}</p>
    </> : <p>{copy.empty}</p>)}
    {(review || state === 'offered' || state === 'sent') && <dl>
      {person && <div><dt>{incoming ? copy.owner : copy.recipient}</dt><dd><bdi>{person}</bdi></dd></div>}
      {canApprove && <>
        <div><dt>{t('保存版本', 'Saved version')}</dt><dd>{formatNumber(step.revision)}</dd></div>
        <div><dt>{copy.size}</dt><dd>{size(step.totalBytes)}</dd></div>
        {step.separateBytes > 0 && <div><dt>{copy.separate}</dt><dd>{size(step.separateBytes)}</dd></div>}
        <div><dt>{copy.after}</dt><dd>{size(step.afterBytes)}</dd></div>
      </>}
      {Number.isSafeInteger(step.expiresAt) && <div><dt>{copy.expires}</dt><dd>{dates.format(step.expiresAt)}</dd></div>}
    </dl>}
    {canApprove && <>
      <p>{copy.content}</p>
      <p className="latex-transfer-impact">{copy.changes}</p>
      {step.temporary && <p>{copy.temporary}</p>}
      {step.temporaryChange && <p>{copy.temporaryChange}</p>}
    </>}
    <div className="latex-account-project-actions">
      <Button disabled={busy} onClick={close}>{completed || error || incoming || state === 'offered' ? t('关闭', 'Close') : t('取消', 'Cancel')}</Button>
      {state === 'available' && editors.length > 0 && !error && <Button disabled={busy || !selected} variant="primary"
        onClick={() => request({ action: 'preview', memberId })}>{copy.review}</Button>}
      {state === 'offered' && <Button disabled={busy} onClick={() => request({ action: 'cancel', id: step.id })}>{copy.cancel}</Button>}
      {incoming && <Button disabled={busy} onClick={() => request({ action: 'decline', id: step.id })}>{copy.decline}</Button>}
      {canApprove && <Button variant="primary" disabled={busy} onClick={() => request(incoming
        ? { action: 'accept', id: step.id, fingerprint: step.fingerprint }
        : { action: 'offer', memberId, fingerprint: step.fingerprint })}>{incoming ? copy.accept : copy.request}</Button>}
    </div>
  </Dialog>;
}
