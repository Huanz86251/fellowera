import { SaxesParser } from 'saxes';

export const rdf = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
export const dc = 'http://purl.org/dc/elements/1.1/';
const profileNamespaces = new Map([
  ['http://www.aiim.org/pdfa/ns/id/', 'archive'],
  ['http://www.aiim.org/pdfua/ns/id/', 'access'],
]);
const profileKeys = new Set(['part', 'conformance', 'rev']);

const archiveVariants = ['1b', '1a', '2b', '2u', '2a', '3b', '3u', '3a', '4', '4e', '4f'];
export const archiveProfiles = archiveVariants.map((part) => ({
  id: 'a' + part, label: 'PDF/A-' + part, kind: 'archive',
  part: part[0], level: part[1]?.toUpperCase(), rev: part[0] === '4' ? '2020' : undefined,
}));
export const accessProfiles = [
  { id: 'ua1', label: 'PDF/UA-1', kind: 'access', part: '1' },
  { id: 'ua2', label: 'PDF/UA-2', kind: 'access', part: '2', rev: '2024' },
];

const definitions = [...archiveProfiles, ...accessProfiles];
export const findPreflightProfile = (id) => definitions.find((profile) => profile.id === id);
const only = (values) => values?.length === 1 ? values[0] : undefined;

export function declaredProfile(metadata, kind) {
  const claim = metadata?.profiles?.[kind];
  if (!claim || claim.part?.length !== 1 || (claim.conformance?.length ?? 0) > 1 ||
      (claim.rev?.length ?? 0) > 1) return null;
  return definitions.find(({ kind: area, part, level, rev }) =>
    kind === area && only(claim.part) === part && only(claim.conformance) === level &&
    (!rev || only(claim.rev) === rev)) ?? null;
}

const matches = (tag, uri, key) => tag.uri === uri && tag.local === key;
const attribute = (tag, uri, key) => Object.values(tag.attributes).find((item) => matches(item, uri, key));

export function parseXmpPacket(xml) {
  const profiles = { archive: {}, access: {} };
  const titles = [];
  const frames = [];
  let root, description;
  const addProfile = (uri, key, value) => {
    const kind = profileNamespaces.get(uri);
    if (!kind || !profileKeys.has(key)) return;
    const values = profiles[kind][key] ??= [];
    if (values.length < 4) values.push(value.trim().slice(0, 32));
  };
  const parser = new SaxesParser({ xmlns: true });
  let start;
  parser.on('doctype', () => { throw new Error('The XMP packet contains a document type declaration.'); });
  parser.on('error', (issue) => { throw issue; });
  parser.on('opentagstart', () => { start = xml.lastIndexOf('<', parser.position - 1); });
  parser.on('opentag', (tag) => {
    const parent = frames.at(-1);
    if (frames.length >= 64) throw new Error('The metadata nesting exceeds the local inspection limit.');
    // An empty rdf:about resolves against xml:base, including inherited bases.
    // A local file has no known public URL against which to verify a new base.
    const scoped = Boolean(parent?.scoped || tag.attributes['xml:base']?.value);
    // An explicit empty xml:lang resets the inherited language.
    const lang = tag.attributes['xml:lang']?.value.toLowerCase() ?? parent?.lang;
    const entry = { tag, start, content: parser.position, body: '', children: 0, scoped, lang };
    if (parent) parent.children++;
    if (matches(tag, rdf, 'RDF') && !frames.some((frame) => frame.rdf)) {
      entry.rdf = true;
      root ??= entry;
    }
    if (parent?.rdf && matches(tag, rdf, 'Description')) {
      // A packet can also describe figures and other resources. Their
      // profile fields must not change preflight or the document's Info title.
      entry.document = !scoped && !attribute(tag, rdf, 'about')?.value &&
        !attribute(tag, rdf, 'nodeID') && !attribute(tag, rdf, 'ID');
      if (entry.document) {
        for (const item of Object.values(tag.attributes)) addProfile(item.uri, item.local, item.value);
        description ??= entry;
        const compact = attribute(tag, dc, 'title');
        if (compact) titles.push({ body: compact.value, compact: true });
      }
    }
    if (parent?.document && profileNamespaces.has(tag.uri)) entry.profile = true;
    if (parent?.document && matches(tag, dc, 'title')) {
      entry.alts = [];
      titles.push(entry);
    }
    if (parent?.alts && matches(tag, rdf, 'Alt')) {
      entry.items = [];
      parent.alts.push(entry);
    }
    if (parent?.items && matches(tag, rdf, 'li')) {
      entry.language = lang;
      parent.items.push(entry);
    }
    frames.push(entry);
  });
  function characters(value) {
    const frame = frames.at(-1);
    if (frame && (frame.profile || frame.alts || frame.language) && frame.body.length <= 1024) {
      frame.body += value.slice(0, 1025 - frame.body.length);
    }
  }
  parser.on('text', characters);
  parser.on('cdata', characters);
  parser.on('closetag', (tag) => {
    const entry = frames.pop();
    entry.end = parser.position;
    entry.close = tag.isSelfClosing ? entry.content : xml.lastIndexOf('</', entry.end - 1);
    if (entry.profile) addProfile(tag.uri, tag.local, entry.body);
  });
  parser.write(xml).close();
  if (!root) throw new Error('The metadata stream does not contain XMP RDF.');

  const property = titles[0];
  const alt = property?.alts?.[0];
  const defaults = alt?.items.filter((item) => item.language === 'x-default') ?? [];
  const primary = defaults[0];
  const defaultTitle = (primary?.body ?? (alt ? '' : property?.body) ?? '').trim();
  const fallback = alt?.items.find(({ body }) => body.trim())?.body.trim() ?? '';
  const simple = !property?.children && !Object.values(property?.tag?.attributes ?? {})
    .some(({ uri }) => uri !== 'http://www.w3.org/2000/xmlns/');
  const editable = (!root.scoped || Boolean(description)) && titles.length < 2 && !property?.compact &&
    (!property || (alt ? property.children === 1 && defaults.length < 2 && !primary?.children : simple));
  return { profiles, title: defaultTitle || fallback, defaultTitle, editable, root, description, property, alt, primary };
}

export function readXmpSummary(xml) {
  const { profiles, title } = parseXmpPacket(xml);
  return { state: 'read', title: title.slice(0, 240), profiles };
}
