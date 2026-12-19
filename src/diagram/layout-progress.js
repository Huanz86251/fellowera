// Browser-managed workers expose readiness, not byte counts. Use the
// component name while loading and keep the operation clock across phases.
export const layoutEngines = { d2: 'D2', graphviz: 'Graphviz', postgres: 'PostgreSQL', dbml: 'DBML' };

export function describeLayoutProgress(t, format, phase) {
  if (phase === 'loading') return layoutEngines[format] + ' · ' + t('正在加载…', 'Loading…');
  if (phase === 'layout' && format === 'd2') return t('正在启动本地 D2 引擎并排版…', 'Starting the local D2 engine and laying out the drawing…');
  if (phase === 'objects') return t('正在准备可编辑图稿…', 'Preparing the editable drawing…');
  if (phase === 'preview') return t('正在本机准备预览…', 'Preparing the preview on this device…');
  return t('正在本地读取图稿…', 'Reading the drawing locally…');
}
