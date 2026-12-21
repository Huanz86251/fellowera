import { isValidElement, useState } from 'react';
import { useLanguage } from './locale.jsx';
import { failureMessage } from './failure-message.js';

// Error slots also receive translated strings and React elements. Keep both
// untouched. Only disclose an untranslated exception on explicit request.
export function FailureMessage({ failure, fallback }) {
  const { t, language } = useLanguage();
  const [expanded, setExpanded] = useState(null);
  if (!failure || isValidElement(failure) || Array.isArray(failure)) return failure;
  const message = typeof failure === 'string' ? failure : failure.message;
  const translated = failureMessage(failure, t);
  if (translated) return translated;
  if (!message || typeof message !== 'string') return fallback ?? t('操作未完成，请检查输入后重试。', 'Something went wrong. Check the input and try again.');
  if (language === 'en') return fallback ? <>{fallback} {message}</> : message;
  const open = expanded === message;
  return <>{fallback ?? t('操作未完成，请检查输入后重试。', 'Something went wrong. Check the input and try again.')}
    {' '}<button type="button" className="failure-detail-toggle" aria-expanded={open}
      onClick={() => setExpanded(open ? null : message)}>{t('技术详情', 'Technical details')}</button>
    {open && <> <bdi lang="en" dir="ltr">{message}</bdi></>}</>;
}
