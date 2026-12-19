// The account-enabled site checks sign-in when drawing its header. Simulate a
// signed-out response before the picker is used and reject any later API call.
export async function guardLocalConversions(page, baseURL, sensitive, observe) {
  const origin = new URL(baseURL).origin;
  const account = process.env.STRATA_PUBLIC_RELEASE === '1' && process.env.FELLOWERA_PUBLIC_ACCOUNT === '1' &&
    process.env.STRATA_LATEX_ACCOUNT_API_ORIGIN;
  let session = account && new URL('/api/latex/auth/session?include=account-profile', account).href;
  const unexpected = [];
  await page.context().route(/^https?:/, route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'GET' && !request.postData() && !sensitive.test(url.href)) {
      if (url.href === session && request.resourceType() === 'fetch') {
        session = null;
        return route.fulfill({ status: 401, json: {}, headers: {
          'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true',
        } });
      }
      if (url.origin === origin) {
        observe?.(url);
        return route.continue();
      }
    }
    unexpected.push(request.method() + ' ' + url.href);
    return route.abort();
  });
  return () => { session = null; return unexpected; };
}
