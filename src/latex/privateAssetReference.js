export const privateAssetMaxBytes = 32 * 1024 * 1024;
export const privateAssetUploadPartBytes = 8_000_000;
export const privateAssetUploadProgressId = /^[a-f0-9]{48}$/u;

export function privateAssetUploadProgressPath(uploadId, transferId) {
  return '/api/latex/private-upload-progress/' + uploadId + '/' + transferId;
}
export const privateAssetRecoveryNamespaceHeader = 'x-fellow-era-private-recovery-namespace';
export const privateAssetWriteReceiptHeader = 'x-fellowera-private-write-receipt';

export function isPrivateAssetReference(value) {
  if (!value || typeof value !== 'object' || !Object.hasOwn(value, 'kind') || value.kind !== 'private-asset-v1') return false;
  const prototype = Object.getPrototypeOf(value);
  return (prototype === Object.prototype || prototype === null) && Object.keys(value).length === 4 &&
    Object.hasOwn(value, 'assetId') && typeof value.assetId === 'string' && /^[A-Za-z0-9_-]{1,128}$/u.test(value.assetId) &&
    Object.hasOwn(value, 'sha256') && typeof value.sha256 === 'string' && /^[0-9a-f]{64}$/u.test(value.sha256) &&
    Object.hasOwn(value, 'bytes') && Number.isSafeInteger(value.bytes) && value.bytes > 0 && value.bytes <= privateAssetMaxBytes;
}

export function samePrivateAssetReference(left, right) {
  return isPrivateAssetReference(left) && isPrivateAssetReference(right) &&
    left.assetId === right.assetId && left.sha256 === right.sha256 && left.bytes === right.bytes;
}

export function privateProjectAssets(project) {
  return Object.entries(project.files).flatMap(([path, value]) => {
    if (!isPrivateAssetReference(value)) return [];
    const { assetId, bytes, sha256 } = value;
    return [{ path, assetId, bytes, sha256 }];
  });
}
