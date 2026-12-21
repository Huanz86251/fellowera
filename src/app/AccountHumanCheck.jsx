import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { webLocale } from './web-locales.js';
import { Button } from '../shared/ui.jsx';
import { accountHumanCheckOrigin } from '../shared/account-api.js';

// The vendor supports language codes rather than every regional site variant.
// https://developers.cloudflare.com/turnstile/reference/supported-languages/
const widgetLanguage = {
  zh: 'zh-cn', 'zh-hant': 'zh-tw', 'es-ar': 'es', 'pt-pt': 'pt', 'fil-ph': 'tl-ph',
  bn: 'auto', ur: 'auto', ta: 'auto',
};

let turnstileScript;

function loadTurnstile() {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  turnstileScript ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = accountHumanCheckOrigin + '/turnstile/v0/api.js?render=explicit';
    script.async = true;
    const fail = () => { clearTimeout(timeout); script.remove(); reject(new Error('Turnstile unavailable')); };
    const timeout = setTimeout(fail, 10_000);
    script.onload = () => {
      if (!window.turnstile) return fail();
      clearTimeout(timeout);
      resolve(window.turnstile);
    };
    script.onerror = fail;
    document.head.append(script);
  }).catch((error) => { turnstileScript = undefined; throw error; });
  return turnstileScript;
}

// Verification can expire while a project invitation is being created.
// Read the current response just before sending the email.
export function useEmailChallenge(siteKey, setError) {
  const response = useRef(null);
  const [verifiedKey, setVerifiedKey] = useState(null);
  const [revision, setRevision] = useState(0);
  const onToken = useCallback((token) => {
    response.current = token ? { siteKey, token } : null;
    setVerifiedKey(token ? siteKey : null);
    if (token) setError(error =>
      error?.code === 'account-challenge-required' || error?.code === 'account-challenge-unavailable' ? null : error);
  }, [setError, siteKey]);
  return {
    widget: { siteKey, onToken, revision },
    ready: Boolean(siteKey) && verifiedKey === siteKey,
    token: () => siteKey && response.current?.siteKey === siteKey ? response.current.token : '',
    reset() {
      onToken('');
      setRevision(value => value + 1);
    },
  };
}

export default function AccountHumanCheck({ siteKey, action, onToken, revision, googleAvailable }) {
  const { t, locale } = useLanguage();
  const localeId = webLocale(locale).id;
  const language = widgetLanguage[localeId] ?? localeId;
  const host = useRef(null);
  const [status, setStatus] = useState('checking');
  const failed = status === 'failed';
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!siteKey) return;
    let disposed = false;
    let widget;
    let provider;
    const fail = () => {
      if (disposed) return;
      onToken('');
      setStatus('failed');
    };
    setStatus('checking');
    onToken('');
    void loadTurnstile().then((turnstile) => {
      if (disposed) return;
      provider = turnstile;
      widget = turnstile.render(host.current, {
        sitekey: siteKey, action, language, size: host.current.clientWidth < 300 ? 'compact' : 'flexible',
        appearance: action === 'feedback' ? 'interaction-only' : 'always',
        retry: 'never',
        callback: (token) => {
          if (disposed) return;
          if (typeof token !== 'string' || !token.trim()) return fail();
          setStatus('verified');
          onToken(token);
        },
        'error-callback': fail,
        'expired-callback': () => {
          if (disposed) return;
          setStatus('checking');
          onToken('');
        },
        'refresh-expired': 'auto',
        'timeout-callback': fail,
      });
    }).catch(fail);
    return () => {
      disposed = true;
      onToken('');
      if (widget !== undefined) provider.remove(widget);
    };
  }, [action, language, onToken, retry, revision, siteKey]);

  if (!siteKey) return null;
  return <div className="workspace-human-check">
    <div className="account-verification-label">
      <span>{t('人机验证', 'Human verification')}</span>
      {!failed && <span className={status} role="status">{status === 'verified' ? t('已通过', 'Verified') : t('正在验证…', 'Verifying…')}</span>}
    </div>
    <div ref={host} className="account-verification-widget" />
    {failed && <div className="workspace-human-check-recovery">
      <div role="alert">
        <p>{t('人机验证暂时无法完成。', 'The human verification could not be completed.')}{' '}
          {t('浏览器扩展程序、公司或校园网络可能阻止了验证。请尝试更换浏览器或网络。',
            'A browser extension or a work or school network may be blocking verification. Try a different browser or network.')}</p>
        {googleAvailable && <p>{t('你也可以使用 Google 登录。', 'You can also sign in with Google.')}</p>}
      </div>
      <Button onClick={() => setRetry((previous) => previous + 1)}>{t('重试人机验证', 'Retry human verification')}</Button>
    </div>}
  </div>;
}
