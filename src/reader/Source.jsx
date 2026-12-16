import { lazy, Suspense, useRef, useState } from 'react';
import { Code2, CodeXml, Copy, Pencil, WrapText } from 'lucide-react';
import { Button, Empty, IconButton, Loader, Segmented } from '../shared/ui.jsx';
import { copyText } from '../shared/io.js';
import { useLanguage } from '../shared/locale.jsx';
import { Syntax, isIssue } from './value.jsx';
import { RecordExcerpt, RecordNotice, xmlIssueMessage } from './ReaderFeedback.jsx';
import { StructuredDiagnostic } from './StructuredDiagnostic.jsx';
import { xmlPreview } from './xml.js';

const SourceCode = lazy(() => import('./SourceCode.jsx'));

export function SourceText({ text, wrap, label }) {
  const { t } = useLanguage();
  return <Suspense fallback={<Syntax text={text} wrap={wrap} />}>
    <SourceCode text={text} wrap={wrap} label={label ?? t('原文', 'Original text')}
      fold={t('折叠行', 'Fold line')} unfold={t('展开行', 'Unfold line')} />
  </Suspense>;
}

export function Source({ data, language, setLanguage, edit, report, copyOriginal, signal }) {
  const { t } = useLanguage();
  const [wrap, setWrap] = useState(true);
  const current = useRef();
  const copying = useRef(false);
  current.current = data.value;
  if (data.pending) return <div className="pane-loading"><Loader>{t('正在读取原文…', 'Reading original text…')}</Loader></div>;
  if (data.error) return <Empty icon={Code2} title={t('无法读取原文', 'Original text unavailable')}
    action={<StructuredDiagnostic message={data.error} />} />;
  if (!data.value) return <Empty icon={Code2} title={t('尚未选择内容', 'Nothing selected')}>{t('选择一条记录或一个字段即可查看原文。', 'Select a record or field to read the original text.')}</Empty>;
  const details = data.value;
  const xml = Boolean(details.node.xml && language === 'xml');
  let text = details.raw;
  let parseError;
  if (xml) {
    text = details.fullString;
    if (text !== undefined) {
      try { text = xmlPreview(text); }
      catch (error) { parseError = xmlIssueMessage(error.issue, t); }
    }
  }
  const oversized = text == null;
  const issue = isIssue(details.node);
  const shownOriginal = !xml && details.sourceKind === 'original';
  const generated = !xml && details.sourceKind === 'generated';
  const separateOriginal = !xml && !shownOriginal && details.originalCopy === 'available';
  const originalLabel = t('复制原文', 'Copy original text');
  const generatedLabel = t('生成的 JSON', 'Generated JSON');
  const copyLabel = shownOriginal ? originalLabel : generated ? t('复制生成的 JSON', 'Copy generated JSON') : t('复制', 'Copy');
  async function copy(exact = false) {
    const active = () => !signal?.aborted && current.current === details;
    if (copying.current || !active()) return;
    copying.current = true;
    try {
      await copyText(exact ? async () => {
        const original = await copyOriginal(details.ref);
        if (!active()) throw new DOMException('Copy canceled.', 'AbortError');
        return original;
      } : text, { allowFallback: active, exactText: exact || shownOriginal });
      if (active()) report(exact || shownOriginal ? t('已复制原文。', 'Copied original text.') :
        generated ? t('已复制生成的 JSON。', 'Copied generated JSON.') : t('已复制', 'Copied'));
    } catch (error) {
      if (active() && error.name !== 'AbortError') {
        report(shownOriginal ? t('无法复制原文。请选中文字后手动复制。', 'Could not copy the original text. Select and copy it manually.') :
          t('无法写入剪贴板。请重试复制。', 'Clipboard access is unavailable. Try copying again.'), true);
      }
    } finally { copying.current = false; }
  }
  return <>
    <div className="source-toolbar">
      {details.node.xml ? <div><Segmented label={t('文本格式', 'Text format')} value={xml ? 'xml' : 'json'} onChange={setLanguage}
        items={[{ id: 'json', label: 'JSON' }, { id: 'xml', label: 'XML', icon: CodeXml }]} />
        {generated && <span>{generatedLabel}</span>}</div> :
        <span><Code2 size={16} /> {generated ? generatedLabel : shownOriginal && issue ? t('记录原文', 'Original line') :
          issue ? t('预览', 'Preview') : t('选中内容', 'Selected value')}</span>}
      <div>
        <IconButton icon={WrapText} label={t('自动换行', 'Wrap text')} className={wrap ? 'pressed' : ''} aria-pressed={wrap} onClick={() => setWrap(!wrap)} />
        {separateOriginal ? <>
          {!oversized && <Button icon={Copy} onClick={() => copy()}>{copyLabel}</Button>}
          <Button icon={Copy} onClick={() => copy(true)}>{originalLabel}</Button>
        </> : <IconButton icon={Copy} label={copyLabel} disabled={oversized} onClick={() => copy()} />}
        <Button icon={Pencil} onClick={() => edit(xml ? 'xml' : 'set')} disabled={oversized && !issue}>{xml ? t('编辑 XML', 'Edit XML') : t('编辑', 'Edit')}</Button>
      </div>
    </div>
    <div className="source-scroll pane-scroll">
      {issue && <div className="source-message"><RecordNotice details={details} />
        {details.truncated && <p><RecordExcerpt /></p>}
      </div>}
      {generated && details.originalCopy === 'too-large' && <div className="source-message" role="status">{t(
        '原文太长，无法复制。下载副本可保留原有写法。', 'The original text is too large to copy. Download a copy to keep its notation.')}</div>}
      {parseError && <div className="source-message error-text" role="status">{parseError}</div>}
      {oversized ? <Empty icon={Code2} title={t('这段内容超出原文预览范围', 'This selection is too large to preview as text')}>{t(
        '原文一次显示最多 100 万个字符。可以选择更小的分支，或下载副本查看。',
        'Original text shows up to one million characters at a time. Choose a smaller branch or download a copy.')}</Empty> :
        details.node.xml || issue ? <Syntax text={text || ''} language={xml ? 'xml' : 'json'} wrap={wrap} /> :
        <SourceText text={text || ''} wrap={wrap} label={generated ? generatedLabel : undefined} />}
    </div>
  </>;
}
