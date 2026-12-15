/**
 * Scrittura del pacchetto .pptx (Office Open XML, PresentationML + DrawingML) a partire dal
 * modello intermedio. Si apre in PowerPoint, Keynote e Google Slides.
 */
import { CAPS } from './shared';
import type { Caps, Cell, El, Fill, Geom, Inset, Line, Para, Run, Settings, Shadow, SlideIR, Transition, Xf } from './shared';

export interface Media { bytes: Uint8Array; ext: 'png' | 'jpeg' | 'gif' }
export interface BuildOptions {
  title: string;
  widthPt: number;
  heightPt: number;
  settings: Pick<Settings, 'fontMap' | 'weightsAsFamily' | 'target' | 'slideNumbers'>;
  /** Font incorporati (PowerPoint): una famiglia per nome, con i suoi stili */
  fonts?: EmbeddedFamily[];
  /** "famiglia|stile" dei font incorporati: i pesi intermedi usano il proprio nome */
  namedWeights?: Set<string>;
}
export interface EmbeddedFamily { typeface: string; panose: string; slots: Partial<Record<'regular' | 'bold' | 'italic' | 'boldItalic', Uint8Array>> }

const capsOf = (o: BuildOptions): Caps => CAPS[o.settings.target] ?? CAPS.powerpoint;

const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const EMU = 12700; // per punto

export const esc = (s: string) =>
  s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '$1')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const R = Math.round;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const pct = (v: number) => R(v * 100000);

// ---------------------------------------------------------------------------
// Font: in PowerPoint e Keynote il peso è nel nome della famiglia ("Inter SemiBold") oppure grassetto sì/no
// ---------------------------------------------------------------------------
const WEIGHTS: [RegExp, number][] = [
  [/hairline|thin/, 100], [/extra ?light|ultra ?light/, 200], [/light/, 300], [/semi ?bold|demi ?bold/, 600],
  [/extra ?bold|ultra ?bold/, 800], [/black|heavy/, 900], [/medium/, 500], [/bold/, 700],
];

export function fontFace(family: string, style: string, s: BuildOptions['settings'], named?: Set<string>) {
  const mapped = s.fontMap[family]?.trim();
  const fam = mapped || family;
  const italic = /italic|oblique/i.test(style);
  const weightName = style.replace(/italic|oblique/gi, '').replace(/\s+/g, ' ').trim();
  const w = weightName.toLowerCase();
  if (!w || /^(regular|normal|book|roman|plain)$/.test(w)) return { face: fam, b: false, i: italic };
  if (w === 'bold') return { face: fam, b: true, i: italic };
  // il font incorporato ha il nome del peso (es. "Inter Medium"): il peso esatto anche senza il font installato
  if ((s.weightsAsFamily || named?.has(`${family}|${style}`)) && !mapped) return { face: `${fam} ${weightName}`, b: false, i: italic };
  const n = WEIGHTS.find(([re]) => re.test(w))?.[1] ?? 400;
  return { face: fam, b: n >= 600, i: italic };
}

// ---------------------------------------------------------------------------
// Slide
// ---------------------------------------------------------------------------
interface Box { x0: number; y0: number; x1: number; y1: number }

class SlideWriter {
  private id = 1;
  rels: { id: string; type: string; target: string; external?: boolean }[] = [{ id: 'rId1', type: `${REL}/slideLayout`, target: '../slideLayouts/slideLayout1.xml' }];

  private ir: SlideIR;
  private media: Map<string, { name: string }>;
  private o: BuildOptions;
  private caps: Caps;

  private index: number;

  constructor(ir: SlideIR, media: Map<string, { name: string }>, o: BuildOptions, index = 1) {
    this.index = index;
    this.ir = ir;
    this.media = media;
    this.o = o;
    this.caps = capsOf(o);
  }

  X = (x: number) => R((this.ir.ox + x * this.ir.scale) * EMU);
  Y = (y: number) => R((this.ir.oy + y * this.ir.scale) * EMU);
  L = (v: number) => R(v * this.ir.scale * EMU);

  rel(type: string, target: string, external = false) {
    const found = this.rels.find((r) => r.type === type && r.target === target);
    if (found) return found.id;
    const id = 'rId' + (this.rels.length + 1);
    this.rels.push({ id, type, target, external });
    return id;
  }

