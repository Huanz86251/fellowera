import { isCompositionKey } from '../shared/keyboard.js';
import { webLocale } from '../app/web-locales.js';
import shortcutCopy from './shortcuts-copy.json' with { type: 'json' };
import definitionCopy from './definition-navigation-copy.json' with { type: 'json' };

export const latexShortcutGroups = {
  common: ['常用', 'Common'],
  edit: ['编辑', 'Edit'],
  find: ['查找与跳转', 'Find and navigate'],
  view: ['视图与缩放', 'View and zoom'],
  review: ['审阅', 'Review'],
  files: ['文件栏', 'File rail'],
};

export const latexShortcuts = [
  { id: 'compile', command: 'compile', scope: 'global', group: 'common',
    label: ['编译项目', 'Compile project'], windows: 'Control+Enter', mac: 'Meta+Enter' },
  { id: 'save-compile', command: 'compile', scope: 'global', group: 'common', isNew: true,
    label: ['保存草稿并编译', 'Save draft and compile'], windows: 'Control+S', mac: 'Meta+S' },
  { id: 'tool-finder', command: 'tool-finder', scope: 'global', group: 'common',
    label: ['查找 LaTeX 工具', 'Find LaTeX tools'], windows: 'Alt+/', mac: 'Alt+/' },
  { id: 'command-palette', command: 'tool-finder', scope: 'global', group: 'common', isNew: true,
    label: ['查找 LaTeX 工具', 'Find LaTeX tools'], windows: 'Control+K', mac: 'Meta+K' },
  { id: 'keyboard-shortcuts', command: 'keyboard-shortcuts', scope: 'global', group: 'common', isNew: true,
    label: ['键盘快捷键', 'Keyboard shortcuts'], windows: 'Control+Shift+/', mac: 'Meta+Shift+/' },
  { id: 'source-undo', command: 'source-undo', scope: 'editor', group: 'edit', native: true,
    label: ['撤销编辑', 'Undo edit'], windows: 'Control+Z', mac: 'Meta+Z' },
  { id: 'source-redo', command: 'source-redo', scope: 'editor', group: 'edit', native: true,
    label: ['重做编辑', 'Redo edit'], windows: 'Control+Y', mac: 'Meta+Shift+Z' },
  { id: 'source-redo-alternative', command: 'source-redo', scope: 'editor', group: 'edit', native: true,
    label: ['重做编辑', 'Redo edit'], windows: 'Control+Shift+Z' },
  { id: 'source-bold', command: 'source-bold', scope: 'editor', group: 'edit', native: true,
    label: ['加粗', 'Bold'], windows: 'Control+B', mac: 'Meta+B' },
  { id: 'source-emphasis', command: 'source-emphasis', scope: 'editor', group: 'edit', native: true,
    label: ['强调文字', 'Emphasize text'], windows: 'Control+I', mac: 'Meta+I' },
  { id: 'source-formula', command: 'source-formula', scope: 'editor', group: 'edit', native: true,
    label: ['公式编辑器', 'Formula editor'], windows: 'Alt+M', mac: 'Control+M' },
  { id: 'source-completion', command: 'source-completion', scope: 'editor', group: 'edit', native: true,
    label: ['显示源码补全', 'Show source completions'], windows: 'Control+Space', mac: 'Control+Space' },
  { id: 'source-toggle-comment', command: 'source-toggle-comment', scope: 'editor', group: 'edit', native: true,
    label: ['切换 TeX 注释', 'Toggle TeX comment'], windows: 'Control+/', mac: 'Meta+/' },
  { id: 'source-spelling', command: 'source-spelling', scope: 'editor', group: 'edit', native: true,
    label: ['拼写建议', 'Spelling suggestions'], windows: 'Alt+Enter', mac: 'Alt+Enter' },
  { id: 'pdf-undo', command: 'pdf-undo', scope: 'pdf', group: 'edit', native: true,
    label: ['撤销编辑', 'Undo edit'], windows: 'Control+Z', mac: 'Meta+Z' },
  { id: 'pdf-redo', command: 'pdf-redo', scope: 'pdf', group: 'edit', native: true,
    label: ['重做编辑', 'Redo edit'], windows: 'Control+Y', mac: 'Meta+Shift+Z' },
  { id: 'pdf-redo-alternative', command: 'pdf-redo', scope: 'pdf', group: 'edit', native: true,
    label: ['重做编辑', 'Redo edit'], windows: 'Control+Shift+Z', mac: 'Meta+Y' },
  { id: 'pdf-inline-apply', command: 'pdf-inline-apply', scope: 'pdf-inline', group: 'edit', native: true,
    label: ['应用', 'Apply'], windows: 'Control+Enter', mac: 'Meta+Enter' },
  { id: 'pdf-inline-cancel', command: 'pdf-inline-cancel', scope: 'pdf-inline', group: 'edit', native: true,
    label: ['取消', 'Cancel'], windows: 'Escape', mac: 'Escape' },
  { id: 'pdf-inline-formula', command: 'pdf-inline-formula', scope: 'pdf-inline', group: 'edit', native: true,
    label: ['公式编辑器', 'Formula editor'], windows: 'Control+Space', mac: 'Meta+Space' },
  { id: 'source-find', command: 'source-find', scope: 'editor', group: 'find', native: true,
    label: ['查找或替换', 'Find or replace'], windows: 'Control+F', mac: 'Meta+F' },
  { id: 'source-find-next', command: 'source-find-next', scope: 'editor', group: 'find', native: true,
    label: ['下一个匹配项', 'Next match'], windows: 'F3', mac: 'F3' },
  { id: 'source-find-next-alternative', command: 'source-find-next', scope: 'editor', group: 'find', native: true,
    label: ['下一个匹配项', 'Next match'], windows: 'Control+G', mac: 'Meta+G' },
  { id: 'source-find-previous', command: 'source-find-previous', scope: 'editor', group: 'find', native: true,
    label: ['上一个匹配项', 'Previous match'], windows: 'Shift+F3', mac: 'Shift+F3' },
  { id: 'source-find-previous-alternative', command: 'source-find-previous', scope: 'editor', group: 'find', native: true,
    label: ['上一个匹配项', 'Previous match'], windows: 'Control+Shift+G', mac: 'Meta+Shift+G' },
  { id: 'find-project', command: 'find-project', scope: 'global', group: 'find',
    label: ['搜索项目文件', 'Search project files'], windows: 'Control+Shift+F', mac: 'Meta+Shift+F' },
  { id: 'replace-project', command: 'replace-project', scope: 'global', group: 'find',
    label: ['跨文件替换', 'Replace in project'], windows: 'Control+Shift+H', mac: 'Meta+Shift+H' },
  { id: 'go-to-line', command: 'go-to-line', scope: 'editor', group: 'find', isNew: true, native: true,
    label: ['跳转到行', 'Go to line'], windows: 'Control+Shift+L', mac: 'Meta+Shift+L' },
  { id: 'source-definition', command: 'source-definition', scope: 'editor', group: 'find', native: true,
    label: ['跳到定义', 'Jump to definition'], windows: 'Control+Shift+Enter', mac: 'Meta+Shift+Enter' },
  { id: 'next-diagnostic', command: 'next-diagnostic', scope: 'editor', group: 'find', native: true,
    label: ['下一个诊断', 'Next diagnostic'], windows: 'F8', mac: 'F8' },
  { id: 'previous-diagnostic', command: 'previous-diagnostic', scope: 'editor', group: 'find', isNew: true, native: true,
    label: ['上一个诊断', 'Previous diagnostic'], windows: 'Shift+F8', mac: 'Shift+F8' },
  { id: 'review', command: 'review', scope: 'global', group: 'review', isNew: true,
    label: ['审阅批注', 'Review comments'], windows: 'Control+J', mac: 'Meta+J' },
  { id: 'source-zoom-in', command: 'source-zoom-in', scope: 'editor', group: 'view', isNew: true,
    label: ['放大源码', 'Zoom in source'], windows: 'Control+=', mac: 'Meta+=' },
  { id: 'source-zoom-out', command: 'source-zoom-out', scope: 'editor', group: 'view', isNew: true,
    label: ['缩小源码', 'Zoom out source'], windows: 'Control+-', mac: 'Meta+-' },
  { id: 'source-zoom-reset', command: 'source-zoom-reset', scope: 'editor', group: 'view', isNew: true,
    label: ['恢复 100%', 'Reset to 100%'], windows: 'Control+0', mac: 'Meta+0' },
  { id: 'source-fold', command: 'source-fold', scope: 'editor', group: 'view', isNew: true, native: true,
    label: ['折叠源码区块', 'Fold source block'], windows: 'Control+Shift+[', mac: 'Meta+Shift+[' },
  { id: 'source-unfold', command: 'source-unfold', scope: 'editor', group: 'view', isNew: true, native: true,
    label: ['展开源码区块', 'Unfold source block'], windows: 'Control+Shift+]', mac: 'Meta+Shift+]' },
  { id: 'pdf-zoom-in', command: 'pdf-zoom-in', scope: 'pdf', group: 'view', isNew: true,
    label: ['放大 PDF', 'Zoom in PDF'], windows: 'Control+=', mac: 'Meta+=' },
  { id: 'pdf-zoom-out', command: 'pdf-zoom-out', scope: 'pdf', group: 'view', isNew: true,
    label: ['缩小 PDF', 'Zoom out PDF'], windows: 'Control+-', mac: 'Meta+-' },
  { id: 'pdf-fit-width', command: 'pdf-fit-width', scope: 'pdf', group: 'view', isNew: true,
    label: ['适合宽度', 'Fit width'], windows: 'Control+0', mac: 'Meta+0' },
  { id: 'pdf-previous-page', command: 'pdf-previous-page', scope: 'pdf', group: 'view', isNew: true,
    label: ['上一页', 'Previous page'], windows: 'PageUp', mac: 'PageUp' },
  { id: 'pdf-next-page', command: 'pdf-next-page', scope: 'pdf', group: 'view', isNew: true,
    label: ['下一页', 'Next page'], windows: 'PageDown', mac: 'PageDown' },
  { id: 'pdf-first-page', command: 'pdf-first-page', scope: 'pdf', group: 'view', isNew: true,
    label: ['第一页', 'First page'], windows: 'Home', mac: 'Home' },
  { id: 'pdf-last-page', command: 'pdf-last-page', scope: 'pdf', group: 'view', isNew: true,
    label: ['最后一页', 'Last page'], windows: 'End', mac: 'End' },
  { id: 'source-pdf-peek', command: 'source-pdf-peek', scope: 'editor', group: 'view', native: true,
    label: ['就地查看 PDF', 'Peek at PDF'], windows: 'Alt+Shift+P', mac: 'Alt+Shift+P' },
  { id: 'next-pane', command: 'next-pane', scope: 'global', group: 'view', native: true,
    label: ['下一个面板', 'Next pane'], windows: 'F6', mac: 'F6' },
  { id: 'previous-pane', command: 'previous-pane', scope: 'global', group: 'view', native: true,
    label: ['上一个面板', 'Previous pane'], windows: 'Shift+F6', mac: 'Shift+F6' },
  { id: 'resize-pane-left', command: 'resize-pane', scope: 'splitter', group: 'view', native: true,
    label: ['调整面板宽度', 'Resize pane'], windows: 'ArrowLeft', mac: 'ArrowLeft' },
  { id: 'resize-pane-right', command: 'resize-pane', scope: 'splitter', group: 'view', native: true,
    label: ['调整面板宽度', 'Resize pane'], windows: 'ArrowRight', mac: 'ArrowRight' },
  { id: 'resize-pane-left-large', command: 'resize-pane-large', scope: 'splitter', group: 'view', native: true,
    label: ['大幅调整面板宽度', 'Resize pane in larger steps'], windows: 'Shift+ArrowLeft', mac: 'Shift+ArrowLeft' },
  { id: 'resize-pane-right-large', command: 'resize-pane-large', scope: 'splitter', group: 'view', native: true,
    label: ['大幅调整面板宽度', 'Resize pane in larger steps'], windows: 'Shift+ArrowRight', mac: 'Shift+ArrowRight' },
  { id: 'minimum-pane-width', command: 'minimum-pane-width', scope: 'splitter', group: 'view', native: true,
    label: ['最小面板宽度', 'Minimum pane width'], windows: 'Home', mac: 'Home' },
  { id: 'maximum-pane-width', command: 'maximum-pane-width', scope: 'splitter', group: 'view', native: true,
    label: ['最大面板宽度', 'Maximum pane width'], windows: 'End', mac: 'End' },
  { id: 'toggle-pane', command: 'toggle-pane', scope: 'splitter', group: 'view', native: true,
    label: ['展开或收起面板', 'Expand or collapse pane'], windows: 'Enter', mac: 'Enter' },
  { id: 'add-comment', command: 'add-comment', scope: 'editor', group: 'review', isNew: true, requiresSelection: true,
    label: ['添加批注', 'Add comment'], windows: 'Control+Shift+C', mac: 'Meta+Shift+C' },
  { id: 'source-open-cloud-comment', command: 'source-open-cloud-comment', scope: 'editor', group: 'review', native: true,
    label: ['打开云端批注', 'Open cloud comment'], windows: 'Alt+Shift+Enter', mac: 'Alt+Shift+Enter' },
  { id: 'pdf-evidence-selection', command: 'pdf-evidence-selection', scope: 'pdf', group: 'review', native: true, requiresSelection: true,
    label: ['询问这部分', 'Ask about this selection'], windows: 'Alt+Shift+Q', mac: 'Alt+Shift+Q' },
  { id: 'tree-rename', command: 'tree-rename', scope: 'tree', group: 'files', native: true,
    label: ['重命名', 'Rename'], windows: 'F2', mac: 'F2' },
  { id: 'tree-delete', command: 'tree-delete', scope: 'tree', group: 'files', native: true,
    label: ['删除', 'Delete'], windows: 'Delete', mac: 'Delete' },
  { id: 'tree-cut', command: 'tree-cut', scope: 'tree', group: 'files', native: true,
    label: ['剪切', 'Cut'], windows: 'Control+X', mac: 'Meta+X' },
  { id: 'tree-copy', command: 'tree-copy', scope: 'tree', group: 'files', native: true,
    label: ['复制', 'Copy'], windows: 'Control+C', mac: 'Meta+C' },
  { id: 'tree-paste', command: 'tree-paste', scope: 'tree', group: 'files', native: true,
    label: ['粘贴', 'Paste'], windows: 'Control+V', mac: 'Meta+V' },
  { id: 'tree-close-actions', command: 'tree-close-actions', scope: 'tree', group: 'files', native: true,
    label: ['关闭文件操作', 'Close file actions'], context: ['文件操作菜单打开时', 'When file actions are open'],
    windows: 'Escape', mac: 'Escape' },
];

