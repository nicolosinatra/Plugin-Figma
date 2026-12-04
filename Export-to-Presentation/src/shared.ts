// Tipi condivisi tra il thread del plugin (code.ts) e l'interfaccia (ui.ts)

/**
 * editable: testo, forme e immagini diventano oggetti nativi di PowerPoint/Keynote
 * hybrid:   la grafica è un'immagine di sfondo, i testi restano modificabili sopra
 * image:    ogni slide è un'unica immagine (fedeltà massima, nulla di modificabile)
 */
export type ExportMode = 'editable' | 'hybrid' | 'image';
export type Compression = 'auto' | 'png' | 'none';
export type Downsample = 'none' | 'bicubic' | 'average';

export interface Settings {
  mode: ExportMode;
  range: 'all' | 'selection' | 'custom';
  customRange: string;
  /** Le slide saltate vengono incluse come slide nascoste */
  includeSkipped: boolean;
  /** Larghezza della slide in punti (0 = come Figma, 1 px = 1 pt) */
  slideWidthPt: number;
  /** Converte le transizioni di Figma Slides in transizioni di PowerPoint/Keynote */
  transitions: boolean;

  // --- Testo ---
  /**
   * "Helvetica Neue Medium" come nome del font per i pesi intermedi, invece di Normale/Grassetto.
   * Funziona solo con i font statici installati: i font variable hanno un'unica famiglia.
   */
  weightsAsFamily: boolean;
  /** Allarga un poco le caselle di testo a larghezza fissa, per non far andare a capo righe che in Figma ci stanno */
  widenText: boolean;
  /** Sostituzioni di famiglia: "Neue Regrade" -> "Arial" */
  fontMap: Record<string, string>;

  // --- Immagini ---
  downsample: Downsample;
  targetPpi: number;
  thresholdPpi: number;
  compression: Compression;
  /** Qualità JPEG 0..1 */
  quality: number;
  /** Risoluzione degli elementi rasterizzati (slide come immagine, sfondi, effetti non convertibili) */
  rasterPpi: number;
}

export type Editor = 'slides' | 'design';

export const DEFAULT_SETTINGS: Settings = {
  mode: 'editable',
  range: 'all',
  customRange: '',
  includeSkipped: true,
  slideWidthPt: 960, // 13,333 in: widescreen 16:9 di PowerPoint/Keynote
  transitions: true,
  weightsAsFamily: false,
  widenText: true,
  fontMap: {},
  downsample: 'bicubic',
  targetPpi: 150,
  thresholdPpi: 225,
  compression: 'auto',
  quality: 0.8,
  rasterPpi: 150,
};

export const DESIGN_DEFAULTS: Partial<Settings> = {};

export interface UsedFont { family: string; style: string; chars: number }

/** Una slide (Slides) o un frame di primo livello della pagina (Design) */
export interface SlideInfo {
  index: number;
  name: string;
  skipped: boolean;
  selected: boolean;
  width: number;
  height: number;
}

// ---------------------------------------------------------------------------
// Modello intermedio della presentazione: coordinate in px di Figma, nello spazio della slide.
// La conversione in EMU e in XML avviene nell'interfaccia (pptx.ts).
// ---------------------------------------------------------------------------

/** Riquadro non ruotato + rotazione attorno al centro, come <a:xfrm> */
export interface Xf { x: number; y: number; w: number; h: number; rot: number; flipH: boolean }
/** Margini in frazioni (0..1) del riquadro: ritaglio dell'immagine o rientro dentro la forma */
export interface Inset { l: number; t: number; r: number; b: number }
export interface Stop { pos: number; color: string; alpha: number }

export type Fill =
  | { type: 'solid'; color: string; alpha: number }
  | { type: 'grad'; kind: 'linear' | 'circle' | 'rect'; angle: number; cx: number; cy: number; stops: Stop[] }
  | { type: 'image'; ref: string; alpha: number; crop?: Inset; fit?: Inset };

