import { BlobReader, BlobWriter, TextReader, ZipWriter } from '@zip.js/zip.js';
import { drawioPng } from './diagram-drawio-fixture.mjs';

const namespace = 'http://schemas.microsoft.com/office/visio/2012/main';
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const visio = 'http://schemas.microsoft.com/visio/2010/relationships';
const theme = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const relationship = 'http://schemas.openxmlformats.org/package/2006/relationships';
const doc = (tag, body) => '<' + tag + ' xmlns="' + namespace + '" xmlns:r="' + office + '">' + body + '</' + tag + '>';
const rels = (entries) => '<Relationships xmlns="' + relationship + '">' + entries.map(([id, kind, target, external]) =>
  '<Relationship Id="' + id + '" Type="' + (['theme', 'image'].includes(kind) ? office : visio) + '/' + kind +
  '" Target="' + target + '"' + (external ? ' TargetMode="External"' : '') + '/>').join('') + '</Relationships>';
const rel = (id) => '<Rel r:id="' + id + '"/>';
const cell = (name, value, formula) => '<Cell N="' + name + '" V="' + value + '"' + (formula ? ' F="' + formula + '"' : '') + '/>';
const cells = (values) => Object.entries(values).map(([name, value]) => cell(name, value)).join('');
const row = (i, values, type) => '<Row IX="' + i + '"' + (type ? ' T="' + type + '"' : '') + '>' + cells(values) + '</Row>';
const section = (name, body) => '<Section N="' + name + '">' + body + '</Section>';
const geometry = (points, style = '') => section('Geometry', style + points.map(([X, Y, type], i) =>
  row(i + 1, { X, Y }, type ?? (i === 0 ? 'MoveTo' : 'LineTo'))).join(''));
const dimensions = (PinX, PinY, Width, Height, extra = {}) => cells({ PinX, PinY, Width, Height, ...extra });
const shape = (id, body, extra = '') => '<Shape ID="' + id + '"' + extra + '>' + body + '</Shape>';
const box = (w, h) => geometry([[0, 0], [w, 0], [w, h], [0, h], [0, 0]]);
const text = (label) => '<Text><cp IX="0"/>' + label + '</Text>';
const jump = (name, address = '') => section('Hyperlink', row(0, { Address: address, SubAddress: name }));
const pageEntry = (id, name, body, attribute = '') => '<Page ID="' + id + '" NameU="' + name + '" Name="' + name +
  '"' + attribute + '><PageSheet>' + body + '</PageSheet>' + rel('r' + id) + '</Page>';

