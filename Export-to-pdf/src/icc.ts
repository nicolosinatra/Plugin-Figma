// Profili ICC RGB a matrice/curve: lettura (per convertire dai profili del PDF di Figma)
// e generazione dei profili di destinazione (sRGB, Display P3, Adobe RGB 1998).

export type DestProfile = 'srgb' | 'p3' | 'adobergb';

/** Curva di tono: valore codificato 0..1 -> lineare 0..1, con l'inversa */
export interface Curve { fwd: (x: number) => number; inv: (y: number) => number; key: string }

export interface RgbProfile {
  name: string;
  /** matrice RGB lineare -> XYZ (D50), per righe */
  m: number[];
  trc: [Curve, Curve, Curve];
}

// ---------------------------------------------------------------------------
// Algebra 3×3
// ---------------------------------------------------------------------------
export const mat3mul = (a: number[], b: number[]) => {
  const o = new Array(9).fill(0);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) o[r * 3 + c] += a[r * 3 + k] * b[k * 3 + c];
  return o;
};
export function mat3inv(m: number[]) {
  const [a, b, c, d, e, f, g, h, i] = m;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map((v) => v / det);
}

// ---------------------------------------------------------------------------
// Curve
// ---------------------------------------------------------------------------
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Inversa numerica di una curva monotona crescente */
function numericInverse(fwd: (x: number) => number) {
  return (y: number) => {
    if (y <= fwd(0)) return 0;
    if (y >= fwd(1)) return 1;
    let lo = 0, hi = 1;
    for (let k = 0; k < 32; k++) { const mid = (lo + hi) / 2; if (fwd(mid) < y) lo = mid; else hi = mid; }
    return (lo + hi) / 2;
  };
}

const gammaCurve = (g: number): Curve => ({ fwd: (x) => Math.pow(clamp01(x), g), inv: (y) => Math.pow(clamp01(y), 1 / g), key: 'g' + g.toFixed(4) });

/** Curva sRGB (IEC 61966-2-1), usata anche da Display P3 */
export const SRGB_CURVE: Curve = {
  fwd: (x) => (x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)),
  inv: (y) => (y <= 0.0031308 ? y * 12.92 : 1.055 * Math.pow(y, 1 / 2.4) - 0.055),
  key: 'srgb',
};

function paraCurve(type: number, p: number[]): Curve {
  const [g, a = 1, b = 0, c = 0, d = 0, e = 0, f = 0] = p;
  let fwd: (x: number) => number;
  switch (type) {
    case 0: fwd = (x) => Math.pow(x, g); break;
    case 1: fwd = (x) => (x >= -b / a ? Math.pow(a * x + b, g) : 0); break;
    case 2: fwd = (x) => (x >= -b / a ? Math.pow(a * x + b, g) + c : c); break;
    case 3: fwd = (x) => (x >= d ? Math.pow(a * x + b, g) : c * x); break;
    default: fwd = (x) => (x >= d ? Math.pow(a * x + b, g) + e : c * x + f); break;
  }
  const f0 = (x: number) => clamp01(fwd(clamp01(x)));
  // le varianti parametriche dello sRGB vengono riconosciute: inversa esatta e confronto rapido
  if (type === 3 && Math.abs(g - 2.4) < 1e-3 && Math.abs(a - 1 / 1.055) < 1e-3 && Math.abs(c - 1 / 12.92) < 1e-3 && Math.abs(d - 0.04045) < 2e-3) return SRGB_CURVE;
  if (type === 0) return gammaCurve(g);
  return { fwd: f0, inv: numericInverse(f0), key: `p${type}:${p.map((v) => v.toFixed(4)).join(',')}` };
}

function tableCurve(t: number[]): Curve {
  const n = t.length - 1;
  const fwd = (x: number) => {
    const p = clamp01(x) * n;
    const i = Math.min(n - 1, Math.floor(p));
    return t[i] + (t[i + 1] - t[i]) * (p - i);
  };
  // le tabelle sRGB (es. 1024 punti del profilo HP) diventano la curva esatta
  if ([0.1, 0.3, 0.5, 0.8].every((x) => Math.abs(fwd(x) - SRGB_CURVE.fwd(x)) < 2e-4)) return SRGB_CURVE;
  return { fwd, inv: numericInverse(fwd), key: 't' + t.length + ':' + [0.1, 0.25, 0.5, 0.75].map((x) => fwd(x).toFixed(5)).join(',') };
}

