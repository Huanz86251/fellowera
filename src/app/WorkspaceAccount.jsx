import React, { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { WorkspaceAccount as AccountEntry } from './WorkspaceAccountEntry.jsx';
import './workspace-account.css';
import { Check, CircleAlert, Cloud, Download, Eye, EyeOff, ListChecks, Link2, LogIn, LogOut, Mail, Monitor, Settings } from 'lucide-react';
import { accountApiRequest, accountApiUrl, isCheckpointOwner } from '../shared/account-api.js';
import { newPasswordChecks } from '../shared/account-password-policy.js';
import { useLanguage } from '../shared/locale.jsx';
import { accountRetryAt, accountRetryCopy, formatAccountRetryTime } from '../shared/account-retry.js';
import { Button, Dialog, Loader, useFocusRequest } from '../shared/ui.jsx';
import { mailLimitMessage, mailRetryTimeThreshold } from './mail-limit-copy.js';
import { AccountBackupPanel } from './AccountBackupPanel.jsx';
import { AccountClosurePanel, AccountClosureReceipt, ClosureDecision } from './AccountClosurePanel.jsx';
import { AccountDevices } from './AccountDevices.jsx';
import AccountHumanCheck, { useEmailChallenge } from './AccountHumanCheck.jsx';
import { AiConnectionsPanel } from './AiConnectionsPanel.jsx';
import { webLocale } from './web-locales.js';
import { accountGoogleHref, accountPagePath, accountProjectsHref, announceWorkspaceAccount, watchWorkspaceAccountChanges,
  workspaceAccountRequest, workspaceAuthentication, workspaceEmailVerificationCode, workspaceSignInOptions } from './workspaceAccount.js';

export { AccountBackupLoader } from './WorkspaceAccountEntry.jsx';

// The workbench already needs the account forms for invitations and online projects.
export function WorkspaceAccount(props) {
  return <AccountEntry {...props} DialogView={WorkspaceAccountDialog} />;
}

const emailCooldown = 60;
const emailCodeLifetime = 10 * 60;
const emailKey = (email) => email.trim().toLowerCase();
const sharedMailLimits = new Set(['mail-ip-hour', 'mail-day', 'mail-month']);
const mailLimits = new Set(['mail-cooldown', 'mail-email-hour', ...sharedMailLimits]);

function PasswordField({ label, value, onChange, current = false, disabled, invalid, describedBy, onBlur, children }) {
  const { t } = useLanguage();
  const id = useId();
  const [shown, setShown] = useState(false);
  const visibility = shown ? t('隐藏密码', 'Hide password') : t('显示密码', 'Show password');
  const Icon = shown ? EyeOff : Eye;
  return <div className="account-password-field">
    <label htmlFor={id}>{label}</label>
    <div className="account-password-input">
      <input id={id} type={shown ? 'text' : 'password'} dir="ltr" disabled={disabled}
        autoComplete={current ? 'current-password' : 'new-password'} autoCapitalize="none" spellCheck={false} onBlur={onBlur}
        aria-invalid={invalid || undefined} aria-describedby={describedBy} maxLength={256} required
        value={value} onChange={event => onChange(event.target.value)} />
      <button type="button" title={visibility} aria-label={visibility} aria-controls={id}
        onClick={() => setShown(!shown)}><Icon size={17} aria-hidden="true" /></button>
    </div>
    {children}
  </div>;
}

function PasswordRequirements({ id, password, checks, announce }) {
  const { t, locale } = useLanguage();
  const criteria = [
    [checks.length, t('使用 12 至 128 个字符。', 'Use 12 to 128 characters.')],
    [checks.uncommon, t('请避免常见密码和重复的字符组合。', 'Avoid common passwords and repeated patterns.')],
  ];
  const missing = criteria.filter(([met]) => !met).map(([, label]) => label);
  return <div className="account-password-guidance" id={id}>
    <p>{t('可以使用任意语言的长短语，允许空格，也可以搭配大小写字母、数字和符号。', 'Try a long phrase in any language, including spaces, or mix uppercase and lowercase letters, numbers and symbols.')}</p>
    <span className="sr-only" aria-live="polite" aria-atomic="true">
      {announce && password && missing.length > 0 && t('尚未满足的要求：{items}', 'Missing requirements: {items}',
        { items: new Intl.ListFormat(locale).format(missing) })}
    </span>
    <ul className="account-password-rules">
      {criteria.map(([met, label], index) => <li key={label} className={!password || (index > 0 && !checks.length) ? '' : met ? 'met' : 'unmet'}>
        {!password || (index > 0 && !checks.length) ? <span aria-hidden="true">○</span> : met ? <Check aria-hidden="true" size={14} /> : <CircleAlert aria-hidden="true" size={14} />}
        <span>{label}</span>
        {index === 0 && <bdi dir="ltr">{[...password].length} / 128</bdi>}
      </li>)}
    </ul>
    {password && !checks.allowed && <p role="alert">{t('请使用 12 至 128 个字符，不含控制字符。', 'Use 12 to 128 characters with no control characters.')}</p>}
  </div>;
}

function accountError(t, { code, retryAt }, locale) {
  switch (code) {
    case 'working-draft-needs-save': return t('合写内容还在编辑器里。请先保存云端版本或下载副本，再离开项目并重新退出登录。',
      'Your shared edits are still in the editor. Save a cloud version or download a copy before leaving the project, then try signing out again.');
    case 'sign-out-draft-pending': return t('尚未确认工作稿已保存，你仍处于登录状态。请保持此页面打开，稍后再试退出。',
      'We couldn’t confirm your draft was saved. You’re still signed in. Keep this tab open and try signing out again.');
    case 'email-code-invalid': return t('验证码有误，请检查后再试。', 'Check the code and try again.');
    case 'email-code-purpose':
    case 'email-code-unavailable': return t('验证码已过期或尝试次数超限。请获取新验证码。', 'Request a new code. This code has expired or reached its attempt limit.');
    case 'email-code-rate':
    case 'password-rate':
    case 'login-start-limit': {
      const time = formatAccountRetryTime(retryAt, locale);
      if (!time) break;
      const [before, after] = accountRetryCopy(webLocale(locale).id);
      return <>{before}<bdi><time dateTime={new Date(retryAt).toISOString()}>{time}</time></bdi>{after}</>;
    }
    case 'account-challenge-required': return t('请完成人机验证后再试。', 'Complete the human verification and try again.');
    case 'account-challenge-unavailable': return t('人机验证暂时无法完成。', 'The human verification could not be completed.');
    case 'password-invalid': return t('邮箱或密码不正确。', 'The email address or password is incorrect.');
    case 'password-policy': return <>{t('请使用 12 至 128 个字符，不含控制字符。', 'Use 12 to 128 characters with no control characters.')} {t('请避免常见密码和重复的字符组合。', 'Avoid common passwords and repeated patterns.')}</>;
    case 'account-password-exists': return t('此账号已有密码。请登录或重置密码。', 'This account already has a password. Sign in or reset your password.');
    case 'account-password-unavailable': return t('请使用邮箱验证码登录，再为账号设置密码。', 'Sign in with an email code to set a password for this account.');
    case 'email-delivery-unavailable': return t('邮件暂时无法发送。请稍等后重试。', 'Email delivery is temporarily unavailable. Wait a moment and try again.');
    case 'account-email-link-required': return t('请先用 Google 登录原有账号，然后在设置中验证邮箱。', 'Sign in with Google to open your existing account, then verify your email in Settings.');
    case 'account-google-link-required': return t('请先使用邮箱验证码登录，然后在设置中关联 Google。', 'Sign in with your email code first, then connect Google in Settings.');
    case 'account-link-conflict': return t('此登录方式已关联其他账号。', 'This sign-in method is already connected to another account.');
    case 'account-display-name-input':
      return t('请输入 1 至 120 个字符，请避免使用控制字符或文本方向标记。', 'Use 1 to 120 characters without control or text direction marks.');
    case 'account-closure-expired': return t('撤回期限已过。', 'The withdrawal period has ended.');
    case 'account-closure-pending': return t('请重新登录查看这份申请。', 'Sign in again to check this request.');
    case 'account-reauthenticate':
    case 'account-session-changed': return t('请重新登录，然后再更改账号设置。', 'Sign in again before changing your account settings.');
  }
  return t('账号服务暂时不可用，请重试。', 'The account service is temporarily unavailable. Try again.');
}

function useAuthenticationPending() {
  return useSyncExternalStore(workspaceAuthentication.subscribe, workspaceAuthentication.pending, () => false);
}

export function AccountEmailForm({ purpose = 'sign-in', initialEmail = '', turnstileSiteKey, onVerified, googleAvailable, onReview }) {
  const { t, locale } = useLanguage();
  const localeId = webLocale(locale).id;
  const [email, setEmail] = useState(initialEmail);
  const [sentTo, setSentTo] = useState('');
  const [code, setCode] = useState('');
  const verificationCode = workspaceEmailVerificationCode(code);
  const [password, setPassword] = useState('');
  const [announceRules, setAnnounceRules] = useState(false);
  const [confirmation, setConfirmation] = useState('');
  const [sending, setSending] = useState(false);
  const [delivery, setDelivery] = useState(null);
  const rulesId = useId();
  const mismatchId = useId();
  const [cooldowns, setCooldowns] = useState({});
  const [clock, setClock] = useState(Date.now);
  const busy = useAuthenticationPending();
  const [error, setError] = useState(null);
  const emailChallenge = useEmailChallenge(turnstileSiteKey, setError);
  const action = useRef(0);
  const addressEdited = useRef(false);
  const [codeField, focusCode] = useFocusRequest();
  const deliveryHelpId = useId();
  const register = purpose === 'register-password';
  const reset = purpose === 'reset-password';
  const needsPassword = register || reset;
  const checks = newPasswordChecks(password);
  const validPassword = Object.values(checks).every(Boolean);
  const mismatch = Boolean(confirmation) && confirmation !== password;
  const passwordReady = validPassword && confirmation === password;
  const addressLimit = cooldowns[emailKey(sentTo || email)];
  const cooldown = (cooldowns.shared?.retryAt ?? 0) > (addressLimit?.retryAt ?? 0) ? cooldowns.shared : addressLimit;
  const cooldownUntil = cooldown?.retryAt ?? 0;
  const seconds = Math.max(0, Math.ceil((cooldownUntil - clock) / 1000));
  const timedNotice = seconds >= mailRetryTimeThreshold && Boolean(cooldown?.code);
  const countdown = seconds > 0 && !timedNotice ? mailLimitMessage(localeId, 'mail-countdown', seconds, cooldownUntil) : '';
  const limitNotice = seconds > 0 && cooldown?.code && <p role="alert">
    {mailLimits.has(cooldown.code) ? mailLimitMessage(localeId, cooldown.code, timedNotice ? seconds : undefined, cooldownUntil)
      : accountError(t, cooldown, locale)}
  </p>;

  const rememberCooldown = useCallback((address, retryAt, code) => {
    const now = Date.now();
    if (!Number.isFinite(retryAt) || retryAt <= now) return;
    // Changing the address cannot lift a network or service-wide limit.
    const key = sharedMailLimits.has(code) ? 'shared' : emailKey(address);
    setClock(now);
    setCooldowns((previous) => ({ ...previous, [key]: { retryAt, code } }));
  }, []);

  useEffect(() => {
    if (!cooldownUntil) return;
    let timer;
    const tick = () => {
      const now = Date.now();
      setClock(now);
      const remaining = cooldownUntil - now;
      if (remaining <= 0) return;
      // A fixed retry date needs no per-second updates until the countdown starts.
      const untilCountdown = remaining - (mailRetryTimeThreshold - 1) * 1000;
      timer = setTimeout(tick, untilCountdown > 0 ? Math.min(untilCountdown, 86_400_000) : Math.min(remaining, 1000));
    };
    tick();
    return () => clearTimeout(timer);
  }, [cooldownUntil]);

  useEffect(() => {
    const request = new AbortController();
    const revision = action.current;
    workspaceAccountRequest('/email', { signal: request.signal }).then(({ challenge }) => {
      if (request.signal.aborted || revision !== action.current || typeof challenge?.email !== 'string') return;
      const remaining = challenge.retryAfterSeconds ?? Math.min(emailCooldown,
        Math.ceil((challenge.expiresAt - Date.now()) / 1000) - (emailCodeLifetime - emailCooldown));
      rememberCooldown(challenge.email, accountRetryAt(remaining), challenge.rateError);
      if (!addressEdited.current && challenge.purpose === purpose && (!initialEmail || challenge.email === emailKey(initialEmail))) {
        setSentTo(challenge.email);
        setEmail(challenge.email);
      }
    }, () => {});
    return () => request.abort();
  }, [initialEmail, purpose, rememberCooldown]);

  const canSend = emailChallenge.ready && (!register || passwordReady);

  async function send(address) {
    const challengeToken = emailChallenge.token();
    if (!canSend || !challengeToken || cooldownUntil > Date.now() || !workspaceAuthentication.begin()) return;
    ++action.current;
    setError(null);
    setSending(true);
    setDelivery(null);
    try {
      const result = await workspaceAccountRequest('/email/start', { body: { email: address, purpose, locale: localeId, challengeToken } });
      setSentTo(address.trim());
      setDelivery(result?.deliveryUnconfirmed ? 'unconfirmed' : 'sent');
      setCode('');
      rememberCooldown(address, result?.retryAt ?? accountRetryAt(emailCooldown));
      focusCode();
    } catch (failure) {
      if (mailLimits.has(failure.code) || failure.code === 'email-code-rate') {
        rememberCooldown(address, failure.retryAt ?? accountRetryAt(emailCooldown), failure.code);
      } else {
        setError(failure);
        rememberCooldown(address, failure.retryAt);
      }
    } finally {
      emailChallenge.reset();
      setSending(false);
      workspaceAuthentication.end();
    }
  }

  async function verify(event) {
    event.preventDefault();
    if (busy) return;
    if ((register || sentTo && reset) && !passwordReady) return;
    if (!sentTo) return send(email);
    if (!verificationCode || !workspaceAuthentication.begin()) return;
    setError(null);
    try {
      const body = needsPassword ? { code: verificationCode, password, purpose } : { code: verificationCode };
      await workspaceAccountRequest('/email/verify', { body });
      announceWorkspaceAccount();
      onVerified?.();
    } catch (failure) {
      if (failure.code === 'account-closure-review' && onReview) onReview();
      else {
        setError(failure);
        if (failure.code === 'email-code-invalid') focusCode();
      }
    }
    finally { workspaceAuthentication.end(); }
  }

  const codeErrorId = useId();
  const invalidCode = error?.code === 'email-code-invalid';
  const passwordInput = <>
    <PasswordField key={sentTo ? 'verify' : 'choose'} label={t('新密码', 'New password')} value={password}
      disabled={busy} onChange={value => { setPassword(value); setAnnounceRules(false); }} onBlur={() => setAnnounceRules(true)}
      invalid={Boolean(password) && !validPassword} describedBy={rulesId}>
      <PasswordRequirements id={rulesId} password={password} checks={checks} announce={announceRules} />
    </PasswordField>
    <PasswordField key={sentTo ? 'verify-again' : 'repeat'} label={t('确认密码', 'Confirm password')} value={confirmation}
      disabled={busy} onChange={setConfirmation} invalid={mismatch} describedBy={mismatch ? mismatchId : undefined}>
      {mismatch && <p id={mismatchId} role="alert">{t('两次输入的密码不一致。', 'Passwords do not match.')}</p>}
    </PasswordField>
  </>;
  const check = <AccountHumanCheck {...emailChallenge.widget} action="account-email" googleAvailable={googleAvailable} />;
  const sendingLabel = t('正在发送验证码…', 'Sending verification code…');
  return <form className="workspace-account-form" onSubmit={verify}>
    {sending && <span className="sr-only" role="status">{sendingLabel}</span>}
    {delivery === 'sent' && sentTo && <p className="account-code-sent" role="status">
      <Check size={17} aria-hidden="true" />{t('验证码已发送至 {email}。', 'Verification code sent to {email}.', { email: sentTo })}
    </p>}
    {delivery === 'unconfirmed' && <p role="alert">{mailLimitMessage(localeId, 'mail-unconfirmed')}</p>}
    {sentTo && <p className="muted" id={deliveryHelpId}>{delivery === 'sent' ?
      t('若未收到邮件，请查看垃圾邮件文件夹。', 'If the email hasn’t arrived, check the spam or junk folder.') :
      t('请在 {email} 的收件箱查找验证码。若未收到邮件，请查看垃圾邮件文件夹。',
      'Check the inbox for {email}. If the email hasn’t arrived, check the spam or junk folder.', { email: sentTo })}</p>}
    {sentTo ? <>
      <label>{t('验证码', 'Verification code')}
        <input ref={codeField} aria-invalid={invalidCode || undefined} disabled={busy}
          aria-describedby={invalidCode ? deliveryHelpId + ' ' + codeErrorId : deliveryHelpId}
          value={code} onChange={(event) => {
            setCode(event.target.value);
            if (invalidCode) setError(null);
          }} dir="ltr"
          inputMode="numeric" autoComplete="one-time-code" required />
      </label>
      <div className="workspace-account-actions">
        <Button disabled={busy || seconds > 0 || !canSend} onClick={() => void send(sentTo)}>
          {sending ? sendingLabel : countdown || t('重发验证码', 'Resend code')}
        </Button>
        {!initialEmail && <Button disabled={busy} onClick={() => { setSentTo(''); setCode(''); setError(null); setDelivery(null); }}>
          {t('使用其他邮箱', 'Use another email')}
        </Button>}
      </div>
      {limitNotice}
      {seconds === 0 && check}
      {needsPassword && (register && delivery ?
        <details className="account-change-password" onToggle={event => { if (!passwordReady) event.currentTarget.open = true; }}>
          <summary>{t('更改密码', 'Change password')}</summary>
          {passwordInput}
        </details> : passwordInput)}
      <Button variant="primary" type="submit" disabled={busy || !verificationCode || (needsPassword && !passwordReady)}>{register ? t('创建账号', 'Create account') :
        reset ? t('重置密码', 'Reset password') : t('验证', 'Verify')}</Button>
    </> : <>
      <label>{t('邮箱', 'Email address')}
        <input type="email" dir="ltr" autoComplete={needsPassword ? 'username' : 'email'} value={email}
          maxLength={254} readOnly={Boolean(initialEmail)} disabled={busy} onChange={(event) => {
            addressEdited.current = true;
            setEmail(event.target.value);
            setError(null);
          }} required />
      </label>
      {register && passwordInput}
      {seconds === 0 && check}
      <div className="workspace-account-actions"><Button icon={Mail} variant="primary" type="submit"
        disabled={busy || seconds > 0 || !canSend}>
        {sending ? sendingLabel : countdown || t('发送验证码', 'Send verification code')}
      </Button></div>
      {limitNotice}
    </>}
    {error && <p id={codeErrorId} role="alert">{accountError(t, error, locale)}</p>}
  </form>;
}

function AccountPasswordSignIn({ siteKey, onVerified, googleAvailable, onReview }) {
  const { t, locale } = useLanguage();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [challengeToken, setChallengeToken] = useState('');
  const [revision, setRevision] = useState(0);
  const busy = useAuthenticationPending();
  const [error, setError] = useState(null);

  async function submit(event) {
    event.preventDefault();
    if (!challengeToken || !workspaceAuthentication.begin()) return;
    setError(null);
    try {
      await workspaceAccountRequest('/password/sign-in', { body: { email, password, challengeToken } });
      announceWorkspaceAccount();
      onVerified?.();
    } catch (failure) {
      if (failure.code === 'account-closure-review' && onReview) onReview();
      else setError(failure);
    }
    finally {
      setChallengeToken('');
      setRevision((value) => value + 1);
      workspaceAuthentication.end();
    }
  }

  return <form className="workspace-account-form" onSubmit={submit}>
    <label>{t('邮箱', 'Email address')}<input type="email" autoComplete="username" dir="ltr" maxLength={254}
      value={email} disabled={busy} onChange={(event) => { setEmail(event.target.value); setError(null); }} required /></label>
    <PasswordField current label={t('密码', 'Password')} value={password} onChange={value => { setPassword(value); setError(null); }}
      invalid={error?.code === 'password-invalid'} disabled={busy} />
    <AccountHumanCheck siteKey={siteKey} action="account-password" onToken={setChallengeToken} revision={revision}
      googleAvailable={googleAvailable} />
    <Button variant="primary" type="submit" disabled={busy || !challengeToken}>{t('使用密码登录', 'Sign in with password')}</Button>
    {error && <p role="alert">{accountError(t, error, locale)}</p>}
  </form>;
}

function signInLabels(t) {
  return {
    'sign-in': t('使用邮箱验证码登录', 'Sign in with an email code'),
    'register-password': t('注册账号', 'Create an account'),
    'reset-password': t('忘记密码？', 'Forgot password?'),
  };
}

export function AccountSignInOptions({ capabilities, onVerified, children, reviewClosure = false, selectedMethod, onSelect }) {
  const { t } = useLanguage();
  const [localMethod, setLocalMethod] = useState('password');
  const method = selectedMethod ?? localMethod;
  const setMethod = onSelect ?? setLocalMethod;
  const [review, setReview] = useState(reviewClosure);
  const onReview = () => setReview(true);
  const pending = useAuthenticationPending();
  const provider = children && <div className="workspace-sign-in-provider" inert={pending || undefined}>{children}</div>;
  const { emailEnabled, passwordEnabled, turnstileSiteKey } = workspaceSignInOptions(capabilities);
  if (review) return <ClosureDecision onVerified={onVerified} back={() => setReview(false)} />;
  if (!passwordEnabled) return <>{provider}{emailEnabled && <AccountEmailForm onReview={onReview} onVerified={onVerified} turnstileSiteKey={turnstileSiteKey}
    googleAvailable={Boolean(provider)} />}</>;
  const labels = signInLabels(t);
  return <div className="workspace-sign-in-options">
    {(method === 'password' || method === 'sign-in') && provider}
    {method === 'password' ? <>
      <AccountPasswordSignIn siteKey={turnstileSiteKey} onReview={onReview} onVerified={onVerified} googleAvailable={Boolean(provider)} />
      <div className="workspace-account-actions">
        {Object.entries(labels).map(([action, label]) => <Button key={action} disabled={pending} onClick={() => setMethod(action)}>{label}</Button>)}
      </div>
    </> : <>
      {!onSelect && <h3>{labels[method]}</h3>}
      <AccountEmailForm key={method} purpose={method} turnstileSiteKey={turnstileSiteKey} onReview={onReview} onVerified={onVerified}
        googleAvailable={method === 'sign-in' && Boolean(provider)} />
      <div className="workspace-account-actions"><Button disabled={pending} onClick={() => setMethod('password')}>{t('返回登录', 'Back to sign-in')}</Button></div>
    </>}
  </div>;
}

function AccountDisplayNameForm({ displayName, checkpointOwner, disabled, onSaved, onSessionChanged }) {
  const { t, locale } = useLanguage();
  const [draft, setDraft] = useState(null);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState(null);
  const request = useRef(null);
  const helpId = useId();
  const value = draft ?? displayName ?? '';
  const proposed = value.normalize('NFC').trim();
  const canSave = !disabled && !pending && proposed !== '' && proposed !== displayName;

  useEffect(() => {
    const cancel = watchWorkspaceAccountChanges(() => {
      request.current?.abort();
      request.current = null;
      setPending(false);
      setDraft(null);
      setFeedback(null);
    });
    return () => {
      cancel();
      request.current?.abort();
      request.current = null;
    };
  }, []);

  async function save(event) {
    event.preventDefault();
    if (!canSave || request.current) return;
    if (proposed.length > 120) {
      setFeedback({ code: 'account-display-name-input' });
      return;
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]);
    request.current = controller;
    setPending(true);
    setFeedback(null);
    try {
      const response = await accountApiRequest(fetch, '/api/latex/auth/profile', {
        method: 'PATCH', signal,
        headers: { 'Content-Type': 'application/json', 'X-Strata-Checkpoint-Owner': checkpointOwner },
        body: JSON.stringify({ displayName: value }),
      });
      const result = await response.json().catch(() => null);
      signal.throwIfAborted();
      if ([401, 403, 409].includes(response.status)) {
        setFeedback({ code: 'account-session-changed' });
        void onSessionChanged();
      } else if (response.status !== 200 || typeof result?.displayName !== 'string' || !result.displayName) {
        setFeedback({ code: result?.error });
      } else {
        onSaved(result.displayName, checkpointOwner);
        setDraft(null);
        setFeedback('saved');
      }
    } catch {
      if (!controller.signal.aborted) setFeedback({ code: 'account-unavailable' });
    } finally {
      if (request.current === controller) {
        request.current = null;
        setPending(false);
      }
    }
  }

  return <form className="workspace-account-form" onSubmit={save} aria-busy={pending}>
    <label>{t('显示名称', 'Display name')}
      <input type="text" name="displayName" autoComplete="nickname" dir="auto" required value={value} readOnly={pending}
        aria-describedby={helpId} aria-invalid={feedback?.code === 'account-display-name-input' || undefined}
        onChange={(event) => { setDraft(event.currentTarget.value); setFeedback(null); }} />
    </label>
    <p className="muted" id={helpId}>{t('你在共享项目中使用此显示名称。', 'This name identifies you in shared projects.')}</p>
    <div className="workspace-account-actions">
      <Button type="submit" disabled={!canSave}>{t('保存显示名称', 'Save display name')}</Button>
    </div>
    {feedback === 'saved' ? <p role="status">{t('显示名称已保存。', 'Display name saved.')}</p>
      : feedback && <p role="alert">{accountError(t, feedback, locale)}</p>}
  </form>;
}

