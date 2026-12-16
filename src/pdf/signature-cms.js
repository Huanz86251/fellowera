import { fromBER, ObjectIdentifier, OctetString, Sequence } from 'asn1js';
import { Certificate, CertificateChainValidationEngine, ContentInfo, RSASSAPSSParams, SignedData, SignedDataVerifyError } from 'pkijs';

const hashes = new Map([
  ['2.16.840.1.101.3.4.2.1', 'SHA-256'], ['2.16.840.1.101.3.4.2.2', 'SHA-384'], ['2.16.840.1.101.3.4.2.3', 'SHA-512'],
]);
const signatureHashes = new Map([
  ['1.2.840.113549.1.1.11', 'SHA-256'], ['1.2.840.113549.1.1.12', 'SHA-384'], ['1.2.840.113549.1.1.13', 'SHA-512'],
  ['1.2.840.10045.4.3.2', 'SHA-256'], ['1.2.840.10045.4.3.3', 'SHA-384'], ['1.2.840.10045.4.3.4', 'SHA-512'],
]);
const contentType = '1.2.840.113549.1.9.3';
const messageDigest = '1.2.840.113549.1.9.4';
const signingCert = '1.2.840.113549.1.9.16.2.12';
const signingCertV2 = '1.2.840.113549.1.9.16.2.47';
const maxCertificates = 24;
const certificateFileLimit = 256 * 1024;

function asnSequence(bytes, padded) {
  const { offset, result } = fromBER(bytes, { maxDepth: 40 });
  if (!(result instanceof Sequence) || offset < 0 || (padded ? bytes.subarray(offset).some((byte) => byte !== 0) : offset !== bytes.length)) {
    throw new Error('Unrecognized certificate data.');
  }
  return result;
}

function sameBytes(first, second) {
  return first.length === second.length && first.every((byte, index) => byte === second[index]);
}

function certificateName(name) {
  const parts = name.typesAndValues;
  const preferred = parts.find(({ type }) => type === '2.5.4.3') ?? parts.find(({ type }) => type === '2.5.4.10');
  return (preferred ? String(preferred.value.valueBlock.value) : parts.map(({ value }) => value.valueBlock.value).filter(Boolean).join(', ')).slice(0, 240);
}

export async function certificateDetails(certificate, date) {
  const der = new Uint8Array(certificate.toSchema().toBER());
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', der));
  const fingerprint = Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
  const before = certificate.notBefore.value;
  const after = certificate.notAfter.value;
  return { subject: certificateName(certificate.subject), issuer: certificateName(certificate.issuer), fingerprint,
    serial: certificate.serialNumber.valueBlock.toString().slice(0, 100),
    notBefore: before.toISOString(), notAfter: after.toISOString(), dateStatus: date < before ? 'future' : date > after ? 'expired' : 'current' };
}

export function readCertificate(bytes) {
  return new Certificate({ schema: asnSequence(bytes, false) });
}

export function permitsCertificateSigning(certificate) {
  const usage = certificate.extensions?.find(({ extnID }) => extnID === '2.5.29.15');
  return !usage || Boolean(usage.parsedValue?.valueBlock?.valueHexView?.[0] & 0xc0);
}

export async function readLocalCertificates(files, date = new Date()) {
  if (!files.length || files.length > maxCertificates || files.some((file) => file.size > certificateFileLimit)) {
    throw new Error('Choose certificate files under 256 KiB each.');
  }
  const choices = new Map();
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const pem = [...new TextDecoder().decode(bytes).matchAll(/-----BEGIN CERTIFICATE-----([A-Za-z0-9+/=\s]+)-----END CERTIFICATE-----/g)];
    const bundle = pem.length ? pem.map((match) => Uint8Array.from(atob(match[1].replace(/\s/g, '')), (byte) => byte.charCodeAt(0))) : [bytes];
    if (bundle.length + choices.size > maxCertificates) throw new Error('Choose up to 24 certificates.');
    for (const bytes of bundle) {
      const certificate = readCertificate(bytes);
      const details = await certificateDetails(certificate, date);
      choices.set(details.fingerprint, { ...details, bytes });
    }
  }
  return [...choices.values()];
}

function supportedHash(signer) {
  const hash = hashes.get(signer.digestAlgorithm.algorithmId);
  if (!hash) return null;
  const { algorithmId, algorithmParams } = signer.signatureAlgorithm;
  if (algorithmId === '1.2.840.113549.1.1.1' || signatureHashes.get(algorithmId) === hash) return hash;
  if (algorithmId !== '1.2.840.113549.1.1.10' || !algorithmParams) return null;
  const parameters = new RSASSAPSSParams({ schema: algorithmParams });
  const mgf = parameters.maskGenAlgorithm;
  if (parameters.trailerField !== 1 || hashes.get(parameters.hashAlgorithm.algorithmId) !== hash || mgf.algorithmId !== '1.2.840.113549.1.1.8') return null;
  return hashes.get(mgf.algorithmParams?.valueBlock?.value?.[0]?.valueBlock?.toString()) === hash ? hash : null;
}

