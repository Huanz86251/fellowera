import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronDown, ChevronRight, ChevronUp, FileDiff } from 'lucide-react';
import { webLocale } from '../app/web-locales.js';
import { downloadBlob } from '../shared/io.js';
import { Button, IconButton, Loader, Pagination, useBlobUrl, useFocusRequest } from '../shared/ui.jsx';
import { isPrivateAssetReference } from './privateAssetReference.js';
import { useLanguage } from '../shared/locale.jsx';
import { changedVersionFiles, isCloudRestorableSource, restorationChoices, restorationPlan, versionFileDiff, versionLines, versionSettings } from './versionRecovery.js';
import { publicFontVersion } from './publicFont.js';
import pathConflictCopy from './version-path-conflict-copy.json' with { type: 'json' };

function choiceId({ path, setting, group }) {
  return JSON.stringify([path, setting, group?.from, group?.to]);
}

function DiffLines({ prefix, text, kind }) {
  return versionLines(text).map((line, index) => <span className={kind} key={index}>
    <span aria-hidden="true">{prefix}</span>{line.replace(/\r\n?$|\n$/u, '') || '\u00a0'}
  </span>);
}

const restorePageSize = 8;

function RestorePager({ offset, total, onChange }) {
  const bar = useRef(null);
  return <div className="latex-restore-pager latex-search-pagination" ref={bar}>
    <Pagination offset={offset} size={restorePageSize} total={total} onChange={next => {
      const item = bar.current.closest('.latex-version-confirm li');
      if (item) {
        const list = item.parentElement;
        list.scrollTop += item.getBoundingClientRect().top - list.getBoundingClientRect().top;
      } else bar.current.closest('.latex-cloud-history-content')?.scrollTo({ top: 0 });
      onChange(next);
    }} />
  </div>;
}

function historyScroller(bar) {
  const pane = bar.closest('.latex-cloud-history-content');
  return getComputedStyle(pane).overflowY === 'visible' ? pane.closest('.dialog-body') : pane;
}

