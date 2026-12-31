import { FailureMessage } from '../shared/FailureMessage.jsx';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, ChevronDown, ChevronRight, Ellipsis, File, FileCode2, FileImage, FilePlus2, FolderClosed, FolderOpen, FolderPlus, ListTree, Search, Upload } from 'lucide-react';
import { Button, Dialog, IconButton } from '../shared/ui.jsx';
import { useLanguage } from '../shared/locale.jsx';
import { isImageAsset, outline } from './authoring.js';
import { LocalDraftStatus } from './DraftSaveNotice.jsx';
import { fileTreeCopy } from './fileTreeCopy.js';
import { projectPathLabel } from './projectPaths.js';

const entryType = 'application/x-fellowera-latex-tree';
const parentPath = path => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true });

function fileTree(paths, explicitFolders) {
  const root = { folders: new Map(), files: [] };
  function directory(names) {
    let node = root;
    let path = '';
    for (const name of names) {
      path = path ? path + '/' + name : name;
      if (!node.folders.has(name)) node.folders.set(name, { path, folders: new Map(), files: [] });
      node = node.folders.get(name);
    }
    return node;
  }
  for (const folder of explicitFolders ?? []) directory(folder.split('/'));
  for (const path of paths) {
    const names = path.split('/');
    directory(names.slice(0, -1)).files.push({ path, name: names.at(-1) });
  }
  return root;
}

// Prefer hiding the folder prefix, then shorten the stem. Keep the type
// visible when a bibliography and a chapter have the same long name.
export function ProjectFileName({ path: rawPath }) {
  const path = projectPathLabel(rawPath);
  const start = path.lastIndexOf('/') + 1;
  const name = path.slice(start);
  const suffix = /\.[a-z0-9]{1,8}$/iu.exec(name);
  return <span className="latex-file-name" dir="ltr">
    {start > 0 && <bdi className="latex-file-prefix">{path.slice(0, start)}</bdi>}
    <bdi className="latex-file-stem">{suffix?.index ? name.slice(0, suffix.index) : name}</bdi>
    {suffix?.index > 0 && <bdi className="latex-file-extension">{suffix[0]}</bdi>}
  </span>;
}

function TreeRow({ entry, name, label, depth, current, expanded, activeDrop, menu, choose, tools, children }) {
  const more = menu === entry.path;
  const destination = entry.kind === 'folder' ? entry.path : parentPath(entry.path);
  const handle = useRef(null);
  return <div className="latex-tree-entry" data-tree-path={entry.path} data-tree-kind={entry.kind}>
    <div className="latex-tree-row-bar" data-drop-target={activeDrop || undefined} data-cut={tools.isCut(entry) || undefined}
      onDragOver={event => tools.dragOver(event, destination)} onDrop={event => tools.drop(event, destination)}>
      <button className={'latex-tree-row' + (entry.kind === 'file' ? ' latex-file-row' : '')}
        data-tree-select type="button" title={projectPathLabel(entry.path)} aria-label={projectPathLabel(name)} aria-current={current || undefined} aria-expanded={expanded}
        draggable style={{ '--level': depth }} onClick={choose}
        onDragStart={event => tools.dragStart(event, entry)} onDragEnd={tools.dragEnd}>
        {label}{entry.kind === 'file' ? <ProjectFileName path={name} /> : <span dir="auto">{projectPathLabel(name)}</span>}{children}
      </button>
      <IconButton ref={handle} icon={Ellipsis} label={tools.moreLabel(projectPathLabel(entry.path))}
        className="latex-tree-more" aria-expanded={more} onClick={() => tools.toggleMenu(entry.path)} />
    </div>
    {more && <div className="latex-tree-menu" role="group" aria-label={tools.moreLabel(projectPathLabel(entry.path))}>
      {tools.actions(entry, () => handle.current?.focus({ preventScroll: true }))}
    </div>}
  </div>;
}

