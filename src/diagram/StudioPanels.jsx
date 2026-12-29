import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, Bold, ChevronDown, CircleHelp, ClipboardPaste, Copy, FolderOpen, Group, Hand, Italic, LayoutTemplate, Link2, PanelsTopLeft, Plus, RefreshCw, Search, Shapes, Sparkles, Star, Table2, Trash2, Type, Underline, Ungroup, X } from 'lucide-react';
import { Button, Dialog, IconButton, Segmented } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { shapeCatalog, shapeGeometry, shapeGroups } from './catalog.js';
import { canUseFlowLight, canUseSurface, surfaceGradient, surfaces } from './appearance.js';
import { contourBendPoint } from './contour-points.js';
import { shapeDragType } from './drawing.js';
import { canArrangeUnit } from './model.js';
import { angularMode } from './dimensions.js';
import { layerOf } from './layers.js';
import { canBelongToLane, laneKey } from './swimlanes.js';
import { figureBounds, figureScene } from './scene.js';
import { dashPattern, edgeMarkers, relationshipMarkers, standardMarkers, strokeStyles } from './styles.js';
import { buildTemplate, diagramTemplates, templateCategories } from './templates.js';

const favorites = ['rectangle', 'rounded', 'ellipse', 'diamond', 'triangle', 'terminator', 'parallelogram', 'document',
  'database', 'cloud', 'hexagon', 'speech', 'block-right', 'folder', 'note'];

