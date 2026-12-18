/// <reference types="@figma/plugin-typings" />
import {
  Caps, CAPS, DEFAULT_SETTINGS, DESIGN_DEFAULTS, Editor, El, Fill, Geom, ImageData, Inset, Line, Para, Path, PathCmd, Run,
  Settings, Shadow, SlideInfo, SlideIR, Stop, StoredFont, ToPlugin, ToUI, Transition, UsedFont, Xf,
} from './shared';

const TMP_MARKER = '⧗ pptx-export-tmp';
const EDITOR: Editor = figma.editorType === 'slides' ? 'slides' : 'design';
const STORAGE_KEY = EDITOR === 'slides' ? 'settings-v1' : 'settings-design-v1';
const DEFAULTS: Settings = EDITOR === 'slides' ? DEFAULT_SETTINGS : { ...DEFAULT_SETTINGS, ...DESIGN_DEFAULTS };

figma.showUI(__html__, { width: 380, height: 640, themeColors: true });

function post(msg: ToUI) {
  figma.ui.postMessage(msg);
}

// ---------------------------------------------------------------------------
// Slide o frame da esportare (stessa logica di Export to PDF)
// ---------------------------------------------------------------------------
type Item = (SlideNode | FrameNode | ComponentNode | ComponentSetNode | InstanceNode) & { isSkippedSlide?: boolean };

function flatSlides(): SlideNode[] {
  return figma.getSlideGrid().reduce<SlideNode[]>((acc, row) => acc.concat(row), []);
}

const FRAME_TYPES = new Set(['FRAME', 'COMPONENT', 'COMPONENT_SET', 'INSTANCE']);

/** Frame di primo livello della pagina corrente, anche dentro le sezioni, in ordine di lettura */
function designFrames(): Item[] {
  const out: Item[] = [];
  const walk = (nodes: readonly SceneNode[]) => {
    for (const n of nodes) {
      if (!n.visible || n.name.startsWith(TMP_MARKER)) continue;
      if (n.type === 'SECTION') walk(n.children);
      else if (FRAME_TYPES.has(n.type)) out.push(n as Item);
    }
  };
  walk(figma.currentPage.children);
  const box = (n: Item) => n.absoluteBoundingBox ?? { x: n.absoluteTransform[0][2], y: n.absoluteTransform[1][2], width: n.width, height: n.height };
  const byY = out.map((node) => ({ node, b: box(node) })).sort((a, b) => a.b.y - b.b.y || a.b.x - b.b.x);
  const rows: { bottom: number; items: typeof byY }[] = [];
  for (const it of byY) {
    const row = rows[rows.length - 1];
    if (row && it.b.y < row.bottom) { row.items.push(it); row.bottom = Math.max(row.bottom, it.b.y + it.b.height / 2); }
    else rows.push({ bottom: it.b.y + it.b.height / 2, items: [it] });
  }
  return rows.flatMap((r) => r.items.sort((a, b) => a.b.x - b.b.x).map((it) => it.node));
}

function exportItems(): Item[] {
  return EDITOR === 'slides' ? flatSlides().filter((s) => !s.name.startsWith(TMP_MARKER)) : designFrames();
}

function selectedItemIds(items: Item[]): Set<string> {
  const all = new Set(items.map((n) => n.id));
  const ids = new Set<string>();
  for (const n of figma.currentPage.selection) {
    let cur: BaseNode | null = n;
    while (cur && !all.has(cur.id)) cur = cur.parent;
    if (cur) ids.add(cur.id);
  }
  return ids;
}

function slideInfos(): SlideInfo[] {
  const items = exportItems();
  const sel = selectedItemIds(items);
  return items.map((s, i) => ({ index: i + 1, name: s.name, skipped: !!s.isSkippedSlide, selected: sel.has(s.id), width: s.width, height: s.height }));
}

function parseRange(text: string, max: number): Set<number> {
  const out = new Set<number>();
  for (const part of text.split(/[,;\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d*)\s*-\s*(\d*)$/);
    if (m) {
      const a = m[1] ? parseInt(m[1], 10) : 1;
      const b = m[2] ? parseInt(m[2], 10) : max;
      for (let i = Math.max(1, a); i <= Math.min(max, b); i++) out.add(i);
    } else if (/^\d+$/.test(part)) {
      const n = parseInt(part, 10);
      if (n >= 1 && n <= max) out.add(n);
    }
  }
  return out;
}

function pickSlides(s: Settings): Item[] {
  const all = exportItems();
  const sel = selectedItemIds(all);
  const custom = s.range === 'custom' ? parseRange(s.customRange, all.length) : null;
  return all.filter((slide, i) => {
    if (s.range === 'selection' && !sel.has(slide.id)) return false;
    if (custom && !custom.has(i + 1)) return false;
    if (s.range === 'all' && slide.isSkippedSlide && !s.includeSkipped) return false;
    return true;
  });
}

// ---------------------------------------------------------------------------
// Font usati
// ---------------------------------------------------------------------------
function usedFonts(): UsedFont[] {
  const map = new Map<string, UsedFont>();
  for (const slide of exportItems()) {
    for (const t of slide.findAllWithCriteria({ types: ['TEXT'] })) {
      for (const seg of t.getStyledTextSegments(['fontName'])) {
        const key = `${seg.fontName.family}|${seg.fontName.style}`;
        const f = map.get(key) ?? { family: seg.fontName.family, style: seg.fontName.style, chars: 0 };
        f.chars += seg.characters.length;
        map.set(key, f);
      }
    }
  }
  return [...map.values()].sort((a, b) => a.family.localeCompare(b.family) || a.style.localeCompare(b.style));
}

// File dei font caricati dall'utente (ricordati fra una sessione e l'altra)
const FONT_INDEX = 'fonts-index';

async function storedFonts(): Promise<StoredFont[]> {
  const names = ((await figma.clientStorage.getAsync(FONT_INDEX)) as string[] | undefined) ?? [];
  const out: StoredFont[] = [];
  for (const name of names) {
    const bytes = (await figma.clientStorage.getAsync('font:' + name)) as Uint8Array | undefined;
    if (bytes) out.push({ name, bytes });
  }
  return out;
}

async function storeFont(name: string, bytes: Uint8Array) {
  const names = ((await figma.clientStorage.getAsync(FONT_INDEX)) as string[] | undefined) ?? [];
  await figma.clientStorage.setAsync('font:' + name, bytes);
  if (!names.includes(name)) await figma.clientStorage.setAsync(FONT_INDEX, [...names, name]);
}

async function removeFont(name: string) {
  const names = ((await figma.clientStorage.getAsync(FONT_INDEX)) as string[] | undefined) ?? [];
  await figma.clientStorage.deleteAsync('font:' + name);
  await figma.clientStorage.setAsync(FONT_INDEX, names.filter((n) => n !== name));
}

// ---------------------------------------------------------------------------
// Geometria
// ---------------------------------------------------------------------------
const mulT = (A: Transform, B: Transform): Transform => [
  [A[0][0] * B[0][0] + A[0][1] * B[1][0], A[0][0] * B[0][1] + A[0][1] * B[1][1], A[0][0] * B[0][2] + A[0][1] * B[1][2] + A[0][2]],
  [A[1][0] * B[0][0] + A[1][1] * B[1][0], A[1][0] * B[0][1] + A[1][1] * B[1][1], A[1][0] * B[0][2] + A[1][1] * B[1][2] + A[1][2]],
];

function invT(m: Transform): Transform {
  const [[a, c, tx], [b, d, ty]] = m;
  const det = a * d - b * c || 1e-12;
  const ia = d / det, ib = -b / det, ic = -c / det, id = a / det;
  return [[ia, ic, -(ia * tx + ic * ty)], [ib, id, -(ib * tx + id * ty)]];
}

const applyT = (m: Transform, x: number, y: number): [number, number] => [m[0][0] * x + m[0][1] * y + m[0][2], m[1][0] * x + m[1][1] * y + m[1][2]];

/** Riquadro locale (x, y, w, h) sotto la trasformazione T -> riquadro non ruotato + rotazione, come in PowerPoint */
function xfFromLocal(T: Transform, x: number, y: number, w: number, h: number): Xf {
  const [[a, c], [b, d]] = T;
  const flip = a * d - b * c < 0;
  const [cx, cy] = applyT(T, x + w / 2, y + h / 2);
  let rot = (flip ? Math.atan2(-b, -a) : Math.atan2(b, a)) * 180 / Math.PI;
  rot = ((rot % 360) + 360) % 360;
  if (Math.abs(rot) < 0.01 || Math.abs(rot - 360) < 0.01) rot = 0;
  return { x: cx - w / 2, y: cy - h / 2, w, h, rot, flipH: flip };
}

