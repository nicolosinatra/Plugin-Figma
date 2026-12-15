// Genera una presentazione di prova con tutti i tipi di elemento del modello intermedio.
// Uso: npm test -- [uscita.pptx] [powerpoint|keynote|gslides|canva]
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { buildPptx, type Media } from '../src/pptx';
import { zip } from '../src/zip';
import { CAPS, type El, type Para, type Run, type SlideIR, type Target } from '../src/shared';

/** PNG RGB con una sfumatura, senza dipendenze */
function png(w: number, h: number): Uint8Array {
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = y * (w * 3 + 1) + 1 + x * 3;
    raw[o] = (x * 255) / w; raw[o + 1] = (y * 255) / h; raw[o + 2] = 160;
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

const run = (text: string, o: Partial<Run> = {}): Run => ({
  text, family: 'Inter', style: 'Regular', size: 40, fill: { type: 'solid', color: '1E1E1E', alpha: 1 },
  u: false, strike: false, cap: 'none', spc: 0, ...o,
});
const para = (runs: Run[], o: Partial<Para> = {}): Para => ({
  align: 'l', lnPx: 0, before: 0, after: 0, indent: 0, marL: 0, lvl: 0, list: 'none', runs, end: runs[runs.length - 1] ?? run(''), ...o,
});

const els: El[] = [
  { t: 'txt', name: 'Titolo', xf: { x: 120, y: 100, w: 1400, h: 140 }, anchor: 't', wrap: true, shadows: [], paras: [
    para([run('Export to ', { size: 96, style: 'Bold' }), run('Presentation', { size: 96, style: 'Semi Bold', fill: { type: 'solid', color: '0D99FF', alpha: 1 } })], { lnPx: 116 }),
  ] } as El,
  { t: 'txt', name: 'Elenco', xf: { x: 120, y: 300, w: 800, h: 300, rot: 0, flipH: false }, anchor: 't', wrap: true, shadows: [], paras: [
    para([run('Punto elenco con ', {}), run('link', { u: true, link: 'https://example.com/?a=1&b=2' })], { list: 'bullet', marL: 60, indent: -48, after: 12 }),
    para([run('Secondo punto, '), run('barrato', { strike: true }), run(' e MAIUSCOLETTO', { cap: 'small', spc: 2 })], { list: 'bullet', marL: 60, indent: -48 }),
    para([], { list: 'none' }),
    para([run('Numerato'), run('', { br: true }), run('a capo forzato')], { list: 'number', marL: 60, indent: -48 }),
  ] },
  { t: 'sp', name: 'Rettangolo', xf: { x: 1000, y: 300, w: 300, h: 200, rot: 0, flipH: false }, geom: { kind: 'roundRect', r: 24 },
    fill: { type: 'grad', kind: 'linear', angle: 45, cx: 0.5, cy: 0.5, stops: [{ pos: 0, color: 'FF24BD', alpha: 1 }, { pos: 1, color: '9747FF', alpha: 0.8 }] },
    line: { fill: { type: 'solid', color: '000000', alpha: 1 }, width: 4, dash: [12, 6], cap: 'flat', join: 'miter' },
    shadows: [{ inner: false, color: '000000', alpha: 0.25, blur: 20, dx: 0, dy: 8 }] },
  { t: 'sp', name: 'Ellisse ruotata', xf: { x: 1400, y: 300, w: 300, h: 150, rot: 30, flipH: true }, geom: { kind: 'ellipse' },
    fill: { type: 'grad', kind: 'circle', angle: 0, cx: 0.5, cy: 0.5, stops: [{ pos: 0, color: 'FFFFFF', alpha: 1 }, { pos: 1, color: '14AE5C', alpha: 1 }] }, line: null, shadows: [] },
  { t: 'sp', name: 'Stella', xf: { x: 1000, y: 600, w: 200, h: 200, rot: 0, flipH: false }, geom: { kind: 'path', paths: [{ fill: true, stroke: false, cmds: [
    ['M', 100, 0], ['L', 130, 70], ['L', 200, 75], ['L', 145, 120], ['L', 160, 200], ['L', 100, 155], ['L', 40, 200], ['L', 55, 120], ['L', 0, 75], ['L', 70, 70], ['Z'],
  ] }] }, fill: { type: 'solid', color: 'FFCD29', alpha: 1 }, line: null, shadows: [{ inner: true, color: '000000', alpha: 0.3, blur: 6, dx: 2, dy: 2 }] },
  { t: 'sp', name: 'Curva', xf: { x: 1300, y: 650, w: 400, h: 120, rot: 0, flipH: false }, geom: { kind: 'path', paths: [{ fill: false, stroke: true, cmds: [
    ['M', 0, 120], ['C', 100, 0, 300, 0, 400, 120],
  ] }] }, fill: null, line: { fill: { type: 'solid', color: 'F24822', alpha: 1 }, width: 6, cap: 'rnd', join: 'round' }, shadows: [] },
  { t: 'sp', name: 'Freccia', xf: { x: 120, y: 700, w: 600, h: 0, rot: 0, flipH: false }, geom: { kind: 'line' },
    fill: null, line: { fill: { type: 'solid', color: '1E1E1E', alpha: 1 }, width: 3, cap: 'flat', join: 'miter', tail: 'triangle' }, shadows: [] },
  { t: 'grp', name: 'Gruppo immagini', children: [
    { t: 'pic', name: 'Foto', xf: { x: 120, y: 760, w: 320, h: 240, rot: 0, flipH: false }, ref: 'img:a', alpha: 1, crop: { l: 0.1, t: 0, r: 0.1, b: 0 } },
    { t: 'pic', name: 'Foto tonda', xf: { x: 480, y: 760, w: 240, h: 240, rot: 0, flipH: false }, ref: 'img:a', alpha: 0.7, geom: { kind: 'ellipse' },
      line: { fill: { type: 'solid', color: 'FFFFFF', alpha: 1 }, width: 6, cap: 'flat', join: 'miter' }, shadows: [{ inner: false, color: '000000', alpha: 0.3, blur: 12, dx: 0, dy: 4 }] },
    { t: 'sp', name: 'Riempimento immagine', xf: { x: 760, y: 760, w: 200, h: 240, rot: 0, flipH: false }, geom: { kind: 'roundRect', r: 30 },
      fill: { type: 'image', ref: 'img:a', alpha: 1, fit: { l: 0, t: 0.2, r: 0, b: 0.2 } }, line: null, shadows: [] },
  ] },
  { t: 'tbl', name: 'Tabella', xf: { x: 1000, y: 820, w: 700, h: 180, rot: 0, flipH: false }, cols: [300, 200, 200], rows: [60, 60, 60],
    border: { fill: { type: 'solid', color: 'D9D9D9', alpha: 1 }, width: 1, cap: 'flat', join: 'miter' },
    cells: [0, 1, 2].map((r) => [0, 1, 2].map((c) => ({
      fill: r === 0 ? { type: 'solid' as const, color: 'F5F5F5', alpha: 1 } : null, anchor: 'ctr' as const,
      paras: r === 1 && c === 1 ? [] : [para([run(r === 0 ? `Colonna ${c + 1}` : `${r}·${c} <&> “àè”`, { size: 24, style: r === 0 ? 'Bold' : 'Regular' })], { align: c ? 'r' : 'l' })],
    }))) },
];

const slides: SlideIR[] = [
  { name: 'Slide 1 — tutto', w: 1920, h: 1080, scale: 0.5, ox: 0, oy: 0, bg: { type: 'solid', color: 'FAFAFA', alpha: 1 }, els, hidden: false, transition: { kind: 'morph', dur: 0.8 } },
  { name: 'Slide 2 — nascosta', w: 1920, h: 1080, scale: 0.5, ox: 0, oy: 0, hidden: true, transition: { kind: 'push', dir: 'l', dur: 0.4, advAfter: 3 },
    bg: { type: 'grad', kind: 'linear', angle: 90, cx: 0.5, cy: 0.5, stops: [{ pos: 0, color: '26150B', alpha: 1 }, { pos: 1, color: '5B382F', alpha: 1 }] },
    els: [{ t: 'txt', name: 'Centrato', xf: { x: 0, y: 440, w: 1920, h: 200, rot: 0, flipH: false }, anchor: 'ctr', wrap: false, shadows: [{ inner: false, color: '000000', alpha: 0.5, blur: 8, dx: 0, dy: 4 }],
      paras: [para([run('Slide nascosta ', { size: 120, family: 'Neue Regrade', style: 'Medium Italic', fill: { type: 'solid', color: 'FAFAFA', alpha: 1 } })], { align: 'ctr' })] }] },
  { name: 'Slide 3 — frame 4:3 centrato', w: 1024, h: 768, scale: 540 / 768, ox: (960 - 1024 * 540 / 768) / 2, oy: 0, hidden: false,
    bg: { type: 'solid', color: '88C7FF', alpha: 1 }, transition: { kind: 'fade', dur: 1.2 },
    els: [{ t: 'pic', name: 'Sfondo', xf: { x: 0, y: 0, w: 1024, h: 768, rot: 0, flipH: false }, ref: 'img:a', alpha: 1 }] },
];

const media = new Map<string, Media>([['img:a', { bytes: png(400, 300), ext: 'png' }]]);
// uso: make-sample.ts [uscita.pptx] [powerpoint|keynote|gslides|canva]
const target = (process.argv[3] ?? 'powerpoint') as Target;
const files = buildPptx(slides, media, { title: 'Prova <Export>', widthPt: 960, heightPt: 540, settings: { fontMap: { Inter: '' }, weightsAsFamily: CAPS[target].weightNames, target, slideNumbers: 'right' } });
const out = process.argv[2] ?? 'sample.pptx';
writeFileSync(out, await zip(files));
console.log(`${out}: ${files.length} parti`);
