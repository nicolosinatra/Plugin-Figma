// Gestione colore come nel pannello "Output" di InDesign:
// - spazio di fusione della trasparenza: ogni pagina diventa un gruppo di trasparenza con
//   lo spazio colore dichiarato (Figma non lo scrive, e Anteprima/Quartz calcola così le
//   modalità di fusione in uno spazio diverso: es. "Luce intensa" su un gradiente vira al giallo);
// - conversione colore nel profilo di destinazione (sRGB, Display P3, Adobe RGB) di tinte piatte,
//   sfumature e immagini, intento colorimetrico relativo;
// - criterio di inclusione dei profili (incluso / non incluso = DeviceRGB).
// Ciò che non si sa convertire (profili a LUT, CMYK, sfumature a maglia…) resta col proprio
// profilo, quindi resta colorimetricamente corretto.

import {
  PDFArray, PDFDict, PDFDocument, PDFName, PDFObject, PDFRawStream, PDFRef, PDFStream,
} from 'pdf-lib';
import { fmtNum, interpret, Tok } from './content';
import { buildIcc, Converter, DestProfile, destProfile, makeConverter, parseIcc, RgbProfile, sameProfile } from './icc';
import { decodeFlatePixels, deflate, lookup, num, singleFilter, streamBytes } from './pdf-optimize';
import { canvasToBytes, makeCanvas } from './imaging';
import { replacePageContents } from './pdf-compat';

const N = (s: string) => PDFName.of(s);

export interface ColorOptions {
  conversion: 'none' | 'convert';
  destProfile: DestProfile;
  profileInclusion: 'include' | 'none';
}

export interface ColorReport {
  /** profilo usato come spazio di fusione e per i colori senza profilo */
  profile: string;
  colors: number;
  shadings: number;
  images: number;
  /** spazio di fusione della trasparenza */
  blend: string;
  /** elementi lasciati col profilo d'origine perché non convertibili */
  skipped: number;
  profilesMerged: number;
}

const refKey = (r: PDFRef) => `${r.objectNumber} ${r.generationNumber}`;

/** Unisce i profili ICC identici: Figma ne scrive una copia per ogni slide */
function dedupeProfiles(doc: PDFDocument) {
  const ctx = doc.context;
  const canon = new Map<string, PDFRef>();
  const replace = new Map<string, PDFRef>();
  const uses = new Map<string, number>();
  for (const [, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFArray) || lookup(doc, obj.get(0)) !== N('ICCBased')) continue;
    const r = obj.get(1);
    if (!(r instanceof PDFRef) || replace.has(refKey(r))) continue;
    const bytes = streamBytes(ctx.lookup(r));
    if (!bytes) continue;
    let h = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 0x01000193); }
    const key = `${bytes.length}:${h >>> 0}`;
    const first = canon.get(key);
    if (!first) canon.set(key, r);
    else if (refKey(first) !== refKey(r)) replace.set(refKey(r), first);
  }
  const fix = (a: PDFArray) => {
    if (lookup(doc, a.get(0)) !== N('ICCBased')) return;
    const r = a.get(1);
    if (!(r instanceof PDFRef)) return;
    const to = replace.get(refKey(r)) ?? r;
    a.set(1, to);
    uses.set(refKey(to), (uses.get(refKey(to)) ?? 0) + 1);
  };
  const visit = (o: PDFObject | undefined, depth = 0) => {
    if (depth > 40) return;
    if (o instanceof PDFArray) { fix(o); for (const v of o.asArray()) if (!(v instanceof PDFRef)) visit(v, depth + 1); }
    else if (o instanceof PDFDict) for (const [, v] of o.entries()) if (!(v instanceof PDFRef)) visit(v, depth + 1);
  };
  for (const [, obj] of ctx.enumerateIndirectObjects()) visit(obj instanceof PDFStream ? obj.dict : obj);
  for (const k of replace.keys()) { const [a, g] = k.split(' '); ctx.delete(PDFRef.of(+a, +g)); }
  return { merged: replace.size, uses };
}

