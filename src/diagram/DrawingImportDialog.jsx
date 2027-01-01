import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useEffect, useMemo, useState } from 'react';
import { FolderOpen, Image, Plus } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, Dialog, Loader, Segmented, useBlobUrl } from '../shared/ui.jsx';
import { loadDrawioFile } from './drawio-format.js';
import { loadBpmnFile, loadD2, loadDbml, loadDxfFile, loadExcalidrawFile, loadGraphviz, loadMindMapFile, loadOpmlFile, loadPlantUml, loadPostgres, loadSvgFile, loadTldrawFile, loadVisioFile, loadXmindFile } from './external-drawing.js';
import { dbmlMessages } from './dbml-messages.js';
import { describeDatabase } from './database-summary.js';
import { postgresMessages } from './postgres-messages.js';
import { d2Messages, describeD2 } from './d2-messages.js';
import { describeLayoutProgress, layoutEngines } from './layout-progress.js';
import { graphvizMessages } from './graphviz-messages.js';
import { maxDrawingImageBytes } from './media.js';
import { describeDiagramObjectCapacity } from './model.js';
import { OutlinePreview } from './OutlinePreview.jsx';
import { SequencePreview } from './SequencePreview.jsx';
import { describeSequence, plantUmlMessages } from './sequence-messages.js';

const messages = {
  attachments: ['部分连线没有找到原来的连接点，已尽量保留其位置。', 'Some connector attachments could not be restored. Their positions were kept where possible.'],
  appearance: ['部分旋转、透明度或特殊外观已简化。', 'Some rotation, transparency or special styling was simplified.'],
  archive: ['压缩页面无法读取。请在原编辑器里另存为未压缩的 XML。', 'A compressed page could not be read. Export uncompressed XML in the original editor.'],
  backgrounds: ['无法还原部分页面底图。', 'Some page backgrounds could not be restored.'],
  bends: ['有条连线的折点过多。请在原编辑器中简化，再重新导入。', 'A connector has too many waypoints. Simplify the route in the original editor and try again.'],
  bounds: ['绘图范围超出画布。请在原编辑器中缩小图稿或拆分文件。', 'The drawing extends beyond the canvas. Reduce its size or split the file in the original editor.'],
  capacity: ['导入的对象超过单页上限。请减少源文件中的对象数。', 'The import exceeds the object limit for one page. Reduce the number of objects in the source.'],
  cells: ['页面的图形编号有误。请在原编辑器中重新保存。', 'This page has invalid or duplicate object IDs. Save it again in the original editor.'],
  collapsed: ['折叠的分组已展开，可继续编辑内部图形。', 'Collapsed groups were opened so their contents can be edited.'],
  complex: ['文件嵌套过多。请在原编辑器中拆分。', 'The file is nested too deeply or has too many elements. Split it in the original editor.'],
  databaseBindings: ['部分数据库字段对应已失效，保留可编辑的连接线。', 'Some database column mappings could not be restored. Their connectors remain editable.'],
  dtd: ['图稿包含文档类型声明。请重新导出为独立的 .drawio 文件。', 'The drawing contains a document type declaration. Export it again as a standalone .drawio file.'],
  duplicatePage: ['文件中有重复的页面编号。请在原编辑器中重新保存。', 'The file repeats a page ID. Save it again in the original editor.'],
  encoding: ['文字编码无法读取。请以 UTF-8 重新保存。', 'The text encoding could not be read. Save the file again as UTF-8.'],
  endpoints: ['有条连线找不到连接点。请检查原图中的连线。', 'A connector has a missing endpoint. Check its connections in the original drawing.'],
  externalLinks: ['导入保留图稿内的跨页链接。其他类型的链接需在原文件中查看。', 'Links between drawing pages are retained. Other links can be viewed in the original file.'],
  format: ['请选择 diagrams.net 保存的 .drawio 或 XML 图稿。', 'Choose a .drawio or XML drawing saved by diagrams.net.'],
  imageData: ['这张图片找不到可编辑图稿。可作为普通图片插入。', 'This image has no readable drawing data. You can still insert the image.'],
  images: ['外链或无法读取的图片已用占位框显示。', 'Linked or unreadable images are shown as placeholders.'],
  layers: ['部分图形同时属于多个图层，已保留一个图层归属。', 'Some shapes belong to several layers. One layer membership was kept for each.'],
  labels: ['部分文字格式、附加标签或超长文字已简化。', 'Some text formatting, additional labels or long labels were simplified.'],
  masters: ['部分图形找不到原始母版，已保留文件中可读取的内容。', 'Some shapes could not find their masters. The available drawing data was kept.'],
  markers: ['部分箭头已换成相近的样式。', 'Some connector heads use the closest supported style.'],
  pageLinks: ['部分链接找不到对应页面。', 'Some links refer to unavailable pages.'],
  pages: ['页数超过本地项目容量。请拆成多个文件后重试。', 'The drawing has more pages than a local project can hold. Split it into separate files.'],
  parents: ['分组引用有误。请在原编辑器中检查分组。', 'A group has a missing or circular reference. Check the grouping in the original editor.'],
  read: ['无法读取这个图稿。请从原编辑器重新保存。', 'Could not read this drawing. Save it again in the original editor.'],
  shapes: ['部分专用图形以可编辑的矩形代替。', 'Some specialized shapes are represented by editable rectangles.'],
  size: ['文件或解压内容过大。请拆分图稿或缩小内嵌图片。', 'The drawing or its expanded data is too large. Split the file or reduce embedded images.'],
  paths: ['部分复杂曲线或几何细节已简化。', 'Some complex curves or geometric details were simplified.'],
  rotatedText: ['部分旋转标签已转为水平文字，仍可编辑。', 'Some rotated labels were set horizontally and remain editable.'],
  sizes: ['部分尺寸超出画布支持范围，已调整。', 'Some dimensions were adjusted to fit the canvas limits.'],
  xml: ['文件的 XML 有误。请从原编辑器重新保存。', 'The file contains invalid XML. Save it again in the original editor.'],
};

