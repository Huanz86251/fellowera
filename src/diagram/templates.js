import { boxItem, diagramDefaults, edgeItem, groupSelection, throughPort } from './model.js';
import { makeSwimlanePool } from './swimlanes.js';

const tint = {
  mint: '#e7f5ee', blue: '#eaf1ff', amber: '#fff4d9', violet: '#f3edff', rose: '#fcebef', neutral: '#f3f5f8',
  none: 'none',
};
const ink = { mint: '#246650', blue: '#245493', amber: '#7a521d', violet: '#63419a', rose: '#873a55', neutral: '#40536a', none: '#5b6c7f' };

export const templateCategories = [
  ['workflows', '流程与判断', 'Workflows'], ['structures', '结构与分支', 'Structures'],
  ['reports', '汇报与研究', 'Reports & research'],
];
const categories = {
  branch: 'structures', organization: 'structures', architecture: 'structures', network: 'structures',
  experiment: 'reports', literature: 'reports', timeline: 'reports',
};

// Nodes use column, row coordinates, a shape ID and an editable bilingual label.
export const diagramTemplates = [
  { id: 'three-step', name: ['三步流程', 'Three-step pipeline'], description: ['输入、处理和输出', 'Input, processing and output'],
    nodes: [[0, 0, 'parallelogram', '输入', 'Input', 'blue'], [1, 0, 'rounded', '处理', 'Process', 'mint'], [2, 0, 'document', '输出', 'Output', 'violet']],
    links: [[0, 1], [1, 2]] },
  { id: 'branch', name: ['分支树', 'Branching tree'], description: ['一个主题，展开两个分支', 'A topic with two branches'],
    nodes: [[1, 0, 'rounded', '主题', 'Topic', 'mint'], [.5, 1, 'rectangle', '分支一', 'Branch one', 'blue'], [1.5, 1, 'rectangle', '分支二', 'Branch two', 'violet']],
    links: [[0, 1, '', '', 'vertical'], [0, 2, '', '', 'vertical']] },
  { id: 'approval', name: ['审批流程', 'Approval flow'], description: ['有通过和退回两个出口', 'Approval and return paths'],
    nodes: [[0, 0, 'terminator', '提交', 'Submit', 'blue'], [1, 0, 'diamond', '通过？', 'Approve?', 'amber'],
      [2, 0, 'document', '办结归档', 'File record', 'mint'], [1, 1, 'rounded', '退回修改', 'Return for edits', 'rose']],
    links: [[0, 1], [1, 2, '通过', 'Yes'], [1, 3, '退回', 'No', 'vertical']] },
  { id: 'data', name: ['数据处理管线', 'Data pipeline'], description: ['数据采集、清洗、分析和报告', 'Collect, clean, analyze and report'],
    nodes: [[0, 0, 'database', '源数据', 'Source data', 'blue'], [1, 0, 'predefined', '清洗与校验', 'Clean and validate', 'mint'],
      [2, 0, 'rounded', '分析', 'Analyze', 'violet'], [3, 0, 'document', '导出报告', 'Report', 'amber']],
    links: [[0, 1], [1, 2], [2, 3]] },
  { id: 'experiment', name: ['实验步骤', 'Experimental workflow'], description: ['处理组与对照组汇合比较', 'Compare treatment and control'],
    nodes: [[1, 0, 'rounded', '样本准备', 'Prepare samples', 'neutral'], [.5, 1, 'rectangle', '处理组', 'Treatment', 'blue'],
      [1.5, 1, 'rectangle', '对照组', 'Control', 'violet'], [1, 2, 'rounded', '测量与比较', 'Measure and compare', 'mint']],
    links: [[0, 1, '', '', 'vertical'], [0, 2, '', '', 'vertical'], [1, 3, '', '', 'vertical'], [2, 3, '', '', 'vertical']] },
  { id: 'organization', name: ['组织架构', 'Organization chart'], description: ['负责人、部门和岗位', 'Lead, departments and teams'],
    nodes: [[1.5, 0, 'rounded', '负责人', 'Team lead', 'mint'], [.5, 1, 'rectangle', '项目管理', 'Projects', 'blue'],
      [2.5, 1, 'rectangle', '运营管理', 'Operations', 'violet'], [0, 2, 'rectangle', '研发', 'Engineering', 'neutral'],
      [1, 2, 'rectangle', '测试', 'Quality', 'neutral'], [2, 2, 'rectangle', '财务', 'Finance', 'neutral'], [3, 2, 'rectangle', '服务', 'Support', 'neutral']],
    links: [[0, 1, '', '', 'vertical', false], [0, 2, '', '', 'vertical', false], [1, 3, '', '', 'vertical', false],
      [1, 4, '', '', 'vertical', false], [2, 5, '', '', 'vertical', false], [2, 6, '', '', 'vertical', false]] },
  { id: 'architecture', name: ['系统架构', 'System architecture'], description: ['前端、接口和后台数据层', 'Client, API and storage layers'],
    nodes: [[0, .5, 'rounded', '前端', 'Client', 'blue'], [1, .5, 'rounded', '接口服务', 'API service', 'mint'],
      [2, 0, 'database', '主数据库', 'Database', 'violet'], [2, 1, 'rounded', '缓存', 'Cache', 'amber']],
    links: [[0, 1], [1, 2, '', '', 'horizontal'], [1, 3, '', '', 'horizontal']] },
  { id: 'swimlanes', name: ['泳道流程', 'Swimlane workflow'], description: ['两个岗位之间的交接', 'A handoff between two roles'],
    nodes: [[0, 0, 'rounded', '提交单据', 'Submit receipts', 'blue'], [1, 0, 'rounded', '发起审批', 'Send for approval', 'blue'],
      [1, 1, 'rounded', '核对金额', 'Verify amount', 'violet'], [2, 1, 'rounded', '登记付款', 'Record payment', 'mint']],
    links: [[0, 1], [1, 2, '', '', 'vertical'], [2, 3]] },
  { id: 'cycle', name: ['持续改进循环', 'Improvement cycle'], description: ['计划、执行、检查与改进', 'Plan, do, check and act'],
    nodes: [[0, 0, 'rounded', '计划', 'Plan', 'blue'], [1, 0, 'rounded', '执行', 'Do', 'mint'],
      [1, 1, 'rounded', '检查', 'Check', 'amber'], [0, 1, 'rounded', '改进', 'Act', 'violet']],
    links: [[0, 1], [1, 2, '', '', 'vertical'], [2, 3], [3, 0, '', '', 'vertical']] },
  { id: 'troubleshooting', name: ['故障排查', 'Troubleshooting'], description: ['检查、判断和升级处理', 'Check, decide and escalate'],
    nodes: [[0, 0, 'terminator', '发现故障', 'Issue found', 'rose'], [1, 0, 'diamond', '已复现？', 'Reproduced?', 'amber'],
      [2, 0, 'rounded', '定位原因', 'Find cause', 'mint'], [1, 1, 'document', '收集证据', 'Gather evidence', 'blue'],
      [2, 1, 'rounded', '升级处理', 'Escalate', 'violet']],
    links: [[0, 1], [1, 2, '是', 'Yes'], [1, 3, '否', 'No', 'vertical'], [3, 4]] },
  { id: 'literature', name: ['文献筛选', 'Study screening'], description: ['检索、筛选、评估与纳入', 'Identify, screen, assess and include'],
    nodes: [[0, 0, 'document', '检索记录', 'Records found', 'blue'], [0, 1, 'rectangle', '标题与摘要', 'Title and abstract', 'mint'],
      [1, 1, 'rectangle', '记录排除', 'Records excluded', 'rose'], [0, 2, 'rectangle', '评估全文', 'Full-text review', 'violet'],
      [1, 2, 'rectangle', '全文排除', 'Full texts excluded', 'rose'], [0, 3, 'terminator', '纳入分析', 'Studies included', 'blue']],
    links: [[0, 1, '', '', 'vertical'], [1, 2], [1, 3, '', '', 'vertical'], [3, 4], [3, 5, '', '', 'vertical']] },
  { id: 'network', name: ['网络拓扑', 'Network topology'], description: ['上游、路由和连接设备', 'Internet, router and devices'],
    nodes: [[1, 0, 'cloud', '互联网', 'Internet', 'blue'], [1, 1, 'router', '', '', 'mint'],
      [0, 2, 'laptop', '', '', 'violet'], [1, 2, 'server', '', '', 'amber'], [2, 2, 'phone', '', '', 'neutral', 50, 80]],
    links: [[0, 1, '', '', 'vertical', false], [1, 2, '', '', 'vertical', false], [1, 3, '', '', 'vertical', false], [1, 4, '', '', 'vertical', false]] },
  { id: 'timeline', name: ['项目时间线', 'Project timeline'], description: ['列出四个连续里程碑', 'Four milestones in sequence'],
    nodes: [[0, 0, 'flag', '立项', 'Kickoff', 'blue'], [1, 0, 'note', '设计', 'Design', 'amber'],
      [2, 0, 'rounded', '试运行', 'Pilot', 'violet'], [3, 0, 'terminator', '交付', 'Launch', 'mint']],
    links: [[0, 1], [1, 2], [2, 3]] },
  { id: 'service', name: ['客户服务路径', 'Customer service'], description: ['受理、解决和后续回访', 'Intake, resolution and follow-up'],
    nodes: [[0, 0, 'speech', '提交问题', 'Submit request', 'blue'], [1, 0, 'rounded', '分类与分配', 'Triage and assign', 'mint'],
      [2, 0, 'diamond', '已解决？', 'Resolved?', 'amber'], [3, 0, 'terminator', '回访结单', 'Follow up and close', 'violet'],
      [2, 1, 'rounded', '转专员', 'Escalate', 'rose']],
    links: [[0, 1], [1, 2], [2, 3, '是', 'Yes'], [2, 4, '否', 'No', 'vertical']] },
  { id: 'validation-block', category: 'workflows', framed: true,
    name: ['输入校验模块', 'Input validation module'], description: ['接收数据、判断格式并分流', 'Accept, validate and route incoming data'],
    nodes: [[0, 0, 'parallelogram', '接收数据', 'Receive data', 'blue'], [1, 0, 'diamond', '格式正确？', 'Valid format?', 'amber'],
      [2, 0, 'rounded', '进入下一步', 'Continue', 'mint'], [1, 1, 'note', '记录错误', 'Log errors', 'rose']],
    links: [[0, 1], [1, 2, '有效', 'Valid'], [1, 3, '需修改', 'Fix', 'vertical']] },
  { id: 'handoff-block', category: 'workflows', framed: true,
    name: ['审批交接模块', 'Approval handoff module'], description: ['核对凭证、签字确认、交给下一岗位', 'Check records, approve and hand off'],
    nodes: [[0, 0, 'document', '核对凭证', 'Check records', 'blue'], [1, 0, 'rounded', '签字确认', 'Sign off', 'mint'],
      [2, 0, 'parallelogram', '交给下一岗位', 'Hand off', 'violet']],
    links: [[0, 1], [1, 2]] },
  { id: 'retry-block', category: 'workflows', framed: true,
    name: ['异常重试模块', 'Retry module'], description: ['检查结果并在失败时回到处理步骤', 'Check results and return to the step on failure'],
    nodes: [[0, 0, 'rounded', '处理任务', 'Process task', 'blue'], [1, 0, 'diamond', '成功？', 'Succeeded?', 'amber'],
      [2, 0, 'terminator', '完成', 'Done', 'mint'], [0, 1, 'note', '修正后重试', 'Fix and retry', 'rose']],
    links: [[0, 1], [1, 2, '成功', 'Yes'], [1, 3, '失败', 'No', 'vertical'], [3, 0, '', '', 'vertical']] },
  { id: 'branch-block', category: 'structures', framed: true,
    name: ['主题分支模块', 'Topic branch module'], description: ['标题、两个分支和各自的要点', 'A heading, two branches and their details'],
    nodes: [[1, 0, 'rounded', '中心主题', 'Main topic', 'mint'],
      [.5, 1, 'rounded', '分支 A', 'Branch A', 'blue'], [1.5, 1, 'rounded', '分支 B', 'Branch B', 'violet'],
      [.5, 2, 'note', '补充具体内容', 'Add details', 'neutral'], [1.5, 2, 'note', '补充具体内容', 'Add details', 'neutral']],
    links: [[0, 1, '', '', 'vertical', false], [0, 2, '', '', 'vertical', false],
      [1, 3, '', '', 'vertical', false], [2, 4, '', '', 'vertical', false]] },
  { id: 'station-block', category: 'structures', framed: true,
    name: ['输入输出模块', 'Input and output module'], description: ['两路输入汇合后交到一个出口', 'Merge two inputs into one exit'],
    nodes: [[0, 0, 'parallelogram', '输入 A', 'Input A', 'blue'], [0, 1, 'parallelogram', '输入 B', 'Input B', 'violet'],
      [1, .5, 'rounded', '汇合处理', 'Combine inputs', 'mint'], [2, .5, 'parallelogram', '统一输出', 'One output', 'amber']],
    links: [[0, 2, '', '', 'horizontal'], [1, 2, '', '', 'horizontal'], [2, 3]] },
  { id: 'report-block', category: 'reports', framed: true,
    name: ['图文汇报卡', 'Picture and text report card'], description: ['图片位置、结论和下一步', 'Picture area, finding and next step'],
    nodes: [[0, .38, 'office-photo', '', '', 'blue', 184, 116],
      [1, 0, 'rounded', '主要发现', 'Main finding', 'mint', 202, 76],
      [1, .92, 'note', '下一步行动', 'Next action', 'amber', 202, 78]],
    links: [] },
  { id: 'check-block', category: 'reports', framed: true,
    name: ['检查清单卡', 'Checklist card'], description: ['为重复检查预留三条记录', 'Three checks for a recurring review'],
    nodes: [[0, 0, 'rounded', '☐ 材料齐全', '☐ Materials complete', 'blue', 236, 56],
      [0, .48, 'rounded', '☐ 已复核', '☐ Reviewed', 'mint', 236, 56],
      [0, .96, 'rounded', '☐ 可交付', '☐ Ready to deliver', 'violet', 236, 56]],
    links: [] },
  { id: 'sample-block', category: 'reports', framed: true,
    name: ['样本处理模块', 'Sample handling module'], description: ['可按批次复用的编号、处理和记录', 'Label, prepare and record each batch'],
    nodes: [[0, 0, 'rounded', '登记样本编号', 'Label samples', 'blue'], [1, 0, 'predefined', '处理与测量', 'Prepare and measure', 'mint'],
      [2, 0, 'document', '记录结果', 'Record results', 'violet']],
    links: [[0, 1], [1, 2]] },
].map((template) => ({ ...template, category: template.category ?? categories[template.id] ?? 'workflows' }));