export function latexShortcutText(locale, key) {
  const { id } = webLocale(locale);
  return shortcutCopy[id]?.[key] ?? (key === 'Jump to definition' ? definitionCopy[id]?.[key] : undefined);
}

export function latexShortcutPlatform(navigator = globalThis.navigator) {
  return /^mac/i.test(navigator?.userAgentData?.platform || navigator?.platform || '') ? 'mac' : 'windows';
}

export function latexShortcutLabel(id) {
  return latexShortcuts.find((shortcut) => shortcut.id === id).label;
}

export function latexGoToLinePhrases(t) {
  return { 'Go to line': t(...latexShortcutLabel('go-to-line')), go: t('跳转', 'Go') };
}

export function latexShortcutKeys(command, platform = latexShortcutPlatform()) {
  return latexShortcuts.filter((shortcut) => shortcut.command === command).map((shortcut) => shortcut[platform]).filter(Boolean);
}

export function formatLatexShortcut(key) {
  return key.replace('Control+', 'Ctrl+').replace('Meta+', '⌘+');
}

export function latexShortcutHint(commands, t, { platform = latexShortcutPlatform(), locale = 'en' } = {}) {
  const names = Array.isArray(commands) ? commands : [commands];
  const shortcuts = latexShortcuts.filter((shortcut) => names.includes(shortcut.command) && shortcut[platform]);
  const keys = [...new Set(shortcuts.map((shortcut) => formatLatexShortcut(shortcut[platform])))];
  const scopes = new Set(shortcuts.map((shortcut) => shortcut.scope));
  if (scopes.size === 1 && scopes.has('editor')) {
    const scope = shortcuts.every((shortcut) => shortcut.requiresSelection)
      ? t('选中源码文字时', 'With source text selected') : t('焦点在源码中时', 'When source has focus');
    return { keys, scope };
  }
  if (scopes.size === 1 && scopes.has('pdf')) {
    const scope = shortcuts.every((shortcut) => shortcut.requiresSelection)
      ? latexShortcutText(locale, 'With PDF text selected') : t('焦点在 PDF 预览中时', 'When the PDF preview has focus');
    return { keys, scope };
  }
  if (scopes.size === 1 && scopes.has('pdf-inline')) return { keys, scope: latexShortcutText(locale, 'When editing in the PDF preview') };
  return { keys };
}