const visioMessages = {
  archive: ['无法读取 Visio 文件中的压缩数据。请用 Visio 重新保存为 .vsdx。', 'The Visio archive could not be read. Save it again as .vsdx in Visio.'],
  dtd: ['图稿包含文档类型声明。请用 Visio 重新保存为 .vsdx。', 'The drawing contains a document type declaration. Save it again as .vsdx in Visio.'],
  format: ['请选择 Visio 保存的 .vsdx 绘图。', 'Choose a .vsdx drawing saved by Visio.'],
  lockedFile: ['这个文件可能已加密或使用旧版 Visio 格式。请先另存为未加密的 .vsdx。', 'This file may use encryption or an older Visio format. Save it as an unencrypted .vsdx drawing first.'],
  part: ['Visio 文件缺少必要的页面或关联数据。请在 Visio 中重新保存。', 'The Visio file is missing a required page or relationship. Save it again in Visio.'],
};

const excalidrawMessages = {
  imageData: ['这张图片缺少可读取的 Excalidraw 画布数据。可作为普通图片插入。', 'This image has no readable Excalidraw scene data. It can be inserted as an image.'],
  sceneJson: ['图稿的 JSON 有误。请在 Excalidraw 中重新保存。', 'This scene contains invalid JSON. Save it again in Excalidraw.'],
  sceneFormat: ['请选择在 Excalidraw 中保存的画布文件。', 'Choose a drawing saved by Excalidraw.'],
  sceneEncoding: ['无法解开图片中的画布数据。可以重新导出图片，或选择原始 .excalidraw 文件。', 'The embedded scene data could not be read. Export the image again or choose the original .excalidraw file.'],
  sceneObjects: ['图稿包含重复的图形编号或无效的位置。请在 Excalidraw 中重新保存。', 'The scene repeats an object ID or contains invalid geometry. Save it again in Excalidraw.'],
  sceneUnsupported: ['网页嵌入等特殊对象已跳过。', 'Some specialized objects, such as web embeds, were skipped.'],
  externalLinks: ['外部或画布内的对象链接可在原图稿中查看。', 'External and same-board object links can be viewed in the original drawing.'],
  sceneFrames: ['画框已作为分图范围保留。可在「分图」中调整。', 'Frames were kept as figure panels. Their regions can be changed in Panels.'],
};

const tldrawMessages = {
  sceneJson: ['图稿的 JSON 有误。请在 tldraw 中重新导出 .tldr 文件。', 'The drawing contains invalid JSON. Export a .tldr file again in tldraw.'],
  sceneFormat: ['请选择 tldraw 导出的 .tldr 图稿。', 'Choose a .tldr drawing exported from tldraw.'],
  tldrawRecords: ['图稿的页面、对象或连线编号有误。请重新导出。', 'A page, shape or binding ID is invalid or duplicated. Export the drawing again.'],
  tldrawGeometry: ['某个图形或笔迹的位置数据有误。请重新导出。', 'A shape or stroke has invalid geometry. Export the drawing again.'],
  sceneUnsupported: ['网页嵌入等特殊对象已跳过。', 'Some specialized objects, such as web embeds, were skipped.'],
  externalLinks: ['图形链接可在原图稿中查看。', 'Shape links can be viewed in the original drawing.'],
  sceneFrames: ['画框已作为分图范围保留。可在「分图」中调整。', 'Frames were kept as figure panels. Adjust their regions in Panels.'],
};

