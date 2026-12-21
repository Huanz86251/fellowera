import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useRef, useState } from 'react';
import { ScanEye } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Loader, useFocusRequest } from '../shared/ui.jsx';

export function EvidenceChangeForm({ text, signal, label, action, limit, prepare, allowSame = false, onKeyDown, hint }) {
  const { t } = useLanguage();
  const [replacement, setReplacement] = useState(text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const [trigger, focusTrigger] = useFocusRequest();

  async function propose(event) {
    event.preventDefault();
    if (pending.current || signal.aborted) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try { await prepare(replacement, focusTrigger); }
    catch (failure) { if (!signal.aborted) setError(failure.message); }
    finally {
      pending.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  return <form className="evidence-change-form" onSubmit={propose}>
    <label>{label}<textarea rows="2" maxLength={limit} value={replacement} disabled={busy}
      onKeyDown={onKeyDown} onChange={(event) => setReplacement(event.target.value)} /></label>
    {hint && <small>{hint}</small>}
    <Button ref={trigger} type="submit" icon={ScanEye}
      disabled={busy || !replacement.trim() || (!allowSame && replacement.trim() === text)}>{action}</Button>
    {busy && <Loader>{t('正在准备…', 'Preparing…')}</Loader>}
    {error && <p role="alert" className="error-text"><FailureMessage failure={error} /></p>}
  </form>;
}