function FileChanges({ file, groups, fragments, selection, choose, disabled, historical, versionNumbers, pager }) {
  const { t, formatNumber } = useLanguage();
  const fragmentId = useId();
  const stepBar = useRef(null);
  const [index, setIndex] = useState(0);
  const showSteps = Boolean(versionNumbers?.[1]) && groups.length > 1;
  useEffect(() => {
    const bar = stepBar.current;
    if (!bar) return;
    const pane = historyScroller(bar);
    const changes = bar.parentElement.getElementsByClassName('latex-version-hunk');
    function trackScroll() {
      const top = bar.getBoundingClientRect().bottom;
      const bottom = pane.getBoundingClientRect().bottom;
      const active = changes[index].getBoundingClientRect();
      if (active.bottom > top && active.top < bottom) return;
      // Find the first visible block even after a long scrollbar drag.
      let low = 0, high = changes.length - 1;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (changes[middle].getBoundingClientRect().bottom <= top) low = middle + 1;
        else high = middle;
      }
      setIndex(low);
    }
    pane.addEventListener('scroll', trackScroll);
    return () => pane.removeEventListener('scroll', trackScroll);
  }, [groups, index, showSteps]);

  function step(next) {
    const bar = stepBar.current;
    if (!bar || next < 0 || next >= groups.length) return;
    const target = bar.parentElement.getElementsByClassName('latex-version-hunk')[next];
    const pane = historyScroller(bar);
    setIndex(next);
    const region = pane.getBoundingClientRect();
    const block = target.getBoundingClientRect();
    if (block.top < bar.getBoundingClientRect().bottom || block.bottom > region.bottom) {
      pane.scrollTop += block.top - region.top - bar.offsetHeight;
    }
  }
  const whole = selection.has(choiceId({ path: file.path }));
  const canSelect = choose && file.kind === 'modified';
  return <div className="latex-diff" tabIndex={0} aria-label={t('源码差异', 'Source differences')}>
    {pager}
    {showSteps && <div className="latex-history-steps" ref={stepBar}>
      <bdi title={file.path}>{file.path}</bdi>
      <IconButton icon={ChevronUp} label={t('上一处改动', 'Previous change')}
        aria-disabled={index === 0} onClick={() => step(index - 1)} />
      <bdi role="status" aria-atomic="true">{formatNumber(index + 1)} / {formatNumber(groups.length)}</bdi>
      <IconButton icon={ChevronDown} label={t('下一处改动', 'Next change')}
        aria-disabled={index === groups.length - 1} onClick={() => step(index + 1)} />
    </div>}
    {groups.map((group, at) => {
      const before = formatNumber(group.oldLine);
      const after = formatNumber(group.newLine);
      const versionLine = (version, line) => t('版本 {version} 第 {line} 行', 'Version {version}, line {line}', { version, line });
      const label = versionNumbers?.[0] ? [versionLine(versionNumbers[0], before), versionNumbers[1]
        ? versionLine(versionNumbers[1], after) : t('当前第 {line} 行', 'Current line {line}', { line: after })].join(' · ')
        : historical ? t('采纳前第 {before} 行 · 采纳后第 {after} 行', 'Before line {before} · Applied line {after}', { before, after })
          : t('当前第 {current} 行 · 保存时第 {saved} 行', 'Current line {current} · Saved line {saved}', { current: after, saved: before });
      const choice = { path: file.path, group };
      const parts = fragments?.get(group);
      const selected = whole || selection.has(choiceId(choice));
      const savedEndsWithBreak = /[\r\n]$/u.test(group.saved);
      const currentEndsWithBreak = /[\r\n]$/u.test(group.current);
      return <section className="latex-version-hunk" key={group.from} aria-current={showSteps && index === at ? 'step' : undefined}>
        <header className="diff-location">
          {canSelect && !parts ? <label className="latex-version-check">
            <input type="checkbox" disabled={disabled} checked={selected}
              onChange={() => choose(choice)} />
            <span>{t('选择这一处变更', 'Select this change')}<small>{label}</small></span>
          </label> : <small>{label}</small>}
        </header>
        <pre><DiffLines prefix=" " text={group.before} kind="diff-context" />
          <DiffLines prefix="−" text={group.saved} kind="diff-removed" />
          <DiffLines prefix="+" text={group.current} kind="diff-added" />
          <DiffLines prefix=" " text={group.after} kind="diff-context" /></pre>
        {canSelect && parts && <div className="latex-version-fragments" role="group"
          aria-label={t('可单独恢复的文字变更', 'Separate text changes')}>
          {parts.map((part) => {
            const choice = { path: file.path, group: part };
            const key = choiceId(choice);
            const labelGroup = versionNumbers ? numberContext(part, file.after) : part;
            const detail = excerpt(labelGroup.current || labelGroup.saved, true);
            const description = versionNumbers && fragmentId + '-' + part.from;
            return <div key={key} className="latex-version-fragment">
              <label className="latex-version-check">
                <input type="checkbox" disabled={disabled} checked={selected || selection.has(key)}
                  aria-describedby={description} aria-label={t('选择文字变更 ', 'Select text change ') + detail}
                  onChange={() => choose(choice, group)} />
                {description ? <GroupExcerpt group={labelGroup} inlineId={description} />
                  : <span>{t('选择这一处文字修改', 'Select this text change')}</span>}
              </label>
              {!description && <GroupExcerpt group={part} />}
            </div>;
          })}
        </div>}
        {group.to === file.after?.length && group.saved && group.current && savedEndsWithBreak !== currentEndsWithBreak
          && <small className="latex-version-newline">{versionNumbers?.[1]
            ? t('版本 {version} 没有末尾换行。', 'Version {version} has no final line break.', {
              version: versionNumbers[savedEndsWithBreak ? 1 : 0],
            }) : savedEndsWithBreak
            ? historical ? t('采纳后移除了末尾换行。', 'The application removed the final line break.')
              : t('当前稿没有末尾换行。', 'The current draft has no final line break.')
            : historical ? t('采纳后增加了末尾换行。', 'The application added a final line break.')
              : t('保存的版本没有末尾换行。', 'The saved version has no final line break.')}</small>}
        {group.saved !== group.current && group.saved.replace(/\r\n?/gu, '\n') === group.current.replace(/\r\n?/gu, '\n')
          && <small className="latex-version-newline">{t('换行格式已更改。', 'Line endings changed.')}</small>}
      </section>;
    })}
  </div>;
}

