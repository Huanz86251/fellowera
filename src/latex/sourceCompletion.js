import { Text } from 'yjs';
import { pickedCompletion, snippet, snippetCompletion } from '@codemirror/autocomplete';
import { literalSource, sourceCommands, texDeclaration, texGroup } from './authoring.js';
import { projectMaps } from './project.js';
import { documentFiles } from './structure.js';
import { pinnedTexLiveArchives } from './texlive-packages.js';
import { webLocale } from '../app/web-locales.js';

const footnoteWords = {
  zh: '脚注', en: 'Footnote', 'zh-hant': '腳註', fr: 'Note de bas de page', 'es-es': 'Nota al pie', 'es-ar': 'Nota al pie',
  'pt-pt': 'Nota de rodapé', 'pt-br': 'Nota de rodapé', vi: 'Chú thích cuối trang', 'fil-ph': 'Talababa', 'ms-my': 'Nota kaki',
  ar: 'حاشية سفلية', de: 'Fußnote', it: 'Nota a piè di pagina', ja: '脚注', ko: '각주', hi: 'पादटिप्पणी', id: 'Catatan kaki',
  ru: 'Сноска', th: 'เชิงอรรถ', tr: 'Dipnot', nl: 'Voetnoot', pl: 'Przypis', uk: 'Виноска', bn: 'পাদটীকা', fa: 'پانویس',
  ur: 'حاشیہ', he: 'הערת שוליים', sw: 'Tanbihi chini ya ukurasa', ta: 'அடிக்குறிப்பு',
};

const marginNoteWords = {
  en: 'Margin note', zh: '旁注', 'zh-hant': '旁註', fr: 'Note en marge', 'es-es': 'Nota al margen', 'es-ar': 'Nota al margen',
  'pt-pt': 'Nota à margem', 'pt-br': 'Nota à margem', vi: 'Chú thích bên lề', 'fil-ph': 'Tala sa gilid', 'ms-my': 'Nota tepi',
  ar: 'ملاحظة في الهامش', de: 'Randnotiz', it: 'Nota a margine', ja: '欄外注', ko: '여백 주석', hi: 'हाशिए की टिप्पणी',
  id: 'Catatan pinggir', ru: 'Заметка на полях', th: 'หมายเหตุที่ขอบหน้ากระดาษ', tr: 'Kenar notu', nl: 'Kanttekening',
  pl: 'Notatka na marginesie', uk: 'Примітка на полях', bn: 'মার্জিনে টীকা', fa: 'یادداشت حاشیه‌ای',
  ur: 'حاشیے میں نوٹ', he: 'הערה בשולי הדף', sw: 'Dokezo pembeni', ta: 'ஓரக்குறிப்பு',
};

export function localizedSourceTemplate(name, source, locale = 'en') {
  if (name !== 'footnote' && name !== 'marginpar') return source;
  const words = name === 'footnote' ? footnoteWords : marginNoteWords;
  const word = words[webLocale(locale).id] ?? words.en;
  return source.replace('¤{note}', '¤{' + word + '}');
}