  mediaRel(ref: string) {
    const m = this.media.get(ref);
    return m ? this.rel(`${REL}/image`, '../media/' + m.name) : null;
  }

  nv(name: string) {
    return `<p:cNvPr id="${++this.id}" name="${esc(name || 'Livello')}"/>`;
  }

  xfrm(xf: Xf, tag = 'a:xfrm') {
    const attrs = (xf.rot ? ` rot="${R(xf.rot * 60000) % 21600000}"` : '') + (xf.flipH ? ' flipH="1"' : '');
    return `<${tag}${attrs}><a:off x="${this.X(xf.x)}" y="${this.Y(xf.y)}"/><a:ext cx="${Math.max(0, this.L(xf.w))}" cy="${Math.max(0, this.L(xf.h))}"/></${tag}>`;
  }

  box(xf: Xf): Box {
    const r = (xf.rot * Math.PI) / 180;
    const cw = Math.abs(xf.w * Math.cos(r)) + Math.abs(xf.h * Math.sin(r));
    const ch = Math.abs(xf.w * Math.sin(r)) + Math.abs(xf.h * Math.cos(r));
    const cx = xf.x + xf.w / 2, cy = xf.y + xf.h / 2;
    return { x0: this.X(cx - cw / 2), y0: this.Y(cy - ch / 2), x1: this.X(cx + cw / 2), y1: this.Y(cy + ch / 2) };
  }

  clr(color: string, alpha: number) {
    return alpha < 0.999 ? `<a:srgbClr val="${color}"><a:alpha val="${pct(clamp(alpha, 0, 1))}"/></a:srgbClr>` : `<a:srgbClr val="${color}"/>`;
  }

  fill(f: Fill | null): string {
    if (!f) return '<a:noFill/>';
    if (f.type === 'solid') return `<a:solidFill>${this.clr(f.color, f.alpha)}</a:solidFill>`;
    if (f.type === 'grad') {
      const stops = f.stops.length > 1 ? f.stops : [f.stops[0], { ...f.stops[0], pos: 1 }];
      const gs = stops.map((s) => `<a:gs pos="${pct(clamp(s.pos, 0, 1))}">${this.clr(s.color, s.alpha)}</a:gs>`).join('');
      const shade = f.kind === 'linear'
        ? `<a:lin ang="${R(f.angle * 60000) % 21600000}" scaled="0"/>`
        : `<a:path path="${f.kind}"><a:fillToRect l="${pct(f.cx)}" t="${pct(f.cy)}" r="${pct(1 - f.cx)}" b="${pct(1 - f.cy)}"/></a:path>`;
      return `<a:gradFill rotWithShape="1"><a:gsLst>${gs}</a:gsLst>${shade}</a:gradFill>`;
    }
    const rid = this.mediaRel(f.ref);
    if (!rid) return '<a:noFill/>';
    return `<a:blipFill rotWithShape="1">${this.blip(rid, f.alpha, f.crop, f.fit)}</a:blipFill>`;
  }

  inset(tag: string, i: Inset | undefined) {
    if (!i) return `<${tag}/>`;
    const a = (['l', 't', 'r', 'b'] as const).filter((k) => Math.abs(i[k]) > 1e-5).map((k) => ` ${k}="${pct(i[k])}"`).join('');
    return `<${tag}${a}/>`;
  }

  blip(rid: string, alpha: number, crop?: Inset, fit?: Inset) {
    const am = alpha < 0.999 ? `<a:alphaModFix amt="${pct(clamp(alpha, 0, 1))}"/>` : '';
    return `<a:blip r:embed="${rid}">${am}</a:blip>${crop ? this.inset('a:srcRect', crop) : ''}<a:stretch>${this.inset('a:fillRect', fit)}</a:stretch>`;
  }

