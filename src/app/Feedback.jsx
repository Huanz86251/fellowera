import { isCompositionKey } from '../shared/keyboard.js';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CircleCheck, MessageSquareText, Star, X } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import ratingsCopy from './ratings-copy.json' with { type: 'json' };
import { silenceInvitation, useFeedbackInvitation } from './feedback-invitation.js';
import AccountHumanCheck from './AccountHumanCheck.jsx';
import './feedback.css';

const ratings = [1, 2, 3, 4, 5];
const limit = 500;

// Match the API's Unicode code point limit, including supplementary characters.
// A native maxlength would count a single emoji as two UTF-16 units.
function lengthOf(text) {
  let count = 0;
  for (const _ of text) count++;
  return count;
}

// Keep Enter on a manual rating from submitting the form.
function selectOnEnter(event) {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  if (!event.repeat) event.currentTarget.click();
}

// A one-use receipt lets this tab add a comment without submitting another
// rating. It contains no stars, account information or comment text.
const receiptKey = 'fellowera.feedback.comment';
let memoryReceipt;

function saveReceipt(value) {
  memoryReceipt = value ? { value, expires: Date.now() + 86400000 } : null;
  try {
    if (memoryReceipt) sessionStorage.setItem(receiptKey, JSON.stringify(memoryReceipt));
    else sessionStorage.removeItem(receiptKey);
  } catch { /* The in-memory copy still works when browser storage is off. */ }
}

function readReceipt() {
  let item = memoryReceipt;
  try { item = JSON.parse(sessionStorage.getItem(receiptKey)); } catch { /* Use memory. */ }
  if (item?.expires > Date.now() && typeof item.value === 'string') return item.value;
  if (item) saveReceipt(null);
  return null;
}