const mindMapMessages = {
  mmFormat: ['请选择 Freeplane 或 FreeMind 保存的 .mm 脑图。', 'Choose an .mm mind map saved by Freeplane or FreeMind.'],
  mmIds: ['主题编号重复，无法确定连线指向。请在原编辑器中重新保存。', 'Topic IDs repeat. Save the map again in the original editor.'],
  mmStyles: ['部分专用样式或手动位置已按主题重新排版。', 'Some special styles or manual positions were adapted to the drawing layout.'],
  mmLinks: ['保留链接的可见文字，网址和文件链接可在原图查看。', 'Link text is kept. Addresses and file links remain available in the original map.'],
  mmResources: ['图片及其他嵌入资源可在原图查看。', 'Images and other embedded resources are available in the original map.'],
  mmConnectorStyle: ['保留交叉连线及其文字，曲线和标签位置已调整。', 'Cross-links and their text are kept with adapted curves and label positions.'],
  mmMissingLinks: ['部分交叉连线的目标主题缺失，无法还原。', 'Some cross-links refer to missing topics.'],
  mmLongLabels: ['较长的主题文字在框中简写，原文附在备注里。', 'Long topic captions are shortened on the canvas. The full text is included in the notes.'],
  mmLongNotes: ['部分备注超过画布支持的长度，完整内容可在原图查看。', 'Some notes exceed the drawing limit. The original map contains their complete text.'],
  mmProtected: ['保留加密主题的位置，可用原始文件解锁内容。', 'Protected topics keep their positions. Use the original file to unlock their contents.'],
  capacity: ['主题和连线超过一张画布的容量。请在原编辑器中拆成多个脑图。', 'The map has too many topics and links for one drawing. Split it in the original editor.'],
  dtd: ['脑图含文档类型声明。请在 Freeplane 或 FreeMind 中重新保存为 .mm。', 'The mind map has a document type declaration. Save it again as .mm in Freeplane or FreeMind.'],
};

