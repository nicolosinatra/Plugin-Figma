/**
 * Font da incorporare nel .pptx (PowerPoint) o da allegare (Keynote, Canva).
 *
 * PowerPoint abbina i font incorporati per nome di famiglia + stile (Normale, Grassetto, Corsivo,
 * Grassetto corsivo), come i vecchi font di Windows. Per ogni stile usato si crea quindi un font
 * statico con il nome che compare nelle caselle di testo (es. famiglia "Inter Medium", stile
 * Normale) e lo si incorpora in formato EOT non compresso, l'unico che PowerPoint legge.
 *
 * Font variable: ogni istanza diventa un font statico con i contorni interpolati
 * (senza hinting, che sarebbe comunque quello dell'istanza predefinita).
 */
import fontkit from '@pdf-lib/fontkit';

export interface LoadedFont {
  key: string;
  family: string;
  style: string;
  /** font fontkit (per le istanze di un variable: con la variazione applicata) */
  font: any;
  /** font di partenza (tabelle originali) */
  base: any;
  variable: boolean;
  weight: number;
  /** contorni da riscrivere: font variable o .woff2 (glifi trasformati) */
  rebuild: boolean;
  isCFF: boolean;
  /** OS/2 fsType: 2 = incorporamento vietato, 4 = solo anteprima e stampa */
  fsType: number;
}

export type Slot = 'regular' | 'bold' | 'italic' | 'boldItalic';
export const SLOT_NAME: Record<Slot, string> = { regular: 'Regular', bold: 'Bold', italic: 'Italic', boldItalic: 'Bold Italic' };

const getName = (f: any, ...keys: string[]) => {
  for (const k of keys) {
    try {
      const v = f.getName?.(k);
      if (v) return String(v);
    } catch { /* ignora */ }
  }
  return null;
};

// ---------------------------------------------------------------------------
// Lettura dei file
// ---------------------------------------------------------------------------
/**
 * fontkit (senza tabella HVAR) ricava le larghezze interpolate dai "phantom point" partendo dalle
 * metriche già interpolate: rileggendo lo stesso glifo la larghezza deriva. Si riparte sempre
 * dalle metriche originali.
 */
let phantomPatched = false;
function patchPhantomPoints(font: any) {
  if (phantomPatched) return;
  const proto = Object.getPrototypeOf(font.getGlyph(0));
  const orig = proto?._getPhantomPoints;
  if (typeof orig !== 'function') return;
  phantomPatched = true;
  proto._getPhantomPoints = function (this: any, glyph: any) {
    if (!this._baseMetrics) {
      const pts = orig.call(this, glyph);
      this._baseMetrics = { ...this._metrics };
      return pts;
    }
    const cur = this._metrics;
    this._metrics = this._baseMetrics;
    try { return orig.call(this, glyph); } finally { this._metrics = cur; }
  };
}

const u16 = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];

/** Legge un file .otf/.ttf/.ttc/.woff/.woff2 (una collezione o un variable danno più stili) */
export function loadFonts(bytes: Uint8Array): LoadedFont[] {
  const parsed: any = fontkit.create(bytes);
  const list: any[] = parsed.fonts ?? [parsed];
  const woff2 = bytes[0] === 0x77 && bytes[1] === 0x4f && bytes[2] === 0x46 && bytes[3] === 0x32; // wOF2
  const out: LoadedFont[] = [];
  for (const f of list) {
    if (!f || typeof f.glyphForCodePoint !== 'function') continue;
    const tables = f.directory?.tables ?? {};
    const isCFF = !!tables['CFF '] || !!tables.CFF2;
    const os2 = rawTable(f, 'OS/2');
    const fsType = os2 && os2.length >= 10 ? u16(os2, 8) : 0;
    const weight = os2 && os2.length >= 6 ? u16(os2, 4) : 400;
    const family = getName(f, 'preferredFamily') || f.familyName || '?';
    const axes = f.fvar?.axis ?? [];
    if (axes.length) {
      if (isCFF) throw new Error('Font variable .otf (CFF2) non supportato: usa la versione .ttf o i file statici');
      if (woff2) throw new Error('Font variable in .woff2 non supportato: usa il file .ttf');
      out.push(...variableInstances(f, family, fsType));
      continue;
    }
    if (isCFF && woff2) throw new Error('Font OpenType/CFF in .woff2: usa il file .otf');
    out.push({
      key: f.postscriptName || `${family}-${f.subfamilyName}`,
      family,
      style: getName(f, 'preferredSubfamily') || f.subfamilyName || 'Regular',
      font: f, base: f, variable: false, weight, rebuild: woff2, isCFF, fsType,
    });
  }
  return out;
}

