import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, sizeLabel } from '../shared/ui.jsx';
import { comparePublicRepositoryQuote } from './publicRepositoryQuote.js';
import { compareRepositoryQuote, maxRepositoryQuoteFileBytes } from './repositoryQuoteComparison.js';

function comparisonMessage(status, t, locale) {
  switch (status) {
    case 'reading': return t('正在读取文件', 'Reading file');
    case 'match': return t('所选文件与引用的行一致。', 'The selected file matches the quoted lines.');
    case 'mismatch': return t('所选文件与引用的行不同。', 'The selected file differs from the quoted lines.');
    case 'range': return t('所选文件没有完整的引用行范围。', 'The cited lines are outside the selected file.');
    case 'unsupported': return t('请选择 UTF-8 文本文件。', 'Choose a UTF-8 text file.');
    case 'size': return t('请选择不超过 {size} 的文件。', 'Choose a file of {size} or smaller.', {
      size: sizeLabel(maxRepositoryQuoteFileBytes, locale, { exact: true }),
    });
    default: return t('无法读取此文件', 'Could not read this file');
  }
}

function publicComparisonMessage(status, t) {
  switch (status) {
    case 'reading': return t('正在检查 GitHub 上的公开文件', 'Checking public GitHub file');
    case 'match': return t('引用行与 GitHub 针对此提交返回的公开内容一致。', 'The quoted lines match GitHub’s public response for this commit.');
    case 'mismatch': return t('引用行与 GitHub 针对此提交返回的公开内容不同。', 'The quoted lines differ from GitHub’s public response for this commit.');
    case 'range': return t('GitHub 公开文件不包含完整的引用行范围。', 'The cited lines are outside the public GitHub file.');
    default: return t('无法比对此 GitHub 公开文件。', 'Could not compare this public GitHub file.');
  }
}

export function RepositoryQuoteComparison({ repository, quote }) {
  const { t, locale } = useLanguage();
  const publicDisclosure = useId();
  const input = useRef(null);
  const current = useRef(null);
  const [comparison, setComparison] = useState(null);
  const choose = t('与本地文件比对', 'Compare with a local file');
  const publicResult = comparison?.source === 'public';
  const checkingPublic = publicResult && comparison.status === 'reading';
  useLayoutEffect(() => () => {
    const previous = current.current;
    current.current = null;
    previous?.controller?.abort();
  }, []);

  async function compare(read, context, controller) {
    const previous = current.current;
    const operation = { controller };
    current.current = operation;
    previous?.controller?.abort();
    setComparison({ ...context, status: 'reading' });
    try {
      const { status, sha256 } = await read();
      if (current.current !== operation) return;
      const digest = (status === 'match' || status === 'mismatch') && /^[a-f0-9]{64}$/u.test(sha256) ? sha256 : null;
      setComparison({ ...context, status, digest });
    } catch {
      if (current.current === operation) setComparison({ ...context, status: 'error' });
    } finally {
      if (current.current === operation) current.current = null;
    }
  }

  function compareSelected(event) {
    const field = event.currentTarget;
    const file = field.files?.[0];
    field.value = '';
    if (file) void compare(() => compareRepositoryQuote(file, repository, quote), { source: 'local', name: file.name });
  }

  function checkPublic() {
    if (current.current?.controller) return;
    const controller = new AbortController();
    void compare(() => comparePublicRepositoryQuote(repository, quote, { signal: controller.signal }),
      { source: 'public' }, controller);
  }

  return <div>
    <input ref={input} type="file" hidden aria-label={choose} onChange={compareSelected} />
    <Button onClick={() => input.current?.click()}>{choose}</Button>
    <p id={publicDisclosure} className="latex-cloud-task-instructions">
      {t('此操作会将仓库、提交和文件路径发送给 GitHub。', 'This sends the repository, commit, and file path to GitHub.')}
    </p>
    <Button variant="ghost" aria-describedby={publicDisclosure} disabled={checkingPublic} onClick={checkPublic}>
      {t('检查 GitHub 上的公开文件', 'Check public GitHub file')}
    </Button>
    <div role="status">
      {comparison && <p className="latex-cloud-task-instructions">
        {publicResult ? publicComparisonMessage(comparison.status, t)
          : <><bdi>{comparison.name}</bdi> · {comparisonMessage(comparison.status, t, locale)}</>}
      </p>}
    </div>
    {comparison?.digest && <details>
      <summary>{publicResult ? t('GitHub 公开文件 SHA-256', 'Public GitHub file SHA-256')
        : t('本地文件 SHA-256', 'Local file SHA-256')}</summary>
      <p className="latex-cloud-task-instructions"><code dir="ltr">{comparison.digest}</code></p>
      <p>{t('比对时统一换行符并忽略引用首尾空白。', 'Line endings and surrounding whitespace are normalized for comparison.')}</p>
    </details>}
  </div>;
}
