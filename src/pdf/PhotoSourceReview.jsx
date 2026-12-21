import { RotateCw, Rows3, SlidersHorizontal } from 'lucide-react';
import { useLanguage } from '../shared/locale.jsx';
import { Button, number, useBlobUrl } from '../shared/ui.jsx';
import { PhotoDialog } from './edit/PhotoDialog.jsx';
import { PhotoPreview } from './edit/PhotoPreview.jsx';
import { PhotoSplitDialog } from './PhotoSplitDialog.jsx';
import { photoPaperBox } from './photo-pdf-layout.js';
import { photoSplitKey } from './photo-pagination.js';
import './photo-pdf.css';

export function stalePhotoBreaks({ split, settings }, layout) {
  return Boolean(split && split.key !== photoSplitKey(settings, layout));
}

function canReviewSplit(photo, layout) {
  if (!photo || layout.paper === 'image') return false;
  try {
    const paper = photoPaperBox(photo.logicalWidth, photo.logicalHeight, layout);
    return photo.logicalHeight / photo.logicalWidth > paper.availableHeight / paper.availableWidth * 1.04;
  } catch { return false; }
}

export function PhotoSourceReview({ row, layout, busy, review, update }) {
  const { t } = useLanguage();
  const url = useBlobUrl(row.preview?.blob);
  const parts = (row.split?.cuts.length ?? 0) + 1;
  return <>
    {(row.split || canReviewSplit(row.preview, layout)) && <div className="photo-pdf-split-choice">
      <span>{stalePhotoBreaks(row, layout) ? t('照片或纸张已改变，请复查断点。', 'Photo or paper changed. Review its page breaks.') : row.split ?
        t('按纸张宽度分为 {parts} 页。', 'Split across {parts} pages at the paper width.', { parts: number(parts) }) :
        t('长图可按纸张宽度分页，小字更容易读。', 'Split this long photo at the paper width to make small text easier to read.')}</span>
      {layout.paper !== 'image' && <Button icon={Rows3} disabled={busy || !row.preview} onClick={() => review('split')}>
        {row.split ? t('检查分页', 'Review page breaks') : t('长图分页', 'Split across pages')}</Button>}
      {row.split && <Button disabled={busy} onClick={() => update({ split: null })}>{t('改为单页', 'Fit on one page')}</Button>}
    </div>}
    <div className="photo-source-picture">
      <PhotoPreview url={url} pending={!row.preview && !row.error} labels={{
        alt: t('照片预览 {value}', 'Photo preview {value}', { value: row.file.name }), caption: row.file.name,
        zoom: t('放大照片', 'Zoom photo'), fit: t('适合照片', 'Fit photo'),
      }} />
    </div>
    <div className="photo-pdf-photo-actions">
      <Button icon={SlidersHorizontal} disabled={busy || !row.preview} onClick={() => review('adjust')}>
        {t('拉正、裁边和调色', 'Correct, crop and enhance')}</Button>
      <Button icon={RotateCw} disabled={busy || !row.preview} onClick={() => update({ preview: null,
        settings: { ...row.settings, rotation: (row.settings.rotation + 90) % 360 } })}>{t('旋转照片', 'Rotate photo')}</Button>
    </div>
    {row.error && <p className="error-text" role="alert">{row.error}</p>}
  </>;
}

export function PhotoSourceTask({ row, task, layout, close, update }) {
  return task === 'adjust' ? <PhotoDialog key={row.id} review input={row.file} initialSettings={row.settings} close={close}
    place={(preview) => { update({ settings: preview.settings, preview }); close(); }} /> :
    <PhotoSplitDialog key={row.id} row={row} layout={layout} close={close}
      apply={(split) => { update({ split }); close(); }} />;
}