// ---------------------------------------------------------------------------
// Lettura
// ---------------------------------------------------------------------------
/** Profilo RGB a matrice/curve, oppure null (profili a LUT, CMYK, grigio…) */
export function parseIcc(b: Uint8Array): RgbProfile | null {
  if (b.length < 132) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const sig = (o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  if (sig(16) !== 'RGB ' || sig(20) !== 'XYZ ') return null;
  const tags = new Map<string, number>();
  const count = dv.getUint32(128);
  for (let i = 0; i < count && 132 + i * 12 + 12 <= b.length; i++) tags.set(sig(132 + i * 12), dv.getUint32(136 + i * 12));
  const s15 = (o: number) => dv.getInt32(o) / 65536;
  const xyz = (t: string) => {
    const o = tags.get(t);
    return o !== undefined && o + 20 <= b.length && sig(o) === 'XYZ ' ? [s15(o + 8), s15(o + 12), s15(o + 16)] : null;
  };
  const curve = (t: string): Curve | null => {
    const o = tags.get(t);
    if (o === undefined || o + 12 > b.length) return null;
    if (sig(o) === 'curv') {
      const n = dv.getUint32(o + 8);
      if (n === 0) return gammaCurve(1);
      if (n === 1) return gammaCurve(dv.getUint16(o + 12) / 256);
      if (o + 12 + n * 2 > b.length) return null;
      const tab: number[] = [];
      for (let i = 0; i < n; i++) tab.push(dv.getUint16(o + 12 + i * 2) / 65535);
      return tableCurve(tab);
    }
    if (sig(o) === 'para') {
      const type = dv.getUint16(o + 8);
      const np = [1, 3, 4, 5, 7][type];
      if (np === undefined) return null;
      const p: number[] = [];
      for (let i = 0; i < np; i++) p.push(s15(o + 12 + i * 4));
      return paraCurve(type, p);
    }
    return null;
  };
  const r = xyz('rXYZ'), g = xyz('gXYZ'), bl = xyz('bXYZ');
  const rt = curve('rTRC'), gt = curve('gTRC'), bt = curve('bTRC');
  if (!r || !g || !bl || !rt || !gt || !bt) return null;
  let name = 'RGB';
  const d = tags.get('desc');
  if (d !== undefined && d + 12 < b.length) {
    if (sig(d) === 'desc') name = String.fromCharCode(...b.subarray(d + 12, d + 12 + Math.max(0, dv.getUint32(d + 8) - 1)));
    else if (sig(d) === 'mluc' && d + 28 <= b.length) {
      const len = dv.getUint32(d + 20), off = dv.getUint32(d + 24);
      let s = '';
      for (let i = 0; i + 1 < len && d + off + i + 1 < b.length; i += 2) s += String.fromCharCode(dv.getUint16(d + off + i));
      name = s;
    }
  }
  return { name, m: [r[0], g[0], bl[0], r[1], g[1], bl[1], r[2], g[2], bl[2]], trc: [rt, gt, bt] };
}

// ---------------------------------------------------------------------------
// Profili di destinazione
// ---------------------------------------------------------------------------
const D50 = [0.9642, 1, 0.8249];
const BRADFORD = [0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296];

/** Matrice RGB->XYZ(D50) da primari e bianco D65, adattata con Bradford come nei profili ICC */
function matrixFromPrimaries(p: [number, number][], white: [number, number]) {
  const toXYZ = ([x, y]: [number, number]) => [x / y, 1, (1 - x - y) / y];
  const [R, G, B] = p.map(toXYZ);
  const W = toXYZ(white);
  const P = [R[0], G[0], B[0], R[1], G[1], B[1], R[2], G[2], B[2]];
  const S = mat3mul(mat3inv(P), [W[0], 0, 0, W[1], 0, 0, W[2], 0, 0]);
  const M = P.map((v, i) => v * S[(i % 3) * 3]);
  const ws = mat3mul(BRADFORD, [W[0], 0, 0, W[1], 0, 0, W[2], 0, 0]);
  const wd = mat3mul(BRADFORD, [D50[0], 0, 0, D50[1], 0, 0, D50[2], 0, 0]);
  const scale = [wd[0] / ws[0], 0, 0, 0, wd[3] / ws[3], 0, 0, 0, wd[6] / ws[6]];
  const adapt = mat3mul(mat3inv(BRADFORD), mat3mul(scale, BRADFORD));
  return mat3mul(adapt, M);
}

const D65: [number, number] = [0.3127, 0.329];
export const DEST: Record<DestProfile, { label: string; desc: string; primaries: [number, number][]; curve: Curve; gammaU8?: number }> = {
  srgb: { label: 'sRGB IEC61966-2.1', desc: 'sRGB IEC61966-2.1', primaries: [[0.64, 0.33], [0.3, 0.6], [0.15, 0.06]], curve: SRGB_CURVE },
  p3: { label: 'Display P3', desc: 'Display P3', primaries: [[0.68, 0.32], [0.265, 0.69], [0.15, 0.06]], curve: SRGB_CURVE },
  adobergb: { label: 'Adobe RGB (1998)', desc: 'Adobe RGB (1998)', primaries: [[0.64, 0.33], [0.21, 0.71], [0.15, 0.06]], curve: gammaCurve(563 / 256), gammaU8: 563 },
};

export function destProfile(id: DestProfile): RgbProfile {
  const d = DEST[id];
  return { name: d.desc, m: matrixFromPrimaries(d.primaries, D65), trc: [d.curve, d.curve, d.curve] };
}

/** Profilo ICC v2.1 di classe monitor, matrice + curve (come quelli di InDesign/Photoshop) */
export function buildIcc(id: DestProfile): Uint8Array {
  const d = DEST[id];
  const m = matrixFromPrimaries(d.primaries, D65);
  const enc = new TextEncoder();
  const tags: [string, Uint8Array][] = [];
  const s15 = (v: number) => Math.round(v * 65536);
  const xyzTag = (x: number, y: number, z: number) => {
    const b = new Uint8Array(20); const dv = new DataView(b.buffer);
    b.set(enc.encode('XYZ '), 0); dv.setInt32(8, s15(x)); dv.setInt32(12, s15(y)); dv.setInt32(16, s15(z));
    return b;
  };
  const desc = (() => {
    const a = enc.encode(d.desc);
    const b = new Uint8Array(12 + a.length + 1 + 4 + 4 + 2 + 1 + 67); const dv = new DataView(b.buffer);
    b.set(enc.encode('desc'), 0); dv.setUint32(8, a.length + 1); b.set(a, 12);
    return b;
  })();
  const text = (s: string) => { const a = enc.encode(s); const b = new Uint8Array(8 + a.length + 1); b.set(enc.encode('text'), 0); b.set(a, 8); return b; };
  const curv = (() => {
    if (d.gammaU8) { const b = new Uint8Array(14); const dv = new DataView(b.buffer); b.set(enc.encode('curv'), 0); dv.setUint32(8, 1); dv.setUint16(12, d.gammaU8); return b; }
    const n = 1024; const b = new Uint8Array(12 + n * 2); const dv = new DataView(b.buffer);
    b.set(enc.encode('curv'), 0); dv.setUint32(8, n);
    for (let i = 0; i < n; i++) dv.setUint16(12 + i * 2, Math.round(d.curve.fwd(i / (n - 1)) * 65535));
    return b;
  })();
  tags.push(['desc', desc], ['cprt', text('No copyright, use freely')], ['wtpt', xyzTag(D50[0], D50[1], D50[2])],
    ['rXYZ', xyzTag(m[0], m[3], m[6])], ['gXYZ', xyzTag(m[1], m[4], m[7])], ['bXYZ', xyzTag(m[2], m[5], m[8])], ['rTRC', curv]);
  const table = [...tags.map(([s]) => s), 'gTRC', 'bTRC'];
  const pad4 = (n: number) => (n + 3) & ~3;
  let off = 128 + 4 + table.length * 12;
  const offsets: number[] = [];
  for (const [, data] of tags) { offsets.push(off); off = pad4(off + data.length); }
  const out = new Uint8Array(off);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, off);
  dv.setUint32(8, 0x02100000);
  out.set(enc.encode('mntrRGB XYZ '), 12);
  dv.setUint16(24, 2026); dv.setUint16(26, 1); dv.setUint16(28, 1);
  out.set(enc.encode('acsp'), 36);
  dv.setInt32(68, s15(D50[0])); dv.setInt32(72, s15(D50[1])); dv.setInt32(76, s15(D50[2]));
  dv.setUint32(128, table.length);
  const trcIdx = tags.findIndex(([s]) => s === 'rTRC');
  table.forEach((s, i) => {
    const k = i < tags.length ? i : trcIdx;
    out.set(enc.encode(s), 132 + i * 12);
    dv.setUint32(136 + i * 12, offsets[k]);
    dv.setUint32(140 + i * 12, tags[k][1].length);
  });
  tags.forEach(([, data], i) => out.set(data, offsets[i]));
  return out;
}

