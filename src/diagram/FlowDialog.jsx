import { useEffect, useRef, useState } from 'react';
import { Workflow } from 'lucide-react';
import { Button, Dialog, Loader, Segmented, WaitProgress, useBlobUrl, useFocusRequest } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { loadD2, loadDbml, loadGraphviz, loadPlantUml, loadPostgres } from './external-drawing.js';
import { isDbmlText } from './dbml-format.js';
import { dbmlMessages } from './dbml-messages.js';
import { describeDatabase } from './database-summary.js';
import { isPostgresText, maxPostgresBytes } from './postgres-format.js';
import { postgresMessages } from './postgres-messages.js';
import { isD2Text } from './d2-format.js';
import { d2Messages, describeD2 } from './d2-messages.js';
import { describeLayoutProgress } from './layout-progress.js';
import { isGraphvizText } from './graphviz-format.js';
import { graphvizMessages } from './graphviz-messages.js';
import { planMermaidFlow } from './mermaid-flow.js';
import { maxMermaidText, mermaidSourceKind } from './mermaid-source.js';
import { buildFlow, describeDiagramObjectCapacity, diagramObjectCapacity } from './model.js';
import { looksLikeOutline, markdownOutlineFile } from './outline-format.js';
import { OutlinePreview } from './OutlinePreview.jsx';
import { isPlantUmlText } from './plantuml-format.js';
import { SequencePreview } from './SequencePreview.jsx';
import { describeSequence, plantUmlMessages } from './sequence-messages.js';
import { figureScene } from './scene.js';

