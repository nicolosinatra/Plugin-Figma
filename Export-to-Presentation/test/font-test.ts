// Prova dei font incorporati: una slide per ogni stile, con i font passati sulla riga di comando.
// Uso: node font-test.mjs uscita.pptx cartella-ttf font1.ttf [font2.ttf …]
//   scrive uscita.pptx (font incorporati) e, nella cartella, i font statici generati (per verificarli)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { buildPptx, fontFace, type EmbeddedFamily } from '../src/pptx';
import { zip } from '../src/zip';
import { buildFace, loadFonts, panoseHex, toEOT, type Slot } from '../src/fontfile';
import type { El, Para, Run, SlideIR } from '../src/shared';

const [out, dir, ...paths] = process.argv.slice(2);
mkdirSync(dir, { recursive: true });
const settings = { fontMap: {}, weightsAsFamily: false, target: 'powerpoint' as const, slideNumbers: 'none' as const };

const loaded = paths.flatMap((p) => loadFonts(new Uint8Array(readFileSync(p))));
const named = new Set(loaded.map((lf) => `${lf.family}|${lf.style}`));
const fams = new Map<string, EmbeddedFamily>();
const lines: { family: string; style: string }[] = [];
for (const lf of loaded) {
  const f = fontFace(lf.family, lf.style, settings, named);
  const slot: Slot = f.b ? (f.i ? 'boldItalic' : 'bold') : f.i ? 'italic' : 'regular';
  const t0 = Date.now();
  const face = buildFace(lf, f.face, slot);
  writeFileSync(join(dir, `${face.full.replace(/\s+/g, '-')}.ttf`), face.sfnt);
  const fam = fams.get(f.face) ?? { typeface: f.face, panose: panoseHex(face), slots: {} };
  fam.slots[slot] = toEOT(face);
  fams.set(f.face, fam);
  lines.push({ family: lf.family, style: lf.style });
  console.log(`${lf.family} ${lf.style} → "${f.face}" ${slot} · ${(face.sfnt.length / 1024).toFixed(0)} KB · ${Date.now() - t0} ms`);
}

const run = (text: string, family: string, style: string): Run => ({
  text, family, style, size: 34, fill: { type: 'solid', color: '1E1E1E', alpha: 1 }, u: false, strike: false, cap: 'none', spc: 0,
});
const para = (runs: Run[]): Para => ({ align: 'l', lnPx: 0, before: 0, after: 0, indent: 0, marL: 0, lvl: 0, list: 'none', runs, end: runs[0] });
const perSlide = 9;
const slides: SlideIR[] = [];
for (let i = 0; i < lines.length; i += perSlide) {
  const els: El[] = lines.slice(i, i + perSlide).map((l, k) => ({
    t: 'txt', name: l.style, xf: { x: 60, y: 40 + k * 56, w: 1800, h: 52 }, anchor: 't', wrap: false, shadows: [],
    paras: [para([run(`${l.family} ${l.style} — Hamburgefonstiv àèìòù 0123 “Ciao”`, l.family, l.style)])],
  } as El));
  slides.push({ name: `Font ${i}`, w: 1920, h: 1080, scale: 0.5, ox: 0, oy: 0, bg: { type: "solid", color: "FFFFFF", alpha: 1 }, els, hidden: false } as SlideIR);
}
const files = buildPptx(slides, new Map(), { title: 'Font ' + paths.map((p) => basename(p)).join(', '), widthPt: 960, heightPt: 540, settings, fonts: [...fams.values()], namedWeights: named });
writeFileSync(out, await zip(files));
console.log(out, slides.length, 'slide');
