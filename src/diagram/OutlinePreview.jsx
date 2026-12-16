import { useLanguage } from '../shared/locale.jsx';
import { topicDisplayLabel } from './mind-map.js';

function OutlineTopic({ topic, depth = 0 }) {
  const { t } = useLanguage();
  const note = topic.notes.join('\n\n');
  return <li>
    <span dir="auto">{topicDisplayLabel(topic) || t('空主题', 'Empty topic')}</span>
    {note && <p className="diagram-topic-preview-note" dir="auto">{note}</p>}
    {topic.children.length > 0 && <ul className="diagram-outline-topics" style={{ paddingInlineStart: depth < 5 ? 18 : 0 }}>
      {topic.children.map((child) => <OutlineTopic key={child.id} topic={child} depth={depth + 1} />)}
    </ul>}
  </li>;
}

export function OutlinePreview({ outline, floating = [] }) {
  const { t } = useLanguage();
  return <details className="diagram-outline-review">
    <summary>{t('查看提纲和备注', 'Review topics and notes')}</summary>
    <ul className="diagram-outline-topics"><OutlineTopic topic={outline} />
      {floating.map((topic) => <OutlineTopic key={topic.id} topic={topic} />)}
    </ul>
  </details>;
}
