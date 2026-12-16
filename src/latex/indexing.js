import { indexInputSyntax, indexPath, makeIndexOptions } from './indexSyntax.js';

const indexExtensions = /^[A-Za-z][A-Za-z0-9]*$/;
const indexText = new TextDecoder();

function indexCommand(command, directory) {
  const words = command.match(/"[^"]*"|\S+/g) || [];
  const program = words.shift();
  const input = indexPath(words.pop()?.replace(/^"|"$/g, ''), directory);
  return { program, input, words };
}

function namedIndexOptions(log, directory, written) {
  const options = new Map();
  const requests = /^Package imakeidx Warning: Remember to run[^\r\n]*\r?\n\(imakeidx\)[ \t]+\x60([^\r\n]*(?:\r?\n(?!\(imakeidx\)|[ \t]*\r?$)[^\r\n]+)*)/gm;
  for (const [, wrapped] of log.matchAll(requests)) {
    // TeX can split the command in the middle of a path at its log width.
    const command = /^(splitindex|.*?\.idx"?)'/.exec(wrapped.replace(/\r?\n/g, ''))?.[1];
    if (!command) continue;
    if (command === 'splitindex') {
      throw new Error('This index uses splitindex. Use a separate index file for each imakeidx index.');
    }
    const { program, input, words } = indexCommand(command, directory);
    if (!input?.endsWith('.idx') || !written.has(input)) continue;
    if (program !== 'makeindex') {
      options.set(input, { unsupported: 'Index ' + input + ' requests ' + program + '. Select the MakeIndex program in imakeidx.' });
      continue;
    }
    options.set(input, makeIndexOptions(words, directory, input));
  }
  return options;
}

export function resolvedIndexReminder(message, main, inputs) {
  const command = /^Package imakeidx Warning: Remember to run .+? after calling\s+\x60(.+?)'/.exec(message)?.[1];
  if (!command || !inputs?.length) return false;
  const { program, input } = indexCommand(command, '/' + main.split('/').slice(0, -1).join('/'));
  return Boolean(program && inputs.includes(input));
}

export function indexSyncInputs(source, resolve) {
  return [...new Set(Array.from(source.matchAll(/^Input:\d+:([^\r\n]+)/gm), ([, name]) => resolve(name)).filter(Boolean))];
}

export function pdfIndexSources(docBase, sync) {
  const directory = docBase.slice(0, docBase.lastIndexOf('/'));
  return indexSyncInputs(sync, (name) => indexPath(name, directory)?.slice(1));
}

export function indexJobs(docBase, outputs, auxiliary, log = '') {
  const directory = docBase.slice(0, docBase.lastIndexOf('/'));
  const names = typeof outputs === 'string' ? [...outputs.matchAll(/^OUTPUT (.+)\r?$/gm)]
    .map((match) => match[1].replace(/\r$/, '')) : outputs;
  const written = new Set(Array.from(names, (name) => indexPath(name, directory)).filter(Boolean));
  const jobs = [];
  const products = new Set();
  const requested = new Set();
  const glossaryStyles = new Set();
  const styleName = /^\\@istfilename\{([^{}\r\n]+)\}/m.exec(auxiliary)?.[1]?.replace(/^"|"$/g, '');
  const letterOrder = /^\\@glsorder\{letter\}/m.test(auxiliary);
  const glossaryProgram = /^\\@glsmakeindexappname\{([^{}\r\n]+)\}/m.exec(auxiliary)?.[1] || 'makeindex';

  function add(job) {
    for (const path of [job.output, job.log]) {
      if (written.has(path) || products.has(path) || /\.(?:tex|sty|cls|bib|bst|bbl|pdf|fmt|synctex)$/i.test(path)) {
        throw new Error('The index for ' + job.input + ' requests a conflicting output path ' + path + '.');
      }
      products.add(path);
    }
    jobs.push(job);
  }

  for (const match of auxiliary.matchAll(/^\\@newglossary\{[^{}\r\n]*\}\{([^{}]+)\}\{([^{}]+)\}\{([^{}]+)\}/gm)) {
    const [, transcript, output, input] = match;
    if (![transcript, output, input].every((name) => indexExtensions.test(name))) continue;
    const source = docBase + '.' + input;
    if (!written.has(source)) continue;
    const style = indexPath(styleName || docBase + '.ist', directory);
    const unsupported = glossaryProgram !== 'makeindex' || !style?.toLowerCase().endsWith('.ist')
      ? 'Glossary ' + source + ' requires a separate indexer. Choose the makeindex glossary option.' : undefined;
    glossaryStyles.add(style);
    add({ input: source, output: docBase + '.' + output, log: docBase + '.' + transcript,
      style, flags: letterOrder ? ['-l'] : [], unsupported });
    requested.add(source);
  }

  const nomenclature = docBase + '.nlo';
  if (written.has(nomenclature) && !requested.has(nomenclature)) {
    add({
      input: nomenclature, output: docBase + '.nls', log: docBase + '.nlg',
      style: indexPath('nomencl.ist', directory), packageStyle: '/texlive/texmf-dist/tex/latex/nomencl/nomencl.ist',
    });
  }

  const named = namedIndexOptions(log, directory, written);
  for (const input of written) {
    if (!input.endsWith('.idx') || requested.has(input)) continue;
    const stem = input.slice(0, -4);
    const options = named.get(input);
    const fallback = stem + '.ist';
    add({ input, output: stem + '.ind', log: stem + '.ilg',
      name: stem.slice(stem.lastIndexOf('/') + 1), defaultIndex: stem === docBase,
      style: options?.style || (!glossaryStyles.has(fallback) ? fallback : null),
      optionalStyle: !options?.style, flags: options?.flags, unsupported: options?.unsupported });
  }
  return jobs;
}

function indexBytes(FS, path) {
  if (!path || !FS.analyzePath(path).exists || FS.isDir(FS.stat(path).mode)) return null;
  return FS.readFile(path);
}

function sameIndexBytes(first, second) {
  return first === second || Boolean(first && second && first.length === second.length && first.every((value, index) => second[index] === value));
}

function indexInputRows(input, problems) {
  const rows = new Map();
  let start = 0;
  let line = 1;
  for (const target of [...new Set(problems.map((problem) => problem.line))].sort((a, b) => a - b)) {
    while (line < target) {
      const newline = input.indexOf(10, start);
      if (newline < 0) return rows;
      start = newline + 1;
      line++;
    }
    const newline = input.indexOf(10, start);
    const end = newline < 0 ? input.length : newline;
    if (end - start <= 2048) rows.set(target, indexText.decode(input.subarray(start, end)).trimEnd());
  }
  return rows;
}

function quoteIndexDelimiter(job, syntax, row, message) {
  const extra = /^Extra \x60([^\r\n])' at position (\d+) of first argument\./.exec(message);
  if (!syntax || !extra || !job.name) return null;
  const [, separator, position] = extra;
  // This correction keeps a literal display character or subentry separator.
  // An encapsulator can instead denote a formatting command after the entry.
  if (separator !== syntax.actual && separator !== syntax.level) return null;
  const entry = /^\s*\\indexentry\s*\{([^{}\\\t\r\n]{1,1024})\}\s*\{[^{}\r\n]*\}\s*$/.exec(row)?.[1];
  if (!entry || job.flags?.includes('-c') && /(?:^ | {2,}| $)/.test(entry)) return null;
  const bytes = new TextEncoder().encode(entry);
  const at = Number(position) - 1;
  if (bytes[at] !== separator.charCodeAt(0)) return null;
  const offset = indexText.decode(bytes.subarray(0, at)).length;
  return { separator, offset, quote: syntax.quote };
}

function indexFailure(job, message, problems = []) {
  const failure = new Error(message);
  failure.indexFailure = { input: job.input, name: job.name, defaultIndex: job.defaultIndex, problems };
  return failure;
}

function nativeIndexProblems(log, job, input, style) {
  const problems = [];
  const rejected = /^!{1,2} Input index error \(file = ([^\r\n]+), line = (\d+)\):\r?\n[ \t]+-- ([^\r\n]+)/gm;
  for (const [, path, row, message] of log.matchAll(rejected)) {
    if (path !== job.input || !Number.isSafeInteger(Number(row)) || Number(row) < 1) continue;
    problems.push({ line: Number(row), message });
    if (problems.length === 200) break;
  }
  if (!problems.length) return problems;
  const rows = indexInputRows(input, problems);
  const syntax = indexInputSyntax(style, log);
  return problems.map((problem) => {
    const row = rows.get(problem.line);
    return { ...problem, row, correction: row && quoteIndexDelimiter(job, syntax, row, problem.message) };
  });
}

export async function makeLocalIndex(open, close, job, input, style, stylePath) {
  const module = await open();
  try {
    const { FS } = module;
    FS.symlink('/bin/busytex', '/bin/makeindex');
    FS.mkdir('/index');
    FS.chdir('/index');
    FS.writeFile('input.idx', input);
    if (style) FS.writeFile('style.ist', style);
    const args = ['makeindex', '-o', 'result.ind', '-t', 'result.ilg'];
    if (style) args.push('-s', './style.ist');
    if (job.flags) args.push(...job.flags);
    const result = module.callMainWithRedirects([...args, 'input.idx']);
    const output = indexBytes(FS, 'result.ind');
    const transcript = indexBytes(FS, 'result.ilg');
    const paths = { 'input.idx': job.input, 'style.ist': stylePath, 'result.ind': job.output, 'result.ilg': job.log };
    const log = (transcript?.length ? indexText.decode(transcript) : [result.stdout, result.stderr].filter(Boolean).join('\n'))
      .replace(/(?:\.\/)?(?:input\.idx|style\.ist|result\.ind|result\.ilg)/g, (path) => paths[path.replace(/^\.\//, '')]);
    if (result.exit_code !== 0 || !output || /(?:\b[1-9]\d* rejected\b|Input index error)/i.test(log)) {
      const detail = /(?:Input (?:index|style) error|cannot|couldn.t|not allowed|Index style file .+ not found)[^\n]*(?:\n[ \t]+[^\n]+)?/i.exec(log)?.[0];
      const failure = indexFailure(job, 'MakeIndex failed for ' + job.input + '. ' +
        (detail?.trim().replace(/\s+/g, ' ') || 'Check the index entries and style (status ' + result.exit_code + ').'),
      nativeIndexProblems(log, job, input, style));
      failure.indexLog = log;
      throw failure;
    }
    const warnings = stylePath === job.packageStyle ? [] : [...log.matchAll(/^\*\* Input style error \(file = (.+), line = (\d+)\):\r?\n[ \t]+-- ([^\r\n]+)/gm)]
      .map(([, file, line, message]) => ({ file, line: Number(line), message: 'MakeIndex: ' + message }));
    return { content: output, transcript: new TextEncoder().encode(log), log, warnings };
  } finally {
    close(module);
  }
}

export function createIndexSession(run, report) {
  let last = new Map();
  return {
    restore(write) {
      for (const [path, { content }] of last) write(path, content);
    },
    async update({ base, outputs, auxiliary, log, read }) {
      const jobs = indexJobs(base, outputs, auxiliary, log);
      const next = new Map();
      let changed = false;
      for (const job of jobs) {
        const input = read(job.input);
        if (!input) continue;
        if (job.unsupported) {
          if (read(job.output)) continue;
          throw indexFailure(job, job.unsupported);
        }
        const localStyle = read(job.style);
        const style = localStyle || read(job.packageStyle);
        const stylePath = localStyle ? job.style : job.packageStyle;
        if (!style && !job.optionalStyle) throw indexFailure(job,
          'MakeIndex could not open the style for ' + job.input + ': ' + job.style);
        const existing = last.get(job.output);
        const flags = job.flags?.join(' ') || '';
        const matched = existing && existing.flags === flags && existing.transcriptFile === job.log && existing.stylePath === stylePath &&
          sameIndexBytes(existing.input, input) && sameIndexBytes(existing.style, style);
        let indexed = existing;
        if (!matched) {
          report(job.input);
          const result = await run(job, input, style, stylePath);
          indexed = { ...result, input, style, stylePath, flags, inputFile: job.input, transcriptFile: job.log };
          changed ||= !sameIndexBytes(existing?.content, indexed.content);
        }
        next.set(job.output, indexed);
      }
      changed ||= last.size !== next.size;
      last = next;
      return changed;
    },
    result() {
      if (!last.size) return null;
      const files = Object.fromEntries([...last].flatMap(([path, data]) =>
        [[path.slice(1), data.content], [data.transcriptFile.slice(1), data.transcript]]));
      const generated = [...last.values()];
      return {
        files, inputs: generated.map(({ inputFile }) => inputFile), log: generated.map(({ log }) => log).join('\n'),
        warnings: generated.flatMap(({ warnings }) => warnings),
      };
    },
  };
}
