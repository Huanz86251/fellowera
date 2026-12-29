import { BlobReader, BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import { xmlAttribute, xmlText } from './xml.js';

const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const presentation = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const namespaces = `xmlns:p="${presentation}" xmlns:a="${drawing}" xmlns:r="${office}"`;
const packageNs = 'http://schemas.openxmlformats.org/package/2006';
const typePrefix = 'application/vnd.openxmlformats-officedocument.';
const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

const relationships = (entries) => `<Relationships xmlns="${packageNs}/relationships">${entries.map(([type, target, id], index) =>
  `<Relationship Id="rId${id ?? index + 1}" Type="${type.includes('/') ? type : office + '/' + type}" Target="${target}"/>`).join('')}</Relationships>`;
const tree = (objects = '') => `<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${objects}</p:spTree>`;
const colorMap = '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>';
const useMaster = '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>';

function theme() {
  const colors = { dk1: '000000', lt1: 'FFFFFF', dk2: '233D35', lt2: 'EDF5EE', accent1: '1F5AA6', accent2: 'A54714',
    accent3: '167744', accent4: '17748B', accent5: '6445AB', accent6: 'AA3547', hlink: '1F5AA6', folHlink: '6445AB' };
  const swatches = Object.entries(colors).map(([name, hex]) => `<a:${name}><a:srgbClr val="${hex}"/></a:${name}>`).join('');
  const font = '<a:latin typeface="Arial"/><a:ea typeface="Microsoft YaHei"/><a:cs typeface="Arial"/>';
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  return `<a:theme xmlns:a="${drawing}" name="FellowEra"><a:themeElements>
    <a:clrScheme name="FellowEra">${swatches}</a:clrScheme>
    <a:fontScheme name="FellowEra"><a:majorFont>${font}</a:majorFont><a:minorFont>${font}</a:minorFont></a:fontScheme>
    <a:fmtScheme name="FellowEra"><a:fillStyleLst>${fill.repeat(3)}</a:fillStyleLst>
    <a:lnStyleLst>${[9525, 25400, 38100].map((w) => `<a:ln w="${w}">${fill}<a:prstDash val="solid"/></a:ln>`).join('')}</a:lnStyleLst>
    <a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)}</a:effectStyleLst>
    <a:bgFillStyleLst>${fill.repeat(3)}</a:bgFillStyleLst></a:fmtScheme>
  </a:themeElements></a:theme>`;
}

export async function packPresentation({ title, width, height, slides, images, backgrounds = [] }, signal) {
  signal.throwIfAborted();
  const layouts = [{ name: 'Blank', images: [] }, ...backgrounds].map((layout, index) => ({
    ...layout, number: index + 1, type: index ? 'cust' : 'blank',
  }));
  const order = slides.map((slide, index) => ({ ...slide, number: index + 1, id: index + 256, relation: index + 2 }));
  const parts = [
    ['docProps/core.xml', 'core', `<cp:coreProperties xmlns:cp="${packageNs}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:title>${xmlText(title)}</dc:title><dc:creator>FellowEra</dc:creator></cp:coreProperties>`],
    ['ppt/presentation.xml', 'presentation.main', `<p:presentation ${namespaces}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
      <p:sldIdLst>${order.map(({ id, relation }) => `<p:sldId id="${id}" r:id="rId${relation}"/>`).join('')}</p:sldIdLst>
      <p:sldSz cx="${width}" cy="${height}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`],
    ['ppt/presProps.xml', 'presProps', `<p:presentationPr ${namespaces}/>`],
    ['ppt/slideMasters/slideMaster1.xml', 'slideMaster', `<p:sldMaster ${namespaces}><p:cSld name="FellowEra">${tree()}</p:cSld>${colorMap}
      <p:sldLayoutIdLst>${layouts.map(({ number }) => `<p:sldLayoutId id="${2147483648 + number}" r:id="rId${number}"/>`).join('')}</p:sldLayoutIdLst><p:txStyles/></p:sldMaster>`],
    ...layouts.map(({ number, name, objects, type }) => [`ppt/slideLayouts/slideLayout${number}.xml`, 'slideLayout',
      `<p:sldLayout ${namespaces} type="${type}" preserve="1"><p:cSld name="${xmlAttribute(name)}">${tree(objects)}</p:cSld>${useMaster}</p:sldLayout>`]),
    ['ppt/theme/theme1.xml', 'theme', theme()],
    ...order.map(({ number, name, objects, timing = '' }) => [`ppt/slides/slide${number}.xml`, 'slide', () =>
      `<p:sld ${namespaces}><p:cSld name="${xmlAttribute(name)}">${tree(typeof objects === 'function' ? objects() : objects)}</p:cSld>${useMaster}${timing}</p:sld>`]),
  ];
  const contentType = (type) => type === 'core' ? 'application/vnd.openxmlformats-package.core-properties+xml' :
    typePrefix + (type === 'theme' ? '' : 'presentationml.') + type + '+xml';
  const contentTypes = `<Types xmlns="${packageNs}/content-types">
     <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
     <Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>
     <Default Extension="jpg" ContentType="image/jpeg"/>
     ${parts.map(([path, type]) => `<Override PartName="/${path}" ContentType="${contentType(type)}"/>`).join('')}
     </Types>`;
  const links = [
    ['_rels/.rels', [['officeDocument', 'ppt/presentation.xml'], [`${packageNs}/relationships/metadata/core-properties`, 'docProps/core.xml']]],
    ['ppt/_rels/presentation.xml.rels', [['slideMaster', 'slideMasters/slideMaster1.xml'],
      ...order.map(({ number, relation }) => ['slide', `slides/slide${number}.xml`, relation]), ['presProps', 'presProps.xml']]],
    ['ppt/slideMasters/_rels/slideMaster1.xml.rels', [
      ...layouts.map(({ number }) => ['slideLayout', `../slideLayouts/slideLayout${number}.xml`]), ['theme', '../theme/theme1.xml'],
    ]],
    ...layouts.map(({ number, images }) => [`ppt/slideLayouts/_rels/slideLayout${number}.xml.rels`, [
      ['slideMaster', '../slideMasters/slideMaster1.xml'], ...images.map(({ id, file }) => ['image', '../media/' + file, id]),
    ]]),
  ];
  const writer = new ZipWriter(new BlobWriter(typePrefix + 'presentationml.presentation'), { useWebWorkers: false });
  try {
    const write = (path, xml) => writer.add(path, new TextReader(declaration + xml), { signal });
    await write('[Content_Types].xml', contentTypes);
    for (const [path, entries] of links) await write(path, relationships(entries));
    for (const [path, , xml] of parts) {
      signal.throwIfAborted();
      await write(path, typeof xml === 'function' ? xml() : xml);
    }
    for (const { number, images, links, layout = 1 } of order) {
      const entries = [['slideLayout', `../slideLayouts/slideLayout${layout}.xml`],
        ...images.map(({ id, file }) => ['image', '../media/' + file, id]),
        ...links.map(({ number: target, relation }) => ['slide', `slide${target}.xml`, relation])];
      await write(`ppt/slides/_rels/slide${number}.xml.rels`, relationships(entries));
    }
    for (const { file, blob } of images) {
      signal.throwIfAborted();
      const bytes = typeof blob === 'function' ? await blob() : blob;
      // Impress and streaming ZIP readers need the size before a stored image.
      await writer.add('ppt/media/' + file, new BlobReader(bytes), { signal, level: 0, dataDescriptor: false });
    }
    signal.throwIfAborted();
    return await writer.close();
  } catch (error) {
    await writer.close().catch(() => {});
    throw error;
  }
}