const messages = {
  structure: ['请检查此行的 Mermaid 语法。', 'Check the Mermaid syntax on this line.'],
  action: ['交互脚本和链接指令已跳过。', 'Interactive commands and links were skipped.'],
  config: ['此设置已跳过，仍会导入图形和连线。', 'This setting was skipped. The shapes and connectors will import.'],
  connector: ['请检查连线写法，例如 A -->|通过| B。', 'Check the connector syntax, for example A -->|Approved| B.'],
  direction: ['请在分组内使用 TB、TD、BT、LR 或 RL。', 'Use TB, TD, BT, LR or RL inside a subgraph.'],
  empty: ['请添加至少一个节点。', 'Add at least one node.'],
  erBlock: ['此实体缺少结束的 }。', 'Close this entity with }.'],
  erDirection: ['请选择 TB、BT、LR 或 RL 作为方向。', 'Use TB, BT, LR or RL for the layout direction.'],
  erEntity: ['请填写实体名称。名称中有空格时请加双引号。', 'Enter an entity name. Use double quotes for names with spaces.'],
  erField: ['请检查字段写法，例如 int id PK。', 'Check the field syntax, for example int id PK.'],
  erHeader: ['请以 erDiagram 开头。', 'Start the entity relationship diagram with erDiagram.'],
  erRelation: ['请检查关系写法，例如 客户 ||--o{ 订单 : 下单。', 'Check the relationship syntax, for example CUSTOMER ||--o{ ORDER : places.'],
  fence: ['请补上 Mermaid 代码块的结尾。', 'Close the Mermaid code fence.'],
  groupClose: ['这个分组缺少 end。', 'This subgraph needs a matching end.'],
  groupEmpty: ['这个分组内需要至少一个节点。', 'Add at least one node inside this subgraph.'],
  groupEnd: ['找不到与这个 end 对应的 subgraph。', 'This end has no matching subgraph.'],
  groupFill: ['分组以透明边框导入，内部图形仍保留各自的填充色。', 'The subgraph frame imports with a clear fill. Its shapes keep their fills.'],
  groupName: ['请检查分组名称和嵌套层级。分组和节点需使用不同的 ID。', 'Check this subgraph name and nesting. Subgraphs and nodes need distinct IDs.'],
  header: ['请以 flowchart 或 graph 开头，并使用有效方向，例如 flowchart LR。', 'Start with flowchart or graph and a direction such as flowchart LR.'],
  label: ['请检查文字两边的引号。', 'Check the quotation marks around this label.'],
  layout: ['图形太密集。请将大分组拆为几个较小的分组。', 'This layout is too dense. Split large subgraphs into smaller ones.'],
  linkCapacity: ['源文件中的连线过多。请简化绘图后重试。', 'The source contains too many connectors. Simplify the drawing and try again.'],
  linkId: ['请为每条命名连线使用独立的 ID。', 'Use a unique ID for each named connector.'],
  outlineEmpty: ['请加入至少一个 Markdown 标题或列表项。', 'Add at least one Markdown heading or list item.'],
  outlineLayout: ['这一布局超出画布范围。请切换布局或拆分提纲。', 'This layout extends beyond the canvas. Choose another layout or split the outline.'],
  longNote: ['此主题的备注超过 12,000 个字符。可以把说明拆到几个主题下。', 'This topic has more than 12,000 characters of notes. Split the details between topics.'],
  longLabel: ['请将节点名称或标签缩短至 160 个字符以内。', 'Shorten the node ID or label to at most 160 characters.'],
  node: ['请在这里输入一个节点，例如 A[收件]。', 'Enter a node here, for example A[Receive].'],
  shape: ['此形状将用可编辑矩形表示。', 'This shape will import as an editable rectangle.'],
  sourceSize: ['源文件最多可包含 98,304 个字符。请拆成几个文件再导入。', 'The source can contain up to 98,304 characters. Split it before importing.'],
  style: ['部分样式将使用画布默认值。', 'Some styles will use the canvas defaults.'],
  styleSyntax: ['请检查样式声明，例如 style A fill:#ddffee。', 'Check the style declaration, for example style A fill:#ddffee.'],
  sequenceActivation: ['这一步找不到对应的激活。请检查参与方和 activate、deactivate 的顺序。', 'This participant has no active span to end. Check the participant and the activation order.'],
  sequenceActorEnded: ['请将这条消息或激活移到该参与方销毁之前。', 'Move this message or activation before the participant is destroyed.'],
  sequenceActorId: ['请为新参与方使用不同的标识符。可保留原来的显示名称。', 'Use a different identifier for the new participant. You can keep the same display name.'],
  sequenceCreateMessage: ['请让创建声明后的首条消息发往这个新参与方。', 'Address the first message after creation to this participant.'],
  sequenceDestroyMessage: ['请让销毁声明后的首条消息包含这个参与方。', 'Send or receive the first message after destruction with this participant.'],
  sequenceLifetimePair: ['请用不同的消息创建和销毁同一个参与方。', 'Use separate messages to create and destroy the same participant.'],
  sequenceBranch: ['分支和外层结构不匹配。alt 内使用 else，par 内使用 and。', 'This branch does not match its frame. Use else inside alt or and inside par.'],
  sequenceClose: ['请为这一段补上 end。', 'Close this fragment with end.'],
  sequenceEmpty: ['请至少添加一条消息或备注。', 'Add at least one message or note.'],
  sequenceEnd: ['找不到与这个 end 对应的结构。', 'This end has no matching fragment.'],
  sequenceFragment: ['这一段需要包含消息、备注或另一个结构。', 'Add a message, note or nested fragment to this frame.'],
  sequenceHeader: ['请以 sequenceDiagram 开头。', 'Start the sequence diagram with sequenceDiagram.'],
  sequenceLayout: ['这一段超出画布范围。请拆分后再导入。', 'This section extends beyond the canvas bounds. Split the source before importing.'],
  sequenceNote: ['请检查备注写法，例如 Note over A,B: 核对。', 'Check the note syntax, for example Note over A,B: Review.'],
  sequenceNumbers: ['请检查消息编号，例如 autonumber 1 1。', 'Check the message numbering, for example autonumber 1 1.'],
  sequenceOptions: ['请检查参与方选项，例如 participant DB@{type: database, alias: 档案}。', 'Check the participant options. Try participant DB@{type: database, alias: Archive}.'],
  sequenceRole: ['参与方类型可写成 participant、actor、boundary、control、entity、database、collections 或 queue。', 'Choose a supported participant type such as actor, boundary, control, entity, database, collections or queue.'],
  sequenceBoxClose: ['这个分组框还没结束。Mermaid 使用 end，PlantUML 使用 end box。', 'Close the participant box with end in Mermaid or end box in PlantUML.'],
  sequenceBoxClosing: ['这里没有可结束的分组框。请核对前面的 box。', 'There is no open participant box here. Check the preceding box.'],
  sequenceBoxColor: ['请检查分组框的颜色名称或色值。', 'Check the color name or value for this participant box.'],
  sequenceBoxDeclaration: ['请在 Mermaid 分组框里声明参与方，并在框外发送消息。', 'Declare the participants inside the Mermaid box and send messages after its end.'],
  sequenceBoxMember: ['一个参与方只能归入一个分组框。请保留一个分组位置。', 'A participant belongs to one box. Keep its declaration in one group.'],
  sequenceBoxNested: ['Mermaid 分组框使用并列布局。PlantUML 可用 !pragma teoz true 启用嵌套分组。', 'Keep Mermaid boxes side by side. PlantUML can use !pragma teoz true for nested boxes.'],
  sequenceSyntax: ['这行时序图语法无法导入。消息可以写成 A->>B: 检查。', 'This sequence statement could not be imported. For a message, try A->>B: Review.'],
  type: ['当前支持 Mermaid 流程图、ER 图和时序图。', 'Mermaid flowcharts, entity relationship diagrams and sequence diagrams are supported.'],
  umlBlock: ['请用 } 结束这个类或状态块。', 'Close this class or state block with }.'],
  umlSyntax: ['无法导入这行类图或状态图语句。请核对声明或连线。', 'This class or state statement could not be imported. Check the declaration or connector.'],
  unclosed: ['请检查未闭合的括号、引号或竖线。', 'Check for an unclosed bracket, quote or vertical bar.'],
};

