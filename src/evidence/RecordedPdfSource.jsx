import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useMemo, useRef, useState } from 'react';
import { FileSearch } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, useBlobUrl, useFocusRequest } from '../shared/ui.jsx';
import './recorded-source.css';

function RecordedPdfSourceDialog({ source, openSource, signal, dismiss }) {
  const { t } = useLanguage();
  const [state, setState] = useState(null);
  const initialFocus = useRef(null);
  const active = useRef(null);
  const retained = useRef(null);
  const [heading, focusHeading] = useFocusRequest();
  useEffect(() => () => { active.current?.abort(); retained.current?.close(); }, []);

  async function choose(file) {
    active.current?.abort();
    retained.current?.close();
    active.current = null;
    retained.current = null;
    setState(null);
    if (!file) return;
    const operation = new AbortController();
    active.current = operation;
    const reading = AbortSignal.any([signal, operation.signal]);
    setState({ pending: true });
    let opened;
    try {
      opened = await openSource(file, reading);
      if (opened.reader.revision !== source.revision) throw new Error(t(
        '所选 PDF 与记录的原件版本不同。请选择同一版原件。', 'This PDF differs from the recorded source revision. Choose the same revision.'));
      const proof = await opened.reader.reopenPassage(source, reading);
      reading.throwIfAborted();
      if (!proof) throw new Error(t('已核对文件版本，记录的原句位置仍无法唯一确认。',
        'The file revision matches. The recorded passage could not be confirmed uniquely.'));
      retained.current = opened.reader;
      setState({ opened, proof });
      focusHeading();
    } catch (error) {
      opened?.reader.close();
      if (!reading.aborted) setState({ error: error.message });
    }
  }

  return <Dialog wide title={t('复核记录中的原始 PDF', 'Verify the recorded source PDF')}
    className="evidence-original evidence-recorded-source" initialFocus={initialFocus} dismiss={dismiss}>
    <p className="evidence-origin-caption"><strong>{source.name}</strong><span>{t('物理页 {page}', 'Physical page {page}', { page: source.page })}</span></p>
    <label className="field">{t('选择同版原始 PDF', 'Choose the matching source PDF')}
      <input ref={initialFocus} type="file" accept=".pdf,application/pdf" onChange={(event) => choose(event.currentTarget.files[0])} /></label>
    {state?.pending && <Loader>{t('正在核对原件版本和页区…', 'Checking the source revision and page region…')}</Loader>}
    {state?.error && <p role="alert" className="error-text"><FailureMessage failure={state.error} /></p>}
    {state?.proof && <>
      <h3 ref={heading} tabIndex="-1">{t('已核对原件版本和原句', 'Source revision and passage verified')}</h3>
      <state.opened.view source={state.proof} pdf={state.opened.reader.pdf} assetBase={state.opened.assetBase} signal={signal} compact markPassage />
    </>}
    <div className="dialog-actions"><Button onClick={dismiss}>{t('返回证据记录', 'Back to the evidence note')}</Button></div>
  </Dialog>;
}

function RecordedSourceCrop({ data }) {
  const { t } = useLanguage();
  const blob = useMemo(() => new Blob([Uint8Array.from(atob(data), (byte) => byte.charCodeAt(0))], { type: 'image/png' }), [data]);
  const url = useBlobUrl(blob);
  const [failed, setFailed] = useState(false);
  return failed ? <p role="status">{t('随稿原图无法显示。', 'The saved source crop could not be displayed.')}</p> :
    url && <img src={url} alt={t('随稿出处原图', 'Recorded source crop')}
      onLoad={(event) => event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' })}
      onError={() => setFailed(true)} />;
}

export function RecordedPdfSource({ source, openSource, signal }) {
  const { t } = useLanguage();
  const [opened, setOpened] = useState(false);
  const [trigger, restore] = useFocusRequest();
  const [cropOpen, setCropOpen] = useState(false);
  if (source?.kind !== 'pdf') return null;
  return <>
    {source.crop && <details className="evidence-change evidence-recorded-crop" onToggle={(event) => {
      if (event.target === event.currentTarget) setCropOpen(event.currentTarget.open);
    }}>
      <summary>{t('查看随稿出处原图', 'Preview recorded source')}</summary>
      {cropOpen && <RecordedSourceCrop data={source.crop} />}
    </details>}
    {openSource && <Button ref={trigger} icon={FileSearch} onClick={() => setOpened(true)}>
      {t('复核原始 PDF', 'Verify source PDF')}</Button>}
    {opened && <RecordedPdfSourceDialog {...{ source, openSource, signal }} dismiss={() => { setOpened(false); restore(); }} />}
  </>;
}
