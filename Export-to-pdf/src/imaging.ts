import type { Settings } from './shared';

export interface Encoded { bytes: Uint8Array; mime: 'image/jpeg' | 'image/png' }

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
 * - "average": dimezzamenti successivi (media dei pixel, simile al "Sottocampionamento medio")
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

/** Modalità raster: PNG della slide -> JPEG/PNG secondo le impostazioni */
export async function encodeRaster(png: Uint8Array, s: Settings): Promise<Encoded> {
  if (s.compression === 'png' || s.compression === 'none') return { bytes: png, mime: 'image/png' };
  const bmp = await createImageBitmap(new Blob([png as BlobPart]));
  const c = makeCanvas(bmp.width, bmp.height);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff'; // il JPEG non ha alfa
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  return { bytes: await canvasToBytes(c, 'image/jpeg', s.quality), mime: 'image/jpeg' };
}