function Tree({ node, active, main, onSelect, depth, folded, menu, dropPath, onFold, tools }) {
  return <>
    {[...node.folders].sort(([a], [b]) => byName(a, b)).map(([name, folder]) => {
      const closed = folded.has(folder.path);
      const Folder = closed ? FolderClosed : FolderOpen;
      const Chevron = closed ? ChevronRight : ChevronDown;
      return <div className="latex-tree-branch" key={folder.path}>
        <TreeRow entry={{ path: folder.path, kind: 'folder' }} name={name} depth={depth} expanded={!closed}
          label={<><Chevron className="latex-tree-chevron" size={14} /><Folder size={16} /></>} activeDrop={dropPath === folder.path}
          menu={menu} choose={() => onFold(folder.path)} tools={tools} />
        {!closed && <div className="latex-tree-children" style={{ '--level': depth }}>
          <Tree node={folder} active={active} main={main} onSelect={onSelect} depth={depth + 1}
            folded={folded} menu={menu} dropPath={dropPath} onFold={onFold} tools={tools} />
        </div>}
      </div>;
    })}
    {[...node.files].sort((a, b) => Number(b.path === main) - Number(a.path === main) || byName(a.name, b.name)).map(({ path, name }) => {
      const Icon = isImageAsset(path) ? FileImage : /\.bib$/i.test(path) ? BookOpen : /\.(?:tex|sty|cls)$/i.test(path) ? FileCode2 : File;
      return <TreeRow key={path} entry={{ path, kind: 'file' }} name={name} depth={depth} label={<Icon size={15} />}
        current={active === path} menu={menu} choose={() => onSelect({ path })} tools={tools}>
        {main === path && <i aria-hidden="true" />}
      </TreeRow>;
    })}
  </>;
}

function revealFocusedRailTab({ currentTarget: tabs, target: tab }) {
  if (tab.parentElement !== tabs || tabs.scrollWidth <= tabs.clientWidth) return;
  // Let the browser finish moving focus before correcting the tab row's scroll position.
  requestAnimationFrame(() => {
    if (tab !== tabs.ownerDocument.activeElement || tab.parentElement !== tabs || !tabs.clientWidth) return;
    const left = tabs.getBoundingClientRect().left + tabs.clientLeft;
    const right = left + tabs.clientWidth;
    const bounds = tab.getBoundingClientRect();
    if (bounds.left < left && bounds.right > right) return;
    if (bounds.left < left) tabs.scrollLeft += Math.floor(bounds.left - left);
    else if (bounds.right > right) tabs.scrollLeft += Math.ceil(bounds.right - right);
  });
}

