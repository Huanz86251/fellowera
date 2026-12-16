import { useId } from 'react';
import { useBlobUrl } from '../shared/ui.jsx';
import { imageArtworkFrame, imageClipPath } from './image-crop.js';
import { imageSvgTransform } from './image-orientation.js';

export function DiagramPicture({ image, blob }) {
  const url = useBlobUrl(blob);
  const clip = useId();
  const crop = image.imageCrop;
  const frame = imageArtworkFrame(image);
  const transform = imageSvgTransform(image);
  const clipPath = crop ? 'url(#' + clip + ')' : undefined;
  if (!url) return <rect x={image.x} y={image.y} width={image.width} height={image.height}
    fill="#e9f3ed" stroke="#8eaa9c" strokeDasharray="5 4" />;
  const picture = <image href={url} x={frame.x} y={frame.y} width={frame.width} height={frame.height}
    preserveAspectRatio="none" transform={transform} clipPath={!transform ? clipPath : undefined} />;
  return <>
    {crop && <defs><clipPath id={clip}><path d={imageClipPath(image)} /></clipPath></defs>}
    {crop && transform ? <g clipPath={clipPath}>{picture}</g> : picture}
  </>;
}