function GeoPreview({ id }) {
  return <svg className="diagram-shape-thumbnail" viewBox="-12 -12 124 124" aria-hidden="true">
    {shapeGeometry(id).map((part, index) => <path key={index} d={part.d} fill={part.role === 'outline' ? 'var(--thumbnail-fill)' : 'none'}
      stroke="currentColor" strokeWidth="1.65" vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round" />)}
  </svg>;
}

export function ShapeLibrary({ id, active, select, insert, mobileOpen, close, searchRef, listRef, query, setQuery, group, setGroup,
  workspace, insertSymbol, saveSymbol }) {
  const { t } = useLanguage();
  const search = query.trim().toLowerCase();
  const visible = shapeCatalog.filter((shape) => search ? [shape.zh, shape.en, shape.id].some((value) => value.toLowerCase().includes(search)) :
    group === 'all' || (group === 'my' ? workspace.favorites.includes(shape.id) : group === 'common' ? favorites.includes(shape.id) : group === shape.group));
  const symbols = workspace.records.filter((item) => item.kind === 'symbol' && (search ? item.name.toLowerCase().includes(search) : group === 'my'));
  useLayoutEffect(() => {
    listRef.current.scrollTop = 0;
  }, [group, search, listRef]);
  return <aside id={id} className={'diagram-library' + (mobileOpen ? ' mobile-panel-open' : '')} aria-label={t('图形库', 'Shape library')}>
    <div className="diagram-panel-heading"><Shapes size={18} aria-hidden="true" /><h2>{t('图形库', 'Shape library')}</h2>
      <IconButton className="diagram-library-close" icon={X} label={t('关闭图形库', 'Close shape library')} onClick={close} />
    </div>
    <label className="diagram-search"><Search size={17} aria-hidden="true" />
      <input ref={searchRef} type="search" value={query} aria-label={t('搜索图形', 'Search shapes')} placeholder={t('搜索图形', 'Search shapes')}
        onChange={(event) => setQuery(event.target.value)} />
    </label>
    <div className="diagram-categories" role="group" aria-label={t('图形分类', 'Shape categories')}>
      {[['common', '常用', 'Common'], ['all', '全部', 'All'], ...shapeGroups, ['my', '我的图形', 'My shapes']].map(([key, zh, en]) => <button type="button" key={key}
        aria-pressed={!search && group === key} onClick={() => setGroup(key)}>{t(zh, en)}</button>)}
    </div>
    <div className="diagram-library-scroll" ref={listRef} tabIndex={0} aria-label={t('图形列表', 'Available shapes')}>
      {visible.length || symbols.length ? <div className="diagram-shape-grid">{visible.map((shape) => {
        const name = t(shape.zh, shape.en);
        return <div className="diagram-shape-shelf" key={shape.id}><button type="button" data-shape={shape.id} className="diagram-shape-tile" aria-pressed={active === shape.id}
          title={name} draggable="true" onClick={() => select(shape.id)} onDragStart={(event) => {
            event.dataTransfer.setData(shapeDragType, shape.id);
            event.dataTransfer.effectAllowed = 'copy';
          }}><GeoPreview id={shape.id} /><span>{name}</span></button>
          <button type="button" className="diagram-tile-star" aria-pressed={workspace.favorites.includes(shape.id)}
            aria-label={t('收藏 ', 'Favorite ') + name} title={t('收藏 ', 'Favorite ') + name} onClick={() => workspace.favorite(shape.id)}><Star size={12} /></button></div>;
      })}{symbols.map((item) => <div className="diagram-shape-shelf" key={item.id}>
        <button type="button" className="diagram-shape-tile" draggable="true" onClick={() => insertSymbol(item.id)} onDragStart={(event) => {
          event.dataTransfer.setData('application/x-strata-symbol', item.id);
          event.dataTransfer.effectAllowed = 'copy';
        }}><Shapes size={26} /><span>{item.name}</span></button>
        <button type="button" className="diagram-tile-star" aria-label={t('删除 ', 'Delete ') + item.name} onClick={() => workspace.removeEntry(item)}><Trash2 size={12} /></button>
      </div>)}</div> : <p className="diagram-no-shapes">{group === 'my' && !search ?
        t('点星标收藏图形，也可将画布上的图形或图片加入这里。', 'Star a shape or save a shape or image from the canvas.') :
        t('没有匹配的图形。试搜「流程」或 “arrow”。', 'No matching shapes. Try “arrow” or “database”.')}</p>}
    </div>
    <div className="diagram-library-bottom">
      {shapeCatalog.some(({ id }) => id === active) ? <Button onClick={() => insert(active)}>{t('放到画布中央', 'Place at canvas center')}</Button> :
        <small>{t('点选后在画布放置，也可直接拖入。', 'Pick a shape to place it, or drag it onto the canvas.')}</small>}
      {group === 'my' && <Button icon={Plus} onClick={saveSymbol} disabled={!saveSymbol}>{t('加入所选图形', 'Save selected shape')}</Button>}
    </div>
  </aside>;
}

function Preview({ template }) {
  const scene = useMemo(() => figureScene(buildTemplate(template, 'en').map((item) => ({ ...item, label: '' })), () => 0), [template]);
  const { x, y, width, height } = figureBounds(scene, 20);
  return <svg viewBox={`${x} ${y} ${width} ${height}`} aria-hidden="true">
    {scene.flatMap(({ id, paths }) => paths.map((part, i) => <path key={`${id}-${i}`} d={part.d} fill={part.fill}
      stroke={part.stroke} strokeWidth={part.width * 1.4} strokeLinecap="round" strokeLinejoin="round" />))}
  </svg>;
}

export function BuiltInTemplateCard({ template, select, action, disabled }) {
  const { t } = useLanguage();
  const name = t(...template.name);
  return <button type="button" className="diagram-template-card" aria-label={action ? name + ' · ' + action : name}
    onClick={select} disabled={disabled}>
    <Preview template={template} />
    <strong>{name}</strong><small>{t(...template.description)}</small>
    {action && <span className="diagram-template-action">{action}</span>}
  </button>;
}

export function TemplateDialog({ close, insert, occupied, workspace, saveCurrent, saveSelection, placeCopied, insertSaved, onError }) {
  const { language, t } = useLanguage();
  const [tab, setTab] = useState('built-in');
  const [category, setCategory] = useState('all');
  const [query, setQuery] = useState('');
  const [repeat, setRepeat] = useState(false);
  const picker = useRef(null);
  const search = query.trim().toLowerCase();
  const custom = workspace.records.filter(({ kind, name }) => kind === 'template' && name.toLowerCase().includes(search));
  const templates = diagramTemplates.filter((item) => (category === 'all' || item.category === category) &&
    [...item.name, ...item.description, t(...item.name), t(...item.description)]
      .some((value) => value.toLowerCase().includes(search)));
  return <Dialog wide className="diagram-template-dialog" title={t('从模板开始', 'Start from a template')} dismiss={close}
    description={occupied ? t('选一张模板插在当前图的下方。开启连续放置后，可在画布上点选落点。',
      'Choose a template to insert below the current drawing. Turn on repeat placement to pick locations on the canvas.') :
      t('选一张图开始。节点、文字和连线都可以编辑。', 'Choose a diagram to start. Nodes, labels and connections are editable.')}>
    <div className="diagram-template-tools">
      <Segmented value={tab} onChange={setTab} label={t('模板库来源', 'Template sources')} items={[
        { id: 'built-in', label: t('内置模板', 'Built-in templates') }, { id: 'mine', label: t('我的模板', 'My templates') },
      ]} />
      {saveSelection && <Button icon={Plus} onClick={saveSelection}>{t('将所选存为模板', 'Save selection as template')}</Button>}
      <Button icon={Plus} onClick={saveCurrent} disabled={!saveCurrent}>{t('将当前页存为模板', 'Save current page as a template')}</Button>
      {placeCopied && <Button icon={ClipboardPaste} onClick={placeCopied}>{t('放置复制的图块', 'Place copied block')}</Button>}
      <Button icon={FolderOpen} onClick={() => picker.current?.click()}>{t('导入模板', 'Import template')}</Button>
    </div>
    <input ref={picker} type="file" className="sr-only" tabIndex={-1} aria-label={t('选择模板文件', 'Choose a template file')}
      accept=".strata-template,.strata-diagram,.strata-library" onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        if (file) { void workspace.importPortable(file, true); setTab('mine'); }
        event.currentTarget.value = '';
      }} />
    <div className="diagram-template-filters">
      <label className="diagram-search"><Search size={17} aria-hidden="true" />
        <input type="search" value={query} onChange={(event) => setQuery(event.target.value)}
          aria-label={t('搜索模板', 'Search templates')} placeholder={t('搜索模板', 'Search templates')} />
      </label>
      <label className="diagram-check"><input type="checkbox" checked={repeat} onChange={(event) => setRepeat(event.target.checked)} />
        {t('在画布上连续放置', 'Place repeatedly on canvas')}</label>
    </div>
    {tab === 'built-in' && <div className="diagram-categories diagram-template-categories" role="group" aria-label={t('模板分类', 'Template categories')}>
      {[['all', '全部', 'All'], ...templateCategories].map(([id, zh, en]) => <button key={id} type="button"
        aria-pressed={id === category} onClick={() => setCategory(id)}>{t(zh, en)}</button>)}
    </div>}
    {tab === 'built-in' ? templates.length ? <div className="diagram-template-grid">{templates.map((template) => <div className="diagram-template-tile" key={template.id}>
      <BuiltInTemplateCard template={template} select={() => insert(template, repeat)} />
      <IconButton icon={ArrowDownToLine} label={t('下载 ', 'Download ') + t(...template.name)} onClick={() => {
        const name = t(...template.name);
        workspace.download('template', [{ kind: 'template', name, objects: buildTemplate(template, language), settings: {} }], new Map(), name).catch(onError);
      }} /></div>)}</div> : <p className="muted">{t('没有符合条件的模板。', 'No matching templates.')}</p> :
    <div className="diagram-saved-templates">
      {custom.length ? custom.map((item) => {
        const saved = new Date(item.updated);
        const savedAt = saved.toLocaleString(language === 'zh' ? 'zh-CN' : 'en-US');
        return <div key={item.id}><Button icon={LayoutTemplate} onClick={() => insertSaved(item.id, repeat)} aria-label={item.name}
          aria-description={t('保存时间 ', 'Saved ') + savedAt}><span className="diagram-template-name">
          <strong>{item.name}</strong><time dateTime={saved.toISOString()}>{savedAt}</time></span></Button>
          <IconButton icon={ArrowDownToLine} label={t('下载 ', 'Download ') + item.name} onClick={() => workspace.downloadEntry(item)} />
          <IconButton icon={Trash2} label={t('删除 ', 'Delete ') + item.name} onClick={() => workspace.removeEntry(item)} /></div>;
      }) : <p className="muted">{search ? t('没有符合条件的模板。', 'No matching templates.') :
        t('可保存所选图块、当前页或导入模板。', 'Save a selected block or page, or import a template.')}</p>}
    </div>}
  </Dialog>;
}

