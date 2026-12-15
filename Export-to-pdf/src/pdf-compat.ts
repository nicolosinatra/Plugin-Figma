// Compatibilità con Anteprima/Safari (Core Graphics) quando le pagine di Figma vengono scalate.
//
// 1) Riempimenti con sfumatura (/Pattern cs /Pn scn … f): Core Graphics sbaglia la scala delle
//    sfumature sotto una maschera morbida se la pagina è scalata con "cm"; inoltre, sul content
//    stream della pagina, lo spazio del pattern è quello predefinito della pagina e ignora la
//    scala aggiunta da noi (in qualsiasi lettore). Il riempimento diventa l'equivalente
//    "tracciato come ritaglio + sh" con la matrice del pattern resa esplicita.
// 2) Pagine ridotte: Core Graphics ritaglia le maschere morbide al MediaBox trasformato dalla
//    CTM (non al MediaBox della pagina): con la pagina scalata a 0,5 resta visibile un quarto.
//    Il MediaBox resta grande come la pagina originale e il formato scelto va nel CropBox.

import { PDFArray, PDFDict, PDFDocument, PDFName, PDFObject, PDFPage, PDFRef, PDFStream } from 'pdf-lib';
import { fmtNum, IDENTITY, interpret, invert, Mat, mul } from './content';
import { lookup, num, streamBytes } from './pdf-optimize';

const N = (s: string) => PDFName.of(s);

/**
 * Sostituisce il contenuto di una pagina con un unico stream. I vecchi stream si eliminano solo se
 * nessun'altra pagina li usa: pdf-lib condivide tra tutte le pagine scalate gli stream "q" e "Q".
 */
export function replacePageContents(doc: PDFDocument, page: PDFPage, bytes: Uint8Array) {
  const ctx = doc.context;
  const old = page.node.get(N('Contents'));
  const oldRefs = old instanceof PDFRef ? [old] : old instanceof PDFArray ? old.asArray().filter((r): r is PDFRef => r instanceof PDFRef) : [];
  page.node.set(N('Contents'), ctx.register(ctx.flateStream(bytes)));
  if (!oldRefs.length) return;
  const used = new Set<string>();
  for (const p of doc.getPages()) {
    const c = p.node.get(N('Contents'));
    const cc = c instanceof PDFRef ? ctx.lookup(c) : c;
    for (const r of cc instanceof PDFArray ? cc.asArray() : [c]) if (r instanceof PDFRef) used.add(r.toString());
  }
  for (const r of oldRefs) if (!used.has(r.toString())) ctx.delete(r);
}

/** Scala la pagina al formato richiesto in modo che Anteprima la mostri come gli altri lettori */
export function fitPage(page: PDFPage, width: number, height: number) {
  const W = page.getWidth(), H = page.getHeight();
  const sx = width / W, sy = height / H;
  if (Math.abs(sx - 1) < 1e-3 && Math.abs(sy - 1) < 1e-3) return;
  page.scale(sx, sy);
  if (sx < 1 || sy < 1) {
    page.setMediaBox(0, 0, Math.max(W, width), Math.max(H, height));
    page.setCropBox(0, 0, width, height);
  }
}

/** Unisce i content stream della pagina in un unico buffer */
function pageContentBytes(doc: PDFDocument, page: PDFPage): Uint8Array | null {
  const contents = page.node.Contents();
  if (!contents) return null;
  const parts: Uint8Array[] = [];
  for (const r of contents instanceof PDFArray ? contents.asArray() : [page.node.get(N('Contents'))!]) {
    const b = streamBytes(lookup(doc, r));
    if (b) parts.push(b);
  }
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length + 1, 0));
  let o = 0;
  for (const p of parts) { all.set(p, o); o += p.length; all[o++] = 10; }
  return all;
}

