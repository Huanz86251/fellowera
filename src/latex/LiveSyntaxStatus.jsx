import { useEffect, useState } from 'react';
import { useLanguage } from '../shared/locale.jsx';

export function liveSyntaxIssueLabel(issue, t) {
  const identifier = value => '\u2066' + value + '\u2069';
  switch (issue.kind) {
    case 'unexpected-close-brace':
      return t('此处有一个多余的右花括号。', 'Unexpected closing brace.');
    case 'unclosed-brace':
      return t('这个左花括号缺少配对的右花括号。', 'This opening brace is missing a matching closing brace.');
    case 'unexpected-end-environment':
      return t('找不到环境 {name} 对应的开始命令。', 'No matching opening was found for environment {name}.', {
        name: identifier(issue.actual),
      });
    case 'unclosed-environment':
      return t('环境 {name} 缺少结束命令。', 'Environment {name} is missing its closing command.', {
        name: identifier(issue.expected),
      });
    case 'mismatched-environment':
      return t('此处应结束环境 {expected}，却结束了 {actual}。',
        'Expected the end of {expected} here, but found the end of {actual}.', {
          expected: identifier(issue.expected), actual: identifier(issue.actual),
        });
    default:
      return '';
  }
}

export function liveSyntaxPosition(issue, t, formatNumber) {
  return t('第 {line} 行，第 {column} 列。', 'Line {line}, column {column}.', {
    line: formatNumber(issue.line), column: formatNumber(issue.column),
  });
}

export function LiveSyntaxStatus({ report, onSelect }) {
  const { t, formatNumber } = useLanguage();
  const count = report ? formatNumber(report.issues.length) : '';
  const findings = report ? t('实时语法提示（{count}）', 'Live syntax findings ({count})', { count }) : '';
  const skipped = report?.status === 'limited'
    ? t('实时语法检查跳过了部分源码。', 'Some source was skipped by live syntax checking.') : '';
  const paused = report?.status === 'too-large'
    ? t('此文件较大，实时语法检查已暂停。', 'Live syntax checking is paused for this large file.') : '';
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    if (report) setAnnouncement(paused || (report.issues.length ? findings : ''));
  }, [report, paused, findings]);
  return <>
    <span className="sr-only" role="status">{announcement}</span>
    {paused && <p className="latex-live-syntax-paused">{paused}</p>}
    {report?.issues.length > 0 && <details className="latex-live-syntax">
      <summary aria-label={findings}>{t('实时语法', 'Live syntax')} <bdi>{count}</bdi></summary>
      <ul>
        {report.issues.map(issue => <li key={issue.kind + '-' + issue.from}>
          <button type="button" onClick={event => {
            if (onSelect(issue)) event.currentTarget.closest('details').open = false;
          }}>
            <span>{liveSyntaxPosition(issue, t, formatNumber)}</span>
            {liveSyntaxIssueLabel(issue, t)}
          </button>
        </li>)}
      </ul>
      {skipped && <p>{skipped}</p>}
    </details>}
  </>;
}
