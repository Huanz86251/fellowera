import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { PDFDocument, rgb } from 'pdf-lib';
import { normalizePdfText, pdfTextWithFallback, selectPdfTextFont, wrapPdfText } from './pdf-text-layout.js';
import { bookmarkReport, linkReportPage } from './report-navigation.js';
import { pageRangeText } from './revision-findings.js';
import {
  certificationLabels, integrityLabels, reviewVerdictLabels, signatureChangeLabel, signatureChangeValue,
  signatureResultName, trustLabels, verificationFindings,
} from './signature-review-labels.js';

const hashChunkBytes = 2 * 1024 * 1024;

export async function signatureReportDigests(file, revisions, signal) {
  const offsets = [...new Set([...revisions, file.size])].sort((a, b) => a - b);
  const hash = sha256.create();
  const digests = new Map();
  let start = 0;
  for (const end of offsets) {
    signal.throwIfAborted();
    while (start < end) {
      const next = Math.min(start + hashChunkBytes, end);
      const bytes = await file.slice(start, next).arrayBuffer();
      signal.throwIfAborted();
      hash.update(new Uint8Array(bytes));
      start = next;
    }
    digests.set(end, bytesToHex(hash.clone().digest()).toUpperCase());
  }
  hash.destroy();
  return digests;
}

const width = 595;
const height = 842;
const margin = 44;
const floor = 55;
const room = width - margin * 2;
const ink = rgb(.10, .19, .16);
const green = rgb(.11, .36, .26);
const muted = rgb(.33, .41, .37);
const warning = rgb(.55, .26, .12);
const rule = rgb(.82, .87, .84);
const styles = { body: [10.5, 15], note: [9.5, 14], heading: [15, 23], subhead: [11.5, 18], link: [11.5, 18] };
const block = (text, style = 'body', tone = ink) => ({ text, style, tone });
const heading = (text) => block(text, 'subhead', green);
const note = (text) => block(text, 'note', muted);
const gap = { space: 9 };

function overview(file, evidence, digests, t) {
  const { signatures, inventoryCount, checkedAt, includeContent, allowCopy } = evidence;
  const count = (status) => signatures.filter(({ integrity }) => integrity === status).length;
  const exceeded = signatures.filter(({ verdict }) => verdict === 'forbidden').length;
  const unassessed = signatures.filter(({ verdict, extraBytes }) => verdict === 'unknown' && extraBytes > 0).length;
  return [
    block(file.name, 'heading'),
    note(t('本机验证时间（UTC）', 'Local check time (UTC)') + ' · ' + checkedAt),
    note(t('源文件大小', 'Source file size') + ' · ' + file.size.toLocaleString('en-US') + ' bytes'),
    heading(t('当前文件 SHA-256', 'Current file SHA-256')),
    block(digests.get(file.size)),
    gap,
    heading(t('核验结果', 'Findings at a glance')),
    block(t('发现 ' + inventoryCount + ' 份签名，已检查 ' + signatures.length + ' 份',
      signatures.length + ' of ' + inventoryCount + ' signatures checked')),
    block(t('完整性通过 ' + count('verified') + ' · 校验失败 ' + count('invalid') + ' · 无法验证 ' + count('unsupported'),
      count('verified') + ' with verified content · ' + count('invalid') + ' failed · ' + count('unsupported') + ' unverified')),
    ...(exceeded + unassessed ? [block(t('签后改动超出权限 ' + exceeded + ' · 待确认 ' + unassessed,
      exceeded + ' signatures with changes outside permissions · ' + unassessed + ' with unconfirmed changes'), 'body', warning)] : []),
    gap,
    heading(t('核验范围', 'Check scope')),
    note(t('证书信任以检查时明确选择的证书为依据。撤销状态、可信时间戳和合格签名资格未核验。',
      'Certificate trust uses the certificates selected at the time of this check. Revocation, trusted timestamps and qualified signature status were outside its scope.')),
    note(t('页码指向被检查的 PDF。签署版本指纹对应可下载的签署版本。',
      'Page references point to the inspected PDF. Each signed revision SHA-256 identifies the downloadable signed revision.')),
    note(!allowCopy ? t('根据源文件的提取权限，报告中省略了字段名称、表单值和批注文字。',
      'The source restricts extraction. Field names, form values and comment text are omitted.') : includeContent ?
      t('报告收录检测到的表单值和批注摘录。密码字段内容不收录。', 'The report includes excerpts of detected form values and comments. Password field values are excluded.') :
      t('报告省略表单值和批注文字。', 'Form values and comment text are omitted.')),
  ];
}

