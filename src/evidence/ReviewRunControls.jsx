import { useState } from 'react';
import { ClipboardCopy, MessageSquareText, Pause, Play, Send, Unplug } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, IconButton, useFocusRequest } from '../shared/ui.jsx';

export const reviewInstructionLimit = 12;
const instructionLength = 1000;

function describeActivity(tool, t) {
  switch (tool) {
    case 'read_evidence_selection': return t('正在读取选区', 'Reading the selection');
    case 'read_manuscript_evidence': return t('正在读取随稿证据', 'Reading evidence carried by the manuscript');
    case 'list_workspace_actions': return t('正在查看工作台能力', 'Discovering workspace actions');
    case 'list_bibliography_cleanup_candidates': return t('正在查看书目候选项', 'Checking bibliography candidates');
    case 'list_evidence_sources': return t('正在查看授权资料', 'Listing granted sources');
    case 'read_evidence_source': return t('正在读取出处', 'Reading a source');
    case 'search_evidence_pdf': return t('正在查找出处原句', 'Searching for a source passage');
    case 'inspect_evidence_range': return t('正在测量工作表范围', 'Measuring a worksheet range');
    case 'calculate_evidence': return t('正在复算', 'Running the calculation');
    case 'preview_evidence_change': return t('正在准备修改预览', 'Preparing the change preview');
    default: return '';
  }
}

function phaseLabel(phase, t) {
  switch (phase) {
    case 'planning': return t('正在安排核对', 'Planning');
    case 'checking': return t('正在核对', 'Checking');
    case 'blocked': return t('需要资料或确认', 'Needs information');
    case 'finished': return t('助手报告已完成', 'Assistant reported completion');
    default: return '';
  }
}

