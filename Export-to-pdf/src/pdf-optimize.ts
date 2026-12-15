import {
  decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFObject, PDFRawStream, PDFRef, PDFStream,
} from 'pdf-lib';
import type { Settings } from './shared';
import { canvasToBytes, makeCanvas, resample } from './imaging';

const N = (s: string) => PDFName.of(s);

export interface OptimizeReport {
  images: number;
  downsampled: number;
  recompressed: number;
  masksRemoved: number;
  deduped: number;
  before: number; // byte delle immagini prima
  after: number; // byte delle immagini dopo
}

export const emptyReport = (): OptimizeReport => ({ images: 0, downsampled: 0, recompressed: 0, masksRemoved: 0, deduped: 0, before: 0, after: 0 });

// ---------------------------------------------------------------------------
// Utilità
// ---------------------------------------------------------------------------
async function pipe(data: Uint8Array, t: CompressionStream | DecompressionStream) {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(t);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
export const inflate = (d: Uint8Array) => pipe(d, new DecompressionStream('deflate'));
export const deflate = (d: Uint8Array) => pipe(d, new CompressionStream('deflate'));

export function lookup(doc: PDFDocument, o: PDFObject | undefined): PDFObject | undefined {
  return o instanceof PDFRef ? doc.context.lookup(o) : o;
}

export const num = (doc: PDFDocument, o: PDFObject | undefined) => {
  const v = lookup(doc, o);
  return v instanceof PDFNumber ? v.asNumber() : undefined;
};

/** Nome del filtro, se ce n'è uno solo (Figma scrive [ /DCTDecode ] come array) */
export function singleFilter(doc: PDFDocument, d: PDFDict): string | null | undefined {
  const f = lookup(doc, d.get(N('Filter')));
  if (!f) return null;
  if (f instanceof PDFName) return f.decodeText();
  if (f instanceof PDFArray && f.size() === 1) {
    const x = lookup(doc, f.get(0));
    if (x instanceof PDFName) return x.decodeText();
  }
  return undefined; // catena di filtri: non gestita
}

/** Numero di componenti colore (1 o 3), null se non supportato (CMYK, Indexed, Lab…) */
function components(doc: PDFDocument, cs: PDFObject | undefined): 1 | 3 | null {
  cs = lookup(doc, cs);
  if (cs instanceof PDFName) {
    if (cs === N('DeviceRGB') || cs === N('CalRGB')) return 3;
    if (cs === N('DeviceGray') || cs === N('CalGray')) return 1;
    return null;
  }
  if (cs instanceof PDFArray && lookup(doc, cs.get(0)) === N('ICCBased')) {
    const icc = lookup(doc, cs.get(1));
    const n = icc instanceof PDFStream ? num(doc, icc.dict.get(N('N'))) : undefined;
    return n === 3 ? 3 : n === 1 ? 1 : null;
  }
  return null;
}

function unpredictPng(data: Uint8Array, colors: number, columns: number): Uint8Array {
  const bpp = colors;
  const rowLen = colors * columns;
  const rows = Math.floor(data.length / (rowLen + 1));
  const out = new Uint8Array(rows * rowLen);
  let prev = new Uint8Array(rowLen);
  for (let r = 0; r < rows; r++) {
    const type = data[r * (rowLen + 1)];
    const line = data.subarray(r * (rowLen + 1) + 1, (r + 1) * (rowLen + 1));
    const cur = out.subarray(r * rowLen, (r + 1) * rowLen);
    for (let i = 0; i < rowLen; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v = line[i];
      if (type === 1) v += a;
      else if (type === 2) v += b;
      else if (type === 3) v += (a + b) >> 1;
      else if (type === 4) {
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[i] = v & 0xff;
    }
    prev = cur;
  }
  return out;
}

/** Decodifica i pixel di un'immagine Flate 8 bit (1 o 3 componenti) */
export async function decodeFlatePixels(doc: PDFDocument, s: PDFRawStream, comps: number, w: number): Promise<Uint8Array | null> {
  let raw: Uint8Array = await inflate(s.contents);
  const parms = lookup(doc, s.dict.get(N('DecodeParms')));
  const p = parms instanceof PDFArray ? lookup(doc, parms.get(0)) : parms;
  if (p instanceof PDFDict) {
    const pred = num(doc, p.get(N('Predictor'))) ?? 1;
    if (pred >= 10) raw = unpredictPng(raw, comps, w);
    else if (pred !== 1) return null;
  }
  return raw;
}

function pixelsToCanvas(px: Uint8Array, w: number, h: number, comps: number) {
  const c = makeCanvas(w, h);
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(w, h);
  const d = img.data;
  for (let i = 0, j = 0; i < w * h; i++, j += 4) {
    if (comps === 3) {
      d[j] = px[i * 3]; d[j + 1] = px[i * 3 + 1]; d[j + 2] = px[i * 3 + 2];
    } else d[j] = d[j + 1] = d[j + 2] = px[i];
    d[j + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

function canvasToPixels(c: HTMLCanvasElement, comps: number) {
  const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
  const n = c.width * c.height;
  const out = new Uint8Array(n * comps);
  for (let i = 0; i < n; i++) {
    if (comps === 3) {
      out[i * 3] = d[i * 4]; out[i * 3 + 1] = d[i * 4 + 1]; out[i * 3 + 2] = d[i * 4 + 2];
    } else out[i] = d[i * 4];
  }
  return out;
}

const refKey = (r: PDFRef) => `${r.objectNumber} ${r.generationNumber}`;

// ---------------------------------------------------------------------------
// Misura delle immagini: interpreta i content stream per sapere a che
// dimensione (in punti) viene disegnata ogni immagine → ppi effettivi
// ---------------------------------------------------------------------------
type Mat = [number, number, number, number, number, number];
const mul = (m: Mat, c: Mat): Mat => [
  m[0] * c[0] + m[1] * c[2], m[0] * c[1] + m[1] * c[3],
  m[2] * c[0] + m[3] * c[2], m[2] * c[1] + m[3] * c[3],
  m[4] * c[0] + m[5] * c[2] + c[4], m[4] * c[1] + m[5] * c[3] + c[5],
];

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set('()<>[]{}/%'.split('').map((c) => c.charCodeAt(0)));

/** Tokenizzatore minimale dei content stream: chiama onOp(operatore, operandi) */
export function scanContent(b: Uint8Array, onOp: (op: string, args: (number | string)[]) => void) {
  const args: (number | string)[] = [];
  let i = 0;
  const n = b.length;
  const readRegular = () => {
    const s = i;
    while (i < n && !WS.has(b[i]) && !DELIM.has(b[i])) i++;
    return String.fromCharCode(...b.subarray(s, i));
  };
  const skipString = () => { // i punta a '('
    let depth = 0;
    for (; i < n; i++) {
      if (b[i] === 92) { i++; continue; }
      if (b[i] === 40) depth++;
      else if (b[i] === 41 && --depth === 0) { i++; return; }
    }
  };
  while (i < n) {
    const ch = b[i];
    if (WS.has(ch)) { i++; continue; }
    if (ch === 37) { while (i < n && b[i] !== 10 && b[i] !== 13) i++; continue; } // %
    if (ch === 40) { skipString(); args.push(''); continue; } // ( stringa )
    if (ch === 60) { // < hex > oppure << dict >>
      if (b[i + 1] === 60) {
        let depth = 0;
        while (i < n) {
          if (b[i] === 60 && b[i + 1] === 60) { depth++; i += 2; }
          else if (b[i] === 62 && b[i + 1] === 62) { depth--; i += 2; if (depth === 0) break; }
          else if (b[i] === 40) skipString();
          else i++;
        }
      } else {
        while (i < n && b[i] !== 62) i++;
        i++;
      }
      args.push('');
      continue;
    }
    if (ch === 91 || ch === 93 || ch === 123 || ch === 125) { i++; continue; } // [ ] { }
    if (ch === 47) { i++; args.push('/' + readRegular()); continue; } // /Nome
    const tok = readRegular();
    if (!tok) { i++; continue; }
    if (/^[+\-.\d]/.test(tok)) {
      const v = Number(tok);
      if (!Number.isNaN(v)) { args.push(v); continue; }
    }
    if (tok === 'BI') { // immagine inline: salta fino a EI
      while (i < n && !(WS.has(b[i - 1]) && b[i] === 69 && b[i + 1] === 73 && (i + 2 >= n || WS.has(b[i + 2])))) i++;
      i += 2;
      args.length = 0;
      continue;
    }
    onOp(tok, args.slice());
    args.length = 0;
  }
}

export function streamBytes(s: PDFObject | undefined): Uint8Array | null {
  try {
    if (s instanceof PDFRawStream) return decodePDFRawStream(s).decode();
    if (s instanceof PDFStream) return (s as any).getUnencodedContents?.() ?? s.getContents();
  } catch { /* stream non decodificabile */ }
  return null;
}

/** ref immagine -> dimensione massima di disegno in punti */
export function measureImages(doc: PDFDocument) {
  const usage = new Map<string, { w: number; h: number }>();
  const ctx = doc.context;

  const walk = (data: Uint8Array, res: PDFDict | undefined, base: Mat, depth: number) => {
    if (depth > 12) return;
    const xobjs = res ? lookup(doc, res.get(N('XObject'))) : undefined;
    let ctm = base;
    const stack: Mat[] = [];
    scanContent(data, (op, a) => {
      if (op === 'q') stack.push(ctm);
      else if (op === 'Q') ctm = stack.pop() ?? base;
      else if (op === 'cm' && a.length >= 6 && a.slice(-6).every((x) => typeof x === 'number')) {
        ctm = mul(a.slice(-6) as Mat, ctm);
      } else if (op === 'Do' && xobjs instanceof PDFDict) {
        const name = a[a.length - 1];
        if (typeof name !== 'string' || !name.startsWith('/')) return;
        const ref = xobjs.get(N(name.slice(1)));
        const x = lookup(doc, ref);
        if (!(x instanceof PDFStream)) return;
        const sub = x.dict.get(N('Subtype'));
        if (sub === N('Image') && ref instanceof PDFRef) {
          const w = Math.hypot(ctm[0], ctm[1]);
          const h = Math.hypot(ctm[2], ctm[3]);
          const u = usage.get(refKey(ref)) ?? { w: 0, h: 0 };
          usage.set(refKey(ref), { w: Math.max(u.w, w), h: Math.max(u.h, h) });
        } else if (sub === N('Form')) {
          const m = lookup(doc, x.dict.get(N('Matrix')));
          const fm: Mat = m instanceof PDFArray && m.size() === 6
            ? (m.asArray().map((v) => num(doc, v) ?? 0) as Mat) : [1, 0, 0, 1, 0, 0];
          const fres = lookup(doc, x.dict.get(N('Resources')));
          const bytes = streamBytes(x);
          if (bytes) walk(bytes, fres instanceof PDFDict ? fres : res, mul(fm, ctm), depth + 1);
        }
      }
    });
  };

  for (const page of doc.getPages()) {
    const contents = page.node.Contents();
    const parts: PDFObject[] = contents instanceof PDFArray
      ? contents.asArray().map((r) => (r instanceof PDFRef ? ctx.lookup(r)! : r))
      : contents ? [contents] : [];
    const chunks = parts.map(streamBytes).filter(Boolean) as Uint8Array[];
    const all = new Uint8Array(chunks.reduce((s, c) => s + c.length + 1, 0));
    let o = 0;
    for (const c of chunks) { all.set(c, o); o += c.length; all[o++] = 10; }
    walk(all, page.node.Resources(), [1, 0, 0, 1, 0, 0], 0);
  }
  return usage;
}

// ---------------------------------------------------------------------------
// Deduplica
// ---------------------------------------------------------------------------
function hashBytes(b: Uint8Array) {
  let h = 0x811c9dc5;
  const step = b.length > 1 << 20 ? 7 : 1; // campionamento sulle immagini grandi, poi confronto completo
  for (let i = 0; i < b.length; i += step) { h ^= b[i]; h = Math.imul(h, 0x01000193); }
  return `${b.length}:${(h >>> 0).toString(16)}`;
}

function sameBytes(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Ogni slide esportata da Figma ha la propria copia delle immagini: le rendiamo condivise */
function dedupeImages(doc: PDFDocument, report: OptimizeReport) {
  const ctx = doc.context;
  const seen = new Map<string, { ref: PDFRef; obj: PDFRawStream }[]>();
  const replace = new Map<string, PDFRef>();
  const all = ctx.enumerateIndirectObjects()
    .filter(([, o]) => o instanceof PDFRawStream && o.dict.get(N('Subtype')) === N('Image')) as [PDFRef, PDFRawStream][];

  // prima le immagini senza SMask (incluse le maschere stesse), poi quelle con SMask già riscritta
  for (const withSMask of [false, true]) {
    for (const [ref, obj] of all) {
      if (!!obj.dict.get(N('SMask')) !== withSMask) continue;
      const sm = obj.dict.get(N('SMask'));
      if (sm instanceof PDFRef && replace.has(refKey(sm))) obj.dict.set(N('SMask'), replace.get(refKey(sm))!);
      const dictStr = obj.dict.toString();
      const key = hashBytes(obj.contents) + '|' + dictStr;
      const bucket = seen.get(key) ?? [];
      const match = bucket.find((b) => sameBytes(b.obj.contents, obj.contents) && b.obj.dict.toString() === dictStr);
      if (match) {
        replace.set(refKey(ref), match.ref);
        if (withSMask) report.deduped++;
      } else {
        bucket.push({ ref, obj });
        seen.set(key, bucket);
      }
    }
  }
  if (!replace.size) return;

  const visit = (o: PDFObject | undefined) => {
    if (o instanceof PDFDict) {
      for (const [k, v] of o.entries()) {
        if (v instanceof PDFRef && replace.has(refKey(v))) o.set(k, replace.get(refKey(v))!);
        else visit(v);
      }
    } else if (o instanceof PDFArray) {
      for (let i = 0; i < o.size(); i++) {
        const v = o.get(i);
        if (v instanceof PDFRef && replace.has(refKey(v))) o.set(i, replace.get(refKey(v))!);
        else visit(v);
      }
    }
  };
  for (const [, obj] of ctx.enumerateIndirectObjects()) visit(obj instanceof PDFStream ? obj.dict : obj);
  for (const k of replace.keys()) {
    const [a, g] = k.split(' ');
    ctx.delete(PDFRef.of(+a, +g));
  }
}

// ---------------------------------------------------------------------------
// Ottimizzazione principale
// ---------------------------------------------------------------------------
export async function optimizePdf(
  doc: PDFDocument,
  s: Settings,
  report: OptimizeReport,
  onProgress: (done: number, total: number) => void,
) {
  const ctx = doc.context;
  if (s.dedupe) dedupeImages(doc, report);
  const usage = measureImages(doc);

  const images = ctx.enumerateIndirectObjects()
    .filter(([, o]) => o instanceof PDFRawStream && o.dict.get(N('Subtype')) === N('Image')) as [PDFRef, PDFRawStream][];
  const maskRefs = new Set<string>();
  for (const [, o] of images) {
    const sm = o.dict.get(N('SMask'));
    if (sm instanceof PDFRef) maskRefs.add(refKey(sm));
  }
  const targets = images.filter(([r]) => !maskRefs.has(refKey(r)));
  const maskState = new Map<string, 'opaque' | 'keep'>();
  const resizedMasks = new Set<string>();

  for (let idx = 0; idx < targets.length; idx++) {
    onProgress(idx, targets.length);
    const [ref, obj] = targets[idx];
    const d = obj.dict;
    report.images++;
    const before = obj.contents.length;
    const keep = () => { report.before += before; report.after += before; };

    // 1) maschere di trasparenza completamente opache (Figma ne aggiunge una a ogni immagine): via
    const smRef = d.get(N('SMask'));
    let smObj = smRef instanceof PDFRef ? ctx.lookup(smRef) : undefined;
    if (smRef instanceof PDFRef && smObj instanceof PDFRawStream) {
      let st = maskState.get(refKey(smRef));
      if (!st) {
        st = 'keep';
        const mw = num(doc, smObj.dict.get(N('Width'))) ?? 0;
        if (singleFilter(doc, smObj.dict) === 'FlateDecode' && num(doc, smObj.dict.get(N('BitsPerComponent'))) === 8
          && !smObj.dict.get(N('Decode')) && !smObj.dict.get(N('Matte'))) {
          try {
            const px = await decodeFlatePixels(doc, smObj, 1, mw);
            if (px && px.every((v) => v === 255)) st = 'opaque';
          } catch { /* lasciamo la maschera */ }
        }
        maskState.set(refKey(smRef), st);
      }
      if (st === 'opaque') {
        d.delete(N('SMask'));
        smObj = undefined;
      }
    }

    // 2) sottocampionamento e ricompressione dell'immagine
    const filter = singleFilter(doc, d);
    const w = num(doc, d.get(N('Width'))) ?? 0;
    const h = num(doc, d.get(N('Height'))) ?? 0;
    const comps = components(doc, d.get(N('ColorSpace')));
    const supported = (filter === 'DCTDecode' || filter === 'FlateDecode')
      && num(doc, d.get(N('BitsPerComponent'))) === 8 && comps && w > 0 && h > 0
      && !d.get(N('ImageMask')) && !d.get(N('Decode')) && !d.get(N('Mask'));
    if (!supported) { keep(); continue; }

    const u = usage.get(refKey(ref));
    let ratio = 1;
    if (u && s.downsample !== 'none' && u.w > 0 && u.h > 0) {
      const effPpi = Math.min(w / (u.w / 72), h / (u.h / 72));
      if (effPpi > s.thresholdPpi) ratio = s.targetPpi / effPpi;
    }
    const tw = Math.max(1, Math.round(w * ratio));
    const th = Math.max(1, Math.round(h * ratio));
    const resized = tw < w && th < h;

    // con "Nessuna ricompressione" si toccano solo le immagini da sottocampionare
    if (!resized && s.compression === 'none') { keep(); continue; }

    try {
      let src: CanvasImageSource;
      if (filter === 'DCTDecode') {
        // niente conversione colore: i valori restano quelli originali e il profilo ICC del PDF resta valido
        src = await createImageBitmap(new Blob([obj.contents as BlobPart], { type: 'image/jpeg' }), { colorSpaceConversion: 'none' });
      } else {
        const px = await decodeFlatePixels(doc, obj, comps!, w);
        if (!px || px.length < w * h * comps!) throw new Error('pixel insufficienti');
        src = pixelsToCanvas(px, w, h, comps!);
      }
      let canvas: HTMLCanvasElement;
      if (resized) canvas = resample(src, w, h, tw, th, s.downsample);
      else {
        canvas = makeCanvas(w, h);
        canvas.getContext('2d')!.drawImage(src, 0, 0);
      }
      if (src instanceof ImageBitmap) src.close();

      const lossless = s.compression === 'png' || (s.compression === 'none' && filter === 'FlateDecode');
      let bytes: Uint8Array;
      const nd: Record<string, any> = { Type: 'XObject', Subtype: 'Image', Width: tw, Height: th, BitsPerComponent: 8 };
      if (lossless) {
        bytes = await deflate(canvasToPixels(canvas, comps!));
        nd.Filter = 'FlateDecode';
        nd.ColorSpace = d.get(N('ColorSpace'));
      } else {
        bytes = await canvasToBytes(canvas, 'image/jpeg', s.compression === 'none' ? 0.95 : s.quality);
        nd.Filter = 'DCTDecode';
        // il JPEG del canvas è sempre a 3 canali
        nd.ColorSpace = comps === 3 ? d.get(N('ColorSpace')) : 'DeviceRGB';
      }
      if (d.get(N('SMask'))) nd.SMask = d.get(N('SMask'));
      if (d.get(N('Interpolate'))) nd.Interpolate = d.get(N('Interpolate'));

      if (!resized && bytes.length >= before * 0.95) { keep(); continue; }

      ctx.assign(ref, ctx.stream(bytes, nd));
      report.before += before;
      report.after += bytes.length;
      if (resized) report.downsampled++;
      else report.recompressed++;

      // la maschera viene sottocampionata alla stessa risoluzione
      if (resized && smRef instanceof PDFRef && smObj instanceof PDFRawStream && !resizedMasks.has(refKey(smRef))) {
        resizedMasks.add(refKey(smRef));
        const mw = num(doc, smObj.dict.get(N('Width'))) ?? 0;
        const mh = num(doc, smObj.dict.get(N('Height'))) ?? 0;
        if (singleFilter(doc, smObj.dict) === 'FlateDecode' && mw > tw && mh > th && !smObj.dict.get(N('Matte'))) {
          const mpx = await decodeFlatePixels(doc, smObj, 1, mw);
          if (mpx && mpx.length >= mw * mh) {
            const mc = resample(pixelsToCanvas(mpx, mw, mh, 1), mw, mh, tw, th, s.downsample);
            ctx.assign(smRef, ctx.stream(await deflate(canvasToPixels(mc, 1)), {
              Type: 'XObject', Subtype: 'Image', Width: tw, Height: th, BitsPerComponent: 8, ColorSpace: 'DeviceGray', Filter: 'FlateDecode',
            }));
          }
        }
      }
    } catch (e) {
      console.warn('Immagine non ottimizzata', refKey(ref), e);
      keep();
    }
  }

  // elimina le maschere opache non più referenziate
  for (const [k, st] of maskState) {
    if (st !== 'opaque') continue;
    const [a, g] = k.split(' ');
    ctx.delete(PDFRef.of(+a, +g));
    report.masksRemoved++;
  }
  onProgress(targets.length, targets.length);
}
