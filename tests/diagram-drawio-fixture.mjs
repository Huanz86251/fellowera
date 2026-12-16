import { crc32, deflateRawSync, deflateSync } from 'node:zlib';

export const drawioSubmission = [
  '<mxGraphModel><root><mxCell id="0"/>',
  '<mxCell id="layer" value="Drawing" parent="0"/>',
  '<mxCell id="main" style="group" vertex="1" parent="layer"><mxGeometry x="50" y="30" width="520" height="200"/></mxCell>',
  '<mxCell id="intake" value="读取" style="shape=rectangle;rounded=1;fillColor=#d5e8d4;strokeColor=#82b366" vertex="1" parent="main"><mxGeometry x="25" y="30" width="130" height="72"/></mxCell>',
  '<mxCell id="approve" value="核对并签批" style="rhombus;fillColor=#fff2cc;strokeColor=#d6b656;fontStyle=3" vertex="1" parent="main"><mxGeometry x="245" y="37" width="146" height="66"/></mxCell>',
  '<mxCell id="one" value="Forward" style="strokeColor=#355c7d;strokeWidth=2;exitX=1;exitY=0.5;entryX=0;entryY=0.5;endArrow=block;" edge="1" parent="main" source="intake" target="approve"><mxGeometry relative="1"/></mxCell>',
  '<mxCell id="notes" value="Review notes" parent="0"/>',
  '<UserObject id="open" label="Open audit" link="data:page/id,audit"><mxCell vertex="1" parent="notes" style="fillColor=#dae8fc;strokeColor=#6c8ebf"><mxGeometry x="615" y="163" width="142" height="64"/></mxCell></UserObject>',
  '<mxCell id="two" value="Sortie" style="dashed=1;endArrow=open;exitX=1;exitY=0.5;entryX=0;entryY=0.5;labelBackgroundColor=#ffffff" edge="1" parent="notes" source="approve" target="open"><mxGeometry relative="1"><Array as="points"><mxPoint x="507" y="100"/><mxPoint x="507" y="195"/></Array></mxGeometry></mxCell>',
  '<mxCell id="hidden" value="Draft" parent="0" visible="0" style="locked=1"/>',
  '<mxCell id="draft" value="Hidden note" vertex="1" parent="hidden"><mxGeometry x="80" y="200" width="140" height="55"/></mxCell>',
  '</root></mxGraphModel>',
].join('\n');

export const drawioDirectionPaths = [
  ['#20a084', 'M 40 60 L 166 95 L 40 130 Z'],
  ['#f6b966', 'M 390 137 L 234 95 L 390 53 Z'],
  ['#c7c9e5', 'M 103 174 L 166 244 L 40 244 Z'],
  ['#dce7bb', 'M 234 174 L 360 174 L 297 244 Z'],
  ['#e0a5c4', 'M 438 60 L 534 95 L 438 130 Z'],
];

export const drawioDirections = '<mxfile><diagram id="directions" name="Direction markers"><mxGraphModel><root>' +
  '<mxCell id="0"/><mxCell id="1" parent="0"/>' + [
    ['East', 'east', 40, 60, 126, 70], ['West', 'west', 234, 53, 156, 84],
    ['North', 'north', 40, 174, 126, 70], ['South', 'south', 234, 174, 126, 70], ['Default', '', 438, 60, 96, 70],
  ].map(([label, direction, x, y, width, height], index) =>
    `<mxCell id="${label}" value="${label}" vertex="1" parent="1" style="triangle;${direction ? `direction=${direction};` : ''}` +
    `fillColor=${drawioDirectionPaths[index][0]};strokeColor=#20453e;strokeWidth=2;">` +
    `<mxGeometry as="geometry" x="${x}" y="${y}" width="${width}" height="${height}"/></mxCell>`).join('') +
  '<mxCell id="path" value="Route" edge="1" parent="1" source="East" target="West" ' +
  'style="exitX=1;exitY=0.5;entryX=0;entryY=0.5;strokeColor=#454545;endArrow=none;">' +
  '<mxGeometry relative="1" as="geometry"/></mxCell></root></mxGraphModel></diagram></mxfile>';

