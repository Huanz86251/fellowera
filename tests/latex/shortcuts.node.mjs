import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { gotoLine, openSearchPanel, selectSelectionMatches } from '@codemirror/search';
import { EditorState } from '@codemirror/state';
import { keymap, runScopeHandlers } from '@codemirror/view';
import { yUndoManagerKeymap } from 'y-codemirror.next';
import { baseToolCopy, webCopyWithMessages } from '../../src/app/tool-copy.js';
import { webLocales } from '../../src/app/web-locales.js';
import { panelWidthForKey } from '../../src/shared/panelResize.js';
import diagnosticCopy from '../../src/latex/compile-diagnostic-copy.json' with { type: 'json' };
import foldingCopy from '../../src/latex/source-folding-copy.json' with { type: 'json' };
import shortcutCopy from '../../src/latex/shortcuts-copy.json' with { type: 'json' };
import { latexSourceSearchKeymap } from '../../src/latex/sourceFind.js';
import { findLatexShortcuts, formatLatexShortcut, latexGoToLinePhrases, latexShortcutGroups, latexShortcutHint, latexShortcutKeys,
  latexShortcutPlatform, latexShortcuts, latexShortcutText, runLatexShortcut } from '../../src/latex/shortcuts.js';

const english = (_, label) => label;
const chinese = (label) => label;
const field = (source) => ({
  closest: (selector) => selector.startsWith('input') ? { matches: () => source } : null,
});

function pdfStage() {
  const stage = { matches: (selector) => selector === '.latex-stage', ownerDocument: {} };
  stage.ownerDocument.activeElement = stage;
  return stage;
}

function keyEvent(stroke, values = {}) {
  const parts = stroke.split('+');
  return {
    key: parts.pop(),
    ctrlKey: parts.includes('Control'),
    metaKey: parts.includes('Meta'),
    altKey: parts.includes('Alt'),
    shiftKey: parts.includes('Shift'),
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    ...values,
  };
}

test('each registered shortcut is unique in its scope and visible on both platforms', () => {
  const workbench = new Set(['compile', 'tool-finder', 'keyboard-shortcuts', 'find-project', 'replace-project', 'review',
    'add-comment', 'source-zoom-in', 'source-zoom-out', 'source-zoom-reset']);
  assert.equal(new Set(latexShortcuts.map(({ id }) => id)).size, latexShortcuts.length);
  for (const platform of ['windows', 'mac']) {
    const strokes = new Set();
    const visible = findLatexShortcuts('', english, platform);
    assert.equal(visible.length, latexShortcuts.filter((shortcut) => shortcut[platform]).length);
    for (const shortcut of latexShortcuts) {
      const { id, command, scope, label, group, [platform]: key } = shortcut;
      assert.ok(label.every(Boolean));
      assert.ok(latexShortcutGroups[group]);
      if (!key) {
        assert.equal(id, 'source-redo-alternative');
        assert.ok(!visible.includes(shortcut));
        continue;
      }
      assert.ok(visible.includes(shortcut));
      const parts = new Set(key.split('+'));
      assert.ok(!(parts.has('Alt') && (parts.has('Control') || parts.has('Meta'))), platform + ': ' + key);
      assert.ok(latexShortcutKeys(command, platform).includes(key));
      const scopedStroke = scope + ':' + key;
      assert.ok(!strokes.has(scopedStroke), scopedStroke);
      strokes.add(scopedStroke);
      let handled;
      const stage = scope === 'pdf' ? pdfStage() : undefined;
      const event = keyEvent(key, { target: scope === 'editor' ? field(true) : stage, currentTarget: stage });
      runLatexShortcut(event, (name) => {
        assert.ok(!shortcut.native, 'Keep native shortcut dispatch with its owner: ' + id);
        assert.ok(stage ? name.startsWith('pdf-') : workbench.has(name), name);
        return { runShortcut(entry) { handled = [name, entry.id]; } };
      }, { platform, scope, blocked: scope === 'pdf-inline' });
      if (shortcut.native) {
        assert.equal(event.defaultPrevented, false, scopedStroke);
        continue;
      }
      assert.equal(event.defaultPrevented, true, scopedStroke);
      assert.deepEqual(handled, [command, id], scopedStroke);
    }
  }
});