const count = (value, one, many) => value + ' ' + (value === 1 ? one : many);

function erSummary(t, { nodeCount, fieldCount, edgeCount }) {
  return t(nodeCount + ' 个实体 · ' + fieldCount + ' 个字段 · ' + edgeCount + ' 条关系',
    [count(nodeCount, 'entity', 'entities'), count(fieldCount, 'field', 'fields'),
      count(edgeCount, 'relationship', 'relationships')].join(' · '));
}

export function FlowDialog({ close, add, available, fileName, initial = '' }) {
  const { t, formatNumber } = useLanguage();
  const [text, setText] = useState(initial.replace(/\r\n?/g, '\n'));
  const [chosenMode, setMode] = useState(null);
  const [direction, setDirection] = useState('right');
  const [preview, setPreview] = useState(null);
  const [issue, setIssue] = useState(null);
  const [busy, setBusy] = useState(false);
  const [layoutProgress, setLayoutProgress] = useState(null);
  const activeReview = useRef(null);
  useEffect(() => () => activeReview.current?.abort(), []);
  const [inputRef, focusInput] = useFocusRequest();
  const [previewRef, focusPreview] = useFocusRequest();
  const url = useBlobUrl(preview?.image);
  const outlineFile = Boolean(fileName && markdownOutlineFile(fileName));
  const graphviz = !fileName && isGraphvizText(text);
  const mermaidKind = !outlineFile && mermaidSourceKind(text)?.kind;
  const er = mermaidKind === 'er';
  const classDiagram = mermaidKind === 'class';
  const stateDiagram = mermaidKind === 'state';
  const uml = classDiagram || stateDiagram;
  const plantUml = !fileName && isPlantUmlText(text);
  const sequence = plantUml || mermaidKind === 'sequence';
  const looseText = !fileName && !graphviz && !plantUml && !mermaidKind;
  const postgres = looseText && isPostgresText(text);
  const dbml = looseText && !postgres && isDbmlText(text);
  const database = postgres || dbml;
  const d2 = !database && !fileName && !graphviz && !plantUml && !mermaidKind && isD2Text(text);
  const layoutFormat = d2 ? 'd2' : graphviz ? 'graphviz' : postgres ? 'postgres' : dbml ? 'dbml' : null;
  const laidOut = Boolean(layoutFormat);
  const mermaid = !laidOut && !outlineFile && (Boolean(fileName) || Boolean(mermaidKind));
  const mode = chosenMode ?? (looksLikeOutline(text) ? 'outline' : 'pipeline');
  const mindmap = mermaidKind === 'mindmap';
  const schedule = mermaidKind === 'timeline' || mermaidKind === 'gantt';
  const outline = mindmap || !laidOut && !sequence && !mermaid && (outlineFile || mode === 'outline');
  const structured = laidOut || sequence || mermaid || outline;
  const labels = structured ? [] : text.split(/\r?\n/).map((row) => row.trim()).filter(Boolean);
  const count = labels.length;
  const valid = count > 1 && count <= 24 && !labels.some((value) => value.length > 160) && count * 2 - 1 <= available;
  const mermaidInput = sequence ? t('Mermaid 时序图源码', 'Mermaid sequence source') :
    er ? t('Mermaid ER 图源码', 'Mermaid ER source') : uml || mindmap || schedule || mermaidKind === 'unsupported' ? t('Mermaid 源码', 'Mermaid source') :
      t('Mermaid 流程图源码', 'Mermaid flowchart source');
  const inputName = plantUml ? t('PlantUML 时序图源码', 'PlantUML sequence source') : postgres ? t('PostgreSQL 源码', 'PostgreSQL source') : dbml ? t('DBML 源码', 'DBML source') : d2 ? t('D2 源码', 'D2 source') : graphviz ? t('Graphviz DOT 源码', 'Graphviz DOT source') : mermaid ? mermaidInput : outline ?
    t('Markdown 提纲', 'Markdown outline') : t('步骤，每行一项', 'Steps, one per line');
  const previewName = postgres ? t('PostgreSQL 预览', 'PostgreSQL preview') : dbml ? t('DBML 预览', 'DBML preview') : d2 ? t('D2 预览', 'D2 preview') : graphviz ? t('Graphviz 预览', 'Graphviz preview') : outline ? t('思维导图预览', 'Mind map preview') :
    sequence ? t('时序图预览', 'Sequence diagram preview') : er ? t('ER 图预览', 'ER diagram preview') : t('Mermaid 预览', 'Mermaid preview');
  const drawingName = schedule ? 'Mermaid ' + mermaidKind : plantUml ? t('PlantUML 时序图', 'PlantUML sequence diagram') : postgres ? t('PostgreSQL 数据库图', 'PostgreSQL database diagram') : dbml ? t('DBML 数据库图', 'DBML database diagram') : d2 ? t('D2 图稿', 'D2 drawing') : graphviz ? t('Graphviz 图稿', 'Graphviz drawing') : outline ? t('思维导图', 'Mind map') : sequence ? t('Mermaid 时序图', 'Mermaid sequence diagram') : er ? t('Mermaid ER 图', 'Mermaid ER diagram') :
    classDiagram ? t('Mermaid 类图', 'Mermaid class diagram') : stateDiagram ? t('Mermaid 状态图', 'Mermaid state diagram') :
      t('Mermaid 流程图', 'Mermaid flowchart');
  function lineMessage({ code, line, detail }) {
    const prefix = line ? t('第 {line} 行', 'Line {line}', { line: formatNumber(line) }) + ' · ' : '';
    if (code === 'capacity') {
      return prefix + describeDiagramObjectCapacity(t, formatNumber, detail?.limit ? detail : diagramObjectCapacity(available));
    }
    if (code === 'unsupported') {
      return prefix + t('暂不支持将 Mermaid {type} 图导入为可编辑对象。', 'Editable import is unavailable for Mermaid {type} diagrams.', { type: detail });
    }
    const message = (plantUml ? plantUmlMessages[code] : undefined) ?? postgresMessages[code] ?? dbmlMessages[code] ?? d2Messages[code] ?? graphvizMessages[code] ?? messages[code];
    return prefix + (message ? t(...message) : t('无法生成预览，请重试。', 'Could not prepare the preview. Try again.'));
  }

  function edit(value) {
    setPreview(null);
    const sql = !fileName && value.length > maxMermaidText && isPostgresText(value);
    const limited = value.length > (sql ? maxPostgresBytes : maxMermaidText);
    setIssue(limited ? { code: sql ? 'postgresSize' : 'sourceSize' } : null);
    if (!limited) setText(value);
  }

  function adjust(set, value) {
    set(value);
    setPreview(null);
    setIssue((current) => ['sourceSize', 'postgresSize'].includes(current?.code) ? current : null);
  }

  function outlineExample() {
    edit(t('# 论文计划\n\n## 数据\n\n数据来源须复核。\n\n- 清洗\n- 校验\n\n## 分析\n\n- 运行模型',
      '# Study plan\n\n## Data\n\nCheck the original source.\n\n- Clean\n- Validate\n\n## Analysis\n\n- Fit the model'));
    focusInput();
  }

  function example() {
    edit(t('flowchart LR\n  A[收件] --> B{通过审批？}\n  B -->|通过| C[付款]\n  B -->|退回| D[补材料]\n  D --> A',
      'flowchart LR\n  A[Receive] --> B{Approved?}\n  B -->|Yes| C[Pay]\n  B -->|Return| D[Update details]\n  D --> A'));
    focusInput();
  }

  function erExample() {
    edit(t('erDiagram\n  direction LR\n  客户 ||--o{ 订单 : 下单\n  客户 {\n    int 客户编号 PK\n  }\n  订单 {\n    int 订单编号 PK\n    int 客户编号 FK\n  }',
      'erDiagram\n  direction LR\n  CUSTOMER ||--o{ ORDER : places\n  CUSTOMER {\n    int customerId PK\n  }\n  ORDER {\n    int orderId PK\n    int customerId FK\n  }'));
    focusInput();
  }

  function sequenceExample() {
    edit(t('sequenceDiagram\n  actor U as 采购员\n  participant A as 审批台\n  U->>+A: 提交单据\n  A-->>-U: 确认收件\n  Note over U,A: 核对金额',
      'sequenceDiagram\n  actor U as Buyer\n  participant A as Approval desk\n  U->>+A: Submit invoice\n  A-->>-U: Confirm receipt\n  Note over U,A: Verify the amount'));
    focusInput();
  }

  async function review() {
    const controller = new AbortController();
    activeReview.current = controller;
    const { signal } = controller;
    const startedAt = performance.now();
    const track = ({ phase }) => { if (!signal.aborted) setLayoutProgress({ phase, startedAt }); };
    if (laidOut) track({ phase: 'loading' });
    setIssue(null);
    setBusy(true);
    try {
      let plan;
      if (postgres) plan = await (await loadPostgres(signal)).readPostgresText(text, available, signal, track);
      else if (plantUml) plan = (await loadPlantUml(signal)).planPlantUmlSequence(text, available);
      else if (dbml) plan = await (await loadDbml(signal)).readDbmlText(text, available, signal, track);
      else if (d2) plan = await (await loadD2(signal)).readD2Text(text, available, signal, track);
      else if (graphviz) plan = await (await loadGraphviz(signal)).readGraphvizText(text, available, signal, track);
      else if (mindmap || schedule) {
        const { planMermaidStructure } = await import('./mermaid-structured.js');
        plan = planMermaidStructure(text, available, direction);
      } else if (outline) {
        const { planMarkdownOutline } = await import('./outline-drawing.js');
        const name = fileName?.replace(/\.(?:md|markdown)$/i, '').trim() || t('思维导图', 'Mind map');
        plan = planMarkdownOutline(text, available, direction, name);
      } else if (er) {
        const { planMermaidEr } = await import('./mermaid-er.js');
        plan = planMermaidEr(text, available);
      } else if (sequence) {
        const { planMermaidSequence } = await import('./mermaid-sequence.js');
        plan = planMermaidSequence(text, available);
      } else if (uml) {
        const { planMermaidUml } = await import('./mermaid-uml.js');
        plan = planMermaidUml(text, available);
      } else plan = planMermaidFlow(text, available);
      signal.throwIfAborted();
      if (plan.issue) {
        setIssue(plan.issue);
        if (plan.issue.line) {
          const rows = text.split('\n');
          const line = plan.issue.line - 1;
          const start = rows.slice(0, line).reduce((sum, row) => sum + row.length + 1, 0);
          inputRef.current?.setSelectionRange(start, start + (rows[line]?.length ?? 0));
        }
        focusInput();
        return;
      }
      if (laidOut) track({ phase: 'preview' });
      const { drawingPreview } = await import('./export.js');
      signal.throwIfAborted();
      setPreview({ ...plan, image: drawingPreview(figureScene(plan.objects), drawingName) });
      focusPreview();
    } catch {
      if (!signal.aborted) setIssue({ code: 'preview' });
    } finally {
      if (!signal.aborted) setBusy(false);
      if (activeReview.current === controller) activeReview.current = null;
    }
  }

  const image = url && <img src={url} alt={laidOut || er || sequence || uml || schedule ? drawingName :
    outline ? t('生成的思维导图', 'Generated mind map') : t('生成的 Mermaid 流程图', 'Generated Mermaid flowchart')} />;
  const summary = preview && <p role="status">{database ? describeDatabase(t, preview) : d2 ? describeD2(t, preview) : outline ? [
    t('{count} 个主题', '{count} topics', { count: preview.nodeCount }, '{count} topic'),
    t('{count} 条分支', '{count} branches', { count: preview.edgeCount }, '{count} branch')
  ].join(' · ') : sequence ? describeSequence(t, preview) : er ? erSummary(t, preview) :
    [
      t('{count} 个节点', '{count} nodes', { count: preview.nodeCount }, '{count} node'),
      t('{count} 条连线', '{count} connectors', { count: preview.edgeCount }, '{count} connector')
    ].join(' · ')}
    {!d2 && preview.groupCount > 0 && t(' · {count} 个分组', ' · {count} groups', { count: preview.groupCount })}</p>;
  return <Dialog title={t('从文字生成图', 'Build from text')} dismiss={close} wide={structured} initialFocus={inputRef} className={'diagram-flow-dialog' + (outline ? ' diagram-outline-dialog' : '')}
    description={t('输入步骤，或粘贴 Mermaid、PlantUML 时序图、Graphviz DOT、D2、DBML、PostgreSQL 或 Markdown 提纲。',
      'Enter steps, or paste Mermaid, a PlantUML sequence, Graphviz DOT, D2, DBML, PostgreSQL or a Markdown outline.')}>
    {fileName && <p className="diagram-source-name muted" dir="auto">{fileName}</p>}
    {!laidOut && !sequence && !mermaid && !outlineFile && <Segmented value={mode} onChange={(value) => adjust(setMode, value)} label={t('生成方式', 'Diagram structure')}
      items={[{ id: 'pipeline', label: t('依次连接', 'Connect in order') }, { id: 'branch', label: t('从首项分支', 'Branch from the first') },
        { id: 'outline', label: t('思维导图', 'Mind map') }].map((item) => ({ ...item, disabled: busy }))} />}
    {outline && <label className="diagram-preview-page diagram-outline-layout">{t('布局', 'Map layout')}
      <select value={direction} disabled={busy} onChange={(event) => adjust(setDirection, event.target.value)}>
        <option value="right">{t('向右展开', 'Branch to the right')}</option>
        <option value="balanced">{t('左右展开', 'Branch to both sides')}</option>
        <option value="down">{t('自上而下', 'Top down')}</option>
      </select>
    </label>}
    {outline && <label className="diagram-outline-entry" htmlFor="diagram-outline-source">{inputName}</label>}
    <textarea id={outline ? 'diagram-outline-source' : undefined} ref={inputRef} className={'diagram-label-input diagram-steps' + (structured ? ' diagram-source-code' : '')} aria-label={inputName}
      aria-invalid={issue ? true : undefined} aria-describedby={issue ? 'diagram-source-error' : undefined}
      value={text} disabled={busy} placeholder={outline ? t('# 论文计划\n## 数据\n- 清洗\n- 校验', '# Study plan\n## Data\n- Clean\n- Validate') :
        t('读取数据\n清洗数据\n导出结果', 'Read data\nClean data\nExport results')}
      spellCheck={false} onChange={(event) => edit(event.target.value)} />
    {!text && !mermaid && <div className="diagram-source-examples">
      <Button className="diagram-source-example" onClick={outline ? outlineExample : example}>
        {outline ? t('试用提纲示例', 'Try a Markdown outline') : t('试用 Mermaid 示例', 'Try a Mermaid example')}</Button>
      {!outline && <Button className="diagram-source-example" onClick={erExample}>{t('试用 ER 图示例', 'Try an ER diagram')}</Button>}
      {!outline && <Button className="diagram-source-example" onClick={sequenceExample}>{t('试用时序图示例', 'Try a sequence diagram')}</Button>}
    </div>}
    {mode === 'branch' && !structured && <p className="muted">{t('首行是起点，其余步骤从它分支。', 'The first step branches to all the remaining steps.')}</p>}
    {count > 24 && <p className="error-text" role="alert">{t('每次可生成 2 至 24 项。', 'Enter 2 to 24 steps at a time.')}</p>}
    {count > 1 && !valid && count <= 24 && <p className="error-text" role="alert">{t('请缩短文字或减少步骤。', 'Shorten the labels or reduce the number of steps.')}</p>}
    {issue && <p className="error-text" id="diagram-source-error" role="alert">{lineMessage(issue)}</p>}
    {preview && <section className="diagram-workflow-preview diagram-source-preview" ref={previewRef} tabIndex={-1}
      aria-label={previewName}>
      {sequence ? <SequencePreview summary={summary} image={image} /> : <>
        <div className="diagram-workflow-summary">{summary}</div>{image}
      </>}
      {mermaidKind === 'gantt' && <p>{t('任务将导入为可编辑表格。日期保留原文，不会计算依赖关系。',
        'Tasks import as an editable table. Dates are kept as written and dependencies are not calculated.')}</p>}
      {preview.outline && <OutlinePreview outline={preview.outline} />}
      {preview.notes.length > 0 && <details className="diagram-workflow-issues">
        <summary>{t('导入说明', 'Import notes')} ({preview.notes.length})</summary>
        <ul>{preview.notes.map((note) => <li key={note.code + ':' + note.line}>{lineMessage(note)}</li>)}</ul>
      </details>}
    </section>}
    {busy && (laidOut && layoutProgress ? <Loader phase={layoutProgress.phase} startedAt={layoutProgress.startedAt}>
      {describeLayoutProgress(t, layoutFormat, layoutProgress.phase)}
    </Loader> :
      <WaitProgress label={t('正在生成预览…', 'Preparing preview…')} />)}
    <div className="dialog-actions"><Button onClick={close}>{t('取消', 'Cancel')}</Button>
      {structured ? preview ?
        <Button icon={Workflow} onClick={() => add(preview.objects)} variant="primary">{laidOut || uml || schedule ? t('插入图稿', 'Insert drawing') : outline ? t('插入思维导图', 'Insert mind map') : sequence ? t('插入时序图', 'Insert sequence diagram') : er ? t('插入 ER 图', 'Insert ER diagram') : t('插入流程图', 'Insert flowchart')}</Button> :
        <Button icon={Workflow} onClick={review} disabled={busy || (!text.trim() && !fileName) || ['sourceSize', 'postgresSize'].includes(issue?.code)} variant="primary">
          {busy ? t('正在生成预览…', 'Preparing preview…') : t('检查并预览', 'Review and preview')}</Button> :
        <Button onClick={() => add(buildFlow(labels, mode === 'branch'))} disabled={!valid || Boolean(issue)} variant="primary">{t('生成图形', 'Build diagram')}</Button>}
    </div>
  </Dialog>;
}