const palette = [
  ['#233d35', '#e7f4ed', '墨绿', 'Forest'], ['#202938', '#e9edf2', '墨黑', 'Ink'], ['#ffffff', '#ffffff', '白', 'White'],
  ['#64748b', '#f0f4f8', '灰蓝', 'Slate'], ['#1f5aa6', '#eaf1ff', '蓝', 'Blue'], ['#17748b', '#e2f6fa', '海蓝', 'Cyan'],
  ['#177269', '#def4f0', '青绿', 'Teal'], ['#167744', '#e8f7e6', '绿', 'Green'], ['#8a5b17', '#fff4d0', '金', 'Gold'],
  ['#a54714', '#ffefe4', '橙', 'Orange'], ['#aa3547', '#fde9ee', '红', 'Red'], ['#a22d70', '#fbeafb', '玫红', 'Magenta'],
  ['#6445ab', '#f1eaff', '紫', 'Violet'], ['#3443a5', '#e9edff', '靛蓝', 'Indigo'], ['#79523d', '#f5ece5', '棕', 'Brown'],
  ['#152b4e', '#e3edf9', '深蓝', 'Navy'],
  ['#000000', '#dfe3e7', '黑色', 'Black'], ['#e53935', '#ffe4e1', '正红', 'Bright red'], ['#f57c00', '#fff1d9', '亮橙', 'Bright orange'],
  ['#ffce32', '#fff8cb', '黄色', 'Yellow'], ['#4caf28', '#e8f8d9', '草绿', 'Grass green'], ['#00a65a', '#dcf8e9', '鲜绿', 'Bright green'],
  ['#00acc1', '#ddf8fb', '青色', 'Turquoise'], ['#00b8d9', '#e4faff', '亮青', 'Bright cyan'], ['#2188ff', '#e1eeff', '天蓝', 'Sky blue'],
  ['#1554f8', '#e9eeff', '正蓝', 'Royal blue'], ['#854bdf', '#f3e8ff', '亮紫', 'Bright purple'], ['#eb5594', '#ffe7f2', '粉色', 'Pink'],
];