export function ProjectRail({ project, active, select, persistent, draft, mode, onMode, search, onNewFile, onNewFolder, onUpload, onDropFiles, fileActivity,
  onRename, onRemove, onTreeOperation, canReplaceAttachment, onReplaceAttachment }) {
  const { t, locale } = useLanguage();
  const copy = fileTreeCopy(locale);
  const [folded, setFolded] = useState(() => new Set());
  const [menu, setMenu] = useState(null);
  const [clipboard, setClipboard] = useState(null);
  const [dropPath, setDropPath] = useState(null);
  const [move, setMove] = useState(null);
  const moveEntry = move?.entry;
  const [focusedPath, setFocusedPath] = useState(null);
  const treeRoot = useRef(null);
  const uploadControl = useRef(null);
  const dragged = useRef(null);
  const tree = useMemo(() => fileTree(Object.keys(project.files), project.folders), [project.files, project.folders]);
  const moveDestinations = useMemo(() => {
    if (!moveEntry) return [];
    const paths = [''];
    function collect(node) {
      for (const folder of node.folders.values()) {
        if (folder.path === moveEntry.path || folder.path.startsWith(moveEntry.path + '/')) continue;
        paths.push(folder.path);
        collect(folder);
      }
    }
    collect(tree);
    return paths.sort(byName);
  }, [tree, moveEntry]);
  const headings = useMemo(() => {
    if (mode !== 'outline') return [];
    return [project.main, ...Object.keys(project.files).filter((path) => path !== project.main && /\.tex$/i.test(path))]
      .flatMap(path => typeof project.files[path] === 'string'
        ? outline(project.files[path], { positions: true }).map(entry => ({ ...entry, path })) : []);
  }, [mode, project.main, project.files]);

  function fold(folder) {
    setMenu(null);
    setFolded(before => {
      const next = new Set(before);
      if (next.has(folder)) next.delete(folder); else next.add(folder);
      return next;
    });
  }

  function reveal(path, previous) {
    setFolded(before => {
      const next = new Set();
      for (const folder of before) {
        const moved = previous && (folder === previous || folder.startsWith(previous + '/'));
        next.add(moved ? path + folder.slice(previous.length) : folder);
      }
      for (let parent = parentPath(path); parent; parent = parentPath(parent)) next.delete(parent);
      return next;
    });
    setFocusedPath({ path });
  }

  useLayoutEffect(() => {
    if (!focusedPath) return;
    const row = [...(treeRoot.current?.querySelectorAll('[data-tree-path]') ?? [])]
      .find(element => element.dataset.treePath === focusedPath.path);
    const target = row?.querySelector('[data-tree-select]') ?? uploadControl.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    setFocusedPath(null);
  }, [focusedPath, tree, folded]);

  async function pasteInto(destination) {
    if (!clipboard) return;
    const current = clipboard;
    const result = await onTreeOperation({ kind: current.kind, entry: current.entry, destination });
    if (!result) return;
    if (current.kind === 'move') setClipboard(before => before === current ? null : before);
    if (result.target) reveal(result.target, current.kind === 'move' ? current.entry.path : null);
  }

  function dragEnd() {
    dragged.current = null;
    setDropPath(null);
  }

  function dragLeave(event) {
    if (!event.currentTarget.contains(event.relatedTarget)) setDropPath(null);
  }

  function dragOver(event, destination) {
    const internal = dragged.current && event.dataTransfer.types.includes(entryType);
    if (!internal && !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = internal ? 'move' : 'copy';
    setDropPath(destination);
  }

  async function drop(event, destination) {
    const files = event.dataTransfer.files;
    if (!dragged.current && files.length && onDropFiles) {
      event.preventDefault();
      event.stopPropagation();
      dragEnd();
      onDropFiles(files, destination);
      return;
    }
    if (!dragged.current || !event.dataTransfer.types.includes(entryType)) { dragEnd(); return; }
    event.preventDefault();
    event.stopPropagation();
    const entry = dragged.current;
    dragEnd();
    const result = await onTreeOperation({ kind: 'move', entry, destination });
    if (result?.target) reveal(result.target, entry.path);
  }

  function rename(entry) {
    onRename(entry, path => reveal(path, entry.path));
  }

  function navigate(event, entry) {
    const keys = ['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End'];
    if (!keys.includes(event.key) || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false;
    event.preventDefault();
    const rows = [...treeRoot.current.querySelectorAll('[data-tree-select]')];
    const index = rows.indexOf(event.target);
    const folder = entry.kind === 'folder';
    const collapsed = folded.has(entry.path);
    const rowPath = row => row.closest('[data-tree-path]').dataset.treePath;
    const forward = treeRoot.current.matches(':dir(rtl)') ? 'ArrowLeft' : 'ArrowRight';
    if (event.key === 'Home') rows[0]?.focus();
    else if (event.key === 'End') rows.at(-1)?.focus();
    else if (event.key === 'ArrowDown') rows[index + 1]?.focus();
    else if (event.key === 'ArrowUp') rows[index - 1]?.focus();
    else if (event.key === forward) {
      if (folder && collapsed) fold(entry.path);
      else if (folder && rows[index + 1] && parentPath(rowPath(rows[index + 1])) === entry.path) rows[index + 1].focus();
    } else if (folder && !collapsed) fold(entry.path);
    else rows.find(row => rowPath(row) === parentPath(entry.path))?.focus();
    return true;
  }

  function treeKeys(event) {
    const row = event.target.closest('[data-tree-path]');
    if (!row || !treeRoot.current?.contains(row)) return;
    const entry = { path: row.dataset.treePath, kind: row.dataset.treeKind };
    if (event.key === 'Escape' && menu) {
      event.preventDefault();
      setMenu(null);
      row.querySelector('.latex-tree-more')?.focus();
      return;
    }
    if (!event.target.hasAttribute('data-tree-select') || navigate(event, entry)) return;
    if (event.key === 'F2') {
      event.preventDefault();
      rename(entry);
    } else if (event.key === 'Delete' && entry.path !== project.main) {
      event.preventDefault();
      onRemove(entry, reveal);
    } else if (event.ctrlKey || event.metaKey) {
      const action = event.key.toLowerCase();
      if (action === 'x' || action === 'c') {
        event.preventDefault();
        setClipboard({ kind: action === 'x' ? 'move' : 'copy', entry });
      } else if (action === 'v' && clipboard) {
        event.preventDefault();
        void pasteInto(entry.kind === 'folder' ? entry.path : parentPath(entry.path));
      }
    }
  }

  function rowActions(entry, returnFocus) {
    const folder = entry.kind === 'folder';
    const act = action => () => { setMenu(null); returnFocus(); action(); };
    return <>
      {folder && <button type="button" onClick={event => { onUpload(event, entry.path); setMenu(null); returnFocus(); }}>{t('添加文件', 'Add files')}</button>}
      {folder && <button type="button" onClick={act(() => onNewFile(entry.path, reveal))}>{t('新建文件', 'New file')}</button>}
      {folder && <button type="button" onClick={act(() => onNewFolder(entry.path, reveal))}>{copy.newFolder}</button>}
      {!folder && canReplaceAttachment?.(entry.path) &&
        <button type="button" className="latex-tree-replace" onClick={act(() => onReplaceAttachment(entry.path))}>
          <Upload size={14} aria-hidden="true" />{t('替换附件…', 'Replace attachment…')}
        </button>}
      <button type="button" onClick={act(() => rename(entry))}>{t('重命名', 'Rename')}</button>
      <button type="button" onClick={act(() => setClipboard({ kind: 'move', entry }))}>{t('剪切', 'Cut')}</button>
      <button type="button" onClick={act(() => setClipboard({ kind: 'copy', entry }))}>{t('复制', 'Copy')}</button>
      <button type="button" onClick={act(() => setMove({ entry, error: '', busy: false }))}>{copy.moveToFolder}</button>
      {folder && clipboard && <button type="button" onClick={act(() => pasteInto(entry.path))}>{copy.pasteHere}</button>}
      {entry.path !== project.main && <button type="button" className="latex-tree-delete" onClick={act(() => onRemove(entry, reveal))}>
        {folder ? copy.deleteFolder : t('删除文件', 'Delete file')}</button>}
    </>;
  }

  const tools = {
    isCut: entry => clipboard?.kind === 'move' && clipboard.entry.path === entry.path,
    moreLabel: path => t('更多操作', 'More actions') + ' · ' + path,
    toggleMenu: path => setMenu(current => current === path ? null : path),
    dragStart: (event, entry) => {
      dragged.current = entry;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData(entryType, '1');
      setMenu(null);
    },
    dragOver, drop, dragEnd, actions: rowActions,
  };

  return <>
    <div className="latex-rail-tabs" onFocus={revealFocusedRailTab}>
      <button type="button" aria-pressed={mode === 'files'} onClick={() => onMode('files')}>{t('文件', 'Files')}</button>
      <button type="button" aria-pressed={mode === 'outline'} onClick={() => onMode('outline')}><ListTree size={14} />{copy.outline ?? t('大纲', 'Outline')}</button>
      <button type="button" aria-pressed={mode === 'search'} disabled={!project.main} onClick={() => onMode('search')}>
        <Search size={14} aria-hidden="true" />{t('搜索', 'Search')}
      </button>
    </div>
    {mode === 'files' && <>
      <div className="latex-file-tree-toolbar" onDragLeave={dragLeave} onDragOver={event => dragOver(event, '')} onDrop={event => drop(event, '')}
        data-drop-target={dropPath === '' || undefined}>
        <Button icon={Upload} ref={uploadControl} className="latex-file-upload" aria-label={t('添加文件', 'Add files')}
          tooltip={t('添加文件', 'Add files')} disabled={!project.main} onClick={event => onUpload(event, '')}>
          <span>{t('添加文件', 'Add files')}</span>
        </Button>
        <IconButton icon={FilePlus2} label={t('新建文件', 'New file')} disabled={!project.main} onClick={() => onNewFile('', reveal)} />
        <IconButton icon={FolderPlus} label={copy.newFolder} disabled={!project.main} onClick={() => onNewFolder('', reveal)} />
        {clipboard && <Button onClick={() => void pasteInto('')}>{copy.pasteHere}</Button>}
      </div>
      {fileActivity}
    </>}
    {mode === 'search' ? search : <div className="latex-tree" ref={treeRoot} onKeyDown={treeKeys} onDragLeave={dragLeave} onDragOver={event => dragOver(event, '')}
      onDrop={event => drop(event, '')}>
      {mode === 'files' ? <Tree node={tree} active={active} main={project.main} onSelect={select} depth={0} folded={folded}
        menu={menu} dropPath={dropPath} onFold={fold} tools={tools} />
        : headings.length ? headings.map(({ line, column, title, path, type }) =>
          <button type="button" key={path + ':' + line + ':' + column} title={path + ':' + line} className="latex-tree-row latex-outline-row"
            style={{ '--level': type === 'subsubsection' ? 2 : type === 'subsection' ? 1 : 0 }} onClick={() => select({ path, line, column })}>
            <span>{title}</span><small>{line}</small></button>)
          : <div className="latex-empty-outline">{t('源码中的章节会出现在这里。', 'Sections appear here as you write.')}</div>}
    </div>}
    {move && <Dialog title={copy.moveToFolder} dismiss={() => { if (!move.busy) setMove(null); }}>
      <form className="latex-dialog-form" onSubmit={async event => {
        event.preventDefault();
        if (move.busy) return;
        const destination = new FormData(event.currentTarget).get('destination');
        setMove({ ...move, busy: true, error: '' });
        try {
          const result = await onTreeOperation({ kind: 'move', entry: moveEntry, destination }, message => {
            setMove({ ...move, busy: false, error: message });
          });
          if (!result) { setMove(current => current && { ...current, busy: false }); return; }
          setMove(null);
          reveal(result.target, moveEntry.path);
        } catch (failure) {
          setMove({ ...move, busy: false, error: failure.message });
        }
      }}>
        <p><bdi>{projectPathLabel(moveEntry.path)}</bdi></p>
        <label>{copy.pickFolder}<select name="destination" disabled={move.busy} defaultValue={parentPath(moveEntry.path)}>
          {moveDestinations.map(path => <option key={path} value={path}>{path || t('项目', 'Project') + ' (/)'}</option>)}
        </select></label>
        {move.error && <p role="alert" className="error-text"><FailureMessage failure={move.error} /></p>}
        <div className="dialog-actions">
          <Button type="button" disabled={move.busy} onClick={() => setMove(null)}>{t('取消', 'Cancel')}</Button>
          <Button type="submit" disabled={move.busy} variant="primary">{copy.moveToFolder}</Button>
        </div>
      </form>
    </Dialog>}
    <div className="latex-rail-bottom">
      <LocalDraftStatus draft={draft} persistent={persistent} />
    </div>
  </>;
}
