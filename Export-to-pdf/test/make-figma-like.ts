// Genera un PDF con la stessa struttura dei PDF di Figma: tracciati visibili + Type 3 invisibile
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, PDFName } from 'pdf-lib';
import * as fs from 'fs';

const JB = '/usr/share/fonts/truetype/jetbrains-mono/JetBrainsMono-';
const VF = process.env.VFDIR ?? '';
const vf = (n: string) => (VF ? fontkit.create(fs.readFileSync(VF + n)) : null) as any;
const fonts = {
  nrLight: vf('/nr-light.ttf'),
  nrBold: vf('/nr-bold.ttf'),
  nrMedIt: vf('/nr-medit.ttf'),
  monoLight: fontkit.create(fs.readFileSync(JB + 'Light.ttf')),
  monoBold: fontkit.create(fs.readFileSync(JB + 'Bold.ttf')),
  inter: fontkit.create(fs.readFileSync('/usr/share/fonts/opentype/inter/Inter-Regular.otf')),
  interBold: fontkit.create(fs.readFileSync('/usr/share/fonts/opentype/inter/Inter-Bold.otf')),
  serif: fontkit.create(fs.readFileSync('/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf')),
};
type Line = { font: keyof typeof fonts; text: string; display?: string; size: number; x: number; y: number; ls?: number; color: string; underline?: boolean };
const monoLines: Line[] = [
  { font: 'monoLight', text: 'Titolo leggero 2026', size: 80, x: 60, y: 900, color: '0.36 0.22 0.18' },
  { font: 'monoBold', text: 'Testo in grassetto con le stesse larghezze', size: 36, x: 60, y: 780, color: '0.1 0.1 0.1' },
  { font: 'monoLight', text: 'Seconda riga leggera: abc xyz 0123456789', size: 36, x: 60, y: 720, color: '0.1 0.1 0.1' },
];
const vfLines: Line[] = [
  { font: 'nrLight', text: 'Portfolio 2026 — àèìòù ÀÉ', size: 90, x: 60, y: 920, color: '0.36 0.22 0.18' },
  { font: 'nrBold', text: 'Progetti selezionati: identità & UX/UI', size: 40, x: 60, y: 780, color: '0.1 0.1 0.1' },
  { font: 'nrMedIt', text: 'Corsivo medio, perché sì: 0123456789', size: 40, x: 60, y: 700, color: '0.1 0.1 0.1' },
  { font: 'nrLight', text: 'Testo leggero di paragrafo con accenti: città, più, già.', size: 28, x: 60, y: 620, color: '0.2 0.2 0.2' },
];
const lines: Line[] = VF ? vfLines : process.env.MONO ? monoLines : [
  { font: 'interBold', text: 'nicolò sinatra', display: 'NICOLÒ SINATRA', size: 72, x: 60, y: 940, color: '0.356863 0.219608 0.184314' },
  { font: 'inter', text: 'Designer specializzato in comunicazione visiva, UX/UI', size: 28, x: 60, y: 860, color: '0.1 0.1 0.1' },
  { font: 'inter', text: 'Affinità, ritmo & “tipografia” — 2026 · 1234567890', size: 28, x: 60, y: 820, ls: 1.5, color: '0.8 0.1 0.2', underline: true },
  { font: 'serif', text: 'Questo testo usa un font non fornito', size: 32, x: 60, y: 740, color: '0 0.3 0.6' },
  { font: 'interBold', text: 'Titolo Mixed Case 365', size: 96, x: 60, y: 560, color: '0 0 0' },
];