function variableInstances(f: any, family: string, fsType: number): LoadedFont[] {
  patchPhantomPoints(f);
  const psFamily = String(f.postscriptName || family).split('-')[0].replace(/\s+/g, '');
  const axes: any[] = f.fvar?.axis ?? [];
  const defaults: Record<string, number> = {};
  for (const a of axes) defaults[String(a.axisTag).trim()] = a.defaultValue;
  const out: LoadedFont[] = [];
  const seen = new Set<string>();
  // fontkit.namedVariations si rompe se un nome non ha la versione inglese: si legge fvar
  for (const inst of (f.fvar?.instance ?? []) as any[]) {
    const coords: Record<string, number> = { ...defaults };
    axes.forEach((a, i) => { coords[String(a.axisTag).trim()] = inst.coord[i]; });
    const nm = inst.name && typeof inst.name === 'object' ? inst.name.en ?? Object.values(inst.name)[0] : inst.name;
    const style = typeof nm === 'string' && nm.trim() ? nm.trim()
      : getName(f, 'preferredSubfamily') || f.subfamilyName || 'Regular';
    if (seen.has(style)) continue;
    seen.add(style);
    out.push({
      key: `${psFamily}-${style.replace(/[^A-Za-z0-9]+/g, '')}`,
      family, style, font: f.getVariation(coords), base: f, variable: true,
      weight: Math.round(coords.wght ?? 400), rebuild: true, isCFF: false, fsType,
    });
  }
  if (!out.length) out.push({ key: psFamily, family, style: 'Regular', font: f, base: f, variable: true, weight: 400, rebuild: true, isCFF: false, fsType });
  return out;
}

