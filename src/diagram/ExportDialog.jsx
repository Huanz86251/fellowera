import { useId, useMemo, useState } from 'react';
import { ClipboardCopy } from 'lucide-react';
import { canCopyPng } from '../shared/io.js';
import { normalizeDecimal, normalizeDigits } from '../shared/locale-number.js';
import { useLanguage } from '../shared/locale.jsx';
import { siteBrand } from '../shared/site-name.js';
import { Button, Dialog, WaitProgress, useFocusRequest } from '../shared/ui.jsx';
import { maxFigureWidthMm, maxImageSide, pdfDimensions, pngDimensions } from './figure-size.js';
import { figureDelivery, figureScene } from './scene.js';
import { graphmlSelection } from './graphml-format.js';
import { excalidrawApproximates } from './excalidraw-style.js';
import { defaultDiagramLayers, visibleDiagramObjects } from './layers.js';
import { foldedMindMap } from './mind-map.js';
import { diagramPageArchiveFormats } from './page-export-formats.js';

const editableFormats = [
  ['pptx', 'PowerPoint (PPTX)', '幻灯片中的图形可编辑', 'Editable shapes on a slide'],
  ['strata-diagram', siteBrand],
  ['drawio', 'draw.io', '在 diagrams.net 中继续编辑', 'Reopen and edit in diagrams.net'],
  ['excalidraw', 'Excalidraw', '在 Excalidraw 中继续编辑', 'Reopen and edit in Excalidraw'],
  ['graphml', 'GraphML', '在 yEd 等图编辑器中继续编辑', 'Reopen and edit in yEd and graph editors'],
  ['dxf', 'DXF', '在 CAD 中继续编辑', 'Reopen and edit in CAD'],
];
const outlineFormat = ['opml', 'OPML', '在大纲工具中继续编辑主题和备注', 'Edit topics and notes in an outliner'];
const imageFormats = [
  ['png', 'PNG', '适合插入文档和幻灯片', 'Insert into documents and slides'],
  ['svg', 'SVG', '可缩放的矢量图', 'Scalable vector graphic'],
  ['pdf', 'PDF', '适合论文和印刷的矢量图', 'Vector figure for papers and print'],
];

