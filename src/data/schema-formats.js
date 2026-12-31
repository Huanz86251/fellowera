import { format } from '@cfworker/json-schema';
import { isValidLabel } from 'unicode-idna2008';

// Draft 4 checks plain ASCII hostnames. Starting in Draft 7, an xn-- label
// must also decode to a valid IDNA2008 label. Keep plain Unicode input out
// of the ASCII hostname format, and leave email and URI checks unchanged.
export const legacyHostname = 'hostname (Draft 4)';
const asciiHostname = format.hostname;
format[legacyHostname] = asciiHostname;
format.hostname = text => asciiHostname(text) &&
  text.toLowerCase().split('.').every(label => !label.startsWith('xn--') || isValidLabel(label));

// RFC 3986 §3.2.2 permits a single zero but no padded decimal octets.
// Keep the validator's four-part and range checks.
const dottedDecimal = format.ipv4;
format.ipv4 = text => dottedDecimal(text) && !/(?:^|\.)0[0-9]/u.test(text);

// The validator also accepts whitespace, including line breaks. Use the
// RFC 3339 §5.6 date-time production for both imported and inferred schemas.
const timestamp = format['date-time'];
format['date-time'] = text => (text[10] === 'T' || text[10] === 't') && timestamp(text);

// RFC 3986 §§3–4. Check the generic syntax without resolving a reference or
// applying scheme-specific browser URL rules. The path may be empty even
// when a scheme is present, as in mailto:?subject=Meeting.
const scheme = /^[A-Za-z][A-Za-z0-9+.-]*:/u;
const authority = /^(?:[^@[\]]*@)?(?:\[([^\]]+)\]|[^@:[\]]*)(?::[0-9]*)?$/u;
const futureAddress = /^[vV][A-Fa-f0-9]+\.[A-Za-z0-9._~!$&'()*+,;=:-]+$/u;

function uri(text, requireScheme) {
  if (/[^A-Za-z0-9._~!$&'()*+,;=:@/?#%[\]-]|%(?![0-9A-Fa-f]{2})/u.test(text)) return false;
  const prefix = scheme.exec(text)?.[0];
  // A colon in the first segment would be mistaken for a scheme delimiter.
  if (!prefix && (requireScheme || /^[^/?#:]*:/u.test(text))) return false;
  const start = prefix?.length ?? 0;
  let rest = text.slice(start);
  if (rest.startsWith('//')) {
    const host = rest.slice(2).split(/[/?#]/u, 1)[0];
    const match = authority.exec(host);
    if (!match || (match[1] && !format.ipv6(match[1]) && !futureAddress.test(match[1]))) return false;
    rest = rest.slice(host.length + 2);
  }
  return !/[[\]]/u.test(rest) && rest.indexOf('#') === rest.lastIndexOf('#');
}

// The validator consults its format registry recursively, including inside
// references, alternatives and conditions. Inference uses the same checks.
format.uri = text => uri(text, true);
format['uri-reference'] = text => uri(text, false);
export { format };
