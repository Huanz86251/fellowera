// CSV conversion and diagram import must recognize the same workflow keys.
export const workflowHeading = (value) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const aliases = {
  id: ['ID', 'Step ID', 'Process Step ID', 'Activity ID', '编号', '步骤编号', '流程步骤 ID', '节点ID', '工序编号', '工序 ID'],
  label: ['Title', 'Name', 'Label', 'Description', 'Step', 'Process Step Description', 'Task', '步骤', '步骤名称', '步骤说明', '流程步骤说明', '任务', '节点名称'],
  next: ['Next', 'Next ID', 'Next Step ID', 'Successor', '下一步', '后续步骤', '后续步骤 ID', '下一步编号', '下一步骤 ID'],
  role: ['Role', 'Owner', 'Department', 'Function', 'Lane', 'Swimlane', '部门', '角色', '负责人', '职能', '岗位', '泳道'],
  phase: ['Phase', 'Stage', 'Milestone', 'Timeline', '阶段', '流程阶段', '里程碑'],
  edgeLabel: ['Connector Label', 'Edge Label', 'Condition', 'Branch Label', '连线文字', '连线标签', '分支标签', '条件'],
  shape: ['Shape', 'Shape Type', '图形', '形状', '形状类型', '图形类型'],
};

export const workflowHeadings = Object.fromEntries(Object.entries(aliases).map(([field, names]) =>
  [field, new Set(names.map(workflowHeading))]));

export function workflowTargets(value, keys) {
  if (!value) return [];
  return keys.has(value) ? [value] : value.split(/[,，;；\r\n]+/u).map(key => key.trim()).filter(Boolean);
}
