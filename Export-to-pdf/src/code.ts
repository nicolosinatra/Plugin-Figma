/// <reference types="@figma/plugin-typings" />
import { DEFAULT_SETTINGS, DESIGN_DEFAULTS, Editor, FLAT_MARKER, Settings, SlideInfo, StoredFont, ToPlugin, ToUI, UsedFont } from './shared';

const TMP_MARKER = '⧗ pdf-export-tmp';
const EDITOR: Editor = figma.editorType === 'slides' ? 'slides' : 'design';
// impostazioni separate per editor: in Design la pagina di base resta come in Figma
const STORAGE_KEY = EDITOR === 'slides' ? 'settings-v1' : 'settings-design-v1';
const DEFAULTS: Settings = EDITOR === 'slides' ? DEFAULT_SETTINGS : { ...DEFAULT_SETTINGS, ...DESIGN_DEFAULTS };
const FONT_INDEX = 'fonts-index';

figma.showUI(__html__, { width: 380, height: 640, themeColors: true });

function post(msg: ToUI) {
  figma.ui.postMessage(msg);
}

// ---------------------------------------------------------------------------
// RPC verso l'UI: la codifica delle immagini usa il <canvas> dell'iframe
// ---------------------------------------------------------------------------
let rpcId = 0;
const pending = new Map<number, (r: { bytes: Uint8Array | null; mime?: string; error?: string }) => void>();

function askUI(msg: { type: 'encode-raster'; bytes: Uint8Array; settings: Settings }) {
  const id = ++rpcId;
  return new Promise<{ bytes: Uint8Array | null; mime?: string; error?: string }>((resolve) => {
    pending.set(id, resolve);
    post({ ...msg, id } as ToUI);
  });
}

// ---------------------------------------------------------------------------
// Pagine da esportare: le slide (Slides) o i frame di primo livello della pagina (Design)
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
  // righe: un frame appartiene alla riga se la sua parte alta cade dentro la riga corrente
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
  return EDITOR === 'slides' ? flatSlides() : designFrames();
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
  return items.map((s, i) => ({
    index: i + 1,
    name: s.name,
    skipped: !!s.isSkippedSlide,
    selected: sel.has(s.id),
    width: s.width,
    height: s.height,
  }));
}

/** "1-3, 5, 8-" -> insieme di indici 1-based */
export function parseRange(text: string, max: number): Set<number> {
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
    // le slide saltate si escludono solo con "Tutte"; se l'utente le sceglie esplicitamente le esportiamo
    if (s.range === 'all' && slide.isSkippedSlide && !s.includeSkipped) return false;
    return true;
  });
}

function pageScale(s: Settings, slide: Item) {
  return s.pageWidthPt > 0 ? s.pageWidthPt / slide.width : 1;
}

