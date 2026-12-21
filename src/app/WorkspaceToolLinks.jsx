import React from 'react';
import { ChevronDown } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { pdfTaskLabel, popularPdfTools } from './navigation-tools.js';
import { converterAnchor, directoryHeadingId, toolGroupHeadingId } from './tool-pages.js';
import { latexWorkbenchHref, toolHref } from './web-locales.js';

const jsonTools = ['json-viewer', 'jsonl-viewer', 'json-formatter', 'json-validator', 'json-schema-generator', 'json-diff', 'yaml-json'];
const featuredWorksheetTools = ['excel-viewer', 'csv-viewer', 'csv-to-excel', 'excel-to-csv', 'office-to-pdf'];

function ToolMenu({ className, panelClass, name, children }) {
  return <details className={className} onBlur={(event) => {
    if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
  }} onKeyDown={(event) => {
    if (event.key !== 'Escape' || !event.currentTarget.open) return;
    event.preventDefault();
    event.currentTarget.open = false;
    event.currentTarget.querySelector('summary').focus();
  }}>
    <summary>{name}<ChevronDown size={14} aria-hidden="true" /></summary>
    <div className={panelClass}>{children}</div>
  </details>;
}

export function DiscoveryToolLinks({ locale, toolId, copy, onDraw, onDirectory, latexWorkbench, directoryOnPage, searchButton }) {
  const { t } = useLanguage();
  const home = toolHref(null, locale.id);
  const directory = (directoryOnPage ? '' : home) + '#';
  const directoryClick = (event) => {
    if (!onDirectory || event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onDirectory(event.currentTarget.hash);
  };
  const links = (ids) => ids.map((id) => <a key={id} href={toolHref(id, locale.id)}
    aria-current={toolId === id ? 'page' : undefined}>
    <bdi>{pdfTaskLabel(id, copy, t)}</bdi>
  </a>);
  const pdfLinks = <>
    {links(popularPdfTools)}
    <a className="workspace-group-link" href={directory + toolGroupHeadingId('pdf')} onClick={directoryClick}>{copy.groups.pdf}</a>
  </>;
  const drawing = t('绘图工作台', 'Diagram Studio');
  const drawLink = onDraw ? <button type="button" onClick={(event) => {
    const menu = event.currentTarget.closest('.discovery-compact-nav');
    if (menu) {
      menu.open = false;
      menu.querySelector('summary').focus({ preventScroll: true });
    }
    onDraw();
  }}>{drawing}</button> :
    <a href={toolHref('diagram-editor', locale.id) + '?tool=diagram&view=projects'} rel="nofollow">{drawing}</a>;
  const latexLink = <a href={latexWorkbenchHref(locale.id, undefined, latexWorkbench)} target="_blank" rel="noopener"
    aria-label={t('LaTeX 工作台', 'LaTeX workbench')} title={t('在新标签页打开', 'Open in a new tab')}>LaTeX</a>;
  const conversions = <a className="discovery-converters-link" href={directory + toolGroupHeadingId('converters')}
    onClick={directoryClick}>{copy.groups.converters}</a>;
  const allTools = <a className="discovery-directory-link" href={directory + directoryHeadingId} onClick={directoryClick}>{copy.directory.label}</a>;
  return <>
    <div className="discovery-wide-nav">
      <ToolMenu className="discovery-tool-menu" panelClass="discovery-tool-options discovery-pdf-options" name="PDF">
        {pdfLinks}
      </ToolMenu>
      <ToolMenu className="discovery-tool-menu" panelClass="discovery-tool-options" name="JSON / JSONL">
        {links(jsonTools)}
        <a className="workspace-group-link" href={directory + converterAnchor('structured')} onClick={directoryClick}>{copy.groups.converters}</a>
      </ToolMenu>
      <ToolMenu className="discovery-tool-menu" panelClass="discovery-tool-options" name="Excel / CSV">
        {links(featuredWorksheetTools)}
        <a className="workspace-group-link" href={directory + converterAnchor('worksheet')} onClick={directoryClick}>{t('导出表格', 'Export table')}</a>
      </ToolMenu>
      {drawLink}
      {latexLink}
      {conversions}
      {allTools}
      {searchButton}
    </div>
    <ToolMenu className="discovery-tool-menu discovery-compact-nav" panelClass="discovery-tool-options" name={t('工具', 'Tools')}>
      {searchButton}
      <div className="discovery-compact-shortcuts">
        <a href={directory + directoryHeadingId} onClick={directoryClick}>{copy.directory.label}</a>
        {conversions}
        {drawLink}
        {latexLink}
      </div>
      <div className="discovery-pdf-options">{pdfLinks}</div>
      {links(['pdf-viewer', 'json-viewer', 'jsonl-viewer', 'json-formatter', 'excel-viewer', 'csv-viewer'])}
    </ToolMenu>
  </>;
}
