import { useEffect, useState } from 'react';
import { ArrowDownToLine, FileArchive, FileDiff, Pencil } from 'lucide-react';
import { downloadBlob } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, useFocusRequest } from '../shared/ui.jsx';
import { exportReviewRecordArchive } from './archive.js';
import { typesettingFingerprint } from './reviewExchange.js';
import { recentReviewRecords, reviewRecordLimit, reviewRecordName } from './reviewRecordHistory.js';
import { compileStatus, recordText } from './reviewRecordText.js';
import { VersionComparison } from './VersionComparison.jsx';

function ApplicationSummary({ entry, comparison, comparisonRef, startRename, nameRef, pending }) {
  const { t } = useLanguage();
  const { acceptedCount, choiceCount, appliedFileCount, discussionCount, repairCount, summary } = entry;
  const label = t('采纳摘要', 'Application summary');
  return <section className="latex-review-record-summary" aria-label={label}>
    <header>
      <h3>{entry.name || label}</h3>
      <Button ref={nameRef} icon={Pencil} onClick={startRename} disabled={pending}>{t('命名记录', 'Name record')}</Button>
    </header>
    <strong className="latex-review-record-outcome" data-outcome={entry.status}>{compileStatus(entry.status, t)}</strong>
    {entry.approvedBy && <p>{t('提案来自 ', 'Proposed by ')}{entry.reviewer} · {t('采纳者 ', 'Approved by ')}{entry.approvedBy}</p>}
    <dl>
      <div><dt>{t('采纳的选择', 'Choices applied')}</dt><dd>{acceptedCount} / {choiceCount}</dd></div>
      <div><dt>{t('修改的文件', 'Files changed')}</dt><dd>{appliedFileCount}</dd></div>
      <div><dt>{t('讨论变更', 'Discussion changes')}</dt><dd>{discussionCount}</dd></div>
      <div><dt>{t('引导修复', 'Guided repairs')}</dt><dd>{repairCount}</dd></div>
    </dl>
    {summary?.comparison === 'available' && <p className="latex-help">
      {t('新增警告 ' + summary.added + ' 组 · 消除 ' + summary.cleared + ' 组',
        'Warning groups added ' + summary.added + ' · cleared ' + summary.cleared)}
    </p>}
    {entry.comparisonBytes !== undefined && <Button ref={comparisonRef} icon={FileDiff} onClick={comparison} disabled={pending}>
      {t('查看源码对照', 'Open source comparison')}</Button>}
    {entry.comparisonExpired && <p className="latex-help">{t('本机对照已轮换，采纳记录仍可导出。',
      'The source comparison aged out of local storage. The receipt is still available.')}</p>}
    {entry.comparisonUnavailable && <p className="latex-help">{t('浏览器未能保存这次源码对照。可继续导出采纳记录。',
      'The browser could not store this source comparison. The receipt is available for download.')}</p>}
  </section>;
}

function RecordNameForm({ entry, save, cancel, pending, error }) {
  const { t } = useLanguage();
  const [name, setName] = useState(entry.name || '');
  const [input, focusInput] = useFocusRequest();
  useEffect(focusInput, [focusInput]);
  return <form className="latex-dialog-form latex-review-record-name" onSubmit={(event) => {
    event.preventDefault();
    if (!pending) void save(reviewRecordName(name));
  }}>
    <label>{t('记录名称', 'Record name')}
      <input ref={input} value={name} maxLength={80} onChange={(event) => setName(event.target.value)} disabled={pending} />
    </label>
    {error && <p role="alert" className="error-text">{error}</p>}
    <div className="dialog-actions">
      <Button onClick={cancel} disabled={pending}>{t('取消命名', 'Cancel naming')}</Button>
      <Button type="submit" variant="primary" disabled={pending}>{t('保存名称', 'Save name')}</Button>
    </div>
  </form>;
}