// ---------------------------------------------------------------------------
// Funzioni PDF (per ricampionare le sfumature)
// ---------------------------------------------------------------------------
function readSamples(data: Uint8Array, bps: number, count: number) {
  const out: number[] = [];
  let bit = 0;
  for (let i = 0; i < count; i++) {
    let v = 0;
    for (let k = 0; k < bps; k++, bit++) v = (v << 1) | ((data[bit >> 3] >> (7 - (bit & 7))) & 1);
    out.push(v >>> 0);
  }
  return out;
}

type Fn = (t: number) => number[] | null;

function makeFn(doc: PDFDocument, o: PDFObject | undefined, depth = 0): Fn | null {
  o = lookup(doc, o);
  if (depth > 8) return null;
  if (o instanceof PDFArray) { // una funzione per componente
    const fs = o.asArray().map((f) => makeFn(doc, f, depth + 1));
    if (fs.some((f) => !f)) return null;
    return (t) => { const r = fs.map((f) => f!(t)); return r.some((v) => !v) ? null : r.map((v) => v![0]); };
  }
  const d = o instanceof PDFStream ? o.dict : o instanceof PDFDict ? o : null;
  if (!d) return null;
  const arr = (k: string) => { const a = lookup(doc, d.get(N(k))); return a instanceof PDFArray ? a.asArray().map((v) => num(doc, v) ?? 0) : null; };
  const dom = arr('Domain') ?? [0, 1];
  const clampT = (t: number) => Math.min(dom[1], Math.max(dom[0], t));
  const range = arr('Range');
  const clampOut = (v: number[]) => (range ? v.map((x, i) => Math.min(range[2 * i + 1], Math.max(range[2 * i], x))) : v);
  const type = num(doc, d.get(N('FunctionType')));
  if (type === 2) {
    const c0 = arr('C0') ?? [0], c1 = arr('C1') ?? [1], e = num(doc, d.get(N('N'))) ?? 1;
    return (t) => { const x = Math.pow(clampT(t), e); return clampOut(c0.map((v, i) => v + x * (c1[i] - v))); };
  }
  if (type === 3) {
    const fs = (lookup(doc, d.get(N('Functions'))) as PDFArray | undefined)?.asArray().map((f) => makeFn(doc, f, depth + 1)) ?? [];
    const bounds = arr('Bounds') ?? [];
    const encode = arr('Encode') ?? [];
    if (!fs.length || fs.some((f) => !f)) return null;
    return (t) => {
      t = clampT(t);
      let k = 0;
      while (k < bounds.length && t >= bounds[k]) k++;
      const a = k === 0 ? dom[0] : bounds[k - 1], b = k === bounds.length ? dom[1] : bounds[k];
      const e0 = encode[2 * k] ?? 0, e1 = encode[2 * k + 1] ?? 1;
      const x = b === a ? e0 : e0 + ((t - a) * (e1 - e0)) / (b - a);
      const r = fs[k]!(x);
      return r ? clampOut(r) : null;
    };
  }
  if (type === 0 && o instanceof PDFStream) {
    const size = arr('Size'), bps = num(doc, d.get(N('BitsPerSample')));
    if (!size || size.length !== 1 || !bps || !range) return null;
    const data = streamBytes(o);
    if (!data) return null;
    const m = size[0], nOut = range.length / 2;
    const enc = arr('Encode') ?? [0, m - 1];
    const dec = arr('Decode') ?? range;
    const s = readSamples(data, bps, m * nOut);
    const max = 2 ** bps - 1;
    return (t) => {
      t = clampT(t);
      const e = Math.min(m - 1, Math.max(0, enc[0] + ((t - dom[0]) * (enc[1] - enc[0])) / (dom[1] - dom[0] || 1)));
      const i = Math.min(m - 2, Math.floor(e)), f = m > 1 ? e - i : 0;
      const out: number[] = [];
      for (let c = 0; c < nOut; c++) {
        const v0 = s[Math.max(0, i) * nOut + c], v1 = s[Math.min(m - 1, i + 1) * nOut + c];
        const v = (m > 1 ? v0 + (v1 - v0) * f : v0) / max;
        out.push(dec[2 * c] + v * (dec[2 * c + 1] - dec[2 * c]));
      }
      return clampOut(out);
    };
  }
  if (type === 4 && o instanceof PDFStream) { // calcolatrice PostScript: è quella che usa Figma
    const code = streamBytes(o);
    const prog = code ? parsePS(new TextDecoder().decode(code)) : null;
    if (!prog || !range) return null;
    return (t) => {
      const st: (number | boolean)[] = [clampT(t)];
      if (!runPS(prog, st)) return null;
      const out = st.slice(-range.length / 2);
      return out.some((v) => typeof v !== 'number') ? null : clampOut(out as number[]);
    };
  }
  return null;
}

