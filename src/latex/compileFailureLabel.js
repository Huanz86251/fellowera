import { webLocale } from '../app/web-locales.js';
import deadlineCopy from './compile-deadline-copy.json' with { type: 'json' };

const localizedCopy = locale => deadlineCopy[webLocale(locale).id] ?? deadlineCopy.en;

export function compileFailureLabel(failure, locale) {
  const labels = localizedCopy(locale);
  return Object.hasOwn(labels, failure?.code) ? labels[failure.code] : undefined;
}

export function compilePackageSourceSwitchLabel(locale) {
  return localizedCopy(locale)['switching-package-source'];
}

export function compileRuntimeDownloadLabel(download, locale, t) {
  if (!download) return;
  if (download.retryAt === undefined) return t('运行时暂不可用，请重试编译', 'Runtime unavailable. Retry compile.');
  const time = new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'medium' }).format(download.retryAt);
  return t('请在 {time} 后重试编译', 'Retry compile after {time}', { time });
}