// ---------------------------------------------------------------------------
// Font: quelli usati nelle slide e i file salvati dall'utente
// ---------------------------------------------------------------------------
async function usedFonts(): Promise<UsedFont[]> {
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
// Export
// ---------------------------------------------------------------------------
let cancelled = false;

function cleanupTemp() {
  if (EDITOR === 'slides') for (const s of flatSlides()) if (s.name.startsWith(TMP_MARKER)) s.remove();
  for (const p of new Set([figma.currentPage, ...tempPages]))
    for (const n of p.children) if (n.name.startsWith(TMP_MARKER)) n.remove();
}

// ---------------------------------------------------------------------------
// Appiattimento della trasparenza (come l'appiattitore di InDesign per PDF/X-1a):
// i livelli con trasparenza, fusione, effetti o maschere — e tutto ciò che sta sotto —
// diventano un'unica immagine di sfondo; i livelli sopra restano vettoriali, testo compreso.
// ---------------------------------------------------------------------------
const OPAQUE_BLEND = new Set(['NORMAL', 'PASS_THROUGH']);

/** blendOnly: conta solo i metodi di fusione (gli unici che cambiano tinta in Anteprima) */
function transparentPaints(paints: readonly Paint[] | PluginAPI['mixed'] | undefined, blendOnly = false): boolean {
  if (!paints || paints === figma.mixed) return false;
  return (paints as readonly Paint[]).some((p) => p.visible !== false && (
    (p.blendMode !== undefined && !OPAQUE_BLEND.has(p.blendMode))
    || (!blendOnly && (
      (p.opacity ?? 1) < 0.999
      || (p.type === 'SOLID' ? false
        : p.type.startsWith('GRADIENT') ? (p as GradientPaint).gradientStops.some((st) => st.color.a < 0.999)
          : p.type !== 'IMAGE')))));
}

function hasTransparency(n: SceneNode, blendOnly: boolean): boolean {
  if (!n.visible) return false;
  if ('blendMode' in n && !OPAQUE_BLEND.has(n.blendMode)) return true;
  if (!blendOnly) {
    if ('opacity' in n && n.opacity < 0.999) return true;
    if ('isMask' in n && n.isMask) return true;
    if ('effects' in n && n.effects.some((e) => e.visible)) return true;
  }
  if ('fills' in n) {
    if (n.fills === figma.mixed && n.type === 'TEXT') {
      if (n.getStyledTextSegments(['fills']).some((seg) => transparentPaints(seg.fills, blendOnly))) return true;
    } else if (transparentPaints(n.fills, blendOnly)) return true;
  }
  if ('strokes' in n && transparentPaints(n.strokes, blendOnly)) return true;
  if ('children' in n) return n.children.some((c) => hasTransparency(c, blendOnly));
  return false;
}

/** pagine dove possono restare copie temporanee (Design: anche un'altra pagina del file) */
const tempPages = new Set<PageNode>();
// lontano dalla griglia delle slide (che parte da 240, 240) ma non troppo: a -100000 la precisione
// in virgola mobile cambia il rendering
const OFF_CANVAS = -10000;

/**
 * Copia temporanea modificabile, nascosta all'utente: non deve comparire e sparire nella barra
 * laterale. In Slides non è una slide (una slide clonata entra nella griglia) ma un frame fuori
 * dall'area visibile con lo stesso sfondo e copie dei livelli; un frame nascosto non si può
 * esportare. In Design va, se c'è, su un'altra pagina del file.
 */
async function tempClone(slide: Item): Promise<Item> {
  let c: Item;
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
    // clone() mette la copia accanto all'originale: lo spostamento è immediato, senza ridisegno
    for (const k of slide.children) {
      const d = k.clone();
      f.appendChild(d);
      d.relativeTransform = k.relativeTransform;
    }
    c = f;
  } else {
    // prima la pagina, poi la copia: tra clone() e lo spostamento non deve esserci attesa
    const other = figma.root.children.find((p) => p !== figma.currentPage);
    let page = figma.currentPage;
    if (other) {
      try { await other.loadAsync(); page = other; } catch { /* resta sulla pagina corrente */ }
    }
    c = slide.clone() as Item;
    c.name = TMP_MARKER + ' ' + slide.name;
    page.appendChild(c); // fuori dalle sezioni, per poterla ritrovare e rimuovere
    if (c.type === 'INSTANCE') c = (c as InstanceNode).detachInstance() as unknown as Item;
    // senza auto layout: togliendo dei livelli gli altri non devono spostarsi
    if ('layoutMode' in c && c.layoutMode !== 'NONE') (c as FrameNode).layoutMode = 'NONE';
    tempPages.add(page);
  }
  return c;
}

type Rect = { x: number; y: number; width: number; height: number };
const boundsOf = (n: SceneNode): Rect | null =>
  ('absoluteRenderBounds' in n ? (n as any).absoluteRenderBounds as Rect | null : null) ?? n.absoluteBoundingBox ?? null;
const overlaps = (a: Rect | null, b: Rect | null) =>
  !a || !b || (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height);

/**
 * Restituisce il PDF della slide appiattita, o null se non c'è nulla da appiattire.
 * Sfondo raster e livelli vettoriali stanno nello stesso PDF di Figma: l'immagine diventa il
 * primo livello di una copia temporanea della slide (Figma esporta sempre lo sfondo pieno
 * della slide, quindi due PDF sovrapposti si coprirebbero).
 */
