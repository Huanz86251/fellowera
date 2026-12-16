import { figureMediaCopy } from './figureMediaCopy.js';
import { splitsSurrogatePair } from './sourceSyntax.js';
import { unclosedInlineMath } from './diagnosticSourceDetails.js';

const missingFileGuidance = ['请检查源码中的文件名和路径，或把缺少的文件加入项目。',
  'Check the filename and path in the source or add the missing file to the project.'];
const missingFontMetricsGuidance = ['请核对模板所需的字体包，或把缺少的字体度量文件加入项目。',
  'Check the template’s font package or add the missing font metrics files to the project.'];

const hints = {
  'figure-eps': [['EPS → PDF', 'EPS → PDF'], [figureMediaCopy('zh').eps, figureMediaCopy('en').eps]],
  'figure-raster': [['WebP / GIF / SVG / TIFF → PNG', 'WebP / GIF / SVG / TIFF → PNG'],
    [figureMediaCopy('zh').raster, figureMediaCopy('en').raster]],
  command: [
    ['未定义的命令', 'Undefined command'],
    ['检查命令拼写和导言区中的宏包。', 'Check the command spelling and the packages in the preamble.'],
  ],
  'command-expansion': [
    ['未定义的命令', 'Undefined command'],
    ['TeX 在展开一个宏时遇到了未定义的命令。请检查报错行调用的宏及其定义。', 'TeX found an undefined command while expanding a macro. Inspect the macro called on the reported line and its definition.'],
  ],
  package: [
    ['缺少文件或宏包', 'Missing file or package'],
    missingFileGuidance,
  ],
  'package-mirror-off': [
    ['缺少文件或宏包', 'Missing file or package'],
    ['打开公开 TeX 宏包镜像后重新编译，也可以把缺少的文件加入项目。', 'Retry with the public TeX package mirror enabled, or add the missing file to the project.'],
  ],
  'xe-package': [
    ['缺少文件或宏包', 'Missing file or package'],
    ['如果许可证允许，请将与 XeLaTeX 兼容的 .sty 或 .cls 文件及其依赖项放在主 .tex 文件旁。如果源码兼容 LuaLaTeX，也可切换到该编译器。',
      'If their licenses permit it, add XeLaTeX-compatible copies of the missing .sty or .cls file and its dependencies beside the main .tex file. Try LuaLaTeX if the source supports it.'],
  ],
  'xe-file': [
    ['缺少文件或宏包', 'Missing file or package'],
    missingFileGuidance,
  ],
  unicode: [
    ['有字符无法编译', 'Unsupported characters'],
    ['中文或某些 Unicode 字符可使用 XeLaTeX 或 LuaLaTeX，记得选用覆盖这些字符的字体。',
      'Use XeLaTeX or LuaLaTeX with a font that covers the required Unicode characters.'],
  ],
  'ctex-engine': [
    ['pdfLaTeX 无法使用这份稿件的 CTeX 字体配置', 'pdfLaTeX cannot use this CTeX font configuration'],
    ['切换到 XeLaTeX 或 LuaLaTeX 可使用 CTeX 的默认中文字体。', 'XeLaTeX and LuaLaTeX can use the default CTeX fonts.'],
  ],
  'cjk-engine': [
    ['检测到中文字符，pdfLaTeX 无法直接编译', 'pdfLaTeX cannot compile these Chinese characters directly'],
    ['请选用支持这些字符的字体，例如在导言区用 CTeX 配置中文字体。',
      'Choose a font that covers these characters, for example by configuring CTeX in the preamble.'],
  ],
  'fontspec-engine': [
    ['fontspec 需要 XeLaTeX 或 LuaLaTeX', 'fontspec requires XeLaTeX or LuaLaTeX'],
    ['请使用源码所需的编译器重新编译。', 'Use the engine required by the source and compile again.'],
  ],
  'xecjk-engine': [
    ['xeCJK 需要 XeLaTeX', 'xeCJK requires XeLaTeX'],
    ['请使用源码所需的编译器重新编译。', 'Use the engine required by the source and compile again.'],
  ],
  'dotted-main-filename': [
    ['主文件名含额外句点', 'Extra dots in the main filename'],
    ['如需保留文件名，可用桌面 XeLaTeX 编译。也可以为主文件及其配套文件改用同一名称主体，去掉扩展名前的额外句点。',
      'Use desktop XeLaTeX to keep this filename, or rename the main file and its paired files with the same stem and no extra dots.'],
  ],
  'lua-assets': [
    ['缺少 LuaLaTeX 资源', 'LuaLaTeX resources unavailable'],
    ['首次使用 LuaLaTeX 需要加载编译资源。恢复与网站的连接后，点击「编译」重试。',
      'LuaLaTeX needs its compiler resources on first use. Reconnect to this site and select Compile to retry.'],
  ],
  'fontspec-font': [
    ['找不到所需字体', 'Missing font'],
    ['请选择编译器可用的字体，或把获准使用的 .otf 或 .ttf 文件加入项目。使用项目字体时，请在 fontspec 中填写准确的文件名，并将 Path 设为相对于主 .tex 文件的目录。',
      'Choose a font available to the compiler or add a licensed .otf or .ttf font to the project. For a project font, use its exact filename and a fontspec Path relative to the main .tex file.'],
  ],
  font: [
    ['缺少字体度量文件', 'Missing font metrics'],
    missingFontMetricsGuidance,
  ],
  'xe-font-metrics': [
    ['缺少字体度量文件', 'Missing font metrics'],
    missingFontMetricsGuidance,
  ],
  reference: [
    ['引用未解析', 'Unresolved reference'],
    ['检查标签、引用键或 .bib 文件是否匹配。', 'Check the label, citation key or .bib file.'],
  ],
  brace: [
    ['结构未配对', 'Unmatched structure'],
    ['检查这一行及前面的花括号和环境。', 'Check braces and environments here and on the preceding lines.'],
  ],
  'text-underscore': [
    ['正文中的下划线', 'Underscore in text'],
    ['在普通正文或文件名中，用 \\_ 显示下划线。数学下标要放在公式中。', 'Use \\_ for an underscore in prose or a filename. Put mathematical subscripts in math mode.'],
  ],
  'text-ampersand': [
    ['和号用在了对齐环境之外', 'Ampersand outside alignment'],
    ['在正文中用 \\& 显示和号。在表格或对齐公式中，& 用于分列。', 'Use \\& for a literal ampersand. In tables and aligned equations, & separates columns.'],
  ],
  'extra-brace': [
    ['右花括号不配对', 'Unmatched closing brace'],
    ['向前检查是否漏写了左花括号。确认右花括号多余后，再删除它。', 'Look back for a missing opening brace. Remove the closing brace if it is extra.'],
  ],
  'environment-mismatch': [
    ['环境的开始和结束不配对', 'Mismatched environment'],
    ['检查 \\begin 和 \\end 的名称与顺序，并在文档结束前关闭仍打开的环境。', 'Check the names and order of \\begin and \\end. Close any open environment before the end of the document.'],
  ],
  bibliography: [
    ['参考文献生成失败', 'Bibliography failed'],
    ['pdfLaTeX 和 LuaLaTeX 可用项目里的 .bib 生成参考文献。已生成的同名 .bbl 也可导入主文件所在目录。',
      'pdfLaTeX and LuaLaTeX can build the bibliography from the project’s .bib files. You can also import an existing .bbl next to the main document.'],
  ],
  shell: [
    ['缺少外部生成文件', 'Missing generated file'],
    ['浏览器中无法运行原生命令。请先生成所需的图表或代码高亮文件，再把它们加入项目。',
      'Prepare the required figures or code assets before adding them to the project. Native shell commands are unavailable.'],
  ],
  'minted-shell': [
    ['缺少外部生成文件', 'Missing generated file'],
    ['minted 需要外部代码高亮工具。如果编译器支持 listings，可用它排版代码块。也可先在本机生成高亮图，再把图加入项目。',
      'minted requires an external highlighter. Use listings for code blocks if your compiler has it, or add a highlighted figure generated with a local TeX installation.'],
  ],
};

