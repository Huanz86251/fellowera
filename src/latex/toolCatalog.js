import { latexSearchView, searchTask } from '../app/search-tasks.js';
import { findToolNameInPhrase, prepareToolQuery, scoreToolNames } from '../shared/tool-search.js';
import { currencySearchTerms, searchMathChoices } from './mathPalette.js';
import { templateSearchTerms } from './templates.js';
import { liveRoomsEnabled } from './library.js';
import { latexShortcutLabel } from './shortcuts.js';

const project = ['项目', 'Project'];
const writing = ['写作', 'Writing'];
const preview = ['预览', 'Preview'];
const delivery = ['导出', 'Export'];
const stopWords = new Set('a an the to into this that there my me i want need can could please how do some it'.split(' '));
const fileTerms = new Set(['csv', 'docx', 'excel', 'tsv', 'word', 'xlsx']);

const catalogue = [
  ['compile', latexShortcutLabel('compile'), '重新编译|生成PDF|更新排版|生成预览|recompile|render document|generate pdf|build latex', preview],
  ['open-project', ['打开或导入项目', 'Open or import a project'], '项目列表|导入zip|打开文件夹|上传项目|open zip|open folder|upload project|project list', project],
  ['open-project-file', ['打开 ZIP / .tex', 'Open ZIP / .tex'], '选择项目文件|选取ZIP|choose project file|select tex file|upload tex file', project],
  ['overleaf', ['从 Overleaf 导入', 'Import from Overleaf'], 'Overleaf|Overleaf导入|Overleaf ZIP|import overleaf project|overleaf source zip|open overleaf', project],
  ['insert-asset', ['插入素材', 'Insert asset'], '插入附件|选择素材|素材文件|insert attachment|choose an asset', writing],
  ['go-to-line', latexShortcutLabel('go-to-line'), '定位行号|指定行|jump to line|seek line number', writing],
  ['source-find', latexShortcutLabel('source-find'), '查找替换当前文件|找本文件|find in current file|replace in source', writing],
  ['source-pdf-peek', latexShortcutLabel('source-pdf-peek'), '就地查看|当前段落排版|peek at compiled page|peek at pdf', preview],
  ['jump-to-pdf', ['定位到 PDF', 'Jump to PDF'], '源码定位到PDF|转到相应排版|show this source in the pdf', preview],
  ['undo', ['撤销', 'Undo'], '撤回编辑|撤回上一次修改|undo last change', writing],
  ['redo', ['重做', 'Redo'], '恢复上一次撤销|redo last change', writing],
  ['equations', ['公式模板', 'Equation templates'], '公式|插入公式|数学符号|求导|导数|积分|分数|矩阵|希腊字母|货币符号|公式编辑器|symbol picker|insert equation|math templates|derivative|d/dx|df/dx|dy/dx|integral|fraction|matrix|greek symbols|currency', writing],
  ['references', ['插入引用', 'Insert reference'], '参考文献|引文|论文引用|书目|参考书目|BibTeX|bibliography|citations|cite|literature|reference key', writing],
  ['table', ['粘贴或导入表格', 'Paste or import a table'], '表格|插入表格|单元格|电子表格|表格粘贴|Excel|xlsx|csv|tsv|spreadsheet|table cells|insert table|paste grid', writing],
  ['edit-pdf', ['编辑 PDF 文字', 'Edit PDF text'], '在预览上写|改字|直接编辑PDF|修改PDF正文|change pdf wording|edit rendered text|type on pdf|edit preview', preview],
  ['download-pdf', ['下载 PDF', 'Download PDF'], '导出PDF|输出PDF|保存PDF|下载排版结果|下载上次成功编译的 PDF|export pdf|save pdf|download output|download last successful pdf', delivery],
  ['download-source', ['下载源码 ZIP', 'Download source ZIP'], '备份|保存项目|导出项目|项目源码|下载工程|export project|project archive|project backup|save source', delivery],
  ['new-project', ['新建项目', 'New project'], '新建稿件|论文模板|空白模板|创建文档|starter|templates|create document|' + templateSearchTerms.join('|'), project],
  ['versions', ['本机版本', 'Local versions'], '版本历史|历史版本|恢复稿件|本地快照|version history|restore revision|local history|snapshot', project],
  ['find-project', latexShortcutLabel('find-project'), '全局搜索|查找源码|查找替换|搜所有文件|find and replace|search source|search all files|project wide search', project],
  ['replace-project', latexShortcutLabel('replace-project'), '跨文件替换|全局替换|replace across files|project wide replace', project],
  ['section', ['插入章节', 'Insert section'], '标题|小标题|摘要|引言|章节模板|heading|introduction|abstract|subsection', writing],
  ['figure', ['插入图片', 'Insert image'], '导入照片|插图|图注|图表|上传图片|picture|caption|figure|graphic|upload image', writing],
  ['word', ['导入 Word 文稿', 'Import Word manuscript'], '打开Word|导入docx|转换word|docx|word|microsoft word|convert manuscript', writing],
  ['layout', ['插入两栏内容', 'Insert two columns'], '分栏|双栏|左右排版|双列|two column|side by side content|multicolumn', writing],
  ['preview', ['显示 PDF 预览', 'Show PDF preview'], '打开预览|切到右边|右侧|show preview|preview pane|show rendered document', preview],
  ['source', ['显示源码编辑器', 'Show source editor'], '打开源码|切到左边|左侧|show source|back to code|source pane|edit latex', writing],
  ['find-pdf', ['在 PDF 中查找', 'Find in PDF'], '搜索PDF|查找排版文字|搜正文|find rendered text|search pdf|search preview', preview],
  ['bookmarks', ['PDF 书签', 'PDF bookmarks'], 'PDF目录|跳到章节|预览目录|pdf outline|outline|table of contents', preview],
  ['locate', ['点选 PDF 定位源码', 'Locate source from PDF'], '点PDF找代码|跳回源码|同步定位|查找源码行|SyncTeX|reverse search|find corresponding code', preview],
  ['log', ['查看编译日志', 'Open compilation log'], '报错|编译错误|编译出错|警告|找错误|error log|compile errors|diagnostics|warnings|failed', preview],
  ['check', ['文稿检查', 'Check manuscript'], '检查论文|文稿体检|检查引用|字数|word count|check citations|manuscript review', writing],
  ['collaboration', ['实时协作', 'Live collaboration'], 'share latex project|collaborate|coauthor|invite|协作|邀请', project],
  ['share', ...(liveRoomsEnabled
    ? [['共享项目', 'Share project'], '协作|邀请|房间|发给同事|共享链接|collaboration|room|invite|share link']
    : [['离线审阅', 'Offline review'], '审阅 ZIP|收回审阅修改|review ZIP|return ZIP|review returned changes']), project],
  ['review', latexShortcutLabel('review'), '注释|评论|审阅|批注|discussion|annotations|comments', writing],
  ['add-comment', latexShortcutLabel('add-comment'), '选区批注|新建批注|new comment|comment on selection|annotate source', writing],
  ['assistant-review', ['AI 助手', 'AI assistant'], 'Claude|ChatGPT|Chat GPT|MCP|MCP setup|AI|AI助手|AI审阅|AI协作|AI review|connect Claude|connect ChatGPT', project],
  ['mcp', ['MCP', 'MCP'], '连接AI|AI宿主|AI任务|项目AI连接|ai host|connect an ai host|ai tasks|project ai connection', project],
  ['submission', ['准备投稿 ZIP', 'Prepare submission ZIP'], '提交论文|打包投稿|投稿文件|manuscript submission|journal zip|submit paper', delivery],
  ['compiler-settings', ['编译设置', 'Compiler settings'], '编译器|引擎|xelatex|pdflatex|lualatex|compiler|engine|packages', project],
  ['editor-settings', ['编辑器设置', 'Editor settings'], '代码字号|源码字体|换行|拼写|editor font|word wrap|editor preferences', writing],
  ['keyboard-shortcuts', latexShortcutLabel('keyboard-shortcuts'), '热键|按键|hotkeys|key bindings|key commands', project],
];

