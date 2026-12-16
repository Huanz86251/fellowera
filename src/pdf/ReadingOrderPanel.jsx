import { useId, useState } from 'react';
import { ArrowDown, ArrowUp, GripVertical, RotateCcw } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Loader, number, Segmented } from '../shared/ui.jsx';

const roles = {
  Document: ['文档', 'Document'], DocumentFragment: ['文档片段', 'Document fragment'], Part: ['章节部分', 'Part'],
  Sect: ['章节', 'Section'], Div: ['内容组', 'Group'], Art: ['文章', 'Article'], StructTreeRoot: ['顶层', 'Top level'],
  P: ['段落', 'Paragraph'], Figure: ['插图', 'Figure'], Caption: ['图表说明', 'Caption'], L: ['列表', 'List'],
  LI: ['列表项', 'List item'], Link: ['链接', 'Link'], Table: ['表格', 'Table'], TBody: ['表格正文', 'Table body'],
  TR: ['表格行', 'Table row'], TD: ['表格单元格', 'Table cell'], TH: ['表头', 'Table header'], Form: ['表单控件', 'Form control'],
};

export function tagRole(role, t) {
  if (Object.hasOwn(roles, role)) return t(...roles[role]);
  if (/^H\d*$/u.test(role)) return role.length === 1 ? t('标题', 'Heading') : t('标题 ' + role.slice(1), 'Heading ' + role.slice(1));
  return role;
}

function pageLabel(page, t) {
  return page ? t('第 ' + number(page) + ' 页', 'Page ' + number(page)) : '';
}

export function ReadingOrderPanel({ scan, group, rows, selected, view, edits, update, chooseGroup, choose, snippets, retry }) {
  const { t } = useLanguage();
  const groupLabel = useId();
  const [drag, setDrag] = useState(null);
  const [drop, setDrop] = useState(null);
  const groups = scan.value?.groups ?? [];
  const draft = group && edits.orderFor(group);
  const sourceOnly = view.original && Boolean(draft);
  const movable = Boolean(group && !sourceOnly && !edits.busy);
  const active = rows.findIndex(({ slot }) => slot === selected?.slot);
  function move(slot, destination) {
    const from = rows.findIndex((row) => row.slot === slot);
    if (!movable || from < 0 || destination < 0 || destination >= rows.length || destination === from) return;
    const slots = rows.map((row) => row.slot);
    slots.splice(from, 1);
    slots.splice(destination, 0, slot);
    edits.reorder(group, slots);
    choose(rows[from]);
  }

  function destination(event, index) {
    const { top, height } = event.currentTarget.getBoundingClientRect();
    const after = event.clientY > top + height / 2;
    const from = rows.findIndex(({ slot }) => slot === drag);
    const insertion = index + Number(after);
    return { at: insertion - Number(from < insertion), after };
  }

  return <section className="preflight-order-pane figure-description-pane reading-order-panel"
    aria-label={t('阅读顺序', 'Reading order')}>
    {scan.pending && <Loader>{t('正在核对原 PDF 的阅读标签…', 'Checking the PDF’s reading tags…')}</Loader>}
    {scan.error && <>
      <p role="alert">{t('无法打开阅读顺序。', 'The reading order could not be opened.')}</p>
      <Button onClick={retry}>{t('重新检查', 'Try again')}</Button>
    </>}
    {!scan.pending && !scan.error && !group && <p>{scan.value?.partial ?
      t('这份文件的标签需要更完整的结构检查。', 'This file needs a more complete structure check.') :
      t('这份文件没有可移动的一组阅读标签。', 'This file has no reading groups available to move.')}</p>}
    {group && <>
      <label htmlFor={groupLabel}>{t('要调整的阅读组', 'Reading group')}</label>
      <select id={groupLabel} value={group.id} onChange={(event) => chooseGroup(groups.find(({ id }) => id === event.target.value))}>
          {groups.map((item) => <option value={item.id} key={item.id}>
            {[item.title || tagRole(item.role, t), pageLabel(item.page, t),
              t(number(item.members.length) + ' 项', number(item.members.length) + ' items')].filter(Boolean).join(' · ')}
          </option>)}
      </select>
      <p>{t('点击列表项目或页面编号查看位置。拖动或用箭头调整同一组的顺序。',
        'Select an item or its page marker. Drag a row or use the arrows to change its position within the group.')}</p>
      {draft && <Segmented label={t('查看阅读顺序', 'Sequence to preview')} value={sourceOnly ? 'original' : 'draft'}
        items={[{ id: 'draft', label: t('调整后', 'Edited') }, { id: 'original', label: t('原顺序', 'Original') }]}
        onChange={(value) => update((current) => ({ ...current, original: value === 'original' }))} />}
      <ol className="reading-order-list" aria-label={t('依次阅读的项目', 'Items in reading order')}>
        {rows.map((item, index) => {
          const title = snippets?.[item.slot] || item.title;
          return <li key={item.slot} data-drop={drop?.slot === item.slot ? drop.edge : undefined}
            onDragOver={(event) => {
              if (drag == null || !movable) return;
              event.preventDefault();
              setDrop({ slot: item.slot, edge: destination(event, index).after ? 'after' : 'before' });
              event.dataTransfer.dropEffect = 'move';
            }}
            onDrop={(event) => {
              event.preventDefault();
              if (drag != null) move(drag, destination(event, index).at);
              setDrag(null);
              setDrop(null);
            }}>
            <button type="button" className="reading-order-row" aria-pressed={item.slot === selected?.slot}
              draggable={movable} onClick={() => choose(item)} onDragStart={(event) => {
                event.dataTransfer.effectAllowed = 'move';
                event.dataTransfer.setData('text/plain', String(item.slot));
                setDrag(item.slot);
              }} onDragEnd={() => { setDrag(null); setDrop(null); }}
              onKeyDown={(event) => {
                if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key) || !movable) return;
                event.preventDefault();
                move(item.slot, index + (event.key === 'ArrowUp' ? -1 : 1));
              }}>
              <span className="reading-order-number">{number(index + 1)}</span>
              <span className="reading-order-label">
                <strong dir="auto">{title || tagRole(item.role, t)}</strong>
                <small>{[title && tagRole(item.role, t), pageLabel(item.page, t)].filter(Boolean).join(' · ')}</small>
              </span>
              {movable && <GripVertical size={16} aria-hidden="true" />}
            </button>
          </li>;
        })}
      </ol>
      <div className="reading-order-controls">
        <Button icon={ArrowUp} disabled={!movable || active <= 0}
          onClick={() => move(selected.slot, active - 1)}>{t('提前', 'Move earlier')}</Button>
        <Button icon={ArrowDown} disabled={!movable || active < 0 || active === rows.length - 1}
          onClick={() => move(selected.slot, active + 1)}>{t('推后', 'Move later')}</Button>
        {draft && <Button icon={RotateCcw} disabled={Boolean(edits.busy)} onClick={() => {
          edits.reorder(group, group.members.map(({ slot }) => slot));
          update((current) => ({ ...current, original: false }));
        }}>{t('恢复该组', 'Reset group')}</Button>}
      </div>
      {selected && <span className="sr-only" aria-live="polite">
        {t('已选第 ' + number(active + 1) + ' 项，共 ' + number(rows.length) + ' 项',
          'Item ' + number(active + 1) + ' of ' + number(rows.length) + ' selected')}
      </span>}
      {scan.value?.partial && <p>{t('此处显示部分阅读组。', 'Some reading groups are outside this review.')}</p>}
    </>}
  </section>;
}
