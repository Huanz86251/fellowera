import { useState } from 'react';
import { ArrowDownToLine, ChevronDown, FileCode, Wrench } from 'lucide-react';
import { downloadBlob } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button } from '../shared/ui.jsx';
import { compileHintText, compileLogTailNotice } from './diagnosticText.js';
import { CompileLogDisclosure } from './CompileLogDisclosure.jsx';
import { lineOffsets } from './reviewProposal.js';
import { SourceChangePreview } from './SourceChangePreview.jsx';
import { SourceExcerpt } from './SourceExcerpt.jsx';

function trialDiagnosticText(issue, pdfError, t) {
  if (pdfError) return { summary: t('无法打开试编 PDF', 'The trial PDF could not open') };
  if (issue.recovery === 'full-width') return {
    summary: t('跨页表格需要单栏排版', 'The table needs full-width pages'),
    guidance: t('可在双栏稿件里为长表单独试编全宽页面。', 'Preview full-width pages for the long table within this two-column manuscript.'),
  };
  if (issue.tableWidth) return {
    summary: t('有单元格超出列宽', 'A cell extends past its column'),
    guidance: t('试用另一种列宽，或缩短该单元格的内容。', 'Preview a different width or shorten the cell content.'),
  };
  if (issue.tableOverflow) return {
    summary: t('表格内容超出页底', 'The table overflows the bottom of a page'),
    guidance: t('改用分页表格，或缩短超长单元格。', 'Paginate the table or shorten an oversized cell.'),
  };
  if (issue.missingRow) return {
    summary: t('试编有表格记录未显示', 'A table row is missing from the trial'),
    guidance: t('未找到这一行的标识 ', 'The trial did not print this row identifier ') + issue.missingRow,
  };
  if (issue.offlineRecovery) return {
    summary: t('本机编译资源还未就绪', 'The local compiler is still being prepared'),
    guidance: t('恢复与网站的连接后重试。', 'Reconnect to this site and retry.'),
  };
  if (issue.runtime) return { summary: t('本机试编未完成', 'The local trial did not finish') };
  if (issue.unprinted) return { summary: t('试编未能确认导入内容的位置', 'The trial could not verify the imported content') };
  return compileHintText(issue.hint, t) ?? { summary: t('本次试编未通过', 'This trial did not pass') };
}

function CompileTranscript({ log, truncated }) {
  const { t } = useLanguage();
  const name = truncated ? t('编译日志末尾', 'Compile log tail') : t('原始编译日志', 'Original compile log');
  return <>
    {truncated && <p className="latex-help">{compileLogTailNotice(t)}</p>}
    <CompileLogDisclosure log={log} label={name}
      title={truncated ? t('查看编译日志末尾', 'View compile log tail') : t('查看原始编译日志', 'View original compile log')} />
    <Button icon={ArrowDownToLine} onClick={() =>
      downloadBlob(new Blob([log], { type: 'text/plain' }), truncated ? 'word-trial-tail.log' : 'word-trial.log')}>
      {truncated ? t('下载日志末尾', 'Download log tail') : t('下载编译日志', 'Download compile log')}
    </Button>
  </>;
}

export function WordTrialDiagnostic({ issue, attempt, showingPrevious, pdfError, recovery, sourceButton, inspectSource, previewRepair, disabled }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const { summary, guidance } = trialDiagnosticText(issue, pdfError, t);
  const { path, line, message } = issue;
  const repair = pdfError ? null : attempt.packageTrial;
  const files = attempt.plan.draft.files;
  const reportedPath = typeof path === 'string' && (message || issue.tableOverflow || issue.missingRow) ? path : null;
  const reportedLine = Number.isInteger(line) && line > 0;
  const value = reportedPath && Object.hasOwn(files, reportedPath) ? files[reportedPath] : null;
  const located = open && reportedLine && typeof value === 'string' && line <= lineOffsets(value).length;
  const log = pdfError ? null : attempt.failureLog;
  const additionalLog = log && log.trim() !== message?.trim();
  if (!guidance && !reportedPath && !message && !log && !showingPrevious && !recovery) {
    return <p role="alert" className="error-text">{summary}</p>;
  }
  return <details className="latex-word-failure" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>
      <span role="alert">{summary}</span>
      <span>{t('详情', 'Details')} <ChevronDown aria-hidden="true" size={15} /></span>
    </summary>
    {open && <div className="latex-word-failure-details">
      {guidance && !repair && <p>{guidance}</p>}
      {showingPrevious && <p>{t('重试会再次编译本次选项。恢复会回到上次试编的选项和 PDF。',
        'Retry compiles these settings again. Restore returns to the previous settings and PDF.')}</p>}
      {repair && <section className="latex-word-package-repair" aria-label={t('本地修复建议', 'Local repair suggestion')}>
        <p><code>{repair.command}</code>{t(' 由宏包 ', ' is provided by ')}<code>{repair.package}</code>{t('。', '.')}
          {t('可先试编这处导言区改动。', ' Preview this preamble change first.')}</p>
        <code className="latex-repair-path">{repair.path}</code>
        <SourceChangePreview source={repair.source} from={repair.from} to={repair.to} insert={repair.insert} inline />
        <Button icon={Wrench} variant="primary" disabled={disabled} onClick={() => previewRepair(repair)}>
          {t('试编修复', 'Preview repair')}
        </Button>
      </section>}
      {reportedPath && <div>
        <p><strong>{located ? t('本次试编源码', 'Source used for this trial') : t('诊断报告的位置', 'Reported location')}</strong>
          <code>{reportedPath}{reportedLine && ':' + line}</code>
        </p>
        {located && <>
          <Button ref={sourceButton} icon={FileCode} onClick={() => inspectSource({ path: reportedPath, line, value })}>
            {t('打开试编源码', 'Open trial source')}
          </Button>
          <SourceExcerpt value={value} line={line} before={2} after={2}
            label={t('报告行及附近源码', 'Reported line and nearby source')} />
        </>}
      </div>}
      {message && <pre className="latex-paste-source" tabIndex={0} role="region"
        aria-label={t('原始诊断', 'Original diagnostic')}>{message}</pre>}
      {additionalLog && <CompileTranscript log={log} truncated={attempt.failureLogTruncated} />}
      {recovery}
    </div>}
  </details>;
}
