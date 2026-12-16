export function watchHostAccessExpiry(expiresAt, onExpire) {
  const deadline = Date.parse(expiresAt);
  let timer;

  function stop() {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', check);
  }

  function check() {
    clearTimeout(timer);
    const remaining = deadline - Date.now();
    if (remaining > 0) {
      timer = setTimeout(check, Math.min(remaining, 2_147_483_647));
      return;
    }
    stop();
    onExpire();
  }

  document.addEventListener('visibilitychange', check);
  check();
  return stop;
}