function hasDetachedAttributes(signer, required) {
  const attrs = signer.signedAttrs?.attributes;
  if (!attrs) return !required;
  const types = attrs.filter(({ type }) => type === contentType);
  const digests = attrs.filter(({ type }) => type === messageDigest);
  const type = types[0]?.values[0];
  return types.length === 1 && types[0].values.length === 1 && type instanceof ObjectIdentifier && type.valueBlock.toString() === ContentInfo.DATA &&
    digests.length === 1 && digests[0].values.length === 1 && digests[0].values[0] instanceof OctetString;
}

async function matchesCertificate(signer, certificate, required) {
  const entries = signer.signedAttrs?.attributes.filter(({ type }) => type === signingCert || type === signingCertV2) ?? [];
  if (!entries.length) return !required;
  if (new Set(entries.map(({ type }) => type)).size !== entries.length) return false;
  const der = certificate.toSchema().toBER();
  for (const entry of entries) {
    const certs = entry.values[0]?.valueBlock?.value?.[0];
    const first = certs?.valueBlock?.value?.[0];
    if (entry.values.length !== 1 || !(certs instanceof Sequence) || !(first instanceof Sequence)) return false;
    const items = first.valueBlock.value;
    let hash = entry.type === signingCert ? 'SHA-1' : 'SHA-256';
    let digest = items[0];
    if (entry.type === signingCertV2 && digest instanceof Sequence) {
      hash = hashes.get(digest.valueBlock.value[0]?.valueBlock?.toString());
      digest = items[1];
    }
    if (!hash || !(digest instanceof OctetString) || !sameBytes(new Uint8Array(await crypto.subtle.digest(hash, der)), new Uint8Array(digest.getValue()))) return false;
  }
  return true;
}

async function evaluateTrust(certificate, details, embedded, selected, date) {
  if (!permitsCertificateSigning(certificate)) return { trust: 'key-usage' };
  if (details.dateStatus !== 'current') return { trust: details.dateStatus };
  if (!selected.length) return { trust: 'no-anchors' };
  if (selected.some(({ fingerprint }) => fingerprint === details.fingerprint)) {
    return { trust: 'matched', trustAnchor: details.fingerprint };
  }
  const roots = selected.map(({ bytes, fingerprint }) => ({ certificate: readCertificate(bytes), fingerprint }))
    .filter(({ certificate }) => certificate.extensions?.some(({ extnID, parsedValue }) => extnID === '2.5.29.19' && parsedValue?.cA));
  if (!roots.length) return { trust: 'unknown' };
  const trustedCerts = roots.map(({ certificate }) => certificate);
  const certs = embedded.filter((entry) => entry instanceof Certificate && entry !== certificate);
  const chain = new CertificateChainValidationEngine({ trustedCerts, certs: [...certs, certificate], checkDate: date });
  const result = await chain.verify({ passedWhenNotRevValues: true }).catch(() => null);
  if (!result?.result) return { trust: 'unknown' };
  const root = result.certificatePath?.at(-1);
  const matches = root ? roots.filter(({ certificate }) => sameBytes(certificate.tbsView, root.tbsView)) : [];
  return matches.length === 1 ? { trust: 'chain', trustAnchor: matches[0].fingerprint } : { trust: 'chain' };
}

export async function verifyDetachedCms(pkcs7, data, subFilter, anchors, date = new Date()) {
  const cades = subFilter === 'ETSI.CAdES.detached';
  if (!cades && subFilter !== 'adbe.pkcs7.detached') return { integrity: 'unsupported', issue: 'format' };
  let signer;
  let cms;
  let hash;
  try {
    const content = new ContentInfo({ schema: asnSequence(pkcs7, true) });
    if (content.contentType !== ContentInfo.SIGNED_DATA) return { integrity: 'unsupported', issue: 'cms' };
    cms = new SignedData({ schema: content.content });
    if (cms.encapContentInfo.eContentType !== ContentInfo.DATA || cms.encapContentInfo.eContent || cms.signerInfos.length !== 1 ||
        cms.certificates?.length > maxCertificates) return { integrity: 'unsupported', issue: 'cms' };
    [signer] = cms.signerInfos;
    hash = supportedHash(signer);
    if (!hash) return { integrity: 'unsupported', issue: 'algorithm' };
    if (!hasDetachedAttributes(signer, cades)) return { integrity: 'unsupported', issue: 'cms' };
  } catch { return { integrity: 'unsupported', issue: 'cms' }; }

  let verification;
  try { verification = await cms.verify({ signer: 0, data, extendedMode: true }); }
  catch (error) {
    if (error instanceof SignedDataVerifyError && error.code === 15 && error.message.endsWith("Message digest doesn't match")) {
      return { integrity: 'invalid', issue: 'digest', hash };
    }
    return { integrity: 'unsupported', issue: 'verify', hash };
  }
  if (!verification.signatureVerified) return { integrity: 'invalid', issue: 'signature', hash };
  const certificate = verification.signerCertificate;
  try {
    if (!await matchesCertificate(signer, certificate, cades)) return { integrity: 'invalid', issue: 'signer', hash };
    const details = await certificateDetails(certificate, date);
    const trust = await evaluateTrust(certificate, details, cms.certificates, anchors, date);
    const hasTimestamp = signer.unsignedAttrs?.attributes.some(({ type }) => type === '1.2.840.113549.1.9.16.2.14');
    return { integrity: 'verified', certificate: details, hash, ...trust, hasTimestamp: Boolean(hasTimestamp) };
  } catch { return { integrity: 'unsupported', issue: 'verify', hash }; }
}
