export const protectionLimit = 128 * 1024 * 1024;

export const printChoices = ['full', 'low', 'none'];
export const editChoices = ['all', 'comments', 'forms', 'pages', 'none'];
export const defaultPermissions = { print: 'full', edit: 'all', copy: true };

export function passwordIssue(value, existing = false) {
  if (!value || !existing && !value.trim()) return 'empty';
  if (/[\u0000-\u001f\u007f]/u.test(value) || !value.isWellFormed()) return 'characters';
  if (new TextEncoder().encode(value).length > (existing ? 512 : 127)) return 'length';
  return '';
}

export function createPdfPassword() {
  const bytes = crypto.getRandomValues(new Uint8Array(21));
  return btoa(String.fromCharCode(...bytes)).replaceAll('/', '_').replaceAll('+', '-');
}

export function permissionBits({ print, edit, copy }) {
  return {
    extract: copy,
    modifyannotations: edit === 'all' || edit === 'comments',
    modifyassembly: edit === 'all' || edit === 'pages',
    modifyforms: edit === 'all' || edit === 'comments' || edit === 'forms',
    modifyother: edit === 'all',
    printhigh: print === 'full',
    printlow: print !== 'none',
  };
}

export function protectionArgs({ openPassword, ownerPassword, print, edit, copy }) {
  const bits = permissionBits({ print, edit, copy });
  const yn = (allowed) => allowed ? 'y' : 'n';
  return ['--encrypt', '--user-password=' + openPassword, '--owner-password=' + ownerPassword, '--bits=256',
    '--modify=none', '--annotate=' + yn(bits.modifyannotations), '--assemble=' + yn(bits.modifyassembly),
    '--form=' + yn(bits.modifyforms), '--modify-other=' + yn(bits.modifyother), '--extract=' + yn(copy), '--print=' + print, '--'];
}

export function protectionIssue({ action, currentPassword, requireOpening, openPassword, ownerPassword, print, edit, copy }) {
  if (!['add', 'change', 'remove'].includes(action)) return 'request';
  if (action !== 'add' && passwordIssue(currentPassword, true)) return 'current';
  if (action === 'remove') return '';
  if (!printChoices.includes(print) || !editChoices.includes(edit) || typeof copy !== 'boolean') return 'request';
  if (requireOpening && passwordIssue(openPassword) || passwordIssue(ownerPassword)) return 'new';
  if (requireOpening && openPassword.normalize('NFKC') === ownerPassword.normalize('NFKC')) return 'distinct';
  if (!requireOpening && print === 'full' && edit === 'all' && copy) return 'noRestrictions';
  return '';
}