(async () => {
  const doc = await PDFDocument.create();
  const ctx = doc.context;
  const page = doc.addPage([1920, 1080]);
  // Type 3 "FigmaGlyphs": codici assegnati per (font, glifo)
  const codes = new Map<string, { code: number; w: number; ink: number[]; uni: string }>();
  let vis = '/Artifact BMC\n', inv = '';
  let mcid = 0;
  const f = (n: number) => n.toFixed(6);
  for (const L of lines) {
    const font = fonts[L.font];
    const shown = L.display ?? L.text;
    const run = font.layout(shown);
    const k = L.size / font.unitsPerEm;
    let x = 0;
    let pathOps = '';
    const tj: string[] = [];
    run.glyphs.forEach((g, i) => {
      const pos = run.positions[i];
      // tracciato del glifo
      let cx = 0, cy = 0;
      for (const c of g.path.commands) {
        const a = c.args.map((v: number, j: number) => (j % 2 === 0 ? L.x + x + (v + pos.xOffset) * k : L.y + (v + pos.yOffset) * k));
        if (c.command === 'moveTo') { pathOps += `${f(a[0])} ${f(a[1])} m\n`; [cx, cy] = a; }
        else if (c.command === 'lineTo') { pathOps += `${f(a[0])} ${f(a[1])} l\n`; [cx, cy] = a; }
        else if (c.command === 'bezierCurveTo') { pathOps += `${a.map(f).join(' ')} c\n`; [cx, cy] = [a[4], a[5]]; }
        else if (c.command === 'quadraticCurveTo') {
          const [qx, qy, ex, ey] = a;
          pathOps += `${f(cx + (2 / 3) * (qx - cx))} ${f(cy + (2 / 3) * (qy - cy))} ${f(ex + (2 / 3) * (qx - ex))} ${f(ey + (2 / 3) * (qy - ey))} ${f(ex)} ${f(ey)} c\n`;
          [cx, cy] = [ex, ey];
        } else if (c.command === 'closePath') pathOps += 'h\n';
      }
      // glifo Type 3
      const uniChar = [...L.text][i] ?? '';
      const key = `${L.font}:${g.id}:${uniChar}`;
      if (!codes.has(key)) {
        const b = g.bbox, u = font.unitsPerEm;
        codes.set(key, { code: codes.size, w: g.advanceWidth / u, ink: Number.isFinite(b.minX) && b.maxX > b.minX ? [b.minX / u, b.minY / u, b.maxX / u, b.maxY / u] : [0, 0, 0, 0], uni: uniChar });
      }
      const c = codes.get(key)!;
      const actual = pos.xAdvance * k + (L.ls ?? 0);
      const adj = (c.w * L.size - actual) / L.size * 1000;
      tj.push(`(\\${c.code.toString(8).padStart(3, '0')})` + (Math.abs(adj) > 1e-4 ? ` ${f(adj)}` : ''));
      x += actual;
    });
    if (L.underline) pathOps += `${f(L.x)} ${f(L.y - 6)} ${f(x)} 2 re\n`;
    vis += `q\n1 0 0 1 0 0 cm\n${L.color} rg\n${pathOps}f\nn\nQ\n`;
    inv += `q\n/Span << /MCID ${mcid++} >> BDC\nBT\n${f(L.size)} 0 0 ${f(L.size)} ${f(L.x)} ${f(L.y)} Tm\n/F1 1 Tf\n[ ${tj.join(' ')} ] TJ\nET\nEMC\nQ\n`;
  }
  vis += 'EMC\n';
  // rettangolo sopra il testo che deve restare sopra (ordine di disegno)
  vis += 'q 0.2 0.8 0.4 rg 900 540 120 140 re f Q\n';

  const procs: Record<string, any> = {};
  const diffs: any[] = [0];
  const all = [...codes.values()].sort((a, b) => a.code - b.code);
  for (const c of all) {
    procs[`C${c.code}`] = ctx.register(ctx.stream(`${f(c.w)} 0 ${c.ink.map(f).join(' ')} d1\n`));
    diffs.push(PDFName.of(`C${c.code}`));
  }
  const hex = (s: string) => [...s].map((ch) => ch.charCodeAt(0).toString(16).padStart(4, '0')).join('');
  const tu = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapName /A-B-C def\n/CMapType 2 def\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n'
    + all.map((c) => `1 beginbfchar\n<${c.code.toString(16).padStart(2, '0')}> <${hex(c.uni)}>\nendbfchar\n`).join('') + 'endcmap\nend\nend';
  const t3 = ctx.register(ctx.obj({
    Type: 'Font', Subtype: 'Type3', Name: 'FigmaGlyphs', FontMatrix: [1, 0, 0, 1, 0, 0], FontBBox: [0, 0, 1, 1],
    FirstChar: 0, LastChar: all.length - 1, Widths: all.map((c) => c.w),
    Encoding: { Type: 'Encoding', Differences: diffs }, CharProcs: procs, Resources: {}, ToUnicode: ctx.register(ctx.flateStream(tu)),
  }));
  page.node.setFontDictionary(PDFName.of('F1'), t3);
  const content = ctx.register(ctx.flateStream(vis + inv));
  page.node.set(PDFName.of('Contents'), content);
  fs.writeFileSync(process.argv[2], await doc.save());
  console.log('scritto', process.argv[2], 'glifi Type3:', codes.size);
})();
