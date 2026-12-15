import type { Settings } from './shared';
import type { Media } from './pptx';

export function makeCanvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

export function canvasToBytes(c: HTMLCanvasElement, mime: string, quality?: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) =>
    c.toBlob(async (b) => {
      if (!b) return reject(new Error('toBlob non riuscito'));
      resolve(new Uint8Array(await b.arrayBuffer()));
    }, mime, quality),
  );
}

/**
 * Ridimensiona.
 * - "bicubic": un solo passaggio con interpolazione di alta qualità del browser
 * - "average": dimezzamenti successivi (media dei pixel)
 */
export function resample(src: CanvasImageSource, sw: number, sh: number, tw: number, th: number, method: Settings['downsample']) {
  let cur: CanvasImageSource = src;
  let cw = sw;
  let ch = sh;
  if (method === 'average') {
    while (cw / 2 >= tw && ch / 2 >= th) {
      const nw = Math.max(1, Math.floor(cw / 2));
      const nh = Math.max(1, Math.floor(ch / 2));
      const c = makeCanvas(nw, nh);
      const ctx = c.getContext('2d')!;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'medium';
      ctx.drawImage(cur, 0, 0, cw, ch, 0, 0, nw, nh);
      cur = c;
      cw = nw;
      ch = nh;
    }
  }
  const out = makeCanvas(tw, th);
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(cur, 0, 0, cw, ch, 0, 0, tw, th);
  return out;
}

/** Formato dai primi byte: PowerPoint e Keynote leggono PNG, JPEG e GIF */
export function sniff(b: Uint8Array): Media['ext'] | null {
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8) return 'jpeg';
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return 'gif';
  return null;
}

function hasAlpha(c: HTMLCanvasElement) {
  const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
  for (let i = 3; i < d.length; i += 4) if (d[i] < 255) return true;
  return false;
}

/** Ritaglia una porzione (in frazioni) dell'immagine, senza perdita */
async function cropImage(bytes: Uint8Array, c: { x: number; y: number; w: number; h: number }): Promise<Uint8Array> {
  const bmp = await createImageBitmap(new Blob([bytes as BlobPart]));
  const x = Math.round(c.x * bmp.width), y = Math.round(c.y * bmp.height);
  const w = Math.max(1, Math.min(bmp.width - x, Math.round(c.w * bmp.width)));
  const h = Math.max(1, Math.min(bmp.height - y, Math.round(c.h * bmp.height)));
  const cv = makeCanvas(w, h);
  cv.getContext('2d')!.drawImage(bmp, x, y, w, h, 0, 0, w, h);
  bmp.close();
  return canvasToBytes(cv, 'image/png');
}

export interface EncodeReport { downsampled: boolean; recompressed: boolean; before: number; after: number }

/**
 * Sottocampiona l'immagine se supera la soglia di ppi alla dimensione in cui compare nella slide,
 * poi la comprime: JPEG se opaca, PNG se trasparente (oppure sempre PNG, o nessuna ricompressione).
 */
export async function encodeImage(bytes: Uint8Array, displayPt: number, s: Settings, crop?: { x: number; y: number; w: number; h: number }): Promise<Media & EncodeReport> {
  if (crop) bytes = await cropImage(bytes, crop);
  const fmt = sniff(bytes);
  const before = bytes.length;
  const keep = fmt ? { bytes, ext: fmt, downsampled: false, recompressed: false, before, after: before } : null;
  if (fmt === 'gif') return keep!; // le GIF possono essere animate: restano come sono

  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(new Blob([bytes as BlobPart]));
  } catch {
    if (keep) return keep;
    throw new Error('immagine non leggibile');
  }
  const inches = Math.max(displayPt, 1) / 72;
  const ppi = bmp.width / inches;
  let tw = bmp.width, th = bmp.height;
  const down = s.downsample !== 'none' && ppi > s.thresholdPpi;
  if (down) {
    const k = s.targetPpi / ppi;
    tw = Math.max(1, Math.round(bmp.width * k));
    th = Math.max(1, Math.round(bmp.height * k));
  }
  if (!down && keep && s.compression === 'none') { bmp.close(); return keep; }

  const c = down ? resample(bmp, bmp.width, bmp.height, tw, th, s.downsample) : (() => {
    const cv = makeCanvas(tw, th);
    cv.getContext('2d')!.drawImage(bmp, 0, 0);
    return cv;
  })();
  bmp.close();

  let out: Media;
  if (s.compression === 'auto' && !hasAlpha(c)) out = { bytes: await canvasToBytes(c, 'image/jpeg', s.quality), ext: 'jpeg' };
  else if (s.compression === 'none' && fmt === 'jpeg') out = { bytes: await canvasToBytes(c, 'image/jpeg', 0.95), ext: 'jpeg' };
  else out = { bytes: await canvasToBytes(c, 'image/png'), ext: 'png' };

  // se non è stata ridotta e la ricompressione non fa risparmiare, resta l'originale
  if (!down && keep && out.bytes.length >= bytes.length) return keep;
  return { ...out, downsampled: down, recompressed: true, before, after: out.bytes.length };
}
