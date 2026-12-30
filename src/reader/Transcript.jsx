import { useId, useLayoutEffect, useRef, useState } from 'react';
import { AudioLines, Bot, File, Image, MessageCircle, User, Video, Wrench } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Empty, Loader, Pagination, useRemote } from '../shared/ui.jsx';
import { StructuredDiagnostic } from './StructuredDiagnostic.jsx';
import { refKey } from './value.jsx';
import './reading.css';

const chunk = 30;
const roleKey = (role) => typeof role === 'string' ? role : role.id;

export function Transcript({ client, target, revision, role, setRole, onSource }) {
  const { t, formatNumber } = useLanguage();
  const key = refKey(target);
  const [position, setPosition] = useState(null);
  const offset = position?.key === key ? position.offset : 0;
  const setOffset = (next) => setPosition({ key, offset: next });
  const feed = useRemote(client, 'transcript', target ? JSON.stringify([key, revision, offset, role]) : null, { ref: target, offset, limit: chunk, role });
  const roles = new Map();
  for (const option of feed.value?.roles ?? []) roles.set(roleKey(option), option);
  if (role && !roles.has(roleKey(role))) roles.set(roleKey(role), role);
  const user = t('用户', 'User');
  const roleLabels = {
    user, human: user, assistant: t('助手', 'Assistant'),
    system: t('系统', 'System'), developer: t('开发者', 'Developer'),
    tool: t('工具', 'Tool'), function: t('函数', 'Function'),
  };
  const label = (value) => typeof value === 'object' ? value.label :
    Object.hasOwn(roleLabels, value) ? roleLabels[value] : value;
  // The same translation can describe distinct roles (for example, user and
  // human). Only qualify ambiguous labels, including shortened custom roles.
  const all = t('所有角色', 'All roles');
  const counts = new Map([[all, 1]]);
  for (const option of roles.values()) counts.set(label(option), (counts.get(label(option)) ?? 0) + 1);
  const roleLabel = (value) => {
    const text = label(value);
    if (!(counts.get(text) > 1)) return text;
    return text + ' (' + (typeof value === 'object' ? value.id.slice(0, 8) : value) + ')';
  };
  return <div className="conversation-view">
    <div className="conversation-tools">
      <span><MessageCircle size={17} /><span>{t('按对话阅读', 'Read as a conversation')}</span></span>
      <select aria-label={t('按角色查看消息', 'Filter messages by role')} title={role ? roleLabel(role) : undefined}
        value={roleKey(role)} onChange={(event) => { setRole(roles.get(event.target.value) ?? ''); setOffset(0); }}>
        <option value="">{all}</option>
        {[...roles].map(([id, option]) => <option key={id} value={id}>{roleLabel(option)}</option>)}
      </select>
    </div>
    <div className="conversation-scroll">
      {feed.value?.unrecognized > 0 && <div className="conversation-notice" role="status">
        <span>{t('无法在对话中显示的消息：{count} 条', 'Messages unavailable in conversation view: {count}',
          { count: formatNumber(feed.value.unrecognized) })}</span>
        {onSource && <Button onClick={onSource}>{t('查看原文', 'Original text')}</Button>}
      </div>}
      {feed.pending ? <Loader>{t('正在读取对话…', 'Opening messages…')}</Loader> :
        feed.error ? <Empty icon={MessageCircle} title={t('无法读取对话', 'Conversation unavailable')}
          action={<StructuredDiagnostic message={feed.error} />} /> :
        !feed.value?.rows.length && <Empty icon={MessageCircle} title={t('没有可显示的消息', 'No messages to display')} />}
      {feed.value?.rows.map((message) => {
        const identity = message.roleOption ?? message.role;
        const human = identity === 'user' || identity === 'human';
        const Icon = human ? User : identity === 'assistant' ? Bot :
          message.result ? Wrench : MessageCircle;
        return <article key={message.index} className={'message-card ' + (human ? 'message-human' : '')}>
          <header><Icon size={16} aria-hidden="true" /><strong><bdi>{roleLabel(identity)}</bdi></strong></header>
          {message.result && <div className="message-tool-result">
            {message.result.name && <code dir="auto">{message.result.name}</code>}
            {message.result.id && <span><code dir="ltr">tool_call_id</code> <code dir="auto">{message.result.id}</code></span>}
          </div>}
          {(message.text || message.parts?.length) ? <MessageContent text={message.text} parts={message.parts} /> :
            !message.tools?.length && !message.result && <p>{t('该消息包含非文本内容，可在原文件中查看。', 'This message contains non-text content. Open the original text to inspect it.')}</p>}
          {message.tools?.map((tool, index) => <details key={index} className="message-tool">
            <summary>
              <span>{t('调用工具', 'Tool call')}</span>
              {tool.name && <code dir="auto">{tool.name}</code>}
              {tool.id && <small dir="auto">{tool.id}</small>}
            </summary>
            {tool.args != null && <pre dir="auto"><code>{tool.args}</code></pre>}
          </details>)}
          {message.truncated && <div className="message-limit">
            <small>{t('长消息已截取，可查看原文。', 'This preview is shortened. Open the original text for the full message.')}</small>
            {onSource && <Button onClick={onSource}>{t('查看原文', 'Original text')}</Button>}
          </div>}
        </article>;
      })}
    </div>
    {feed.value?.total > chunk && <Pagination offset={offset} total={feed.value.total} size={chunk} onChange={setOffset} countLabel={t('条消息', 'messages')} />}
  </div>;
}

const previewLines = 5;

function MessageContent({ text, parts }) {
  const { t } = useLanguage();
  const body = useRef(null);
  const contentId = useId();
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  useLayoutEffect(() => {
    const element = body.current;
    const update = () => {
      const lineHeight = parseFloat(getComputedStyle(element).lineHeight);
      setOverflow(element.scrollHeight > lineHeight * previewLines + 1);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text, parts]);
  return <>
    <div ref={body} id={contentId} className="message-content" data-expanded={expanded}
      style={{ '--message-preview-lines': previewLines }}>
      {parts ? parts.map((part, index) => part.type !== undefined ? <MediaPart key={index} type={part.type} /> :
        <p key={index} dir="auto">{part.text}</p>) : <p dir="auto">{text}</p>}
    </div>
    {overflow && <Button className="message-expand" aria-controls={contentId} aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{expanded ? t('收起消息', 'Show less') : t('展开更多', 'Show more')}</Button>}
  </>;
}

function MediaPart({ type }) {
  const { t } = useLanguage();
  const media = type.replace(/^(?:input_|output_)/, '').replace(/_(?:url|file)$/, '');
  const [Icon, label] = media === 'image' ? [Image, t('图片', 'Image')] :
    media === 'audio' ? [AudioLines, t('音频', 'Audio')] :
      media === 'video' ? [Video, t('视频', 'Video')] :
        media === 'file' ? [File, t('文件', 'File')] : [File, t('非文本内容', 'Non-text content')];
  return <span className="message-media">
    <Icon size={16} aria-hidden="true" /><span>{label}</span>{type && <code dir="auto">{type}</code>}
  </span>;
}
