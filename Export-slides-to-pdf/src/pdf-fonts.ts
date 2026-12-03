/**
 * Sostituzione del testo "a tracciati" di Figma con testo reale e font incorporati.
 *
 * Figma scrive i testi nel PDF in due livelli:
 *  1. i glifi disegnati come tracciati vettoriali riempiti (quello che si vede);
 *  2. un livello di testo invisibile con un font Type 3 dai glifi vuoti ("FigmaGlyphs"),
 *     che contiene solo larghezza e ingombro di ogni glifo (serve a selezione e ricerca).
 *
 * Qui, per ogni glifo invisibile, si cerca il glifo corrispondente nei font forniti
 * (stessa larghezza e stesso ingombro), si individuano i tracciati che lo disegnano,
 * si rimuovono e al loro posto si scrive testo reale con il font incorporato (subset),
 * nelle stesse identiche posizioni e con lo stesso colore.
 */
import fontkit from '@pdf-lib/fontkit';
import type { Font, Glyph, Subset } from '@pdf-lib/fontkit';
import {
  PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFObject, PDFRawStream, PDFRef, PDFStream, PDFString, decodePDFRawStream,
} from 'pdf-lib';
import { addPt, Box, boxOf, emptyBox, fmtNum, IDENTITY, interpret, invert, Mat, mul, pdfLiteral, Tok } from './content';

const N = (s: string) => PDFName.of(s);

// ---------------------------------------------------------------------------
// Font forniti dall'utente
// ---------------------------------------------------------------------------
export interface LoadedFont {
  key: string; // postscript name
  family: string;
  style: string;
  font: Font;
  isCFF: boolean;
  variable: boolean;
  /** File OpenType completo (necessario per incorporare i font CFF senza sottoinsieme) */
  sfnt: Uint8Array | null;
  /** Solo istanze di font variable: il font di partenza, per crearne altre (pesi intermedi) */
  vf?: { base: any; family: string; psFamily: string; coords: Record<string, number> };
}

function fontName(f: any, ...keys: string[]): string | null {
  for (const k of keys) {
    try {
      const v = f.getName?.(k);
      if (v) return String(v);
    } catch { /* ignora */ }
  }
  return null;
}

/** Legge un file .otf/.ttf/.ttc/.woff/.woff2 (una collezione restituisce più font) */
export function loadFonts(bytes: Uint8Array): LoadedFont[] {
  const parsed: any = fontkit.create(bytes);
  const list: any[] = parsed.fonts ?? [parsed];
  const isSfnt = (bytes[0] === 0x4f && bytes[1] === 0x54 && bytes[2] === 0x54 && bytes[3] === 0x4f) // 'OTTO'
    || (bytes[0] === 0 && bytes[1] === 1 && bytes[2] === 0 && bytes[3] === 0);
  const out: LoadedFont[] = [];
  for (const f of list) {
    if (!f || typeof f.glyphForCodePoint !== 'function') continue;
    const tables = f.directory?.tables ?? {};
    const axes = Object.keys(f.variationAxes ?? {});
    if (axes.length) {
      if (tables.CFF2) throw new Error('Font variable .otf (CFF2) non supportato: usa la versione .ttf o i file statici');
      out.push(...variableInstances(f));
      continue;
    }
    const isCFF = !!f.cff || !!f['CFF '];
    // i font CFF vengono incorporati interi: serve il file .otf originale
    if (isCFF && (!isSfnt || list.length > 1)) throw new Error('Font OpenType/CFF: usa il file .otf (non .woff/.woff2/.ttc)');
    if (!isCFF) f.createSubset().includeGlyph(Math.min(1, f.numGlyphs - 1));
    out.push({
      key: f.postscriptName || `${f.familyName}-${f.subfamilyName}`,
      family: fontName(f, 'preferredFamily') || f.familyName || '?',
      style: fontName(f, 'preferredSubfamily') || f.subfamilyName || 'Regular',
      font: f,
      isCFF,
      variable: Object.keys(f.variationAxes ?? {}).length > 0,
      sfnt: isCFF ? bytes : null,
    });
  }
  return out;
}

/**
 * Font variable (TrueType + gvar): ogni istanza con nome (Light, Bold, …) diventa un font a sé,
 * con contorni e larghezze interpolati. Il sottoinsieme incorporato contiene i glifi già interpolati.
 */
/**
 * fontkit (senza tabella HVAR) ricava le larghezze interpolate dai "phantom point", ma li ricalcola
 * partendo dalle metriche già interpolate: ogni nuova lettura dello stesso glifo (anche come
 * componente di un accentato) riapplica la variazione e la larghezza deriva (es. 557 → 592).
 * Facciamo partire il calcolo sempre dalle metriche originali.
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
      const pts = orig.call(this, glyph); // prima lettura: _metrics contiene ancora i valori originali
      this._baseMetrics = { ...this._metrics };
      return pts;
    }
    const cur = this._metrics;
    this._metrics = this._baseMetrics;
    try { return orig.call(this, glyph); } finally { this._metrics = cur; }
  };
}

function variableInstances(f: any): LoadedFont[] {
  patchPhantomPoints(f);
  const family = fontName(f, 'preferredFamily') || f.familyName || '?';
  const psFamily = String(f.postscriptName || family).split('-')[0].replace(/\s+/g, '');
  // fontkit.namedVariations si rompe se un nome non ha la versione inglese: leggiamo fvar direttamente
  const named: Record<string, Record<string, number>> = {};
  const axes: any[] = f.fvar?.axis ?? [];
  for (const inst of (f.fvar?.instance ?? []) as any[]) {
    const coords: Record<string, number> = {};
    axes.forEach((a, i) => { coords[String(a.axisTag).trim()] = inst.coord[i]; });
    const nm = inst.name && typeof inst.name === 'object' ? inst.name.en ?? Object.values(inst.name)[0] : inst.name;
    const style = typeof nm === 'string' && nm.trim() ? nm.trim()
      : inst.nameID === 2 || inst.nameID === 17 ? fontName(f, 'preferredSubfamily') || f.subfamilyName || 'Regular'
        : Object.entries(coords).map(([k, v]) => `${k}${v}`).join(' ');
    if (!(style in named)) named[style] = coords;
  }
  const out: LoadedFont[] = [];
  const seen = new Set<string>();
  const add = (style: string, coords: Record<string, number> | null) => {
    const lf = makeInstance(f, family, psFamily, style, coords);
    if (seen.has(lf.key)) return;
    seen.add(lf.key);
    out.push(lf);
  };
  for (const [style, coords] of Object.entries(named)) add(style, coords);
  if (!out.length) add(fontName(f, 'preferredSubfamily') || f.subfamilyName || 'Regular', null);
  return out;
}

function makeInstance(base: any, family: string, psFamily: string, style: string, coords: Record<string, number> | null): LoadedFont {
  const key = `${psFamily}-${style.replace(/[^A-Za-z0-9]+/g, '')}`;
  const font = coords ? base.getVariation(coords) : base;
  font.createSubset().includeGlyph(Math.min(1, font.numGlyphs - 1));
  const defaults = Object.fromEntries(Object.entries(base.variationAxes ?? {}).map(([k, a]: [string, any]) => [k, a.default]));
  return { key, family, style, font, isCFF: false, variable: true, sfnt: null, vf: { base, family, psFamily, coords: { ...defaults, ...coords } } };
}

// ---------------------------------------------------------------------------
// Font Type 3 di Figma
// ---------------------------------------------------------------------------
interface T3Glyph {
  code: number; w: number; ink: [number, number, number, number] | null; uni: string; area?: number;
  /** ink dichiarato da Figma (d1): il bordo superiore è solo un limite massimo */
  topLoose?: boolean;
}
interface T3Font { fmx: number; fmy: number; widths: Map<number, number>; glyphs: Map<number, T3Glyph> }

function lookup(doc: PDFDocument, o: PDFObject | undefined) {
  return o instanceof PDFRef ? doc.context.lookup(o) : o;
}
const numOf = (doc: PDFDocument, o: PDFObject | undefined) => {
  const v = lookup(doc, o);
  return v instanceof PDFNumber ? v.asNumber() : undefined;
};

