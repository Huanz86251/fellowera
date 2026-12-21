import { useEffect, useState } from 'react';
import { Workflow } from 'lucide-react';
import { Button, Dialog, Loader, useBlobUrl } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { figureScene } from './scene.js';
import { describeDiagramObjectCapacity, diagramObjectCapacity } from './model.js';

const messages = {
  archive: ['此压缩文件无法打开。请从原编辑器重新下载 GraphML。', 'This archive could not be opened. Download a new GraphML file from its editor.'],
  bends: ['一条连线包含的折点过多。请简化这段走向后重试。', 'One connector has too many bends. Simplify that route and try again.'],
  bounds: ['图形超出了画布范围。请在原编辑器里缩小图稿或拆分文件。', 'The graph extends beyond the canvas. Reduce its size or split it in the original editor.'],
  complex: ['文件的嵌套结构过多。请在原编辑器里拆分文件。', 'The file has too many nested elements. Split it in the original editor.'],
  dtd: ['文件包含文档类型声明。请从原编辑器导出独立的 GraphML 文件。', 'The file includes a document type declaration. Export a standalone GraphML file from its editor.'],
  empty: ['文件里没有可导入的节点。', 'The file does not contain nodes to import.'],
  encoding: ['无法读取文字编码。请以 UTF-8 格式保存后重试。', 'The text encoding could not be read. Save the file as UTF-8 and try again.'],
  endpoint: ['有一条连线找不到对应节点。请在原编辑器里检查连线。', 'A connector refers to a missing node. Check the connector in the original editor.'],
  graphs: ['请选择包含一张主图和普通两端连线的 GraphML 文件。', 'Choose a GraphML file with one main graph and ordinary two-ended connectors.'],
  groupFill: ['分组边框以透明方式导入，跨组连线仍然可见。', 'Group frames use a clear fill so links across groups stay visible.'],
  labels: ['部分文字已改用纯文本或缩短为可编辑标签。', 'Some labels were converted to plain text or shortened for editing.'],
  markers: ['部分箭头样式已替换为常用样式。', 'Some endpoints use a standard arrow style.'],
  nodeId: ['文件中有节点缺少编号，或几个节点使用了同一编号。', 'A node ID is missing or shared by several nodes.'],
  read: ['无法读取此文件。请重新选择 GraphML 文件。', 'Could not read this file. Choose the GraphML file again.'],
  routes: ['部分曲线使用可编辑的折线走向。', 'Some curved connectors use editable polyline routes.'],
  shapes: ['部分专用图形已用可编辑的基础形状表示。', 'Some specialized symbols use editable basic shapes.'],
  size: ['文件超过 2 MiB。请在原编辑器里拆成几份。', 'The file exceeds 2 MiB. Split it in the original editor.'],
  sizes: ['超出画布范围的图形尺寸、字号或线宽已经调整。', 'Shape sizes, fonts or strokes outside the canvas range have been adjusted.'],
  type: ['请选择 .graphml 或 .graphmlz 文件。', 'Choose a GraphML file with the .graphml or .graphmlz extension.'],
  xml: ['文件的 XML 结构有误。请从原编辑器重新保存。', 'The file contains invalid XML. Save it again in the original editor.'],
};

export function GraphImportDialog({ file, available, signal, close, add }) {
  const { t, formatNumber } = useLanguage();
  const [draft, setDraft] = useState(null);
  const result = draft?.file === file && draft.available === available ? draft.result : null;
  const url = useBlobUrl(result?.image);

  useEffect(() => {
    const controller = new AbortController();
    const active = AbortSignal.any([controller.signal, signal]);
    async function prepare() {
      try {
        const { readGraphmlFile } = await import('./graphml-file.js');
        const result = await readGraphmlFile(file, available, active);
        if (active.aborted) return;
        if (!result.issue) {
          const { drawingPreview } = await import('./export.js');
          if (active.aborted) return;
          result.image = drawingPreview(figureScene(result.objects), file.name);
        }
        setDraft({ file, available, result });
      } catch {
        if (!active.aborted) setDraft({ file, available, result: { issue: { code: 'read' } } });
      }
    }
    void prepare();
    return () => controller.abort();
  }, [file, available, signal]);

  function explanation({ code, line, capacity }) {
    const prefix = line ? t('第 {line} 行', 'Line {line}', { line: formatNumber(line) }) + ' · ' : '';
    return prefix + (code === 'capacity' ? describeDiagramObjectCapacity(t, formatNumber, capacity ?? diagramObjectCapacity(available)) :
      t(...(messages[code] ?? messages.read)));
  }

  const prepared = result && !result.issue;
  return <Dialog title={t('导入 GraphML', 'Import GraphML')} dismiss={close} wide className="diagram-flow-dialog"
    description={t('预览节点和连线。确认后可在当前绘图里继续编辑。', 'Review the nodes and connectors before adding them to the current drawing.')}>
    <p className="diagram-source-name muted" dir="auto">{file.name}</p>
    {!result && <Loader>{t('正在本地读取流程图…', 'Reading the graph locally…')}</Loader>}
    {result?.issue && <p className="error-text" role="alert">{explanation(result.issue)}</p>}
    {prepared && <section className="diagram-workflow-preview diagram-source-preview" aria-label={t('GraphML 预览', 'GraphML preview')}>
      <p role="status">{[
        t('{count} 个节点', '{count} nodes', { count: result.nodeCount }, '{count} node'),
        t('{count} 条连线', '{count} connectors', { count: result.edgeCount }, '{count} connector')
      ].join(' · ')}
        {result.groupCount > 0 && t(' · {count} 个分组', ' · {count} groups', { count: result.groupCount })}</p>
      {url && <img src={url} alt={t('导入的 GraphML 绘图', 'Imported GraphML drawing')} />}
      {result.notes.length > 0 && <details className="diagram-workflow-issues">
        <summary>{t('导入说明', 'Import notes')} ({result.notes.length})</summary>
        <ul>{result.notes.map((note) => <li key={note.code}>{explanation(note)}{note.count > 1 && ' (' + note.count + ')'}</li>)}</ul>
      </details>}
    </section>}
    <div className="dialog-actions">
      <Button onClick={close}>{t('取消', 'Cancel')}</Button>
      {prepared && <Button icon={Workflow} variant="primary" disabled={!url} onClick={() => add(result.objects)}>{t('插入绘图', 'Insert drawing')}</Button>}
    </div>
  </Dialog>;
}