export function Palette({ settings, advance, fillable, textable, textOnly }) {
  const { t } = useLanguage();
  const [tab, setTab] = useState('color');
  const canUseTab = (tab !== 'fill' || fillable) && (tab !== 'textColor' || textable);
  const key = textOnly ? 'textColor' : canUseTab ? tab : 'color';
  const fill = key === 'fill';
  const value = settings[key] ?? settings.color;
  const controls = [{ id: 'color', label: t('描边', 'Stroke') }];
  if (fillable) controls.push({ id: 'fill', label: t('填充', 'Fill') });
  if (textable) controls.push({ id: 'textColor', label: t('文字', 'Text color') });
  return <div className="diagram-palette">
    {!textOnly && controls.length > 1 ? <Segmented value={key} onChange={setTab} label={t('颜色用途', 'Color target')} items={controls} /> :
      <p className="diagram-field-title">{textOnly ? t('文字颜色', 'Text color') : t('颜色', 'Color')}</p>}
    <div className="diagram-swatches" role="group" aria-label={fill ? t('填充色板', 'Fill palette') : key === 'textColor' ? t('文字色板', 'Text palette') : t('描边色板', 'Stroke palette')}>
      {fill && <button className="diagram-swatch clear-swatch" type="button" aria-label={t('透明', 'Transparent')} title={t('透明', 'Transparent')}
        aria-pressed={value === 'none'} onClick={() => advance(key, 'none')} />}
      {palette.map(([ink, tint, zh, en]) => {
        const color = fill ? tint : ink;
        return <button key={ink} type="button" className="diagram-swatch" style={{ '--swatch': color }} aria-label={t(zh, en)}
          title={`${t(zh, en)} · ${color}`} aria-pressed={value?.toLowerCase() === color} onClick={() => advance(key, color)} />;
      })}
    </div>
    <label className="diagram-custom-color"><input type="color" aria-label={fill ? t('自定义填充色', 'Custom fill color') : key === 'textColor' ? t('自定义文字色', 'Custom text color') : t('自定义描边色', 'Custom stroke color')}
      value={value === 'none' || !value ? '#ffffff' : value} onChange={(event) => advance(key, event.target.value)} />
      <span>{t('自定义颜色', 'Custom color')}</span><code>{value === 'none' ? t('透明', 'Transparent') : value?.toUpperCase()}</code></label>
  </div>;
}

export function TextEmphasis({ settings, advance }) {
  const { t } = useLanguage();
  return <div className="diagram-text-emphasis" role="group" aria-label={t('文字样式', 'Text emphasis')}>
    {[['bold', Bold, '加粗', 'Bold'], ['italic', Italic, '斜体', 'Italic'], ['underline', Underline, '下划线', 'Underline']].map(([key, Icon, zh, en]) =>
      <Button key={key} icon={Icon} aria-pressed={Boolean(settings[key])} className={settings[key] ? 'active-tool' : ''}
        onClick={() => advance(key, !settings[key])}>{t(zh, en)}</Button>)}
  </div>;
}