export function ReviewRecordsDialog({ session, project, unsaved, renameUnsaved, dismiss }) {
  const { language, t } = useLanguage();
  const [local, setLocal] = useState(null);
  const [id, setId] = useState('');
  const [currentHash, setCurrentHash] = useState(null);
  const [naming, setNaming] = useState(false);
  const [comparison, setComparison] = useState(null);
  const [pending, setPending] = useState('');
  const [archiveProgress, setArchiveProgress] = useState(null);
  const [error, setError] = useState('');
  const [comparisonHeading, focusComparison] = useFocusRequest();
  const [compareButton, focusCompareButton] = useFocusRequest();
  const [nameButton, focusNameButton] = useFocusRequest();

  useEffect(() => {
    let active = true;
    session.readReviewRecords().then(
      (records) => { if (active) setLocal({ records }); },
      () => { if (active) setLocal({ records: [], unavailable: true }); },
    );
    return () => { active = false; };
  }, [session]);

  const records = recentReviewRecords([...(local?.records || []), ...unsaved]);
  const entry = records.find((record) => record.id === id) || records[0];
  const hasRecords = Boolean(entry);
  useEffect(() => {
    if (!hasRecords) return;
    let active = true;
    typesettingFingerprint(project).then(
      (hash) => { if (active) setCurrentHash({ project, hash }); },
      () => {},
    );
    return () => { active = false; };
  }, [hasRecords, project]);

  const times = new Intl.DateTimeFormat(language === 'zh' ? 'zh-CN' : 'en', { dateStyle: 'medium', timeStyle: 'medium' });
  const title = t('审阅记录', 'Review records');

  function cancelNaming() {
    setNaming(false);
    setError('');
    focusNameButton();
  }

  async function rename(name) {
    setError('');
    setPending('rename');
    try {
      if (unsaved.includes(entry)) renameUnsaved(entry.id, name);
      else setLocal({ records: await session.renameReviewRecord(entry.id, name) });
      cancelNaming();
    } catch {
      setError(t('无法保存这个名称，请重新打开审阅记录后再试。', 'Could not save the name. Reopen Review records and try again.'));
    } finally { setPending(''); }
  }

  async function openComparison() {
    setError('');
    setPending('comparison');
    try {
      const sources = entry.comparison || await session.readReviewComparison(entry.id);
      if (!sources) throw new Error('Missing review comparison.');
      setComparison(sources);
      focusComparison();
    } catch {
      setError(t('这次采纳的源码对照已无法读取。', 'The source comparison for this application is unavailable.'));
    } finally { setPending(''); }
  }

  async function downloadAll() {
    setError('');
    setPending('archive');
    try {
      const receipts = records.map((item) => ({
        id: item.id, name: item.name, time: item.time, status: item.status, text: recordText(item, t),
      }));
      downloadBlob(await exportReviewRecordArchive(project.title, receipts, setArchiveProgress), 'fellowera-review-records.zip');
    } catch {
      setError(t('无法生成审阅记录 ZIP。', 'Could not create the review records ZIP.'));
    } finally { setPending(''); setArchiveProgress(null); }
  }

  return <Dialog title={title} wide className="latex-history-dialog latex-review-records" dismiss={dismiss}>
    {pending === 'archive' && <Loader {...archiveProgress}>{t('正在打包项目…', 'Preparing project ZIP…')}</Loader>}
    {!local && !entry && <Loader>{t('正在读取本地记录…', 'Reading local records…')}</Loader>}
    {local?.unavailable && <p>{t('无法读取浏览器中的历史记录。', 'The browser could not read previous records.')}</p>}
    {local && !entry && !local.unavailable && <p>{t('采纳还稿后，最近的审阅记录会显示在这里。', 'Your recent records appear here after you apply returned changes.')}</p>}
    {entry && (comparison ? <VersionComparison saved={comparison.before} current={comparison.after}
      name={entry.name || t('本次采纳的源码', 'Source for this application')} initialHeading={comparisonHeading}
      back={() => { setComparison(null); focusCompareButton(); }} /> : <>
      <label className="latex-review-record-picker">{t('查看一次采纳', 'Choose an application')}
        <select value={entry.id} disabled={Boolean(pending) || naming} onChange={(event) => {
          setId(event.target.value);
          setError('');
        }}>
          {records.map((record) => <option key={record.id} value={record.id}>
            {record.name ? record.name + ' · ' : ''}{times.format(record.time)}
          </option>)}
        </select>
      </label>
      {naming ? <RecordNameForm key={'name-' + entry.id} entry={entry} save={rename}
        cancel={cancelNaming} pending={Boolean(pending)} error={error} />
        : <ApplicationSummary entry={entry} pending={Boolean(pending)} startRename={() => { setError(''); setNaming(true); }}
          nameRef={nameButton} comparison={openComparison} comparisonRef={compareButton} />}
      {unsaved.includes(entry) && <p className="latex-help">{t('这条记录仅在当前窗口保留。', 'This record is available until this window closes.')}</p>}
      {currentHash?.project === project && <p className="latex-help" role="status">
        {currentHash.hash === entry.sourceSha256
          ? t('当前排版源码与这次采纳一致。', 'Current typesetting source matches this application.')
          : t('当前排版源码与这次采纳时不同。', 'Current typesetting source differs from this application.')}</p>}
      {pending === 'comparison' && <Loader>{t('正在读取源码对照…', 'Reading the source comparison…')}</Loader>}
      {!naming && error && <p role="alert" className="error-text">{error}</p>}
      <details key={'receipt-' + entry.id} className="latex-review-record-detail">
        <summary>{t('查看技术记录与校验值', 'Technical record and checksums')}</summary>
        <pre tabIndex={0} aria-label={t('记录预览', 'Record preview')}>{recordText(entry, t)}</pre>
      </details>
      <p className="latex-help latex-review-record-retention">{t('本机保留最近 ' + reviewRecordLimit + ' 次采纳记录。可下载全部记录的 ZIP。',
        'This browser keeps the latest ' + reviewRecordLimit + ' applications. Download the ZIP to archive all listed receipts.')}</p>
      <div className="dialog-actions latex-review-record-actions">
        <Button icon={FileArchive} onClick={() => void downloadAll()} disabled={Boolean(pending) || naming}>
          {pending === 'archive' ? t('正在生成 ZIP…', 'Building ZIP…') : t('下载全部 ZIP', 'Download all as ZIP')}
        </Button>
        <Button icon={ArrowDownToLine} variant="primary" disabled={Boolean(pending) || naming} onClick={() => {
          const receipt = new Blob([recordText(entry, t)], { type: 'text/plain;charset=utf-8' });
          downloadBlob(receipt, 'fellowera-review-' + entry.id + '.txt');
        }}>{t('下载记录', 'Download record')}</Button>
      </div>
    </>)}
  </Dialog>;
}