function signatureSection(result, index, digests, t) {
  const { signature, certificate, integrity, issue, trust, trustAnchor, signedEnd, laterRevisions, extraBytes,
    certification, verdict, reviewLimited, revisions, pages, hash, hasTimestamp, recordedAt } = result;
  const title = t('签名 ' + (index + 1), 'Signature ' + (index + 1)) + ' · ' + signatureResultName(result, t);
  const outcome = t(...integrityLabels[integrity]);
  const checked = integrity === 'verified';
  const coverage = checked ? verdict === 'current' ? t('签名覆盖当前版本。', 'The signature covers the current revision.') : t(...reviewVerdictLabels[verdict]) : null;
  const integrityTone = checked ? green : integrity === 'invalid' ? warning : muted;
  const reviewTone = verdict === 'forbidden' ? warning : verdict === 'unknown' ? muted : green;
  const lines = [block(outcome, 'subhead', integrityTone)];
  const row = (label, value) => { if (value) lines.push(block(label + ' · ' + value)); };
  const places = (label, list) => row(label, pageRangeText([...new Set(list)].sort((a, b) => a - b)));
  if (coverage) lines.push(block(coverage, 'body', reviewTone));
  if (issue) lines.push(note(t(...verificationFindings[issue])));
  if (checked) {
    if (extraBytes > 0) {
      row(t('识别到的后续修订', 'Identified later revisions'), String(laterRevisions));
      row(t('签署版本之后的字节数', 'Bytes beyond the signed revision'), String(extraBytes));
      if (reviewLimited) lines.push(note(t('文件超出本地签后检查的大小上限。', 'The source exceeds the local revision review limit.')));
    }
    row(t('签署版本字节数', 'Signed revision size in bytes'), String(signedEnd));
    lines.push(heading(t('签署版本 SHA-256', 'Signed revision SHA-256')), block(digests.get(signedEnd)));
    row(t('证书信任', 'Certificate trust'), t(...trustLabels[trust]));
    if (trustAnchor) {
      lines.push(note(t('选用的信任证书 SHA-256', 'Selected trust certificate SHA-256')), block(trustAnchor));
    }
    if (certificationLabels[certification]) lines.push(note(t(...certificationLabels[certification])));
    places(t('签名位置（源文件页码）', 'Signature location (source pages)'), pages);
  }
  row(t('签名格式', 'Signature format'), [signature.subFilter, hash].filter(Boolean).join(' · '));
  row(t('签名字段', 'Signature field'), signature.fieldName);
  row(t('文件记录的签署时间（UTC）', 'Recorded signing time (UTC)'), recordedAt);
  if (hasTimestamp) lines.push(note(t('签名带有时间戳，尚未验证。', 'An attached timestamp is present and has not been verified.')));
  if (certificate) {
    row(t('签发方', 'Issuer'), certificate.issuer);
    row(t('证书编号', 'Certificate serial'), certificate.serial);
    row(t('证书有效期（UTC）', 'Certificate validity (UTC)'), certificate.notBefore + ' / ' + certificate.notAfter);
    lines.push(note(t('签署人证书 SHA-256', 'Signer certificate SHA-256')), block(certificate.fingerprint));
  }
  for (const revision of revisions) {
    const number = String(revision.number);
    lines.push(gap, { ...heading(t('文件版本 ' + number, 'File revision ' + number)), keep: 48 });
    for (const change of revision.rows) {
      const { title, values, detail, signer, verdict, pages } = change;
      const label = t(...signatureChangeLabel(change));
      const status = verdict === 'forbidden' ? t('超出签名权限', 'Outside signature permissions') :
        verdict === 'indeterminate' ? t('待确认', 'Unconfirmed') : null;
      lines.push(block([label, title, status].filter(Boolean).join(' · '), 'subhead', status ? warning : ink));
      places(t('源文件页码', 'Source pages'), pages);
      if (signer) lines.push(note(signer));
      if (detail) lines.push(block(detail));
      if (values) {
        row(t('修改前', 'Before'), signatureChangeValue(change, values[0], t));
        row(t('修改后', 'After'), signatureChangeValue(change, values[1], t));
      }
    }
    if (revision.unexplained) {
      lines.push(note(t(revision.unexplained + ' 处改动无法确认页面或字段。',
        revision.unexplained === 1 ? '1 change lacks a confirmed page or field location.' :
          revision.unexplained + ' changes lack a confirmed page or field location.')));
    } else if (!revision.rows.length) {
      lines.push(note(t('未发现需要定位的页面或字段改动。', 'No page or field changes to locate.')));
    }
  }
  return { title, outcome, coverage, integrityTone, reviewTone, lines };
}