export function StrokePicker({ value, select, selection }) {
  const { t } = useLanguage();
  const details = useRef(null);
  const summary = useRef(null);
  const [, zh, en] = strokeStyles.find(([id]) => id === value) ?? strokeStyles[0];
  const name = selection ? t('所选描边线型', 'Selected stroke pattern') : t('绘制线型', 'Drawing line pattern');
  function close() {
    details.current.open = false;
    summary.current.focus({ preventScroll: true });
  }
  return <details className="diagram-stroke-picker" ref={details} onBlur={(event) => {
    if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
  }} onKeyDown={(event) => {
    if (event.key !== 'Escape' || !details.current.open) return;
    event.stopPropagation();
    close();
  }}>
    <summary className="button" ref={summary} aria-label={name} aria-description={t(zh, en)} title={name + ' · ' + t(zh, en)}>
      <svg viewBox="0 0 30 14" width="26" height="14" aria-hidden="true">{(value === 'double' ? [4, 10] : [7]).map((y) =>
        <path key={y} d={`M 2 ${y} H 28`} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeDasharray={dashPattern(value, 1.6)?.join(' ')} />)}</svg>
      <span>{name}<span className="diagram-stroke-value" aria-hidden="true"> · {t(zh, en)}</span></span>
      <ChevronDown size={12} />
    </summary>
    <div className="diagram-stroke-menu"><LinePatterns labeled value={value} advance={(_, next) => { select(next); close(); }} /></div>
  </details>;
}

function LinePatterns({ value, advance, labeled = false }) {
  const { t } = useLanguage();
  return <div><p className="diagram-field-title">{t('线型', 'Line pattern')}</p>
    <div className="diagram-line-patterns" role="group" aria-label={t('线型', 'Line pattern')}>
      {strokeStyles.map(([id, zh, en]) => <button key={id} type="button" aria-label={t(zh, en)} title={t(zh, en)}
        aria-pressed={value === id} onClick={() => advance('strokeStyle', id)}>
        <svg viewBox="0 0 34 16" aria-hidden="true">{(id === 'double' ? [5, 11] : [8]).map((y) =>
          <path key={y} d={`M 3 ${y} H 31`} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeDasharray={dashPattern(id, 1.7)?.join(' ')} />)}</svg>
        {labeled && <span>{t(zh, en)}</span>}
      </button>)}
    </div>
  </div>;
}

const alignmentActions = [
  ['left', '左对齐', 'Align left'], ['top', '顶端对齐', 'Align top'],
  ['center', '水平居中', 'Center horizontally'], ['middle', '垂直居中', 'Center vertically'],
  ['right', '右对齐', 'Align right'], ['bottom', '底端对齐', 'Align bottom'],
];

function SurfaceChoices({ item, advance }) {
  const { t } = useLanguage();
  const surface = item.surface ?? 'flat';
  return <div>
    <p className="diagram-field-title">{t('外观', 'Appearance')}</p>
    <div className="diagram-surface-presets" role="group" aria-label={t('外观预设', 'Appearance presets')}>
      {surfaces.map(([id, zh, en]) => {
        const gradient = surfaceGradient(id, surface === id ? item.fill : undefined);
        const background = gradient ? 'linear-gradient(' + gradient.stops.map(([offset, color]) =>
          color + ' ' + (offset * 100) + '%').join(', ') + ')' : item.fill;
        return <Button key={id} aria-pressed={surface === id} onClick={() => { if (surface !== id) advance('surface', id); }}>
          <span className="diagram-surface-sample" style={{ background, opacity: gradient?.opacity }} aria-hidden="true" />{t(zh, en)}
        </Button>;
      })}
    </div>
  </div>;
}

function SelectionActions({ count, duplicate, remove, arrange, group, ungroup }) {
  const { t } = useLanguage();
  return <>
    <div className="diagram-panel-heading"><h2>{t('排列所选', 'Arrange selection')}</h2></div>
    <div className="diagram-arrange" role="group" aria-label={t('所选对象操作', 'Selected items')}>
      {group && <Button icon={Group} onClick={group}>{t('组合', 'Group')}</Button>}
      {ungroup && <Button icon={Ungroup} onClick={ungroup}>{t('取消组合', 'Ungroup')}</Button>}
      <Button icon={Copy} onClick={duplicate}>{t('复制一份', 'Duplicate')}</Button>
      <Button icon={Trash2} className="text-danger" onClick={remove}>{t('删除所选', 'Delete selection')}</Button>
    </div>
    {count >= 2 && <div className="diagram-layout-tools">
      <div className="diagram-arrange" role="group" aria-label={t('对齐所选', 'Align selected items')}>
        {alignmentActions.map(([id, zh, en]) => <Button key={id} onClick={() => arrange(id)}>{t(zh, en)}</Button>)}
      </div>
      {count >= 3 && <div className="diagram-arrange" role="group" aria-label={t('均匀分布', 'Distribute evenly')}>
        <Button onClick={() => arrange('horizontal')}>{t('横向等距', 'Space horizontally')}</Button>
        <Button onClick={() => arrange('vertical')}>{t('纵向等距', 'Space vertically')}</Button>
      </div>}
    </div>}
  </>;
}