/** Byte di una tabella così come sono nel file (anche da .woff/.woff2/.ttc) */
function rawTable(f: any, tag: string): Uint8Array | null {
  const e = f.directory?.tables?.[tag];
  if (!e) return null;
  try {
    const s = f._getTableStream(tag);
    if (!s) return null;
    const len = e.length ?? e.origLength;
    return Uint8Array.from(s.buffer.subarray(s.pos, s.pos + len));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Contorni (font variable e .woff2)
// ---------------------------------------------------------------------------
interface Encoded { data: Uint8Array; xMin: number; yMin: number; xMax: number; yMax: number; points: number; contours: number }

/** Glifo TrueType semplice dal contorno (coordinate arrotondate, senza istruzioni) */
function encodeGlyph(commands: { command: string; args: number[] }[]): Encoded | null {
  const pts: { x: number; y: number; on: boolean }[] = [];
  const ends: number[] = [];
  let start = -1;
  const close = () => {
    if (start < 0) return;
    const a = pts[start], b = pts[pts.length - 1];
    if (pts.length - start > 1 && b.on && a.x === b.x && a.y === b.y) pts.pop();
    if (pts.length > start) ends.push(pts.length - 1);
    start = -1;
  };
  const P = (x: number, y: number, on: boolean) => pts.push({ x: Math.round(x), y: Math.round(y), on });
  for (const c of commands) {
    const v = c.args;
    if (c.command === 'moveTo') { close(); start = pts.length; P(v[0], v[1], true); }
    else if (start < 0) continue;
    else if (c.command === 'lineTo') P(v[0], v[1], true);
    else if (c.command === 'quadraticCurveTo') { P(v[0], v[1], false); P(v[2], v[3], true); }
    else if (c.command === 'bezierCurveTo') { // non previsto in TrueType: due quadratiche
      const p0 = pts[pts.length - 1];
      const q = (t: number) => [0, 1].map((k) => {
        const a = k ? p0.y : p0.x, b = v[k], c2 = v[2 + k], d = v[4 + k], u = 1 - t;
        return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c2 + t * t * t * d;
      });
      const m = q(0.5);
      P((p0.x + 3 * v[0]) / 4, (p0.y + 3 * v[1]) / 4, false); P(m[0], m[1], true);
      P((3 * v[2] + v[4]) / 4, (3 * v[3] + v[5]) / 4, false); P(v[4], v[5], true);
    } else if (c.command === 'closePath') close();
  }
  close();
  if (!pts.length) return null;
  let xMin = Infinity, yMin = Infinity, xMax = -Infinity, yMax = -Infinity;
  for (const p of pts) { xMin = Math.min(xMin, p.x); yMin = Math.min(yMin, p.y); xMax = Math.max(xMax, p.x); yMax = Math.max(yMax, p.y); }
  const flags: number[] = [], xs: number[] = [], ys: number[] = [];
  const coord = (d: number, out: number[], short: number, same: number) => {
    if (d === 0) return same;
    if (d >= -255 && d <= 255) { out.push(Math.abs(d)); return short | (d > 0 ? same : 0); }
    out.push((d >> 8) & 0xff, d & 0xff);
    return 0;
  };
  let lx = 0, ly = 0;
  for (const p of pts) {
    let f = p.on ? 1 : 0;
    f |= coord(p.x - lx, xs, 0x02, 0x10);
    f |= coord(p.y - ly, ys, 0x04, 0x20);
    flags.push(f);
    lx = p.x; ly = p.y;
  }
  const size = 10 + ends.length * 2 + 2 + flags.length + xs.length + ys.length;
  const data = new Uint8Array(size + ((4 - (size % 4)) % 4));
  const dv = new DataView(data.buffer);
  let o = 0;
  const i16 = (n: number) => { dv.setInt16(o, n); o += 2; };
  i16(ends.length); i16(xMin); i16(yMin); i16(xMax); i16(yMax);
  for (const e of ends) i16(e);
  i16(0);
  for (const b of [...flags, ...xs, ...ys]) data[o++] = b;
  return { data, xMin, yMin, xMax, yMax, points: pts.length, contours: ends.length };
}

function rebuildOutlines(lf: LoadedFont, tables: Map<string, Uint8Array>) {
  const f = lf.font;
  const n: number = f.numGlyphs;
  const glyphs: (Encoded | null)[] = [];
  const adv: number[] = [];
  for (let gid = 0; gid < n; gid++) {
    const g = f.getGlyph(gid);
    let e: Encoded | null = null;
    try { e = encodeGlyph(g.path.commands); } catch { e = null; }
    glyphs.push(e);
    adv.push(Math.max(0, Math.round(g.advanceWidth || 0)));
  }
  const glyfLen = glyphs.reduce((s, g) => s + (g?.data.length ?? 0), 0);
  const glyf = new Uint8Array(glyfLen);
  const loca = new Uint8Array((n + 1) * 4);
  const lv = new DataView(loca.buffer);
  const hmtx = new Uint8Array(n * 4);
  const hv = new DataView(hmtx.buffer);
  let off = 0, xMin = 0, yMin = 0, xMax = 0, yMax = 0, any = false;
  let maxPts = 0, maxCont = 0, minLsb = 0, minRsb = 0, maxExt = 0, maxAdv = 0, firstMetric = true;
  glyphs.forEach((g, i) => {
    lv.setUint32(i * 4, off);
    hv.setUint16(i * 4, adv[i]);
    hv.setInt16(i * 4 + 2, g ? g.xMin : 0);
    maxAdv = Math.max(maxAdv, adv[i]);
    if (!g) return;
    glyf.set(g.data, off);
    off += g.data.length;
    if (!any) { xMin = g.xMin; yMin = g.yMin; xMax = g.xMax; yMax = g.yMax; any = true; }
    else { xMin = Math.min(xMin, g.xMin); yMin = Math.min(yMin, g.yMin); xMax = Math.max(xMax, g.xMax); yMax = Math.max(yMax, g.yMax); }
    maxPts = Math.max(maxPts, g.points); maxCont = Math.max(maxCont, g.contours);
    const rsb = adv[i] - g.xMax;
    if (firstMetric) { minLsb = g.xMin; minRsb = rsb; maxExt = g.xMax; firstMetric = false; }
    else { minLsb = Math.min(minLsb, g.xMin); minRsb = Math.min(minRsb, rsb); maxExt = Math.max(maxExt, g.xMax); }
  });
  lv.setUint32(n * 4, off);
  tables.set('glyf', glyf);
  tables.set('loca', loca);
  tables.set('hmtx', hmtx);

  const head = tables.get('head')!;
  const hd = new DataView(head.buffer, head.byteOffset);
  hd.setInt16(36, xMin); hd.setInt16(38, yMin); hd.setInt16(40, xMax); hd.setInt16(42, yMax);
  hd.setInt16(50, 1); // loca a 32 bit
  const hhea = tables.get('hhea')!;
  const hh = new DataView(hhea.buffer, hhea.byteOffset);
  hh.setUint16(10, maxAdv); hh.setInt16(12, minLsb); hh.setInt16(14, minRsb); hh.setInt16(16, maxExt);
  hh.setUint16(34, n);
  const maxp = tables.get('maxp')!;
  if (maxp.length >= 32) {
    const mp = new DataView(maxp.buffer, maxp.byteOffset);
    mp.setUint16(6, maxPts); mp.setUint16(8, maxCont);
    mp.setUint16(10, 0); mp.setUint16(12, 0); // niente glifi composti
    mp.setUint16(26, 0); // niente istruzioni
    mp.setUint16(28, 0); mp.setUint16(30, 0);
  } else {
    // maxp 0.5 (era un CFF): serve la versione 1.0 per i contorni TrueType
    const m = new Uint8Array(32);
    const mp = new DataView(m.buffer);
    mp.setUint32(0, 0x00010000); mp.setUint16(4, n); mp.setUint16(6, maxPts); mp.setUint16(8, maxCont); mp.setUint16(14, 1);
    tables.set('maxp', m);
  }
}

// ---------------------------------------------------------------------------
// Nomi
// ---------------------------------------------------------------------------
function nameTable(lf: LoadedFont, family: string, sub: string) {
  const f = lf.base;
  const full = sub === 'Regular' ? family : `${family} ${sub}`;
  const ps = `${family}-${sub}`.replace(/[^A-Za-z0-9-]/g, '').slice(0, 63) || 'Font';
  const version = getName(f, 'version') || 'Version 1.000';
  const recs: [number, string][] = [];
  const keep: [number, string][] = [[0, 'copyright'], [7, 'trademark'], [8, 'manufacturer'], [9, 'designer'], [11, 'vendorURL'], [12, 'designerURL'], [13, 'license'], [14, 'licenseURL']];
  for (const [id, k] of keep) { const v = getName(f, k); if (v) recs.push([id, v]); }
  recs.push([1, family], [2, sub], [3, `${full}; ${version}`], [4, full], [5, version], [6, ps]);
  recs.sort((a, b) => a[0] - b[0]);
  const ascii = (s: string) => /^[\x20-\x7e]*$/.test(s);
  const entries: { p: number; e: number; l: number; id: number; bytes: Uint8Array }[] = [];
  for (const [id, s] of recs) {
    if ([1, 2, 4, 6].includes(id) && ascii(s)) entries.push({ p: 1, e: 0, l: 0, id, bytes: Uint8Array.from(s, (c) => c.charCodeAt(0)) });
  }
  for (const [id, s] of recs) {
    const b = new Uint8Array(s.length * 2);
    for (let i = 0; i < s.length; i++) { b[i * 2] = s.charCodeAt(i) >> 8; b[i * 2 + 1] = s.charCodeAt(i) & 0xff; }
    entries.push({ p: 3, e: 1, l: 0x409, id, bytes: b });
  }
  const headLen = 6 + entries.length * 12;
  const total = headLen + entries.reduce((s, e) => s + e.bytes.length, 0);
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, 0); dv.setUint16(2, entries.length); dv.setUint16(4, headLen);
  let so = 0;
  entries.forEach((e, i) => {
    const o = 6 + i * 12;
    dv.setUint16(o, e.p); dv.setUint16(o + 2, e.e); dv.setUint16(o + 4, e.l); dv.setUint16(o + 6, e.id);
    dv.setUint16(o + 8, e.bytes.length); dv.setUint16(o + 10, so);
    out.set(e.bytes, headLen + so);
    so += e.bytes.length;
  });
  return out;
}

// ---------------------------------------------------------------------------
// Font statico
// ---------------------------------------------------------------------------
const DROP = new Set(['DSIG', 'fvar', 'gvar', 'avar', 'HVAR', 'VVAR', 'MVAR', 'STAT', 'cvar']);
const HINTING = ['cvt ', 'fpgm', 'prep', 'hdmx', 'LTSH', 'VDMX'];

function checksum(b: Uint8Array) {
  let sum = 0;
  const n = Math.ceil(b.length / 4) * 4;
  for (let i = 0; i < n; i += 4) sum = (sum + (((b[i] ?? 0) << 24) | ((b[i + 1] ?? 0) << 16) | ((b[i + 2] ?? 0) << 8) | (b[i + 3] ?? 0))) >>> 0;
  return sum;
}

export interface Face { sfnt: Uint8Array; family: string; sub: string; full: string; version: string }

/** Font statico con famiglia e stile richiesti (quelli usati nelle caselle di testo) */
export function buildFace(lf: LoadedFont, family: string, slot: Slot): Face {
  const sub = SLOT_NAME[slot];
  const tables = new Map<string, Uint8Array>();
  for (const tag of Object.keys(lf.base.directory.tables)) {
    if (DROP.has(tag)) continue;
    if (lf.rebuild && (tag === 'glyf' || tag === 'loca' || tag === 'hmtx' || HINTING.includes(tag))) continue;
    const t = rawTable(lf.base, tag);
    if (t) tables.set(tag, t);
  }
  if (!tables.has('head') || !tables.has('hhea') || !tables.has('maxp') || !tables.has('cmap')) throw new Error('font incompleto');
  if (lf.rebuild) rebuildOutlines(lf, tables);
  tables.set('name', nameTable(lf, family, sub));

  const bold = slot === 'bold' || slot === 'boldItalic';
  const italic = slot === 'italic' || slot === 'boldItalic';
  const head = tables.get('head')!;
  const hd = new DataView(head.buffer, head.byteOffset);
  hd.setUint16(44, (hd.getUint16(44) & ~3) | (bold ? 1 : 0) | (italic ? 2 : 0));
  const os2 = tables.get('OS/2');
  if (os2 && os2.length >= 64) {
    const od = new DataView(os2.buffer, os2.byteOffset);
    if (lf.variable) od.setUint16(4, Math.max(1, Math.min(1000, lf.weight)));
    let sel = od.getUint16(62) & ~(1 | 32 | 64 | 512);
    sel |= (italic ? 1 : 0) | (bold ? 32 : 0) | (!bold && !italic ? 64 : 0);
    od.setUint16(62, sel);
  }

  // assemblaggio
  const tags = [...tables.keys()].sort();
  const num = tags.length;
  let es = 0;
  while (1 << (es + 1) <= num) es++;
  const sr = (1 << es) * 16;
  let size = 12 + num * 16;
  for (const t of tags) size += Math.ceil(tables.get(t)!.length / 4) * 4;
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, lf.isCFF && !lf.rebuild ? 0x4f54544f : 0x00010000);
  dv.setUint16(4, num); dv.setUint16(6, sr); dv.setUint16(8, es); dv.setUint16(10, num * 16 - sr);
  hd.setUint32(8, 0);
  let off = 12 + num * 16;
  let headOff = 0;
  tags.forEach((t, i) => {
    const b = tables.get(t)!;
    const o = 12 + i * 16;
    for (let k = 0; k < 4; k++) out[o + k] = t.charCodeAt(k);
    dv.setUint32(o + 4, checksum(b)); dv.setUint32(o + 8, off); dv.setUint32(o + 12, b.length);
    out.set(b, off);
    if (t === 'head') headOff = off;
    off += Math.ceil(b.length / 4) * 4;
  });
  dv.setUint32(headOff + 8, (0xb1b0afba - checksum(out)) >>> 0);
  const full = sub === 'Regular' ? family : `${family} ${sub}`;
  return { sfnt: out, family, sub, full, version: getName(lf.base, 'version') || 'Version 1.000' };
}