  line(l: Line | null | undefined, emptyAsNone = true): string {
    if (!l) return emptyAsNone ? '<a:ln><a:noFill/></a:ln>' : '';
    const w = clamp(this.L(l.width), 0, 20116800);
    let dash = '';
    if (l.dash?.length && l.width > 0 && !this.caps.customDash) {
      // tratteggio predefinito più vicino: Keynote, Google Slides e Canva non leggono quelli personalizzati
      const r = l.dash[0] / l.width;
      dash = `<a:prstDash val="${r <= 1.5 ? 'sysDot' : r <= 3.5 ? 'sysDash' : r <= 6 ? 'dash' : 'lgDash'}"/>`;
    } else if (l.dash?.length && l.width > 0) {
      const d = l.dash.length % 2 ? [...l.dash, ...l.dash] : l.dash;
      const ds: string[] = [];
      for (let i = 0; i < d.length; i += 2) ds.push(`<a:ds d="${Math.max(1, pct(d[i] / l.width))}" sp="${Math.max(1, pct(d[i + 1] / l.width))}"/>`);
      dash = `<a:custDash>${ds.join('')}</a:custDash>`;
    }
    const join = l.join === 'round' ? '<a:round/>' : l.join === 'bevel' ? '<a:bevel/>' : '<a:miter lim="800000"/>';
    const fill = l.fill.type === 'image' ? '<a:noFill/>' : this.fill(l.fill);
    const ends = (l.head ? `<a:headEnd type="${l.head}"/>` : '') + (l.tail ? `<a:tailEnd type="${l.tail}"/>` : '');
    return `<a:ln w="${w}" cap="${l.cap}">${fill}${dash}${join}${ends}</a:ln>`;
  }

  effects(sh: Shadow[] | undefined) {
    if (!sh?.length) return '';
    const one = (s: Shadow) => {
      const dist = this.L(Math.hypot(s.dx, s.dy));
      const dir = (R(((Math.atan2(s.dy, s.dx) * 180) / Math.PI + 360) * 60000) % 21600000);
      const attrs = `blurRad="${Math.max(0, this.L(s.blur))}" dist="${dist}" dir="${dir}"`;
      return s.inner
        ? `<a:innerShdw ${attrs}>${this.clr(s.color, s.alpha)}</a:innerShdw>`
        : `<a:outerShdw ${attrs} algn="ctr" rotWithShape="0">${this.clr(s.color, s.alpha)}</a:outerShdw>`;
    };
    const inner = sh.filter((s) => s.inner).slice(0, 1), outer = sh.filter((s) => !s.inner).slice(0, 1);
    return `<a:effectLst>${inner.map(one).join('')}${outer.map(one).join('')}</a:effectLst>`;
  }

  geom(g: Geom | undefined, xf: Xf) {
    if (!g || g.kind === 'rect') return '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';
    if (g.kind === 'ellipse') return '<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>';
    if (g.kind === 'line') return '<a:prstGeom prst="line"><a:avLst/></a:prstGeom>';
    if (g.kind === 'roundRect') {
      const adj = clamp(R((g.r / Math.max(Math.min(xf.w, xf.h), 1e-6)) * 100000), 0, 50000);
      return `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val ${adj}"/></a:avLst></a:prstGeom>`;
    }
    const cx = Math.max(1, this.L(xf.w)), cy = Math.max(1, this.L(xf.h));
    const P = (x: number, y: number) => `<a:pt x="${this.L(x)}" y="${this.L(y)}"/>`;
    const paths = g.paths.map((p) => {
      let body = '';
      for (const c of p.cmds) {
        const v = c.slice(1) as number[];
        if (c[0] === 'M') body += `<a:moveTo>${P(v[0], v[1])}</a:moveTo>`;
        else if (c[0] === 'L') body += `<a:lnTo>${P(v[0], v[1])}</a:lnTo>`;
        else if (c[0] === 'C') body += `<a:cubicBezTo>${P(v[0], v[1])}${P(v[2], v[3])}${P(v[4], v[5])}</a:cubicBezTo>`;
        else if (c[0] === 'Q') body += `<a:quadBezTo>${P(v[0], v[1])}${P(v[2], v[3])}</a:quadBezTo>`;
        else if (c[0] === 'Z') body += '<a:close/>';
      }
      return `<a:path w="${cx}" h="${cy}"${p.fill ? '' : ' fill="none"'}${p.stroke ? '' : ' stroke="0"'}>${body}</a:path>`;
    }).join('');
    return `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst>${paths}</a:pathLst></a:custGeom>`;
  }

