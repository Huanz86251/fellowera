import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useMemo, useRef, useState } from 'react';
import { ArrowLeftRight } from 'lucide-react';
import { Button, Dialog, Segmented } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { paragraphKey, proseKeys } from './proseInput.js';
import { assetInsertion } from './authoring.js';
import { columnBlockProblem, columnBody, columnGeometry, columnLayoutSource, columnPlainText, splitColumnText, validColumnShare } from './columnLayout.js';
import { columnLayoutCopy } from './columnLayoutCopy.js';

const blank = { mode: 'text', value: '' };

export function layoutBlockPositions(t, count) {
  return count === 4
    ? [t('左上', 'Top left'), t('右上', 'Top right'), t('左下', 'Bottom left'), t('右下', 'Bottom right')]
    : [t('左栏', 'Left column'), t('右栏', 'Right column')];
}

export function ColumnsDialog({ project, location, existing, initialRows = 1, submit, amend, dismiss }) {
  const { t, locale } = useLanguage();
  const copy = columnLayoutCopy(locale);
  const first = useRef(null);
  const editor = useRef(null);
  const [caret, setCaret] = useState(null);
  const [blocks, setBlocks] = useState(() => [...(existing?.blocks || []), blank, blank, blank, blank].slice(0, 4));
  const [rows, setRows] = useState(existing ? existing.blocks.length / 2 : initialRows);
  const [active, setActive] = useState(existing?.selected ?? 0);
  const [widths, setWidths] = useState(existing?.widths ?? 'equal');
  const [spacing, setSpacing] = useState(existing?.spacing ?? 'standard');
  const [ratio, setRatio] = useState(String(existing?.leftShare ?? 50));
  const [error, setError] = useState('');
  const chosen = blocks[active];
  const visible = useMemo(() => blocks.slice(0, rows * 2), [blocks, rows]);
  const leftShare = Number(ratio);
  const validShare = validColumnShare(leftShare);
  const custom = widths === 'custom';
  const [left, right] = columnGeometry(widths, spacing, validShare ? leftShare : 50);
  const rightShare = Number((100 - leftShare).toFixed(1));
  const plain = chosen.mode === 'text' || !chosen.value.trim() ? chosen.value : columnPlainText(chosen.value);
  const positions = layoutBlockPositions(t, rows * 2);
  const problems = useMemo(() => visible.map((block) => columnBlockProblem(block, project)), [visible, project]);
  const invalid = problems[active] ? active : problems.findIndex(Boolean);
  const canSplit = chosen.mode === 'text' && active < 2 && !blocks[active + 2].value && chosen.value.trim().length > 1;
  const split = canSplit && caret?.block === chosen && splitColumnText(blocks, active, caret.offset);

  function splitAtCursor() {
    if (!split) return;
    setRows(2);
    setBlocks(split);
    setActive(active + 2);
    setError('');
    requestAnimationFrame(() => {
      editor.current?.focus();
      editor.current?.setSelectionRange(0, 0);
    });
  }

  function update(block) {
    setBlocks((current) => current.map((previous, index) => index === active ? block : previous));
    setError('');
  }

  function changeMode(mode) {
    if (mode === chosen.mode) return;
    const value = mode === 'text' ? plain : chosen.value.trim() ? columnBody(chosen) : '';
    if (value !== null) update({ mode, value });
  }

  function changeWidths(next) {
    if (next === 'custom') setRatio(String(Number((left * 100 / (left + right)).toFixed(1))));
    setWidths(next);
  }

  function swapColumns() {
    const [leftFirst, rightFirst, leftSecond, rightSecond] = blocks;
    setBlocks([rightFirst, leftFirst, rightSecond, leftSecond]);
  }

  function save(event) {
    event.preventDefault();
    if (invalid >= 0) return;
    try {
      const snippet = columnLayoutSource({ blocks: visible, widths, spacing, leftShare, project });
      if (existing) amend(snippet);
      else submit({ ...assetInsertion(project, location, snippet), additions: {}, project });
      dismiss();
    } catch (failure) { setError(failure.message); }
  }

  return <Dialog wide title={existing ? t('编辑内容布局', 'Edit content layout') : t('插入内容布局', 'Insert content layout')}
    initialFocus={first} dismiss={dismiss} className="latex-writing-dialog latex-content-dialog latex-column-dialog">
    <form className="latex-dialog-form latex-content-form" onSubmit={save}>
      <div className="latex-content-fields">
        {existing && <p className="latex-column-source"><code>{existing.path}:{existing.line}</code></p>}
        <p className="latex-help">{copy.size}</p>
        <div className="latex-column-options">
          <label>{t('行数', 'Rows')}<select ref={first} value={rows} onChange={(event) => {
            const next = Number(event.target.value);
            setRows(next);
            setActive((current) => Math.min(current, next * 2 - 1));
            setError('');
          }}>
            <option value={1}>{t('一行', '1 row')}</option>
            <option value={2}>{t('两行', '2 rows')}</option>
          </select></label>
          <label>{t('栏宽', 'Column widths')}<select value={widths} onChange={(event) => changeWidths(event.target.value)}>
            <option value="equal">{t('等宽', 'Equal')}</option>
            <option value="left">{t('左宽', 'Wide left')}</option>
            <option value="right">{t('右宽', 'Wide right')}</option>
            <option value="custom">{t('自定比例', 'Custom ratio')}</option>
          </select></label>
          <label>{t('间距', 'Spacing')}<select value={spacing} onChange={(event) => setSpacing(event.target.value)}>
            <option value="compact">{t('紧凑', 'Compact')}</option>
            <option value="standard">{t('标准', 'Standard')}</option>
            <option value="wide">{t('宽松', 'Wide')}</option>
          </select></label>
        </div>
        {custom && <div className="latex-column-ratio">
          <div className="latex-column-ratio-inputs">
            <label>{t('左栏比例 (%)', 'Left column share (%)')}
              <input type="number" min={1} max={99} step={0.1} value={ratio} aria-invalid={!validShare}
                aria-describedby="latex-column-ratio-help" onChange={(event) => setRatio(event.target.value)} />
            </label>
            <input type="range" min={1} max={99} step={0.1} value={validShare ? leftShare : 50}
              aria-label={t('调整左栏比例', 'Adjust left column share')} onChange={(event) => setRatio(event.target.value)} />
          </div>
          <div className="latex-column-ratio-track" aria-hidden="true"
            style={{ gridTemplateColumns: left + '% ' + right + '%' }}><i /><i /></div>
          <p id="latex-column-ratio-help" className={validShare ? 'latex-help' : 'error-text'}>
            {validShare ? t('右栏 {share}%，栏间距单独计算。', 'Right column {share}%. The gap is separate.', { share: rightShare })
              : t('输入 1 到 99，最多一位小数。', 'Enter 1 to 99 with up to one decimal place.')}
          </p>
        </div>}
        <div className="latex-column-map" role="group" aria-label={t('选择内容块', 'Choose a block')} data-spacing={spacing}
          style={{ gridTemplateColumns: 'minmax(72px,' + left + 'fr) minmax(72px,' + right + 'fr)', columnGap: (100 - left - right) + '%' }}>
          {visible.map((block, index) => <button key={index} type="button" aria-label={positions[index]} aria-pressed={active === index}
            onClick={() => { setActive(index); setError(''); }}>
            <strong aria-hidden="true">{positions[index]}</strong>
            <span aria-hidden="true">{block.value.trim().split('\n', 1)[0] || t('空', 'Empty')}</span>
          </button>)}
        </div>
        <div className="latex-column-editor">
          <div className="latex-column-editor-heading">
            <strong>{positions[active]}</strong>
            <Segmented label={t('内容格式', 'Block format')} items={[
              { id: 'text', label: t('文字', 'Text'), disabled: plain === null },
              { id: 'source', label: 'LaTeX' },
            ]} value={chosen.mode} onChange={changeMode} />
          </div>
          <textarea aria-label={chosen.mode === 'source' ? t('内容块源码', 'Block LaTeX source') : t('内容块文字', 'Block text')}
            ref={editor} aria-invalid={Boolean(problems[active])} aria-describedby={problems[active] ? 'latex-column-problem' : undefined}
            onSelect={canSplit ? ({ currentTarget: field }) => setCaret(field.selectionStart === field.selectionEnd
              ? { block: chosen, offset: field.selectionStart } : null) : undefined}
            className={chosen.mode === 'source' ? 'latex-column-code' : ''} value={chosen.value} rows={4}
            autoCapitalize={chosen.mode === 'source' ? 'off' : undefined} spellCheck={chosen.mode !== 'source'}
            onKeyDown={chosen.mode === 'text' ? paragraphKey : undefined}
            onChange={(event) => update({ ...chosen, value: event.target.value })} />
          {chosen.mode === 'text' && <p className="latex-help">{proseKeys(t)}</p>}
          {plain === null && <p className="latex-help">{t('在 LaTeX 模式中可保留这块内容的命令。', 'Keep this block’s commands in LaTeX mode.')}</p>}
          <div className="latex-column-editor-heading">
            <Button className="latex-column-swap" icon={ArrowLeftRight} onClick={swapColumns}>{t('互换左右内容', 'Swap left and right')}</Button>
            {canSplit && <Button disabled={!split} onClick={splitAtCursor}>{copy.split}</Button>}
          </div>
        </div>
      </div>
      <div className="latex-column-footer">
        {invalid >= 0 && <p id="latex-column-problem" className="error-text" role="alert">
          {invalid === active ? positions[invalid] : <Button aria-label={t('编辑内容块', 'Edit block') + ' · ' + positions[invalid]} onClick={() => {
            setActive(invalid);
            requestAnimationFrame(() => editor.current?.focus());
          }}>{positions[invalid]}</Button>} · <code dir="ltr">{problems[invalid]}</code> — {copy.outside}
        </p>}
        {rows === 1 && blocks.slice(2).some(({ value }) => value.trim()) && <p className="latex-help">
          {t('应用一行布局将移除第二行。切回两行可恢复这里的草稿。', 'Applying one row will remove the second row. Switch back to two rows to restore the draft here.')}
        </p>}
        {error && <p className="error-text" role="alert"><FailureMessage failure={error} /></p>}
        <div className="dialog-actions">
          <Button onClick={dismiss}>{t('取消', 'Cancel')}</Button>
          <Button type="submit" variant="primary" disabled={invalid >= 0 || custom && !validShare || visible.every(({ value }) => !value.trim())}>{existing
            ? t('应用并编译', 'Apply layout and compile') : t('插入并编译', 'Insert and compile')}</Button>
        </div>
      </div>
    </form>
  </Dialog>;
}
