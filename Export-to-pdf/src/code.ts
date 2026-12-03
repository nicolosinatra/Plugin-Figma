/// <reference types="@figma/plugin-typings" />
import { DEFAULT_SETTINGS, DESIGN_DEFAULTS, Editor, Settings, SlideInfo, StoredFont, ToPlugin, ToUI, UsedFont } from './shared';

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
  for (const n of figma.currentPage.children) if (n.name.startsWith(TMP_MARKER)) n.remove();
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