  // --- testo ---
  rPr(r: Run, tag = 'a:rPr') {
    const f = fontFace(r.family, r.style, this.o.settings, this.o.namedWeights);
    const sz = clamp(R(r.size * this.ir.scale * 100), 100, 400000);
    let a = ` sz="${sz}" b="${f.b ? 1 : 0}" i="${f.i ? 1 : 0}"`;
    if (r.u) a += ' u="sng"';
    if (r.strike) a += ' strike="sngStrike"';
    // maiuscoletto non disponibile: maiuscolo, l'aspetto più vicino
    const cap = r.cap === 'small' && !this.caps.smallCaps ? 'all' : r.cap;
    if (cap !== 'none') a += ` cap="${cap}"`;
    if (Math.abs(r.spc) > 1e-3 && this.caps.letterSpacing) a += ` spc="${clamp(R(r.spc * this.ir.scale * 100), -400000, 400000)}"`;
    a += ' dirty="0"';
    const ln = r.line ? this.line(r.line, false) : '';
    const fill = r.fill && r.fill.type !== 'image' ? this.fill(r.fill) : '';
    const face = esc(f.face);
    const link = r.link ? `<a:hlinkClick r:id="${this.rel(`${REL}/hyperlink`, r.link, true)}"/>` : '';
    return `<${tag}${a}>${ln}${fill}<a:latin typeface="${face}"/><a:ea typeface="${face}"/><a:cs typeface="${face}"/>${link}</${tag}>`;
  }

  paras(ps: Para[]) {
    return ps.map((p) => {
      let a = p.align !== 'l' ? ` algn="${p.align}"` : '';
      if (p.marL) a += ` marL="${clamp(this.L(p.marL), 0, 51206400)}"`;
      if (p.indent) a += ` indent="${clamp(this.L(p.indent), -51206400, 51206400)}"`;
      if (p.lvl) a += ` lvl="${p.lvl}"`;
      const pts = (v: number) => `<a:spcPts val="${clamp(R(v * this.ir.scale * 100), 0, 158400)}"/>`;
      let c = '';
      if (p.lnPx > 0) c += `<a:lnSpc>${pts(p.lnPx)}</a:lnSpc>`;
      if (p.before > 0) c += `<a:spcBef>${pts(p.before)}</a:spcBef>`;
      if (p.after > 0) c += `<a:spcAft>${pts(p.after)}</a:spcAft>`;
      c += p.list === 'bullet' ? '<a:buFont typeface="Arial"/><a:buChar char="•"/>'
        : p.list === 'number' ? '<a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod"/>'
          : '<a:buNone/>';
      const runs = p.runs.map((r) => (r.br ? `<a:br>${this.rPr(r)}</a:br>` : `<a:r>${this.rPr(r)}<a:t>${esc(r.text)}</a:t></a:r>`)).join('');
      return `<a:p><a:pPr${a}>${c}</a:pPr>${runs}${this.rPr(p.end, 'a:endParaRPr')}</a:p>`;
    }).join('');
  }

  // --- elementi ---
  el(e: El): { xml: string; box: Box } | null {
    if (e.t === 'grp') {
      const kids = e.children.map((c) => this.el(c)).filter((k): k is { xml: string; box: Box } => !!k);
      if (!kids.length) return null;
      if (kids.length === 1) return kids[0];
      const b = kids.reduce((a, k) => ({ x0: Math.min(a.x0, k.box.x0), y0: Math.min(a.y0, k.box.y0), x1: Math.max(a.x1, k.box.x1), y1: Math.max(a.y1, k.box.y1) }), kids[0].box);
      const off = `<a:off x="${b.x0}" y="${b.y0}"/><a:ext cx="${b.x1 - b.x0}" cy="${b.y1 - b.y0}"/>`;
      const ch = `<a:chOff x="${b.x0}" y="${b.y0}"/><a:chExt cx="${b.x1 - b.x0}" cy="${b.y1 - b.y0}"/>`;
      const xml = `<p:grpSp><p:nvGrpSpPr>${this.nv(e.name)}<p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm>${off}${ch}</a:xfrm></p:grpSpPr>${kids.map((k) => k.xml).join('')}</p:grpSp>`;
      return { xml, box: b };
    }
    const box = this.box(e.xf);
    if (e.t === 'sp') {
      const xml = `<p:sp><p:nvSpPr>${this.nv(e.name)}<p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${this.xfrm(e.xf)}${this.geom(e.geom, e.xf)}${this.fill(e.fill)}${this.line(e.line)}${this.effects(e.shadows)}</p:spPr></p:sp>`;
      return { xml, box };
    }
    if (e.t === 'txt') {
      const body = `<a:bodyPr wrap="${e.wrap ? 'square' : 'none'}" lIns="0" tIns="0" rIns="0" bIns="0" rtlCol="0" anchor="${e.anchor}"><a:noAutofit/></a:bodyPr><a:lstStyle/>${this.paras(e.paras)}`;
      const xml = `<p:sp><p:nvSpPr>${this.nv(e.name)}<p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${this.xfrm(e.xf)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/>${this.effects(e.shadows)}</p:spPr><p:txBody>${body}</p:txBody></p:sp>`;
      return { xml, box };
    }
    if (e.t === 'pic') {
      const rid = this.mediaRel(e.ref);
      if (!rid) return null;
      const xml = `<p:pic><p:nvPicPr>${this.nv(e.name)}<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill>${this.blip(rid, e.alpha, e.crop, e.fit)}</p:blipFill><p:spPr>${this.xfrm(e.xf)}${this.geom(e.geom, e.xf)}${this.line(e.line, false)}${this.effects(e.shadows)}</p:spPr></p:pic>`;
      return { xml, box };
    }
    if (e.t === 'tbl') return { xml: this.table(e), box };
    return null;
  }

