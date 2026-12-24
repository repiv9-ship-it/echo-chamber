import { exifFocal } from './camera';

/** Turns a camera frame or a picked file into a small JPEG (location and other metadata are dropped) and checks its quality. */
export interface Shot { url: string;
  /** what is sent for analysis: the photo in the top-left of a square (see fromSquare) */
  base64: string; width: number; height: number; warning: string | null;
  /** focal length ÷ longest side, when the picture file says so */
  focal?: number }
const MAX = 1280, SEND = 1024;

export async function shotFromFile(file: Blob): Promise<Shot> {
  let bmp: ImageBitmap;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch { throw new Error('This file is not a photo the browser can open. Use a JPEG, PNG or WebP picture.'); }
  try { return { ...shotFrom(bmp, bmp.width, bmp.height), focal: exifFocal(await file.slice(0, 131_072).arrayBuffer()) }; } finally { bmp.close(); }
}
export function shotFrom(src: CanvasImageSource, w: number, h: number): Shot {
  if (!w || !h) throw new Error('The camera has no picture yet. Wait a second and try again.');
  const k = Math.min(1, MAX / Math.max(w, h)), c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(src, 0, 0, c.width, c.height);
  const sq = document.createElement('canvas'), f = SEND / Math.max(c.width, c.height);
  sq.width = sq.height = SEND;
  const q = sq.getContext('2d')!;
  q.fillStyle = '#808080'; q.fillRect(0, 0, SEND, SEND);
  q.drawImage(c, 0, 0, c.width * f, c.height * f);
  const send = sq.toDataURL('image/jpeg', 0.88);
  return { url: c.toDataURL('image/jpeg', 0.85), base64: send.slice(send.indexOf(',') + 1), width: c.width, height: c.height, warning: quality(g.getImageData(0, 0, c.width, c.height)) };
}

/** Too dark, washed out or blurred? (mean brightness, variance of the Laplacian) */
export function quality({ data, width, height }: { data: Uint8ClampedArray; width: number; height: number }): string | null {
  const step = Math.max(1, Math.round(Math.max(width, height) / 640)), W = Math.floor(width / step), H = Math.floor(height / step), y = new Float32Array(W * H);
  let sum = 0;
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const p = (j * step * width + i * step) * 4;
    y[j * W + i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    sum += y[j * W + i];
  }
  const mean = sum / (W * H);
  if (mean < 40) return 'This photo is very dark. Turn on the lights and retake it.';
  if (mean > 235) return 'This photo is washed out. Avoid shooting straight at a bright window.';
  let s = 0, s2 = 0, n = 0;
  for (let j = 1; j < H - 1; j++) for (let i = 1; i < W - 1; i++) {
    const q = j * W + i, l = 4 * y[q] - y[q - 1] - y[q + 1] - y[q - W] - y[q + W];
    s += l; s2 += l * l; n++;
  }
  return s2 / n - (s / n) ** 2 < 25 ? 'This photo looks blurred. Hold still and retake it if you can.' : null;
}
