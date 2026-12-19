import { useEffect, useId, useRef, useState } from 'react';
import { CircleCheck, MessageSquareText, Star, X } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import ratingsCopy from './ratings-copy.json' with { type: 'json' };
import { silenceInvitation, useFeedbackInvitation } from './feedback-invitation.js';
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

// Keep Enter on a star or the consent checkbox from submitting the form.
function selectOnEnter(event) {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  if (!event.repeat) event.currentTarget.click();
}

export function Feedback({ locale, tool, hidden, invite = true, inviteOnly = false }) {
  const { t, formatNumber, direction } = useLanguage();
  const id = useId();
  const box = useRef(null);
  const trigger = useRef(null);
  const pending = useRef(false);
  const retryDelay = useRef(0);
  const [open, setOpen] = useState(false);
  const [rating, setRating] = useState(0);
  const [message, setMessage] = useState('');
  const [status, setStatus] = useState(null);
  const inviting = useFeedbackInvitation(invite, hidden || open, box);
  const count = lengthOf(message);
  const sending = status === 'sending';
  const saved = status === 201;
  const invalid = count > limit;
  const error = invalid || status === 400 ?
    t('请选择评分，意见请控制在 500 个字符以内。', 'Choose a rating and keep your comment to 500 characters or fewer.') :
    status === 429 ? t('暂时无法发送反馈。每个网络每 24 小时只能提交一次评分。', 'Feedback is temporarily limited. Each network can send one rating in 24 hours.') :
      status === 'failed' ? t('反馈发送失败，请重试。', 'We couldn’t send your feedback. Please try again.') : null;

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

  function start(value) {
    silenceInvitation();
    if (value) setRating(value);
    setOpen(true);
  }

  function dismiss() {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  }

  async function send(event) {
    event.preventDefault();
    if (!rating || invalid || pending.current || saved || status === 429) return;
    // Consent belongs to this open form only, never to a saved draft.
    const shareRating = event.currentTarget.elements.namedItem('shareRating')?.checked;
    pending.current = true;
    setStatus('sending');
    try {
      const response = await fetch('/api/feedback', {
        method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rating, message: message.trim(), locale, tool, ...(shareRating && { shareRating: true }) }),
        signal: AbortSignal.timeout(15000),
      });
      if (response.status === 201) { setMessage(''); silenceInvitation(90); }
      if (response.status === 429) {
        const seconds = Number(response.headers.get('Retry-After'));
        retryDelay.current = (seconds > 0 && seconds <= 86400 ? seconds : 60) * 1000;
      }
      setStatus([201, 400, 429].includes(response.status) ? response.status : 'failed');
    } catch {
      setStatus('failed');
    } finally {
      pending.current = false;
    }
  }

  if (hidden || (inviteOnly && !open && !inviting)) return null;
  const copy = ratingsCopy[locale] ?? ratingsCopy.en;
  return <section className="feedback-box" ref={box} dir={direction}
    onKeyDown={event => {
      if (open && event.key === 'Escape' && !event.nativeEvent.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        dismiss();
      }
    }}>
    {!inviteOnly && <button type="button" className="feedback-trigger" ref={trigger} aria-haspopup="dialog"
      aria-controls={open ? id : undefined} aria-expanded={open} onClick={() => open ? dismiss() : start()}>
      {saved ? <CircleCheck aria-hidden="true" size={16} /> : <MessageSquareText aria-hidden="true" size={16} />}
      {t('提供反馈', 'Give feedback')}
    </button>}
    {inviting && <section className="feedback-card feedback-invite" aria-labelledby={id + '-invite'}>
      <header>
        <h2 id={id + '-invite'}>{copy.question}</h2>
        <button type="button" className="feedback-close" onClick={() => silenceInvitation(30)} aria-label={t('关闭', 'Close')}>
          <X aria-hidden="true" size={17} />
        </button>
      </header>
      <div className="feedback-stars">
        {ratings.map(value => <button type="button" className="feedback-pick" key={value} aria-haspopup="dialog"
          aria-label={t('{rating} 分（满分 5 分）', '{rating} out of 5', { rating: formatNumber(value) })}
          onClick={() => start(value)}>
          <Star aria-hidden="true" size={23} />
        </button>)}
      </div>
    </section>}
    {open && <section id={id} role="dialog" aria-labelledby={id + '-title'} className="feedback-card">
      <header>
        <h2 id={id + '-title'} aria-live="polite">{saved ? t('感谢您的反馈！', 'Thank you for your feedback!') : copy.question}</h2>
        <button type="button" className="feedback-close" onClick={dismiss} aria-label={t('关闭', 'Close')}>
          <X aria-hidden="true" size={18} />
        </button>
      </header>
      {saved ? <button type="button" className="feedback-send" autoFocus onClick={dismiss}>
        <CircleCheck aria-hidden="true" size={17} />{t('知道了', 'Done')}
      </button> : <form onSubmit={send}>
        <fieldset className="feedback-stars" disabled={sending}>
          <legend className="sr-only">{t('评分', 'Rating')}</legend>
          {ratings.map(value => <label key={value} data-filled={value <= rating || undefined}>
            <input type="radio" name={id + '-rating'} value={value} required checked={rating === value}
              autoFocus={value === (rating || 1)}
              aria-label={t('{rating} 分（满分 5 分）', '{rating} out of 5', { rating: formatNumber(value) })}
              onKeyDown={selectOnEnter}
              onChange={() => { setRating(value); if (status !== 429) setStatus(null); }} />
            <Star aria-hidden="true" size={28} strokeWidth={1.6} />
          </label>)}
        </fieldset>
        <label htmlFor={id + '-message'}>{t('意见（选填）', 'Comment (optional)')}
          <bdi id={id + '-count'} dir="ltr" aria-hidden="true">{formatNumber(count)} / {formatNumber(limit)}</bdi>
        </label>
        <textarea id={id + '-message'} dir="auto" rows={3} autoComplete="off" readOnly={sending}
          aria-invalid={invalid} aria-describedby={id + '-count ' + id + '-hint'} value={message}
          onChange={event => { setMessage(event.target.value); if (status !== 429) setStatus(null); }} />
        <p id={id + '-hint'}>{t('请勿填写姓名、联系方式或其他隐私信息。', 'Please leave out names, contact details and private information.')}</p>
        <label className="feedback-share" key={tool}>
          <input type="checkbox" name="shareRating" autoComplete="off" defaultChecked={false}
            onKeyDown={selectOnEnter} disabled={sending} />
          {copy.share}
        </label>
        {error && <p role="alert">{error}</p>}
        <button className="feedback-send" type="submit" disabled={!rating || invalid || sending || status === 429}>
          {sending ? t('正在发送反馈…', 'Sending feedback…') : t('发送反馈', 'Send feedback')}
        </button>
      </form>}
    </section>}
  </section>;
}