export function buildTemplate(template, language) {
  const english = language === 'en';
  const nodes = template.nodes.map(([column, row, shape, zh, en, color, width = 167, height = 73], i) =>
    boxItem(i + 1, shape === 'text' ? 'text' : 'shape', shape, { x: 180 + column * 235 + (167 - width) / 2,
      y: 90 + row * 145, width, height }, { ...diagramDefaults, color: ink[color], fill: tint[color], weight: 2.5, fontSize: 18 }, english ? en : zh));
  const edges = template.links.map(([from, to, zh = '', en = '', axis, arrow = true], i) => {
    const a = nodes[from];
    const b = nodes[to];
    const vertical = axis === 'vertical';
    const increasing = vertical ? b.y > a.y : b.x > a.x;
    const sides = vertical ? ['bottom', 'top'] : ['right', 'left'];
    if (!increasing) sides.reverse();
    const source = throughPort(a, sides[0]);
    const target = throughPort(b, sides[1]);
    const edge = edgeItem(nodes.length + i + 1, [source.point, target.point], { ...diagramDefaults, color: '#4b6277', weight: 2.25 }, [], 0,
      arrow, axis ?? null);
    return { ...edge, from: source, to: target, label: english ? en : zh, fontSize: 15 };
  });
  if (template.id === 'swimlanes') {
    const id = nodes.length + edges.length + 1;
    const pool = makeSwimlanePool(boxItem(id, 'shape', 'swimlane', { x: 28, y: 26, width: 840, height: 320 },
      { ...diagramDefaults, weight: 2, fontSize: 18 }, english ? 'Expense approval' : '报销审批'),
      english ? ['Requester', 'Finance'] : ['申请人', '财务']);
    return [pool, ...nodes.map((item, index) => ({ ...item, lane: { pool: id, id: index < 2 ? 1 : 2 } })), ...edges];
  }
  if (!template.framed) return [...nodes, ...edges];
  const left = Math.min(...nodes.map(({ x }) => x)) - 28;
  const right = Math.max(...nodes.map(({ x, width }) => x + width)) + 28;
  const top = Math.min(...nodes.map(({ y }) => y)) - 50;
  const bottom = Math.max(...nodes.map(({ y, height }) => y + height)) + 28;
  const frame = { ...boxItem(nodes.length + edges.length + 1, 'shape', 'rounded',
    { x: left, y: top, width: right - left, height: bottom - top },
    { ...diagramDefaults, fill: '#f6f9fc', color: '#697f96', weight: 1.8, fontSize: 20 }, template.name[english ? 1 : 0]), groupFrame: true };
  const artwork = [frame, ...nodes, ...edges];
  return groupSelection(artwork, new Set(artwork.map(({ id }) => id)));
}