async function flattenSlide(slide: Item, s: Settings, k: number): Promise<{ pdf: Uint8Array; png: Uint8Array } | null> {
  const blendOnly = s.transparency === 'blend';
  const kids = slide.children;
  const slideTransparent = transparentPaints(slide.fills, blendOnly)
    // le ombre di una slide non vengono esportate: contano solo quelle dei frame di Design
    || (!blendOnly && EDITOR === 'design' && 'effects' in slide && slide.effects.some((e) => e.visible));
  // "regioni atomiche" come in InDesign: va nello sfondo raster un livello trasparente e ogni
  // livello sotto di esso che lo tocca; tutto il resto resta vettoriale, sopra l'immagine
  const raster = new Set<number>();
  const box = kids.map(boundsOf);
  for (let i = kids.length - 1; i >= 0; i--) {
    if (!kids[i].visible) continue;
    if (hasTransparency(kids[i], blendOnly)) { raster.add(i); continue; }
    for (const j of raster) if (j > i && overlaps(box[i], box[j])) { raster.add(i); break; }
  }
  if (!raster.size && !slideTransparent) return null; // resta tutto vettoriale

  const inches = (slide.width * k) / 72;
  const scale = Math.max(0.05, Math.min(4, (s.flattenPpi * inches) / slide.width));
  let png: Uint8Array;
  const back = await tempClone(slide);
  try {
    [...back.children].forEach((c, i) => { if (!raster.has(i)) c.remove(); });
    png = await back.exportAsync({ format: 'PNG', constraint: { type: 'SCALE', value: scale } });
  } finally {
    back.remove();
  }
  const front = await tempClone(slide);
  try {
    [...front.children].forEach((c, i) => { if (raster.has(i)) c.remove(); });
    // segnaposto a tinta unita: l'immagine la mette la UI nel PDF al suo posto. Un riempimento
    // immagine di Figma non va bene: createImage rifiuta oltre 4096 px e, con immagini pesanti,
    // l'export PDF può partire prima che sia caricata e scrivere una tinta unita al suo posto.
    const rect = figma.createRectangle();
    rect.name = 'Sfondo appiattito';
    front.insertChild(0, rect);
    if ('layoutMode' in front && front.layoutMode !== 'NONE') rect.layoutPositioning = 'ABSOLUTE';
    rect.x = 0;
    rect.y = 0;
    rect.resize(slide.width, slide.height);
    rect.fills = [{ type: 'SOLID', color: FLAT_MARKER }];
    return { pdf: await front.exportAsync({ format: 'PDF' }), png };
  } finally {
    front.remove();
  }
}

async function runExport(s: Settings) {
  cancelled = false;
  cleanupTemp();

  const slides = pickSlides(s);
  if (!slides.length) {
    post({ type: 'error', message: `Nessun${EDITOR === 'slides' ? 'a slide' : ' frame'} da esportare con le impostazioni scelte.` });
    return;
  }

  for (let i = 0; i < slides.length; i++) {
    if (cancelled) {
      post({ type: 'error', message: 'Esportazione annullata.' });
      return;
    }
    const slide = slides[i];
    const k = pageScale(s, slide);
    post({ type: 'progress', done: i, total: slides.length, label: `${EDITOR === 'slides' ? 'Slide' : 'Frame'} ${i + 1}/${slides.length}: ${slide.name}` });

    if (s.mode === 'raster') {
      const inches = (slide.width * k) / 72;
      const scale = Math.max(0.05, Math.min(4, (s.rasterPpi * inches) / slide.width));
      const png = await slide.exportAsync({ format: 'PNG', constraint: { type: 'SCALE', value: scale } });
      const res = await askUI({ type: 'encode-raster', bytes: png, settings: s });
      if (!res.bytes) throw new Error(res.error || 'Codifica immagine non riuscita');
      post({ type: 'slide-raster', order: i, name: slide.name, bytes: res.bytes, mime: res.mime || 'image/jpeg', width: slide.width * k, height: slide.height * k });
      continue;
    }

    if (s.transparency !== 'live') {
      const flat = await flattenSlide(slide, s, k);
      if (flat) {
        post({ type: 'slide-pdf', order: i, name: slide.name, bytes: flat.pdf, width: slide.width * k, height: slide.height * k, flatImage: flat.png });
        continue;
      }
    }

    // Vettoriale: export nativo di Figma; le immagini vengono ottimizzate dopo, nel PDF
    const pdf = await slide.exportAsync({ format: 'PDF' });
    post({ type: 'slide-pdf', order: i, name: slide.name, bytes: pdf, width: slide.width * k, height: slide.height * k });
  }
  post({ type: 'progress', done: slides.length, total: slides.length, label: 'Composizione del PDF…' });
  post({ type: 'export-done', total: slides.length });
}

figma.ui.onmessage = async (msg: ToPlugin) => {
  switch (msg.type) {
    case 'image-result': {
      const cb = pending.get(msg.id);
      pending.delete(msg.id);
      cb?.({ bytes: msg.bytes, mime: msg.mime, error: msg.error });
      break;
    }
    case 'save-settings':
      await figma.clientStorage.setAsync(STORAGE_KEY, msg.settings);
      break;
    case 'cancel':
      cancelled = true;
      break;
    case 'close':
      figma.closePlugin();
      break;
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
  post({ type: 'fonts-used', fonts: await usedFonts().catch(() => []) });
})();

figma.on('selectionchange', () => {
  post({ type: 'slides', slides: slideInfos() });
});

// in Design si esportano i frame della pagina aperta
figma.on('currentpagechange', async () => {
  post({ type: 'slides', slides: slideInfos() });
  post({ type: 'fonts-used', fonts: await usedFonts().catch(() => []) });
});