// ---------------------------------------------------------------------------
// Conversione (intento colorimetrico relativo, con taglio ai bordi del gamut)
// ---------------------------------------------------------------------------
export interface Converter {
  identity: boolean;
  rgb: (r: number, g: number, b: number) => [number, number, number];
  /** converte in place pixel RGB(A) a 8 bit */
  pixels: (d: Uint8Array | Uint8ClampedArray, stride: 3 | 4) => void;
}

export function sameProfile(a: RgbProfile, b: RgbProfile) {
  return a.m.every((v, i) => Math.abs(v - b.m[i]) < 2e-4) && a.trc.every((c, i) => c.key === b.trc[i].key);
}

export function makeConverter(src: RgbProfile, dst: RgbProfile): Converter {
  if (sameProfile(src, dst)) {
    return { identity: true, rgb: (r, g, b) => [r, g, b], pixels: () => undefined };
  }
  const M = mat3mul(mat3inv(dst.m), src.m);
  const rgb = (r: number, g: number, b: number): [number, number, number] => {
    const lr = src.trc[0].fwd(clamp01(r)), lg = src.trc[1].fwd(clamp01(g)), lb = src.trc[2].fwd(clamp01(b));
    return [
      clamp01(dst.trc[0].inv(clamp01(M[0] * lr + M[1] * lg + M[2] * lb))),
      clamp01(dst.trc[1].inv(clamp01(M[3] * lr + M[4] * lg + M[5] * lb))),
      clamp01(dst.trc[2].inv(clamp01(M[6] * lr + M[7] * lg + M[8] * lb))),
    ];
  };
  let lut: { lin: Float32Array[]; out: Uint8Array[] } | null = null;
  const N = 4096; // inversa campionata su √y: precisa anche vicino al nero
  const pixels = (d: Uint8Array | Uint8ClampedArray, stride: 3 | 4) => {
    if (!lut) {
      const lin = [0, 1, 2].map((c) => Float32Array.from({ length: 256 }, (_, i) => src.trc[c].fwd(i / 255)));
      const out = [0, 1, 2].map((c) => Uint8Array.from({ length: N }, (_, i) => Math.round(dst.trc[c].inv((i / (N - 1)) ** 2) * 255)));
      lut = { lin, out };
    }
    const { lin, out } = lut;
    const enc = (o: Uint8Array, y: number) => o[Math.round(Math.sqrt(y < 0 ? 0 : y > 1 ? 1 : y) * (N - 1))];
    for (let i = 0; i + 2 < d.length; i += stride) {
      const lr = lin[0][d[i]], lg = lin[1][d[i + 1]], lb = lin[2][d[i + 2]];
      d[i] = enc(out[0], M[0] * lr + M[1] * lg + M[2] * lb);
      d[i + 1] = enc(out[1], M[3] * lr + M[4] * lg + M[5] * lb);
      d[i + 2] = enc(out[2], M[6] * lr + M[7] * lg + M[8] * lb);
    }
  };
  return { identity: false, rgb, pixels };
}