function streamBytes(s: PDFObject | undefined): Uint8Array | null {
  try {
    if (s instanceof PDFRawStream) return decodePDFRawStream(s).decode();
    if (s instanceof PDFStream) return (s as any).getUnencodedContents?.() ?? s.getContents();
  } catch { /* non decodificabile */ }
  return null;
}

const latin1 = (b: Uint8Array) => {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s;
};

function utf16Hex(hex: string) {
  const codes: number[] = [];
  for (let i = 0; i + 4 <= hex.length; i += 4) codes.push(parseInt(hex.slice(i, i + 4), 16));
  return String.fromCharCode(...codes);
}

function parseToUnicode(text: string): Map<number, string> {
  const map = new Map<number, string>();
  for (const block of text.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) map.set(parseInt(m[1], 16), utf16Hex(m[2]));
  }
  for (const block of text.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F]*>|\[[^\]]*\])/g)) {
      const lo = parseInt(m[1], 16), hi = parseInt(m[2], 16);
      if (m[3].startsWith('[')) {
        const dsts = [...m[3].matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => utf16Hex(x[1]));
        for (let c = lo; c <= hi && c - lo < dsts.length; c++) map.set(c, dsts[c - lo]);
      } else {
        const base = m[3].slice(1, -1);
        const head = base.slice(0, -4), last = parseInt(base.slice(-4), 16);
        for (let c = lo; c <= hi; c++) map.set(c, utf16Hex(head + (last + c - lo).toString(16).padStart(4, '0')));
      }
    }
  }
  return map;
}

function analyzeType3(doc: PDFDocument, f: PDFDict): T3Font | null {
  const fm = lookup(doc, f.get(N('FontMatrix')));
  if (!(fm instanceof PDFArray) || fm.size() !== 6) return null;
  const m = fm.asArray().map((x) => numOf(doc, x) ?? 0);
  if (Math.abs(m[1]) > 1e-9 || Math.abs(m[2]) > 1e-9 || m[0] <= 0 || m[3] <= 0) return null;

  const widths = new Map<number, number>();
  const first = numOf(doc, f.get(N('FirstChar'))) ?? 0;
  const wArr = lookup(doc, f.get(N('Widths')));
  if (wArr instanceof PDFArray) wArr.asArray().forEach((w, i) => widths.set(first + i, (numOf(doc, w) ?? 0) * m[0]));

  // codice -> nome glifo
  const names = new Map<number, string>();
  const enc = lookup(doc, f.get(N('Encoding')));
  const diffs = enc instanceof PDFDict ? lookup(doc, enc.get(N('Differences'))) : undefined;
  if (diffs instanceof PDFArray) {
    let code = 0;
    for (const x of diffs.asArray()) {
      const v = lookup(doc, x);
      if (v instanceof PDFNumber) code = v.asNumber();
      else if (v instanceof PDFName) names.set(code++, v.decodeText());
    }
  }
  const procs = lookup(doc, f.get(N('CharProcs')));
  const tu = streamBytes(lookup(doc, f.get(N('ToUnicode'))));
  const uni = tu ? parseToUnicode(latin1(tu)) : new Map<number, string>();

  const glyphs = new Map<number, T3Glyph>();
  for (const [code, name] of names) {
    const s = uni.get(code);
    if (s === undefined) continue;
    let ink: T3Glyph['ink'] = null;
    let w = widths.get(code) ?? 0;
    const proc = procs instanceof PDFDict ? streamBytes(lookup(doc, procs.get(N(name)))) : null;
    if (proc) {
      let done = false;
      interpret(proc, (op, args) => {
        if (done) return;
        done = true;
        const v = args.map((a) => (a.t === 'num' ? a.v : NaN));
        if (op.v === 'd1' && v.length >= 6) {
          w = v[0] * m[0];
          // Figma scrive come quarto valore l'altezza del disegno (con un margine), non il bordo
          // superiore: per i glifi sopra la linea di base (’ ' - °) risulta minore del bordo inferiore
          const top = Math.max(v[5], v[3] + v[5]);
          if (v[4] > v[2] && top > v[3]) ink = [v[2] * m[0], v[3] * m[3], v[4] * m[0], top * m[3]];
        } else if (op.v === 'd0' && v.length >= 2) w = v[0] * m[0];
      });
    }
    glyphs.set(code, { code, w, ink, uni: s, topLoose: true });
  }
  return { fmx: m[0], fmy: m[3], widths, glyphs };
}

// ---------------------------------------------------------------------------
// Abbinamento glifo Type 3 -> glifo del font reale
// ---------------------------------------------------------------------------
/** dx: spostamento orizzontale (em) del disegno di Figma rispetto all'origine del glifo, es. per la spaziatura */
interface Match { lf: LoadedFont; gid: number; score: number; dx: number }

const FEATURE_TRIES = ['tnum', 'lnum', 'pnum', 'onum', 'case', 'smcp', 'c2sc', 'zero', 'salt',
  'ss01', 'ss02', 'ss03', 'ss04', 'ss05', 'ss06', 'ss07', 'ss08', 'ss09', 'ss10', 'sups', 'subs'];

function variantsOf(uni: string): string[] {
  const clean = uni.replace(/[\u2028\u2029\r\n\t]/g, '');
  const base = clean || uni.slice(0, 1);
  const set = new Set<string>([base, base.toUpperCase(), base.toLowerCase()]);
  const first = [...base][0];
  if (first) { set.add(first); set.add(first.toUpperCase()); set.add(first.toLowerCase()); }
  if (base === ' ' || uni.includes('\u2028')) set.add(' ');
  return [...set].filter(Boolean);
}

// ---------------------------------------------------------------------------
// Area d'inchiostro: distingue i pesi di famiglie a larghezza costante (es. Neue Regrade),
// dove Light e Regular hanno stessa larghezza e quasi lo stesso ingombro.
// ---------------------------------------------------------------------------
interface Contour { area: number; box: Box }
const CURVE_STEPS = 12;

/** Accumulatore di un contorno: area con la formula di Gauss sui punti (curve appiattite) */
class ContourAcc {
  sum = 0; sx = 0; sy = 0; lx = 0; ly = 0; box = emptyBox();
  constructor(x: number, y: number) { this.sx = this.lx = x; this.sy = this.ly = y; addPt(this.box, x, y); }
  line(x: number, y: number) { this.sum += this.lx * y - x * this.ly; this.lx = x; this.ly = y; addPt(this.box, x, y); }
  cubic(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) {
    const x0 = this.lx, y0 = this.ly;
    for (let i = 1; i <= CURVE_STEPS; i++) {
      const t = i / CURVE_STEPS, u = 1 - t;
      this.line(u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
        u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3);
    }
  }
  quad(x1: number, y1: number, x2: number, y2: number) {
    const x0 = this.lx, y0 = this.ly;
    this.cubic(x0 + (2 / 3) * (x1 - x0), y0 + (2 / 3) * (y1 - y0), x2 + (2 / 3) * (x1 - x2), y2 + (2 / 3) * (y1 - y2), x2, y2);
  }
  done(): Contour { return { area: Math.abs((this.sum + (this.lx * this.sy - this.sx * this.ly)) / 2), box: this.box }; }
}

/** Area netta: i contorni contenuti in un numero dispari di altri contorni sono buchi */
function netArea(contours: Contour[]): number {
  let total = 0;
  for (const c of contours) {
    if (c.area <= 0) continue;
    let depth = 0;
    for (const o of contours) {
      if (o === c || o.area <= c.area) continue;
      if (c.box.x0 >= o.box.x0 - 1e-6 && c.box.x1 <= o.box.x1 + 1e-6 && c.box.y0 >= o.box.y0 - 1e-6 && c.box.y1 <= o.box.y1 + 1e-6) depth++;
    }
    total += depth % 2 ? -c.area : c.area;
  }
  return Math.max(0, total);
}