export function RevisionAsset({ data, path, label }) {
  const { t, formatNumber } = useLanguage();
  const image = /\.(png|jpe?g)$/i.test(path);
  const blob = useMemo(() => image && data instanceof Uint8Array ? new Blob([data], {
    type: /\.png$/i.test(path) ? 'image/png' : 'image/jpeg',
  }) : null, [image, data, path]);
  const url = useBlobUrl(blob);
  const bytes = data instanceof Uint8Array ? data.byteLength
    : isPrivateAssetReference(data) ? data.bytes : null;
  const amount = bytes === null ? null : formatNumber(bytes);
  return <figure className="latex-version-asset">
    <figcaption>{label}</figcaption>
    {url && <img src={url} alt={label + ' · ' + path} />}
    <small>{amount !== null ? amount + ' ' + t('字节', 'bytes') : data === undefined ? t('无此文件', 'No file') : t('文本文件', 'Text file')}</small>
  </figure>;
}

function excerpt(value, showWhitespace) {
  const readable = showWhitespace ? value.replace(/\r\n|\r|\n/g, '↵').replaceAll('\t', '⇥').replaceAll(' ', '·') : value.trim();
  const chars = Array.from(readable);
  return chars.length > 108 ? chars.slice(0, 108).join('') + '…' : chars.join('');
}

// A one-digit edit in 11 and another in 21 can both read "1 to 0".
// Expand only the label. The patch must keep its exact original offsets.
function numberContext(group, text) {
  if (!/^[\p{Nd}.,]+$/u.test(group.current + group.saved)) return group;
  const prefix = text.slice(Math.max(0, group.from - 40), group.from).match(/[+−-]?\p{Nd}+(?:[.,]\p{Nd}*)?$/u)?.[0] ?? '';
  const suffix = text.slice(group.to, group.to + 40).match(/^\p{Nd}*(?:[.,]\p{Nd}+)?/u)?.[0] ?? '';
  if (!prefix && !suffix) return group;
  return { current: prefix + group.current + suffix, saved: prefix + group.saved + suffix };
}

function GroupExcerpt({ group, inlineId }) {
  const { t } = useLanguage();
  const showWhitespace = group.current.trim() === group.saved.trim();
  const display = (value) => excerpt(value, showWhitespace) || t('（空白）', '(empty)');
  if (inlineId) return <span id={inlineId} className="latex-restore-pair">
    <span>{t('当前稿', 'Current draft')} <code dir="auto">{display(group.current)}</code></span>
    <ChevronRight size={15} aria-hidden="true" />
    <span>{t('恢复为', 'Restore as')} <code dir="auto">{display(group.saved)}</code></span>
  </span>;
  return <dl className="latex-restore-excerpt">
    <div><dt>{t('当前稿', 'Current draft')}</dt><dd><code>{display(group.current)}</code></dd></div>
    <div><dt>{t('恢复为', 'Restore as')}</dt><dd><code>{display(group.saved)}</code></dd></div>
  </dl>;
}