export function Inspector({ objects, selected, units, batchSelected, choose, names, settings, advance, tool, snap, setSnap, align, setAlign,
  label, remove, convert, organize, mobileOpen, saveSymbol, browseTable, downloadAsset, duplicate, arrange, group, ungroup,
  editPageLink, linkedPageUnavailable, chooseLane, refreshWorksheet, worksheetAction }) {
  const { t } = useLanguage();
  const panel = 'diagram-properties' + (mobileOpen ? ' mobile-panel-open' : '');
  const picked = units.flatMap(({ items }) => items);
  const members = picked.filter(canBelongToLane);
  const pools = members.length && !picked.some((item) => item.lanePool) && members.every((item) => layerOf(item) === layerOf(members[0])) ?
    objects.filter((item) => item.lanePool && layerOf(item) === layerOf(members[0])) : [];
  const assignments = new Set(members.map(({ lane }) => laneKey(lane)));
  const laneField = pools.length > 0 && <label className="field diagram-inline-field diagram-lane-field">{t('所属泳道', 'Swimlane')}
    <select value={assignments.size > 1 ? 'mixed' : assignments.values().next().value} onChange={(event) => chooseLane(event.target.value)}>
      {assignments.size > 1 && <option value="mixed" disabled>{t('不同泳道', 'Multiple lanes')}</option>}
      <option value="">{t('无泳道', 'No lane')}</option>
      {pools.map((pool) => <optgroup label={pool.label || t('泳道图', 'Swimlane diagram')} key={pool.id}>
        {pool.lanePool.lanes.map(({ id, name }) => <option key={id} value={laneKey({ pool: pool.id, id })}>{name}</option>)}
      </optgroup>)}
    </select>
  </label>;
  const refreshAction = refreshWorksheet && <Button icon={RefreshCw} ref={worksheetAction} className="diagram-refresh-worksheet"
    onClick={refreshWorksheet}>{t('从工作表更新', 'Update from worksheet')}</Button>;
  if (batchSelected) {
    const count = units.filter(canArrangeUnit).length;
    return <aside className={panel + ' diagram-batch-panel'} aria-label={t('排列所选', 'Arrange selection')}>
      {refreshAction}
      {laneField}
      <SelectionActions count={count} duplicate={duplicate} remove={remove} arrange={arrange} group={group} ungroup={ungroup} />
    </aside>;
  }
  const fillable = selected ? selected.kind === 'shape' : !['text', 'line', 'arrow', 'pen', 'polish'].includes(tool);
  const lineKind = selected?.kind === 'edge' && !selected.dimension || !selected && ['line', 'arrow'].includes(tool);
  const itemName = (item) => {
    if (contourBendPoint(item)) return names.curve;
    return names[item.dimension?.mode === angularMode ? 'angle' : item.dimension ? 'dimension' : item.shape ?? item.kind];
  };
  const textOnly = selected?.kind === 'text' || !selected && tool === 'text';
  const picture = selected?.kind === 'image';
  const [startMarker, endMarker] = edgeMarkers(selected ?? { ...settings, arrow: tool === 'arrow' });
  return <aside className={panel} aria-label={t('样式和布局', 'Style and layout')}>
    <div className="diagram-panel-heading"><h2>{t('样式', 'Style')}</h2><span>{selected ? itemName(selected) : t('新笔画', 'New items')}</span></div>
    {objects.length > 0 && <label className="field">{t('选择图形', 'Select an item')}
      <select value={selected?.id ?? ''} onChange={(event) => choose(Number(event.target.value) || null)}>
        <option value="">{t('点画布上的图形', 'Pick an item on the canvas')}</option>
        {objects.map((item) => <option key={item.id} value={item.id}>{item.label || itemName(item)}</option>)}
      </select></label>}
    {refreshAction}
    {laneField}
    {selected?.lanePool && <Button icon={PanelsTopLeft} className="diagram-edit-lanes" aria-haspopup="dialog" onClick={() => label(selected)}>{t('编辑泳道', 'Edit lanes')}</Button>}
    {canUseSurface(selected) && <SurfaceChoices item={selected} advance={advance} />}
    {canUseFlowLight(selected) && <Button icon={Sparkles} aria-pressed={Boolean(selected.flowLight)}
      className="diagram-flow-control" title={t('让光点沿箭头从起点移动到终点', 'Move light from the start to the arrow tip')}
      onClick={() => advance('flowLight', !selected.flowLight)}>{t('流光箭头', 'Flowing light')}</Button>}
    {!picture && <Palette settings={settings} advance={advance} fillable={fillable} textOnly={textOnly} textable={Boolean(selected && selected.kind !== 'ink')} />}
    {!picture && !textOnly && <>
      <label className="field diagram-inline-field">{t('线宽', 'Stroke width')}<select value={settings.weight} onChange={(event) => advance('weight', Number(event.target.value))}>
        {Array.from(new Set([1, 2, 3, 4, 5, 8, 12, 16, settings.weight])).sort((a, b) => a - b).map((size) =>
          <option key={size} value={size}>{Number(size.toFixed(1))} px</option>)}
      </select></label>
      {selected?.kind !== 'table' && !selected?.lanePool && <LinePatterns value={settings.strokeStyle ?? 'solid'} advance={advance} />}
    </>}
    {(textOnly || selected && ['shape', 'edge', 'table'].includes(selected.kind)) && <TextEmphasis settings={settings} advance={advance} />}
    {lineKind && <div className="diagram-detail-group">
      {[['startMarker', startMarker, t('起点', 'Start marker')], ['endMarker', endMarker, t('终点', 'End marker')]].map(([id, value, name]) =>
        <label className="field diagram-inline-field" key={id}>{name}<select value={value} onChange={(event) => advance(id, event.target.value)}>
          {standardMarkers.map(([marker, zh, en]) => <option key={marker} value={marker}>{t(zh, en)}</option>)}
          <optgroup label={t('数据库关系', 'Database relationships')}>
            {relationshipMarkers.map(([marker, zh, en]) => <option key={marker} value={marker}>{t(zh, en)}</option>)}
          </optgroup>
        </select></label>)}
      {selected && <label className="field diagram-inline-field">{t('走向', 'Connector route')}<select value={selected.avoidShapes ? 'avoid' : selected.waypoints?.length ? 'waypoints' : selected.elbow ?? ''}
        onChange={(event) => advance('elbow', event.target.value || null)}>
        <option value="">{t('直线', 'Straight')}</option><option value="horizontal">{t('横向折线', 'Horizontal elbow')}</option>
        <option value="vertical">{t('纵向折线', 'Vertical elbow')}</option>
        {selected.waypoints?.length > 0 && <option value="waypoints">{t('保留文件中的折点', 'Keep file bends')}</option>}
        <option value="avoid">{t('自动绕开图形', 'Avoid shapes')}</option>
      </select></label>}
    </div>}
    {selected && <div className="diagram-inspector-actions">
      {saveSymbol && <Button icon={Star} onClick={saveSymbol}>{t('加入我的图形', 'Add to My shapes')}</Button>}
      {selected.kind === 'table' && <Button icon={Table2} onClick={() => browseTable(selected)}>{t('选择显示区域', 'Choose worksheet window')}</Button>}
      {selected.asset && <Button icon={ArrowDownToLine} onClick={() => downloadAsset(selected.asset)}>
        {picture ? selected.imageCrop || selected.imageFlip || selected.imageRotation ? t('下载完整图片', 'Download full image') :
          t('下载图片', 'Download image') : t('下载源文件', 'Download source file')}</Button>}
      {selected.kind === 'ink' && <Button icon={Sparkles} onClick={() => convert(selected)}>{t('笔迹转图形', 'Convert stroke')}</Button>}
      {selected.kind === 'shape' && !selected.lanePool && <Button icon={Shapes} onClick={() => convert(selected)}>{t('更改图形', 'Change shape')}</Button>}
      {selected.kind !== 'ink' && !picture && <>
        <label className="field diagram-inline-field">{t('字号', 'Label size')}<select value={selected.lanePool ? Math.min(17, selected.fontSize) : selected.fontSize} onChange={(event) => advance('fontSize', Number(event.target.value))}>
          {Array.from(new Set(selected.lanePool ? [12, 14, 17, Math.min(17, selected.fontSize)] : [14, 18, 22, 28, 36, selected.fontSize])).sort((a, b) => a - b).map((size) => <option key={size} value={size}>{size}</option>)}
        </select></label>
        {!selected.lanePool && !selected.dimension && <Button icon={Type} onClick={() => label(selected)}>{selected.databaseRelation ? t('编辑关系', 'Edit relationship') : t('编辑文字', 'Edit label')}</Button>}
      </>}
      {editPageLink && <Button icon={Link2} onClick={editPageLink} aria-haspopup="dialog">
        {selected.targetPageId ? t('编辑页面链接', 'Edit page link') : t('链接到页面', 'Link to page')}
      </Button>}
      {linkedPageUnavailable && <p className="muted">{t('链接的页面不可用。', 'The linked page is unavailable.')}</p>}
      <Button icon={Trash2} className="text-danger" onClick={remove}>{t('删除所选', 'Delete item')}</Button>
    </div>}
    <div className="diagram-layout-tools">
      <label className="diagram-check"><input type="checkbox" checked={snap} onChange={(event) => setSnap(event.target.checked)} />
        {t('自动吸附连线', 'Snap connectors')}</label>
      <label className="diagram-check" title={t('拖动时按住 Alt 可临时关闭对齐', 'Hold Alt while dragging to temporarily turn off alignment')}><input
        type="checkbox" checked={align} onChange={(event) => setAlign(event.target.checked)} />
        {t('拖动时自动对齐', 'Align while dragging')}</label>
      {objects.filter(({ kind }) => kind === 'shape').length > 1 && <div className="diagram-arrange" role="group" aria-label={t('整理布局', 'Arrange layout')}>
        <Button onClick={() => organize('horizontal')}>{t('横向整理', 'Arrange horizontally')}</Button>
        <Button onClick={() => organize('vertical')}>{t('纵向整理', 'Arrange vertically')}</Button>
      </div>}
    </div>
  </aside>;
}

