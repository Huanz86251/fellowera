import { useState } from 'react';
import { Calculator, FileSearch } from 'lucide-react';
import { createFeatureLoader } from '../shared/feature-module.js';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, StartupNotice, useFeatureView, useFocusRequest } from '../shared/ui.jsx';
import { replayCarriedCalculation } from './calculation.js';
import { CalculationSteps } from './CalculationSteps.jsx';
import { statusText, WebEvidenceCitation } from './EvidenceFindings.jsx';

const loadWorkbookSource = createFeatureLoader('RecordedWorkbookSource', ['RecordedWorkbookSource'], () => import('./RecordedWorkbookSource.jsx'));

function WorkbookSourceEntry({ location, workbookFiles, signal, dismiss }) {
  const { t } = useLanguage();
  const title = t('复核原始工作簿', 'Verify source workbook');
  const { View, failed, retry } = useFeatureView(loadWorkbookSource, 'RecordedWorkbookSource', signal);
  if (View) return <View {...{ location, workbookFiles, signal, dismiss }} />;
  return <Dialog title={title} dismiss={dismiss}>
    <StartupNotice label={title} loading={!failed}
      message={failed ? t('无法载入工作簿工具。', 'The workbook tools could not load.') : t('正在打开工作簿工具…', 'Opening workbook tools…')}
      retry={failed ? { label: t('重试', 'Retry'), run: retry } : undefined}
      dismiss={{ label: t('返回证据记录', 'Back to the evidence note'), run: dismiss }} />
  </Dialog>;
}

function RecordedWorkbookAction({ location, workbookFiles, signal, operand }) {
  const { t } = useLanguage();
  const [opened, setOpened] = useState(false);
  const [button, returnFocus] = useFocusRequest();
  return <>
    <Button ref={button} icon={FileSearch} onClick={() => setOpened(true)}>
      {operand ? <>{location.sheet}!{location.range}</> : t('复核原始工作簿', 'Verify source workbook')}
    </Button>
    {opened && <WorkbookSourceEntry {...{ location, workbookFiles, signal }} dismiss={() => { setOpened(false); returnFocus(); }} />}
  </>;
}

function RecordedWorksheet({ source, workbookFiles, signal }) {
  const { t } = useLanguage();
  return <>
    <p className="pdf-archive-address"><strong>{source.name}</strong><code>{source.sheet}!{source.range}</code></p>
    {source.rows.some((row) => row.length > 0) && <div className="pdf-archive-sheet-scroll">
      <table aria-label={t('随稿单元格', 'Carried worksheet cells')}>
        <tbody>{source.rows.map((row, index) => <tr key={index}>
          {row.map(({ cell, value }, cellIndex) => <td key={cellIndex}><code>{cell}</code><span>{value || '—'}</span></td>)}
        </tr>)}</tbody>
      </table>
    </div>}
    <RecordedWorkbookAction location={source} {...{ workbookFiles, signal }} />
  </>;
}

function RecordedCalculation({ source, workbookFiles, signal }) {
  const { t } = useLanguage();
  const [replay, setReplay] = useState(null);
  const unavailable = {
    'zero-denominator': t('随稿计算的分母为零。', 'The carried calculation has a zero denominator.'),
    'unit-conflict': t('随稿计算的输入单位不一致。', 'The carried calculation has incompatible units.'),
  };
  return <>
    <p className="pdf-archive-address">
      <strong>{source.result.display} {source.result.unit}</strong>
      <span>{t('精确结果', 'Exact result')} <code>{source.result.exact}</code></span>
      {source.key.length > 0 && <span>{t('匹配键', 'Match key')} {source.key.join(' · ')}</span>}
    </p>
    <div className="pdf-archive-address">
      <Button icon={Calculator} onClick={() => setReplay(replayCarriedCalculation(source))}>
        {t('用随稿数据复算', 'Recalculate carried values')}
      </Button>
      <output aria-live="polite" className={replay && replay.status !== 'matched' ? 'error-text' : undefined}>
        {replay?.status === 'matched' && <>{t('复算一致', 'Recalculation matches')} <strong>{replay.display}</strong></>}
        {replay?.status === 'mismatch' && <>
          {t('复算与随稿记录不一致。', 'The carried result differs from the recalculation.')}
          {replay.step && <> {t('步骤', 'Step')} <code>{replay.step}</code></>}
          {replay.display && <> {t('复算结果', 'Recalculated result')} <strong>{replay.display}</strong></>}
        </>}
        {replay?.status === 'unavailable' && (unavailable[replay.reason] ??
          t('现有随稿数据无法复算。请展开步骤核对所附输入。', 'Check the carried inputs and steps to see what is needed to recalculate.'))}
      </output>
    </div>
    <ul className="pdf-archive-inputs" aria-label={t('计算输入', 'Calculation inputs')}>
      {source.inputs.map(({ id, location, value, exact, unit, usedFormulaCache, measure }, index) => <li key={index}>
        <p><code>{id}</code> <strong>{value || exact} {unit}</strong></p>
        {value && value !== exact && <small>{t('精确值', 'Exact value')} {exact}</small>}
        {usedFormulaCache && <small>{t('使用公式缓存', 'Used a formula cache')}</small>}
        {measure && <small>{measure}</small>}
        {location && <div className="pdf-archive-input-location"><small>{location.name}</small>
          <RecordedWorkbookAction {...{ location, workbookFiles, signal }} operand /></div>}
      </li>)}
    </ul>
    <CalculationSteps steps={source.steps} />
  </>;
}

export function RecordedArchiveSources({ note, workbookFiles, signal }) {
  const { t } = useLanguage();
  const { source, assessment, statement, author, client } = note.evidence;
  const fullNote = <details className="pdf-archive-full-note">
    <summary>{t('完整随稿记录', 'Complete recorded note')}</summary>
    <blockquote>{note.text}</blockquote>
  </details>;
  if (note.location.ocr) return <div className="pdf-archive-source">
    <p className="pdf-archive-assessment">{t('扫描识别值', 'Recognized text')} · {note.location.ocr.language}</p>
    <blockquote>{note.location.quote}</blockquote>
    {fullNote}
  </div>;
  if (!source) return <blockquote>{note.text}</blockquote>;
  const byline = author === 'assistant' ? t('助手发现', 'Assistant finding') : t('审阅记录', 'Reviewer note');
  let excerpt;
  if (source.kind === 'pdf') {
    excerpt = <>
      <p className="pdf-archive-address">
        {!note.label.startsWith(source.name) && <strong>{source.name}</strong>}
        <span>{t('来源第 {page} 页', 'Source page {page}', { page: source.page })}</span>
      </p>
      <blockquote>{source.quote}</blockquote>
    </>;
  } else if (source.kind === 'web') {
    excerpt = <WebEvidenceCitation capture={{ ...source, title: source.name, excerpt: source.quote }} showHeading={note.label !== source.name} />;
  } else if (source.kind === 'workbook') {
    excerpt = <RecordedWorksheet {...{ source, workbookFiles, signal }} />;
  } else {
    excerpt = <RecordedCalculation {...{ source, workbookFiles, signal }} />;
  }
  return <div className="pdf-archive-source">
    <p className="pdf-archive-assessment">{[byline, client, statusText(assessment, t)].filter(Boolean).join(' · ')}</p>
    {statement && <p>{statement}</p>}
    {excerpt}
    {fullNote}
  </div>;
}