const audit = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="2" value="审核记录" style="shape=document" vertex="1" parent="1"><mxGeometry x="34" y="58" width="170" height="82"/></mxCell></root></mxGraphModel>';
const blank = '<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel>';

export const drawioBorderlessStations = '<mxfile><diagram name="Borderless stations"><mxGraphModel><root>' +
  '<mxCell id="0"/><mxCell id="1" parent="0"/>' + [
    ['Queue', 40, 60, 'fillColor=#20a084;strokeColor=none;strokeWidth=14;'],
    ['Stock', 155, 60, 'fillColor=#f6b966;strokeColor=#76333d;strokeOpacity=0;strokeWidth=14;'],
    ['Check', 40, 171, 'fillColor=#a4cade;strokeColor=#295271;strokeWidth=10;'],
  ].map(([label, x, y, paint], index) => `<mxCell id="station-${index}" value="${label}" vertex="1" parent="1" style="shape=rectangle;${paint}">` +
    `<mxGeometry x="${x}" y="${y}" width="110" height="70" as="geometry"/></mxCell>`).join('') +
  '</root></mxGraphModel></diagram></mxfile>';

export function drawioPacket({ first = drawioSubmission, second = audit, compressed = false } = {}) {
  const content = (page) => compressed ? deflateRawSync(encodeURIComponent(page)).toString('base64') : page;
  return '<mxfile>' + [['submission', 'Submission', first], ['audit', 'Audit', second], ['blank', 'Blank', blank]].map(([id, name, page]) =>
    '<diagram id="' + id + '" name="' + name + '">' + content(page) + '</diagram>').join('') + '</mxfile>';
}

const attributes = (value) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
export function drawioCaptionSource(labels = [['1', 'Intake<div>Review</div>'], ['1', '<div>Arrive</div><div>Finish</div>']]) {
  const cells = labels.map(([html, value], index) => `<mxCell id="caption-${index}" parent="1" value="${attributes(value)}" ` +
    `style="shape=rectangle;html=${html};whiteSpace=wrap;fontSize=16;" vertex="1">` +
    `<mxGeometry x="${40 + 212 * index}" y="50" width="174" height="92" as="geometry"/></mxCell>`).join('');
  return '<mxfile><diagram name="Station captions"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>' + cells +
    '</root></mxGraphModel></diagram></mxfile>';
}

export const editableDrawioSvg = (source, base64 = false) => '<svg xmlns="http://www.w3.org/2000/svg" width="50" height="30" content="' +
  attributes(base64 ? Buffer.from(source).toString('base64') : source) + '"><rect width="50" height="30" fill="blue"/></svg>';

export function pngChunk(type, data) {
  const name = Buffer.from(type);
  const content = Buffer.concat([name, data]);
  const frame = Buffer.alloc(8);
  frame.writeUInt32BE(data.length, 0);
  frame.writeUInt32BE(crc32(content), 4);
  return Buffer.concat([frame.subarray(0, 4), content, frame.subarray(4)]);
}

export function drawioPng(source, compressed = false) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const header = Buffer.from([0, 0, 0, 10, 0, 0, 0, 8, 8, 2, 0, 0, 0]);
  const encoded = source ? Buffer.from(encodeURIComponent(source)) : null;
  const key = Buffer.from(compressed ? 'mxGraphModel\0\0' : 'mxfile\0');
  const pixels = Buffer.alloc(8 * (1 + 10 * 3));
  for (let y = 0; y < 8; y++) pixels.fill(167, 1 + y * 31, (y + 1) * 31);
  return Buffer.concat([signature, pngChunk('IHDR', header),
    ...(encoded ? [pngChunk(compressed ? 'zTXt' : 'tEXt', Buffer.concat([key, compressed ? deflateSync(encoded) : encoded]))] : []),
    pngChunk('IDAT', deflateSync(pixels)), pngChunk('IEND', Buffer.alloc(0))]);
}