export function findLatexTools(commands, input, t) {
  const trimmed = input.trim();
  const phrase = trimmed.replace(/^where (?:can|do) i find\s+/i, '');
  const query = prepareToolQuery(phrase, stopWords);
  const fileTokens = new Set((query.text.match(/[a-z][a-z0-9]+/g) ?? []).filter((term) => fileTerms.has(term)));
  const math = phrase ? searchMathChoices(phrase) : [];
  const directMath = math.some(({ sample }) => sample === phrase) ||
    (math.length > 0 && /^\\[a-zA-Z]+$/.test(phrase));
  const currencyTerm = findToolNameInPhrase(phrase, currencySearchTerms);
  if (!query.text && trimmed && !directMath) return [];
  const task = query.text && searchTask(query, phrase);
  if (task === 'latex-to-word') return [];
  const view = task === 'latex-workbench' && latexSearchView(query);
  const command = view === 'collaboration' ? commands.collaboration ? 'collaboration' : liveRoomsEnabled ? 'share' : null
    : view === 'overleaf' ? 'overleaf'
      : view === 'review' && !/\b(?:zip|offline|records|returned|manuscript)\b/u.test(query.text) ? 'assistant-review'
        : ({ 'latex-citations': 'references', 'latex-word-import': 'word', 'latex-templates': 'new-project',
          'latex-zip-to-pdf': 'open-project-file' })[task];
  const matches = [];
  for (const [id, label, aliases, group] of catalogue) {
    const target = commands[id];
    if (!target) continue;
    const names = [...label];
    for (const name of [target.displayLabel, t?.(...label)]) {
      if (name && !names.includes(name)) names.push(name);
    }
    let score = trimmed ? (query.text ? scoreToolNames(query, names, aliases) : undefined) : 0;
    let targetQuery = phrase;
    if (id === command) score = -1;
    if (id === 'equations') {
      if (directMath) score = 1;
      else if (currencyTerm) {
        score ??= 6;
        targetQuery = currencyTerm;
      }
    }
    if (score === undefined && fileTokens.size && aliases.split('|').some((alias) => fileTokens.has(alias.toLowerCase()))) {
      score = 7;
    }
    if (score !== undefined) matches.push({ id, label, group, ...target, score, query: targetQuery });
  }
  return matches.sort((a, b) => a.score - b.score || Number(Boolean(a.reason)) - Number(Boolean(b.reason)));
}
