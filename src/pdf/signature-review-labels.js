export const integrityLabels = {
  verified: ['签名完整性已验证', 'Signed content verified'],
  invalid: ['签名校验失败', 'Signature check failed'],
  unsupported: ['无法验证签名', 'Signature could not be verified'],
};

export const trustLabels = {
  'no-anchors': ['签署人身份待确认。', 'Signer identity is unconfirmed.'],
  matched: ['与所选的签署人证书一致', 'Matches a signer certificate you chose'],
  chain: ['证书链通向所选的根证书', 'Certificate chain reaches a root you chose'],
  unknown: ['无法用所选证书确认签署人身份', 'Signer identity could not be confirmed with the selected certificates'],
  expired: ['证书在检查时已过期', 'Certificate was expired at the time of the check'],
  future: ['证书在检查时尚未生效', 'Certificate was not yet valid at the time of the check'],
  'key-usage': ['证书用途不包含数字签名', 'The certificate key usage does not allow signing'],
};

export const verificationFindings = {
  range: ['文件中的签名范围无效。', 'The PDF gives an invalid signed byte range.'],
  size: ['所签内容超出本地验真范围。', 'The signed data exceeds the local verification limit.'],
  coverage: ['无法确认签名覆盖了一个完整的 PDF 版本。', 'The signature coverage could not be confirmed as a complete PDF revision.'],
  format: ['此版本暂不能验证这种签名格式。', 'Verification for this signature format is unavailable.'],
  algorithm: ['此签名使用暂不支持的算法。', 'This signature uses an unsupported algorithm.'],
  cms: ['无法读取有效的分离式签名数据。', 'The detached signature data could not be read.'],
  digest: ['签名覆盖的文件内容已经变化。', 'The signed content has changed.'],
  signature: ['签署人公钥无法验证签名值。', 'The signer’s public key did not verify the signature value.'],
  signer: ['签名中的证书绑定与签署人证书不符。', 'The certificate binding does not match the signer certificate.'],
  verify: ['无法验证签名数据或找到签署人证书。', 'The signature data or signer certificate could not be verified.'],
};

export const certificationLabels = {
  1: ['认证签名只允许添加时间戳和验证信息。', 'Certification allows only timestamps and validation data.'],
  2: ['认证签名允许填写表单和继续签署。', 'Certification allows form filling and further signatures.'],
  3: ['认证签名允许填表、继续签署和批注。', 'Certification allows form filling, further signatures and comments.'],
};

export const reviewVerdictLabels = {
  permitted: ['签署后的改动符合权限', 'Later changes are permitted'],
  forbidden: ['签署后出现超出权限的改动', 'Later changes exceed signature permissions'],
  unchanged: ['签署后未发现文档改动', 'No document changes found after signing'],
  unknown: ['无法确认签署后的改动', 'Later changes could not be assessed'],
};

const changeLabels = {
  signature: ['新增签名', 'Signature added'],
  field: ['更新了表单字段', 'Form field updated'],
  rotation: ['页面旋转角度更改', 'Page rotation changed'],
  crop: ['更改了页面边界', 'Page boundaries changed'],
  page: ['更改了页面结构', 'Page structure changed'],
  content: ['更改了页面内容', 'Page content changed'],
  annotation: ['更改了批注', 'Comment changed'],
};

export function signatureChangeLabel(row) {
  if (row.kind === 'annotation') {
    if (row.change === 'added') return ['新增批注', 'Comment added'];
    if (row.change === 'removed') return ['删除批注', 'Comment removed'];
  }
  return changeLabels[row.kind];
}

export function signatureChangeValue(row, value, t) {
  if (row.kind === 'rotation') return value == null ? t('未指定', 'Unspecified') : value + '°';
  if (row.fieldKind === 'checkbox') {
    if (value === 'Off') return t('未勾选', 'Unchecked');
    if (value) return t('已勾选', 'Checked');
  }
  return value || t('空白', 'Blank');
}

export function signatureResultName({ certificate, signature }, t) {
  return certificate?.subject || signature.fieldName?.slice(0, 160) || t('证书签名', 'Certificate signature');
}