export function ReviewRunControls({ session, statusRef, changing, request, log, onPause, onQuestion, onInstruction, onCopy, onDisconnect,
  onAnotherQuestion, reviewLinks }) {
  const { t } = useLanguage();
  const [draft, setDraft] = useState('');
  const [copied, setCopied] = useState(false);
  const [instructionField, focusInstruction] = useFocusRequest();
  const { paused, runId } = session;
  const instructions = log?.instructions ?? [];
  const note = log?.progress?.at(-1);
  const work = request && describeActivity(request.tool, t);
  const briefRead = log?.briefRead;
  const canAdd = instructions.length < reviewInstructionLimit;
  const waiting = !log?.firstCall;
  const stateLabel = paused
    ? t('工作区访问已暂停', 'Workspace access paused')
    : waiting ? t('等待助手读取', 'Waiting for the assistant') : t('本机助手已连接', 'Local assistant connected');
  const accessLabel = paused ? t('继续访问', 'Resume access') : t('暂停访问', 'Pause access');
  const availableLinks = reviewLinks.filter(({ count }) => count > 0);

  function add(event) {
    event.preventDefault();
    const message = draft.trim();
    if (message && canAdd && onInstruction(message)) {
      setDraft('');
      focusInstruction();
    }
  }

  async function copyRequest() {
    const text = t('请用已配置的 FellowEra MCP 连接核对评审号 {review}。先调用 read_evidence_brief 获取问题和范围。按需读取已授权资料，每核实一项就把结论和出处挂回相应位置。',
      'Use the configured FellowEra MCP connection for review {review}. Start with read_evidence_brief for the question and scope. Read granted material as needed and submit each finding with its evidence and location as soon as it is ready.',
      { review: runId });
    if (await onCopy(text)) setCopied(true);
  }

  return <>
    <div className="evidence-run-header" data-paused={paused} role="group" aria-label={t('核对控制', 'Review controls')}>
      <div className="evidence-run-controls">
        <p className="evidence-run-state" data-paused={paused} data-waiting={waiting} role="status" tabIndex="-1" ref={statusRef}>{stateLabel}</p>
        <IconButton icon={MessageSquareText} label={t('查看问题和选区', 'Show question and selection')} onClick={onQuestion} />
        {session.pausable && <Button icon={paused ? Play : Pause} aria-label={accessLabel} aria-disabled={changing || undefined} onClick={() => onPause(!paused)}>
          <span className="evidence-run-action-wide">{accessLabel}</span>
          <span className="evidence-run-action-narrow" aria-hidden="true">{paused ? t('继续', 'Resume') : t('暂停', 'Pause')}</span>
        </Button>}
      </div>
      {availableLinks.length > 0 && <div className="evidence-review-links">
        {availableLinks.map(({ id, label, action, count, open }) =>
          <Button key={id} aria-controls={id} aria-label={t('{action}，{count} 项', '{action}, {count}', { action, count })} onClick={open}>
            {label}<span className="evidence-review-count" aria-hidden="true">{count}</span>
          </Button>)}
      </div>}
    </div>
    <div className="evidence-run">
    <div className="evidence-run-start">
      {waiting && !paused && <p>{t('访问已授权。将核对请求粘贴到已配置的助手。',
        'Access granted. Paste the review request into your configured assistant.')}</p>}
      <Button icon={ClipboardCopy} onClick={copyRequest}>{copied ? t('已复制核对请求', 'Review request copied') :
        t('复制核对请求', 'Copy review request')}</Button>
    </div>
    {paused && <p className="muted">{t('已收到的发现仍可查看。恢复后助手可继续读取和回传。',
      'Received findings stay available. The assistant can read and submit again after you resume.')}</p>}
    {work && !paused && <p className="evidence-run-work" role="status">
      {work}{request.source ? ' · ' + request.source : ''}</p>}
    {note && <div className="evidence-run-note">
      <small>{note.author.client} · {phaseLabel(note.phase, t)}{note.instructionVersion < instructions.length &&
        ' · ' + t('依据较早的指示', 'Earlier instructions')}</small>
      <p>{note.message}</p>
    </div>}
    {session.instructions && <details className="evidence-change">
      <summary>{t('追加指示', 'Add instructions')}{instructions.length > 0 && ' · ' + instructions.length}</summary>
      <div className="evidence-run-instructions">
        {instructions.length > 0 && <ol>
          {instructions.map(({ version, text }) => <li key={version}><strong>{t('你', 'You')}</strong> {text}</li>)}
        </ol>}
        {instructions.length > 0 && <p className="muted" role="status">
          {briefRead?.version === instructions.length
            ? t('最新指示已返回给 {client}。', 'Latest instructions delivered to {client}.', { client: briefRead.client })
            : t('等待助手读取最新指示。', 'Waiting for the assistant to read the latest instructions.')}
        </p>}
        {canAdd ? <form className="evidence-change-form" onSubmit={add}>
          <label>{t('给本次核对的指示', 'Instruction for this review')}
            <textarea ref={instructionField} rows={2} maxLength={instructionLength} value={draft} onChange={(event) => setDraft(event.target.value)} /></label>
          <Button icon={Send} type="submit" disabled={!draft.trim()}>{t('添加指示', 'Add instruction')}</Button>
        </form> : <p className="muted">{t('本次核对已达到指示数量上限。', 'This review has reached its instruction limit.')}</p>}
      </div>
    </details>}
    <div className="evidence-run-footer">
      <details className="evidence-change">
        <summary>{t('评审号', 'Review ID')}</summary>
        <code data-review-run={runId}>{runId}</code>
        <Button icon={ClipboardCopy} onClick={() => onCopy(runId)}>{t('复制评审号', 'Copy review ID')}</Button>
      </details>
      <Button onClick={onAnotherQuestion} aria-label={t('结束本次核对并询问新问题', 'End this review and ask another question')}>
        {t('询问新问题', 'Ask another question')}
      </Button>
      <Button icon={Unplug} onClick={onDisconnect}>{t('断开并撤销授权', 'Disconnect and revoke access')}</Button>
    </div>
    </div>
  </>;
}