test('action hints use actual platform aliases and preserve the focus scope', () => {
  assert.deepEqual(latexShortcutHint('compile', english, { platform: 'windows' }), { keys: ['Ctrl+Enter', 'Ctrl+S'] });
  assert.deepEqual(latexShortcutHint('tool-finder', english, { platform: 'mac' }), { keys: ['Alt+/', '⌘+K'] });
  assert.deepEqual(latexShortcutHint(['source-zoom-in', 'source-zoom-in'], english, { platform: 'windows' }), {
    keys: ['Ctrl+='], scope: 'When source has focus',
  });
  assert.deepEqual(latexShortcutHint('pdf-zoom-in', chinese, { platform: 'windows' }), { keys: ['Ctrl+='], scope: '焦点在 PDF 预览中时' });
  assert.deepEqual(latexShortcutHint('add-comment', english, { platform: 'mac' }), {
    keys: ['⌘+Shift+C'], scope: 'With source text selected',
  });
  assert.deepEqual(latexShortcutHint('pdf-evidence-selection', chinese, { platform: 'windows', locale: 'zh-CN' }), {
    keys: ['Alt+Shift+Q'], scope: '选中 PDF 文字时',
  });
  assert.deepEqual(latexShortcutHint('pdf-inline-formula', english, { platform: 'mac', locale: 'fr-FR' }), {
    keys: ['⌘+Space'], scope: 'Pendant la modification dans l’aperçu PDF',
  });
  assert.deepEqual(latexShortcutHint('stop', english, { platform: 'windows' }), { keys: [] });
});

test('go to line uses the editor native key and its localized prompts', () => {
  const native = latexSourceSearchKeymap.filter(({ run }) => run === gotoLine);
  assert.deepEqual(native.map(({ key, mac }) => [key, mac]), [['Control-Shift-l', 'Meta-Shift-l']]);
  assert.ok(!latexSourceSearchKeymap.some(({ run }) => run === selectSelectionMatches));
  const shortcut = latexShortcuts.find(({ id }) => id === 'go-to-line');
  assert.equal(shortcut.native, true);
  assert.equal(shortcut.group, 'find');
  assert.equal(shortcut.scope, 'editor');
  for (const [platform, modifier] of [['windows', 'Control'], ['mac', 'Meta']]) {
    const stroke = modifier + '+Shift+L';
    assert.deepEqual(latexShortcutKeys('go-to-line', platform), [stroke]);
    assert.deepEqual(findLatexShortcuts(formatLatexShortcut(modifier + '+Alt+G'), english, platform), []);
    let invoked = 0;
    const key = platform === 'mac' ? native[0].mac : native[0].key;
    const binding = { ...native[0], key, mac: key, run() { invoked++; return true; } };
    const view = { state: EditorState.create({ extensions: keymap.of([binding]) }) };
    assert.equal(runScopeHandlers(view, keyEvent(stroke, { keyCode: 76 }), 'editor'), true);
    assert.equal(runScopeHandlers(view, keyEvent(modifier + '+Alt+G', { keyCode: 71 }), 'editor'), false);
    assert.equal(runScopeHandlers(view, keyEvent('Control+Alt+G', { key: ']', keyCode: 71,
      getModifierState: name => name === 'AltGraph' }), 'editor'), false);
    assert.equal(invoked, 1);
    assert.deepEqual(findLatexShortcuts(formatLatexShortcut(stroke), english, platform), [shortcut]);
    for (const changes of [{ target: field(true) }, { target: field(false) },
      { target: field(true), isComposing: true }, { target: field(true), keyCode: 229 },
      { target: field(true), getModifierState: (name) => name === 'AltGraph' }]) {
      const event = keyEvent(stroke, changes);
      runLatexShortcut(event, () => assert.fail('Leave go to line to CodeMirror'), { platform });
      assert.equal(event.defaultPrevented, false);
    }
  }

  assert.deepEqual(latexGoToLinePhrases(english), { 'Go to line': 'Go to line', go: 'Go' });
  const state = EditorState.create({ extensions: EditorState.phrases.of(latexGoToLinePhrases(chinese)) });
  assert.equal(state.phrase('Go to line'), '跳转到行');
  assert.equal(state.phrase('go'), '跳转');
});

