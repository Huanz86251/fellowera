import { pageRangeText } from './revision-findings.js';
import {
  certificationLabels, integrityLabels, reviewVerdictLabels, signatureChangeLabel, signatureChangeValue,
  signatureResultName, trustLabels, verificationFindings,
} from './signature-review-labels.js';

export const reportBlock = (text, style = 'body', tone = 'ink') => ({ text, style, tone });
const heading = (text) => reportBlock(text, 'subhead', 'green');
const note = (text) => reportBlock(text, 'note', 'muted');
const gap = { space: 9 };

function overview(file, evidence, t, locale) {
  const { signatures, inventoryCount, checkedAt, includeContent, allowCopy } = evidence;
  const count = (status) => signatures.filter(({ integrity }) => integrity === status).length;
  const exceeded = signatures.filter(({ verdict }) => verdict === 'forbidden').length;
  const unassessed = signatures.filter(({ verdict, extraBytes }) => verdict === 'unknown' && extraBytes > 0).length;
  return [
    reportBlock(file.name, 'heading'),
    note(t('本机验证时间（UTC）', 'Local check time (UTC)') + ' · ' + checkedAt),
    note(t('源文件大小', 'Source file size') + ' · ' + t('{size} 字节', '{size} bytes', { size: file.size.toLocaleString(locale) })),
    heading(t('当前文件 SHA-256', 'Current file SHA-256')),
    { digestAt: file.size },
    gap,
    heading(t('核验结果', 'Findings at a glance')),
    reportBlock(t('发现 {total} 份签名，已检查 {checked} 份', '{checked} of {total} signatures checked',
      { total: inventoryCount, checked: signatures.length })),
    reportBlock(t('完整性通过 {verified} · 校验失败 {invalid} · 无法验证 {unsupported}',
      '{verified} with verified content · {invalid} failed · {unsupported} unverified',
      { verified: count('verified'), invalid: count('invalid'), unsupported: count('unsupported') })),
    ...(exceeded + unassessed ? [reportBlock(t('签后改动超出权限 {exceeded} · 待确认 {unassessed}',
      '{exceeded} signatures with changes outside permissions · {unassessed} with unconfirmed changes',
      { exceeded, unassessed }), 'body', 'warning')] : []),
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

function signatureSection(result, index, t) {
  const { signature, certificate, integrity, issue, trust, trustAnchor, signedEnd, laterRevisions, extraBytes,
    certification, verdict, reviewLimited, revisions, pages, hash, hasTimestamp, recordedAt } = result;
  const title = t('签名 {number}', 'Signature {number}', { number: index + 1 }) + ' · ' + signatureResultName(result, t);
  const outcome = t(...integrityLabels[integrity]);
  const checked = integrity === 'verified';
  const coverage = checked ? verdict === 'current' ? t('签名覆盖当前版本。', 'The signature covers the current revision.') : t(...reviewVerdictLabels[verdict]) : null;
  const integrityTone = checked ? 'green' : integrity === 'invalid' ? 'warning' : 'muted';
  const reviewTone = verdict === 'forbidden' ? 'warning' : verdict === 'unknown' ? 'muted' : 'green';
  const lines = [reportBlock(outcome, 'subhead', integrityTone)];
  const row = (label, value) => { if (value) lines.push(reportBlock(label + ' · ' + value)); };
  const places = (label, list) => row(label, pageRangeText([...new Set(list)].sort((a, b) => a - b)));
  if (coverage) lines.push(reportBlock(coverage, 'body', reviewTone));
  if (issue) lines.push(note(t(...verificationFindings[issue])));
  if (checked) {
    if (extraBytes > 0) {
      row(t('识别到的后续修订', 'Identified later revisions'), String(laterRevisions));
      row(t('签署版本之后的字节数', 'Bytes beyond the signed revision'), String(extraBytes));
      if (reviewLimited) lines.push(note(t('文件超出本地签后检查的大小上限。', 'The source exceeds the local revision review limit.')));
    }
    row(t('签署版本字节数', 'Signed revision size in bytes'), String(signedEnd));
    lines.push(heading(t('签署版本 SHA-256', 'Signed revision SHA-256')), { digestAt: signedEnd });
    row(t('证书信任', 'Certificate trust'), t(...trustLabels[trust]));
    if (trustAnchor) {
      lines.push(note(t('选用的信任证书 SHA-256', 'Selected trust certificate SHA-256')), reportBlock(trustAnchor));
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
    lines.push(note(t('签署人证书 SHA-256', 'Signer certificate SHA-256')), reportBlock(certificate.fingerprint));
  }
  for (const revision of revisions) {
    const number = String(revision.number);
    lines.push(gap, { ...heading(t('文件版本 {number}', 'File revision {number}', { number })), keep: 48 });
    for (const change of revision.rows) {
      const { title, values, detail, signer, verdict, pages } = change;
      const label = t(...signatureChangeLabel(change));
      const status = verdict === 'forbidden' ? t('超出签名权限', 'Outside signature permissions') :
        verdict === 'indeterminate' ? t('待确认', 'Unconfirmed') : null;
      lines.push(reportBlock([label, title, status].filter(Boolean).join(' · '), 'subhead', status ? 'warning' : 'ink'));
      places(t('源文件页码', 'Source pages'), pages);
      if (signer) lines.push(note(signer));
      if (detail) lines.push(reportBlock(detail));
      if (values) {
        row(t('修改前', 'Before'), signatureChangeValue(change, values[0], t));
        row(t('修改后', 'After'), signatureChangeValue(change, values[1], t));
      }
    }
    if (revision.unexplained) {
      lines.push(note(revision.unexplained === 1 ?
        t('1 处改动无法确认页面或字段。', '1 change lacks a confirmed page or field location.') :
        t('{count} 处改动无法确认页面或字段。', '{count} changes lack a confirmed page or field location.',
          { count: revision.unexplained })));
    } else if (!revision.rows.length) {
      lines.push(note(t('未发现需要定位的页面或字段改动。', 'No page or field changes to locate.')));
    }
  }
  return { title, outcome, coverage, integrityTone, reviewTone, lines };
}

// Translate only the filtered evidence, before crossing the worker boundary.
// File hashing and PDF rendering stay in the worker.
export function signatureReportContent(file, evidence, t, locale) {
  const title = t('PDF 签名核验报告', 'PDF signature verification report');
  const summaryTitle = t('核验概览', 'Verification overview');
  const indexTitle = t('各签名结果', 'Findings by signature');
  const anchorTitle = t('本次选择的信任证书', 'Trust certificates selected for this check');
  const glyphNote = t('个别字符以 Unicode 编号显示。', 'Some characters are shown using their Unicode code points.');
  const summary = overview(file, evidence, t, locale);
  const sections = evidence.signatures.map((value, index) => signatureSection(value, index, t));
  const anchors = evidence.anchors.flatMap(({ subject, issuer, fingerprint }) => [
    heading(subject), note(t('签发方', 'Issuer') + ' · ' + issuer), reportBlock('SHA-256 · ' + fingerprint), gap,
  ]);
  return { title, summaryTitle, indexTitle, anchorTitle, glyphNote, summary, sections, anchors };
}
