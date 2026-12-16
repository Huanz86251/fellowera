import { expect } from '@playwright/test';

export const fixtureSiteKey = 'fixture-site-key';

// Keep issued tokens in the test, so retries and reloads must use a fresh check.
export async function mockHumanCheck(page, { frame = false } = {}) {
  const unused = new Map();
  let sequence = 0;
  await page.exposeFunction('completeFixtureVerification', (action) => {
    const token = action + '-fixture-' + ++sequence;
    unused.set(token, action);
    return token;
  });
  await page.route('https://challenges.cloudflare.com/**', route => {
    const url = new URL(route.request().url());
    if (frame && url.pathname === '/turnstile-fixture-frame') return route.fulfill({
      contentType: 'text/html', body: '<title>Verification frame</title><p>Verification frame</p>',
    });
    if (url.pathname !== '/turnstile/v0/api.js' || url.search !== '?render=explicit') return route.abort();
    return route.fulfill({ contentType: 'application/javascript', body: `window.turnstile = {
      render(host, options) {
        if (options.sitekey !== '${fixtureSiteKey}') throw new Error('Unexpected verification key');
        const check = document.createElement('button');
        check.type = 'button';
        check.dataset.appearance = options.appearance;
        check.textContent = 'Complete fixture verification';
        check.onclick = async () => options.callback(await window.completeFixtureVerification(options.action));
        check.addEventListener('expire', options['expired-callback']);
        host.append(check);
        if (${frame}) {
          const frame = document.createElement('iframe');
          frame.src = 'https://challenges.cloudflare.com/turnstile-fixture-frame';
          host.append(frame);
        }
        return host;
      },
      remove(host) { host.replaceChildren(); }
    };` });
  });

  return (request, expected, action = 'account-email') => {
    const body = request.postDataJSON();
    expect(unused.get(body.challengeToken)).toBe(action);
    unused.delete(body.challengeToken);
    expect(body).toEqual({ ...expected, challengeToken: body.challengeToken });
  };
}