  table(e: Extract<El, { t: 'tbl' }>) {
    const border = (tag: string) => e.border
      ? `<a:${tag} w="${Math.max(1, this.L(e.border.width))}" cap="flat" cmpd="sng" algn="ctr">${this.fill(e.border.fill)}<a:prstDash val="solid"/></a:${tag}>`
      : `<a:${tag}><a:noFill/></a:${tag}>`;
    const cell = (c: Cell) => {
      const paras = c.paras.length ? this.paras(c.paras) : '<a:p><a:endParaRPr dirty="0"/></a:p>';
      const m = `marL="${this.L(12)}" marR="${this.L(12)}" marT="${this.L(8)}" marB="${this.L(8)}" anchor="${c.anchor}"`;
      return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${paras}</a:txBody><a:tcPr ${m}>${border('lnL')}${border('lnR')}${border('lnT')}${border('lnB')}${this.fill(c.fill)}</a:tcPr></a:tc>`;
    };
    const grid = e.cols.map((w) => `<a:gridCol w="${Math.max(1, this.L(w))}"/>`).join('');
    const rows = e.rows.map((h, r) => `<a:tr h="${Math.max(1, this.L(h))}">${e.cells[r].map(cell).join('')}</a:tr>`).join('');
    const xf = { ...e.xf, rot: 0, flipH: false };
    return `<p:graphicFrame><p:nvGraphicFramePr>${this.nv(e.name)}<p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>${this.xfrm(xf, 'p:xfrm')}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr/><a:tblGrid>${grid}</a:tblGrid>${rows}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
  }

  transition(t: Transition | undefined) {
    if (!t || !this.caps.transitions) return '';
    const adv = t.advAfter !== undefined ? ` advTm="${R(t.advAfter * 1000)}"` : '';
    const spd = t.dur < 0.5 ? 'fast' : t.dur < 1 ? 'med' : 'slow';
    const ms = R(t.dur * 1000);
    if (t.dur <= 0) return `<p:transition${adv}/>`;
    const fallback = t.kind === 'fade' || t.kind === 'morph' ? '<p:fade/>' : `<p:${t.kind} dir="${t.dir ?? 'l'}"/>`;
    const P14 = 'xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main"';
    const MC = 'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"';
    if (t.kind === 'morph') {
      return `<mc:AlternateContent ${MC}><mc:Choice xmlns:p159="http://schemas.microsoft.com/office/powerpoint/2015/09/main" ${P14} Requires="p159"><p:transition spd="slow" p14:dur="${ms}"${adv}><p159:morph option="byObject"/></p:transition></mc:Choice><mc:Fallback><p:transition spd="${spd}"${adv}><p:fade/></p:transition></mc:Fallback></mc:AlternateContent>`;
    }
    return `<mc:AlternateContent ${MC}><mc:Choice ${P14} Requires="p14"><p:transition spd="${spd}" p14:dur="${ms}"${adv}>${fallback}</p:transition></mc:Choice><mc:Fallback><p:transition spd="${spd}"${adv}>${fallback}</p:transition></mc:Fallback></mc:AlternateContent>`;
  }

  write(): string {
    const ir = this.ir;
    const bg = ir.bg ? `<p:bg><p:bgPr>${this.fill(ir.bg)}<a:effectLst/></p:bgPr></p:bg>` : '';
    const els = ir.els.map((e) => this.el(e)?.xml ?? '').join('') + this.slideNumber();
    const tree = `<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${els}</p:spTree>`;
    return `${XML}<p:sld ${NS}${ir.hidden ? ' show="0"' : ''}><p:cSld name="${esc(ir.name)}">${bg}${tree}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>${this.transition(ir.transition)}</p:sld>`;
  }

  relsXml() {
    return relsXml(this.rels);
  }

  /** Numero di slide come campo nativo: si aggiorna se le slide vengono riordinate */
  slideNumber() {
    const pos = this.o.settings.slideNumbers;
    if (!pos || pos === 'none') return '';
    const W = R(this.o.widthPt * EMU), H = R(this.o.heightPt * EMU);
    const m = R(Math.min(W, H) * 0.04), bw = R(W * 0.12), bh = R(H * 0.06);
    const x = pos === 'left' ? m : pos === 'center' ? R((W - bw) / 2) : W - m - bw;
    const algn = pos === 'left' ? 'l' : pos === 'center' ? 'ctr' : 'r';
    const sz = clamp(R(this.o.heightPt * 0.022 * 100), 800, 4000);
    const rPr = `<a:rPr lang="it-IT" sz="${sz}" dirty="0"><a:solidFill><a:srgbClr val="808080"/></a:solidFill><a:latin typeface="+mn-lt"/></a:rPr>`;
    return `<p:sp><p:nvSpPr>${this.nv('Numero slide')}<p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="${x}" y="${H - m - bh}"/><a:ext cx="${bw}" cy="${bh}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>`
      + `<p:txBody><a:bodyPr wrap="none" lIns="0" tIns="0" rIns="0" bIns="0" anchor="b"><a:noAutofit/></a:bodyPr><a:lstStyle/><a:p><a:pPr algn="${algn}"/><a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum">${rPr}<a:t>${this.index}</a:t></a:fld></a:p></p:txBody></p:sp>`;
  }
}

function relsXml(rels: { id: string; type: string; target: string; external?: boolean }[]) {
  const r = rels.map((x) => `<Relationship Id="${x.id}" Type="${x.type}" Target="${esc(x.target)}"${x.external ? ' TargetMode="External"' : ''}/>`).join('');
  return `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${r}</Relationships>`;
}

// ---------------------------------------------------------------------------
// Parti fisse del pacchetto
// ---------------------------------------------------------------------------
const EMPTY_TREE = '<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree>';

function lvlStyles(face: string, sizes: number[]) {
  return sizes.map((sz, i) => `<a:lvl${i + 1}pPr marL="${i * 457200}" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1"><a:defRPr sz="${sz}" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="${face}"/><a:ea typeface="${face}"/><a:cs typeface="${face}"/></a:defRPr></a:lvl${i + 1}pPr>`).join('');
}

function master() {
  const lv = lvlStyles('+mn-lt', [1800, 1800, 1800, 1800, 1800, 1800, 1800, 1800, 1800]);
  return `${XML}<p:sldMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>${EMPTY_TREE}</p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle>${lvlStyles('+mj-lt', [4400])}</p:titleStyle><p:bodyStyle>${lv}</p:bodyStyle><p:otherStyle>${lv}</p:otherStyle></p:txStyles></p:sldMaster>`;
}

const layout = () => `${XML}<p:sldLayout ${NS} type="blank" preserve="1"><p:cSld name="Vuota">${EMPTY_TREE}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;

function theme(face: string) {
  const f = esc(face);
  const fonts = (tag: string) => `<a:${tag}><a:latin typeface="${f}"/><a:ea typeface=""/><a:cs typeface=""/></a:${tag}>`;
  const sch = (v: string) => `<a:solidFill><a:schemeClr val="${v}"/></a:solidFill>`;
  return `${XML}<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Figma"><a:themeElements>`
    + `<a:clrScheme name="Figma"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="1E1E1E"/></a:dk2><a:lt2><a:srgbClr val="F5F5F5"/></a:lt2>`
    + `<a:accent1><a:srgbClr val="0D99FF"/></a:accent1><a:accent2><a:srgbClr val="9747FF"/></a:accent2><a:accent3><a:srgbClr val="14AE5C"/></a:accent3><a:accent4><a:srgbClr val="FFCD29"/></a:accent4><a:accent5><a:srgbClr val="F24822"/></a:accent5><a:accent6><a:srgbClr val="FF24BD"/></a:accent6>`
    + `<a:hlink><a:srgbClr val="0D99FF"/></a:hlink><a:folHlink><a:srgbClr val="9747FF"/></a:folHlink></a:clrScheme>`
    + `<a:fontScheme name="Figma">${fonts('majorFont')}${fonts('minorFont')}</a:fontScheme>`
    + `<a:fmtScheme name="Figma"><a:fillStyleLst>${sch('phClr')}${sch('phClr')}${sch('phClr')}</a:fillStyleLst>`
    + `<a:lnStyleLst><a:ln w="6350">${sch('phClr')}</a:ln><a:ln w="12700">${sch('phClr')}</a:ln><a:ln w="19050">${sch('phClr')}</a:ln></a:lnStyleLst>`
    + `<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>`
    + `<a:bgFillStyleLst>${sch('phClr')}${sch('phClr')}${sch('phClr')}</a:bgFillStyleLst></a:fmtScheme>`
    + `</a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>`;
}

