// No messages leave this process. Generate locale requests and deadlines
// independently of the formatter and compare the HTML and text alternatives.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { accountVerificationCopy } from '../../scripts/latex-account-email-message.mjs';
import { projectInvitationMessage } from '../../scripts/latex-invitation-email.mjs';
import { webLocales } from '../../src/app/web-locales.js';
import { normalizeDigits } from '../../src/shared/locale-number.js';

const source = fileURLToPath(new URL('InvitationLocales.java', import.meta.url));
const locales = new Map(webLocales.map(item => [item.tag, item]));
const cases = execFileSync('java', [source, ...locales.keys()], { timeout: 30000, encoding: 'utf8' }).trimEnd().split(/\r?\n/u);
assert.equal(cases.length, 6 * webLocales.length);
for (const line of cases) {
  const [tag, requested, millis, instant] = line.split(' ');
  const { dir, id } = locales.get(tag);
  const link = lang => 'https://example.invalid/latex/?lang=' + lang + '#project-invite=example';
  const context = { role: 'commenter', messageVersion: 2, expiresAt: Number(millis) };
  const invite = projectInvitationMessage(link(requested), context);
  const verification = accountVerificationCopy(requested, '01234567', 'sign-in');
  assert.equal(verification.lang, tag, requested);
  assert.ok(invite.html.includes('<html lang="' + tag + '" dir="' + dir + '">'), requested);
  assert.equal(invite.subject, projectInvitationMessage(link(id), context).subject, requested);
  assert.ok(invite.html.includes('href="' + link(requested) + '"'));
  const [, datetime, visible] = /<time datetime="([^"]+)">([^<]+)<\/time>/u.exec(invite.html);
  assert.equal(datetime, instant, requested);
  assert.ok(invite.text.split('\n').includes(visible), requested);
  // Indonesian clocks use dots and several locales omit a leading hour zero.
  const digits = normalizeDigits(visible);
  const fields = digits.match(/\d+/gu);
  assert.ok(fields.includes(instant.slice(0, 4)), requested);
  assert.ok(fields.includes(instant.slice(8, 10)), requested);
  const clock = /(?:^|\D)(\d{1,2})[:.](\d{2})[:.](\d{2})(?!\d)/u.exec(digits);
  assert.ok(clock, requested);
  assert.deepEqual(clock.slice(1).map(Number), instant.slice(11, 19).split(':').map(Number), requested);
  assert.ok(visible.endsWith(' (UTC)'), requested);
}
console.log('OpenJDK verified ' + cases.length + ' localized invitations across ' + locales.size + ' languages.');