function widthNumber(text) {
  return /^(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/iu.test(text) ? Number(text) : NaN;
}

const branded = (text) => text.replaceAll('Strata', siteBrand);

function FormatChoice({ format, setFormat, busy, hasTopics, figuresOnly }) {
  const { t } = useLanguage();
  const figures = [t('插图和印刷', 'Figures and print'), imageFormats];
  const groups = figuresOnly ? [figures] : [
    [t('继续编辑', 'Keep editing'), hasTopics ? [...editableFormats, outlineFormat] : editableFormats], figures,
  ];
  return <div className="diagram-format-groups">{groups.map(([title, formats]) => <div key={title} role="group" aria-label={title}><h3>{title}</h3>
    {formats.map(([id, name, zh, en]) => <button key={id} type="button" className="diagram-format-option" aria-label={name}
      aria-pressed={format === id} disabled={busy} onClick={() => setFormat(id)}><strong>{name}</strong><span>{id === 'strata-diagram' ?
        t('在绘图工作台中继续编辑', 'Continue editing in Diagram Studio') : t(zh, en)}</span></button>)}
  </div>)}</div>;
}

export function ExportDialog({ title, objects, layers, dimensionScale, panels, initialScope, fontRevision, backgroundScene, backgrounds, pages, activePageId, close, save, busy, progress, error, clearError }) {
  const { t, formatNumber, locale } = useLanguage();
  const imageSizeStatus = useId();
  const printSizeStatus = useId();
  const [downloadButton, focusDownload] = useFocusRequest();
  const [format, setFormat] = useState(initialScope ? 'svg' : 'pptx');
  const [chosenScope, setScope] = useState(initialScope ?? 'drawing');
  const [panelLabels, setPanelLabels] = useState(true);
  const [pageScope, setPageScope] = useState(null);
  const [pdfUsesSelectedArea, setPdfUsesSelectedArea] = useState(false);
  const [paperWidth, setPaperWidth] = useState('180');
  const [customMm, setCustomMm] = useState('180');
  const [imageSize, setImageSize] = useState('slide');
  const [widthPx, setWidthPx] = useState('1920');
  const [slideSize, setSlideSize] = useState('wide');
  const [transparent, setBackground] = useState(false);
  const [filename, setFilename] = useState(null);
  const [includeHidden, setIncludeHidden] = useState(false);
  const [expandBranches, setExpandBranches] = useState(false);
  const [dxfVersion, setDxfVersion] = useState('r2000');
  const png = format === 'png';
  const pdf = format === 'pdf';
  const customPixels = png && imageSize === 'pixels';
  const opml = format === 'opml';
  const editable = opml || editableFormats.some(([id]) => id === format);
  const project = format === 'strata-diagram';
  const excalidraw = format === 'excalidraw';
  const multiple = pages?.length > 1;
  const supportsArchive = diagramPageArchiveFormats.includes(format);
  const choosePages = multiple && !initialScope && (supportsArchive || ['pptx', 'pdf', 'drawio'].includes(format));
  const exportPageScope = format === 'pdf' && pdfUsesSelectedArea ? 'current' : pageScope ?? (supportsArchive ? 'current' : 'all');
  const allPages = choosePages && exportPageScope === 'all';
  const archivePages = allPages && supportsArchive;
  const current = pages?.find(({ id }) => id === activePageId);
  const scope = editable || allPages ? 'drawing' : chosenScope;
  const area = initialScope && panels.find(({ id }) => String(id) === scope);
  const suffix = area ? area.label || area.name : multiple && !allPages && !project ? current?.name : '';
  const name = filename ?? (suffix ? title + ' - ' + suffix : title);
  const cropped = scope !== 'drawing';
  const width = png ? imageSize : paperWidth;
  const customWidth = !editable && width === 'custom';
  const printWidth = customWidth ? widthNumber(normalizeDecimal(customMm, locale)) :
    width === '85' || width === '180' ? Number(width) : undefined;
  const pixelWidth = widthNumber(normalizeDigits(widthPx).trim());
  const pixelWidthFits = !customPixels || (Number.isInteger(pixelWidth) && pixelWidth >= 1 && pixelWidth <= maxImageSide);
  const visible = useMemo(() => visibleDiagramObjects(objects, layers), [objects, layers]);
  const hasTopics = visible.some(({ kind, topic }) => kind === 'shape' && topic);
  const drawio = format === 'drawio';
  const dxf = format === 'dxf';
  const boards = pages && (project || allPages) ? pages : null;
  const deliveryObjects = (items, layerList, source = false) => project ? items :
    visibleDiagramObjects(items, layerList, { includeHidden: (drawio || dxf) && includeHidden && !source, expandBranches: drawio && expandBranches });
  const contents = boards ? boards.flatMap((page) => deliveryObjects(page.objects, page.layers)) :
    [...backgrounds.flatMap((page) => deliveryObjects(page.objects, page.layers, true)), ...deliveryObjects(objects, layers)];
  const hasFolded = (boards ?? [...backgrounds, { objects }]).some((page) => foldedMindMap(page.objects).hidden.size > 0);
  const hasHidden = boards ? boards.some((page) => (page.layers ?? defaultDiagramLayers).some(({ hidden }) => hidden)) :
    layers.some(({ hidden }) => hidden);
  const options = { title: name.trim() || title, automaticFilenameSuffix: filename === null ? suffix : undefined,
    format, slideSize, imageSize, widthMm: printWidth, widthPx: pixelWidth, allPages, archivePages,
    pageId: current?.id, pageName: current?.name, transparent, includeHidden, expandBranches, layers, panels: !editable || excalidraw ? panels : undefined, scope, panelLabels,
    defaultLayerName: t('绘图', 'Drawing'), dxfVersion };
  const preflight = (png || pdf) && !allPages;
  const bounds = useMemo(() => preflight && (visible.length || backgroundScene.length) ?
    figureDelivery([...backgroundScene, ...figureScene(visible, undefined, layers, dimensionScale)], { panels, scope, panelLabels: false }).box : null,
    [preflight, visible, layers, dimensionScale, panels, scope, fontRevision, backgroundScene]);
  const dimensions = png && bounds ? pngDimensions(bounds, options) : null;
  const pdfSize = pdf && bounds ? pdfDimensions(bounds, printWidth) : null;
  const sizeFits = pixelWidthFits && (!dimensions || dimensions.fits);
  const graph = format === 'graphml' ? graphmlSelection(visible) : null;
  const hasContent = archivePages || (dxf ? contents.some(({ kind }) => kind !== 'image') : opml ? hasTopics : graph ? graph.nodes.length > 0 : contents.length > 0 || allPages || project && Boolean(pages) || excalidraw && panels.length > 0);
  const printFits = !customWidth || (Number.isFinite(printWidth) && printWidth >= 1 && printWidth <= maxFigureWidthMm);
  const invalidPrintSize = !printFits || Boolean(pdfSize && !pdfSize.fits);
  const printLimit = pdfSize ? Math.floor(pdfSize.maxWidthMm * 100) / 100 : maxFigureWidthMm;
  const showPrintRange = customWidth && printLimit >= 1;
  const valid = hasContent && sizeFits && !invalidPrintSize;
  const tables = contents.some(({ kind }) => kind === 'table');
  const pictures = contents.some(({ kind }) => kind === 'image');
  const approximate = excalidraw && contents.some((item) => item.kind !== 'table' && excalidrawApproximates(item));
  const paperSizes = <>
    <option value="85">{png ? t('85 mm · 300 DPI 单栏', '85 mm · 300 DPI single column') : t('85 mm · 单栏', '85 mm · Single column')}</option>
    <option value="180">{png ? t('180 mm · 300 DPI 双栏', '180 mm · 300 DPI double column') : t('180 mm · 双栏', '180 mm · Double column')}</option>
    <option value="custom">{png ? t('自定义印刷宽度 · 300 DPI', 'Custom print width · 300 DPI') : t('自定义印刷宽度', 'Custom print width')}</option>
  </>;
  function submit(event) {
    event.preventDefault();
    if (!busy && valid) void saveFromControl(event.nativeEvent.submitter);
  }
  async function saveFromControl(trigger, copy = false) {
    const ownerDocument = trigger?.ownerDocument;
    const hadFocus = trigger && ownerDocument.activeElement === trigger;
    const outcome = await save(options, copy);
    if ((outcome === 'download-failed' || outcome === 'download-fallback') &&
      hadFocus && trigger.isConnected && ownerDocument.hasFocus() &&
      ownerDocument.activeElement === ownerDocument.body) focusDownload();
  }
  return <Dialog title={t('导出绘图', 'Export drawing')} dismiss={close}>
    <form onSubmit={submit}>
      <FormatChoice format={format} hasTopics={hasTopics} figuresOnly={Boolean(initialScope)}
        setFormat={(value) => { setFormat(value); clearError(); }} busy={busy} />
      {choosePages && <label className="field">{t('导出页面', 'Pages to export')}
        <select value={exportPageScope} disabled={busy} onChange={(event) => {
          setPageScope(event.target.value);
          setPdfUsesSelectedArea(false);
          clearError();
        }}>
          <option value="all">{t('全部页面', 'All pages')}{supportsArchive && ' · ZIP'} ({formatNumber(pages.length)})</option>
          <option value="current">{t('当前页', 'Current page')} · {current?.name}</option>
        </select>
      </label>}
      {archivePages && <p className="diagram-format-note">
        {t('ZIP 中每页保存为一个文件。', 'The ZIP contains one file per page.')}
      </p>}
      {format === 'pptx' && <p className="diagram-format-note">
        {t('在 PowerPoint 打开后，可复制图形或用「重用幻灯片」。在 Google 幻灯片可用「文件 → 导入幻灯片」。',
          'Open in PowerPoint to copy the objects or reuse the slide. In Google Slides, use File → Import slides.')}
      </p>}
      {format === 'pptx' && contents.some((item) => item.groupIds?.length > 1) && <p className="diagram-format-note">
        {branded(t('PowerPoint 可能把嵌套组合显示为一层。draw.io 和 Strata 文件可保留组合层级。',
          'PowerPoint may show nested groups as one group. draw.io and Strata files preserve the group levels.'))}
      </p>}
      {format === 'pptx' && contents.some((item) => item.avoidShapes || item.waypoints?.length) && <p className="diagram-format-note">
        {branded(t('带导入折点或自动绕行的连线保留为可编辑路径。Strata 文件保存走向和吸附关系。',
          'Routed bends stay editable as paths. The Strata file preserves automatic routing, imported bends and snap attachments.'))}
      </p>}
      {tables && !graph && !excalidraw && format !== 'strata-diagram' && <p className="diagram-format-note">{branded(t('此格式导出画布当前显示的工作表区域。可编辑的 Strata 文件包含完整工作簿。',
        'This format exports the worksheet windows on the canvas. The editable Strata file includes the complete workbook.'))}</p>}
      {format === 'drawio' && <p className="diagram-format-note">{t('图形、文字和连接关系可继续编辑。带端头的双线导出为单线，双箭镞显示为双空心箭头。',
        'Shapes, labels and connections remain editable. Double connectors with markers export as single shafts. Double chevrons use paired hollow arrowheads.')}</p>}
      {excalidraw && (!archivePages || approximate) && <p className="diagram-format-note">
        {!archivePages && t('将当前页的可见内容导出为可编辑的 Excalidraw 画布。', 'Exports the visible content of the current page as an editable Excalidraw canvas.')}
        {approximate ?
          ' ' + t('部分特殊图形和样式会简化。', 'Some specialized shapes and styles are simplified.') : ''}
      </p>}
      {excalidraw && tables && <p className="diagram-format-note">{branded(t(
        'Excalidraw 会保留图形上的工作表名称，并省略单元格值。选择 PowerPoint 或 draw.io 可保留可见单元格。选择 Strata（.strata-diagram）可保留完整工作簿。',
        'Excalidraw keeps worksheet names on shapes and omits cell values. Choose PowerPoint or draw.io for the visible cells. Choose Strata (.strata-diagram) to keep the complete workbook.',
      ))}</p>}
      {graph && !archivePages && <p className="diagram-format-note">{t('导出当前页的可见图形、文字以及两端均附着的连线。接收方可编辑节点、分组和折点。',
        'Exports visible shapes, text and connectors with two attached ends on the current page. Nodes, groups and bends stay editable.')}
        {graph.omitted > 0 || backgrounds.length > 0 ? ' ' + t('图片、表格、笔迹、底图和游离线段可用其他格式保留。',
          'Other formats retain pictures, tables, ink, backgrounds and free lines.') : ''}</p>}
      {dxf && <>
        {(!archivePages || pictures) && <p className="diagram-format-note">{!archivePages && (dimensionScale?.unit && dimensionScale.unit !== 'px'
          ? t('以 ' + dimensionScale.unit + ' 导出当前页。图层、图形、文字和线性尺寸可以在 CAD 中编辑。',
            'Exports the current page in ' + dimensionScale.unit + '. Edit layers, geometry, text and linear dimensions in CAD.')
          : t('以无单位坐标导出当前页。图层、图形、文字和线性尺寸可以在 CAD 中编辑。',
            'Exports the current page in unitless coordinates. Edit layers, geometry, text and linear dimensions in CAD.'))}
          {pictures && ' ' + branded(t('图片可随 Strata 项目或 SVG 一同交付。', 'Use Strata or SVG to include pictures.'))}
        </p>}
        <label className="field">{t('CAD 版本', 'CAD version')}
          <select value={dxfVersion} disabled={busy} onChange={(event) => { setDxfVersion(event.target.value); clearError(); }}>
            <option value="r2000">{t('DXF 2000 · 广泛兼容', 'DXF 2000 · Broad compatibility')}</option>
            <option value="r2010">{t('DXF 2010 · UTF-8 文字和原色', 'DXF 2010 · UTF-8 text and exact colors')}</option>
          </select>
        </label>
      </>}
      {hasHidden && (drawio || dxf) && <label className="diagram-check">
        <input type="checkbox" checked={includeHidden} onChange={(event) => setIncludeHidden(event.target.checked)} disabled={busy} />
        {t('包含隐藏图层，接收者可重新显示', 'Include hidden layers the recipient can reveal')}</label>}
      {hasFolded && drawio && <label className="diagram-check">
        <input type="checkbox" checked={expandBranches} onChange={(event) => setExpandBranches(event.target.checked)} disabled={busy} />
        {t('展开并导出折叠的分支', 'Expand and include folded branches')}</label>}
      {hasHidden && project && <p className="diagram-format-note">
        {t('可编辑项目包含所有图层及其显隐状态。', 'The editable project includes every layer and its visibility setting.')}
      </p>}
      {hasFolded && project && <p className="diagram-format-note">
        {t('可编辑项目保存所有主题及分支的折叠状态。', 'The editable project keeps every topic and its folded state.')}</p>}
      {opml && <p className="diagram-format-note">{t('导出当前页可见图层中的主题和备注，也包含折叠分支。',
        'Exports topics and notes on the current page’s visible layers, including folded branches.')}</p>}
      {(hasHidden || hasFolded) && !project && !drawio && !opml && !dxf && <p className="diagram-format-note">
        {t('按画布当前可见内容导出。', 'Exports the content currently visible on the canvas.')}
      </p>}
      {project && multiple && <p className="diagram-format-note">
        {t('可编辑文件保存所有页面及其附件。', 'The editable file keeps all pages and attachments.')}
      </p>}
      {!hasContent && <p className="muted" role="status">
        {dxf ? t('需要可导出的图形、连线或文字。', 'DXF needs a shape, line, or text to export.') :
          graph ? t('画布上需要至少一个可见图形或文字框。', 'GraphML needs at least one visible shape or text box.') :
          t('此格式需要有可见内容。请先显示一个有图形的图层。', 'Show a layer with drawing content to export this format.')}
      </p>}
      {format === 'pptx' && <label className="field">{t('幻灯片尺寸', 'Slide size')}
        <select value={slideSize} disabled={busy} onChange={(event) => setSlideSize(event.target.value)}>
          <option value="wide">{t('宽屏 16:9', 'Widescreen 16:9')}</option>
          <option value="drawing">{allPages ? t('跟随首个有内容的页面', 'Match first page with content') : t('跟随图稿比例', 'Fit drawing proportions')}</option>
        </select>
      </label>}
      {!editable && !allPages && panels.length > 0 && <label className="field">{t('导出范围', 'Export area')}
        <select value={scope} disabled={busy} onChange={(event) => {
          setScope(event.target.value);
          setPdfUsesSelectedArea(true);
          clearError();
        }}>
          <option value="drawing">{t('整张绘图', 'Whole drawing')}</option>
          {panels.length > 1 && <option value="combined">{t('按原位置合成分图', 'Combine panels in place')}</option>}
          {panels.map(({ id, label, name }) => <option key={id} value={String(id)}>{label ? label + ' · ' + name : name}</option>)}
        </select>
      </label>}
      {cropped && <label className="diagram-check"><input type="checkbox" checked={panelLabels} disabled={busy}
        onChange={(event) => setPanelLabels(event.target.checked)} />{t('保留分图标号', 'Include panel labels')}</label>}
      {!editable && <label className="field">{png ? t('图片尺寸', 'Image size') : t('导出宽度', 'Figure width')}
        <select value={width} disabled={busy} aria-invalid={!customWidth && invalidPrintSize || undefined}
          aria-describedby={!customWidth && invalidPrintSize ? printSizeStatus : undefined}
          onChange={(event) => (png ? setImageSize : setPaperWidth)(event.target.value)}>
          {png ? <>
            <option value="slide">{t('幻灯片 · 长边 1920 px', 'Slides · 1920 px long edge')}</option>
            <option value="large">{t('超清 · 长边 3840 px', 'High resolution · 3840 px long edge')}</option>
            <option value="native">{t('按图稿尺寸 · 1×', 'Drawing size · 1×')}</option>
            <option value="pixels">{t('自定义像素宽度', 'Custom pixel width')}</option>
            {paperSizes}
          </> : <>{paperSizes}<option value="auto">{t('按图形大小', 'Drawing size')}</option></>}
        </select>
      </label>}
      {customWidth && <label className="field">{t('宽度（mm）', 'Width (mm)')}
        <input type="text" inputMode="decimal" dir="ltr" required value={customMm} disabled={busy}
          aria-invalid={invalidPrintSize || undefined} aria-describedby={invalidPrintSize ? printSizeStatus : undefined}
          onChange={(event) => setCustomMm(event.target.value)} />
      </label>}
      {invalidPrintSize && <p id={printSizeStatus} className="error-text diagram-output-size" role="status">
        {customWidth && !Number.isFinite(printWidth) && <>{t('请输入有效数字。', 'Enter a valid number.')}{' '}</>}
        {showPrintRange ? t('印刷宽度必须为 {min} 至 {max} {unit}。', 'Print width must be between {min} and {max} {unit}.',
          { min: formatNumber(1), max: formatNumber(printLimit), unit: 'mm' }) :
          <>{t('导出宽度', 'Figure width')}{' '}<bdi dir="ltr">≤ {formatNumber(printLimit)} mm</bdi></>}
      </p>}
      {customPixels && <label className="field">{t('宽度（px）', 'Width (px)')}
        <input type="text" inputMode="numeric" dir="ltr" required value={widthPx} disabled={busy}
          aria-invalid={!pixelWidthFits || undefined} aria-describedby={!pixelWidthFits ? imageSizeStatus : undefined}
          onChange={(event) => setWidthPx(event.target.value)} />
      </label>}
      {(!pixelWidthFits || dimensions) && <p id={imageSizeStatus} className="diagram-output-size" aria-live="polite">{!pixelWidthFits ?
        <span className="error-text">{t('请输入 1 到 {max} 之间的整数。', 'Enter a whole number from 1 to {max}.', { max: formatNumber(maxImageSide) })}</span> :
        sizeFits ?
        <><strong>{dimensions.width} × {dimensions.height} px</strong> {cropped ? t('按分图范围裁切', 'Cropped to panel bounds') : t('按图稿边界裁切', 'Cropped to drawing bounds')}</> :
        <span className="error-text">{t('请选择更小的尺寸，或改用 SVG。', 'Choose a smaller image size or use SVG.')}</span>}
      </p>}
      <label className="field">{t('文件名', 'File name')}
        <input maxLength={90} value={name} disabled={busy} onChange={(event) => setFilename(event.target.value)} /></label>
      {busy && <WaitProgress {...progress} label={t('正在生成…', 'Preparing…')} />}
      {!editable && <label className="diagram-check"><input type="checkbox" checked={transparent} onChange={(event) => setBackground(event.target.checked)} disabled={busy} />
        {t('透明背景', 'Transparent background')}</label>}
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="dialog-actions"><Button onClick={close}>{t('关闭', 'Close')}</Button>
        {png && !archivePages && canCopyPng() && <Button icon={ClipboardCopy} onClick={(event) => void saveFromControl(event.currentTarget, true)} disabled={busy || !valid}>
          {t('复制图片', 'Copy image')}
        </Button>}
        <button ref={downloadButton} type="submit" className="button primary" disabled={busy || !valid}>{busy ? t('正在生成…', 'Preparing…') :
          archivePages ? t('下载 ZIP', 'Download ZIP') : format === 'pptx' ? t('下载 PPTX', 'Download PPTX') : dxf ? t('下载 DXF', 'Download DXF') :
            editable ? t('下载可编辑文件', 'Download editable file') : t('下载图像', 'Download figure')}</button></div>
    </form>
  </Dialog>;
}