/** Riscrive uno stream (form o pattern) tenendone il dizionario, compresso con Flate */
function writeStream(doc: PDFDocument, ref: PDFRef, bytes: Uint8Array) {
  const ctx = doc.context;
  const s = ctx.lookup(ref) as PDFStream;
  const dict: Record<string, PDFObject> = {};
  for (const [k, v] of s.dict.entries()) if (!['Filter', 'DecodeParms', 'Length'].includes(k.decodeText())) dict[k.decodeText()] = v;
  ctx.assign(ref, ctx.flateStream(bytes, dict as any));
}

/** Applica le modifiche [s, e) → text a un buffer */
function applyEdits(bytes: Uint8Array, edits: { s: number; e: number; text: string }[]): Uint8Array {
  edits.sort((a, b) => a.s - b.s || (a.e - a.s) - (b.e - b.s));
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let pos = 0;
  for (const e of edits) { chunks.push(bytes.subarray(pos, e.s), enc.encode(e.text)); pos = e.e; }
  chunks.push(bytes.subarray(pos));
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

/**
 * Appiattimento: mette l'immagine dello sfondo raster al posto del rettangolo segnaposto
 * (tinta `marker`) che il plugin ha esportato con Figma. Il segnaposto può stare nel contenuto
 * della pagina o in un form; l'immagine prende lo spazio colore del gruppo di trasparenza
 * della pagina, cioè il profilo del documento in cui Figma ha esportato il PNG.
 * Va chiamata prima di fitPage. Restituisce false se il segnaposto non c'è.
 */
export async function placeFlatImage(doc: PDFDocument, page: PDFPage, png: Uint8Array, marker: { r: number; g: number; b: number }): Promise<boolean> {
  const ctx = doc.context;
  const img = await doc.embedPng(png);
  await img.embed();
  const group = lookup(doc, page.node.get(N('Group')));
  const cs = group instanceof PDFDict ? group.get(N('CS')) : undefined;
  const imgStream = ctx.lookup(img.ref);
  if (cs && imgStream instanceof PDFStream) imgStream.dict.set(N('ColorSpace'), cs);

  const want = [marker.r, marker.g, marker.b];
  /** modifica il contenuto se contiene il segnaposto; restituisce i byte nuovi */
  const rewrite = (bytes: Uint8Array, res: PDFDict): Uint8Array | null => {
    let xo = lookup(doc, res.get(N('XObject')));
    let name = 'FlatBg';
    if (xo instanceof PDFDict) { let i = 1; while ((xo as PDFDict).get(N(name))) name = `FlatBg${i++}`; }
    type St = { ctm: Mat; armed: boolean };
    let st: St = { ctm: IDENTITY, armed: false };
    const stack: St[] = [];
    let pathStart = -1;
    let box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    const add = (x: number, y: number) => { box.x0 = Math.min(box.x0, x); box.y0 = Math.min(box.y0, y); box.x1 = Math.max(box.x1, x); box.y1 = Math.max(box.y1, y); };
    const edits: { s: number; e: number; text: string }[] = [];
    interpret(bytes, (op, args) => {
      const o = op.v;
      const nums = args.filter((t) => t.t === 'num').map((t) => (t as { v: number }).v);
      if (o === 'q') { stack.push({ ...st }); return; }
      if (o === 'Q') { st = stack.pop() ?? st; return; }
      if (o === 'cm') { if (nums.length === 6) st.ctm = mul(nums as Mat, st.ctm); return; }
      if (o === 'sc' || o === 'scn' || o === 'rg') {
        st.armed = !edits.length && nums.length === 3 && args.length === 3 && nums.every((v, i) => Math.abs(v - want[i]) < 0.002);
        return;
      }
      if (o === 'g' || o === 'k' || o === 'cs') { st.armed = false; return; }
      if (PATH_OPS.has(o)) {
        if (pathStart < 0) { pathStart = (args[0] ?? op).s; box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }; }
        if (o === 're' && nums.length === 4) { add(nums[0], nums[1]); add(nums[0] + nums[2], nums[1] + nums[3]); }
        else for (let i = 0; i + 1 < nums.length; i += 2) add(nums[i], nums[i + 1]);
        return;
      }
      if (PAINT_OPS.has(o)) {
        if ((o === 'f' || o === 'F' || o === 'f*') && st.armed && pathStart >= 0 && box.x1 > box.x0 && box.y1 > box.y0) {
          // l'immagine va dritta nello spazio della pagina anche se il form è ribaltato
          const fx = st.ctm[0] < 0, fy = st.ctm[3] < 0;
          const w = box.x1 - box.x0, h = box.y1 - box.y0;
          const m = [fx ? -w : w, 0, 0, fy ? -h : h, fx ? box.x1 : box.x0, fy ? box.y1 : box.y0];
          edits.push({ s: pathStart, e: pathStart, text: 'q ' });
          edits.push({ s: op.s, e: op.e, text: `${o === 'f*' ? 'W*' : 'W'} n ${m.map(fmtNum).join(' ')} cm /${name} Do Q` });
          st.armed = false;
        }
        pathStart = -1;
      }
    });
    if (!edits.length) return null;
    if (!(xo instanceof PDFDict)) { xo = ctx.obj({}); res.set(N('XObject'), xo); }
    (xo as PDFDict).set(N(name), img.ref);
    return applyEdits(bytes, edits);
  };

  const res = page.node.Resources();
  const content = pageContentBytes(doc, page);
  if (res && content) {
    const out = rewrite(content, res);
    if (out) { replacePageContents(doc, page, out); return true; }
  }
  // form usati dalla pagina (non quelli delle maschere, che non sono disegnati)
  const seen = new Set<string>();
  const visit = (r: PDFDict | undefined): boolean => {
    const xo = r && lookup(doc, r.get(N('XObject')));
    if (!(xo instanceof PDFDict)) return false;
    for (const [, v] of xo.entries()) {
      if (!(v instanceof PDFRef) || seen.has(v.toString())) continue;
      seen.add(v.toString());
      const f = ctx.lookup(v);
      if (!(f instanceof PDFStream) || f.dict.get(N('Subtype')) !== N('Form')) continue;
      const fr = lookup(doc, f.dict.get(N('Resources')));
      const bytes = streamBytes(f);
      if (fr instanceof PDFDict && bytes) {
        const out = rewrite(bytes, fr);
        if (out) { writeStream(doc, v, out); return true; }
        if (visit(fr)) return true;
      }
    }
    return false;
  };
  return visit(res);
}

