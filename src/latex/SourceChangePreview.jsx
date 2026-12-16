import { Diff, wordsWithSpaceDiff } from 'diff';
import { useLanguage } from '../shared/locale.jsx';
import { splitsSurrogatePair } from './sourceSyntax.js';

export function sourceChangeContext(source, from, to, width = 42) {
  const preceding = source.slice(Math.max(0, from - width - 1), from);
  const following = source.slice(to, to + width + 1);
  const before = preceding.slice(preceding.lastIndexOf('\n') + 1);
  const lineEnd = following.indexOf('\n');
  const after = lineEnd === -1 ? following : following.slice(0, lineEnd);
  return {
    before: before.length > width ? '…' + before.slice(-width) : before,
    value: source.slice(from, to),
    after: after.length > width ? after.slice(0, width) + '…' : after,
  };
}

const contextLineUnits = 320;
const wordDiffUnits = 4_096;
const decimalToken = /(?<![\p{L}\p{N}_])\p{Nd}+[.,\u066b]\p{Nd}+(?:[eE][+-]?\p{Nd}+)?(?![\p{L}\p{N}_])/gu;

class SourceComparisonDiff extends Diff {
  tokenize(source) {
    const tokens = [];
    let offset = 0;
    for (const match of source.matchAll(decimalToken)) {
      tokens.push(...wordsWithSpaceDiff.tokenize(source.slice(offset, match.index)), match[0]);
      offset = match.index + match[0].length;
    }
    return tokens.concat(wordsWithSpaceDiff.tokenize(source.slice(offset)));
  }
}

const sourceComparisonDiff = new SourceComparisonDiff();

function sourceLineStart(source, offset) {
  return offset === 0 ? 0 : 1 + Math.max(source.lastIndexOf('\r', offset - 1), source.lastIndexOf('\n', offset - 1));
}

function sourceLineEnd(source, offset) {
  const separator = /[\r\n]/g;
  separator.lastIndex = offset;
  return separator.exec(source)?.index ?? source.length;
}

function clipComparisonSource(source, from, to, keepEnd = false) {
  if (to - from <= contextLineUnits) return source.slice(from, to);
  if (keepEnd) {
    const start = to - contextLineUnits + 1;
    return '…' + source.slice(start + Number(splitsSurrogatePair(source, start)), to);
  }
  const end = from + contextLineUnits - 1;
  return source.slice(from, end - Number(splitsSurrogatePair(source, end))) + '…';
}

export function proposalSourceContext(source, from, to, { line, endLine, endColumn }) {
  const start = sourceLineStart(source, from);
  const endsAtNextLine = endColumn === 1 && endLine > line;
  const end = endsAtNextLine ? to : sourceLineEnd(source, to);
  const previousEnd = start - (source.slice(start - 2, start) === '\r\n' ? 2 : 1);
  const nextStart = endsAtNextLine ? to : end + (source.slice(end, end + 2) === '\r\n' ? 2 : 1);
  return {
    prefix: clipComparisonSource(source, start, from, true),
    suffix: clipComparisonSource(source, to, end),
    preceding: previousEnd < 0 ? undefined : {
      line: line - 1, text: clipComparisonSource(source, sourceLineStart(source, previousEnd), previousEnd, true),
    },
    following: nextStart > source.length ? undefined : {
      line: endsAtNextLine ? endLine : endLine + 1, text: clipComparisonSource(source, nextStart, sourceLineEnd(source, nextStart)),
    },
  };
}

function comparisonChanges(parts, inserted) {
  return parts.flatMap((part, index) => {
    if (inserted ? part.removed : part.added) return [];
    if (part.added) return <ins key={index}>{part.value}</ins>;
    if (part.removed) return <del key={index}>{part.value}</del>;
    return part.value;
  });
}

export function SourceChangePreview({ source, from, to, insert, open, inline, wordDiff = false, comparisonContext, emptyBefore = false, revisedLabel }) {
  const { t, formatNumber } = useLanguage();
  const { before, value, after } = sourceChangeContext(source, from, to);
  const { prefix = before, suffix = after, preceding, following } = comparisonContext ?? {};
  const changes = wordDiff && insert !== undefined && value.length + insert.length <= wordDiffUnits
    ? sourceComparisonDiff.diff(value, insert, { maxEditLength: 256, timeout: 20 }) : null;
  const contextRow = (row) => row && <div className="latex-proposal-context-line">
    <span aria-label={t('第 {line} 行', 'Line {line}', { line: formatNumber(row.line) })}>{formatNumber(row.line)}</span>
    <code>{row.text}</code>
  </div>;
  const lines = insert === undefined
    ? <div><span>{t('原文', 'Source')}</span><code>{before}<mark>{value}</mark>{after}</code></div>
    : <>
      {contextRow(preceding)}
      <div className="latex-source-change-before"><span>{t('原文', 'Before')}</span>
        <code>{prefix}<span className="latex-source-change-text">
          {emptyBefore && !value ? <span className="muted">{t('空文件', 'Empty file')}</span>
            : changes ? comparisonChanges(changes, false) : <del>{value}</del>}
        </span>{suffix}</code>
      </div>
      <div className="latex-source-change-after"><span>{revisedLabel ?? t('改后', 'After')}</span>
        <code>{prefix}<span className="latex-source-change-text">
          {changes ? comparisonChanges(changes, true) : <ins>{insert}</ins>}
        </span>{suffix}</code>
      </div>
      {contextRow(following)}
    </>;
  return inline ? <div className="latex-repair-preview">{lines}</div>
    : <details className="latex-repair-preview" open={open}>
      <summary>{t('查看改动', 'See proposed edit')}</summary>{lines}
    </details>;
}