export function WorkspaceAccountDialog({ state, setState, profileRead, awaitingProfile, view, setView, error, setError, notice, setNotice,
  loadBackup, request, wasSignedIn, refresh, preserveTab, onProjects, onSignedOut, close }) {
  const { t, locale: language } = useLanguage();
  const locale = webLocale(language);
  const [method, setMethod] = useState('password');
  const signIn = signInLabels(t)[method] ?? t('登录', 'Sign in');
  const account = awaitingProfile ? null : state?.account;
  const signedIn = state?.signedIn === true;
  const [busy, setBusy] = useState(false);
  const googleTabNote = useId();
  const authenticating = useAuthenticationPending();
  const [connectionLauncher, focusConnectionLauncher] = useFocusRequest({ preventScroll: true });
  const [connectionBack, focusConnectionBack] = useFocusRequest({ preventScroll: true });
  const [backupLauncher, focusBackupLauncher] = useFocusRequest();
  const [closureLauncher, focusClosureLauncher] = useFocusRequest();
  const [closureBack, focusClosureBack] = useFocusRequest();
  const [devicesLauncher, focusDevicesLauncher] = useFocusRequest();
  const settings = (view === 'settings' || view === 'settings-password') && signedIn;
  const capabilities = workspaceSignInOptions(state);
  const connections = view === 'ai-connections' && signedIn;
  const aiConnections = t('AI 连接', 'AI connections');
  const hasAccountSession = signedIn && isCheckpointOwner(state.checkpointOwner);
  const devices = view === 'devices' && hasAccountSession;
  const devicesTitle = t('已登录设备', 'Signed-in devices');
  const backup = view === 'account-backup' && hasAccountSession && loadBackup;
  const exportTitle = t('导出账号数据', 'Export account data');
  const closure = view === 'closure-preview' && hasAccountSession;
  const closureTitle = t('注销账号前', 'Before closing your account');
  const requested = view === 'closure-requested' && !signedIn;
  const title = requested ? t('已申请注销账号', 'Account closure requested') : closure ? closureTitle : backup ? exportTitle : devices ? devicesTitle : connections ? aiConnections : settings ? t('账号设置', 'Account settings') : signedIn ? t('账号', 'Account') : signIn;
  function nameSaved(displayName, checkpointOwner) {
    setState(current => current?.signedIn === true && current.checkpointOwner === checkpointOwner && current.account
      ? { ...current, account: { ...current.account, displayName } }
      : current);
    void refresh();
  }

  async function signOut() {
    if (workspaceAuthentication.pending()) return;
    setBusy(true);
    setError(null);
    try {
      try { await workspaceAccountRequest('/logout', { method: 'POST' }); }
      catch (failure) {
        if (failure.code === 'working-draft-busy' || failure.code === 'working-draft-needs-save') throw failure;
        if ((await refresh('menu'))?.signedIn !== false) throw failure;
      }
      // The broadcast can immediately unmount the account menu along with a
      // private editor. Complete the confirmed sign-out in this same action.
      const notify = wasSignedIn.current;
      wasSignedIn.current = false;
      setState({ ...state, account: null, signedIn: false });
      announceWorkspaceAccount();
      if (notify) onSignedOut?.();
      close();
    } catch (failure) {
      setError(failure.code === 'working-draft-busy' ? { code: 'sign-out-draft-pending' } : failure);
    } finally { setBusy(false); }
  }

  async function connectGoogle() {
    // A separate tab retains active local work while authorization leaves FellowEra.
    const tab = preserveTab ? window.open('about:blank', '_blank') : null;
    if (tab) tab.opener = null;
    setBusy(true);
    setError(null);
    try {
      if (preserveTab && !tab) throw new Error('account-unavailable');
      const { authorizationUrl } = await workspaceAccountRequest('/google/link', { body: { locale: locale.id, returnPath: accountPagePath() } });
      (tab ?? window).location.assign(authorizationUrl);
      if (tab) close();
    } catch (failure) { tab?.close(); setError(failure); }
    finally { setBusy(false); }
  }

  const google = (label) => <div className="workspace-google-option">
    <a className="button workspace-google-sign-in" href={accountGoogleHref(locale)} inert={authenticating || undefined}
      aria-describedby={preserveTab ? googleTabNote : undefined} target={preserveTab ? '_blank' : undefined}
      rel={preserveTab ? 'noopener' : undefined}><LogIn size={16} aria-hidden="true" />{label}</a>
    {preserveTab && <p className="muted" id={googleTabNote}>{t('在新标签页中打开', 'Open in a new tab')}</p>}
  </div>;
  const connectionsHref = accountApiUrl('/oauth/connections?' + new URLSearchParams({ locale: locale.id }));
  const projects = t('在线项目', 'Online projects');
  // The backup panel cancels its download and reports the change while the profile reloads.
  if (awaitingProfile && (!backup || profileRead === 'failed')) {
    return <Dialog title={title} dismiss={close} className="workspace-account-dialog">
      {profileRead === 'loading' ? <Loader /> : <>
        <p role="alert">{accountError(t, { code: 'account-unavailable' }, locale)}</p>
        <Button onClick={() => void refresh()}>{t('重试', 'Retry')}</Button>
      </>}
    </Dialog>;
  }
  return <Dialog title={title} dismiss={close} wide={connections || closure} className="workspace-account-dialog">
      {error && <p role="alert">{accountError(t, error, locale)}</p>}
      {requested ? <AccountClosureReceipt receipt={notice} /> : typeof notice === 'string' && <p role="status">{notice}</p>}
      {requested ? <Button onClick={close}>{t('关闭', 'Close')}</Button>
        : !signedIn ? <AccountSignInOptions selectedMethod={method} onSelect={setMethod} reviewClosure={view === 'closure-decision'} capabilities={state} onVerified={close}>
        {google(t('使用 Google 登录', 'Sign in with Google'))}
      </AccountSignInOptions> : <>
        {account?.verifiedEmail && <p className="workspace-account-email"><strong>{t('已验证邮箱', 'Verified email')}</strong> <bdi>{account.verifiedEmail}</bdi></p>}
        {closure ? <AccountClosurePanel key={state.checkpointOwner} checkpointOwner={state.checkpointOwner}
          profileRead={profileRead} refreshProfile={refresh} locale={locale} backButton={closureBack}
          recent={account?.recentAuthentication === true} onRequested={receipt => {
            request.current?.abort();
            setState({ signedIn: false });
            setView('closure-requested');
            setNotice(receipt);
          }}
          back={() => { setView('settings'); focusClosureLauncher(); }}
          manage={onProjects && (projectId => { close(); onProjects({ projectId, checkpointOwner: state.checkpointOwner }); })} />
          : backup ? <AccountBackupPanel loadBackup={loadBackup} key={state.checkpointOwner} checkpointOwner={state.checkpointOwner}
          back={() => { setView('settings'); focusBackupLauncher(); }} />
          : devices ? <AccountDevices key={state.checkpointOwner} checkpointOwner={state.checkpointOwner}
          onSessionChanged={refresh} back={() => { setView('settings'); focusDevicesLauncher(); }} />
          : connections ? <AiConnectionsPanel key={state.checkpointOwner} checkpointOwner={state.checkpointOwner}
          profileRead={profileRead} refreshProfile={refresh}
          localeId={locale.id} settingsHref={connectionsHref} backButton={connectionBack}
          back={() => { setView('settings'); focusConnectionLauncher(); }} /> : settings ? <React.Fragment key={state.checkpointOwner ?? account?.emailSignIn}>
          {view === 'settings-password' && capabilities.passwordEnabled && account?.emailSignIn ? <>
            <h3>{account.passwordConfigured ? t('更改密码', 'Change password') : t('设置密码', 'Set a password')}</h3>
            <AccountEmailForm purpose={account.passwordConfigured ? 'reset-password' : 'register-password'}
              initialEmail={account.emailSignIn} turnstileSiteKey={capabilities.turnstileSiteKey} onVerified={() => {
                setView('settings'); setNotice(t('密码已保存。', 'Your password has been saved.'));
              }} />
            <Button disabled={authenticating} onClick={() => setView('settings')}>{t('返回设置', 'Back to settings')}</Button>
          </> : <>
          {account && isCheckpointOwner(state.checkpointOwner) &&
            <AccountDisplayNameForm key={state.checkpointOwner} checkpointOwner={state.checkpointOwner}
              displayName={account.displayName} disabled={busy || authenticating} onSaved={nameSaved} onSessionChanged={refresh} />}
          <div className="workspace-account-actions">
            {hasAccountSession && <Button icon={Monitor} ref={devicesLauncher} onClick={() => {
              setNotice(null);
              setError(null);
              setView('devices');
            }}>{devicesTitle}</Button>}
            <Button type="button" icon={Link2} ref={connectionLauncher} onClick={() => {
              setError(null);
              setNotice(null);
              setView('ai-connections');
              focusConnectionBack();
            }}>{aiConnections}</Button>
            {hasAccountSession && (loadBackup ? <Button icon={Download} ref={backupLauncher} onClick={() => {
              setNotice(null);
              setError(null);
              setView('account-backup');
            }}>{exportTitle}</Button> : <a className="button" target="_blank" rel="noopener"
              href={accountProjectsHref(locale, 'export')}><Download aria-hidden="true" size={16} />{exportTitle}</a>)}
            {hasAccountSession && <Button icon={ListChecks} ref={closureLauncher} onClick={() => {
              setNotice(null);
              setError(null);
              setView('closure-preview');
              focusClosureBack();
            }}>{closureTitle}</Button>}
          </div>
          {account?.googleLinked ? <p className="muted">{t('已关联 Google', 'Google connected')}</p> : account?.recentAuthentication &&
            <Button icon={LogIn} disabled={busy || authenticating} onClick={() => void connectGoogle()}>{t('关联 Google', 'Connect Google')}</Button>}
          {capabilities.passwordEnabled && account?.emailSignIn && account.recentAuthentication &&
            <Button disabled={authenticating} onClick={() => { setNotice(null); setView('settings-password'); }}>
              {account.passwordConfigured ? t('更改密码', 'Change password') : t('设置密码', 'Set a password')}
            </Button>}
          {capabilities.emailEnabled && account?.recentAuthentication && <>
            <h3>{account.emailSignIn ? t('更改邮箱登录地址', 'Change sign-in email') : t('启用邮箱登录', 'Enable email sign-in')}</h3>
            <AccountEmailForm purpose="link-email" turnstileSiteKey={capabilities.turnstileSiteKey} onVerified={() => {
              setView('main'); setNotice(t('邮箱已验证。', 'Your email is verified.'));
            }} />
          </>}
          {account && !account.recentAuthentication && <>
            <p className="muted">{t('请重新登录后再更改登录方式。', 'Sign in again to change a sign-in method.')}</p>
            {account.googleLinked && google(t('使用 Google 重新登录', 'Sign in again with Google'))}
            {capabilities.emailEnabled && account.emailSignIn && <AccountEmailForm initialEmail={account.emailSignIn}
              turnstileSiteKey={capabilities.turnstileSiteKey} />}
          </>}
          </>}
        </React.Fragment> : <div className="workspace-account-actions">
          {onProjects ? <Button icon={Cloud} onClick={() => { close(); onProjects(); }}>{projects}</Button> :
            <a className="button" href={accountProjectsHref(locale)} target={preserveTab ? '_blank' : undefined}
              rel={preserveTab ? 'noopener' : undefined}><Cloud size={16} aria-hidden="true" />{projects}</a>}
          <Button icon={Settings} onClick={() => setView('settings')}>{t('设置', 'Settings')}</Button>
          <Button icon={LogOut} disabled={busy || authenticating} onClick={() => void signOut()}>{t('退出登录', 'Sign out')}</Button>
        </div>}
      </>}
    </Dialog>;
}