const xmindMessages = {
  ...mindMapMessages,
  xmFormat: ['请选择在 Xmind 中保存的 .xmind 文件。', 'Choose an .xmind workbook saved by Xmind.'],
  xmJson: ['脑图的 JSON 内容有误。请在 Xmind 中重新保存。', 'The workbook contains invalid JSON. Save it again in Xmind.'],
  xmTopics: ['主题或主题编号有误。请在 Xmind 中重新保存。', 'A topic is invalid or its ID repeats. Save the workbook again in Xmind.'],
  xmComments: ['审阅意见会保留在原始 Xmind 文件中，不会出现在绘图或导出的文件中。',
    'Review comments stay in the original Xmind file. They are omitted from the drawing and its exports.'],
  xmStructures: ['部分特殊布局、边界、概要或标记已简化。保留可读取的主题和备注。', 'Some layouts, boundaries, summaries or markers were simplified. Readable topics and notes are kept.'],
  mmLinks: ['支持跨页主题跳转。其他链接的地址可在原脑图查看。', 'Links to other sheets lead to the corresponding drawing page. Other link targets stay in the original workbook.'],
  archive: ['无法读取 Xmind 文件中的压缩数据。请在 Xmind 中重新保存。', 'The Xmind archive could not be read. Save it again in Xmind.'],
  dtd: ['脑图含文档类型声明。请在 Xmind 中重新保存 .xmind。', 'The workbook has a document type declaration. Save it again in Xmind.'],
  lockedFile: ['这个工作簿已加密。请从 Xmind 另存为未加密的文件。', 'This workbook is encrypted. Save an unencrypted copy from Xmind.'],
};
const opmlMessages = {
  ...mindMapMessages,
  opmlFormat: ['请选择 OPML 1.0、1.1 或 2.0 的提纲文件。', 'Choose an OPML 1.0, 1.1 or 2.0 outline file.'],
  opmlEmpty: ['这个 OPML 文件没有主题。', 'The OPML file has no topics.'],
  opmlTopic: ['提纲中的主题缺少文字字段或结构有误。请修正后再打开。', 'A topic is missing its text field or has an invalid structure. Correct it and try again.'],
  opmlFormatting: ['主题和备注中的部分格式已转为纯文字。', 'Some topic and note formatting was converted to plain text.'],
  opmlResources: ['内嵌媒体和网页内容请在来源文件中查看。', 'Embedded media and web content can be viewed in the source file.'],
  opmlLinks: ['链接地址已作为文字保存在相应主题的备注里。', 'Link addresses are kept as text in the corresponding topic notes.'],
  opmlStatus: ['部分特殊任务状态请在来源文件中查看。', 'Some task states can be viewed in the source file.'],
  opmlAnnotations: ['批注和断点标记请在来源文件中查看。', 'Comment and breakpoint markers can be viewed in the source file.'],
  opmlFolds: ['折叠状态无法还原，已展开主题供查看。', 'The saved fold state could not be restored. Topics are expanded for review.'],
  opmlSubset: ['这个绘图包含选中的分支和它的下级主题。', 'This drawing contains the selected branch and its descendants.'],
  bounds: ['这个分支超出画布范围。请选择更小的分支。', 'This branch extends beyond the canvas. Choose a smaller branch.'],
  dtd: ['提纲含文档类型声明。请重新导出为独立的 OPML 文件。', 'The outline has a document type declaration. Export it again as a standalone OPML file.'],
};
const svgMessages = {
  format: ['请选择普通 SVG 矢量图。', 'Choose an SVG vector image.'],
  dtd: ['SVG 含文档类型声明。请重新保存为独立 SVG，再导入为可编辑图形。', 'This SVG contains a document type declaration. Save it as standalone SVG to import editable objects.'],
  svgSize: ['可编辑 SVG 导入支持 4 MiB 以内的源文件。可改为插入图片，或先拆分图稿。', 'Editable SVG intake supports source files up to 4 MiB. Insert it as an image or split the artwork.'],
  svgEmpty: ['没有可导入的图形或文字。可以保留原图作为图片。', 'No editable drawing items were found. You can keep the original artwork as an image.'],
  svgComplex: ['展开引用后的内容过多。可以先拆分图稿。', 'The expanded SVG has too many elements. Split the artwork before importing it.'],
  svgCss: ['部分样式规则已跳过，请与原图比较。', 'Some stylesheet rules were skipped. Compare the editable preview with the original.'],
  svgCssSize: ['样式规则过多。可先在原编辑器中简化样式。', 'The SVG has too many stylesheet rules. Simplify them in the source editor.'],
  svgSizes: ['图稿已按比例缩放以适配画布。', 'The artwork was scaled proportionally to fit the canvas.'],
  svgPaint: ['渐变、半透明填充或填充规则已近似处理。', 'Gradients, translucent paint or fill rules were approximated.'],
  svgStroke: ['部分线宽、虚线间隔或缩放效果已换成画布样式。', 'Some widths, dash intervals or stroke scaling use the closest drawing style.'],
  svgEffects: ['部分剪裁、遮罩、透明度或滤镜效果请查看原图。', 'Use the original preview to check some clipping, masking, transparency or filter effects.'],
  svgReferences: ['未能还原部分引用或外部链接。', 'Some references or external links were left out.'],
  svgImages: ['外链图片或特殊变换的图片未转入可编辑稿。', 'Linked pictures or pictures with specialized transforms were left out.'],
  svgObjects: ['部分特殊内容已跳过，例如动画或内嵌网页。', 'Some specialized content, such as animation or embedded web content, was skipped.'],
  svgGeometry: ['部分图形的坐标或变换无法读取。', 'Some geometry or transforms could not be read.'],
  svgPath: ['有路径的指令无法读取，已跳过该路径。', 'A path with invalid commands was skipped.'],
  svgPathSize: ['部分曲线路径过于复杂。原图仍可作为图片使用。', 'Some paths are too complex to edit here. The original can still be used as an image.'],
  svgText: ['部分文字位置、字体或排版已简化，文字仍可编辑。', 'Some text positions, fonts or typography were simplified. The text remains editable.'],
  svgTextSpacing: ['导入时折叠了 SVG 中标记为保留的部分空白。', 'Some whitespace marked for preservation in the SVG was collapsed.'],
  svgCurveMarkers: ['曲线保持可编辑，部分曲线箭头请查看原图。', 'Curved paths remain editable. Some arrowheads on curves are available in the original preview.'],
};
const bpmnMessages = {
  bpmnType: ['请选择 BPMN 2.0 图稿。', 'Choose a BPMN 2.0 drawing.'],
  bpmnViews: ['这个文件缺少画布布局。请从原编辑器保存含图形位置的 BPMN 文件。', 'The file needs a diagram layout. Save the BPMN file with its drawing positions in the original editor.'],
  bpmnIdentity: ['有重复或冲突的图形编号。请在原编辑器中检查。', 'Some drawing IDs repeat or conflict. Check the file in its original editor.'],
  bpmnBounds: ['有图形或连线的位置无法读取。请检查原图。', 'A shape or connector has invalid drawing coordinates. Check the original drawing.'],
  bpmnFlow: ['部分连线找不到画布上的端点，已跳过。', 'Some connectors refer to endpoints outside the visible diagram and were skipped.'],
  bpmnBends: ['有条连线的折点过多。请简化连线后重新导入。', 'A connector has too many waypoints. Simplify it and try again.'],
  bpmnCapacity: ['图稿较大。请在原编辑器中分成几个 BPMN 文件。', 'The drawing is large. Split it into smaller BPMN files in the original editor.'],
  bpmnLabels: ['部分标签超过画布支持的长度，已缩短。', 'Some labels were shortened to fit the drawing limit.'],
  bpmnSymbols: ['部分事件标记或任务图标已改用基础形状。可查看原图核对。', 'Some event markers or task icons use basic shapes. Compare with the original drawing when needed.'],
  dtd: ['图稿包含文档类型声明。请在原编辑器导出独立的 BPMN 文件。', 'The file contains a document type declaration. Export a standalone BPMN file from the original editor.'],
  size: ['BPMN 文件超过 4 MiB。请拆分后再试。', 'The BPMN file exceeds 4 MiB. Split it and try again.'],
  sizes: ['部分图形尺寸或字号已调整以适配画布。', 'Some dimensions or text sizes were adjusted to fit the drawing.'],
};
const dxfMessages = {
  dxfFormat: ['无法读取 DXF 记录，请在 CAD 软件中另存为 DXF 后重试。', 'The DXF records could not be read. Save a fresh DXF copy and try again.'],
  dxfEncoding: ['文字编码无法读取。请另存为新版 UTF-8 DXF。', 'The text encoding could not be read. Save a newer UTF-8 DXF copy.'],
  dxfSize: ['DXF 文件超过 8 MiB。请按图层或区域拆分。', 'The DXF file exceeds 8 MiB. Split the drawing into layers or regions.'],
  dxfComplex: ['图纸记录或曲线节点过多。请按区域拆分。', 'The drawing has too many records or curve nodes. Split it into smaller areas.'],
  dxfEmpty: ['模型空间中没有可导入的二维图形。', 'No supported two-dimensional entities were found in model space.'],
  dxfPlane: ['已跳过偏离二维平面的图形。', 'Some entities outside the two-dimensional plane were skipped.'],
  dxfPaper: ['仅打开模型空间，图纸布局保留在原文件中。', 'Model space was opened. Paper layouts are available in the original file.'],
  dxfReferences: ['部分块引用无法展开，原文件保留其定义。', 'Some block references could not be expanded. Their definitions are available in the original file.'],
  dxfGeometry: ['部分图形坐标无法读取。', 'Some entity coordinates could not be read.'],
  dxfEntities: ['已跳过当前无法读取的图元。', 'Some entity types were skipped.'],
  dxfCurve: ['部分样条以可编辑的近似路径导入。', 'Some splines were imported as editable approximated paths.'],
  dxfDimensions: ['部分尺寸标注按原图展开为图形和文字。', 'Some dimensions opened as their original shapes and text.'],
  dxfDimensionMissing: ['部分尺寸标注没有可读取的显示图形。请在原 CAD 图中查看。', 'Some dimensions have no readable display geometry. Review them in the source CAD drawing.'],
  dxfText: ['部分附注的字长或方向已适配画布。', 'Some note lengths or orientations were adapted to the canvas.'],
};

