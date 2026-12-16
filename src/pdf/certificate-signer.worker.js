import { buildDetachedCms, webCryptoSigner } from '@embedpdf/core-signature';
import { importSigningIdentities, SigningIssue } from './signing-identity.js';

let identities = new Map();

self.onmessage = async ({ data: { id, action, payload } }) => {
  try {
    if (action === 'unlock') {
      identities.clear();
      const opened = await importSigningIdentities(payload.file, payload.password);
      identities = new Map(opened.filter(({ details }) => !details.issue).map((entry) => [entry.details.fingerprint, entry]));
      self.postMessage({ id, value: opened.map(({ details }) => details) });
    } else if (action === 'sign') {
      const { identity, digest, algorithm } = payload;
      const entry = identities.get(identity);
      if (!entry || entry.hash !== algorithm || entry.details.notAfter < new Date().toISOString()) throw new SigningIssue('identity');
      const cms = await buildDetachedCms({ profile: 'cades-b', digest, hash: algorithm, signer: webCryptoSigner(entry) });
      self.postMessage({ id, value: cms }, [cms.buffer]);
    } else {
      throw new SigningIssue('request');
    }
  } catch (error) {
    self.postMessage({ id, error: { name: 'SigningIssue', message: error instanceof SigningIssue ? error.issue : 'sign' } });
  }
};