type PS = (number | string | PS)[];
function parsePS(src: string): PS | null {
  const toks = src.match(/[{}]|[^\s{}]+/g) ?? [];
  let i = 0;
  const block = (): PS | null => {
    const out: PS = [];
    while (i < toks.length) {
      const t = toks[i++];
      if (t === '{') { const b = block(); if (!b) return null; out.push(b); }
      else if (t === '}') return out;
      else if (/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t)) out.push(parseFloat(t));
      else out.push(t);
    }
    return out;
  };
  if (toks[i++] !== '{') return null;
  return block();
}

function runPS(prog: PS, st: (number | boolean)[], depth = 0): boolean {
  if (depth > 32) return false;
  const n = () => st.pop() as number;
  const b = () => st.pop() as boolean | number;
  for (let k = 0; k < prog.length; k++) {
    const t = prog[k];
    if (typeof t === 'number') { st.push(t); continue; }
    if (Array.isArray(t)) {
      // { … } if   |   { … } { … } ifelse
      const next = prog[k + 1];
      if (next === 'if') { if (b()) { if (!runPS(t, st, depth + 1)) return false; } k++; continue; }
      const t2 = prog[k + 1], op = prog[k + 2];
      if (Array.isArray(t2) && op === 'ifelse') { if (!runPS(b() ? t : t2, st, depth + 1)) return false; k += 2; continue; }
      return false;
    }
    switch (t) {
      case 'add': { const y = n(); st.push(n() + y); break; }
      case 'sub': { const y = n(); st.push(n() - y); break; }
      case 'mul': { const y = n(); st.push(n() * y); break; }
      case 'div': { const y = n(); st.push(n() / y); break; }
      case 'idiv': { const y = n(); st.push(Math.trunc(n() / y)); break; }
      case 'mod': { const y = n(); st.push(n() % y); break; }
      case 'neg': st.push(-n()); break;
      case 'abs': st.push(Math.abs(n())); break;
      case 'ceiling': st.push(Math.ceil(n())); break;
      case 'floor': st.push(Math.floor(n())); break;
      case 'round': st.push(Math.round(n())); break;
      case 'truncate': case 'cvi': st.push(Math.trunc(n())); break;
      case 'cvr': break;
      case 'sqrt': st.push(Math.sqrt(n())); break;
      case 'sin': st.push(Math.sin((n() * Math.PI) / 180)); break;
      case 'cos': st.push(Math.cos((n() * Math.PI) / 180)); break;
      case 'atan': { const y = n(); const x = n(); st.push(((Math.atan2(x, y) * 180) / Math.PI + 360) % 360); break; }
      case 'exp': { const e = n(); st.push(Math.pow(n(), e)); break; }
      case 'ln': st.push(Math.log(n())); break;
      case 'log': st.push(Math.log10(n())); break;
      case 'eq': { const y = st.pop(); st.push(st.pop() === y); break; }
      case 'ne': { const y = st.pop(); st.push(st.pop() !== y); break; }
      case 'gt': { const y = n(); st.push(n() > y); break; }
      case 'ge': { const y = n(); st.push(n() >= y); break; }
      case 'lt': { const y = n(); st.push(n() < y); break; }
      case 'le': { const y = n(); st.push(n() <= y); break; }
      case 'and': { const y = b(); const x = b(); st.push(typeof x === 'boolean' ? x && (y as boolean) : (x as number) & (y as number)); break; }
      case 'or': { const y = b(); const x = b(); st.push(typeof x === 'boolean' ? x || (y as boolean) : (x as number) | (y as number)); break; }
      case 'xor': { const y = b(); const x = b(); st.push(typeof x === 'boolean' ? x !== y : (x as number) ^ (y as number)); break; }
      case 'not': { const x = b(); st.push(typeof x === 'boolean' ? !x : ~x); break; }
      case 'bitshift': { const s = n(); const x = n(); st.push(s >= 0 ? x << s : x >> -s); break; }
      case 'true': st.push(true); break;
      case 'false': st.push(false); break;
      case 'pop': st.pop(); break;
      case 'exch': { const y = st.pop()!; const x = st.pop()!; st.push(y, x); break; }
      case 'dup': st.push(st[st.length - 1]); break;
      case 'copy': { const c = n(); st.push(...st.slice(st.length - c)); break; }
      case 'index': { const c = n(); st.push(st[st.length - 1 - c]); break; }
      case 'roll': {
        const j = n(), m = n();
        if (m <= 0) break;
        const part = st.splice(st.length - m, m);
        const s = ((j % m) + m) % m;
        st.push(...part.slice(m - s), ...part.slice(0, m - s));
        break;
      }
      default: return false;
    }
    if (st.length > 100) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Passata principale
// ---------------------------------------------------------------------------
type Src = { p: RgbProfile } | null; // null = non RGB o non convertibile

export async function manageColor(doc: PDFDocument, opt: ColorOptions): Promise<ColorReport> {
  const ctx = doc.context;
  const { merged, uses } = dedupeProfiles(doc);

  // profilo del documento: quello RGB più usato nel PDF di Figma (sRGB o Display P3)
  const profCache = new Map<string, RgbProfile | null>();
  const profOf = (r: PDFRef) => {
    const k = refKey(r);
    if (!profCache.has(k)) {
      const b = streamBytes(ctx.lookup(r));
      profCache.set(k, b ? parseIcc(b) : null);
    }
    return profCache.get(k)!;
  };
  let docRef: PDFRef | null = null;
  let best = -1;
  for (const [k, n] of uses) {
    const [a, g] = k.split(' ');
    const r = PDFRef.of(+a, +g);
    if (n > best && profOf(r)) { best = n; docRef = r; }
  }
  const sRGB = destProfile('srgb');
  const docProfile = docRef ? profOf(docRef)! : sRGB;

  // destinazione: con "Nessuna conversione" è il profilo del documento (i valori non cambiano)
  const target = opt.conversion === 'convert' ? destProfile(opt.destProfile) : docProfile;
  let targetCS: PDFObject;
  if (opt.profileInclusion === 'none') targetCS = N('DeviceRGB');
  else {
    let iccRef: PDFRef;
    if (docRef && sameProfile(docProfile, target)) iccRef = docRef;
    else iccRef = ctx.register(ctx.flateStream(buildIcc(opt.conversion === 'convert' ? opt.destProfile : 'srgb'), { N: 3, Alternate: 'DeviceRGB' }));
    targetCS = ctx.register(ctx.obj([N('ICCBased'), iccRef]));
  }
  const tagged = targetCS !== N('DeviceRGB');

  // spazio di fusione = RGB del documento (sRGB/P3 di Figma), qualunque sia la destinazione:
  // le modalità di fusione danno risultati diversi in spazi diversi e Figma le calcola nel suo.
  // Senza dichiararlo Anteprima fonde nello spazio dello schermo (Display P3 sui Mac).
  let blendCS: PDFObject;
  if (!tagged) blendCS = targetCS;
  else if (sameProfile(docProfile, target)) blendCS = targetCS;
  else if (docRef) blendCS = ctx.register(ctx.obj([N('ICCBased'), docRef]));
  else blendCS = ctx.register(ctx.obj([N('ICCBased'), ctx.register(ctx.flateStream(buildIcc('srgb'), { N: 3, Alternate: 'DeviceRGB' }))]));

  const report: ColorReport = { profile: target.name, blend: tagged ? docProfile.name : 'DeviceRGB', colors: 0, shadings: 0, images: 0, skipped: 0, profilesMerged: merged };
  const convCache = new Map<RgbProfile, Converter>();
  const convFor = (p: RgbProfile) => { let c = convCache.get(p); if (!c) { c = makeConverter(p, target); convCache.set(p, c); } return c; };

  /** classifica uno spazio colore: profilo d'origine se RGB convertibile */
  const classify = (cs: PDFObject | undefined): Src | 'other' => {
    cs = lookup(doc, cs);
    if (cs === N('DeviceRGB')) return { p: docProfile };
    if (cs instanceof PDFArray && lookup(doc, cs.get(0)) === N('ICCBased')) {
      const r = cs.get(1);
      const s = r instanceof PDFRef ? lookup(doc, r) : undefined;
      if (!(s instanceof PDFStream) || num(doc, s.dict.get(N('N'))) !== 3) return 'other';
      const p = profOf(r as PDFRef);
      return p ? { p } : null;
    }
    if (cs instanceof PDFName || cs instanceof PDFArray) return 'other';
    return null;
  };
  const isTarget = (cs: PDFObject | undefined) => cs === targetCS || (cs instanceof PDFRef && targetCS instanceof PDFRef && refKey(cs) === refKey(targetCS));

  // classificazione originale degli spazi colore delle risorse (prima di riscriverli)
  const csNames = new Map<PDFDict, Map<string, Src | 'other'>>();
  const namesOf = (res: PDFDict | undefined) => {
    const cs = res ? lookup(doc, res.get(N('ColorSpace'))) : undefined;
    if (!(cs instanceof PDFDict)) return new Map<string, Src | 'other'>();
    let m = csNames.get(cs);
    if (!m) {
      m = new Map();
      for (const [k, v] of cs.entries()) m.set(k.decodeText(), isTarget(v) ? { p: target } : classify(v));
      csNames.set(cs, m);
    }
    return m;
  };

  /** nome di risorsa per lo spazio di destinazione (per riscrivere rg/RG come colori con profilo) */
  const targetName = (res: PDFDict) => {
    let cs = lookup(doc, res.get(N('ColorSpace')));
    if (!(cs instanceof PDFDict)) { cs = ctx.obj({}); res.set(N('ColorSpace'), cs); }
    const d = cs as PDFDict;
    namesOf(res);
    for (const [k, v] of d.entries()) if (isTarget(v)) return k.decodeText();
    let i = 0;
    while (d.get(N(`CSo${i || ''}`))) i++;
    const name = `CSo${i || ''}`;
    d.set(N(name), targetCS);
    csNames.get(d)?.set(name, { p: target });
    return name;
  };

  // --- content stream ---
  const rewriteContent = (bytes: Uint8Array, res: PDFDict): Uint8Array | null => {
    const names = namesOf(res);
    type St = { fill: Src | 'other'; stroke: Src | 'other' };
    let st: St = { fill: 'other', stroke: 'other' };
    const stack: St[] = [];
    const edits: { s: number; e: number; text: string }[] = [];
    const resolve = (t: Tok | undefined): Src | 'other' => {
      if (!t || t.t !== 'name') return 'other';
      const n = t.v;
      if (n === 'DeviceRGB') return { p: docProfile };
      if (n === 'DeviceGray' || n === 'DeviceCMYK' || n === 'Pattern') return 'other';
      return names.get(n) ?? 'other';
    };
    const nums = (args: Tok[]) => args.filter((a): a is Tok & { t: 'num' } => a.t === 'num');
    const conv = (p: RgbProfile, a: (Tok & { t: 'num' })[]) => {
      const c = convFor(p);
      const v = c.identity ? [a[0].v, a[1].v, a[2].v] : c.rgb(a[0].v, a[1].v, a[2].v);
      if (!c.identity) report.colors++;
      return v.map(fmtNum).join(' ');
    };
    interpret(bytes, (op, args) => {
      switch (op.v) {
        case 'q': stack.push({ ...st }); break;
        case 'Q': st = stack.pop() ?? st; break;
        case 'g': case 'k': st.fill = 'other'; break;
        case 'G': case 'K': st.stroke = 'other'; break;
        case 'cs': case 'CS': {
          const src = resolve(args[args.length - 1]);
          if (op.v === 'cs') st.fill = src; else st.stroke = src;
          const t = args[args.length - 1];
          if (tagged && t?.t === 'name' && t.v === 'DeviceRGB') edits.push({ s: t.s, e: t.e, text: '/' + targetName(res) });
          break;
        }
        case 'rg': case 'RG': {
          const a = nums(args);
          const fill = op.v === 'rg';
          const src: Src = { p: docProfile };
          if (fill) st.fill = src; else st.stroke = src;
          if (a.length !== 3) break;
          const v = conv(docProfile, a);
          if (tagged) {
            const n = targetName(res);
            edits.push({ s: a[0].s, e: op.e, text: fill ? `/${n} cs ${v} sc` : `/${n} CS ${v} SC` });
            if (fill) st.fill = { p: target }; else st.stroke = { p: target };
          } else edits.push({ s: a[0].s, e: a[2].e, text: v });
          break;
        }
        case 'sc': case 'scn': case 'SC': case 'SCN': {
          const cur = op.v[0] === 's' ? st.fill : st.stroke;
          const a = nums(args);
          if (cur && cur !== 'other' && a.length === 3) edits.push({ s: a[0].s, e: a[2].e, text: conv(cur.p, a) });
          break;
        }
      }
    });
    if (!edits.length) return null;
    edits.sort((x, y) => x.s - y.s);
    const enc = new TextEncoder();
    const chunks: Uint8Array[] = [];
    let pos = 0;
    for (const e of edits) { chunks.push(bytes.subarray(pos, e.s), enc.encode(e.text)); pos = e.e; }
    chunks.push(bytes.subarray(pos));
    const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    return out;
  };

  const writeStream = (ref: PDFRef, bytes: Uint8Array) => {
    const s = ctx.lookup(ref) as PDFStream;
    const dict: Record<string, PDFObject> = {};
    for (const [k, v] of s.dict.entries()) if (!['Filter', 'DecodeParms', 'Length'].includes(k.decodeText())) dict[k.decodeText()] = v;
    ctx.assign(ref, ctx.flateStream(bytes, dict as any));
  };

  // --- sfumature ---
  const doneShadings = new Set<PDFObject>();
  const convertShading = (holder: PDFDict, key: string) => {
    const raw = holder.get(N(key));
    const sh = lookup(doc, raw);
    if (!sh || doneShadings.has(sh)) return;
    doneShadings.add(sh);
    const d = sh instanceof PDFStream ? sh.dict : sh instanceof PDFDict ? sh : null;
    if (!d) return;
    const src = classify(d.get(N('ColorSpace')));
    if (!src || src === 'other') { if (src === null) report.skipped++; return; }
    const c = convFor(src.p);
    const type = num(doc, d.get(N('ShadingType')));
    if (!c.identity) {
      if ((type !== 2 && type !== 3) || sh instanceof PDFStream) { report.skipped++; return; }
      const fn = makeFn(doc, d.get(N('Function')));
      const domA = lookup(doc, d.get(N('Domain')));
      const dom = domA instanceof PDFArray ? domA.asArray().map((v) => num(doc, v) ?? 0) : [0, 1];
      if (!fn) { report.skipped++; return; }
      // ricampionata a 256 passi a 16 bit: la conversione resta esatta lungo tutta la sfumatura
      const S = 256;
      const data = new Uint8Array(S * 6);
      const dv = new DataView(data.buffer);
      for (let i = 0; i < S; i++) {
        const v = fn(dom[0] + ((dom[1] - dom[0]) * i) / (S - 1));
        if (!v || v.length < 3) { report.skipped++; return; }
        const [r, g, b] = c.rgb(v[0], v[1], v[2]);
        dv.setUint16(i * 6, Math.round(r * 65535)); dv.setUint16(i * 6 + 2, Math.round(g * 65535)); dv.setUint16(i * 6 + 4, Math.round(b * 65535));
      }
      d.set(N('Function'), ctx.register(ctx.flateStream(data, {
        FunctionType: 0, Domain: dom, Range: [0, 1, 0, 1, 0, 1], Size: [S], BitsPerSample: 16,
      })));
      const bg = lookup(doc, d.get(N('Background')));
      if (bg instanceof PDFArray && bg.size() === 3) d.set(N('Background'), ctx.obj(c.rgb(...(bg.asArray().map((v) => num(doc, v) ?? 0) as [number, number, number]))));
      report.shadings++;
    }
    d.set(N('ColorSpace'), targetCS);
  };

  // --- immagini (convertite dopo la visita, sono asincrone) ---
  const images = new Map<string, PDFRef>();

  // --- visita ---
  const doneRes = new Set<PDFDict>();
  const doneForms = new Set<string>();
  const visitRes = (res: PDFDict | undefined, mask: boolean, depth: number) => {
    if (!res || doneRes.has(res) || depth > 24) return;
    doneRes.add(res);
    if (!mask) {
      const cs = lookup(doc, res.get(N('ColorSpace')));
      if (cs instanceof PDFDict) {
        const names = namesOf(res);
        for (const [k] of cs.entries()) {
          const c = names.get(k.decodeText());
          if (c && c !== 'other') cs.set(k, targetCS);
        }
      }
      const sh = lookup(doc, res.get(N('Shading')));
      if (sh instanceof PDFDict) for (const [k] of sh.entries()) convertShading(sh, k.decodeText());
    }
    const pat = lookup(doc, res.get(N('Pattern')));
    if (pat instanceof PDFDict) {
      for (const [, v] of pat.entries()) {
        const p = lookup(doc, v);
        if (p instanceof PDFStream && v instanceof PDFRef) visitForm(v, mask, depth + 1); // pattern a tassello
        else if (p instanceof PDFDict && !mask) convertShading(p, 'Shading');
      }
    }
    const gs = lookup(doc, res.get(N('ExtGState')));
    if (gs instanceof PDFDict) {
      for (const [, v] of gs.entries()) {
        const g = lookup(doc, v);
        const sm = g instanceof PDFDict ? lookup(doc, g.get(N('SMask'))) : undefined;
        const gr = sm instanceof PDFDict ? sm.get(N('G')) : undefined;
        if (gr instanceof PDFRef) visitForm(gr, true, depth + 1); // le maschere restano com'erano
      }
    }
    const xo = lookup(doc, res.get(N('XObject')));
    if (xo instanceof PDFDict) {
      for (const [, v] of xo.entries()) {
        const x = lookup(doc, v);
        if (!(x instanceof PDFStream) || !(v instanceof PDFRef)) continue;
        const sub = x.dict.get(N('Subtype'));
        if (sub === N('Form')) visitForm(v, mask, depth + 1);
        else if (sub === N('Image') && !mask) images.set(refKey(v), v);
      }
    }
  };
  const visitForm = (ref: PDFRef, mask: boolean, depth: number) => {
    const key = refKey(ref) + (mask ? 'm' : '');
    if (doneForms.has(key)) return;
    doneForms.add(key);
    const f = ctx.lookup(ref);
    if (!(f instanceof PDFStream)) return;
    const res = lookup(doc, f.dict.get(N('Resources')));
    if (!mask) {
      const bytes = streamBytes(f);
      if (bytes && res instanceof PDFDict) {
        const out = rewriteContent(bytes, res);
        if (out) writeStream(ref, out);
      }
      const g = lookup(doc, (ctx.lookup(ref) as PDFStream).dict.get(N('Group')));
      if (g instanceof PDFDict) {
        const c = classify(g.get(N('CS')));
        if (c && c !== 'other') g.set(N('CS'), blendCS);
      }
    }
    visitRes(res instanceof PDFDict ? res : undefined, mask, depth);
  };

  for (const page of doc.getPages()) {
    const res = page.node.Resources();
    const contents = page.node.Contents();
    if (res && contents) {
      const parts: Uint8Array[] = [];
      for (const r of contents instanceof PDFArray ? contents.asArray() : [page.node.get(N('Contents'))!]) {
        const b = streamBytes(lookup(doc, r));
        if (b) parts.push(b);
      }
      const all = new Uint8Array(parts.reduce((n, p) => n + p.length + 1, 0));
      let o = 0;
      for (const p of parts) { all.set(p, o); o += p.length; all[o++] = 10; }
      const out = rewriteContent(all, res);
      if (out) replacePageContents(doc, page, out);
    }
    visitRes(res, false, 0);
    // spazio di fusione della trasparenza (InDesign: Modifica > Spazio di fusione trasparenza)
    page.node.set(N('Group'), ctx.obj({ Type: 'Group', S: 'Transparency', CS: blendCS }));
  }

  for (const ref of images.values()) {
    try {
      if (await convertImage(doc, ref, classify, convFor, targetCS)) report.images++;
    } catch (e) {
      console.warn('Immagine non convertita', refKey(ref), e);
      report.skipped++;
    }
  }
  return report;
}

/** Converte i pixel di un'immagine RGB a 8 bit (JPEG o Flate) e la etichetta col profilo di destinazione */
async function convertImage(
  doc: PDFDocument, ref: PDFRef,
  classify: (cs: PDFObject | undefined) => Src | 'other',
  convFor: (p: RgbProfile) => Converter,
  targetCS: PDFObject,
): Promise<boolean> {
  const ctx = doc.context;
  const obj = ctx.lookup(ref);
  if (!(obj instanceof PDFRawStream)) return false;
  const d = obj.dict;
  const src = classify(d.get(N('ColorSpace')));
  if (!src || src === 'other') return false;
  const c = convFor(src.p);
  if (c.identity) { d.set(N('ColorSpace'), targetCS); return false; }
  const filter = singleFilter(doc, d);
  const w = num(doc, d.get(N('Width'))) ?? 0;
  const h = num(doc, d.get(N('Height'))) ?? 0;
  if (num(doc, d.get(N('BitsPerComponent'))) !== 8 || d.get(N('Decode')) || lookup(doc, d.get(N('Mask'))) instanceof PDFArray || !w || !h) throw new Error('formato non gestito');
  if (filter === 'FlateDecode') {
    const px = await decodeFlatePixels(doc, obj, 3, w);
    if (!px || px.length < w * h * 3) throw new Error('pixel insufficienti');
    const pixels = px.slice(0, w * h * 3);
    c.pixels(pixels, 3);
    const nd: Record<string, PDFObject> = {};
    for (const [k, v] of d.entries()) if (!['Filter', 'DecodeParms', 'Length'].includes(k.decodeText())) nd[k.decodeText()] = v;
    nd.ColorSpace = targetCS;
    ctx.assign(ref, ctx.stream(await deflate(pixels), { ...nd, Filter: N('FlateDecode') } as any));
    return true;
  }
  if (filter === 'DCTDecode' && typeof createImageBitmap === 'function') {
    const bmp = await createImageBitmap(new Blob([obj.contents as BlobPart], { type: 'image/jpeg' }), { colorSpaceConversion: 'none' });
    const cv = makeCanvas(w, h);
    const g = cv.getContext('2d')!;
    g.drawImage(bmp, 0, 0, w, h);
    bmp.close();
    const img = g.getImageData(0, 0, w, h);
    c.pixels(img.data, 4);
    g.putImageData(img, 0, 0);
    // qualità alta: l'eventuale ricompressione la decide poi "Compressione immagini"
    const bytes = await canvasToBytes(cv, 'image/jpeg', 0.95);
    const nd: Record<string, PDFObject> = {};
    for (const [k, v] of d.entries()) if (!['Filter', 'DecodeParms', 'Length'].includes(k.decodeText())) nd[k.decodeText()] = v;
    nd.ColorSpace = targetCS;
    ctx.assign(ref, ctx.stream(bytes, { ...nd, Filter: N('DCTDecode') } as any));
    return true;
  }
  throw new Error('filtro non gestito');
}

