export async function cameraPhoto(page, lowContrast = false) {
  const image = await page.evaluate((low) => {
    const canvas = document.createElement('canvas'); canvas.width = 1000; canvas.height = 1280;
    const draw = canvas.getContext('2d');
    draw.fillStyle = low ? '#d7d7d7' : '#34464b'; draw.fillRect(0, 0, 1000, 1280);
    draw.fillStyle = low ? '#dcdcdc' : '#fcfcf8'; draw.beginPath();
    draw.moveTo(170, 100); draw.lineTo(820, 65); draw.lineTo(930, 1160); draw.lineTo(70, 1220); draw.closePath(); draw.fill();
    draw.fillStyle = '#25372e'; draw.font = 'bold 34px Arial'; draw.fillText('CAMERA REPORT 1480', 205, 225);
    draw.font = '26px Arial';
    for (const [index, text] of ['Seal number 006418', 'Pallet count 17', 'Reviewed locally', 'Keep the original photo'].entries()) draw.fillText(text, 205, 350 + index * 150);
    for (const [x, y, color] of [[188, 126, '#d32e2e'], [800, 95, '#28b545'], [905, 1138, '#2c52dc'], [95, 1180, '#bb3eae']]) {
      draw.fillStyle = color; draw.beginPath(); draw.arc(x, y, 9, 0, Math.PI * 2); draw.fill();
    }
    return canvas.toDataURL('image/png').split(',')[1];
  }, lowContrast);
  return Buffer.from(image, 'base64');
}

export async function orientedCameraJpeg(page) {
  const png = await cameraPhoto(page);
  const encoded = await page.evaluate(async (base64) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0))], { type: 'image/png' }));
    const canvas = document.createElement('canvas'); canvas.width = bitmap.width; canvas.height = bitmap.height;
    canvas.getContext('2d').drawImage(bitmap, 0, 0); bitmap.close();
    return canvas.toDataURL('image/jpeg', .94).split(',')[1];
  }, png.toString('base64'));
  const jpeg = Buffer.from(encoded, 'base64');
  const orientation = Buffer.from([255, 225, 0, 34, 69, 120, 105, 102, 0, 0, 73, 73, 42, 0, 8, 0, 0, 0,
    1, 0, 18, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0]);
  return Buffer.concat([jpeg.subarray(0, 2), orientation, jpeg.subarray(2)]);
}