const PATH_OPS = new Set(['m', 'l', 'c', 'v', 'y', 'h', 're']);
const PAINT_OPS = new Set(['f', 'F', 'f*', 'S', 's', 'B', 'B*', 'b', 'b*', 'n']);

/** Riscrive i riempimenti con pattern di sfumatura in tutte le pagine e in tutti i form */
export function patternFillsToShadings(doc: PDFDocument) {
  const ctx = doc.context;
  let count = 0;

  const rewrite = (bytes: Uint8Array, res: PDFDict): Uint8Array | null => {
    const patterns = lookup(doc, res.get(N('Pattern')));
    if (!(patterns instanceof PDFDict)) return null;
    const csDict = lookup(doc, res.get(N('ColorSpace')));
    const isPatternCS = (name: string) => {
      if (name === 'Pattern') return true;
      const cs = csDict instanceof PDFDict ? lookup(doc, csDict.get(N(name))) : undefined;
      return cs === N('Pattern') || (cs instanceof PDFArray && lookup(doc, cs.get(0)) === N('Pattern'));
    };
    const shadingName = new Map<string, string>();
    const nameFor = (pat: string, sh: PDFObject) => {
      let n = shadingName.get(pat);
      if (n) return n;
      let shd = lookup(doc, res.get(N('Shading')));
      if (!(shd instanceof PDFDict)) { shd = ctx.obj({}); res.set(N('Shading'), shd); }
      const d = shd as PDFDict;
      let i = 1;
      while (d.get(N(`PSh${i}`))) i++;
      n = `PSh${i}`;
      d.set(N(n), sh);
      shadingName.set(pat, n);
      return n;
    };
    /** matrice e sfumatura di un pattern di tipo 2 convertibile */
    const info = (name: string) => {
      const p = lookup(doc, patterns.get(N(name)));
      if (!(p instanceof PDFDict) || num(doc, p.get(N('PatternType'))) !== 2 || p.get(N('ExtGState'))) return null;
      const sh = p.get(N('Shading'));
      const shd = lookup(doc, sh);
      const sd = shd instanceof PDFStream ? shd.dict : shd instanceof PDFDict ? shd : null;
      if (!sh || !sd || sd.get(N('Background'))) return null; // lo sfondo vale solo per i pattern
      const m = lookup(doc, p.get(N('Matrix')));
      const M: Mat = m instanceof PDFArray && m.size() === 6 ? (m.asArray().map((v) => num(doc, v) ?? 0) as Mat) : IDENTITY;
      return { M, sh };
    };

    type St = { ctm: Mat; pattern: string | null; patternCS: boolean };
    let st: St = { ctm: IDENTITY, pattern: null, patternCS: false };
    const stack: St[] = [];
    let pathStart = -1;
    let clipped = false;
    const edits: { s: number; e: number; text: string }[] = [];
    interpret(bytes, (op, args) => {
      const o = op.v;
      if (o === 'q') { stack.push({ ...st }); return; }
      if (o === 'Q') { st = stack.pop() ?? st; return; }
      if (o === 'cm') {
        const a = args.filter((t) => t.t === 'num').map((t) => (t as { v: number }).v);
        if (a.length === 6) st.ctm = mul(a as Mat, st.ctm);
        return;
      }
      if (o === 'cs') { const t = args[args.length - 1]; st.patternCS = t?.t === 'name' && isPatternCS(t.v); st.pattern = null; return; }
      if (o === 'g' || o === 'rg' || o === 'k') { st.patternCS = false; st.pattern = null; return; }
      if (o === 'scn') { const t = args[args.length - 1]; st.pattern = st.patternCS && t?.t === 'name' ? t.v : null; return; }
      if (PATH_OPS.has(o)) { if (pathStart < 0) pathStart = (args[0] ?? op).s; return; }
      if (o === 'W' || o === 'W*') { clipped = true; return; }
      if (PAINT_OPS.has(o)) {
        if ((o === 'f' || o === 'F' || o === 'f*') && st.pattern && !clipped && pathStart >= 0) {
          const pi = info(st.pattern);
          const inv = invert(st.ctm);
          if (pi && inv) {
            const m = mul(pi.M, inv);
            edits.push({ s: pathStart, e: pathStart, text: 'q ' });
            edits.push({ s: op.s, e: op.e, text: `${o === 'f*' ? 'W*' : 'W'} n ${m.map(fmtNum).join(' ')} cm /${nameFor(st.pattern, pi.sh)} sh Q` });
            count++;
          }
        }
        pathStart = -1;
        clipped = false;
      }
    });
    return edits.length ? applyEdits(bytes, edits) : null;
  };

  for (const page of doc.getPages()) {
    const res = page.node.Resources();
    const all = pageContentBytes(doc, page);
    if (!res || !all) continue;
    const out = rewrite(all, res);
    if (out) replacePageContents(doc, page, out);
  }
  // form (anche quelli delle maschere) e pattern a tassello: lo spazio del pattern parte dal loro inizio
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFStream)) continue;
    const isForm = obj.dict.get(N('Subtype')) === N('Form');
    const isTiling = num(doc, obj.dict.get(N('PatternType'))) === 1;
    if (!isForm && !isTiling) continue;
    const res = lookup(doc, obj.dict.get(N('Resources')));
    const bytes = streamBytes(obj);
    if (!(res instanceof PDFDict) || !bytes) continue;
    const out = rewrite(bytes, res);
    if (out) writeStream(doc, ref, out);
  }
  return count;
}
