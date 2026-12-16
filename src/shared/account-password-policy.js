// Existing passwords may include spaces and Unicode. Only check newly chosen passwords here.
export function newPasswordChecks(value) {
  const password = typeof value === 'string' ? value : '';
  const characters = [...password].length;
  return {
    length: characters >= 12 && characters <= 128,
    upper: /[A-Z]/u.test(password),
    lower: /[a-z]/u.test(password),
    number: /[0-9]/u.test(password),
    symbol: /[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]/u.test(password),
    allowed: /^[!-~]+$/u.test(password),
  };
}
