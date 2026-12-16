import { useEffect, useRef } from 'react';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap, lineNumbers } from '@codemirror/view';
import { StreamLanguage, bracketMatching, defaultHighlightStyle, foldGutter, foldKeymap, foldService, syntaxHighlighting } from '@codemirror/language';
import { json } from '@codemirror/legacy-modes/mode/javascript';

// Both JSON and the original-file preview use the real UTF-16 offsets that the reader displays.
function jsonFoldRanges(text) {
  const stack = [];
  const ranges = new Map();
  let quoted = false;
  let line = 0;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '\n') line = index + 1;
    if (quoted) {
      if (char === '\\') index++;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{' || char === '[') stack.push({ char, line, from: index + 1 });
    else if (char === '}' || char === ']') {
      const start = stack.pop();
      if (!start || (start.char === '{') !== (char === '}')) continue;
      if (start.line !== line) ranges.set(start.line, { from: start.from, to: index });
    }
  }
  return ranges;
}

const jsonLanguage = StreamLanguage.define(json);

export default function SourceCode({ text, wrap, label, fold, unfold }) {
  const host = useRef(null);
  useEffect(() => {
    const source = text.replace(/\r\n?/gu, '\n');
    const ranges = jsonFoldRanges(source);
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({ doc: source, extensions: [
        EditorState.readOnly.of(true),
        EditorState.phrases.of({ 'Fold line': fold, 'Unfold line': unfold }),
        EditorView.contentAttributes.of({ 'aria-label': label, 'aria-readonly': 'true' }),
        EditorView.editorAttributes.of({ dir: 'ltr' }),
        lineNumbers(), jsonLanguage, syntaxHighlighting(defaultHighlightStyle), bracketMatching(),
        foldService.of((_state, start) => ranges.get(start) ?? null), foldGutter(), keymap.of(foldKeymap),
        ...(wrap ? [EditorView.lineWrapping] : []),
      ] }),
    });
    return () => editor.destroy();
  }, [text, wrap, label, fold, unfold]);
  return <div className="syntax numbered-source" ref={host} dir="ltr" />;
}