const core = [
  ['begin', '{¤{environment}}\n  ¤{}\n\\end{¤{environment}}'], ['section', '{¤{title}}'], ['subsection', '{¤{title}}'],
  ['textbf', '{¤{text}}'], ['emph', '{¤{text}}'], ['label', '{¤{key}}'], ['includegraphics', '[width=0.8\\linewidth]{¤{file}}'],
  ['input', '{¤{file}}'], ['usepackage', '{¤{package}}'], ['cite', '{¤{key}}'], ['footnote', '{¤{note}}'],
  ['item', ' '], ['caption', '{¤{caption}}'], ['hline'], ['centering'], ['documentclass', '{¤{class}}'],
  ['chapter', '{¤{title}}'], ['subsubsection', '{¤{title}}'], ['paragraph', '{¤{title}}'], ['subparagraph', '{¤{title}}'],
  ['textit', '{¤{text}}'], ['texttt', '{¤{text}}'], ['textsc', '{¤{text}}'], ['textrm', '{¤{text}}'], ['underline', '{¤{text}}'],
  ['ref', '{¤{key}}'], ['pageref', '{¤{key}}'], ['title', '{¤{title}}'], ['author', '{¤{name}}'], ['date', '{¤{date}}'],
  ['maketitle'], ['tableofcontents'], ['listoffigures'], ['listoftables'], ['end', '{¤{environment}}'],
  ['include', '{¤{file}}'], ['includeonly', '{¤{files}}'], ['bibliography', '{¤{file}}'], ['bibliographystyle', '{¤{style}}'],
  ['bibitem', '{¤{key}}'], ['newcommand', '{¤{command}}{¤{definition}}'], ['renewcommand', '{¤{command}}{¤{definition}}'],
  ['providecommand', '{¤{command}}{¤{definition}}'], ['newenvironment', '{¤{name}}{¤{begin}}{¤{end}}'],
  ['vspace', '{¤{length}}'], ['hspace', '{¤{length}}'], ['par'], ['noindent'], ['newline'], ['linebreak'], ['newpage'],
  ['clearpage'], ['pagebreak'], ['setlength', '{¤{length register}}{¤{value}}'], ['addtolength', '{¤{length register}}{¤{value}}'],
  ['newlength', '{¤{register}}'], ['setcounter', '{¤{counter}}{¤{value}}'], ['stepcounter', '{¤{counter}}'],
  ['newcounter', '{¤{counter}}'], ['refstepcounter', '{¤{counter}}'], ['multicolumn', '{¤{count}}{¤{alignment}}{¤{text}}'],
  ['cline', '{¤{columns}}'], ['mbox', '{¤{text}}'], ['makebox', '{¤{text}}'], ['rule', '{¤{width}}{¤{height}}'],
  ['framebox', '{¤{text}}'], ['fbox', '{¤{text}}'], ['today'], ['appendix'], ['thanks', '{¤{text}}'], ['verb', '|¤{text}|'],
  ['small'], ['large'], ['normalsize'], ['scriptsize'], ['tiny'], ['phantom', '{¤{text}}'],
  ['index', '{¤{entry}}'], ['marginpar', '{¤{note}}'], ['thispagestyle', '{¤{style}}'], ['pagestyle', '{¤{style}}'],
  ['pagenumbering', '{¤{style}}'], ['hyphenation', '{¤{words}}'], ['protect'], ['relax'],
];

const commandDetails = new Map(Object.entries({
  section: ['插入章节', 'Insert section'], label: ['添加标签', 'Add label'], includegraphics: ['插入图片', 'Insert image'],
  cite: ['插入引用', 'Insert reference'], ref: ['插入交叉引用', 'Insert cross-reference'],
  textbf: ['加粗', 'Bold'], emph: ['强调文字', 'Emphasize text'], input: ['插入文件', 'Insert file'],
}));

const standardEnvironments = [
  'document', 'itemize', 'enumerate', 'description', 'figure', 'figure*', 'table', 'table*', 'tabular', 'tabular*',
  'center', 'flushleft', 'flushright', 'abstract', 'quote', 'quotation', 'verse', 'minipage', 'thebibliography',
  'equation', 'equation*', 'array', 'displaymath', 'math', 'verbatim', 'verbatim*', 'picture', 'titlepage',
];
const packageFeatures = {
  amsmath: { commands: [['eqref', '{¤{key}}'], ['tag', '{¤{number}}'], ['text', '{¤{text}}'], ['dfrac', '{¤{numerator}}{¤{denominator}}']],
    environments: ['align', 'align*', 'alignat', 'aligned', 'alignedat', 'gather', 'gather*', 'gathered', 'multline', 'multline*',
      'split', 'cases', 'matrix', 'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix', 'smallmatrix', 'equation*'] },
  biblatex: { commands: [['addbibresource', '{¤{file}}'], ['printbibliography'], ['parencite', '{¤{key}}'],
    ['textcite', '{¤{key}}'], ['autocite', '{¤{key}}'], ['footcite', '{¤{key}}']], environments: ['refsection', 'refsegment'] },
  booktabs: { commands: [['toprule'], ['midrule'], ['bottomrule'], ['cmidrule', '{¤{columns}}'], ['addlinespace']] },
  cleveref: { commands: [['cref', '{¤{key}}'], ['Cref', '{¤{key}}'], ['crefrange', '{¤{start}}{¤{end}}']] },
  hyperref: { commands: [['href', '{¤{URL}}{¤{text}}'], ['url', '{¤{URL}}'], ['autoref', '{¤{key}}'], ['nameref', '{¤{key}}'],
    ['hypersetup', '{¤{options}}']] },
  graphicx: { commands: [['resizebox', '{¤{width}}{¤{height}}{¤{content}}'], ['rotatebox', '{¤{angle}}{¤{content}}']] },
  geometry: { commands: [['geometry', '{¤{options}}'], ['newgeometry', '{¤{options}}'], ['restoregeometry']] },
  xcolor: { commands: [['textcolor', '{¤{color}}{¤{text}}'], ['color', '{¤{color}}'], ['colorbox', '{¤{color}}{¤{text}}'],
    ['definecolor', '{¤{name}}{¤{model}}{¤{value}}']] },
  longtable: { commands: [['endhead'], ['endfirsthead'], ['endfoot'], ['endlastfoot']], environments: ['longtable'] },
  subcaption: { commands: [['subcaption', '{¤{caption}}'], ['subref', '{¤{key}}']], environments: ['subfigure', 'subtable'] },
  listings: { commands: [['lstset', '{¤{options}}'], ['lstinputlisting', '{¤{file}}']], environments: ['lstlisting'] },
  tikz: { commands: [['draw', ' ¤{path};'], ['node', ' ¤{position} {¤{text}};'], ['usetikzlibrary', '{¤{library}}']],
    environments: ['tikzpicture', 'scope'] },
  pgfplots: { commands: [['addplot', ' coordinates {¤{points}};'], ['pgfplotsset', '{¤{options}}']], environments: ['axis'] },
  amsthm: { commands: [['newtheorem', '{¤{name}}{¤{title}}'], ['theoremstyle', '{¤{style}}']], environments: ['proof'] },
  fontspec: { commands: [['setmainfont', '{¤{name}}'], ['setsansfont', '{¤{name}}'], ['setmonofont', '{¤{name}}'],
    ['newfontfamily', '{¤{command}}{¤{name}}']] },
  float: { commands: [['newfloat', '{¤{type}}{¤{placement}}{¤{extension}}'], ['floatstyle', '{¤{style}}']] },
};
export const coreTexCommandNames = core.map(([name]) => name);
export const commonTexPackages = ['amsmath', 'amssymb', 'graphicx', 'geometry', 'hyperref', 'booktabs', 'xcolor', 'babel'];
const packages = [...new Set([...commonTexPackages, ...[...Object.keys(pinnedTexLiveArchives), ...Object.keys(packageFeatures),
  'amsfonts', 'amssymb', 'array', 'babel', 'etoolbox', 'fancyhdr', 'fontenc', 'inputenc', 'mathtools', 'microtype',
  'natbib', 'siunitx', 'tabularx', 'url', 'xparse', 'xeCJK'].sort()])];

