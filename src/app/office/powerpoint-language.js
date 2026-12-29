import { attribute, officeLanguage, relationships, slideTarget } from './office-language.js';

const MiB = 1024 * 1024;
const maxSlides = 16;
const drawingUris = ['http://schemas.openxmlformats.org/drawingml/2006/main', 'http://purl.oclc.org/ooxml/drawingml/main'];

// A document can contain empty language runs left by editing. Only use
// language declarations attached to text that will appear on the slide.
async function readSlide(entry, signal, inspectXml) {
  const languages = new WeakMap();
  const hidden = new WeakSet();
  let language;
  await inspectXml(entry, signal, (tag, parents) => {
    if (language) return;
    if (!parents.length && ['false', '0'].includes(attribute(tag, 'show'))) hidden.add(tag);
    if (tag.local === 'cNvPr' && parents.length >= 2 && ['true', '1'].includes(attribute(tag, 'hidden'))) {
      hidden.add(parents.at(-2));
    }
    if (!drawingUris.includes(tag.uri)) return;
    if (tag.local === 'rPr' || tag.local === 'defRPr') {
      const owner = parents.at(tag.local === 'rPr' ? -1 : -2);
      const code = officeLanguage(attribute(tag, 'lang'));
      if (owner && code) languages.set(owner, code);
    }
    if (tag.local !== 't' || parents.some(parent => hidden.has(parent))) return;
    const code = languages.get(parents.at(-1)) ?? languages.get(parents.at(-2));
    if (code) return value => { if (/\S/u.test(value)) language = code; };
  });
  return language;
}

export function powerPointLanguages(priority) {
  // Limit preflight even for decks with thousands of empty slides.
  const selected = [];
  function add(tag, number) {
    const rank = priority(number);
    if (rank === Infinity || (selected.length === maxSlides && selected.at(-1).rank <= rank)) return;
    const id = relationships.map(uri => attribute(tag, 'id', uri)).find(Boolean);
    const next = selected.findIndex(item => item.rank > rank);
    selected.splice(next < 0 ? selected.length : next, 0, { rank, id, number });
    if (selected.length > maxSlides) selected.pop();
  }

  async function read(entries, signal, inspectXml) {
    const rels = entries.get('ppt/_rels/presentation.xml.rels');
    const targets = new Map();
    if (selected.some(item => item.id)) {
      if (!rels || rels.uncompressedSize > 2 * MiB) return;
      const wanted = new Set(selected.map(item => item.id));
      await inspectXml(rels, signal, (tag, parents) => {
        if (parents.length !== 1 || tag.local !== 'Relationship') return;
        const id = attribute(tag, 'Id');
        if (id && wanted.has(id)) targets.set(id, targets.has(id) ? undefined : slideTarget(tag));
      });
    }
    let remaining = 8 * MiB;
    for (const { id, number } of selected) {
      const path = !id && number === 1 ? 'ppt/slides/slide1.xml' : targets.get(id);
      const entry = entries.get(path);
      if (!entry || entry.uncompressedSize > Math.min(2 * MiB, remaining)) return;
      remaining -= entry.uncompressedSize;
      const language = await readSlide(entry, signal, inspectXml);
      if (language) return language;
    }
  }

  return { add, read };
}