export async function createSignatureReport(file, evidence, signal, base) {
  const t = (zh, en) => evidence.language === 'zh' ? zh : en;
  const title = t('PDF 签名核验报告', 'PDF signature verification report');
  const summaryTitle = t('核验概览', 'Verification overview');
  const indexTitle = t('各签名结果', 'Findings by signature');
  const anchorTitle = t('本次选择的信任证书', 'Trust certificates selected for this check');
  const glyphNote = t('个别字符以 Unicode 编号显示。', 'Some characters are shown using their Unicode code points.');
  const digests = await signatureReportDigests(file, evidence.signatures.filter(({ integrity }) => integrity === 'verified')
    .map(({ signedEnd }) => signedEnd), signal);
  const summary = overview(file, evidence, digests, t);
  const sections = evidence.signatures.map((value, index) => signatureSection(value, index, digests, t));
  const anchors = evidence.anchors.flatMap(({ subject, issuer, fingerprint }) => [
    heading(subject), note(t('签发方', 'Issuer') + ' · ' + issuer), block('SHA-256 · ' + fingerprint), gap,
  ]);
  const labels = [title, summaryTitle, indexTitle, anchorTitle, glyphNote];
  const messages = [...summary, ...anchors, ...sections.flatMap(({ lines }) => lines)].map(({ text }) => text).filter(Boolean);
  const pdf = await PDFDocument.create();
  pdf.setTitle(title);
  pdf.setCreator('FellowEra');
  const { font, missing } = await selectPdfTextFont(pdf,
    [...labels, ...messages, ...sections.map(({ title }) => title)].map(normalizePdfText), signal, base);
  const unavailable = new Set(missing);
  const measure = (text, size) => font.widthOfTextAtSize(text, size);
  const wrap = (text, size) => wrapPdfText(pdfTextWithFallback(text, unavailable), room, (line) => measure(line, size));
  const outline = [];
  let page;
  let y = 0;

  const blockHeight = (item) => item.space ?? styles[item.style][1] * wrap(item.text, styles[item.style][0]).length;

  function addPage() {
    signal.throwIfAborted();
    page = pdf.addPage([width, height]);
    page.drawRectangle({ x: margin, y: height - 49, width: 30, height: 3, color: green });
    page.drawText(title, { x: margin, y: height - 76, size: 20, font, color: ink });
    y = height - 105;
  }

  function reserve(space) {
    if (!page || y - space < floor) addPage();
  }

  function write(item, minimum = 0) {
    if (item.space) { y -= item.space; return; }
    const { text, style, tone } = item;
    const [size, leading] = styles[style];
    const textLines = wrap(text, size);
    reserve(leading * Math.min(3, textLines.length) + minimum);
    const location = { page, top: y + 19 };
    const targets = [];
    for (const line of textLines) {
      reserve(leading);
      if (line) page.drawText(line, { x: margin, y, font, size, color: tone });
      if (style === 'link' && line) targets.push({ page, rect: [margin, y - 3, margin + measure(line, size), y + size + 2] });
      y -= leading;
    }
    return { location, targets };
  }

  function begin(label, content = []) {
    const titleBlock = block(label, 'heading', green);
    const sectionHeight = content.reduce((space, item) => space + blockHeight(item), blockHeight(titleBlock));
    reserve(sectionHeight <= height - 105 - floor ? sectionHeight : 156);
    const { location: target } = write(titleBlock, 28);
    outline.push({ title: label, target });
    return target;
  }

  begin(summaryTitle);
  for (const item of summary) write(item);
  if (missing.length) write(note(glyphNote));
  y -= 16;
  begin(indexTitle);
  const links = [];
  for (const { title, coverage, outcome, integrityTone, reviewTone } of sections) {
    const { targets } = write(block(title, 'link', green), coverage ? 46 : 18);
    write(block(outcome, 'note', integrityTone));
    if (coverage) write(block(coverage, 'note', reviewTone));
    links.push(targets);
    y -= 6;
  }
  for (const [i, section] of sections.entries()) {
    y -= 16;
    const target = begin(section.title, section.lines);
    for (const { page: from, rect } of links[i]) linkReportPage(from, target, rect);
    for (const item of section.lines) write(item, item.keep ?? (item.style === 'subhead' ? 15 : 0));
  }
  if (anchors.length) {
    y -= 16;
    begin(anchorTitle, anchors);
    for (const item of anchors) write(item);
  }
  bookmarkReport(pdf, outline);
  const pages = pdf.getPages();
  for (const [i, page] of pages.entries()) {
    const footer = 'FellowEra  ·  ' + (i + 1) + ' / ' + pages.length;
    page.drawLine({ start: { x: margin, y: 42 }, end: { x: width - margin, y: 42 }, thickness: .6, color: rule });
    page.drawText(footer, { x: width - margin - measure(footer, 9), y: 26, font, size: 9, color: muted });
  }
  signal.throwIfAborted();
  return pdf.save();
}