export function GestureHint({ dismiss, shortcuts }) {
  const { t } = useLanguage();
  return <aside className="diagram-gesture-hint" aria-label={t('画布操作提示', 'Canvas gestures')}>
    <Hand size={18} aria-hidden="true" /><div><strong>{t('移动画布与对象', 'Move the canvas and objects')}</strong>
      <p>{t('双指移动或捏合画布。同按鼠标左右键，可选中图形并拖动。', 'Pan or pinch with two fingers. Hold both mouse buttons to select and drag an object.')}</p>
      <button type="button" onClick={shortcuts}>{t('查看快捷键', 'View shortcuts')}</button>
    </div><IconButton icon={X} label={t('关闭操作提示', 'Dismiss gesture hint')} onClick={dismiss} />
  </aside>;
}

export function ShortcutDialog({ close }) {
  const { t } = useLanguage();
  const rows = [
    [t('图层', 'Layers'), 'Ctrl / ⌘ + Shift + L'], [t('撤销', 'Undo'), 'Ctrl / ⌘ + Z'], [t('重做', 'Redo'), 'Ctrl / ⌘ + Shift + Z'], [t('保存可编辑文件', 'Save editable file'), 'Ctrl / ⌘ + S'],
    [t('选择与移动', 'Select and move'), 'V'], [t('智能画 / 普通笔 / 润色笔', 'Smart draw / plain / polished'), 'A / B / P'],
    [t('钢笔 / 完成开放路径', 'Pen path / finish open path'), 'N / Enter'],
    [t('线段 / 箭头 / 文字', 'Line / arrow / text'), 'L / R / T'], [t('平移画布', 'Pan the canvas'), t('空格 + 拖动 · 双指', 'Space + drag · two fingers')],
    [t('选中并拖动图形', 'Select and drag a shape'), t('同时按住鼠标左右键', 'Hold both mouse buttons')],
    [t('框选多个对象', 'Select several items'), t('选择工具 · 在空白处拖动', 'Select tool · drag from blank space')],
    [t('加选或取消单项', 'Add or remove an item'), t('Shift + 点击', 'Shift + click')],
    [t('选择全部 / 复制一份', 'Select all / duplicate'), 'Ctrl / ⌘ + A / D'],
    [t('组合 / 取消组合', 'Group / ungroup'), 'Ctrl / ⌘ + G / Shift + G'],
    [t('微移所选对象', 'Nudge selection'), '↑ ↓ ← →'], [t('删除 / 取消选择', 'Delete / clear selection'), 'Delete / Esc'],
    [t('在绘图中查找', 'Find in drawing'), 'Ctrl / ⌘ + F'],
    [t('替换绘图文字', 'Replace drawing text'), 'Ctrl + H / ⌘ + Shift + H'],
    [t('复制 / 粘贴图块', 'Copy / paste block'), 'Ctrl / ⌘ + C / V'],
    [t('复制 / 应用样式', 'Copy / apply style'), 'Alt + C / V'],
    [t('复制 / 应用文字样式', 'Copy / apply text style'), 'Ctrl / ⌘ + Alt + C / V'],
    [t('进入图形库 / 放置图形', 'Find / place a shape'), 'F / Enter'],
  ];
  return <Dialog title={t('绘图快捷键', 'Drawing shortcuts')} dismiss={close}>
    <dl className="shortcuts diagram-shortcuts">{rows.map(([name, keys]) => <div key={name}><dt>{name}</dt><dd><kbd>{keys}</kbd></dd></div>)}</dl>
    <div className="dialog-actions"><Button icon={CircleHelp} onClick={close}>{t('知道了', 'Done')}</Button></div>
  </Dialog>;
}