export function Feedback({ locale, tool, hidden, invite = true, inviteOnly = false, compactHost }) {
  const { t, formatNumber, direction } = useLanguage();
  const id = useId();
  const box = useRef(null);
  const trigger = useRef(null);
  const pending = useRef(false);
  const verification = useRef(null);
  const [siteKey, setSiteKey] = useState(null);
  const onVerified = useCallback(token => {
    if (!token || !verification.current) return;
    const finish = verification.current;
    verification.current = null;
    setSiteKey(null);
    void finish(token);
  }, []);
  const undoTimer = useRef(null);
  const retryDelay = useRef(0);
  const [open, setOpen] = useState(false);
  const [rating, setRating] = useState(0);
  const [receipt, setReceipt] = useState(null);
  const [quickRating, setQuickRating] = useState(0);
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState(null);
  const copy = ratingsCopy[locale] ?? ratingsCopy.en;
  const [limitReason, setLimitReason] = useState(null);
  const undoable = status === 'undoable';
  const inviting = useFeedbackInvitation(invite, hidden || open, box, undoable || !!siteKey);
  // Moving the card between containers remounts its DOM. Keep the active
  // field, verification widget and undo animation intact across rotations.
  const [host, setHost] = useState(compactHost);
  const returnFocus = useRef(false);
  useLayoutEffect(() => {
    if (!hidden && (open || inviting)) return;
    if (host !== compactHost) setHost(compactHost);
    else if (returnFocus.current) {
      returnFocus.current = false;
      trigger.current?.focus({ preventScroll: true });
    }
  }, [compactHost, hidden, host, inviting, open]);
  const count = lengthOf(message);
  const sending = status === 'sending';
  const saved = status === 201 && !quickRating;
  const thanked = status === 201 && !!quickRating;
  const invalid = count > limit;
  const ready = (receipt ? !!message.trim() : !!rating) && !invalid && !sending && status !== 429;
  const error = invalid || (status === 400 && !receipt) ?
    t('请选择评分，意见请控制在 500 个字符以内。', 'Choose a rating and keep your comment to 500 characters or fewer.') :
    status === 429 && limitReason !== 'network' ? copy.busy :
    status === 429 ? t('暂时无法发送反馈。每个网络每 24 小时只能提交一次评分。', 'Feedback is temporarily limited. Each network can send one rating in 24 hours.') :
      status === 'failed' || status === 400 ? t('反馈发送失败，请重试。', 'We couldn’t send your feedback. Please try again.') : null;

  // Open only on request. Keep an unfinished comment in memory for this page.
  useEffect(() => {
    if (!open) return;
    if (hidden) { setOpen(false); return; }
    const closeOutside = event => {
      if (!box.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('focusin', closeOutside);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('focusin', closeOutside);
    };
  }, [open, hidden]);

  useEffect(() => {
    if (status !== 429) return;
    // Re-enable the action when the limit expires. Never resend automatically.
    const timer = setTimeout(() => setStatus(null), retryDelay.current);
    return () => clearTimeout(timer);
  }, [status]);

  useEffect(() => {
    if (!thanked || !inviting) return;
    const timer = setTimeout(() => silenceInvitation(), 2000);
    return () => clearTimeout(timer);
  }, [thanked, inviting]);

  // A quick rating is entirely local during the correction window. There
  // is no server row to delete or update when the user changes their mind.
  function choose(value) {
    if (undoTimer.current !== null || pending.current || status === 429) return;
    setQuickRating(value);
    setStatus('undoable');
    undoTimer.current = setTimeout(() => {
      undoTimer.current = null;
      void send(value);
    }, 5000);
  }

  function undo() {
    if (undoTimer.current === null) return;
    clearTimeout(undoTimer.current);
    undoTimer.current = null;
    setQuickRating(0);
    setStatus(null);
  }

  useEffect(() => {
    if (!inviting && undoable) undo();
  }, [inviting, undoable]);

  useEffect(() => () => clearTimeout(undoTimer.current), []);

  useEffect(() => {
    if (!siteKey || (!hidden && (open || inviting))) return;
    verification.current = null;
    pending.current = false;
    setSiteKey(null);
    setStatus(null);
  }, [hidden, inviting, open, siteKey]);

  function start() {
    silenceInvitation();
    setReceipt(readReceipt());
    if (quickRating) {
      setQuickRating(0);
      if (status !== 429) setStatus(null);
    }
    setOpen(true);
  }

  function dismiss() {
    returnFocus.current = true;
    setOpen(false);
  }

  async function send(value) {
    if (pending.current || saved || thanked || status === 429 || (!value && !ready)) return;
    pending.current = true;
    if (value) setQuickRating(value);
    setStatus('sending');
    const submission = value
      ? { rating: value, message: '', locale, tool, shareRating: true, quick: true }
      : receipt ? { receipt, message: message.trim() }
        : { rating, message: message.trim(), locale, tool, shareRating: true };
    return submit(value, submission);
  }

  async function submit(value, submission, token) {
    try {
      const response = await fetch('/api/feedback', {
        method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
        headers: { 'Content-Type': 'application/json', ...(token && { 'X-Feedback-Verification': token }) },
        body: JSON.stringify(submission), keepalive: !!value,
        signal: AbortSignal.timeout(15000),
      });
      const key = response.headers.get('X-Feedback-Site-Key');
      if (response.status === 428 && !token && key && !submission.receipt) {
        verification.current = proof => submit(value, submission, proof);
        setSiteKey(key);
        return;
      }
      if (response.status === 201) {
        saveReceipt(value ? response.headers.get('X-Feedback-Receipt') : null);
        setMessage('');
        silenceInvitation(90, { close: !value });
      }
      if (receipt && response.status === 400) saveReceipt(null);
      if (response.status === 429) {
        setLimitReason(response.headers.get('X-Feedback-Limit') || 'network');
        const seconds = Number(response.headers.get('Retry-After'));
        retryDelay.current = (seconds > 0 && seconds <= 86400 ? seconds : 60) * 1000;
      }
      setStatus([201, 400, 429].includes(response.status) ? response.status : 'failed');
    } catch {
      setStatus('failed');
    } finally {
      if (!verification.current) pending.current = false;
    }
  }

  const check = siteKey && <AccountHumanCheck siteKey={siteKey} action="feedback" onToken={onVerified} />;
  if (hidden || (inviteOnly && !open && !inviting)) return null;
  const panel = <section className="feedback-box" ref={box} dir={direction}
    onKeyDown={event => {
      if (open && event.key === 'Escape' && !isCompositionKey(event)) {
        event.preventDefault();
        event.stopPropagation();
        dismiss();
      }
    }}>
    {!inviteOnly && <button type="button" className="feedback-trigger" ref={trigger} aria-haspopup="dialog"
      aria-controls={open ? id : undefined} aria-expanded={open} disabled={undoable || (sending && !!quickRating)} onClick={open ? dismiss : start}>
      {saved ? <CircleCheck aria-hidden="true" size={16} /> : <MessageSquareText aria-hidden="true" size={16} />}
      {t('提供反馈', 'Give feedback')}
    </button>}
    {inviting && <section className="feedback-card feedback-invite" aria-labelledby={id + '-invite'}>
      {thanked ? <div role="status" id={id + '-invite'}>
        <CircleCheck aria-hidden="true" size={18} />{t('感谢您的反馈！', 'Thank you for your feedback!')}
      </div> : <>
        {undoable ? <div className="feedback-correction" key={quickRating}>
          <span id={id + '-invite'} aria-live="polite">{t('{rating} 分（满分 5 分）', '{rating} out of 5', { rating: formatNumber(quickRating) })}</span>
          <button type="button" onClick={() => {
            box.current?.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
            undo();
          }}>{t('撤销', 'Undo')}</button>
        </div> : <h2 id={id + '-invite'}>{copy.question}</h2>}
        <div className="feedback-stars" data-pending={sending || undefined}>
          {ratings.map(value => <button type="button" className="feedback-pick" key={value}
            disabled={sending || status === 429} data-filled={(undoable || sending) && value <= quickRating || undefined}
            aria-pressed={undoable ? value === quickRating : undefined}
            aria-label={t('{rating} 分（满分 5 分）', '{rating} out of 5', { rating: formatNumber(value) })}
            onKeyDown={event => { if (event.repeat) event.preventDefault(); }}
            onClick={() => {
              if (undoable && value !== quickRating) undo();
              choose(value);
            }}>
            <Star aria-hidden="true" size={23} />
          </button>)}
        </div>
        {check}
        {error && <p role="alert">{error}</p>}
      </>}
    </section>}
    {open && <section id={id} role="dialog" aria-labelledby={id + '-title'} className="feedback-card">
      <header>
        <h2 id={id + '-title'} aria-live="polite">{saved ? t('感谢您的反馈！', 'Thank you for your feedback!') : receipt ? t('提供反馈', 'Give feedback') : copy.question}</h2>
        <button type="button" className="feedback-close" onClick={dismiss} aria-label={t('关闭', 'Close')}>
          <X aria-hidden="true" size={18} />
        </button>
      </header>
      {saved ? <button type="button" className="feedback-send" autoFocus onClick={dismiss}>
        <CircleCheck aria-hidden="true" size={17} />{t('知道了', 'Done')}
      </button> : <form onSubmit={event => { event.preventDefault(); send(); }}>
        {!receipt && <fieldset className="feedback-stars" disabled={sending}>
          <legend className="sr-only">{t('评分', 'Rating')}</legend>
          {ratings.map(value => <label key={value} data-filled={value <= rating || undefined}>
            <input type="radio" name={id + '-rating'} value={value} required checked={rating === value}
              autoFocus={value === (rating || 1)}
              aria-label={t('{rating} 分（满分 5 分）', '{rating} out of 5', { rating: formatNumber(value) })}
              onKeyDown={selectOnEnter}
              onChange={() => { setRating(value); if (status !== 429) setStatus(null); }} />
            <Star aria-hidden="true" size={28} strokeWidth={1.6} />
          </label>)}
        </fieldset>}
        <label htmlFor={id + '-message'}>{receipt ? t('留言', 'Comment') : t('意见（选填）', 'Comment (optional)')}
          <bdi id={id + '-count'} dir="ltr" aria-hidden="true">{formatNumber(count)} / {formatNumber(limit)}</bdi>
        </label>
        <textarea id={id + '-message'} dir="auto" rows={3} autoComplete="off" readOnly={sending}
          autoFocus={!!receipt} required={!!receipt}
          aria-invalid={invalid} aria-describedby={id + '-count'} value={message}
          onChange={event => { setMessage(event.target.value); if (status !== 429) setStatus(null); }} />
        {check}
        {error && <p role="alert">{error}</p>}
        <button className="feedback-send" type="submit" disabled={!ready}>
          {sending ? t('正在发送反馈…', 'Sending feedback…') : t('发送反馈', 'Send feedback')}
        </button>
      </form>}
    </section>}
  </section>;
  return host ? createPortal(panel, host) : panel;
}
