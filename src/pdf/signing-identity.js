import { fromBER, Sequence } from 'asn1js';
import { Certificate, PFX } from 'pkijs';
import { certificateDetails, permitsCertificateSigning, readCertificate } from './signature-cms.js';

export const signingIdentityLimit = 8 * 1024 * 1024;
const bagBase = '1.2.840.113549.1.12.10.1.';
const shape = { key: bagBase + '1', encrypted: bagBase + '2', certificate: bagBase + '3', nested: bagBase + '6' };
const curves = {
  '1.2.840.10045.3.1.7': ['P-256', 'SHA-256'],
  '1.3.132.0.34': ['P-384', 'SHA-384'],
  '1.3.132.0.35': ['P-521', 'SHA-512'],
};

export class SigningIssue extends Error {
  constructor(issue) {
    super(issue);
    this.name = 'SigningIssue';
    this.issue = issue;
  }
}

const der = (value) => new Uint8Array(value.toSchema().toBER(false));

function parseContainer(bytes) {
  const { offset, result } = fromBER(bytes, { maxDepth: 40 });
  if (offset !== bytes.length || !(result instanceof Sequence)) throw new SigningIssue('container');
  const pfx = new PFX({ schema: result });
  if (pfx.version !== 3 || !pfx.macData) throw new SigningIssue('container');
  return pfx;
}

async function readModern(pfx, password) {
  const pass = new TextEncoder().encode(password);
  const keys = [];
  const certificates = [];
  try {
    await pfx.parseInternalValues({ password: pass.buffer, checkIntegrity: true });
    const safe = pfx.parsedValue.authenticatedSafe;
    await safe.parseInternalValues({ safeContents: safe.safeContents.map(() => ({ password: pass.buffer })) });
    async function collect(bags) {
      for (const { bagId, bagValue } of bags) {
        if (bagId === shape.encrypted) {
          await bagValue.parseInternalValues({ password: pass.buffer });
          keys.push(der(bagValue.parsedValue));
        } else if (bagId === shape.key) {
          keys.push(der(bagValue));
        } else if (bagId === shape.certificate && bagValue.parsedValue instanceof Certificate) {
          certificates.push(bagValue.parsedValue);
        } else if (bagId === shape.nested) {
          await collect(bagValue.safeBags);
        }
      }
    }
    for (const { value } of safe.parsedValue.safeContents) await collect(value.safeBags);
    return { keys, certificates };
  } catch (error) {
    keys.forEach((bytes) => bytes.fill(0));
    throw error;
  } finally { pass.fill(0); }
}

async function readLegacy(bytes, password) {
  const [{ default: forge }] = await Promise.all([import('node-forge/lib/forge.js'), import('node-forge/lib/pkcs12.js')]);
  // The standard DER envelope and the presence of a MAC were already checked.
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 16_384) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 16_384));
  }
  const schema = forge.asn1.fromDer(binary, { strict: true, parseAllBytes: true, maxDepth: 40 });
  const pfx = forge.pkcs12.pkcs12FromAsn1(schema, true, password);
  const keys = [];
  const certificates = [];
  const encode = (value) => Uint8Array.from(forge.asn1.toDer(value).getBytes(), (char) => char.charCodeAt(0));
  try {
    for (const { safeBags } of pfx.safeContents) for (const bag of safeBags) {
      if (bag.type === shape.key || bag.type === shape.encrypted) {
        keys.push(encode(bag.asn1 ?? forge.pki.wrapRsaPrivateKey(forge.pki.privateKeyToAsn1(bag.key))));
      } else if (bag.type === shape.certificate) {
        certificates.push(readCertificate(encode(bag.asn1 ?? forge.pki.certificateToAsn1(bag.cert))));
      }
    }
    return { keys, certificates };
  } catch (error) {
    keys.forEach((key) => key.fill(0));
    throw error;
  }
}

function signingAlgorithms(certificate) {
  const { algorithmId, algorithmParams } = certificate.subjectPublicKeyInfo.algorithm;
  if (algorithmId === '1.2.840.113549.1.1.1') {
    const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
    return { algorithm, signature: algorithm };
  }
  const curve = algorithmId === '1.2.840.10045.2.1' && curves[algorithmParams?.valueBlock?.toString()];
  if (!curve) return null;
  return { algorithm: { name: 'ECDSA', namedCurve: curve[0] }, signature: { name: 'ECDSA', hash: curve[1] } };
}

async function signerFor(keyBytes, certificate, challenge) {
  const parameters = signingAlgorithms(certificate);
  if (!parameters) return null;
  const { algorithm, signature } = parameters;
  try {
    const privateKey = await crypto.subtle.importKey('pkcs8', keyBytes, algorithm, false, ['sign']);
    const publicKey = await crypto.subtle.importKey('spki', der(certificate.subjectPublicKeyInfo), algorithm, false, ['verify']);
    const response = await crypto.subtle.sign(signature, privateKey, challenge);
    return await crypto.subtle.verify(signature, publicKey, response, challenge) ?
      { privateKey, hash: signature.hash.toLowerCase().replace('-', '') } : null;
  } catch { return null; }
}

async function chainFor(leaf, certificates) {
  const chain = [leaf];
  let current = leaf;
  while (!current.subject.isEqual(current.issuer)) {
    let issuer;
    for (const candidate of certificates) {
      if (chain.includes(candidate) || !candidate.subject.isEqual(current.issuer)) continue;
      if (await current.verify(candidate).catch(() => false)) { issuer = candidate; break; }
    }
    if (!issuer) break;
    chain.push(issuer);
    current = issuer;
  }
  return chain.map(der);
}

export async function importSigningIdentities(file, password, date = new Date()) {
  if (!file?.size || file.size > signingIdentityLimit) throw new SigningIssue('size');
  const bytes = new Uint8Array(await file.arrayBuffer());
  let decoded;
  try {
    let pfx;
    try { pfx = parseContainer(bytes); } catch { throw new SigningIssue('container'); }
    try {
      decoded = await readModern(pfx, password);
    } catch (error) {
      if (/1\.2\.840\.113549\.1\.12\.1\.[1-6]\b/.test(error.message)) {
        try { decoded = await readLegacy(bytes, password); }
        catch { throw new SigningIssue('container'); }
      } else {
        const badPassword = /integrity .*broken|incorrect password|failed to decrypt/i.test(error.message);
        throw new SigningIssue(badPassword ? 'password' : 'container');
      }
    }
    if (!decoded.keys.length || !decoded.certificates.length || decoded.keys.length > 8 || decoded.certificates.length > 24) {
      throw new SigningIssue('identity');
    }
    const challenge = crypto.getRandomValues(new Uint8Array(32));
    const choices = new Map();
    for (const certificate of decoded.certificates) {
      for (const key of decoded.keys) {
        const signer = await signerFor(key, certificate, challenge);
        if (!signer) continue;
        const details = await certificateDetails(certificate, date);
        const issue = !permitsCertificateSigning(certificate) ? 'key-usage' :
          details.dateStatus === 'current' ? null : details.dateStatus;
        const certificateChain = await chainFor(certificate, decoded.certificates);
        choices.set(details.fingerprint, { details: { ...details, issue, algorithm: signer.privateKey.algorithm.name,
          chainSize: certificateChain.length, chainBytes: certificateChain.reduce((size, bytes) => size + bytes.length, 0),
          hash: signer.hash }, ...signer, certificateChain });
        break;
      }
    }
    if (!choices.size) throw new SigningIssue('identity');
    return [...choices.values()];
  } finally {
    bytes.fill(0);
    decoded?.keys.forEach((key) => key.fill(0));
  }
}