export async function visioFixture({ missingPage = false, badXml = false, image = true, hideLabels = false, showStart = false } = {}) {
  const drawingLayers = section('Layer', row(0, { Name: 'Imported objects', Visible: 1 }) +
    row(1, { Name: 'Reference notes', Visible: 1, Lock: 1 }) + row(2, { Name: 'Private draft', Visible: 0 }));
  const first = shape(1, cells({ PinX: 1.5, PinY: 7, LayerMember: 0 }) + cell('LineColor', '#27446a', 'Inh') +
    (showStart ? cell('HideText', 0) : '') + text('Start 审核') +
    section('Character', row(0, { Color: '#ffffff', Style: 3, Size: .16 })), ' Master="40"');
  const second = shape(2, dimensions(5, 7, 2, 1, { FillForegnd: '#e5f4f2', LayerMember: 0 }) +
    box(2, 1) + text('Review decision') + jump('Audit'));
  const curve = section('Geometry', row(1, {X: 0, Y: 0}, 'MoveTo') +
    row(2, { X: 1, Y: .5, A: .16, B: .65, C: .84, D: .75 }, 'CubBezTo') +
    row(3, { X: 1, Y: 0 }, 'LineTo') + row(4, {X: 0, Y: 0}, 'LineTo'));
  const nested = shape(6, dimensions(.7, .5, 1, .8, { FillForegnd: '#efd2b6', LayerMember: 1 }) + curve +
    (hideLabels ? text('Stencil draft') : ''), ' MasterShape="12"');
  const inside = shape(7, dimensions(1.65, .5, .4, .4, { FillForegnd: '#99442c', LayerMember: 1 }) + box(.4, .4) + jump('Shared paper'));
  const group = shape(5, dimensions(4.6, 4.9, 2.3, 1, { Angle: .45, LayerMember: 1 }) +
    '<Shapes>' + nested + inside + '</Shapes>', ' Type="Group" Master="41"');
  const draft = shape(8, dimensions(2, 5, 1.5, .5, { LayerMember: 2 }) + box(1.5, .5) + text('Hidden draft') + jump('Shared paper'));
  const connector = shape(3, dimensions(0, 0, 1.5, .5, { LocPinX: 0, LocPinY: 0, BeginX: 2.5, BeginY: 7,
    EndX: 4, EndY: 7, LinePattern: 2, EndArrow: 5, LayerMember: 0 }) +
    geometry([[2.5, 7], [2.75, 7], [2.75, 7.7], [3.5, 7.7], [3.5, 7], [4, 7]], cell('NoFill', 1)) +
    (hideLabels ? cell('HideText', 1) : '') + text('approved'));
  const data = (id, relation, where) => shape(id, dimensions(where, 5.3, .8, .6) + '<ForeignData ForeignType="Bitmap">' +
    rel(relation) + '</ForeignData>', ' Type="Foreign"');
  const connectors = '<Connects><Connect FromSheet="3" FromCell="BeginX" FromPart="9" ToSheet="1"/>' +
    '<Connect FromSheet="3" FromCell="EndX" FromPart="12" ToSheet="2"/></Connects>';
  const plain = (id, label, extra = '') => shape(id, dimensions(3, 8.1, 3, .6) + box(3, .6) + text(label) + extra);
  const hide = hideLabels ? cell('HideText', 1) : '';
  const master1 = shape(10, hide + dimensions(1, .5, 2, 1, { FillForegnd: 'Themed', QuickStyleFillColor: 102 }) + box(2, 1), ' LineStyle="10"');
  const master2 = shape(11, dimensions(1.15, .5, 2.3, 1) + '<Shapes>' + shape(12, hide + dimensions(.7, .5, 1, .8) + curve) + '</Shapes>', ' Type="Group"');
  const files = new Map([
    ['_rels/.rels', rels([['rDoc', 'document', '/document/content.xml']])],
    ['document/content.xml', doc('VisioDocument', '<StyleSheets><StyleSheet ID="10">' + cell('LineWeight', .018) + '</StyleSheet></StyleSheets>')],
    ['document/_rels/content.xml.rels', rels([['p', 'pages', '../draw/pages.xml'], ['m', 'masters', '../stencil/index.xml'],
      ['t', 'theme', '../theme/color.xml']])],
    ['draw/pages.xml', doc('Pages', pageEntry(100, 'Shared paper', '', ' Background="1"') +
      pageEntry(20, 'Operations', drawingLayers, ' BackPage="100"') + pageEntry(30, 'Audit', ''))],
    ['draw/_rels/pages.xml.rels', rels([['r100', 'page', 'paper.xml'], ['r20', 'page', 'operations.xml'],
      ['r30', 'page', missingPage ? 'missing.xml' : 'audit.xml']])],
    ['draw/paper.xml', doc('PageContents', '<Shapes>' + plain(1, 'Shared header') + '</Shapes>')],
    ['draw/operations.xml', badXml ? '<!DOCTYPE PageContents><PageContents/>' :
      doc('PageContents', '<Shapes>' + first + second + connector + group + draft +
        (image ? data(9, 'picture', 7) + data(10, 'external', 8.4) : '') + '</Shapes>' + connectors)],
    ['draw/_rels/operations.xml.rels', rels([['picture', 'image', '../media/ink.png'],
      ['external', 'image', 'https://unreachable.example/asset.png', true]])],
    ['draw/audit.xml', doc('PageContents', '<Shapes>' + plain(1, '审核记录', jump('', 'https://unreachable.example/')) + '</Shapes>')],
    ['stencil/index.xml', doc('Masters', '<Master ID="40" NameU="Process">' + rel('normal') +
      '</Master><Master ID="41" NameU="Custom">' + rel('custom') + '</Master>')],
    ['stencil/_rels/index.xml.rels', rels([['normal', 'master', 'shape.xml'], ['custom', 'master', 'group.xml']])],
    ['stencil/shape.xml', doc('MasterContents', '<Shapes>' + master1 + '</Shapes>')],
    ['stencil/group.xml', doc('MasterContents', '<Shapes>' + master2 + '</Shapes>')],
    ['theme/color.xml', '<a:theme xmlns:a="' + theme + '" xmlns:v="http://schemas.microsoft.com/office/visio/2012/theme">' +
      '<a:themeElements><a:clrScheme><a:extLst><a:ext><v:variationClrSchemeLst><v:variationClrScheme>' +
      '<v:varColor3><a:srgbClr val="37618A"/></v:varColor3></v:variationClrScheme></v:variationClrSchemeLst>' +
      '</a:ext></a:extLst></a:clrScheme></a:themeElements></a:theme>'],
  ]);
  return visioArchive(files, image);
}

// libvisio expects a conventional package layout and explicit content types.
export function visioLabelFixture({ hidden, formula, label, pin = 1 }) {
  const rectangle = (id, x, y, value, extra = '', locPinX = 1) => shape(id,
    dimensions(x, y, 2, 1, { LocPinX: locPinX, LocPinY: .5, FillPattern: 1, LinePattern: 1 }) +
    extra + box(2, 1) + text(value), ' Type="Shape"');
  const flag = hidden === undefined ? '' : cell('HideText', hidden, formula);
  const page = rectangle(1, 2, 6, 'Check &amp; sign') + rectangle(2, 6, 3, label, flag, pin);
  const types = [['document', 'drawing.main'], ['pages/pages', 'pages'], ['pages/page1', 'page']];
  return visioArchive(new Map([
    ['[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      types.map(([path, type]) => '<Override PartName="/visio/' + path +
        '.xml" ContentType="application/vnd.ms-visio.' + type + '+xml"/>').join('') + '</Types>'],
    ['_rels/.rels', rels([['r1', 'document', 'visio/document.xml']])],
    ['visio/document.xml', doc('VisioDocument', '<DocumentSettings/>')],
    ['visio/_rels/document.xml.rels', rels([['r1', 'pages', 'pages/pages.xml']])],
    ['visio/pages/pages.xml', doc('Pages', pageEntry(1, 'Inspection', cells({ PageWidth: 10, PageHeight: 8 })))],
    ['visio/pages/_rels/pages.xml.rels', rels([['r1', 'page', 'page1.xml']])],
    ['visio/pages/page1.xml', doc('PageContents', '<Shapes>' + page + '</Shapes>')],
  ]));
}

async function visioArchive(files, image = false) {
  const writer = new BlobWriter('application/vnd.ms-visio.drawing');
  const archive = new ZipWriter(writer, { useWebWorkers: false });
  for (const [path, source] of files) await archive.add(path, new TextReader(source));
  if (image) await archive.add('media/ink.png', new BlobReader(new Blob([drawioPng()])));
  return Buffer.from(await (await archive.close()).arrayBuffer());
}