function commandTemplate(name, argumentsTemplate = '') {
  return ('\\' + name + argumentsTemplate).replaceAll('¤', '$');
}

export const basicTexSuggestions = core.slice(0, 9).map(([name, tail]) =>
  snippetCompletion(commandTemplate(name, tail), { label: '\\' + name, type: 'keyword' }));

const slotPattern = /\\(?:(begin|end)[ \t]*\{[ \t]*([A-Za-z@*]*)|(?:usepackage|RequirePackage)(?:[ \t]*\[[^\r\n\]]*\])?[ \t]*\{((?:[ \t]*[\w.\-]+[ \t]*,)*[ \t]*)([\w.\-]*))$/u;
const commandToken = /\\[A-Za-z@]*$/u;
const simpleMacro = /^\\[A-Za-z@]+$/u;
const definitionPrefix = /\\(?:usepackage|RequirePackage|newcommand|renewcommand|providecommand|DeclareRobustCommand|newenvironment|renewenvironment|[gex]?def)\b/u;

function readDeclarations(code) {
  const commands = new Map(), environments = new Set(), loaded = new Set();
  if (definitionPrefix.test(code)) {
    for (const command of sourceCommands(code)) {
      if (command.name === 'usepackage' || command.name === 'RequirePackage') {
        const options = texGroup(code, command.to, '[', ']');
        const names = texGroup(code, options?.to ?? command.to)?.text;
        for (const name of names?.split(',') ?? []) loaded.add(name.trim());
        continue;
      }
      const declaration = texDeclaration(code, command);
      if (!declaration) continue;
      if (declaration.environment) environments.add(declaration.name);
      else if (simpleMacro.test(declaration.name)) {
        const arity = /^(?:#[1-9])*$/u.test(declaration.parameters ?? '?') ? declaration.parameters.length / 2 : 0;
        commands.set(declaration.name.slice(1), Array.from({ length: arity }, (_, i) => '{¤{arg ' + (i + 1) + '}}').join(''));
      }
    }
  }
  return { commands, environments, loaded };
}

function matching(values, query, label) {
  const needle = query.toLowerCase();
  const prefix = [], other = [], fuzzy = [];
  for (const value of values) {
    const name = label(value).toLowerCase();
    if (name === needle) prefix.unshift(value);
    else if (name.startsWith(needle)) prefix.push(value);
    else if (name.includes(needle)) other.push(value);
    else if (needle.length >= 3) {
      let at = 0;
      for (const character of name) if (character === needle[at]) at++;
      if (at === needle.length) fuzzy.push(value);
    }
  }
  return [...prefix, ...other, ...fuzzy].slice(0, 50);
}

function applyCommand(view, option, from, to, template) {
  const line = view.state.doc.lineAt(to);
  const rest = view.state.sliceDoc(to, line.to);
  const tokenEnd = to + (/^[A-Za-z@]*/u.exec(rest)?.[0].length ?? 0);
  if (/^[ \t]*[*{\[]/u.test(view.state.sliceDoc(tokenEnd, line.to))) {
    view.dispatch({ changes: { from, to: tokenEnd, insert: option.label }, selection: { anchor: from + option.label.length },
      annotations: pickedCompletion.of(option), userEvent: 'input.complete' });
  } else {
    template(view, option, from, tokenEnd);
  }
}

export function texSourceCompletion(doc, path, t = (_chinese, english) => english, locale = 'en') {
  let editorDoc, editorSource, editorCode;
  const sourceCache = new Map();

  function codeFor(name, source) {
    if (name === path && source === editorSource) return editorCode;
    const current = sourceCache.get(name);
    if (current?.source === source) return current.code;
    const code = literalSource(source);
    sourceCache.set(name, { source, code });
    return code;
  }

  function projectFeatures() {
    const { files, settings } = projectMaps(doc);
    const main = settings.get('main');
    const sources = Object.fromEntries([...files].flatMap(([name, file]) => file instanceof Text ? [[name, '']] : []));
    const readCode = name => codeFor(name, name === path ? editorSource : files.get(name).toString());
    const paths = new Set([...documentFiles({ main, files: sources }, readCode), path]);
    for (const name of sourceCache.keys()) if (!paths.has(name)) sourceCache.delete(name);
    const names = new Map(), environments = new Set(standardEnvironments);
    const loaded = new Set();
    for (const name of paths) {
      if (!Object.hasOwn(sources, name)) continue;
      const code = readCode(name);
      const cached = sourceCache.get(name);
      const result = cached?.declarations ?? readDeclarations(code);
      if (cached) cached.declarations = result;
      for (const [key, args] of result.commands) names.set(key, args);
      for (const pkg of result.loaded) loaded.add(pkg);
      for (const env of result.environments) environments.add(env);
    }
    for (const [name, args] of core) if (!names.has(name)) names.set(name, args);
    for (const pkg of loaded) {
      const features = packageFeatures[pkg];
      for (const [name, args] of features?.commands ?? []) if (!names.has(name)) names.set(name, args);
      for (const env of features?.environments ?? []) environments.add(env);
    }
    return { names, environments };
  }

  return (context) => {
    const { state, pos } = context;
    if (!state.selection.main.empty || state.selection.ranges.length !== 1) return null;
    const line = state.doc.lineAt(pos);
    const before = state.sliceDoc(line.from, pos);
    const slot = slotPattern.exec(before);
    const command = !slot && commandToken.exec(before);
    const match = slot || command;
    if (!match) return null;
    const start = line.from + match.index;
    if ((/\\+$/u.exec(before.slice(0, match.index))?.[0].length ?? 0) % 2) return null;
    if (editorDoc !== state.doc) {
      editorDoc = state.doc;
      editorSource = state.doc.toString();
      editorCode = literalSource(editorSource);
    }
    if (editorCode.slice(start, pos) !== match[0]) return null;
    if (slot) {
      const prefix = slot[2] ?? slot[4];
      const excluded = new Set(slot[3]?.split(',').map(name => name.trim()) ?? []);
      const candidates = slot[1] ? projectFeatures().environments : packages.filter(name => !excluded.has(name));
      const options = matching(candidates, prefix, option => option).map(label => ({ label, type: 'keyword' }));
      const tail = state.sliceDoc(pos, line.to);
      const to = pos + ((slot[1] ? /^[A-Za-z@*]*/u : /^[\w.\-]*/u).exec(tail)?.[0].length ?? 0);
      return { from: pos - prefix.length, to, options, filter: false };
    }
    // The editor stays mounted when the user changes the interface language.
    const currentLocale = typeof locale === 'function' ? locale() : locale;
    const options = matching(projectFeatures().names, command[0].slice(1), ([name]) => name)
      .map(([name, args]) => {
        const template = snippet(commandTemplate(name, localizedSourceTemplate(name, args, currentLocale)));
        const description = commandDetails.get(name);
        const detail = description ? t(...description) : args?.replace(/¤\{[^}]*\}/gu, '…').trim();
        return { label: '\\' + name, type: args ? 'function' : 'keyword', ...(detail && { detail }),
          apply: (view, option, from, to) => applyCommand(view, option, from, to, template) };
      });
    return { from: start, options, filter: false };
  };
}