const formatMessages = { dxf: dxfMessages, svg: svgMessages, visio: visioMessages, excalidraw: excalidrawMessages, tldraw: tldrawMessages, 'mind-map': mindMapMessages, xmind: xmindMessages, opml: opmlMessages, graphviz: graphvizMessages, d2: d2Messages, dbml: dbmlMessages, postgres: postgresMessages, plantuml: plantUmlMessages, bpmn: bpmnMessages };

function OpmlBranchChoice({ source, branch, choose, busy }) {
  const { t, language } = useLanguage();
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const step = 24;
  const matches = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return term ? source.choices.filter(({ label }) => label.toLocaleLowerCase().includes(term)) : source.choices;
  }, [source, query]);
  const page = matches.slice(offset, offset + step);
  const total = source.count.toLocaleString(language);
  function move(to) {
    choose('');
    setOffset(to);
  }
  return <section className="diagram-workflow-preview diagram-source-preview" aria-label={t('选择提纲分支', 'Choose outline branch')}>
    <p>{t('这个提纲有 {total} 个主题。请选择一条分支，保留它和它的所有下级主题。',
      'This outline has {total} topics. Choose a branch to keep it and all its descendants.',
      { total })}</p>
    {source.choices.length > step && <label className="field">{t('搜索分支', 'Find a branch')}
      <input type="search" value={query} disabled={busy} onChange={(event) => { setQuery(event.target.value); move(0); }} />
    </label>}
    <label className="diagram-preview-page">{t('要打开的分支', 'Branch to open')}
      <select value={branch} disabled={busy || !page.length} onChange={(event) => choose(event.target.value)}>
        <option value="">{t('请选择分支', 'Choose a branch')}</option>
        {page.map(({ id, label, count }) => <option key={id} value={id}>
          {(label || t('空主题', 'Empty topic')) + ' · ' + t('{count} 个主题', '{count} topics', { count }, '{count} topic')}
        </option>)}
      </select>
    </label>
    {!page.length && <p role="status">{t('找不到匹配的分支。', 'No branches match this search.')}</p>}
    {matches.length > step && <div className="diagram-opml-branch-pages">
      <Button disabled={busy || offset === 0} onClick={() => move(offset - step)}>{t('上一组', 'Previous branches')}</Button>
      <Button disabled={busy || offset + step >= matches.length} onClick={() => move(offset + step)}>{t('下一组', 'Next branches')}</Button>
    </div>}
  </section>;
}

