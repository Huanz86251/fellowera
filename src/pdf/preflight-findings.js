import { declaredProfile } from './xmp-packet.js';

const status = (valid) => valid ? 'ok' : 'problem';
const item = (id, state, pages = [], detail) => ({ id, state, pages, detail });

function declaration(profile, metadata) {
  if (!metadata || metadata.state === 'unreadable') return item('declaration', 'limited');
  const claim = declaredProfile(metadata, profile.kind);
  if (!claim) return item('declaration', 'problem');
  return item('declaration', claim.id === profile.id ? 'ok' : 'review', [], claim.label);
}

function pageChecks(pages, profile) {
  const unfinished = pages.filter(({ complete }) => !complete).map(({ page }) => page);
  const pageSet = (f) => pages.filter(f).map(({ page }) => page);
  const fontPages = pageSet(({ missingFonts }) => missingFonts?.length);
  const fontNames = [...new Set(pages.flatMap(({ missingFonts }) => missingFonts ?? []).filter(Boolean))];
  const results = [
    item('fonts', fontPages.length ? 'problem' : unfinished.length || !pages.length ? 'limited' : 'ok',
      fontPages.length ? fontPages : unfinished, fontNames.slice(0, 8).join(' · ')),
  ];
  if (unfinished.length && fontPages.length) results.push(item('partial-page', 'limited', unfinished));
  if (profile.kind === 'archive' && profile.part === '1') {
    const groups = pageSet(({ pageTransparencyGroup }) => pageTransparencyGroup);
    const blends = pageSet(({ paintedWithRestrictedBlend }) => paintedWithRestrictedBlend);
    if (groups.length) results.push(item('page-transparency-group', 'problem', groups));
    if (blends.length) results.push(item('paint-blend-mode', 'problem', blends));
  }
  if (profile.kind === 'access') {
    const imagePages = pageSet(({ images, text, pageComplete }) => images && !text && pageComplete);
    const tabs = pageSet(({ controls, structureTabs }) => controls && !structureTabs);
    if (imagePages.length) results.push(item('image-text', 'review', imagePages));
    if (tabs.length) results.push(item('tab-order', profile.part === '1' ? 'problem' : 'review', tabs));
  }
  return results;
}

export function buildPreflightFindings({ facts, pages, profile, accessAllowed }) {
  const { kind, part, level } = profile;
  const findings = [declaration(profile, facts.metadata)];
  if (kind === 'archive') findings.push(item('encryption', facts.encrypted == null ? 'limited' : status(!facts.encrypted)));
  if (!facts.structureAvailable) {
    findings.push(item('document-unreadable', 'limited'));
  } else {
    if (kind === 'archive' && part !== '4') findings.push(item('identifier', status(facts.identifier)));
    if (kind === 'access' || part === '2' || part === '3') findings.push(item('xfa', status(!facts.xfa)));
    if (kind === 'archive') {
      findings.push(item('color', 'review', [], facts.intents));
      if (part === '1' || facts.attachments) {
        findings.push(item('attachments', part === '1' ? status(!facts.attachments) : 'review', [], facts.attachments));
      }
      if (facts.scripts) findings.push(item('scripts', part === '2' || part === '3' ? 'problem' : 'review'));
    }
    if (kind === 'access' || level === 'A') {
      findings.push(item('tags', status(facts.marked && facts.structure)));
      findings.push(item('language', facts.language ? 'ok' : 'review', [], facts.language));
    }
    if (kind === 'access') {
      const metadataReadable = ['read', 'missing', 'invalid'].includes(facts.metadata?.state);
      findings.push(item('title', metadataReadable ? status(Boolean(facts.metadata.title)) : 'limited', [], facts.metadata?.title));
      findings.push(item('display-title', status(facts.displayTitle)));
      const figures = facts.figureReview;
      if (figures.count) findings.push(item('figure-description', part === '1' ? 'problem' : 'review', figures.pages, figures.count));
      if (figures.partial) findings.push(item('tag-coverage', 'limited'));
      const fields = facts.fieldReview;
      if (part === '1' && fields?.count) findings.push(item('field-descriptions', 'problem', fields.pages, fields.count));
      const widgets = fields?.widgets;
      if (part === '2' && widgets?.inScopeCount) {
        if (widgets.count) findings.push(item('widget-descriptions', 'problem', widgets.pages,
          { count: widgets.count, actionCount: widgets.actionCount }));
        findings.push(item('field-labels-ua2', 'review'));
      }
      if (fields?.partial) findings.push(item('field-description-coverage', 'limited'));
      if (part === '2' && widgets?.partial) findings.push(item('widget-description-coverage', 'limited'));
      const tables = facts.tableReview;
      if (tables?.tableCount) findings.push(item('table-headers', part === '1' && tables.missing ? 'problem' : 'review',
        tables.issuePages.length ? tables.issuePages : tables.pages,
        { count: tables.tableCount, missing: tables.missing, unresolved: tables.unresolved, implicit: part === '2' }));
      if (tables?.partial || tables?.overflow) findings.push(item('table-header-coverage', 'limited'));
    }
  }
  if (kind === 'access') {
    if (accessAllowed === false && part === '1') findings.push(item('accessible-copy', 'problem'));
    findings.push(item('reading-order', 'review'), item('contrast', 'review'));
  }
  return [...findings, ...pageChecks(pages, profile)];
}