function RestoreFileSummary({ change, changesLabel, paged }) {
  const [offset, setOffset] = useState(0);
  const { path, whole, groups } = change;
  const { t, locale, formatNumber } = useLanguage();
  const numbered = paged && !whole && groups.length > 1;
  const showPages = numbered && groups.length > restorePageSize;
  const visible = showPages ? groups.slice(offset, offset + restorePageSize) : groups;
  return <li aria-label={path}>
    <div className="latex-restore-file-heading">
      <strong dir="auto">{path}</strong>
      <span>{numbered ? t('{count} 项变更', new Intl.PluralRules(locale).select(groups.length) === 'one'
        ? '{count} change' : '{count} changes', { count: formatNumber(groups.length) }) : changesLabel(change)}</span>
      {showPages && <RestorePager offset={offset} total={groups.length} onChange={setOffset} />}
    </div>
    {!whole && visible.map(group => numbered
      ? <div className="latex-restore-line" key={group.from}>
        <span>{t('当前第 {line} 行', 'Current line {line}', { line: formatNumber(group.newLine) })}</span>
        <GroupExcerpt group={numberContext(group, change.text)} />
      </div>
      : <GroupExcerpt key={group.from} group={paged ? numberContext(group, change.text) : group} />)}
  </li>;
}

function RestoringSelection({ plan, error, busy, back, apply, focus, labelFor, valueFor, sourceLabel, shared, sharedSourceRestore }) {
  const { t, formatNumber, locale } = useLanguage();
  const lineList = new Intl.ListFormat(locale, { type: 'unit', style: 'short' });
  function changesLabel({ value, text, whole, groups }) {
    if (value === undefined) return t('移除此文件', 'Remove file');
    if (text === undefined) return t('找回文件', 'Bring back file');
    if (whole) return t('恢复整个文件', 'Restore whole file');
    const lines = [...new Set(groups.map(({ newLine }) => newLine))].map(formatNumber);
    return lines.length === 1 ? t('当前第 {line} 行', 'Current line {line}', { line: lines[0] })
      : t('当前第 {lines} 行', 'Current lines {lines}', { lines: lineList.format(lines) });
  }
  return <div className="latex-version-confirm">
    <h3 ref={focus} tabIndex={-1}>{t('确认在当前项目中恢复', 'Confirm restoration in this project')}</h3>
    <p className="latex-help"><strong>{t('恢复来源：{version}', 'Restore from {version}', { version: sourceLabel })}</strong></p>
    <p className="latex-help">{sharedSourceRestore
      ? t('确认后会保存当前稿的恢复点，并把选中的内容恢复到协作稿。更改会同步给房间成员。',
        'Confirm to keep a recovery point and restore the selected content in the shared draft. The change will sync to the room.')
      : t('恢复选中的内容前，浏览器会尝试保存当前稿的恢复点。',
        'The browser will try to save a recovery point for your current draft before restoring the selected content.')}
      {shared && !sharedSourceRestore && ' ' + t('选中的改动会同步给房间成员。', 'Selected changes will sync to the room.')}
      {sharedSourceRestore && ' '}
      {sharedSourceRestore && t('准备好后，保存云端版本即可将这些改动记录到历史。',
        'Save a cloud version when you are ready to keep these changes in history.')}</p>
    <ul aria-label={t('将恢复的内容', 'Changes to restore')}>
      {plan.changes.map(change => <RestoreFileSummary key={change.path} change={change}
        changesLabel={changesLabel} paged={sharedSourceRestore} />)}
      {Object.keys(plan.settings).map((key) => <li key={key}><strong>{labelFor(key)}</strong><span>{valueFor(key)}</span></li>)}
    </ul>
    {error && <p role="alert" className="error-text"><FailureMessage failure={error} /></p>}
    <div className="dialog-actions">
      <Button onClick={back} disabled={busy}>{t('返回差异', 'Back to differences')}</Button>
      <Button onClick={apply} variant="primary" disabled={busy}>{busy ? t('正在恢复…', 'Restoring…') : t('确认恢复', 'Confirm restore')}</Button>
    </div>
  </div>;
}

