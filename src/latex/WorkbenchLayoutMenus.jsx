import { useState } from 'react';
import { Columns2, FileCode2, FileText, LayoutGrid, Maximize2, PanelLeft, Pencil, ScanEye } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { webLocale } from '../app/web-locales.js';
import layoutCopy from './workbench-layout-copy.json';
import { latexThemeOptions } from './themePreference.js';

export function useWorkbenchLayoutCopy() {
  const { locale } = useLanguage();
  return layoutCopy[webLocale(locale).id] ?? layoutCopy.en;
}

export function WorkbenchMenu({ category, label, icon: Icon, tooltip, className = '', triggerRef, badge, description, children }) {
  const [expanded, setExpanded] = useState(false);
  return <details className={`latex-menu latex-workbench-menu ${className}`} name="latex-workbench-menu" data-workbench-menu={category}
    onToggle={event => {
      if (event.target === event.currentTarget) setExpanded(event.currentTarget.open);
    }}
    onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
    }}>
    <summary ref={triggerRef} className="button" aria-label={label} aria-description={description} {...(!expanded && tooltip(label))}>
      <Icon size={16} aria-hidden="true" /><span>{label}</span>{badge}
    </summary>
    <div className="latex-menu-pop">{children}</div>
  </details>;
}

export function runWorkbenchMenuAction(event, action) {
  const menu = event.currentTarget.closest('.latex-workbench-menu');
  const launcher = menu.querySelector(':scope > summary');
  menu.open = false;
  launcher.focus({ preventScroll: true });
  action(launcher);
}

export function WorkbenchLayoutMenus({ selected, projectOpen, choose, tooltip, theme, children }) {
  const { t } = useLanguage();
  const copy = useWorkbenchLayoutCopy();
  const layouts = [
    ['writing', Pencil, copy.writing],
    ['split', Columns2, t('并排显示', 'Side by side')],
    ['proofreading', ScanEye, copy.proofreading],
    ['source', FileCode2, copy.source],
    ['pdf', FileText, copy.preview],
  ];
  const viewLabel = copy.menus.view;

  function closeMenu(event) {
    const menu = event.currentTarget.closest('.latex-layout-entry');
    const launcher = menu.querySelector(':scope > summary');
    menu.open = false;
    for (const submenu of menu.querySelectorAll('.latex-layout-submenu[open]')) submenu.open = false;
    return launcher;
  }

  function select(event, action) {
    const launcher = closeMenu(event);
    choose(action, launcher);
    if (action !== 'focus') launcher.focus({ preventScroll: true });
  }

  const options = <div className="latex-layout-options">
    {layouts.map(([key, Icon, label]) => <button key={key} type="button" aria-pressed={selected === key}
      onClick={event => select(event, key)}><Icon size={16} aria-hidden="true" />{label}</button>)}
    <div className="latex-layout-actions">
      <button type="button" aria-pressed={projectOpen} onClick={event => select(event, 'project')}>
        <PanelLeft size={16} aria-hidden="true" />{copy.project}</button>
      <button type="button" onClick={event => select(event, 'focus')}>
        <Maximize2 size={16} aria-hidden="true" />{copy.focus}<kbd aria-hidden="true">Esc</kbd></button>
      <button type="button" onClick={event => select(event, 'reset')}>{t('恢复默认布局', 'Restore default layout')}</button>
    </div>
  </div>;

  return <WorkbenchMenu category="view" label={viewLabel} icon={LayoutGrid} tooltip={tooltip} className="latex-layout-entry latex-view-menu">
    <details className="latex-layout-submenu latex-layout-menu" name="latex-view-options">
      <summary>{copy.layout}</summary>
      {options}
    </details>
    <details className="latex-layout-submenu" name="latex-view-options">
      <summary>{copy.theme}</summary>
      <div className="latex-layout-options">
        {latexThemeOptions.map(choice => <button type="button" key={choice} aria-pressed={theme.choice === choice}
          onClick={event => {
            const launcher = closeMenu(event);
            theme.change(choice);
            launcher.focus({ preventScroll: true });
          }}>{copy.themeOptions[choice]}</button>)}
      </div>
    </details>
    {children}
    <button type="button" className="latex-layout-reset-shortcut" onClick={event => select(event, 'reset')}>
      {t('恢复默认布局', 'Restore default layout')}</button>
  </WorkbenchMenu>;
}