const glyphAreaCache = new WeakMap<Font, Map<number, number>>();
function glyphArea(lf: LoadedFont, glyph: Glyph): number {
  let m = glyphAreaCache.get(lf.font);
  if (!m) { m = new Map(); glyphAreaCache.set(lf.font, m); }
  let a = m.get(glyph.id);
  if (a !== undefined) return a;
  const contours: Contour[] = [];
  let cur: ContourAcc | null = null;
  for (const c of (glyph.path as any).commands as { command: string; args: number[] }[]) {
    const v = c.args;
    if (c.command === 'moveTo') { if (cur) contours.push(cur.done()); cur = new ContourAcc(v[0], v[1]); }
    else if (!cur) continue;
    else if (c.command === 'lineTo') cur.line(v[0], v[1]);
    else if (c.command === 'quadraticCurveTo') cur.quad(v[0], v[1], v[2], v[3]);
    else if (c.command === 'bezierCurveTo') cur.cubic(v[0], v[1], v[2], v[3], v[4], v[5]);
    else if (c.command === 'closePath') { contours.push(cur.done()); cur = null; }
  }
  if (cur) contours.push(cur.done());
  const upm = lf.font.unitsPerEm;
  a = netArea(contours) / (upm * upm);
  m.set(glyph.id, a);
  return a;
}

const NO_MATCH = { score: Infinity, dx: 0 };
/** Massimo spostamento orizzontale accettato tra il disegno di Figma e l'origine del glifo (em) */
const MAX_SHIFT = 0.06;

function scoreGlyph(g: T3Glyph, lf: LoadedFont, glyph: Glyph): { score: number; dx: number } {
  const upm = lf.font.unitsPerEm;
  const dw = Math.abs(glyph.advanceWidth / upm - g.w);
  if (dw > 0.003) return NO_MATCH;
  const b = glyph.bbox;
  const hasInk = Number.isFinite(b.minX) && b.maxX > b.minX && b.maxY > b.minY;
  if (!g.ink) return hasInk ? NO_MATCH : { score: dw * 4, dx: 0 };
  if (!hasInk) return NO_MATCH;
  // Con la spaziatura tra le lettere Figma può disegnare il glifo spostato rispetto all'origine
  // del livello invisibile: si confronta la forma a meno di uno spostamento orizzontale uniforme.
  const l = g.ink[0] - b.minX / upm, r = g.ink[2] - b.maxX / upm;
  const dx = (l + r) / 2;
  if (Math.abs(dx) > MAX_SHIFT) return NO_MATCH;
  const db = Math.max(
    Math.abs(l - dx), Math.abs(r - dx),
    Math.abs(b.minY / upm - g.ink[1]),
    g.topLoose ? Math.max(0, b.maxY / upm - g.ink[3]) : Math.abs(b.maxY / upm - g.ink[3]),
  );
  if (db > 0.012) return NO_MATCH;
  // stesso disegno ⇒ stessa area d'inchiostro (un peso diverso ne cambia l'area anche a parità di larghezza)
  let da = 0;
  if (g.area !== undefined) {
    const a = glyphArea(lf, glyph);
    if (a > 0 && g.area > 0) {
      da = Math.abs(a - g.area) / a;
      if (da > 0.03) return NO_MATCH;
    }
  }
  return { score: dw * 4 + db + da + Math.abs(dx) * 0.1, dx };
}

/** Glifi candidati di un font per un carattere: forma base, maiuscolo/minuscolo e varianti OpenType */
function glyphCandidates(lf: LoadedFont, uni: string, withFeatures: boolean): Glyph[] {
  const out = new Map<number, Glyph>();
  const add = (gl: Glyph | null | undefined) => { if (gl && gl.id !== 0 && !out.has(gl.id)) out.set(gl.id, gl); };
  for (const v of variantsOf(uni)) {
    const cps = [...v];
    try {
      if (!withFeatures) {
        if (cps.length === 1) add(lf.font.glyphForCodePoint(cps[0].codePointAt(0)!));
        const run = lf.font.layout(v);
        if (run.glyphs.length === 1) add(run.glyphs[0]);
      } else {
        for (const feat of FEATURE_TRIES) {
          const run = lf.font.layout(v, [feat]);
          if (run.glyphs.length === 1) add(run.glyphs[0]);
        }
      }
    } catch { /* glifo non disponibile */ }
  }
  return [...out.values()];
}

/** Solo per i test */
export const FORCE = { on: false, debug: 0, dump: 0, all: false };

class Matcher {
  private base = new Map<string, Glyph[]>();
  private feat = new Map<string, Glyph[]>();
  constructor(private fonts: LoadedFont[]) {}

  private cands(lf: LoadedFont, uni: string, withFeatures: boolean) {
    const cache = withFeatures ? this.feat : this.base;
    const key = `${lf.key}|${uni}`;
    let c = cache.get(key);
    if (!c) { c = glyphCandidates(lf, uni, withFeatures); cache.set(key, c); }
    return c;
  }

  matches(g: T3Glyph): Match[] {
    if (FORCE.on) { // solo per i test: abbina per carattere ignorando le metriche
      const lf = this.fonts[0];
      const gl = lf.font.glyphForCodePoint((g.uni.replace(/[\u2028\u2029]/g, '') || ' ').codePointAt(0)!);
      return gl && gl.id ? [{ lf, gid: gl.id, score: 0, dx: 0 }] : [];
    }
    const r: Match[] = [];
    for (const lf of this.fonts) {
      let best: Match | null = null;
      for (const withFeatures of [false, true]) {
        for (const gl of this.cands(lf, g.uni, withFeatures)) {
          const sc = scoreGlyph(g, lf, gl);
          if (sc.score < (best?.score ?? Infinity)) best = { lf, gid: gl.id, score: sc.score, dx: sc.dx };
        }
        if (best) break;
      }
      if (best) r.push(best);
    }
    return r.sort((a, b) => a.score - b.score);
  }
}

// ---------------------------------------------------------------------------
// Pesi intermedi dei font variable
// ---------------------------------------------------------------------------
/**
 * In Figma un font variable può essere usato con un valore qualsiasi degli assi (es. peso 450),
 * non solo con le istanze con nome del file (Regular 400, Medium 500…). Quei glifi non trovano
 * corrispondenza: se ne ricava il peso dalla larghezza (che cresce con il peso), si crea
 * l'istanza e la si tiene solo se ritrova davvero i glifi (larghezza e ingombro).
 */