export function VersionComparison({ saved, name, current, back, refresh, restore, initialHeading, shared = false, sharedSourceRestore = false, initialPath, previousView, savedRevisions }) {
  const { locale, t, formatNumber } = useLanguage();
  const historical = !restore;
  const versionNumbers = savedRevisions?.map(revision => formatNumber(revision));
  const versionLabels = versionNumbers?.map(version => t('版本 {version}', 'Version {version}', { version }));
  const beforeLabel = versionLabels?.[0] ?? (historical ? t('采纳前', 'Before application') : t('保存的版本', 'Saved version'));
  const afterLabel = versionLabels?.[1] ?? (historical ? t('采纳后', 'After application') : t('当前稿', 'Current draft'));
  const changed = useMemo(() => changedVersionFiles(saved.files, current.files,
    sharedSourceRestore ? isCloudRestorableSource : undefined), [saved, current, sharedSourceRestore]);
  const [path, setPath] = useState(changed.find((file) => file.path === initialPath)?.path || changed[0]?.path || '');
  const [diff, setDiff] = useState(null);
  const [offsets, setOffsets] = useState(() => previousView?.offsets ?? new Map());
  const offset = offsets.get(path) ?? 0;
  const setOffset = next => setOffsets(previous => new Map(previous).set(path, next));
  const visitedInsertions = useRef(new Map());
  const [selection, setSelection] = useState(() => new Map());
  const [validation, setValidation] = useState('');
  const [plan, setPlan] = useState(null);
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const activeRestore = useRef(null);
  const [comparisonFocus, focusComparison] = useFocusRequest();
  const [confirmFocus, focusConfirm] = useFocusRequest();
  const heading = useCallback((element) => {
    comparisonFocus.current = element;
    if (initialHeading) initialHeading.current = element;
  }, [comparisonFocus, initialHeading]);
  const file = changed.find((entry) => entry.path === path);
  const isBinary = file?.before instanceof Uint8Array || file?.after instanceof Uint8Array ||
    isPrivateAssetReference(file?.before) || isPrivateAssetReference(file?.after);
  const fields = sharedSourceRestore ? [] : versionSettings.filter((key) => (saved[key] ?? false) !== (current[key] ?? false));
  const wholeChoice = { path };
  const whole = selection.has(choiceId(wholeChoice));
  const groups = diff?.file === file ? diff?.groups : null;
  const splitChanges = !historical && file?.kind === 'modified' && (sharedSourceRestore || saved.overlapFiles?.includes(path));
  const paged = sharedSourceRestore && groups?.length > restorePageSize;
  const start = paged && offset < groups.length ? offset : 0;
  const visible = useMemo(() => paged ? groups.slice(start, start + restorePageSize) : groups, [groups, paged, start]);
  const { fragments, insertions } = useMemo(() => splitChanges && visible
    ? restorationChoices(visible, previousView?.insertions.get(path)) : {},
  [splitChanges, visible, path, previousView]);
  useEffect(() => {
    if (sharedSourceRestore && insertions) {
      const hints = visitedInsertions.current;
      if (!hints.has(path)) hints.set(path, new Map());
      for (const [key, value] of insertions) hints.get(path).set(key, value);
    }
  }, [sharedSourceRestore, path, insertions]);
  const all = fields.every((setting) => selection.has(choiceId({ setting })))
    && changed.every(({ path }) => selection.has(choiceId({ path })));

  useEffect(() => () => activeRestore.current?.abort(), []);

  useEffect(() => {
    if (!file || isBinary) return;
    let active = true;
    Promise.resolve().then(() => versionFileDiff(file.before ?? '', file.after ?? '')).then((groups) => {
      if (active) setDiff({ file, groups });
    }).catch(() => { if (active) setDiff({ file, groups: null }); });
    return () => { active = false; };
  }, [file, isBinary]);

  function choose(choice, parent) {
    setValidation('');
    setSelection((previous) => {
      const next = new Map(previous);
      const key = choiceId(choice);
      // A whole file includes unvisited pages. Expand just the line being
      // unchecked, keeping other groups intact until their own first edit.
      const unselectWhole = choice.group && next.delete(choiceId({ path: choice.path }));
      const unselectParent = parent && next.delete(choiceId({ path: choice.path, group: parent }));
      if (unselectWhole || unselectParent) {
        const add = group => {
          const part = { path: choice.path, group };
          next.set(choiceId(part), part);
        };
        if (unselectWhole) {
          for (const group of groups) {
            if (group === (parent ?? choice.group)) continue;
            if (!paged && fragments?.has(group)) fragments.get(group).forEach(add);
            else add(group);
          }
        }
        if (parent) {
          for (const part of fragments.get(parent)) if (part !== choice.group) add(part);
        }
      } else if (!next.delete(key)) {
        if (choice.path && !choice.group) {
          for (const [id, item] of next) if (item.path === choice.path) next.delete(id);
        }
        next.set(key, choice);
      }
      return next;
    });
  }

  function selectAll() {
    setValidation('');
    const choices = all ? [] : [...fields.map((setting) => ({ setting })), ...changed.map(({ path }) => ({ path }))];
    setSelection(new Map(choices.map((choice) => [choiceId(choice), choice])));
  }

  function review() {
    try {
      setPlan(restorationPlan(saved, current, selection.values()));
      setValidation('');
      focusConfirm();
    } catch (error) {
      if (error.code === 'project-file-folder-conflict') {
        const [before, after] = pathConflictCopy[webLocale(locale).id].split('{path}');
        setValidation(<>{before}<bdi>{error.path}</bdi>{after}</>);
      } else {
        setValidation(error.code === 'version-restore-main-file'
          ? t('选中的内容必须含有有效的 .tex 主文件。请同时选择主文件设置和对应文件。',
            'The selection needs a valid main .tex file. Select its version setting and file together.') : error.message);
      }
    }
  }

  async function apply() {
    if (activeRestore.current) return;
    const controller = new AbortController();
    activeRestore.current = controller;
    setBusy(true);
    setValidation('');
    try {
      const applied = await restore(plan, controller.signal);
      if (!applied && !controller.signal.aborted) {
        setStale(true);
        setPlan(null);
        setValidation(t('打开对照后，当前项目有改动。请重新比较后再选择要恢复的内容。',
          'The current project changed after you opened this comparison. Refresh it and select the changes again.'));
        focusComparison();
      }
    } catch (error) {
      if (!controller.signal.aborted && error.name !== 'AbortError') setValidation(error.message);
    } finally {
      activeRestore.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const states = {
    added: historical ? t('新增', 'Added') : t('当前稿新增', 'New in current draft'),
    removed: historical ? t('删除', 'Removed') : t('当前稿已删除', 'Deleted in current draft'),
    modified: t('已修改', 'Modified'),
  };
  const labels = { title: t('项目名', 'Project name'), main: t('主文件', 'Main document'), engine: t('编译器', 'Engine'),
    regenerateBibliography: t('参考文献编译', 'Bibliography build'), publicFont: t('字体', 'Font') };
  const fieldValue = (project, key) => {
    if (key === 'regenerateBibliography') return project[key] ? t('从源文件重建', 'Rebuild from sources') : t('优先使用已有 .bbl', 'Prefer supplied .bbl');
    if (key === 'publicFont') return (publicFontVersion(project.publicFont)?.name ?? project.publicFont) || t('未设置', 'Unset');
    return project[key];
  };

  if (plan) return <RestoringSelection plan={plan} error={validation} busy={busy} focus={confirmFocus} shared={shared} sharedSourceRestore={sharedSourceRestore}
    sourceLabel={versionLabels?.[0] ?? name} labelFor={(key) => labels[key]} valueFor={(key) => fieldValue(saved, key)}
    apply={apply} back={() => { setPlan(null); setValidation(''); focusComparison(); }} />;

  const SettingRow = historical ? 'div' : 'label';
  return <div className="latex-version-compare">
    <div className="latex-compare-header">
      {back && <Button icon={ArrowLeft} onClick={back}>
        {historical ? t('返回审阅记录', 'Back to review records') : t('返回版本列表', 'Back to versions')}</Button>}
      <h3 ref={heading} tabIndex={-1}>{name}</h3>
    </div>
    <div className="latex-version-legend" aria-label={t('对照图例', 'Comparison key')}>
      <span className="latex-legend-saved">− {beforeLabel}</span>
      <span className="latex-legend-current">+ {afterLabel}</span>
    </div>
    {sharedSourceRestore && changed.length > 0 && <p className="latex-help">
      {t('可以恢复现有 LaTeX 和参考文献文件中的修改。', 'Restore changes in existing LaTeX and bibliography files.')}
    </p>}
    {fields.map((key) => {
      const choice = { setting: key };
      return <SettingRow className="latex-compare-setting latex-version-check" key={key}>
        {!historical && <input type="checkbox" disabled={stale} checked={selection.has(choiceId(choice))} onChange={() => choose(choice)} />}
        <span>{labels[key]}</span><del>{fieldValue(saved, key)}</del><ChevronRight size={14} aria-hidden="true" /><ins>{fieldValue(current, key)}</ins>
      </SettingRow>;
    })}
    {changed.length ? <div className="latex-dialog-form">
      <label>{t('有变更的文件', 'Changed files')}<select value={path} onChange={event => setPath(event.target.value)}>
        {changed.map(({ path: name, kind }) => <option key={name} value={name}>{name} · {states[kind]}</option>)}
      </select></label>
      {!historical && <label className="latex-version-check latex-version-whole">
        <input type="checkbox" disabled={stale} checked={whole} onChange={() => choose(wholeChoice)} />
        {file.kind === 'removed' ? t('找回此文件', 'Bring back this file')
          : file.kind === 'added' ? t('移除当前稿新增的文件', 'Remove this new file') : t('恢复整个文件', 'Restore whole file')}
      </label>}
      {isBinary ? <div className="latex-version-assets">
        <RevisionAsset data={file.before} path={path} label={beforeLabel} />
        <RevisionAsset data={file.after} path={path} label={afterLabel} />
      </div> : diff?.file !== file ? <Loader>{t('正在比较源码…', 'Comparing source…')}</Loader>
        : groups ? <FileChanges key={path} file={file} groups={visible} fragments={fragments} selection={selection}
          pager={paged && <RestorePager offset={start} total={groups.length} onChange={setOffset} />}
          choose={historical ? undefined : choose} disabled={stale} historical={historical} versionNumbers={versionNumbers} />
          : savedRevisions ? <p className="latex-help">{t('此文件太大，无法在这里比较。请下载源码 ZIP 查看完整文件。',
            'This file is too large to compare here. Download the source ZIP to inspect it.')}</p>
          : historical ? <div className="latex-inline-actions">
            <Button onClick={() => downloadBlob(new Blob([file.before ?? '']), 'before-' + path.split('/').at(-1))} disabled={file.before === undefined}>
              {t('下载采纳前的文件', 'Download file before application')}</Button>
            <Button onClick={() => downloadBlob(new Blob([file.after ?? '']), 'applied-' + path.split('/').at(-1))} disabled={file.after === undefined}>
              {t('下载采纳后的文件', 'Download applied file')}</Button>
          </div> : <p className="latex-help">{t('打开版本副本可查看完整内容。', 'Open a version copy to inspect the complete file.')}</p>}
    </div> : <p className="latex-help">{sharedSourceRestore
      ? t('现有 LaTeX 或参考文献文件没有改动。', 'No changes in existing LaTeX or bibliography files.')
      : t('文件内容一致。', 'The files have identical contents.')}</p>}
    {!historical && (fields.length > 0 || changed.length > 0) && <footer className="latex-version-actions">
      {validation && <p role="alert" className="error-text">{validation}</p>}
      {stale ? <Button icon={FileDiff}
        onClick={() => sharedSourceRestore ? refresh({ path, offsets, insertions: visitedInsertions.current }) : refresh()}>{t('刷新对照', 'Refresh comparison')}</Button> : <div className="dialog-actions">
        <Button onClick={selectAll}>{all ? t('取消全选', 'Clear all') : t('全选', 'Select all')}</Button>
        <Button variant="primary" onClick={review} disabled={!selection.size}>
          {t('审阅恢复内容', 'Review restoration')}{selection.size ? ' (' + selection.size + ')' : ''}
        </Button>
      </div>}
    </footer>}
  </div>;
}