export function compileHintText(topic, t) {
  if (!Object.hasOwn(hints, topic)) return null;
  const [summary, guidance] = hints[topic];
  return { summary: t(...summary), guidance: t(...guidance) };
}

export function compileDiagnosticLocations(locations) {
  return [...new Map(locations.filter(({ line }) => line).map((location) =>
    [location.path + ':' + location.line, location])).values()].slice(0, 3);
}

export function compileDiagnosticSourceNotes({ commandLocation, possibleCause }, t, formatNumber = String) {
  return [commandLocation && t('已定位命令', 'Located command') + ' ' + commandLocation.command,
    possibleCause?.kind === unclosedInlineMath && t('第 {line} 行的 $ 可能没有闭合。', 'Line {line} may contain an unclosed $.')
      .replace('{line}', formatNumber(possibleCause.line))].filter(Boolean);
}

export function englishCompileDiagnostics(entries) {
  return entries.filter(({ issue }) => issue.severity === 'error' && !issue.runtime && !issue.offlineRecovery)
    .map(({ issue, locations }) => {
      const sources = compileDiagnosticLocations(issue.index?.locations ?? locations).map(({ path, line }) => path + ':' + line);
      if (!sources.length && issue.path) sources.push(issue.line ? issue.path + ':' + issue.line : issue.path);
      const indexLine = issue.index && 'Generated index line ' + issue.index.line;
      const guidance = compileHintText(issue.hint, (_, english) => english)?.guidance;
      return [issue.message, issue.compilerContext, indexLine, ...sources, ...compileDiagnosticSourceNotes(issue, (_, english) => english), guidance]
        .filter(Boolean).join('\n');
    }).join('\n\n');
}