// ---------------------------------------------------------------------------
// EOT (Embedded OpenType 0x00020001, senza compressione né offuscamento)
// ---------------------------------------------------------------------------
function findTable(sfnt: Uint8Array, tag: string) {
  const dv = new DataView(sfnt.buffer, sfnt.byteOffset, sfnt.byteLength);
  const n = dv.getUint16(4);
  for (let i = 0; i < n; i++) {
    const o = 12 + i * 16;
    if (String.fromCharCode(...sfnt.subarray(o, o + 4)) === tag) return sfnt.subarray(dv.getUint32(o + 8), dv.getUint32(o + 8) + dv.getUint32(o + 12));
  }
  return null;
}

export function panoseHex(face: Face) {
  const os2 = findTable(face.sfnt, 'OS/2');
  return os2 ? [...os2.subarray(32, 42)].map((b) => b.toString(16).padStart(2, '0')).join('').toUpperCase() : '00000000000000000000';
}

export function toEOT(face: Face): Uint8Array {
  const os2 = findTable(face.sfnt, 'OS/2') ?? new Uint8Array(96);
  const head = findTable(face.sfnt, 'head')!;
  const od = new DataView(os2.buffer, os2.byteOffset, os2.byteLength);
  const hd = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const str = (s: string) => {
    const b = new Uint8Array(s.length * 2);
    for (let i = 0; i < s.length; i++) { b[i * 2] = s.charCodeAt(i) & 0xff; b[i * 2 + 1] = s.charCodeAt(i) >> 8; }
    return b;
  };
  const names = [str(face.family), str(face.sub), str(face.version), str(face.full), new Uint8Array(0)];
  // 82 byte fissi (fino a Padding1), poi per ogni nome: [Padding] Size Nome
  const headerLen = 82 + names.reduce((s, b) => s + 2 + b.length, 0) + (names.length - 1) * 2;
  const out = new Uint8Array(headerLen + face.sfnt.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, out.length, true);
  dv.setUint32(4, face.sfnt.length, true);
  dv.setUint32(8, 0x00020001, true);
  dv.setUint32(12, 0, true);
  out.set(os2.subarray(32, 42), 16); // PANOSE
  out[26] = 1; // DEFAULT_CHARSET
  out[27] = (hd.getUint16(44) & 2) ? 1 : 0;
  dv.setUint32(28, os2.length >= 6 ? od.getUint16(4) : 400, true);
  dv.setUint16(32, os2.length >= 10 ? od.getUint16(8) : 0, true);
  dv.setUint16(34, 0x504c, true);
  for (let i = 0; i < 4; i++) dv.setUint32(36 + i * 4, os2.length >= 58 ? od.getUint32(42 + i * 4) : 0, true);
  for (let i = 0; i < 2; i++) dv.setUint32(52 + i * 4, os2.length >= 86 ? od.getUint32(78 + i * 4) : 0, true);
  dv.setUint32(60, hd.getUint32(8), true);
  // 64..79: riservati (0)
  let o = 80;
  dv.setUint16(o, 0, true); o += 2; // Padding1
  names.forEach((b, i) => {
    if (i) { dv.setUint16(o, 0, true); o += 2; } // Padding2..5
    dv.setUint16(o, b.length, true); o += 2;
    out.set(b, o); o += b.length;
  });
  out.set(face.sfnt, o);
  return out;
}