function deriveInstances(doc: PDFDocument, fonts: LoadedFont[]): LoadedFont[] {
  const groups = new Map<any, LoadedFont[]>();
  for (const lf of fonts) if (lf.vf?.base.variationAxes?.wght) groups.set(lf.vf.base, [...(groups.get(lf.vf.base) ?? []), lf]);
  if (!groups.size) return [];

  // glifi del livello invisibile di Figma che nessun font caricato ritrova
  const matcher = new Matcher(fonts);
  const unmatched = new Map<string, T3Glyph>();
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict) || obj.get(N('Subtype')) !== N('Type3')) continue;
    const t3 = analyzeType3(doc, obj);
    for (const g of t3?.glyphs.values() ?? []) {
      if (!g.ink || !g.uni.trim()) continue;
      const k = `${g.uni}|${g.w.toFixed(4)}`;
      if (!unmatched.has(k) && !matcher.matches(g).length) unmatched.set(k, g);
    }
  }
  if (!unmatched.size) return [];
  const glyphs = [...unmatched.values()].slice(0, 400);

  const out: LoadedFont[] = [];
  for (const [base, insts] of groups) {
    const wAxis = base.variationAxes.wght;
    const upm = base.unitsPerEm;
    // combinazioni degli altri assi (es. corsivo) presenti fra le istanze con nome
    const combos = new Map<string, { coords: Record<string, number>; ref: LoadedFont }>();
    for (const lf of insts) {
      const { wght, ...rest } = lf.vf!.coords;
      const k = JSON.stringify(rest);
      if (!combos.has(k)) combos.set(k, { coords: rest, ref: lf });
    }
    for (const { coords, ref } of combos.values()) {
      const cache = new Map<number, any>();
      const at = (w: number) => {
        const r = Math.round(w);
        let f = cache.get(r);
        if (!f) { f = base.getVariation({ ...coords, wght: r }); cache.set(r, f); }
        return f;
      };
      const adv = (w: number, gid: number) => at(w).getGlyph(gid).advanceWidth / upm;
      const estimates: number[] = [];
      for (const g of glyphs) {
        for (const gl of glyphCandidates(ref, g.uni, false)) {
          let lo = wAxis.min, hi = wAxis.max;
          const dLo = adv(lo, gl.id) - g.w, dHi = adv(hi, gl.id) - g.w;
          if (dLo * dHi > 0 || Math.abs(dHi - dLo) < 1e-4) continue; // larghezza fuori dall'intervallo dei pesi
          const up = dHi > dLo;
          for (let i = 0; i < 12 && hi - lo > 0.5; i++) {
            const mid = (lo + hi) / 2;
            if ((adv(mid, gl.id) - g.w > 0) === up) hi = mid; else lo = mid;
          }
          estimates.push(Math.round((lo + hi) / 2));
          break;
        }
      }
      // pesi stimati più spesso (raggruppati entro ±4), dal più frequente
      estimates.sort((a, b) => a - b);
      const clusters: number[][] = [];
      for (const e of estimates) {
        const last = clusters[clusters.length - 1];
        if (last && e - last[last.length - 1] <= 4) last.push(e); else clusters.push([e]);
      }
      clusters.sort((a, b) => b.length - a.length);
      const named = insts.map((lf) => lf.vf!.coords.wght);
      for (const c of clusters.slice(0, 6)) {
        if (c.length < 2) break;
        const w = c[Math.floor(c.length / 2)];
        if (named.some((n) => Math.abs(n - w) < 2) || out.some((o) => o.vf!.base === base && o.vf!.coords.wght === w && JSON.stringify({ ...o.vf!.coords, wght: 0 }) === JSON.stringify({ ...coords, wght: 0 }))) continue;
        const italic = Object.entries(coords).some(([k, v]) => (k === 'ital' || k === 'slnt') && v !== 0);
        // la stima viene dalle larghezze arrotondate di Figma: si provano i pesi vicini
        // e si tiene quello che ritrova più glifi con lo scarto minore
        let best: { lf: LoadedFont; hits: number; score: number } | null = null;
        for (let d = -6; d <= 6; d++) {
          const ww = w + d;
          if (ww < wAxis.min || ww > wAxis.max) continue;
          const lf = makeInstance(base, ref.vf!.family, ref.vf!.psFamily, `${ww}${italic ? ' Italic' : ''}`, { ...coords, wght: ww });
          const m = new Matcher([lf]);
          let hits = 0, score = 0;
          for (const g of glyphs) { const r = m.matches(g)[0]; if (r) { hits++; score += r.score; } }
          if (!best || hits > best.hits || (hits === best.hits && score < best.score)) best = { lf, hits, score };
        }
        if (best && best.hits >= 2 && !out.some((o) => o.key === best!.lf.key)) out.push(best.lf);
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Font incorporati (Type0 / Identity-H)
// ---------------------------------------------------------------------------
/**
 * Font variable: fontkit copia i glifi composti (es. à, é) senza interpolare la posizione dei
 * componenti e codifica male le istruzioni di hinting dei glifi interpolati (contorni corrotti).
 * Riscriviamo ogni glifo come glifo semplice dal contorno interpolato, senza hinting
 * (che sarebbe comunque quello dell'istanza predefinita).
 */
/**
 * Codifica un contorno TrueType (glifo semplice, senza hinting). Sostituisce l'encoder di fontkit,
 * che non arrotonda le coordinate interpolate e perde il contatore dell'ultima ripetizione dei flag.
 */
function encodeSimpleGlyph(commands: { command: string; args: number[] }[]) {
  const pts: { x: number; y: number; on: boolean }[] = [];
  const ends: number[] = [];
  let start = -1;
  const close = () => {
    if (start < 0) return;
    // l'ultimo punto coincide col primo: è implicito nella chiusura del contorno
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
    else if (c.command === 'bezierCurveTo') { // non previsto nei TrueType: approssimazione con due quadratiche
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
  if (!pts.length) return { buffer: new Uint8Array(0), xMin: 0 };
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
  const buf = new Uint8Array(size + ((4 - (size % 4)) % 4));
  const dv = new DataView(buf.buffer);
  let o = 0;
  const i16 = (n: number) => { dv.setInt16(o, n); o += 2; };
  i16(ends.length); i16(xMin); i16(yMin); i16(xMax); i16(yMax);
  for (const e of ends) i16(e);
  i16(0); // nessuna istruzione
  for (const b of [...flags, ...xs, ...ys]) buf[o++] = b;
  return { buffer: buf, xMin };
}

let bufferType: any = null;
function flattenGlyphs(subset: any) {
  const orig = subset._addGlyph;
  if (typeof orig !== 'function' || !subset.font?._variationProcessor) return;
  subset._addGlyph = function (this: any, gid: number) {
    const glyph = this.font.getGlyph(gid);
    const commands = glyph.path.commands;
    if (!commands.length) return orig.call(this, gid);
    const { buffer: raw, xMin } = encodeSimpleGlyph(commands);
    // fontkit vuole il proprio tipo Buffer: lo ricaviamo da un glifo vuoto codificato da fontkit
    const Buf: any = bufferType ??= this.glyphEncoder.encodeSimple({ commands: [], bbox: { minX: 0, minY: 0, maxX: 0, maxY: 0 } }, []).constructor;
    const buffer = typeof Buf?.from === 'function' ? Buf.from(raw) : raw;
    this.glyf.push(buffer);
    this.loca.offsets.push(this.offset);
    this.hmtx.metrics.push({ advance: Math.round(glyph.advanceWidth), bearing: xMin });
    this.offset += buffer.length;
    return this.glyf.length - 1;
  };
}

class EmbeddedFont {
  ref: PDFRef;
  subset: Subset | null;
  gidMap = new Map<number, number>();
  widths = new Map<number, number>(); // nuovo gid -> larghezza (1/1000 em)
  unicode = new Map<number, string>();
  constructor(doc: PDFDocument, public lf: LoadedFont) {
    this.ref = doc.context.nextRef();
    // TrueType: sottoinsieme (affidabile). CFF: font intero, CID = indice del glifo
    this.subset = lf.isCFF ? null : lf.font.createSubset();
    if (this.subset && lf.variable) flattenGlyphs(this.subset);
  }
  use(gid: number, uni: string) {
    let id = this.gidMap.get(gid);
    if (id === undefined) {
      id = this.subset ? this.subset.includeGlyph(gid) : gid;
      this.gidMap.set(gid, id);
      const glyph = this.lf.font.getGlyph(gid);
      this.widths.set(id, Math.round((glyph.advanceWidth * 1000) / this.lf.font.unitsPerEm * 1000) / 1000);
    }
    // per il testo copiato si preferisce il carattere "naturale" del glifo (es. N per un testo in maiuscolo)
    const clean = uni.replace(/[\u2028\u2029]/g, '') || ' ';
    let natural: string | null = null;
    for (const v of new Set([clean, clean.toUpperCase(), clean.toLowerCase()])) {
      const cps = [...v];
      if (cps.length === 1 && this.lf.font.glyphForCodePoint(cps[0].codePointAt(0)!)?.id === gid) { natural = v; break; }
    }
    if (natural) this.unicode.set(id, natural);
    else if (!this.unicode.has(id)) this.unicode.set(id, clean);
    return id;
  }
  width(id: number) {
    return this.widths.get(id) ?? 0;
  }

  async write(doc: PDFDocument) {
    const ctx = doc.context;
    const subset = this.subset;
    const bytes = !subset ? this.lf.sfnt! : await new Promise<Uint8Array>((resolve, reject) => {
      const parts: Uint8Array[] = [];
      try {
        subset.encodeStream()
          .on('data', (d) => parts.push(d))
          .on('end', () => {
            const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
            let o = 0;
            for (const p of parts) { out.set(p, o); o += p.length; }
            resolve(out);
          });
      } catch (e) { reject(e); }
    });
    const f = this.lf.font;
    const scale = 1000 / f.unitsPerEm;
    const tag = Array.from({ length: 6 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join('');
    const psName = (this.lf.variable ? this.lf.key : f.postscriptName || this.lf.key).replace(/[^\x21-\x7e]|[()<>[\]{}/%#]/g, '');
    const baseName = subset ? `${tag}+${psName}` : psName;

    const fileRef = ctx.register(this.lf.isCFF
      ? ctx.flateStream(bytes, { Subtype: 'OpenType' })
      : ctx.flateStream(bytes, { Length1: bytes.length }));
    const italic = f.italicAngle !== 0;
    const descriptor = ctx.register(ctx.obj({
      Type: 'FontDescriptor',
      FontName: baseName,
      Flags: 4 | (italic ? 64 : 0) | ((f as any).post?.isFixedPitch ? 1 : 0),
      FontBBox: [f.bbox.minX * scale, f.bbox.minY * scale, f.bbox.maxX * scale, f.bbox.maxY * scale].map(Math.round),
      ItalicAngle: f.italicAngle,
      Ascent: Math.round(f.ascent * scale),
      Descent: Math.round(f.descent * scale),
      CapHeight: Math.round((f.capHeight || f.ascent) * scale),
      XHeight: Math.round(((f as any).xHeight || 0) * scale),
      StemV: 80,
      [this.lf.isCFF ? 'FontFile3' : 'FontFile2']: fileRef,
    }));

    const ids = [...this.widths.keys()].sort((a, b) => a - b);
    const W: (number | number[])[] = [];
    for (let i = 0; i < ids.length;) {
      let j = i;
      while (j + 1 < ids.length && ids[j + 1] === ids[j] + 1) j++;
      W.push(ids[i], ids.slice(i, j + 1).map((id) => this.widths.get(id)!));
      i = j + 1;
    }
    const cid = ctx.register(ctx.obj({
      Type: 'Font',
      Subtype: this.lf.isCFF ? 'CIDFontType0' : 'CIDFontType2',
      BaseFont: baseName,
      CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 },
      FontDescriptor: descriptor,
      DW: 0,
      W,
      ...(this.lf.isCFF ? {} : { CIDToGIDMap: 'Identity' }),
    }));

    const hex4 = (n: number) => n.toString(16).padStart(4, '0');
    const entries = [...this.unicode.entries()].map(([id, u]) => {
      let h = '';
      for (let i = 0; i < u.length; i++) h += hex4(u.charCodeAt(i));
      return `<${hex4(id)}> <${h}>`;
    });
    let cmap = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n'
      + '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n'
      + '/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <ffff>\nendcodespacerange\n';
    for (let i = 0; i < entries.length; i += 100) {
      const chunk = entries.slice(i, i + 100);
      cmap += `${chunk.length} beginbfchar\n${chunk.join('\n')}\nendbfchar\n`;
    }
    cmap += 'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend';
    const toUnicode = ctx.register(ctx.flateStream(cmap));

    ctx.assign(this.ref, ctx.obj({
      Type: 'Font',
      Subtype: 'Type0',
      BaseFont: baseName,
      Encoding: 'Identity-H',
      DescendantFonts: [cid],
      ToUnicode: toUnicode,
    }));
  }
}

// ---------------------------------------------------------------------------
// Analisi e riscrittura di un content stream
// ---------------------------------------------------------------------------
interface GlyphInst {
  op: ShowOp;
  code: number;
  g: T3Glyph;
  acc: number; // spostamento (spazio testo) dall'inizio dell'operatore
  adv: number; // spostamento di questo glifo
  box: Box | null;
  em: number;
  match: Match | null;
  subs: SubPath[];
  block: Block | null;
  replaced: boolean;
  cands: Match[];
}
interface ShowOp {
  si: number; // indice del flusso (pagina o Form XObject)
  s: number; e: number;
  items: ({ n: number } | { glyph: GlyphInst })[];
  tm0: Mat; ctm: Mat;
  tfs: number; th: number; ts: number; tc: number; tw: number;
  fontRes: string;
  replaceable: boolean;
}
interface SubPath { s: number; e: number; box: Box; owner: GlyphInst | null; acc: ContourAcc | null }
interface Block { si: number; pathS: number; fillS: number; fillE: number; ctm: Mat; subs: SubPath[] }

export interface FontReport {
  replaced: number;
  kept: number;
  used: Map<string, number>; // "Famiglia Stile" -> caratteri
}

function textOf(arr: Tok): Tok[] {
  return arr.t === 'arr' ? arr.v : [];
}

interface StreamInfo { bytes: Uint8Array; res: PDFDict; ref: PDFRef | null }

/**
 * Interpreta un flusso (pagina o Form) entrando nei Form XObject usati una sola volta:
 * Figma mette spesso i tracciati visibili dentro gruppi di trasparenza, mentre il testo
 * invisibile resta nella pagina.
 */
class Rewriter {
  ops: ShowOp[] = [];
  glyphs: GlyphInst[] = [];
  blocks: Block[] = [];
  streams: StreamInfo[] = [];

  constructor(
    private doc: PDFDocument,
    private t3For: (res: PDFDict | undefined) => Map<string, T3Font>,
    private matcher: Matcher,
    private expandable: (ref: PDFRef) => boolean,
  ) {}

  parse(bytes: Uint8Array, res: PDFDict, ref: PDFRef | null, base: Mat = IDENTITY, depth = 0) {
    const si = this.streams.length;
    this.streams.push({ bytes, res, ref });
    const t3ByRes = this.t3For(res);
    const xobjs = lookup(this.doc, res.get(N('XObject')));

    type GS = { ctm: Mat; font: string; tfs: number; tc: number; tw: number; th: number; tl: number; ts: number };
    let gs: GS = { ctm: base, font: '', tfs: 0, tc: 0, tw: 0, th: 1, tl: 0, ts: 0 };
    const stack: GS[] = [];
    let tm: Mat = IDENTITY, tlm: Mat = IDENTITY, tmKnown = true;
    let path: SubPath[] = [];
    let cur: SubPath | null = null;
    let pathS = -1;

    const pt = (x: number, y: number): [number, number] => [x * gs.ctm[0] + y * gs.ctm[2] + gs.ctm[4], x * gs.ctm[1] + y * gs.ctm[3] + gs.ctm[5]];
    const nums = (args: Tok[]) => args.map((a) => (a.t === 'num' ? a.v : NaN));
    const td = (x: number, y: number) => { tlm = mul([1, 0, 0, 1, x, y], tlm); tm = tlm; tmKnown = true; };

    interpret(bytes, (op, args) => {
      const start = args.length ? args[0].s : op.s;
      const v = nums(args);
      switch (op.v) {
        case 'q': stack.push({ ...gs }); break;
        case 'Q': gs = stack.pop() ?? gs; break;
        case 'cm': if (v.length === 6 && v.every(Number.isFinite)) gs.ctm = mul(v as Mat, gs.ctm); break;
        case 'Do': {
          const last = args[args.length - 1];
          if (depth > 6 || !last || last.t !== 'name' || !(xobjs instanceof PDFDict)) break;
          const xref = xobjs.get(N(last.v));
          const x = lookup(this.doc, xref);
          if (!(xref instanceof PDFRef) || !(x instanceof PDFStream) || x.dict.get(N('Subtype')) !== N('Form') || !this.expandable(xref)) break;
          const fres = lookup(this.doc, x.dict.get(N('Resources')));
          const fbytes = streamBytes(x);
          if (!(fres instanceof PDFDict) || !fbytes) break;
          const m = lookup(this.doc, x.dict.get(N('Matrix')));
          const fm: Mat = m instanceof PDFArray && m.size() === 6 ? (m.asArray().map((q) => numOf(this.doc, q) ?? 0) as Mat) : IDENTITY;
          this.parse(fbytes, fres, xref, mul(fm, gs.ctm), depth + 1);
          break;
        }
        // --- tracciati ---
        case 'm': {
          if (pathS < 0) pathS = start;
          const p0 = pt(v[0], v[1]);
          cur = { s: start, e: op.e, box: emptyBox(), owner: null, acc: new ContourAcc(...p0) };
          path.push(cur);
          addPt(cur.box, ...p0);
          break;
        }
        case 'l': case 'c': case 'v': case 'y': {
          if (!cur) { if (pathS < 0) pathS = start; cur = { s: start, e: op.e, box: emptyBox(), owner: null, acc: null }; path.push(cur); }
          const ps: [number, number][] = [];
          for (let k = 0; k + 1 < v.length; k += 2) { const q = pt(v[k], v[k + 1]); ps.push(q); addPt(cur.box, ...q); }
          const a = cur.acc;
          if (a) {
            if (op.v === 'l' && ps.length >= 1) a.line(...ps[0]);
            else if (op.v === 'c' && ps.length >= 3) a.cubic(...ps[0], ...ps[1], ...ps[2]);
            else if (op.v === 'v' && ps.length >= 2) a.cubic(a.lx, a.ly, ...ps[0], ...ps[1]);
            else if (op.v === 'y' && ps.length >= 2) a.cubic(...ps[0], ...ps[1], ...ps[1]);
          }
          cur.e = op.e;
          break;
        }
        case 'h': if (cur) { cur.e = op.e; cur.acc?.line(cur.acc.sx, cur.acc.sy); } break;
        case 're': {
          if (pathS < 0) pathS = start;
          const r: SubPath = { s: start, e: op.e, box: emptyBox(), owner: null, acc: null };
          const corners = [[v[0], v[1]], [v[0] + v[2], v[1]], [v[0] + v[2], v[1] + v[3]], [v[0], v[1] + v[3]]].map(([x, y]) => pt(x, y));
          for (const q of corners) addPt(r.box, ...q);
          r.acc = new ContourAcc(...corners[0]);
          for (const q of corners.slice(1)) r.acc.line(...q);
          path.push(r);
          cur = null;
          break;
        }
        case 'f': case 'F': case 'f*':
          if (path.length) this.blocks.push({ si, pathS, fillS: op.s, fillE: op.e, ctm: gs.ctm, subs: path });
          path = []; cur = null; pathS = -1;
          break;
        case 'n': case 'S': case 's': case 'B': case 'B*': case 'b': case 'b*':
          path = []; cur = null; pathS = -1;
          break;
        // --- testo ---
        case 'BT': tm = tlm = IDENTITY; tmKnown = true; break;
        case 'Tf': if (args.length >= 2 && args[0].t === 'name') { gs.font = args[0].v; gs.tfs = v[1]; } break;
        case 'Tc': gs.tc = v[0]; break;
        case 'Tw': gs.tw = v[0]; break;
        case 'Tz': gs.th = v[0] / 100; break;
        case 'TL': gs.tl = v[0]; break;
        case 'Ts': gs.ts = v[0]; break;
        case 'Td': td(v[0], v[1]); break;
        case 'TD': gs.tl = -v[1]; td(v[0], v[1]); break;
        case 'Tm': if (v.length === 6) { tm = tlm = v as Mat; tmKnown = true; } break;
        case 'T*': td(0, -gs.tl); break;
        case 'Tj': case 'TJ': case "'": case '"': {
          if (op.v === "'" || op.v === '"') {
            if (op.v === '"') { gs.tw = v[0]; gs.tc = v[1]; }
            td(0, -gs.tl);
          }
          const t3 = t3ByRes.get(gs.font);
          const last = args[args.length - 1];
          if (!t3 || !last) { tmKnown = false; break; }
          const elems: Tok[] = op.v === 'TJ' ? textOf(last) : [last];
          const so: ShowOp = {
            si, s: start, e: op.e, items: [], tm0: tm, ctm: gs.ctm,
            tfs: gs.tfs, th: gs.th, ts: gs.ts, tc: gs.tc, tw: gs.tw, fontRes: gs.font,
            replaceable: tmKnown && (op.v === 'Tj' || op.v === 'TJ') && gs.tfs !== 0 && gs.th !== 0,
          };
          let acc = 0;
          const tbase = mul(tm, gs.ctm);
          for (const el of elems) {
            if (el.t === 'num') { so.items.push({ n: el.v }); acc -= (el.v / 1000) * gs.tfs * gs.th; continue; }
            if (el.t !== 'str') continue;
            for (const code of el.v) {
              const g = t3.glyphs.get(code);
              const w0 = g?.w ?? t3.widths.get(code) ?? 0;
              const adv = (w0 * gs.tfs + gs.tc + (code === 32 ? gs.tw : 0)) * gs.th;
              const trm = mul([gs.tfs * gs.th, 0, 0, gs.tfs, 0, gs.ts], mul([1, 0, 0, 1, acc, 0], tbase));
              const gi: GlyphInst = {
                op: so, code, g: g ?? { code, w: w0, ink: null, uni: '' }, acc, adv,
                box: g?.ink ? boxOf(trm, ...g.ink) : null,
                em: Math.hypot(trm[2], trm[3]),
                match: null, subs: [], block: null, replaced: false, cands: [],
              };
              so.items.push({ glyph: gi });
              this.glyphs.push(gi);
              acc += adv;
            }
          }
          this.ops.push(so);
          tm = mul([1, 0, 0, 1, acc, 0], tm);
          break;
        }
      }
    });
  }

  /**
   * Associa i sottotracciati ai glifi, misura la forma reale di ogni glifo dai tracciati
   * e cerca il glifo corrispondente nei font forniti.
   */
  associate() {
    const CELL = 24;
    const grid = new Map<string, GlyphInst[]>();
    const blank = (g: GlyphInst) => !g.g.uni.replace(/[\s\u00a0\u2028\u2029\u200b]/g, '');
    const inked = this.glyphs.filter((g) => g.box && g.op.replaceable && !blank(g));
    for (const g of inked) {
      const b = g.box!, tol = g.em * 0.08;
      for (let x = Math.floor((b.x0 - tol) / CELL); x <= Math.floor((b.x1 + tol) / CELL); x++)
        for (let y = Math.floor((b.y0 - tol) / CELL); y <= Math.floor((b.y1 + tol) / CELL); y++) {
          const k = `${x},${y}`;
          if (!grid.has(k)) grid.set(k, []);
          grid.get(k)!.push(g);
        }
    }
    const subBlock = new Map<SubPath, Block>();
    for (const blk of this.blocks) {
      for (const sp of blk.subs) {
        subBlock.set(sp, blk);
        // i "moveto" isolati che Figma inserisce tra i glifi non disegnano nulla
        if (sp.box.x1 - sp.box.x0 < 1e-3 && sp.box.y1 - sp.box.y0 < 1e-3) continue;
        const cx = (sp.box.x0 + sp.box.x1) / 2, cy = (sp.box.y0 + sp.box.y1) / 2;
        let best: GlyphInst | null = null, bestD = Infinity;
        for (const g of grid.get(`${Math.floor(cx / CELL)},${Math.floor(cy / CELL)}`) ?? []) {
          const b = g.box!, tol = g.em * 0.08;
          if (sp.box.x0 < b.x0 - tol || sp.box.x1 > b.x1 + tol || sp.box.y0 < b.y0 - tol || sp.box.y1 > b.y1 + tol) continue;
          const d = Math.hypot(cx - (b.x0 + b.x1) / 2, cy - (b.y0 + b.y1) / 2);
          if (d < bestD) { bestD = d; best = g; }
        }
        if (best) { sp.owner = best; best.subs.push(sp); }
      }
    }

    // misura la forma di un insieme di sottotracciati nello spazio del glifo
    const measure = (g: GlyphInst, subs: SubPath[]) => {
      const u = emptyBox();
      for (const s of subs) { addPt(u, s.box.x0, s.box.y0); addPt(u, s.box.x1, s.box.y1); }
      // bordi orizzontali e linea di base devono coincidere; l'altezza dichiarata da Figma
      // è spesso approssimata per eccesso, quindi in alto basta che il disegno stia dentro
      const tol = g.em * 0.03 + 0.05;
      const b = g.box!;
      const geomOk = Math.abs(u.x0 - b.x0) <= tol && Math.abs(u.x1 - b.x1) <= tol && Math.abs(u.y0 - b.y0) <= tol
        && u.y1 <= b.y1 + tol && u.y1 > b.y0;
      const trm = this.trmOf(g);
      const inv = trm && invert(trm);
      if (!geomOk || !inv) return null;
      const gb = boxOf(inv, u.x0, u.y0, u.x1, u.y1);
      const measured: [number, number, number, number] = [gb.x0, gb.y0, gb.x1, gb.y1];
      let area: number | undefined;
      const contours = subs.filter((s) => s.acc).map((s) => s.acc!.done());
      const det = Math.abs(trm![0] * trm![3] - trm![1] * trm![2]);
      if (contours.length === subs.length && det > 0) area = netArea(contours) / det;
      return { measured, cands: this.matcher.matches({ ...g.g, ink: measured, area, topLoose: false }) };
    };
    // Altri disegni possono cadere nel riquadro di un glifo (la sottolineatura dei link, che Figma
    // interrompe attorno alle discendenti, o forme decorative sovrapposte al testo): se l'insieme
    // completo non corrisponde si prova con un solo blocco e togliendo fino a due sottotracciati.
    // Quelli esclusi restano disegnati; la forma rimasta deve comunque coincidere col glifo del font.
    const subsets = function* (subs: SubPath[]): Generator<SubPath[]> {
      yield subs;
      const n = subs.length;
      if (n < 2 || n > 8) return;
      for (let i = 0; i < n; i++) yield subs.filter((_, k) => k !== i);
      if (n < 3) return;
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) yield subs.filter((_, k) => k !== i && k !== j);
    };

    for (const g of inked) {
      const blocks = new Set(g.subs.map((s) => subBlock.get(s)!));
      let measured: [number, number, number, number] | null = null;
      let chosen: SubPath[] = [];
      const groups = [...blocks].map((blk) => g.subs.filter((s) => subBlock.get(s) === blk)).sort((a, b) => b.length - a.length);
      search: for (const group of groups) {
        for (const subs of subsets(group)) {
          const r = measure(g, subs);
          if (r && !measured) measured = r.measured;
          if (r?.cands.length) { measured = r.measured; g.cands = r.cands; chosen = subs; break search; }
        }
      }
      if (FORCE.dump && (!measured || !g.cands.length || FORCE.all) && FORCE.dump-- > 0) console.log('GLYPH', JSON.stringify({ uni: g.g.uni, w: g.g.w, measured, blocks: blocks.size, subs: g.subs.length, used: chosen.length, m: g.cands.map((x) => x.lf.key) }));
      for (const s of g.subs) if (!chosen.includes(s)) s.owner = null;
      g.subs = chosen;
      if (chosen.length) g.block = subBlock.get(chosen[0])!;
    }

    // Coerenza: un font è accettato in una riga solo se più glifi lo confermano.
    // Evita che forme semplici identiche in molti font (es. un "3") vengano attribuite al font sbagliato.
    const opCount = new Map<ShowOp, Map<LoadedFont, number>>();
    const opInked = new Map<ShowOp, number>();
    for (const g of inked) {
      opInked.set(g.op, (opInked.get(g.op) ?? 0) + 1);
      const m = opCount.get(g.op) ?? new Map<LoadedFont, number>();
      for (const c of new Set(g.cands.map((x) => x.lf))) m.set(c, (m.get(c) ?? 0) + 1);
      opCount.set(g.op, m);
    }
    const docStrong = new Map<LoadedFont, number>();
    for (const m of opCount.values()) for (const [lf, n] of m) if (n >= 3) docStrong.set(lf, (docStrong.get(lf) ?? 0) + n);
    const accepted = (op: ShowOp, lf: LoadedFont) => {
      const n = opCount.get(op)?.get(lf) ?? 0;
      if (FORCE.on) return n > 0;
      return n >= 3 || ((docStrong.get(lf) ?? 0) >= 30 && n / (opInked.get(op) ?? 1) >= 0.5);
    };
    for (const g of inked) {
      const ok = g.cands.filter((c) => accepted(g.op, c.lf));
      ok.sort((a, b) => (opCount.get(g.op)!.get(b.lf)! - opCount.get(g.op)!.get(a.lf)!) || a.score - b.score);
      if (ok.length && g.block) { g.match = ok[0]; g.replaced = true; }
      else { for (const s of g.subs) s.owner = null; g.subs = []; g.block = null; }
    }
    // spazi e glifi senza inchiostro: seguono il glifo sostituito precedente nello stesso operatore
    for (const op of this.ops) {
      let prev: GlyphInst | null = null;
      for (const it of op.items) {
        if (!('glyph' in it)) continue;
        const g = it.glyph;
        if (g.replaced) { prev = g; continue; }
        if (!blank(g) || !prev || !op.replaceable || !g.g.uni) continue;
        const m = this.matcher.matches(g.g).find((x) => x.lf === prev!.match!.lf);
        if (m) { g.match = m; g.replaced = true; g.block = prev.block; }
      }
    }
  }

  private trmOf(g: GlyphInst): Mat | null {
    const op = g.op;
    return mul([op.tfs * op.th, 0, 0, op.tfs, 0, op.ts], mul([1, 0, 0, 1, g.acc, 0], mul(op.tm0, op.ctm)));
  }

  /** Restituisce i nuovi contenuti dei flussi modificati (indice flusso -> byte) */
  rewrite(fontFor: (lf: LoadedFont, res: PDFDict) => { res: string; ef: EmbeddedFont }): Map<number, Uint8Array> {
    const result = new Map<number, Uint8Array>();
    if (!this.glyphs.some((g) => g.replaced)) return result;
    const edits = this.streams.map(() => [] as { s: number; e: number; text: string; order: number }[]);
    let order = 0;

    // 1) testo invisibile: i glifi sostituiti diventano spostamenti numerici equivalenti
    for (const op of this.ops) {
      if (!op.items.some((it) => 'glyph' in it && it.glyph.replaced)) continue;
      const parts: string[] = [];
      let pendingNum = 0, run: number[] = [];
      const flushRun = () => { if (run.length) { parts.push(pdfLiteral(run)); run = []; } };
      const flushNum = () => { if (Math.abs(pendingNum) > 1e-6) parts.push(fmtNum(pendingNum)); pendingNum = 0; };
      for (const it of op.items) {
        if ('n' in it) { flushRun(); pendingNum += it.n; continue; }
        const g = it.glyph;
        if (g.replaced) { flushRun(); pendingNum += (-g.adv * 1000) / (op.tfs * op.th); }
        else { flushNum(); run.push(g.code); }
      }
      flushRun(); flushNum();
      edits[op.si].push({ s: op.s, e: op.e, text: `[${parts.join(' ')}] TJ`, order: order++ });
    }

    // 2) tracciati: rimossi i sottotracciati dei glifi sostituiti, e al loro posto testo reale
    for (const blk of this.blocks) {
      const glyphs = this.glyphs.filter((g) => g.replaced && g.block === blk);
      if (!glyphs.length) continue;
      const removed = blk.subs.filter((s) => s.owner?.replaced);
      const degenerate = (sp: SubPath) => sp.box.x1 - sp.box.x0 < 1e-3 && sp.box.y1 - sp.box.y0 < 1e-3;
      const text = this.emitText(blk, glyphs, (lf) => fontFor(lf, this.streams[blk.si].res));
      if (blk.subs.every((sp) => sp.owner?.replaced || degenerate(sp))) {
        edits[blk.si].push({ s: blk.pathS, e: blk.fillE, text, order: order++ });
      } else {
        for (const s of removed) edits[blk.si].push({ s: s.s, e: s.e, text: '', order: order++ });
        edits[blk.si].push({ s: blk.fillE, e: blk.fillE, text: '\n' + text, order: order++ });
      }
    }

    const enc = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255);
    edits.forEach((list, si) => {
      if (!list.length) return;
      const bytes = this.streams[si].bytes;
      list.sort((a, b) => a.s - b.s || a.order - b.order);
      const chunks: Uint8Array[] = [];
      let pos = 0;
      for (const ed of list) {
        if (ed.s < pos) continue; // sovrapposizione inattesa: si salta
        chunks.push(bytes.subarray(pos, ed.s), enc(ed.text));
        pos = ed.e;
      }
      chunks.push(bytes.subarray(pos));
      const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
      let o = 0;
      for (const c of chunks) { out.set(c, o); o += c.length; }
      result.set(si, out);
    });
    return result;
  }

  private emitText(blk: Block, glyphs: GlyphInst[], fontFor: (lf: LoadedFont) => { res: string; ef: EmbeddedFont }) {
    const inv = invert(blk.ctm) ?? IDENTITY;
    // Il testo fa da maschera (modo 7) e la si riempie con un rettangolo: i visualizzatori di macOS
    // (Anteprima, Safari) ispessiscono il testo pieno con l'ammorbidimento dei font, mentre un
    // riempimento resta identico ai tracciati di Figma. Il testo resta selezionabile e ricercabile.
    const area = emptyBox();
    for (const g of glyphs) for (const sp of g.subs) { addPt(area, sp.box.x0, sp.box.y0); addPt(area, sp.box.x1, sp.box.y1); }
    const pad = Math.max(...glyphs.map((g) => g.em)) * 0.25;
    const r = boxOf(inv, area.x0 - pad, area.y0 - pad, area.x1 + pad, area.y1 + pad);
    let out = 'q\nBT\n7 Tr 0 Tc 0 Tw\n';
    const segs: GlyphInst[][] = [];
    for (const g of glyphs) {
      const last = segs[segs.length - 1];
      if (last && last[0].op === g.op && last[0].match!.lf === g.match!.lf) last.push(g);
      else segs.push([g]);
    }
    for (const seg of segs) {
      const op = seg[0].op;
      const { res, ef } = fontFor(seg[0].match!.lf);
      // posizione reale: origine nel livello invisibile + spostamento misurato del disegno di Figma
      const pos = (g: GlyphInst) => g.acc + g.match!.dx * op.tfs * op.th;
      const tmRel = mul(mul([1, 0, 0, 1, pos(seg[0]), 0], op.tm0), mul(op.ctm, inv));
      const parts: string[] = [];
      for (let k = 0; k < seg.length; k++) {
        const g = seg[k];
        const id = ef.use(g.match!.gid, g.g.uni);
        parts.push(`<${id.toString(16).padStart(4, '0')}>`);
        if (k + 1 < seg.length) {
          const desired = pos(seg[k + 1]) - pos(g);
          const def = (ef.width(id) / 1000) * op.tfs * op.th;
          const n = ((def - desired) * 1000) / (op.tfs * op.th);
          if (Math.abs(n) > 1e-4) parts.push(fmtNum(n));
        }
      }
      out += `/${res} ${fmtNum(op.tfs)} Tf ${fmtNum(op.th * 100)} Tz ${fmtNum(op.ts)} Ts ${tmRel.map(fmtNum).join(' ')} Tm\n[${parts.join('')}] TJ\n`;
    }
    return out + `ET\n${[r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0].map(fmtNum).join(' ')} re f\nQ\n`;
  }
}

// ---------------------------------------------------------------------------
// Entrata principale
// ---------------------------------------------------------------------------
export async function embedRealFonts(doc: PDFDocument, fonts: LoadedFont[], onProgress?: (done: number, total: number) => void): Promise<FontReport> {
  const report: FontReport = { replaced: 0, kept: 0, used: new Map() };
  if (!fonts.length) return report;
  const ctx = doc.context;
  fonts = [...fonts, ...deriveInstances(doc, fonts)];
  const matcher = new Matcher(fonts);
  const t3Cache = new Map<string, T3Font | null>();
  const embedded = new Map<LoadedFont, EmbeddedFont>();

  const t3For = (res: PDFDict | undefined) => {
    const map = new Map<string, T3Font>();
    const fdict = res ? lookup(doc, res.get(N('Font'))) : undefined;
    if (!(fdict instanceof PDFDict)) return map;
    for (const [name, ref] of fdict.entries()) {
      const f = lookup(doc, ref);
      if (!(f instanceof PDFDict) || f.get(N('Subtype')) !== N('Type3')) continue;
      const key = ref instanceof PDFRef ? ref.toString() : name.toString() + Math.random();
      if (!t3Cache.has(key)) t3Cache.set(key, analyzeType3(doc, f));
      const t3 = t3Cache.get(key);
      if (t3) map.set(name.decodeText(), t3);
    }
    return map;
  };

  const fontFor = (lf: LoadedFont, res: PDFDict) => {
    let ef = embedded.get(lf);
    if (!ef) { ef = new EmbeddedFont(doc, lf); embedded.set(lf, ef); }
    let fd = lookup(doc, res.get(N('Font')));
    if (!(fd instanceof PDFDict)) { fd = ctx.obj({}); res.set(N('Font'), fd); }
    const fdict = fd as PDFDict;
    for (const [k, v] of fdict.entries()) if (v === ef.ref) return { res: k.decodeText(), ef };
    let i = 1;
    while (fdict.get(N(`RF${i}`))) i++;
    fdict.set(N(`RF${i}`), ef.ref);
    return { res: `RF${i}`, ef };
  };

  // quante volte viene invocato ogni Form: si "entra" solo in quelli usati una volta
  const formUses = new Map<string, number>();
  const countUses = (res: PDFObject | undefined) => {
    const x = res instanceof PDFDict ? lookup(doc, res.get(N('XObject'))) : undefined;
    if (!(x instanceof PDFDict)) return;
    for (const [, v] of x.entries()) if (v instanceof PDFRef) formUses.set(v.toString(), (formUses.get(v.toString()) ?? 0) + 1);
  };
  const pages = doc.getPages();
  for (const p of pages) countUses(p.node.Resources());
  const allForms = ctx.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFStream && o.dict.get(N('Subtype')) === N('Form')) as [PDFRef, PDFStream][];
  for (const [, f] of allForms) countUses(lookup(doc, f.dict.get(N('Resources'))));
  const expandable = (r: PDFRef) => formUses.get(r.toString()) === 1;

  const handled = new Set<string>();
  const run = (bytes: Uint8Array, res: PDFDict, ref: PDFRef | null) => {
    const rw = new Rewriter(doc, t3For, matcher, expandable);
    rw.parse(bytes, res, ref);
    rw.streams.forEach((s) => s.ref && handled.add(s.ref.toString()));
    rw.associate();
    const out = rw.rewrite(fontFor);
    for (const g of rw.glyphs) {
      if (g.replaced) {
        report.replaced++;
        const k = `${g.match!.lf.family} ${g.match!.lf.style}`;
        report.used.set(k, (report.used.get(k) ?? 0) + 1);
      } else if (g.box) report.kept++;
    }
    return { rw, out };
  };
  const writeForm = (ref: PDFRef, bytes: Uint8Array) => {
    const form = ctx.lookup(ref) as PDFStream;
    const dict: Record<string, PDFObject> = {};
    for (const [k, v] of form.dict.entries()) {
      const name = k.decodeText();
      if (!['Filter', 'DecodeParms', 'Length'].includes(name)) dict[name] = v;
    }
    ctx.assign(ref, ctx.flateStream(bytes, dict as any));
  };

  const total = pages.length + allForms.length;
  let done = 0;
  for (const page of pages) {
    onProgress?.(done++, total);
    const res = page.node.Resources();
    const contents = page.node.Contents();
    if (!res || !contents) continue;
    const refs: PDFRef[] = [];
    const parts: Uint8Array[] = [];
    if (contents instanceof PDFArray) {
      for (const r of contents.asArray()) {
        if (r instanceof PDFRef) refs.push(r);
        const b = streamBytes(lookup(doc, r));
        if (b) parts.push(b);
      }
    } else {
      const b = streamBytes(contents);
      if (b) parts.push(b);
    }
    const all = new Uint8Array(parts.reduce((n, p) => n + p.length + 1, 0));
    let o = 0;
    for (const p of parts) { all.set(p, o); o += p.length; all[o++] = 10; }
    const { rw, out } = run(all, res, null);
    for (const [si, bytes] of out) {
      const st = rw.streams[si];
      if (st.ref) { writeForm(st.ref, bytes); continue; }
      const ref = ctx.register(ctx.flateStream(bytes));
      const old = page.node.get(N('Contents'));
      page.node.set(N('Contents'), ref);
      if (old instanceof PDFRef) refs.push(old);
      for (const r of refs) ctx.delete(r);
    }
  }

  // Form non raggiunti dalle pagine (o usati più volte): trattati da soli
  for (const [ref, form] of allForms) {
    onProgress?.(done++, total);
    if (handled.has(ref.toString())) continue;
    const res = lookup(doc, form.dict.get(N('Resources')));
    const bytes = streamBytes(form);
    if (!(res instanceof PDFDict) || !bytes) continue;
    const { rw, out } = run(bytes, res, ref);
    for (const [si, b] of out) if (rw.streams[si].ref) writeForm(rw.streams[si].ref!, b);
  }

  for (const ef of embedded.values()) await ef.write(doc);
  onProgress?.(total, total);
  return report;
}