test('only the current platform modifier works and shifted question mark opens shortcut help', () => {
  const calls = [];
  const commands = (command) => ({ run: () => calls.push(command) });
  const windows = keyEvent('Control+S', { key: 's' });
  const mac = keyEvent('Meta+S', { key: 's' });
  const help = keyEvent('Meta+Shift+/', { key: '?', code: 'Slash' });
  const finder = keyEvent('Alt+/', { key: '÷', code: 'Slash' });
  runLatexShortcut(windows, commands, { platform: 'mac' });
  runLatexShortcut(mac, commands, { platform: 'windows' });
  assert.equal(windows.defaultPrevented, false);
  assert.equal(mac.defaultPrevented, false);
  runLatexShortcut(mac, commands, { platform: 'mac' });
  runLatexShortcut(help, commands, { platform: 'mac' });
  runLatexShortcut(finder, commands, { platform: 'mac' });
  assert.deepEqual(calls, ['compile', 'keyboard-shortcuts', 'tool-finder']);
  assert.equal(latexShortcutPlatform({ userAgentData: { platform: 'macOS' } }), 'mac');
  assert.equal(latexShortcutPlatform({ platform: 'MacIntel' }), 'mac');
  assert.equal(latexShortcutPlatform({ platform: 'Linux x86_64' }), 'windows');
});

test('the command palette adds the platform chord and opens from workbench search fields only', () => {
  const searchField = {
    closest: (selector) => selector.startsWith('input') ? {
      matches: (scope) => scope.includes('.latex-search-fields textarea'),
    } : null,
  };
  for (const [platform, modifier] of [['windows', 'Control'], ['mac', 'Meta']]) {
    assert.deepEqual(latexShortcutKeys('tool-finder', platform), ['Alt+/', modifier + '+K']);
    for (const target of [field(true), searchField]) {
      const event = keyEvent(modifier + '+K', { target });
      let opened = false;
      runLatexShortcut(event, (id) => ({ run() { opened = id === 'tool-finder'; } }), { platform });
      assert.ok(opened, platform);
      assert.ok(event.defaultPrevented, platform);
    }
    for (const event of [
      keyEvent(modifier + '+K', { target: field(false) }),
      keyEvent(modifier + '+K', { target: searchField, nativeEvent: { isComposing: true } }),
      keyEvent('Alt+/', { target: searchField }),
      keyEvent((modifier === 'Meta' ? 'Control' : 'Meta') + '+K', { target: field(true) }),
    ]) {
      runLatexShortcut(event, () => assert.fail('Leave ordinary fields and nonmatching chords alone'), { platform });
      assert.equal(event.defaultPrevented, false);
    }
  }
});