/** Parser dei tracciati SVG di Figma (M L H V C Q Z, anche relativi) */
function parsePath(d: string): PathCmd[] {
  const out: PathCmd[] = [];
  const re = /([MLHVCSQTZmlhvcsqtz])|(-?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g;
  const toks: (string | number)[] = [];
  for (let m; (m = re.exec(d));) toks.push(m[1] ?? parseFloat(m[2]));
  let i = 0, cmd = 'M', x = 0, y = 0, sx = 0, sy = 0;
  const num = () => (typeof toks[i] === 'number' ? (toks[i++] as number) : 0);
  while (i < toks.length) {
    if (typeof toks[i] === 'string') cmd = toks[i++] as string;
    const rel = cmd === cmd.toLowerCase();
    const C = cmd.toUpperCase();
    const ox = rel ? x : 0, oy = rel ? y : 0;
    if (C === 'Z') { out.push(['Z']); x = sx; y = sy; if (typeof toks[i] !== 'string') i++; continue; }
    if (C === 'M') { x = ox + num(); y = oy + num(); sx = x; sy = y; out.push(['M', x, y]); cmd = rel ? 'l' : 'L'; }
    else if (C === 'L') { x = ox + num(); y = oy + num(); out.push(['L', x, y]); }
    else if (C === 'H') { x = ox + num(); out.push(['L', x, y]); }
    else if (C === 'V') { y = oy + num(); out.push(['L', x, y]); }
    else if (C === 'C') { const a = [ox + num(), oy + num(), ox + num(), oy + num(), ox + num(), oy + num()]; out.push(['C', ...a]); x = a[4]; y = a[5]; }
    else if (C === 'Q') { const a = [ox + num(), oy + num(), ox + num(), oy + num()]; out.push(['Q', ...a]); x = a[2]; y = a[3]; }
    else i++; // comandi non usati da Figma
  }
  return out;
}

// ---------------------------------------------------------------------------
// Contesto di una slide
// ---------------------------------------------------------------------------
interface Ctx {
  s: Settings;
  inv: Transform; // spazio assoluto -> spazio della slide
  scale: number; // pt per px
  reasons: Map<string, number>;
}

/** funzioni dell'app di destinazione (impostate a ogni esportazione) */
let caps: Caps = CAPS.powerpoint;

const images = new Map<string, number>(); // hash -> larghezza massima in pt
const rasters: ImageData[] = [];
let rasterCount = 0;
const sizeCache = new Map<string, { width: number; height: number }>();

async function imageSize(hash: string) {
  let s = sizeCache.get(hash);
  if (!s) {
    const img = figma.getImageByHash(hash);
    s = img ? await img.getSizeAsync() : { width: 1, height: 1 };
    sizeCache.set(hash, s);
  }
  return s;
}

const note = (ctx: Ctx, why: string) => ctx.reasons.set(why, (ctx.reasons.get(why) ?? 0) + 1);

const hex = (c: RGB | RGBA) => [c.r, c.g, c.b].map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('').toUpperCase();
const visiblePaints = (p: ReadonlyArray<Paint> | PluginAPI['mixed'] | undefined): Paint[] =>
  Array.isArray(p) ? (p as Paint[]).filter((x) => x.visible !== false && (x.opacity ?? 1) > 0.001) : [];

/** Rimappa le posizioni dei colori in [0,1], interpolando agli estremi */
function clampStops(stops: Stop[]): Stop[] {
  const s = stops.slice().sort((a, b) => a.pos - b.pos);
  if (!s.length) return s;
  const at = (p: number): Stop => {
    if (p <= s[0].pos) return { ...s[0], pos: p };
    if (p >= s[s.length - 1].pos) return { ...s[s.length - 1], pos: p };
    for (let i = 1; i < s.length; i++) {
      if (p <= s[i].pos) {
        const a = s[i - 1], b = s[i];
        const t = (p - a.pos) / (b.pos - a.pos || 1);
        const ca = parseInt(a.color, 16), cb = parseInt(b.color, 16);
        const ch = (sh: number) => Math.round(((ca >> sh) & 255) * (1 - t) + ((cb >> sh) & 255) * t);
        const color = ((ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).padStart(6, '0').toUpperCase();
        return { pos: p, color, alpha: a.alpha * (1 - t) + b.alpha * t };
      }
    }
    return { ...s[s.length - 1], pos: p };
  };
  const out = [at(0), ...s.filter((x) => x.pos > 0 && x.pos < 1), at(1)];
  return out;
}

/** Colore pieno o sfumatura; le immagini sono gestite a parte. 'raster' = non convertibile */
function simpleFill(p: Paint, w: number, h: number, op: number): Fill | 'raster' | null {
  const a = (p.opacity ?? 1) * op;
  if (p.visible === false || a <= 0.001) return null;
  if (p.type === 'SOLID') return { type: 'solid', color: hex(p.color), alpha: a };
  if (p.type === 'GRADIENT_LINEAR' || p.type === 'GRADIENT_RADIAL' || p.type === 'GRADIENT_DIAMOND') {
    const raw = p.gradientStops.map((g) => ({ pos: g.position, color: hex(g.color), alpha: g.color.a * a }));
    if (!raw.length) return null;
    // ciò che l'app non sa disegnare diventa immagine, con lo stesso aspetto
    if (!caps.grad || (p.type === 'GRADIENT_DIAMOND' && !caps.gradDiamond)) return 'raster';
    if (!caps.gradAlpha && raw.some((g) => g.alpha < 0.999)) return 'raster';
    const inv = invT(p.gradientTransform);
    const W = Math.max(w, 1e-3), H = Math.max(h, 1e-3);
    const pt = (u: number, v: number) => { const [x, y] = applyT(inv, u, v); return [x * W, y * H]; };
    if (p.type === 'GRADIENT_LINEAR') {
      const [sx, sy] = pt(0, 0.5), [ex, ey] = pt(1, 0.5);
      const dx = ex - sx, dy = ey - sy, len = Math.hypot(dx, dy);
      if (len < 1e-6) return { type: 'solid', color: raw[raw.length - 1].color, alpha: raw[raw.length - 1].alpha };
      const ux = dx / len, uy = dy / len;
      const proj = [[0, 0], [W, 0], [0, H], [W, H]].map(([x, y]) => x * ux + y * uy);
      const lo = Math.min(...proj), hi = Math.max(...proj);
      const s0 = sx * ux + sy * uy;
      const stops = raw.map((g) => ({ ...g, pos: (s0 + g.pos * len - lo) / (hi - lo || 1) }));
      const angle = ((Math.atan2(dy, dx) * 180 / Math.PI) + 360) % 360;
      return { type: 'grad', kind: 'linear', angle, cx: 0.5, cy: 0.5, stops: clampStops(stops) };
    }
    const [cx, cy] = pt(0.5, 0.5), [rx, ry] = pt(1, 0.5), [qx, qy] = pt(0.5, 1);
    const R = Math.max(Math.hypot(rx - cx, ry - cy), Math.hypot(qx - cx, qy - cy), 1e-3);
    // in PowerPoint la sfumatura radiale arriva fino all'angolo più lontano del riquadro
    const D = Math.max(...[[0, 0], [W, 0], [0, H], [W, H]].map(([x, y]) => Math.hypot(x - cx, y - cy)), 1e-3);
    const stops = raw.map((g) => ({ ...g, pos: (g.pos * R) / D }));
    return { type: 'grad', kind: p.type === 'GRADIENT_RADIAL' ? 'circle' : 'rect', angle: 0, cx: cx / W, cy: cy / H, stops: clampStops(stops) };
  }
  return 'raster'; // angolare, video, pattern…
}

async function paintToFill(p: Paint, w: number, h: number, op: number, ctx: Ctx): Promise<Fill | 'raster' | null> {
  if (p.type !== 'IMAGE') return simpleFill(p, w, h, op);
  const a = (p.opacity ?? 1) * op;
  if (p.visible === false || a <= 0.001 || !p.imageHash) return null;
  if (p.filters && Object.values(p.filters).some((v) => Math.abs(v ?? 0) > 1e-3)) return 'raster';
  if (p.scaleMode === 'TILE' || (p.rotation ?? 0) % 360 !== 0) return 'raster';
  const { width: iw, height: ih } = await imageSize(p.imageHash);
  let crop: Inset | undefined, fit: Inset | undefined;
  let fullPx = w;
  const ia = iw / ih, ba = w / Math.max(h, 1e-3);
  if (p.scaleMode === 'FILL') {
    if (ia > ba) { const f = (1 - ba / ia) / 2; crop = { l: f, t: 0, r: f, b: 0 }; fullPx = w / (1 - 2 * f); }
    else { const f = (1 - ia / ba) / 2; crop = { l: 0, t: f, r: 0, b: f }; }
  } else if (p.scaleMode === 'FIT') {
    if (ia > ba) { const f = (1 - ba / ia) / 2; fit = { l: 0, t: f, r: 0, b: f }; }
    else { const f = (1 - ia / ba) / 2; fit = { l: f, t: 0, r: f, b: 0 }; fullPx = w * (1 - 2 * f); }
  } else if (p.scaleMode === 'CROP' && p.imageTransform) {
    const [[sa, sc, tx], [sb, sd, ty]] = p.imageTransform;
    if (Math.abs(sb) > 1e-6 || Math.abs(sc) > 1e-6) return 'raster';
    crop = { l: tx, t: ty, r: 1 - tx - sa, b: 1 - ty - sd };
    fullPx = w / Math.max(sa, 1e-3);
  }
  images.set(p.imageHash, Math.max(images.get(p.imageHash) ?? 0, fullPx * ctx.scale));
  return { type: 'image', ref: 'img:' + p.imageHash, alpha: a, crop, fit };
}

/**
 * Ombre come in PowerPoint (una esterna e una interna). Per le forme, ciò che l'app non ha diventa
 * 'raster'; per il testo (che deve restare modificabile) le ombre non disponibili vengono tolte.
 * Le sfocature rendono comunque il nodo un'immagine.
 */
function shadowsOf(n: SceneNode, op: number, text = false): Shadow[] | 'raster' {
  if (!('effects' in n)) return [];
  const out: Shadow[] = [];
  let outer = false, inner = false;
  for (const e of n.effects) {
    if (!e.visible) continue;
    if (e.type === 'DROP_SHADOW' || e.type === 'INNER_SHADOW') {
      const isInner = e.type === 'INNER_SHADOW';
      const supported = isInner ? caps.innerShadow : caps.shadows;
      const exotic = (e.blendMode && e.blendMode !== 'NORMAL') || (!isInner && (e.spread ?? 0) !== 0);
      if (text) {
        if (!caps.textEffects || !supported) continue; // semplificazione: il testo resta modificabile
      } else if (!supported || exotic) return 'raster';
      if (isInner ? inner : outer) continue; // PowerPoint ne ammette una per tipo
      if (isInner) inner = true; else outer = true;
      out.push({ inner: isInner, color: hex(e.color), alpha: e.color.a * op, blur: e.radius, dx: e.offset.x, dy: e.offset.y });
    } else if (e.type === 'BACKGROUND_BLUR') {
      // gestito con l'appiattimento: la forma e ciò che le sta sotto diventano un'immagine
    } else return 'raster';
  }
  return out;
}

const CAP: Record<string, string | undefined> = {
  ARROW_LINES: 'arrow', ARROW_EQUILATERAL: 'triangle', TRIANGLE_FILLED: 'triangle', DIAMOND_FILLED: 'diamond', CIRCLE_FILLED: 'oval',
};

function lineOf(n: SceneNode & MinimalStrokesMixin, fill: Fill, weight: number): Line {
  const capRaw = 'strokeCap' in n && typeof n.strokeCap === 'string' ? n.strokeCap : 'NONE';
  const joinRaw = typeof n.strokeJoin === 'string' ? n.strokeJoin : 'MITER';
  const dash = n.dashPattern?.length ? n.dashPattern.slice() : undefined;
  const line: Line = {
    fill, width: weight, dash,
    cap: capRaw === 'ROUND' ? 'rnd' : capRaw === 'SQUARE' ? 'sq' : 'flat',
    join: joinRaw === 'ROUND' ? 'round' : joinRaw === 'BEVEL' ? 'bevel' : 'miter',
  };
  if (CAP[capRaw] && n.type === 'LINE') { line.head = CAP[capRaw]; line.tail = CAP[capRaw]; }
  return line;
}

const vp = (paths: VectorPaths | undefined, fill: boolean, stroke: boolean): Path[] =>
  (paths ?? []).map((p) => ({ cmds: parsePath(p.data), fill, stroke })).filter((p) => p.cmds.length);

// ---------------------------------------------------------------------------
// Conversione dei nodi
// ---------------------------------------------------------------------------
type Shapeish = SceneNode & GeometryMixin & LayoutMixin & MinimalStrokesMixin;

const RECTLIKE = new Set(['RECTANGLE', 'FRAME', 'COMPONENT', 'COMPONENT_SET', 'INSTANCE']);

/** Geometria nativa (rettangolo, arrotondato, ellisse) o null se serve il tracciato */
function presetGeom(n: SceneNode): Geom | null {
  if (RECTLIKE.has(n.type)) {
    const r = n as RectangleNode | FrameNode;
    let rad: number;
    if (typeof r.cornerRadius === 'number') rad = r.cornerRadius;
    else {
      const all = [r.topLeftRadius, r.topRightRadius, r.bottomLeftRadius, r.bottomRightRadius];
      if (all.some((v) => Math.abs(v - all[0]) > 0.01)) return null;
      rad = all[0];
    }
    return rad > 0.01 ? { kind: 'roundRect', r: Math.min(rad, Math.min(r.width, r.height) / 2) } : { kind: 'rect' };
  }
  if (n.type === 'ELLIPSE') {
    const a = n.arcData;
    const full = Math.abs(a.endingAngle - a.startingAngle) >= 2 * Math.PI - 1e-3 && a.innerRadius < 1e-3;
    return full ? { kind: 'ellipse' } : null;
  }
  return null;
}

const boundsOf = (n: SceneNode): Rect | null =>
  ('absoluteRenderBounds' in n ? n.absoluteRenderBounds : null) ?? ('absoluteBoundingBox' in n ? n.absoluteBoundingBox : null);

async function rasterEl(n: SceneNode, op: number, ctx: Ctx, why: string): Promise<El[]> {
  const b = boundsOf(n);
  if (!b || b.width <= 0 || b.height <= 0) return [];
  const [x, y] = applyT(ctx.inv, b.x, b.y);
  const value = Math.max(0.1, Math.min(4, (ctx.s.rasterPpi / 72) * ctx.scale));
  const bytes = await n.exportAsync({ format: 'PNG', constraint: { type: 'SCALE', value } });
  const ref = 'r:' + ++rasterCount;
  rasters.push({ ref, bytes, displayPt: b.width * ctx.scale, raster: true });
  note(ctx, why);
  return [{ t: 'pic', name: n.name, xf: { x, y, w: b.width, h: b.height, rot: 0, flipH: false }, ref, alpha: op }];
}

/** Riempimenti, contorno e ombre di un nodo con geometria */
async function shapeEls(n: Shapeish, op: number, ctx: Ctx): Promise<El[] | 'raster'> {
  const T = mulT(ctx.inv, n.absoluteTransform);
  const w = n.width, h = n.height;
  const shadows = shadowsOf(n, op);
  if (shadows === 'raster') return 'raster';

  const fills: Fill[] = [];
  for (const p of visiblePaints(n.fills)) {
    const f = await paintToFill(p, w, h, op, ctx);
    if (f === 'raster') return 'raster';
    if (f) fills.push(f);
  }

  const strokePaints = visiblePaints(n.strokes);
  const weight = typeof n.strokeWeight === 'number' ? n.strokeWeight : NaN;
  let lineFill: Fill | null = null;
  if (strokePaints.length && (Number.isNaN(weight) || weight > 0)) {
    const top = strokePaints[strokePaints.length - 1];
    const f = top.type === 'IMAGE' ? 'raster' : simpleFill(top, w, h, op);
    if (f === 'raster' || (f?.type === 'grad' && !caps.gradStroke)) return 'raster';
    lineFill = f;
  }

  const out: El[] = [];
  const preset = presetGeom(n);
  const name = n.name;

  if (n.type === 'LINE') {
    if (!lineFill) return [];
    return [{ t: 'sp', name, xf: xfFromLocal(T, 0, 0, w, 0), geom: { kind: 'line' }, fill: null, line: lineOf(n, lineFill, weight), shadows }];
  }

  if (preset && !Number.isNaN(weight)) {
    // Contorno centrato di PowerPoint: il riquadro si sposta di mezzo spessore per i contorni interni/esterni
    let d = 0;
    if (lineFill && n.strokeAlign === 'INSIDE') d = weight / 2;
    if (lineFill && n.strokeAlign === 'OUTSIDE') d = -weight / 2;
    const bw = Math.max(w - 2 * d, 0.01), bh = Math.max(h - 2 * d, 0.01);
    const xf = xfFromLocal(T, d, d, bw, bh);
    const geom: Geom = preset.kind === 'roundRect' ? { kind: 'roundRect', r: Math.max(0, preset.r - d) } : preset;
    const line = lineFill ? lineOf(n, lineFill, weight) : null;
    const xf0 = xfFromLocal(T, 0, 0, w, h);
    if (!fills.length && line) out.push({ t: 'sp', name, xf, geom, fill: null, line, shadows });
    if (preset.kind !== 'rect' && !caps.picGeom && fills.some((f) => f.type === 'image')) return 'raster';
    fills.forEach((f, i) => {
      const top = i === fills.length - 1;
      const sh = i === 0 ? shadows : [];
      const ln = top ? line : null;
      if (f.type === 'image' && preset.kind !== 'roundRect') {
        // immagine come oggetto immagine (ritagliabile/sostituibile in PowerPoint e Keynote)
        out.push({ t: 'pic', name, xf: ln ? xf : xf0, ref: f.ref, alpha: f.alpha, geom, crop: ln ? shiftCrop(f.crop, d, w, h) : f.crop, fit: f.fit, line: ln, shadows: sh });
      } else if (f.type === 'image') {
        out.push({ t: 'pic', name, xf, ref: f.ref, alpha: f.alpha, geom, crop: shiftCrop(f.crop, d, w, h), fit: f.fit, line: ln, shadows: sh });
      } else out.push({ t: 'sp', name, xf, geom, fill: f, line: ln, shadows: sh });
    });
    return out;
  }

  // Tracciati: riempimento dalla fillGeometry, contorno dalla strokeGeometry (esatti per ogni allineamento)
  if (!caps.paths) return 'raster';
  const xf = xfFromLocal(T, 0, 0, w, h);
  const fillPaths = vp(n.fillGeometry, true, false);
  fills.forEach((f, i) => {
    if (fillPaths.length) out.push({ t: 'sp', name, xf, geom: { kind: 'path', paths: fillPaths }, fill: f, line: null, shadows: i === 0 ? shadows : [] });
  });
  if (lineFill) {
    const vec = n.type === 'VECTOR' && n.strokeAlign === 'CENTER' && !Number.isNaN(weight) ? vp(n.vectorPaths, false, true) : [];
    if (vec.length) {
      // contorno modificabile sui tracciati originali
      out.push({ t: 'sp', name, xf, geom: { kind: 'path', paths: vec }, fill: null, line: lineOf(n, lineFill, weight), shadows: fills.length ? [] : shadows });
    } else {
      const sp = vp(n.strokeGeometry, true, false);
      if (sp.length) out.push({ t: 'sp', name, xf, geom: { kind: 'path', paths: sp }, fill: lineFill, line: null, shadows: fills.length ? [] : shadows });
    }
  }
  return out;
}

/** Con i contorni interni il riquadro dell'immagine si restringe: il ritaglio si allarga di conseguenza */
function shiftCrop(c: Inset | undefined, d: number, w: number, h: number): Inset | undefined {
  if (!d) return c;
  const base = c ?? { l: 0, t: 0, r: 0, b: 0 };
  const sx = 1 - base.l - base.r, sy = 1 - base.t - base.b;
  const fx = d / w, fy = d / h;
  return { l: base.l + fx * sx, r: base.r + fx * sx, t: base.t + fy * sy, b: base.b + fy * sy };
}

// --- testo ---
function caseText(s: string, c: TextCase | PluginAPI['mixed']) {
  if (c === 'LOWER') return s.toLowerCase();
  if (c === 'TITLE') return s.replace(/(^|[\s\-–—(\["'“‘])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
  return s;
}

type Seg = Pick<StyledTextSegment, 'characters' | 'fontName' | 'fontSize' | 'fills' | 'textDecoration' | 'textCase' | 'letterSpacing' | 'lineHeight' | 'hyperlink' | 'listOptions' | 'indentation' | 'paragraphSpacing' | 'paragraphIndent'>;
const SEG_FIELDS = ['fontName', 'fontSize', 'fills', 'textDecoration', 'textCase', 'letterSpacing', 'lineHeight', 'hyperlink', 'listOptions', 'indentation', 'paragraphSpacing', 'paragraphIndent'] as const;

function runOf(seg: Seg, op: number, strokeLine: Line | null): Run {
  const paints = visiblePaints(seg.fills);
  let fill: Fill | null = null;
  for (let i = paints.length - 1; i >= 0 && !fill; i--) {
    const f = simpleFill(paints[i], 100, seg.fontSize, op);
    if (f && f !== 'raster') fill = f;
    else if (paints[i].type === 'IMAGE' || f === 'raster') {
      const gp = paints[i] as GradientPaint;
      if (gp.gradientStops?.length) fill = { type: 'solid', color: hex(gp.gradientStops[0].color), alpha: gp.gradientStops[0].color.a * op };
    }
  }
  const ls = seg.letterSpacing;
  const spc = ls.unit === 'PIXELS' ? ls.value : (ls.value / 100) * seg.fontSize;
  return {
    text: '',
    family: seg.fontName.family,
    style: seg.fontName.style,
    size: seg.fontSize,
    fill,
    u: seg.textDecoration === 'UNDERLINE',
    strike: seg.textDecoration === 'STRIKETHROUGH',
    cap: seg.textCase === 'UPPER' ? 'all' : seg.textCase === 'SMALL_CAPS' || seg.textCase === 'SMALL_CAPS_FORCED' ? 'small' : 'none',
    spc,
    link: seg.hyperlink?.type === 'URL' ? seg.hyperlink.value : undefined,
    line: strokeLine,
  };
}

const lineHeightPx = (seg: Seg) =>
  seg.lineHeight.unit === 'PIXELS' ? seg.lineHeight.value : seg.lineHeight.unit === 'PERCENT' ? (seg.lineHeight.value / 100) * seg.fontSize : 0;

const ALIGN: Record<string, Para['align']> = { LEFT: 'l', CENTER: 'ctr', RIGHT: 'r', JUSTIFIED: 'just' };

function buildParas(segs: Seg[], align: Para['align'], op: number, strokeLine: Line | null): Para[] {
  const paras: Para[] = [];
  let cur: Para | null = null;
  const start = (seg: Seg): Para => {
    const list = seg.listOptions?.type === 'ORDERED' ? 'number' : seg.listOptions?.type === 'UNORDERED' ? 'bullet' : 'none';
    const ind = seg.indentation || 0;
    const step = seg.fontSize * 1.5;
    const lvl = list !== 'none' ? Math.max(0, ind - 1) : 0;
    return {
      align, lnPx: lineHeightPx(seg), before: 0, after: seg.paragraphSpacing || 0,
      indent: list !== 'none' ? -step * 0.8 : seg.paragraphIndent || 0,
      marL: list !== 'none' ? (lvl + 1) * step : ind * step,
      lvl: Math.min(lvl, 8), list, runs: [], end: runOf(seg, op, strokeLine),
    };
  };
  let last: Seg | null = null;
  for (const seg of segs) {
    last = seg;
    const base = runOf(seg, op, strokeLine);
    const lh = lineHeightPx(seg);
    seg.characters.split('\n').forEach((part, i) => {
      if (i > 0) {
        const p: Para = cur ?? start(seg);
        if (!cur) p.end = base;
        paras.push(p);
        cur = null;
      }
      if (!part) return;
      const p: Para = cur ?? start(seg);
      cur = p;
      p.lnPx = Math.max(p.lnPx, lh);
      part.split(' ').forEach((sub, j) => {
        if (j > 0) p.runs.push({ ...base, br: true });
        if (sub) p.runs.push({ ...base, text: caseText(sub, seg.textCase) });
      });
      p.end = base;
    });
  }
  if (!last) return [];
  paras.push(cur ?? start(last));
  paras[paras.length - 1].after = 0;
  return paras;
}

async function textEls(n: TextNode, op: number, ctx: Ctx): Promise<El[] | 'raster'> {
  // il testo resta modificabile: le ombre e il contorno che l'app non ha vengono tolti, non rasterizzati
  const shadows = shadowsOf(n, op, true);
  if (shadows === 'raster') return 'raster';
  if (visiblePaints(n.fills).some((p) => p.type === 'IMAGE')) return 'raster';
  let strokeLine: Line | null = null;
  const sp = visiblePaints(n.strokes);
  if (caps.textEffects && sp.length && typeof n.strokeWeight === 'number' && n.strokeWeight > 0) {
    const f = simpleFill(sp[sp.length - 1], n.width, n.height, op);
    if (f && f !== 'raster') strokeLine = { fill: f, width: n.strokeWeight, cap: 'flat', join: 'round' };
  }
  const segs = n.getStyledTextSegments([...SEG_FIELDS]) as Seg[];
  const align = ALIGN[n.textAlignHorizontal] ?? 'l';
  const paras = buildParas(segs, align, op, strokeLine);
  if (!paras.length) return [];
  const T = mulT(ctx.inv, n.absoluteTransform);
  const wrap = n.textAutoResize !== 'WIDTH_AND_HEIGHT';
  let x0 = 0, w = n.width;
  // spaziatura negativa che l'app ignora: il testo diventa più largo di questa frazione
  const lost = caps.letterSpacing ? 0 : Math.max(0, ...segs.map((s) => {
    const ls = s.letterSpacing;
    return -(ls.unit === 'PIXELS' ? ls.value / s.fontSize : ls.value / 100);
  }));
  let extra = 0;
  if (!wrap && !caps.noWrap) {
    // Google Slides non ha caselle che non vanno a capo: con un font sostitutivo più largo
    // le parole finirebbero su più righe, quindi la casella si allarga molto
    extra = n.width * 0.5 + Math.max(...segs.map((s) => s.fontSize));
  } else if (wrap && ctx.s.widenText && align !== 'just') {
    // i font dell'app possono essere un filo più larghi: si evita che una riga vada a capo
    extra = n.width * (0.04 + lost) + 2;
  }
  if (extra) {
    w += extra;
    if (align === 'ctr') x0 = -extra / 2;
    if (align === 'r') x0 = -extra;
  }
  const anchor = n.textAlignVertical === 'CENTER' ? 'ctr' : n.textAlignVertical === 'BOTTOM' ? 'b' : 't';
  return [{ t: 'txt', name: n.name, xf: xfFromLocal(T, x0, 0, w, n.height), anchor, wrap, paras, shadows }];
}

async function tableEls(n: TableNode, op: number, ctx: Ctx): Promise<El[]> {
  const T = mulT(ctx.inv, n.absoluteTransform);
  const cols: number[] = [], rows: number[] = [];
  for (let c = 0; c < n.numColumns; c++) cols.push(n.cellAt(0, c).width);
  for (let r = 0; r < n.numRows; r++) rows.push(n.cellAt(r, 0).height);
  const cells = [];
  for (let r = 0; r < n.numRows; r++) {
    const row = [];
    for (let c = 0; c < n.numColumns; c++) {
      const cell = n.cellAt(r, c);
      const fp = visiblePaints(cell.fills);
      const f = fp.length ? simpleFill(fp[fp.length - 1], cell.width, cell.height, op) : null;
      const segs = cell.text.getStyledTextSegments([...SEG_FIELDS]) as Seg[];
      const t = cell.text as unknown as { textAlignHorizontal?: string; textAlignVertical?: string };
      row.push({
        fill: f && f !== 'raster' ? f : null,
        paras: buildParas(segs, ALIGN[t.textAlignHorizontal ?? 'LEFT'] ?? 'l', op, null),
        anchor: (t.textAlignVertical === 'CENTER' ? 'ctr' : t.textAlignVertical === 'BOTTOM' ? 'b' : 't') as 't' | 'ctr' | 'b',
      });
    }
    cells.push(row);
  }
  const border: Line = { fill: { type: 'solid', color: 'D9D9D9', alpha: op }, width: 1, cap: 'flat', join: 'miter' };
  const W = cols.reduce((a, b) => a + b, 0), H = rows.reduce((a, b) => a + b, 0);
  return [{ t: 'tbl', name: n.name, xf: xfFromLocal(T, 0, 0, W, H), cols, rows, cells, border }];
}

/** Riquadro della slide occupato dal nodo una volta disegnato */
function renderBox(n: SceneNode, ctx: Ctx) {
  const b = boundsOf(n);
  if (!b) return null;
  const [x, y] = applyT(ctx.inv, b.x, b.y);
  return { x, y, w: b.width, h: b.height };
}

/** Ritaglia un rettangolo non ruotato (pieno o immagine) dentro il riquadro di un frame che maschera il contenuto */
function cropEl(el: El, box: { x: number; y: number; w: number; h: number }): El | null {
  if ((el.t !== 'sp' && el.t !== 'pic') || el.xf.rot || el.xf.flipH) return el;
  if (el.t === 'sp' && el.geom.kind !== 'rect') return el;
  if (el.t === 'pic' && (el.fit || (el.geom && el.geom.kind !== 'rect'))) return el;
  const { x, y, w, h } = el.xf;
  const x0 = Math.max(x, box.x), y0 = Math.max(y, box.y);
  const x1 = Math.min(x + w, box.x + box.w), y1 = Math.min(y + h, box.y + box.h);
  if (x1 <= x0 || y1 <= y0) return null;
  const dl = (x0 - x) / w, dt = (y0 - y) / h, dr = (x + w - x1) / w, db = (y + h - y1) / h;
  const xf = { ...el.xf, x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  if (el.t === 'pic') {
    const c = el.crop ?? { l: 0, t: 0, r: 0, b: 0 };
    const sx = 1 - c.l - c.r, sy = 1 - c.t - c.b;
    return { ...el, xf, crop: { l: c.l + dl * sx, r: c.r + dr * sx, t: c.t + dt * sy, b: c.b + db * sy } };
  }
  return { ...el, xf };
}

function group(name: string, els: El[]): El[] {
  if (els.length <= 1) return els;
  return [{ t: 'grp', name, children: els }];
}

const RASTER_TYPES: Record<string, string> = {
  STICKY: 'elementi FigJam', SHAPE_WITH_TEXT: 'elementi FigJam', CONNECTOR: 'connettori', CODE_BLOCK: 'blocchi di codice',
  WIDGET: 'widget', EMBED: 'contenuti incorporati', LINK_UNFURL: 'anteprime di link', MEDIA: 'video e GIF',
  INTERACTIVE_SLIDE_ELEMENT: 'elementi interattivi', HIGHLIGHT: 'evidenziazioni', WASHI_TAPE: 'nastri decorativi', STAMP: 'timbri',
};

async function convNode(n: SceneNode, parentOp: number, ctx: Ctx): Promise<El[]> {
  if (!n.visible || n.type === 'SLICE') return [];
  const op = parentOp * ('opacity' in n ? n.opacity : 1);
  if (op <= 0.001) return [];
  if (RASTER_TYPES[n.type]) return rasterEl(n, parentOp, ctx, RASTER_TYPES[n.type]);
  // come in Pitchdeck: "[PNG]" nel nome del livello lo esporta come immagine
  if (/\[(png|img)\]/i.test(n.name)) return rasterEl(n, parentOp, ctx, 'livelli marcati [PNG]');

  try {
    if (n.type === 'TEXT') {
      const r = await textEls(n, op, ctx);
      return r === 'raster' ? rasterEl(n, parentOp, ctx, 'effetti o riempimenti non convertibili') : r;
    }
    if (n.type === 'TEXT_PATH') return rasterEl(n, parentOp, ctx, 'testo su tracciato');
    if (n.type === 'TABLE') return await tableEls(n, op, ctx);

    if (n.type === 'GROUP' || n.type === 'FRAME' || n.type === 'COMPONENT' || n.type === 'INSTANCE' || n.type === 'COMPONENT_SET' || n.type === 'SECTION') {
      const kids = (n as ChildrenMixin).children as readonly SceneNode[];
      if (kids.some((c) => c.visible && 'isMask' in c && c.isMask)) return rasterEl(n, parentOp, ctx, 'maschere');
      // in Figma l'opacità di un gruppo vale per l'insieme: se i livelli si sovrappongono, passarla
      // a ciascuno cambierebbe l'aspetto (si vedrebbero attraverso), quindi diventa un'immagine
      if ('opacity' in n && n.opacity < 0.999 && overlapsInside(n as SceneNode & ChildrenMixin)) return rasterEl(n, parentOp, ctx, 'gruppi semitrasparenti con livelli sovrapposti');
      // immagini tagliate dal frame (livelli che sbordano o riempimento immagine ritagliato):
      // il frame diventa un'immagine già ritagliata, con il suo contorno; i testi restano modificabili
      if (n.type !== 'GROUP' && n.type !== 'SECTION' && await clipsImage(n as FrameNode, ctx)) return clippedRaster(n as FrameNode, op, parentOp, ctx);
      const out: El[] = [];
      if (n.type !== 'GROUP' && n.type !== 'SECTION') {
        // contenitore: un gruppo che ha opacità propria la passa ai figli
        const shadows = shadowsOf(n, op);
        if (shadows === 'raster') return rasterEl(n, parentOp, ctx, 'sfocature e altri effetti');
        const bg = await shapeEls(n as Shapeish, op, ctx);
        if (bg === 'raster') return rasterEl(n, parentOp, ctx, 'riempimenti non convertibili');
        out.push(...bg);
      } else if (n.type === 'GROUP') {
        const sh = shadowsOf(n, op);
        if (sh === 'raster' || sh.length) return rasterEl(n, parentOp, ctx, 'effetti sui gruppi');
      }
      // contenuto mascherato dal frame
      const clips = 'clipsContent' in n && n.clipsContent;
      const T = mulT(ctx.inv, n.absoluteTransform);
      const unrotated = Math.abs(T[0][1]) < 1e-6 && Math.abs(T[1][0]) < 1e-6 && T[0][0] > 0 && T[1][1] > 0;
      const box = { x: T[0][2], y: T[1][2], w: (n as FrameNode).width, h: (n as FrameNode).height };
      for (const c of kids) {
        let els = await convNode(c, op, ctx);
        if (clips && c.visible) {
          const rb = renderBox(c, ctx);
          const over = rb && (rb.x < box.x - 0.5 || rb.y < box.y - 0.5 || rb.x + rb.w > box.x + box.w + 0.5 || rb.y + rb.h > box.y + box.h + 0.5);
          if (over) {
            if (!unrotated) return rasterEl(n, parentOp, ctx, 'contenuto ritagliato');
            if (c.type !== 'TEXT') {
              const cropped = els.map((e) => cropEl(e, box));
              if (cropped.some((e, i) => e === els[i] && e?.t !== 'txt' && overflows(e, box))) return rasterEl(n, parentOp, ctx, 'contenuto ritagliato');
              els = cropped.filter((e): e is El => !!e);
            }
          }
        }
        out.push(...els);
      }
      return group(n.name, out);
    }

    if ('fillGeometry' in n) {
      const r = await shapeEls(n as Shapeish, op, ctx);
      if (r === 'raster') return rasterEl(n, parentOp, ctx, 'sfocature, sfumature angolari o filtri immagine');
      return group(n.name, r);
    }
  } catch (e) {
    console.warn('Conversione non riuscita', n.name, e);
  }
  return rasterEl(n, parentOp, ctx, 'altri elementi');
}

// ---------------------------------------------------------------------------
// Immagini tagliate da un frame
// ---------------------------------------------------------------------------
const hasImageFill = (n: SceneNode) => 'fills' in n && visiblePaints((n as GeometryMixin).fills).some((p) => p.type === 'IMAGE');

/** Il nodo si vede, cioè è visibile lui e ogni contenitore fino a root? */
function shownIn(n: BaseNode, root: SceneNode) {
  for (let p: BaseNode | null = n; p && p !== root; p = p.parent) if ('visible' in p && !(p as SceneNode).visible) return false;
  return true;
}

/** Il riempimento immagine non sta tutto nel frame (Riempi con proporzioni diverse, o Ritaglia)? */
async function imageFillCropped(n: FrameNode) {
  for (const p of visiblePaints(n.fills)) {
    if (p.type !== 'IMAGE' || !p.imageHash) continue;
    if (p.scaleMode === 'FILL') {
      const { width: iw, height: ih } = await imageSize(p.imageHash);
      if (Math.abs(iw / ih - n.width / Math.max(n.height, 1e-3)) > 1e-3) return true;
    } else if (p.scaleMode === 'CROP' && p.imageTransform) {
      const [[sa, sc, tx], [sb, sd, ty]] = p.imageTransform;
      if (Math.abs(sb) > 1e-6 || Math.abs(sc) > 1e-6 || tx > 1e-4 || ty > 1e-4 || tx + sa < 1 - 1e-4 || ty + sd < 1 - 1e-4) return true;
    }
  }
  return false;
}

/** Il frame taglia un'immagine: un livello con immagine che esce dai bordi, o il suo riempimento immagine ritagliato */
async function clipsImage(n: FrameNode, ctx: Ctx): Promise<boolean> {
  if (await imageFillCropped(n)) return true;
  if (!n.clipsContent) return false;
  const T = mulT(ctx.inv, n.absoluteTransform);
  const box = { x: T[0][2], y: T[1][2], w: n.width, h: n.height };
  const rotated = Math.abs(T[0][1]) > 1e-6 || Math.abs(T[1][0]) > 1e-6;
  const fb = boundsOf(n);
  for (const d of n.findAll((x) => hasImageFill(x))) {
    if (!shownIn(d, n)) continue;
    const rb = renderBox(d, ctx);
    if (!rb) continue;
    const out = rotated
      ? !!fb && (() => { const b = boundsOf(d)!; return b.x < fb.x - 0.5 || b.y < fb.y - 0.5 || b.x + b.width > fb.x + fb.width + 0.5 || b.y + b.height > fb.y + fb.height + 0.5; })()
      : rb.x < box.x - 0.5 || rb.y < box.y - 0.5 || rb.x + rb.w > box.x + box.w + 0.5 || rb.y + rb.h > box.y + box.h + 0.5;
    if (out) return true;
  }
  return false;
}

/**
 * Il frame diventa un'immagine com'è in Figma: contenuto ritagliato e contorno del frame sopra.
 * I testi su cui non si sovrappone nient'altro e che il frame non taglia restano caselle di testo,
 * sopra l'immagine (nella copia da esportare diventano trasparenti).
 */
async function clippedRaster(n: FrameNode, op: number, parentOp: number, ctx: Ctx): Promise<El[]> {
  // livelli in ordine di disegno (prima il contenitore, poi i figli dal basso verso l'alto)
  const order: SceneNode[] = [];
  const walk = (x: SceneNode) => {
    if (!x.visible) return;
    order.push(x);
    if ('children' in x && x.type !== 'BOOLEAN_OPERATION') for (const c of (x as ChildrenMixin).children as readonly SceneNode[]) walk(c);
  };
  for (const c of n.children) walk(c);
  const opacityIn = (x: SceneNode) => {
    let o = op;
    for (let p: BaseNode | null = x; p && p !== n; p = p.parent) if ('opacity' in p) o *= (p as SceneNode & { opacity: number }).opacity;
    return o;
  };
  const inside = (b: Rect, c: Rect) => b.x >= c.x - 0.5 && b.y >= c.y - 0.5 && b.x + b.width <= c.x + c.width + 0.5 && b.y + b.height <= c.y + c.height + 0.5;
  const native: { node: TextNode; els: El[] }[] = [];
  for (let i = 0; i < order.length; i++) {
    const t = order[i];
    if (t.type !== 'TEXT') continue;
    const tb = boundsOf(t);
    if (!tb) continue;
    // nessun livello disegnato sopra che lo tocchi
    const covered = order.slice(i + 1).some((o) => {
      const ob = boundsOf(o);
      return !!ob && rectsOverlap(tb, ob) && (('fills' in o && visiblePaints((o as GeometryMixin).fills).length > 0) || ('strokes' in o && visiblePaints((o as MinimalStrokesMixin).strokes).length > 0) || o.type === 'TEXT');
    });
    if (covered) continue;
    // non tagliato da nessun frame che maschera il contenuto
    let cut = false;
    for (let p: BaseNode | null = t.parent; p; p = p.parent) {
      if ('clipsContent' in p && (p as FrameNode).clipsContent) {
        const pb = boundsOf(p as SceneNode);
        if (pb && !inside(tb, pb)) cut = true;
      }
      if (p === n) break;
    }
    if (cut) continue;
    const r = await textEls(t, opacityIn(t), ctx).catch(() => 'raster' as const);
    if (r !== 'raster') native.push({ node: t, els: r });
  }

  const b = boundsOf(n);
  if (!b || b.width <= 0 || b.height <= 0) return [];
  const { node: copy, dispose } = await tempNode(n);
  let ref: string;
  try {
    if (native.length) {
      const origTexts = n.findAll((x) => x.type === 'TEXT');
      const copyTexts = (copy as FrameNode).findAll((x) => x.type === "TEXT");
      const hide = new Set(native.map((t) => t.node));
      origTexts.forEach((t, i) => { if (hide.has(t as TextNode) && copyTexts[i]) (copyTexts[i] as TextNode).opacity = 0; });
    }
    ref = await exportFull(copy, ctx, b.width);
  } finally {
    dispose();
  }
  note(ctx, 'immagini ritagliate da un frame');
  const [x, y] = applyT(ctx.inv, b.x, b.y);
  const pic: El = { t: 'pic', name: n.name, xf: { x, y, w: b.width, h: b.height, rot: 0, flipH: false }, ref, alpha: parentOp };
  return group(n.name, [pic, ...native.flatMap((t) => t.els)]);
}

/**
 * Copia nascosta di un livello, da esportare e poi rimuovere: in un frame fuori dall'area visibile
 * (Slides) o su un'altra pagina del file (Design), con la stessa rotazione dell'originale.
 */
async function tempNode(n: SceneNode): Promise<{ node: SceneNode; dispose: () => void }> {
  let page = figma.currentPage;
  if (EDITOR === 'design') {
    const other = figma.root.children.find((p) => p !== figma.currentPage);
    if (other) {
      try { await other.loadAsync(); page = other; } catch { /* resta sulla pagina corrente */ }
    }
  }
  const holder = figma.createFrame();
  holder.name = TMP_MARKER + ' ' + n.name;
  page.appendChild(holder);
  tempPages.add(page);
  // la posizione prima di aggiungere il livello (spostando il frame dopo, Figma lo esporta vuoto)
  holder.x = OFF_CANVAS;
  holder.y = OFF_CANVAS;
  holder.fills = [];
  holder.clipsContent = false;
  const c = n.clone();
  holder.appendChild(c);
  const A = n.absoluteTransform;
  c.relativeTransform = [[A[0][0], A[0][1], 0], [A[1][0], A[1][1], 0]];
  // si esporta la copia; il contenitore la tiene fuori dalla vista e viene rimosso con lei
  return { node: c, dispose: () => { if (!holder.removed) holder.remove(); } };
}

/** Nel contenitore ci sono livelli visibili (o il suo riempimento) che si sovrappongono? */
function overlapsInside(n: SceneNode & ChildrenMixin): boolean {
  const boxes = n.children.filter((c) => c.visible).map(boundsOf).filter((b): b is Rect => !!b);
  if ('fills' in n && visiblePaints((n as FrameNode).fills).length && boxes.length) return true;
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (rectsOverlap(boxes[i], boxes[j])) return true;
  return false;
}

const rectsOverlap = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** L'elemento (non ritagliabile) esce dal riquadro? */
function overflows(el: El, box: { x: number; y: number; w: number; h: number }): boolean {
  if (el.t === 'grp') return el.children.some((c) => overflows(c, box));
  const { x, y, w, h, rot } = el.xf;
  const r = (rot * Math.PI) / 180, cw = Math.abs(w * Math.cos(r)) + Math.abs(h * Math.sin(r)), ch = Math.abs(w * Math.sin(r)) + Math.abs(h * Math.cos(r));
  const cx = x + w / 2, cy = y + h / 2;
  return cx - cw / 2 < box.x - 0.5 || cy - ch / 2 < box.y - 0.5 || cx + cw / 2 > box.x + box.w + 0.5 || cy + ch / 2 > box.y + box.h + 0.5;
}

/** Testi visibili di una slide, per la modalità ibrida */
async function textOnly(nodes: readonly SceneNode[], parentOp: number, ctx: Ctx): Promise<El[]> {
  const out: El[] = [];
  for (const n of nodes) {
    if (!n.visible) continue;
    const op = parentOp * ('opacity' in n ? n.opacity : 1);
    if (op <= 0.001) continue;
    if (n.type === 'TEXT') {
      const r = await textEls(n, op, ctx).catch(() => 'raster' as const);
      if (r !== 'raster') out.push(...r);
    } else if ('children' in n && n.type !== 'BOOLEAN_OPERATION') out.push(...(await textOnly(n.children, op, ctx)));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Slide
// ---------------------------------------------------------------------------
const TRANSITION: Record<string, Pick<Transition, 'kind' | 'dir'>> = {
  DISSOLVE: { kind: 'fade' },
  SMART_ANIMATE: { kind: 'morph' },
  SLIDE_FROM_LEFT: { kind: 'cover', dir: 'r' }, SLIDE_FROM_RIGHT: { kind: 'cover', dir: 'l' },
  SLIDE_FROM_TOP: { kind: 'cover', dir: 'd' }, SLIDE_FROM_BOTTOM: { kind: 'cover', dir: 'u' },
  MOVE_FROM_LEFT: { kind: 'cover', dir: 'r' }, MOVE_FROM_RIGHT: { kind: 'cover', dir: 'l' },
  MOVE_FROM_TOP: { kind: 'cover', dir: 'd' }, MOVE_FROM_BOTTOM: { kind: 'cover', dir: 'u' },
  PUSH_FROM_LEFT: { kind: 'push', dir: 'r' }, PUSH_FROM_RIGHT: { kind: 'push', dir: 'l' },
  PUSH_FROM_TOP: { kind: 'push', dir: 'd' }, PUSH_FROM_BOTTOM: { kind: 'push', dir: 'u' },
  SLIDE_OUT_TO_LEFT: { kind: 'pull', dir: 'l' }, SLIDE_OUT_TO_RIGHT: { kind: 'pull', dir: 'r' },
  SLIDE_OUT_TO_TOP: { kind: 'pull', dir: 'u' }, SLIDE_OUT_TO_BOTTOM: { kind: 'pull', dir: 'd' },
  MOVE_OUT_TO_LEFT: { kind: 'pull', dir: 'l' }, MOVE_OUT_TO_RIGHT: { kind: 'pull', dir: 'r' },
  MOVE_OUT_TO_TOP: { kind: 'pull', dir: 'u' }, MOVE_OUT_TO_BOTTOM: { kind: 'pull', dir: 'd' },
};

function transitionOf(slide: Item): Transition | undefined {
  if (slide.type !== 'SLIDE') return undefined;
  try {
    const t = slide.getSlideTransition();
    const m = TRANSITION[t.style];
    const advAfter = t.timing?.type === 'AFTER_DELAY' ? t.timing.delay ?? 0 : undefined;
    if (!m && advAfter === undefined) return undefined;
    return { kind: m?.kind ?? 'fade', dir: m?.dir, dur: m ? t.duration : 0, advAfter };
  } catch {
    return undefined;
  }
}

async function exportFull(node: SceneNode, ctx: Ctx, w: number, crop?: ImageData['crop']): Promise<string> {
  const value = Math.max(0.1, Math.min(4, (ctx.s.rasterPpi / 72) * ctx.scale));
  const bytes = await node.exportAsync({ format: 'PNG', constraint: { type: 'SCALE', value } });
  const ref = 'r:' + ++rasterCount;
  rasters.push({ ref, bytes, displayPt: w * ctx.scale, raster: true, crop });
  return ref;
}

// ---------------------------------------------------------------------------
// Copie temporanee, nascoste all'utente
// ---------------------------------------------------------------------------
/** pagine dove possono restare copie temporanee (Design: anche un'altra pagina del file) */
const tempPages = new Set<PageNode>();
// lontano dalla griglia delle slide (che parte da 240, 240) ma non troppo: a -100000 la precisione
// in virgola mobile cambia il rendering
const OFF_CANVAS = -10000;

/**
 * Copia della slide con i soli livelli scelti, da esportare e poi rimuovere. Non deve comparire nella
 * barra laterale: in Slides non è una slide (una slide clonata entra nella griglia) ma un frame fuori
 * dall'area visibile con lo stesso sfondo; un frame nascosto non si può esportare. In Design va, se
 * c'è, su un'altra pagina del file, senza auto layout perché togliere livelli non sposti gli altri.
 */
async function tempCopy(slide: Item, keep: (i: number) => boolean): Promise<FrameNode | Item> {
  if (EDITOR === 'slides') {
    const f = figma.createFrame();
    f.name = TMP_MARKER + ' ' + slide.name; // subito: se qualcosa va storto la ripulisce cleanupTemp
    // la posizione va data prima di aggiungere i livelli: spostando il frame dopo, Figma lo esporta vuoto
    f.x = OFF_CANVAS;
    f.y = OFF_CANVAS;
    f.resize(slide.width, slide.height);
    f.fills = slide.fills;
    // niente effetti: le slide hanno un'ombra predefinita che Figma non esporta, ma su un frame sì
    f.clipsContent = true;
    slide.children.forEach((k, i) => {
      if (!keep(i)) return;
      const d = k.clone(); // finisce accanto all'originale: lo spostamento è immediato, senza ridisegno
      f.appendChild(d);
      d.relativeTransform = k.relativeTransform;
    });
    return f;
  }
  // prima la pagina, poi la copia: tra clone() e lo spostamento non deve esserci attesa
  const other = figma.root.children.find((p) => p !== figma.currentPage);
  let page = figma.currentPage;
  if (other) {
    try { await other.loadAsync(); page = other; } catch { /* resta sulla pagina corrente */ }
  }
  let c = slide.clone() as Item;
  c.name = TMP_MARKER + ' ' + slide.name;
  page.appendChild(c);
  tempPages.add(page);
  if (c.type === 'INSTANCE') c = (c as InstanceNode).detachInstance() as unknown as Item;
  if ('layoutMode' in c && c.layoutMode !== 'NONE') (c as FrameNode).layoutMode = 'NONE';
  [...c.children].forEach((k, i) => { if (!keep(i)) k.remove(); });
  return c;
}

// ---------------------------------------------------------------------------
// Appiattimento di metodi di fusione e sfondi sfocati
// ---------------------------------------------------------------------------
const NORMAL_BLEND = new Set(['NORMAL', 'PASS_THROUGH']);

/** Il livello dipende da ciò che ha sotto (metodo di fusione o sfondo sfocato)? */
function needsBackdrop(n: SceneNode): boolean {
  if (!n.visible) return false;
  if ('blendMode' in n && !NORMAL_BLEND.has(n.blendMode)) return true;
  if ('effects' in n && n.effects.some((e) => e.visible && (e.type === 'BACKGROUND_BLUR' || (('blendMode' in e) && e.blendMode && e.blendMode !== 'NORMAL')))) return true;
  const paints = [('fills' in n ? n.fills : []), ('strokes' in n ? n.strokes : [])];
  for (const p of paints) if (Array.isArray(p) && (p as Paint[]).some((x) => x.visible !== false && x.blendMode && x.blendMode !== 'NORMAL')) return true;
  if (n.type === 'TEXT' && n.fills === figma.mixed) {
    if (n.getStyledTextSegments(['fills']).some((seg) => (seg.fills as Paint[]).some((x) => x.visible !== false && x.blendMode && x.blendMode !== 'NORMAL'))) return true;
  }
  return 'children' in n && n.type !== 'BOOLEAN_OPERATION' ? n.children.some(needsBackdrop) : false;
}

interface Zone { top: number; members: Set<number>; b: { x: number; y: number; w: number; h: number } }

/**
 * Zone da appiattire, come le "regioni atomiche" dell'appiattitore di InDesign: un livello con metodo
 * di fusione o sfondo sfocato, insieme a tutti i livelli sotto di lui che toccano la zona, diventa
 * un'unica immagine ritagliata sulla zona. I livelli sopra e quelli che non la toccano restano nativi.
 */
function flattenZones(kids: readonly SceneNode[], ctx: Ctx, W: number, H: number): Zone[] {
  const box = kids.map((k) => (k.visible ? renderBox(k, ctx) : null));
  const hit = (a: Zone['b'], b: Zone['b'] | null) => !!b && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  const grow = (z: Zone, b: Zone['b']) => {
    const x0 = Math.min(z.b.x, b.x), y0 = Math.min(z.b.y, b.y);
    z.b = { x: x0, y: y0, w: Math.max(z.b.x + z.b.w, b.x + b.w) - x0, h: Math.max(z.b.y + z.b.h, b.y + b.h) - y0 };
  };
  let zones: Zone[] = [];
  kids.forEach((k, i) => {
    if ('isMask' in k && k.isMask) return;
    if (box[i] && needsBackdrop(k)) zones.push({ top: i, members: new Set([i]), b: { ...box[i]! } });
  });
  for (let changed = true; changed;) {
    changed = false;
    // ogni livello sotto la cima della zona che la tocca ne fa parte
    for (const z of zones) {
      for (let i = 0; i < z.top; i++) {
        if (z.members.has(i) || !box[i] || ('isMask' in kids[i] && (kids[i] as SceneNode & { isMask: boolean }).isMask)) continue;
        if (hit(z.b, box[i])) { z.members.add(i); grow(z, box[i]!); changed = true; }
      }
    }
    // zone che si toccano diventano una sola immagine
    outer: for (let a = 0; a < zones.length; a++) for (let b = a + 1; b < zones.length; b++) {
      if (!hit(zones[a].b, zones[b].b)) continue;
      const za = zones[a], zb = zones[b];
      zb.members.forEach((m) => za.members.add(m));
      za.top = Math.max(za.top, zb.top);
      grow(za, zb.b);
      zones = zones.filter((z) => z !== zb);
      changed = true;
      break outer;
    }
  }
  // dentro la slide, su pixel interi
  for (const z of zones) {
    const x0 = Math.max(0, Math.floor(z.b.x)), y0 = Math.max(0, Math.floor(z.b.y));
    const x1 = Math.min(W, Math.ceil(z.b.x + z.b.w)), y1 = Math.min(H, Math.ceil(z.b.y + z.b.h));
    z.b = { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
  }
  return zones.filter((z) => z.b.w > 0 && z.b.h > 0);
}

async function convertSlide(slide: Item, s: Settings, scale: number, W: number, H: number): Promise<{ ir: SlideIR; reasons: Map<string, number> }> {
  const ctx: Ctx = { s, inv: invT(slide.absoluteTransform), scale, reasons: new Map() };
  const w = slide.width, h = slide.height;
  const ir: SlideIR = {
    name: slide.name, w, h, scale, ox: (W - w * scale) / 2, oy: (H - h * scale) / 2,
    bg: null, els: [], hidden: !!slide.isSkippedSlide,
    transition: s.transitions && caps.transitions ? transitionOf(slide) : undefined,
  };
  const full: Xf = { x: 0, y: 0, w, h, rot: 0, flipH: false };

  if (s.mode === 'image') {
    ir.els.push({ t: 'pic', name: slide.name, xf: full, ref: await exportFull(slide, ctx, w), alpha: 1 });
    return { ir, reasons: ctx.reasons };
  }

  if (s.mode === 'hybrid') {
    // copia temporanea con i testi trasparenti -> immagine di sfondo; i testi originali diventano caselle
    // di testo (opacità 0 e non "nascosti": negli auto layout un livello nascosto sposta gli altri)
    const copy = await tempCopy(slide, () => true);
    try {
      for (const t of copy.findAllWithCriteria({ types: ['TEXT'] })) t.opacity = 0;
      ir.els.push({ t: 'pic', name: 'Sfondo', xf: full, ref: await exportFull(copy, ctx, w), alpha: 1 });
    } finally {
      copy.remove();
    }
    ir.els.push(...(await textOnly(slide.children, 1, ctx)));
    return { ir, reasons: ctx.reasons };
  }

  // Modificabile: sfondo della slide + oggetti nativi
  const bgPaints = visiblePaints(slide.fills);
  const bgFills: Fill[] = [];
  for (const p of bgPaints) {
    const f = await paintToFill(p, w, h, 1, ctx);
    if (f === 'raster') {
      bgFills.length = 0;
      const copy = await tempCopy(slide, () => false);
      try {
        ir.els.push({ t: 'pic', name: 'Sfondo', xf: full, ref: await exportFull(copy, ctx, w), alpha: 1 });
        note(ctx, 'sfondi non convertibili');
      } finally {
        copy.remove();
      }
      break;
    }
    if (f) bgFills.push(f);
  }
  if (bgFills.length) {
    const first = bgFills[0];
    if (first.type !== 'image' && (first.type !== 'solid' || first.alpha >= 0.999)) ir.bg = bgFills.shift()!;
    for (const f of bgFills) {
      ir.els.push(f.type === 'image'
        ? { t: 'pic', name: 'Sfondo', xf: full, ref: f.ref, alpha: f.alpha, crop: f.crop, fit: f.fit }
        : { t: 'sp', name: 'Sfondo', xf: full, geom: { kind: 'rect' }, fill: f, line: null, shadows: [] });
    }
  }
  if (slide.children.some((c) => c.visible && 'isMask' in c && c.isMask)) note(ctx, 'maschere sulla slide (ignorate)');

  const kids = slide.children;
  const zones = flattenZones(kids, ctx, w, h);
  const zoneOf = new Map<number, Zone>();
  for (const z of zones) for (const m of z.members) zoneOf.set(m, z);
  for (let i = 0; i < kids.length; i++) {
    const c = kids[i];
    if ('isMask' in c && c.isMask) continue;
    const z = zoneOf.get(i);
    if (!z) { ir.els.push(...(await convNode(c, 1, ctx))); continue; }
    if (z.top !== i) continue; // va nell'immagine della zona, al posto del livello più in alto
    const copy = await tempCopy(slide, (j) => z.members.has(j));
    try {
      const crop = { x: z.b.x / w, y: z.b.y / h, w: z.b.w / w, h: z.b.h / h };
      const ref = await exportFull(copy, ctx, z.b.w, crop);
      ir.els.push({ t: 'pic', name: 'Fusione appiattita', xf: { x: z.b.x, y: z.b.y, w: z.b.w, h: z.b.h, rot: 0, flipH: false }, ref, alpha: 1 });
      note(ctx, 'metodi di fusione e sfondi sfocati (appiattiti)');
    } finally {
      copy.remove();
    }
  }
  return { ir, reasons: ctx.reasons };
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------
let cancelled = false;

function cleanupTemp() {
  if (EDITOR === 'slides') for (const s of flatSlides()) if (s.name.startsWith(TMP_MARKER)) s.remove();
  const walk = (nodes: readonly SceneNode[]) => {
    for (const n of nodes) {
      if (n.name.startsWith(TMP_MARKER)) n.remove();
      else if (n.type === 'SECTION') walk(n.children);
    }
  };
  for (const p of new Set([figma.currentPage, ...tempPages])) walk(p.children);
}

async function runExport(s: Settings) {
  cancelled = false;
  cleanupTemp();
  caps = CAPS[s.target] ?? CAPS.powerpoint;
  images.clear();
  rasters.length = 0;
  rasterCount = 0;

  const slides = pickSlides(s);
  if (!slides.length) {
    post({ type: 'error', message: `Nessun${EDITOR === 'slides' ? 'a slide' : ' frame'} da esportare con le impostazioni scelte.` });
    return;
  }

  // dimensione della presentazione: proporzioni della prima slide, larghezza scelta (PowerPoint: da 1 a 56 pollici)
  const w0 = slides[0].width, h0 = slides[0].height;
  let W = s.slideWidthPt > 0 ? s.slideWidthPt : w0;
  let H = (W * h0) / w0;
  const k = Math.min(1, 4032 / Math.max(W, H));
  W *= k; H *= k;
  if (Math.min(W, H) < 72) { const g = 72 / Math.min(W, H); W *= g; H *= g; }

  const reasons = new Map<string, number>();
  const noun = EDITOR === 'slides' ? 'Slide' : 'Frame';
  for (let i = 0; i < slides.length; i++) {
    if (cancelled) {
      cleanupTemp();
      post({ type: 'error', message: 'Esportazione annullata.' });
      return;
    }
    const slide = slides[i];
    post({ type: 'progress', done: i, total: slides.length, label: `${noun} ${i + 1}/${slides.length}: ${slide.name}` });
    const scale = Math.min(W / slide.width, H / slide.height);
    const r = await convertSlide(slide, s, scale, W, H);
    for (const [why, n] of r.reasons) reasons.set(why, (reasons.get(why) ?? 0) + n);
    post({ type: 'slide', order: i, slide: r.ir });
  }

  let i = 0;
  const total = images.size + rasters.length;
  for (const [hash, displayPt] of images) {
    if (cancelled) { post({ type: 'error', message: 'Esportazione annullata.' }); return; }
    post({ type: 'progress', done: i++, total, label: `Immagini ${i}/${total}…` });
    const img = figma.getImageByHash(hash);
    const bytes = img ? await img.getBytesAsync() : null;
    if (bytes) post({ type: 'image', image: { ref: 'img:' + hash, bytes, displayPt, raster: false } });
  }
  for (const r of rasters) {
    post({ type: 'progress', done: i++, total, label: `Immagini ${i}/${total}…` });
    post({ type: 'image', image: r });
  }
  const rasterized = [...reasons.values()].reduce((a, b) => a + b, 0);
  const warnings = [...reasons.entries()].map(([why, n]) => `${n}× ${why}`);
  post({ type: 'progress', done: total, total, label: 'Composizione della presentazione…' });
  post({ type: 'export-done', total: slides.length, widthPt: W, heightPt: H, rasterized, warnings });
  images.clear();
  rasters.length = 0;
}

figma.ui.onmessage = async (msg: ToPlugin) => {
  switch (msg.type) {
    case 'store-font':
      try {
        await storeFont(msg.name, msg.bytes);
        post({ type: 'font-stored', name: msg.name, ok: true });
      } catch (e) {
        post({ type: 'font-stored', name: msg.name, ok: false, error: String(e) });
      }
      break;
    case 'remove-font':
      await removeFont(msg.name).catch(() => undefined);
      break;
    case 'save-settings':
      await figma.clientStorage.setAsync(STORAGE_KEY, msg.settings);
      break;
    case 'cancel':
      cancelled = true;
      break;
    case 'close':
      figma.closePlugin();
      break;
    case 'export':
      try {
        await figma.clientStorage.setAsync(STORAGE_KEY, msg.settings);
        await runExport(msg.settings);
      } catch (e) {
        cleanupTemp();
        post({ type: 'error', message: e instanceof Error ? e.message : String(e) });
      }
      break;
  }
};

(async () => {
  cleanupTemp();
  const saved = (await figma.clientStorage.getAsync(STORAGE_KEY)) as Partial<Settings> | undefined;
  post({ type: 'init', slides: slideInfos(), settings: { ...DEFAULTS, ...saved }, docName: figma.root.name, editor: EDITOR });
  post({ type: 'stored-fonts', files: await storedFonts().catch(() => []) });
  post({ type: 'fonts-used', fonts: (() => { try { return usedFonts(); } catch { return []; } })() });
})();

figma.on('selectionchange', () => {
  post({ type: 'slides', slides: slideInfos() });
});

figma.on('currentpagechange', () => {
  post({ type: 'slides', slides: slideInfos() });
  try { post({ type: 'fonts-used', fonts: usedFonts() }); } catch { /* pagina non caricata */ }
});