function searchText(value) {
  return value.normalize('NFKC').toLowerCase().replace(/\bcontrol\b/g, 'ctrl')
    .replace(/\b(?:command|meta)\b|⌘/g, 'cmd').replace(/\s*\+\s*/g, '+').trim();
}

export function findLatexShortcuts(query, t, platform = latexShortcutPlatform()) {
  const term = searchText(query);
  return latexShortcuts.filter(({ label, group, [platform]: key }) => {
    if (!key) return false;
    const chord = searchText(key);
    if (term.includes('+')) return chord === term || chord.startsWith(term.endsWith('+') ? term : term + '+');
    return [t(...label), ...label, t(...latexShortcutGroups[group]), chord].some((value) => searchText(value).includes(term));
  });
}

export function runLatexShortcut(event, commands, { blocked = false, platform = latexShortcutPlatform(), scope } = {}) {
  if (blocked || event.defaultPrevented || isCompositionKey(event) || event.getModifierState?.('AltGraph')) return;
  const target = event.target;
  if (target?.closest?.('dialog, [role="dialog"]')) return;
  const editable = target?.closest?.('input, select, textarea, [contenteditable]:not([contenteditable="false"])');
  const inSource = editable?.matches('.latex-source .cm-content');
  const pdf = scope === 'pdf';
  if (pdf && (target !== event.currentTarget || target !== target?.ownerDocument?.activeElement ||
      !target?.matches?.('.latex-stage'))) return;

  const key = event.code === 'Slash' || (event.shiftKey && event.key === '?') ? '/' : event.key;
  const normalizedKey = key?.length === 1 ? key.toUpperCase() : key;
  const stroke = [event.ctrlKey && 'Control', event.metaKey && 'Meta', event.altKey && 'Alt', event.shiftKey && 'Shift', normalizedKey]
    .filter(Boolean).join('+');
  const shortcut = latexShortcuts.find((entry) => !entry.native && entry[platform] === stroke &&
    (pdf ? entry.scope === 'pdf' : entry.scope === 'global' || (entry.scope === 'editor' && inSource)));
  if (editable && !inSource && (shortcut?.id !== 'command-palette' ||
      !editable.matches('.latex-source-find textarea, .latex-search-fields textarea, .latex-search-scope input'))) return;
  const command = shortcut && commands(shortcut.command);
  if (!command) return;
  const local = shortcut.scope !== 'global';
  if (local && command.reason) return;
  if (!local || event.repeat) event.preventDefault();
  if (!event.repeat && !command.reason) {
    const handled = command.runShortcut ? command.runShortcut(shortcut) : command.run();
    if (local && handled !== false) event.preventDefault();
  }
}