export interface Line {
  fill: Fill;
  width: number;
  dash?: number[];
  cap: 'flat' | 'rnd' | 'sq';
  join: 'miter' | 'round' | 'bevel';
  /** frecce alle estremità: triangle, arrow, oval, diamond */
  head?: string;
  tail?: string;
}

export interface Shadow { inner: boolean; color: string; alpha: number; blur: number; dx: number; dy: number }

/** Comandi di tracciato in coordinate locali della forma (px) */
export type PathCmd = (string | number)[];
export interface Path { cmds: PathCmd[]; fill: boolean; stroke: boolean }

export type Geom =
  | { kind: 'rect' }
  | { kind: 'roundRect'; r: number }
  | { kind: 'ellipse' }
  | { kind: 'path'; paths: Path[] };

export interface Run {
  text: string;
  family: string;
  style: string;
  size: number; // px
  fill: Fill | null;
  u: boolean;
  strike: boolean;
  cap: 'none' | 'all' | 'small';
  spc: number; // px
  link?: string;
  /** a capo forzato (U+2028) */
  br?: boolean;
  line?: Line | null;
}

export interface Para {
  align: 'l' | 'ctr' | 'r' | 'just';
  lnPx: number; // 0 = interlinea automatica
  before: number;
  after: number;
  indent: number;
  marL: number;
  lvl: number;
  list: 'none' | 'bullet' | 'number';
  runs: Run[];
  /** stile dell'a capo, per le righe vuote */
  end: Run;
}

export interface Cell { fill: Fill | null; paras: Para[]; anchor: 't' | 'ctr' | 'b' }

export type El =
  | { t: 'sp'; name: string; xf: Xf; geom: Geom; fill: Fill | null; line: Line | null; shadows: Shadow[] }
  | { t: 'txt'; name: string; xf: Xf; anchor: 't' | 'ctr' | 'b'; wrap: boolean; paras: Para[]; shadows: Shadow[] }
  | { t: 'pic'; name: string; xf: Xf; ref: string; alpha: number; geom?: Geom; crop?: Inset; fit?: Inset; line?: Line | null; shadows?: Shadow[] }
  | { t: 'tbl'; name: string; xf: Xf; cols: number[]; rows: number[]; cells: Cell[][]; border: Line | null }
  | { t: 'grp'; name: string; children: El[] };

export interface Transition {
  kind: 'fade' | 'push' | 'cover' | 'pull' | 'morph';
  dir?: 'l' | 'r' | 'u' | 'd';
  dur: number; // secondi
  advAfter?: number; // secondi, per le transizioni automatiche
}

export interface SlideIR {
  name: string;
  /** dimensione in px di Figma */
  w: number;
  h: number;
  /** pt per px e spostamento in pt, per centrare frame di proporzioni diverse */
  scale: number;
  ox: number;
  oy: number;
  bg: Fill | null;
  els: El[];
  hidden: boolean;
  transition?: Transition;
}

export interface ImageData {
  ref: string;
  bytes: Uint8Array;
  /** larghezza massima a cui l'immagine intera compare, in pt */
  displayPt: number;
  /** esportazione di Figma (slide, sfondo o elemento rasterizzato) */
  raster: boolean;
}

// Messaggi plugin -> UI
export type ToUI =
  | { type: 'init'; slides: SlideInfo[]; settings: Settings; docName: string; editor: Editor }
  | { type: 'slides'; slides: SlideInfo[] }
  | { type: 'fonts-used'; fonts: UsedFont[] }
  | { type: 'slide'; order: number; slide: SlideIR }
  | { type: 'image'; image: ImageData }
  | { type: 'progress'; done: number; total: number; label: string }
  | { type: 'export-done'; total: number; widthPt: number; heightPt: number; rasterized: number; warnings: string[] }
  | { type: 'error'; message: string };

// Messaggi UI -> plugin
export type ToPlugin =
  | { type: 'export'; settings: Settings }
  | { type: 'cancel' }
  | { type: 'save-settings'; settings: Settings }
  | { type: 'close' };
