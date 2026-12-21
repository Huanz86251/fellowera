// Use the same Unicode and length checks for both login and enrollment.
// Only enrollment applies the local blocklist. Never trim or normalize the
// credential passed to the password hasher, including during sign-in.
export function accountPasswordShape(value) {
  const password = typeof value === 'string' && value.length <= 256 ? value : '';
  const count = [...password].length;
  return {
    length: count >= 12 && count <= 128,
    allowed: Boolean(password) && !/[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(password),
  };
}

// A deliberately small, offline check for common choices and predictable
// variants. Neither a password nor a hash prefix is sent to a lookup service.
const common = new Set([
  'password', 'passwordpassword', 'p@ssword', 'p@ssw0rd', 'passw0rd', 'passwords', 'qwerty', 'qwertyuiop',
  'qwertyuiopasdfghjkl', 'qwertyuiopasdfghjklzxcvbnm', 'qwertyasdfgh', 'asdfghjkl', 'zxcvbnm',
  'abcdefghijklmnopqrstuvwxyz', 'abcdefghijkl', 'iloveyou', 'changeme', 'administrator', 'welcome',
  'letmein', 'admin', 'abc', 'abc123abc123', 'defaultpassword', 'mysecretpassword', 'fellowera',
  'contraseña', 'motdepasse', 'passwort', 'senha', 'пароль', 'パスワード', '密码', '密碼',
]);

function predictable(value) {
  const normalized = value.normalize('NFKC').toLowerCase().replace(/[\s\p{Cf}]/gu, '');
  if (!normalized || /^(.{1,8})\1+$/u.test(normalized)) return true;
  const stem = normalized.replace(/^[\d\p{P}\p{S}]+|[\d\p{P}\p{S}]+$/gu, '');
  if (common.has(stem) || common.has(normalized)) return true;
  const digits = normalized.replace(/[\p{P}\p{S}]/gu, '');
  return Boolean(digits) && ('1234567890'.repeat(13).includes(digits) || '0987654321'.repeat(13).includes(digits));
}

export function newPasswordChecks(value) {
  const shape = accountPasswordShape(value);
  return { ...shape, uncommon: !shape.length || !shape.allowed || !predictable(value) };
}