export function DrawingImportDialog({ file, format, located, signal, close, open, openError, insert, insertImage, busy }) {
  const { t, formatNumber } = useLanguage();
  const [prepared, setPrepared] = useState(null);
  const [branch, setBranch] = useState('');
  const [pageId, setPageId] = useState(null);
  const [preview, setPreview] = useState(null);
  const [svgView, setSvgView] = useState('editable');
  const [imageFailed, setImageFailed] = useState(null);
  const [bindSvg, setBindSvg] = useState(true);
  const [expandBranches, setExpandBranches] = useState(false);
  const [layoutProgress, setLayoutProgress] = useState(null);
  const d2 = format === 'd2';
  const layoutStartedAt = useMemo(() => Object.hasOwn(layoutEngines, format) ? performance.now() : undefined, [format, file, signal]);
  const layoutPhase = layoutProgress?.startedAt === layoutStartedAt ? layoutProgress?.phase : 'source';
  const svg = format === 'svg';
  const dxf = format === 'dxf';
  const loaded = prepared?.file === file && prepared?.format === format ? prepared.opened : null;
  const result = useMemo(() => loaded?.branches && branch ? loaded.branches.open(Number(branch)) : loaded, [loaded, branch]);
  const project = useMemo(() => svg && !bindSvg && result?.inferred?.length ?
    result.freeEndpoints(result.project, result.inferred) : result?.project, [result, svg, bindSvg]);
  const page = project?.pages.find(({ id }) => id === (pageId ?? project.activePageId)) ?? project?.pages[0];
  const opml = format === 'opml';
  const mindMap = format === 'mind-map' || format === 'xmind' || opml;
  const expanded = mindMap && expandBranches;
  const pageReview = result?.reviews?.get(page?.id) ?? result;
  const currentPreview = preview?.page === page && preview?.expanded === expanded ? preview : null;
  const url = useBlobUrl(currentPreview?.blob);
  const showOriginal = svg && (svgView === 'original' || !page && result);
  const original = useMemo(() => showOriginal && file.size <= maxDrawingImageBytes ? new Blob([file], { type: 'image/svg+xml' }) : null, [file, showOriginal]);
  const imageUrl = useBlobUrl(original);

  useEffect(() => {
    const controller = new AbortController();
    const active = AbortSignal.any([controller.signal, signal]);
    async function prepare() {
      try {
        const labels = {
          page: (index) => t('第 {page} 页', 'Page {page}', { page: index }),
          drawing: t('未命名绘图', 'Untitled drawing'),
          frame: (index) => t('画框 {frame}', 'Frame {frame}', { frame: index }),
          locked: () => t('锁定图形', 'Locked artwork'),
          hidden: () => t('隐藏图形', 'Hidden artwork'),
          missingImage: () => t('图片不可用', 'Image unavailable'),
          protectedTopic: t('加密主题', 'Protected topic'),
          protectedNote: t('请在原始文件中解锁此主题。', 'Open the original file to unlock this topic.'),
        };
        const track = ({ phase }) => {
          if (!active.aborted) setLayoutProgress({ phase, startedAt: layoutStartedAt });
        };
        let opened;
        if (svg) {
          const { readSvgFile, svgFreeEndpoints } = await loadSvgFile(active);
          opened = { ...await readSvgFile(file, active, labels), freeEndpoints: svgFreeEndpoints };
        } else if (dxf) opened = await (await loadDxfFile(active)).readDxfFile(file, active, labels);
        else if (format === 'visio') opened = await (await loadVisioFile(active)).readVisioFile(file, active, labels);
        else if (format === 'excalidraw') opened = await (await loadExcalidrawFile(active)).readExcalidrawFile(file, located, active, labels);
        else if (format === 'tldraw') opened = await (await loadTldrawFile(active)).readTldrawFile(file, active, labels);
        else if (format === 'mind-map') opened = await (await loadMindMapFile(active)).readMindMapFile(file, active, labels);
        else if (format === 'xmind') opened = await (await loadXmindFile(active)).readXmindFile(file, active, labels);
        else if (format === 'postgres') opened = await (await loadPostgres(active)).readPostgresFile(file, active, labels, track);
        else if (format === 'dbml') opened = await (await loadDbml(active)).readDbmlFile(file, active, labels, track);
        else if (d2) opened = await (await loadD2(active)).readD2File(file, active, labels, track);
        else if (format === 'plantuml') opened = await (await loadPlantUml(active)).readPlantUmlFile(file, active, labels);
        else if (format === 'bpmn') opened = await (await loadBpmnFile(active)).readBpmnFile(file, active, labels);
        else if (format === 'graphviz') opened = await (await loadGraphviz(active)).readGraphvizFile(file, active, labels, track);
        else if (opml) opened = await (await loadOpmlFile(active)).readOpmlFile(file, active, labels);
        else opened = await (await loadDrawioFile(active)).readDrawioFile(file, located, active, labels);
        if (!active.aborted) setPrepared({ file, format, opened });
      } catch {
        if (!active.aborted) setPrepared({ file, format, opened: { issue: { code: 'read' } } });
      }
    }
    void prepare();
    return () => controller.abort();
  }, [file, format, located, opml, svg, dxf, d2, layoutStartedAt, signal, t]);

  useEffect(() => {
    if (!page) return;
    const controller = new AbortController();
    const active = AbortSignal.any([controller.signal, signal]);
    async function paint() {
      try {
        const { drawingPagePreview } = await import('./export.js');
        const blob = await drawingPagePreview(project, page.id, active, { expandBranches: expanded, frame: svg ? result.frame : undefined });
        if (!active.aborted) setPreview({ page, expanded, blob });
      } catch {
        if (!active.aborted) setPreview({ page, expanded, error: true });
      }
    }
    void paint();
    return () => controller.abort();
  }, [project, page, signal, expanded, svg, result]);

  function explain({ code, line, page, capacity, limit }) {
    const prefix = (page ? page + ' · ' : '') + (line ? t('第 {line} 行', 'Line {line}', { line: formatNumber(line) }) + ' · ' : '');
    if (code === 'capacity' && capacity) return prefix + describeDiagramObjectCapacity(t, formatNumber, capacity);
    if (code === 'layerCapacity') {
      return prefix + t('每页最多可有 {limit} 个图层。请减少源文件中的图层。',
        'A page allows up to {limit} layers. Reduce the number of layers in the source.', { limit: formatNumber(limit) });
    }
    const specific = formatMessages[format];
    const message = specific?.[code] ?? messages[code] ?? messages.read;
    return prefix + t(...message);
  }

  const sketch = format === 'excalidraw';
  const graphviz = format === 'graphviz';
  const dbml = format === 'dbml';
  const postgres = format === 'postgres';
  const database = dbml || postgres;
  const plantUml = format === 'plantuml';
  const bpmn = format === 'bpmn';
  const insertHere = insert && !dxf && (!bpmn || project?.pages.length === 1);
  const summary = pageReview?.summary;
  const previewImage = !showOriginal && url && <img src={url} alt={t('页面预览 · ', 'Page preview · ') + page.name} />;
  const media = <>
    {showOriginal && imageUrl && imageFailed !== file && <img src={imageUrl} alt={t('SVG 原图', 'Original SVG')} onError={() => setImageFailed(file)} />}
    {showOriginal && (!original || imageFailed === file) && <p className="muted">{t('暂无法显示原图预览。', 'The original preview is unavailable.')}</p>}
    {page && !showOriginal && !currentPreview && <Loader phase="preview" startedAt={layoutStartedAt}>
      {layoutStartedAt !== undefined ? describeLayoutProgress(t, format, 'preview') : t('正在绘制预览…', 'Preparing the preview…')}
    </Loader>}
    {plantUml ? <SequencePreview key={file.name} summary={summary && <p role="status">{describeSequence(t, summary)}</p>}
      image={previewImage} /> : previewImage}
    {!showOriginal && currentPreview?.error && <p className="muted">{t('预览暂不可用。仍可打开绘图。', 'The preview is unavailable. You can still open the drawing.')}</p>}
  </>;
  const title = dxf ? t('打开 DXF 工程图', 'Open DXF drawing') : bpmn ? t('打开 BPMN 流程图', 'Open BPMN process diagram') : plantUml ? t('打开 PlantUML 时序图', 'Open PlantUML sequence diagram') : svg ? t('导入 SVG', 'Import SVG') : postgres ? t('打开 PostgreSQL 数据库图', 'Open PostgreSQL database diagram') : dbml ? t('打开 DBML 数据库图', 'Open DBML database diagram') : d2 ? t('打开 D2 图稿', 'Open D2 drawing') : graphviz ? t('打开 Graphviz 图稿', 'Open Graphviz drawing') : opml ? t('打开 OPML 提纲', 'Open OPML outline') : format === 'xmind' ? t('打开 Xmind 脑图', 'Open Xmind workbook') :
    mindMap ? t('打开思维导图', 'Open mind map') : sketch ? t('打开 Excalidraw 图稿', 'Open Excalidraw drawing') :
    format === 'tldraw' ? t('打开 tldraw 图稿', 'Open tldraw drawing') :
    format === 'visio' ? t('打开 Visio 图稿', 'Open Visio drawing') : t('打开 draw.io 图稿', 'Open draw.io drawing');
  return <Dialog title={title} dismiss={busy ? () => {} : close} wide className="diagram-flow-dialog"
    description={svg ? undefined : dxf || plantUml || database || ((bpmn || d2) && (!project || project.pages.length === 1)) || graphviz || sketch || opml || format === 'mind-map' ? t('预览画布。打开后会保存为一个新的本地绘图。', 'Review the canvas, then open it as a new local drawing.') :
      t('先查看各页。打开后会保存为一个新的本地绘图。', 'Review the pages, then open them as a new local drawing.')}>
    <p className="diagram-source-name muted" dir="auto">{file.name}</p>
    {!result && <Loader phase={layoutPhase} startedAt={layoutStartedAt}>
      {describeLayoutProgress(t, format, layoutPhase)}
    </Loader>}
    {loaded?.branches && <OpmlBranchChoice source={loaded.branches} branch={branch} choose={setBranch} busy={busy} />}
    {result?.issue && <p className="error-text" role="alert">{explain(result.issue)}</p>}
    {(page || svg && result) && <section className="diagram-workflow-preview diagram-source-preview" aria-label={t('图稿预览', 'Drawing preview')}>
      {svg && page && <div className="diagram-svg-review">
        <Segmented label={t('SVG 预览', 'SVG preview')} value={svgView} onChange={setSvgView} items={[
          { id: 'editable', label: t('可编辑稿', 'Editable drawing') }, { id: 'original', label: t('原图', 'Original') },
        ]} />
        {summary && <p role="status">{[
          t('{count} 个图形', '{count} shapes', { count: summary.shapeCount }, '{count} shape'),
          t('{count} 处文字', '{count} labels', { count: summary.textCount }, '{count} label'),
          t('{count} 条连线', '{count} connectors', { count: summary.edgeCount }, '{count} connector')
        ].join(' · ')}
          {summary.imageCount > 0 && t(' · {count} 张图片', ' · {count} pictures', { count: summary.imageCount })}</p>}
        {result.inferred.length > 0 && <label className="diagram-check">
          <input type="checkbox" checked={bindSvg} onChange={(event) => setBindSvg(event.target.checked)} disabled={busy} />
          {t('吸附推断出的连线（{count} 条）', 'Attach inferred connectors ({count})', { count: result.inferred.length })}
        </label>}
        {result.notes.length > 0 && <p className="muted">{t('部分外观已简化，可切换到原图对照。', 'Some details were simplified. Switch to Original to compare.')}</p>}
      </div>}
      {!svg && !dxf && !plantUml && !database && !graphviz && !sketch && (!(mindMap || d2 || bpmn) || project.pages.length > 1) && <label className="diagram-preview-page">{t('预览页面', 'Preview page')}
        <select value={page.id} onChange={(event) => setPageId(event.target.value)} disabled={busy}>
          {project.pages.map(({ id, name }, i) => <option key={id} value={id}>{i + 1} / {project.pages.length} · {name}</option>)}
        </select>
      </label>}
      {format === 'drawio' && page?.layers?.some(({ hidden }) => hidden) && <p role="status">
        {t('预览不显示隐藏图层。打开图稿后，可在「{layers}」中显示这些图层。',
          'Hidden layers are omitted from the preview. Open the drawing and use {layers} to show them.', { layers: t('图层', 'Layers') })}
      </p>}
      {dxf && summary && <p role="status">{[
        t('{count} 个图元', '{count} entities', { count: summary.objects }, '{count} entity'),
        t('{count} 个图层', '{count} layers', { count: summary.layers }, '{count} layer')
      ].join(' · ')}
        {summary.units && ' · ' + summary.units}</p>}
      {database && summary && <p role="status">{describeDatabase(t, summary)}</p>}
      {d2 && summary && <p role="status">{describeD2(t, summary)}</p>}
      {bpmn && summary && <p role="status">{[
        t('{count} 个参与方框', '{count} pools', { count: summary.pools }, '{count} pool'),
        t('{count} 条泳道', '{count} lanes', { count: summary.lanes }, '{count} lane'),
        t('{count} 个图形', '{count} symbols', { count: summary.nodes }, '{count} symbol'),
        t('{count} 条连线', '{count} connectors', { count: summary.edges }, '{count} connector')
      ].join(' · ')}</p>}
      {graphviz && summary && <p role="status">{[
        t('{count} 个节点', '{count} nodes', { count: summary.nodeCount }, '{count} node'),
        t('{count} 条连线', '{count} connectors', { count: summary.edgeCount }, '{count} connector')
      ].join(' · ')}
        {summary.groupCount > 0 && t(' · {count} 个分组', ' · {count} groups', { count: summary.groupCount })}</p>}
      {mindMap && summary && <div className="diagram-workflow-summary">
        <p role="status">
          {t('{count} 个主题', '{count} topics', { count: summary.topicCount }, '{count} topic')}
          {summary.linkCount > 0 && t(' · {count} 条交叉连线', ' · {count} cross-links', { count: summary.linkCount }, ' · {count} cross-link')}
          {summary.hiddenCount > 0 && t(' · {count} 个已折叠', ' · {count} folded away', { count: summary.hiddenCount })}
        </p>
        {summary.hiddenCount > 0 && <label className="diagram-check diagram-preview-branches">
          <input type="checkbox" checked={expandBranches} disabled={busy} onChange={(event) => setExpandBranches(event.target.checked)} />
          {t('预览全部分支', 'Preview all branches')}
        </label>}
      </div>}
      {page && !plantUml ? <div className="diagram-source-media">{media}</div> : media}
      {mindMap && pageReview?.outline && <OutlinePreview outline={pageReview.outline} floating={pageReview.floating} />}
      {result.notes?.length > 0 && <details className="diagram-workflow-issues" open={result.notes.some(note => note.code === 'xmComments')}>
        <summary>{t('导入说明', 'Import notes')} ({result.notes.length})</summary>
        <ul>{result.notes.map((note) => <li key={note.code + ':' + (note.pageId ?? '')}>{explain(note)}{note.count > 1 && ' (' + note.count + ')'}</li>)}</ul>
      </details>}
    </section>}
    {openError && <p className="error-text" role="alert"><FailureMessage failure={openError} /></p>}
    <div className="dialog-actions">
      <Button disabled={busy} onClick={close}>{t('取消', 'Cancel')}</Button>
      {insertImage && <Button icon={Image} disabled={busy || svg && (imageFailed === file || file.size > maxDrawingImageBytes)}
        onClick={insertImage}>{t('作为图片插入', 'Insert as image')}</Button>}
      {project && <Button icon={FolderOpen} variant={insertHere ? undefined : 'primary'} disabled={busy || !currentPreview} onClick={() => open({ ...project, activePageId: page.id })}>
        {t('打开为新绘图', 'Open as new drawing')}</Button>}
      {project && insertHere && <Button icon={Plus} variant="primary" disabled={busy || !currentPreview} onClick={() => insert(project)}>
        {t('插入可编辑图形', 'Insert editable objects')}</Button>}
    </div>
  </Dialog>;
}