const copiedSourceLineUnits = 320;

function shortSourceLine(value) {
  if (value.length <= copiedSourceLineUnits) return value;
  const end = copiedSourceLineUnits - 1;
  return value.slice(0, end - Number(splitsSurrogatePair(value, end))) + '…';
}

function nearbySourceLines(project, { path, line }, cache) {
  if (!cache.has(path)) {
    const source = project?.files?.[path];
    cache.set(path, typeof source === 'string' ? source.split(/\r\n?|\n/gu) : []);
  }
  const lines = cache.get(path);
  const length = lines.length - Number(line < lines.length && lines.at(-1) === '');
  if (line > length) return [];
  const start = Math.max(0, Math.min(line - 2, length - 3));
  return lines.slice(start, Math.min(start + 3, length)).map((value, index) => (start + index + 1) + ' | ' + shortSourceLine(value));
}

function diagnosticCopy({ issue, locations = [] }, compiledProject, cache) {
  const direct = { path: issue.path, line: issue.line };
  const sources = compileDiagnosticLocations((issue.index?.locations ?? [direct, ...locations])
    .filter(({ path, line }) => typeof path === 'string' && path && Number.isSafeInteger(line) && line > 0));
  const where = sources.map(({ path, line }) => path + ':' + line);
  if (!where.length && issue.path) where.push(issue.path);
  const header = (where.length ? where.join(', ') + ' ' : '') + issue.message;
  const details = [header];
  if (issue.compilerContext) details.push(issue.compilerContext);
  details.push(...compileDiagnosticSourceNotes(issue, (_, english) => english));
  const directSource = !issue.index && sources.find(({ path, line }) => path === issue.path && line === issue.line);
  const nearby = directSource || (sources.length === 1 ? sources[0] : null);
  if (nearby) details.push(...nearbySourceLines(compiledProject, nearby, cache));
  return details.join('\n');
}

export function compileDiagnosticCopy(entry, compiledProject) {
  return diagnosticCopy(entry, compiledProject, new Map());
}

export function compileDiagnosticMarkdown(entries, compiledProject) {
  const cache = new Map();
  return entries.filter(({ issue }) => issue.severity === 'error')
    .map(entry => diagnosticCopy(entry, compiledProject, cache).split(/\r\n?|\n/gu).map(line => '    ' + line).join('\n'))
    .join('\n\n');
}

export function compileLogTailNotice(t) {
  return t('日志较长，这里保留末尾，较早的内容已省略。', 'This log is long. The retained tail omits earlier entries.');
}