/** Famiglia più usata: diventa il font del tema */
function mainFont(slides: SlideIR[], o: BuildOptions) {
  const count = new Map<string, number>();
  const visit = (els: El[]) => {
    for (const e of els) {
      if (e.t === 'grp') visit(e.children);
      const paras = e.t === 'txt' ? e.paras : e.t === 'tbl' ? e.cells.flat().flatMap((c) => c.paras) : [];
      for (const p of paras) for (const r of p.runs) {
        const fam = o.settings.fontMap[r.family]?.trim() || r.family;
        count.set(fam, (count.get(fam) ?? 0) + r.text.length);
      }
    }
  };
  for (const s of slides) visit(s.els);
  return [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'Arial';
}

// ---------------------------------------------------------------------------
// Pacchetto
// ---------------------------------------------------------------------------
export function buildPptx(slides: SlideIR[], media: Map<string, Media>, o: BuildOptions): { name: string; bytes: Uint8Array }[] {
  const enc = new TextEncoder();
  const files: { name: string; bytes: Uint8Array }[] = [];
  const add = (name: string, text: string) => files.push({ name, bytes: enc.encode(text) });

  // file multimediali
  const named = new Map<string, { name: string }>();
  const mediaFiles: { name: string; bytes: Uint8Array }[] = [];
  let n = 0;
  for (const [ref, m] of media) {
    const name = `image${++n}.${m.ext}`;
    named.set(ref, { name });
    mediaFiles.push({ name: 'ppt/media/' + name, bytes: m.bytes });
  }

  const cx = clamp(R(o.widthPt * EMU), 914400, 51206400);
  const cy = clamp(R(o.heightPt * EMU), 914400, 51206400);
  const N = slides.length;

  // font incorporati: ppt/fonts/fontN.fntdata, elencati in presentation.xml
  const fonts = o.fonts ?? [];
  const fontFiles: { name: string; bytes: Uint8Array }[] = [];
  const fontRels: { id: string; type: string; target: string }[] = [];
  let fontList = '';
  for (const fam of fonts) {
    let slotsXml = '';
    for (const slot of ['regular', 'bold', 'italic', 'boldItalic'] as const) {
      const data = fam.slots[slot];
      if (!data) continue;
      const k = fontFiles.length + 1;
      const id = `rId${N + 5 + k}`;
      fontFiles.push({ name: `ppt/fonts/font${k}.fntdata`, bytes: data });
      fontRels.push({ id, type: `${REL}/font`, target: `fonts/font${k}.fntdata` });
      slotsXml += `<p:${slot} r:id="${id}"/>`;
    }
    if (slotsXml) fontList += `<p:embeddedFont><p:font typeface="${esc(fam.typeface)}" panose="${fam.panose}" pitchFamily="2" charset="0"/>${slotsXml}</p:embeddedFont>`;
  }

  const ct = [
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Default Extension="png" ContentType="image/png"/>',
    '<Default Extension="jpeg" ContentType="image/jpeg"/>',
    '<Default Extension="gif" ContentType="image/gif"/>',
    ...(fonts.length ? ['<Default Extension="fntdata" ContentType="application/x-fontdata"/>'] : []),
    '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>',
    '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>',
    '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>',
    ...slides.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`),
    '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>',
    '<Override PartName="/ppt/presProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presProps+xml"/>',
    '<Override PartName="/ppt/viewProps.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.viewProps+xml"/>',
    '<Override PartName="/ppt/tableStyles.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.tableStyles+xml"/>',
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>',
  ];
  add('[Content_Types].xml', `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${ct.join('')}</Types>`);

  add('_rels/.rels', relsXml([
    { id: 'rId1', type: `${REL}/officeDocument`, target: 'ppt/presentation.xml' },
    { id: 'rId2', type: 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties', target: 'docProps/core.xml' },
    { id: 'rId3', type: `${REL}/extended-properties`, target: 'docProps/app.xml' },
  ]));

  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  add('docProps/core.xml', `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(o.title)}</dc:title><dc:creator>Figma</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`);
  add('docProps/app.xml', `${XML}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>Export to Presentation</Application><PresentationFormat>Personalizzato</PresentationFormat><Slides>${N}</Slides><HiddenSlides>${slides.filter((s) => s.hidden).length}</HiddenSlides></Properties>`);

  const sldIds = slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join('');
  add('ppt/presentation.xml', `${XML}<p:presentation ${NS}${fontList ? ' embedTrueTypeFonts="1"' : ' saveSubsetFonts="1"'}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${sldIds}</p:sldIdLst><p:sldSz cx="${cx}" cy="${cy}"/><p:notesSz cx="6858000" cy="9144000"/>${fontList ? `<p:embeddedFontLst>${fontList}</p:embeddedFontLst>` : ''}</p:presentation>`);
  add('ppt/_rels/presentation.xml.rels', relsXml([
    { id: 'rId1', type: `${REL}/slideMaster`, target: 'slideMasters/slideMaster1.xml' },
    ...slides.map((_, i) => ({ id: `rId${i + 2}`, type: `${REL}/slide`, target: `slides/slide${i + 1}.xml` })),
    { id: `rId${N + 2}`, type: `${REL}/presProps`, target: 'presProps.xml' },
    { id: `rId${N + 3}`, type: `${REL}/viewProps`, target: 'viewProps.xml' },
    { id: `rId${N + 4}`, type: `${REL}/theme`, target: 'theme/theme1.xml' },
    { id: `rId${N + 5}`, type: `${REL}/tableStyles`, target: 'tableStyles.xml' },
    ...fontRels,
  ]));
  add('ppt/presProps.xml', `${XML}<p:presentationPr ${NS}/>`);
  add('ppt/viewProps.xml', `${XML}<p:viewPr ${NS}><p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr><p:gridSpacing cx="76200" cy="76200"/></p:viewPr>`);
  add('ppt/tableStyles.xml', `${XML}<a:tblStyleLst xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`);
  add('ppt/theme/theme1.xml', theme(mainFont(slides, o)));
  add('ppt/slideMasters/slideMaster1.xml', master());
  add('ppt/slideMasters/_rels/slideMaster1.xml.rels', relsXml([
    { id: 'rId1', type: `${REL}/slideLayout`, target: '../slideLayouts/slideLayout1.xml' },
    { id: 'rId2', type: `${REL}/theme`, target: '../theme/theme1.xml' },
  ]));
  add('ppt/slideLayouts/slideLayout1.xml', layout());
  add('ppt/slideLayouts/_rels/slideLayout1.xml.rels', relsXml([{ id: 'rId1', type: `${REL}/slideMaster`, target: '../slideMasters/slideMaster1.xml' }]));

  slides.forEach((s, i) => {
    const w = new SlideWriter(s, named, o, i + 1);
    add(`ppt/slides/slide${i + 1}.xml`, w.write());
    add(`ppt/slides/_rels/slide${i + 1}.xml.rels`, w.relsXml());
  });

  return [...files, ...mediaFiles, ...fontFiles];
}
