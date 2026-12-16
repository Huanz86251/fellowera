import { literalSource, sourceCommands, sourceTitle, texDeclaration, texGroup } from './authoring.js';
import { mathBlocks } from './mathEditing.js';

const headings = new Set(['part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph']);
const floats = new Map([['figure', 'figure'], ['figure*', 'figure'], ['SCfigure', 'figure'],
  ['table', 'table'], ['table*', 'table'], ['longtable', 'table']]);
const transparent = new Set(['document', 'center', 'flushleft', 'flushright', 'minipage', 'tabular', 'tabular*', 'tabularx',
  'aligned', 'alignedat', 'split', 'gathered', 'cases', 'array', 'matrix', 'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix']);
const noCounter = new Set(['centering', 'raggedright', 'raggedleft', 'relax', 'protect', 'par', 'small', 'footnotesize', 'normalsize']);

function summary(value) {
  const text = value.replace(/\\label\s*\{[^{}]*\}/g, '').replace(/\s+/g, ' ').trim();
  return sourceTitle(text).slice(0, 2000);
}

function argument(code, from) {
  const starred = code[from] === '*';
  let next = from + Number(starred);
  const optional = texGroup(code, next, '[', ']');
  if (optional) next = optional.to;
  const group = texGroup(code, next);
  return group && { ...group, starred };
}

function safeGap(source) {
  let end = 0;
  for (const command of sourceCommands(source)) {
    if (command.from < end) continue;
    if (source.slice(end, command.from).trim()) return false;
    if (noCounter.has(command.name)) end = command.to;
    else if (command.name === 'includegraphics') {
      const image = argument(source, command.to);
      if (!image) return false;
      end = image.to;
    } else return false;
  }
  return !source.slice(end).trim();
}

// This is a literal source inventory, not a TeX counter evaluator. Recognize
// standard bindings with a known caption/heading or numbered math environment;
// an intervening unknown operation leaves an ordinary label for source review.
export function labelReferenceDetails(source) {
  const code = literalSource(source);
  const details = new Map();
  const formulas = new Map(mathBlocks(code).map((block) => [block.from, block]));
  const frames = [{ name: '', binding: null, transparent: true }];
  let skip = 0, conditionalDepth = 0;
  for (const command of sourceCommands(code)) {
    if (command.from < skip) continue;
    const frame = frames.at(-1);
    const declared = texDeclaration(code, command)?.to;
    if (declared) { skip = declared; frame.binding = null; continue; }
    if (command.name === 'newif') {
      const name = /^\s*\\[a-zA-Z@]+/.exec(code.slice(command.to));
      if (name) skip = command.to + name[0].length;
      continue;
    }
    if (/^if/.test(command.name) && !['ifthenelse', 'ifdef', 'ifstrequal', 'ifblank', 'ifboolexpr'].includes(command.name)) {
      conditionalDepth++; frame.binding = null; continue;
    }
    if (['else', 'or', 'fi'].includes(command.name)) {
      if (command.name === 'fi') conditionalDepth = Math.max(0, conditionalDepth - 1);
      frame.binding = null; continue;
    }
    if (command.name === 'begin' || command.name === 'end') {
      const group = texGroup(code, command.to);
      if (!group) continue;
      skip = group.to;
      if (command.name === 'end') {
        const index = frames.findLastIndex(({ name }) => name === group.text);
        if (index > 0) frames.length = index;
      } else {
        const formula = formulas.get(command.from);
        const numbered = formula && /^(?:equation|align|alignat|flalign|gather|multline|eqnarray)$/.test(group.text)
          && !/\\(?:notag|nonumber|refstepcounter|stepcounter|setcounter|addtocounter)\b/.test(formula.text);
        const math = formula ? { type: numbered ? 'equation' : 'label',
          title: summary(formula.text.replace(/^\\begin\s*\{[^}]+\}|\\end\s*\{[^}]+\}$/g, '')) } : null;
        frames.push({ name: group.text, transparent: transparent.has(group.text), math,
          binding: transparent.has(group.text) ? frame.binding && { ...frame.binding, after: group.to } : null });
      }
      continue;
    }
    if (headings.has(command.name) || command.name === 'caption') {
      const group = argument(code, command.to);
      if (!group) { frame.binding = null; continue; }
      skip = group.to;
      let type = group.starred ? 'label' : 'section';
      if (command.name === 'caption') {
        const scope = frames.findLastIndex(({ name }) => floats.has(name));
        type = !group.starred && scope >= 0 && frames.slice(scope + 1).every((inner) => inner.transparent)
          ? floats.get(frames[scope].name) : 'label';
      }
      if (/\\(?:refstepcounter|stepcounter|setcounter|addtocounter|newcounter|footnote|footnotetext)\b/.test(group.text)) type = 'label';
      frame.binding = { type, title: summary(group.text), after: group.to, candidateOnly: conditionalDepth > 0 };
      // A label inside a caption is evaluated after the caption counter steps.
      if (command.name === 'caption') for (const inner of sourceCommands(group.text)) {
        if (inner.name === 'label') details.set(group.start + inner.from, { ...frame.binding });
      }
      continue;
    }
    if (command.name !== 'label') continue;
    const group = texGroup(code, command.to);
    if (!group) continue;
    skip = group.to;
    const mathIndex = frames.findLastIndex((inner) => inner.math);
    const math = mathIndex >= 0 && frames.slice(mathIndex + 1).every((inner) => inner.transparent) ? frames[mathIndex].math : null;
    const binding = frame.binding && safeGap(code.slice(frame.binding.after, command.from)) ? frame.binding : null;
    const data = math || binding;
    if (data) details.set(command.from, { type: data.type, title: data.title, candidateOnly: conditionalDepth > 0 || Boolean(data.candidateOnly) });
    frame.binding = binding ? { ...binding, after: group.to } : null;
  }
  return details;
}
