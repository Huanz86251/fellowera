import { fullPhotoCorners } from './image-perspective.js';

export const neutralPhotoSettings = Object.freeze({ balance: 0, paper: 0, sharpness: 0, trim: false, rotation: 0,
  crop: Object.freeze({ enabled: false, points: fullPhotoCorners, aspect: 'auto' }) });
export const enhancedPhotoSettings = Object.freeze({ ...neutralPhotoSettings, balance: 78, paper: 72, sharpness: 40 });

export const photoInputAccept = 'image/png,image/jpeg,image/webp,image/avif,.png,.jpg,.jpeg,.webp,.avif';
export function isPhotoInput(file) {
  return /^image\/(png|jpeg|webp|avif)$/i.test(file.type) || /\.(png|jpe?g|webp|avif)$/i.test(file.name);
}