test('browser shortcuts, AltGr and composition remain available', () => {
  const browserKeys = ['T', 'W', 'N', 'Tab', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
  for (const platform of ['windows', 'mac']) {
    const mod = platform === 'mac' ? 'Meta' : 'Control';
    const events = browserKeys.map((key) => keyEvent(mod + '+' + key)).concat([
      keyEvent('Control+Alt+Q', { key: '@', code: 'KeyQ' }),
      keyEvent('Alt+/', { getModifierState: (modifier) => modifier === 'AltGraph' }),
      keyEvent(mod + '+Enter', { isComposing: true }),
      keyEvent(mod + '+Enter', { keyCode: 229 }),
    ]);
    for (const event of events) {
      runLatexShortcut(event, () => assert.fail('Commands must remain untouched'), { platform });
      assert.equal(event.defaultPrevented, false);
    }
  }
});

test('ordinary form and dialog controls suspend shortcuts while the source editor keeps them', () => {
  const dialog = { closest: (selector) => selector.startsWith('dialog') ? {} : null };
  const fail = () => assert.fail('A suspended shortcut matched');
  for (const target of [field(false), dialog]) {
    const event = keyEvent('Control+S', { target });
    runLatexShortcut(event, fail, { platform: 'windows' });
    assert.equal(event.defaultPrevented, false);
  }
  const blocked = keyEvent('Control+S');
  runLatexShortcut(blocked, fail, { platform: 'windows', blocked: true });
  assert.equal(blocked.defaultPrevented, false);
  const prevented = keyEvent('Control+S', { defaultPrevented: true });
  runLatexShortcut(prevented, fail, { platform: 'windows' });
  const event = keyEvent('Control+S', { target: field(true) });
  const calls = [];
  runLatexShortcut(event, (command) => ({ run: () => calls.push(command) }), { platform: 'windows' });
  assert.deepEqual(calls, ['compile']);
  assert.equal(event.defaultPrevented, true);
});

test('the comment chord remains available to the browser outside a writable source selection', () => {
  for (const [platform, stroke] of [['windows', 'Control+Shift+C'], ['mac', 'Meta+Shift+C']]) {
    for (const target of [undefined, field(false)]) {
      const unrelated = keyEvent(stroke, { target });
      runLatexShortcut(unrelated, () => assert.fail('A source editor shortcut matched outside the editor'), { platform });
      assert.equal(unrelated.defaultPrevented, false);
    }
    for (const command of [{ reason: 'Select source first' }, { run: () => false }]) {
      const unavailable = keyEvent(stroke, { target: field(true) });
      runLatexShortcut(unavailable, () => command, { platform });
      assert.equal(unavailable.defaultPrevented, false);
    }
    const ready = keyEvent(stroke, { target: field(true) });
    const commands = [];
    runLatexShortcut(ready, (id) => ({ run() { commands.push(id); return true; } }), { platform });
    assert.deepEqual(commands, ['add-comment']);
    assert.equal(ready.defaultPrevented, true);
  }
});

test('source zoom owns its three chords only in the available source, on both platforms', () => {
  for (const [platform, modifier] of [['windows', 'Control'], ['mac', 'Meta']]) {
    for (const [key, name] of [['=', 'source-zoom-in'], ['-', 'source-zoom-out'], ['0', 'source-zoom-reset']]) {
      const stroke = modifier + '+' + key;
      for (const changes of [{}, { target: field(false) }, { target: field(true), isComposing: true },
        { target: field(true), keyCode: 229 }]) {
        const native = keyEvent(stroke, changes);
        runLatexShortcut(native, () => assert.fail('Source zoom matched native input'), { platform });
        assert.equal(native.defaultPrevented, false);
      }
      const source = keyEvent(stroke, { target: field(true) });
      runLatexShortcut(source, (id) => ({
        run() { assert.equal(id, name); },
      }), { platform });
      assert.equal(source.defaultPrevented, true);

      const composing = keyEvent(stroke, { target: field(true), repeat: true });
      runLatexShortcut(composing, () => ({ reason: true }), { platform });
      assert.equal(composing.defaultPrevented, false);
    }
  }
});

test('PDF commands require the document stage focus on both desktop key maps', () => {
  const stage = pdfStage();
  const options = { scope: 'pdf' };
  const native = () => assert.fail('A PDF command took over native input');
  for (const [platform, modifier] of [['windows', 'Control'], ['mac', 'Meta']]) {
    const expected = [
      [modifier + '+=', 'pdf-zoom-in'], [modifier + '+-', 'pdf-zoom-out'], [modifier + '+0', 'pdf-fit-width'],
      ['PageUp', 'pdf-previous-page'], ['PageDown', 'pdf-next-page'], ['Home', 'pdf-first-page'], ['End', 'pdf-last-page'],
    ];
    for (const [stroke, command] of expected) {
      const dispatched = [];
      const shortcut = keyEvent(stroke, { target: stage, currentTarget: stage });
      runLatexShortcut(shortcut, (id) => ({ run: () => dispatched.push(id) }), { ...options, platform });
      assert.deepEqual(dispatched, [command]);
      assert.equal(shortcut.defaultPrevented, true);

      const workbenchOnly = keyEvent(stroke, { target: stage });
      runLatexShortcut(workbenchOnly, native, { platform });
      assert.equal(workbenchOnly.defaultPrevented, false);
      for (const changes of [{ target: field(false) }, { target: {} },
        { isComposing: true }, { keyCode: 229 }, { nativeEvent: { isComposing: true } },
        { nativeEvent: { keyCode: 229 } }, { getModifierState: (name) => name === 'AltGraph' }]) {
        const protectedEvent = keyEvent(stroke, { target: stage, currentTarget: stage, ...changes });
        runLatexShortcut(protectedEvent, native, { ...options, platform });
        assert.equal(protectedEvent.defaultPrevented, false);
      }
      const held = keyEvent(stroke, { target: stage, currentTarget: stage, repeat: true });
      runLatexShortcut(held, () => ({ run: native }), { ...options, platform });
      assert.equal(held.defaultPrevented, true);
    }
  }
  stage.ownerDocument.activeElement = field(false);
  const blurredStage = keyEvent('Home', { target: stage, currentTarget: stage });
  runLatexShortcut(blurredStage, native, options);
  assert.equal(blurredStage.defaultPrevented, false);
});

test('held or unavailable commands suppress their default action without rerunning', () => {
  const commands = () => ({ run: () => assert.fail('Compile should not run') });
  const repeated = keyEvent('Control+S', { repeat: true });
  const compiling = keyEvent('Control+S');
  runLatexShortcut(repeated, commands, { platform: 'windows' });
  runLatexShortcut(compiling, (id) => ({ ...commands(id), reason: 'Compile is running' }), { platform: 'windows' });
  assert.ok(repeated.defaultPrevented);
  assert.ok(compiling.defaultPrevented);
});

test('shortcut search uses translated labels and exact platform chord parts', () => {
  const found = (query, t, platform) => findLatexShortcuts(query, t, platform).map(({ id }) => id);
  assert.deepEqual(found('Ctrl + S', english, 'windows'), ['save-compile']);
  assert.deepEqual(found('Ctrl+Shift', english, 'windows'), ['keyboard-shortcuts', 'source-redo-alternative', 'pdf-redo-alternative',
    'source-find-previous-alternative', 'find-project', 'replace-project', 'go-to-line', 'source-definition', 'source-fold', 'source-unfold', 'add-comment']);
  assert.deepEqual(found('Command+s', english, 'mac'), ['save-compile']);
  assert.deepEqual(found('⌘+s', english, 'mac'), ['save-compile']);
  assert.deepEqual(found('Ctrl+s', english, 'mac'), []);
  assert.deepEqual(found('批注', chinese, 'windows'), ['review', 'add-comment', 'source-open-cloud-comment']);
  assert.deepEqual(found('Replace in project', english, 'windows'), ['replace-project']);
  assert.deepEqual(found('Ctrl+=', english, 'windows'), ['source-zoom-in', 'pdf-zoom-in']);
  assert.deepEqual(found('Ctrl+Shift+[', english, 'windows'), ['source-fold']);
  assert.deepEqual(found('⌘+Shift+]', english, 'mac'), ['source-unfold']);
  assert.deepEqual(found('View and zoom', english, 'windows'), ['source-zoom-in', 'source-zoom-out', 'source-zoom-reset', 'source-fold', 'source-unfold',
    'pdf-zoom-in', 'pdf-zoom-out', 'pdf-fit-width', 'pdf-previous-page', 'pdf-next-page', 'pdf-first-page', 'pdf-last-page',
    'source-pdf-peek', 'next-pane', 'previous-pane', 'resize-pane-left', 'resize-pane-right', 'resize-pane-left-large',
    'resize-pane-right-large', 'minimum-pane-width', 'maximum-pane-width', 'toggle-pane']);
  assert.equal(formatLatexShortcut('Meta+Shift+/'), '⌘+Shift+/');
});


test('catalog presents all six groups and native file rail keys with their current platform names', () => {
  assert.deepEqual(Object.keys(latexShortcutGroups), ['common', 'edit', 'find', 'view', 'review', 'files']);
  assert.deepEqual([...new Set(latexShortcuts.map(({ scope }) => scope))].sort(), ['editor', 'global', 'pdf', 'pdf-inline', 'splitter', 'tree']);
  for (const platform of ['mac', 'windows']) {
    const rows = findLatexShortcuts('Dateibereich', (zh, en) => latexShortcutText('de-DE', en) ?? en, platform);
    const modifier = platform === 'mac' ? 'Meta' : 'Control';
    assert.deepEqual(rows.map(({ scope, native, [platform]: key }) => [scope, native, key]),
      ['F2', 'Delete', modifier + '+X', modifier + '+C', modifier + '+V', 'Escape'].map(key => ['tree', true, key]));
    assert.deepEqual(rows.map(({ context }) => context?.[1]),
      [undefined, undefined, undefined, undefined, undefined, 'When file actions are open']);
    assert.deepEqual(latexShortcutKeys('source-formula', platform), [platform === 'mac' ? 'Control+M' : 'Alt+M']);
  }
});

test('scoped source history and find keys agree with the installed CodeMirror and Yjs keymaps', () => {
  assert.equal(latexSourceSearchKeymap.find(({ run }) => run === openSearchPanel)?.key, 'Mod-f');
  assert.ok(latexSourceSearchKeymap.find(({ key }) => key === 'F3')?.shift);
  assert.ok(latexSourceSearchKeymap.find(({ key }) => key === 'Mod-g')?.shift);
  assert.deepEqual(yUndoManagerKeymap.map(({ key, mac }) => [key, mac]),
    [['Mod-z', undefined], ['Mod-y', 'Mod-Shift-z'], ['Mod-Shift-z', undefined]]);
  assert.deepEqual(latexShortcutKeys('source-redo', 'windows'), ['Control+Y', 'Control+Shift+Z']);
  assert.deepEqual(latexShortcutKeys('source-redo', 'mac'), ['Meta+Shift+Z']);
  for (const [platform, modifier] of [['windows', 'Control'], ['mac', 'Meta']]) {
    assert.deepEqual(latexShortcutKeys('source-find', platform), [modifier + '+F']);
    assert.deepEqual(latexShortcutKeys('source-find-next', platform), ['F3', modifier + '+G']);
    assert.deepEqual(latexShortcutKeys('source-find-previous', platform), ['Shift+F3', modifier + '+Shift+G']);
  }
});

test('separator movement shortcuts correspond to the shared ordinary, large and extreme steps', () => {
  const options = { size: 200, min: 120, max: 400, largeStep: 40 };
  const cases = { 'ArrowLeft': 188, 'ArrowRight': 212, 'Shift+ArrowLeft': 160, 'Shift+ArrowRight': 240, Home: 120, End: 400 };
  const keys = [...latexShortcutKeys('resize-pane', 'windows'), ...latexShortcutKeys('resize-pane-large', 'windows'),
    ...latexShortcutKeys('minimum-pane-width', 'windows'), ...latexShortcutKeys('maximum-pane-width', 'windows')];
  assert.deepEqual(keys, Object.keys(cases));
  for (const stroke of keys) {
    const event = keyEvent(stroke);
    assert.equal(panelWidthForKey(event.key, options, event.shiftKey), cases[stroke]);
  }
  assert.equal(panelWidthForKey('ArrowLeft', { ...options, inverse: true }, false), cases.ArrowRight);
});

test('every shortcut row and section resolves through the effective workbench locale and native copy', async () => {
  const rows = [...Object.values(latexShortcutGroups), ...latexShortcuts.map(({ label }) => label),
    ...latexShortcuts.flatMap(({ context }) => context ? [context] : []),
    ['焦点在文件或文件夹上时', 'When a file or folder has focus'], ['焦点在面板分隔条时', 'When a pane separator has focus'],
    ['选中 PDF 文字时', 'With PDF text selected'], ['在 PDF 预览中编辑时', 'When editing in the PDF preview']];
  assert.deepEqual(Object.keys(shortcutCopy).sort(), webLocales.map(({ id }) => id).sort());
  for (const { id, tag } of webLocales) {
    const appCopy = id === 'en' || id === 'zh' ? baseToolCopy(id) : await webCopyWithMessages(id,
      JSON.parse(await readFile(new URL('../../src/app/locales/' + id + '.json', import.meta.url), 'utf8')));
    assert.deepEqual(Object.keys(shortcutCopy[id]), Object.keys(shortcutCopy.en));
    for (const [zh, en] of rows) {
      const translated = latexShortcutText(tag, en) ?? foldingCopy[id]?.[en] ?? foldingCopy.en[en] ??
        diagnosticCopy[id]?.[en] ?? appCopy.messages[en] ?? (id === 'en' ? en : id === 'zh' ? zh : undefined);
      assert.ok(typeof translated === 'string' && translated.trim(), `${id}: ${en}`);
    }
  }
  assert.equal(latexShortcutText('zh-CN', 'File rail'), '文件栏');
  assert.equal(latexShortcutText('en-US', 'File rail'), 'File rail');
  assert.equal(latexShortcutText('de-DE', 'Jump to definition'), 'Zur Definition springen');
  assert.match(latexShortcutText('ar-EG', 'When a file or folder has focus'), /\p{Script=Arabic}/u);
});


test('PDF preview offers its two native redo bindings on either platform without global interception', () => {
  for (const [platform, modifier] of [['windows', 'Control'], ['mac', 'Meta']]) {
    const undo = [modifier + '+Z'];
    const redo = platform === 'mac' ? ['Meta+Shift+Z', 'Meta+Y'] : ['Control+Y', 'Control+Shift+Z'];
    assert.deepEqual(latexShortcutKeys('pdf-undo', platform), undo);
    assert.deepEqual(latexShortcutKeys('pdf-redo', platform), redo);
    for (const stroke of [...undo, ...redo]) {
      assert.ok(findLatexShortcuts(stroke, english, platform).some(({ command, scope, group, native }) =>
        scope === 'pdf' && group === 'edit' && native && command === (undo.includes(stroke) ? 'pdf-undo' : 'pdf-redo')));
      const stage = pdfStage();
      const event = keyEvent(stroke, { target: stage, currentTarget: stage });
      runLatexShortcut(event, () => assert.fail('Leave PDF history to Preview'), { scope: 'pdf', platform });
      assert.equal(event.defaultPrevented, false);
    }
  }
});
