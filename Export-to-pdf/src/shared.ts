// Tipi condivisi tra il thread del plugin (code.ts) e l'interfaccia (ui.ts)

/** Tinta del segnaposto dello sfondo appiattito: valori a 8 bit improbabili in un progetto */
export const FLAT_MARKER = { r: 3 / 255, g: 251 / 255, b: 7 / 255 };

export type ExportMode = 'vector' | 'raster';
export type Compression = 'auto' | 'jpeg' | 'png' | 'none';
export type Downsample = 'none' | 'bicubic' | 'average';

export interface Settings {
  /** vector: testo/forme vettoriali + immagini ottimizzate; raster: ogni slide diventa un'immagine */
  mode: ExportMode;
  range: 'all' | 'selection' | 'custom';
  customRange: string;
  includeSkipped: boolean;
  /** Larghezza della pagina PDF in punti (0 = come Figma, 1 px = 1 pt) */
  pageWidthPt: number;

  // --- Immagini (come "Compressione" in InDesign) ---
  downsample: Downsample;
  targetPpi: number;
  thresholdPpi: number;
  compression: Compression;
  /** Qualità JPEG 0..1 */
  quality: number;
  /** Unisce le immagini identiche ripetute su più slide */
  dedupe: boolean;
  /** Sostituisce il testo "a tracciati" di Figma con testo reale e font incorporati */
  embedFonts: boolean;
  /** Scarica da Google Fonts (github.com/google/fonts) i font usati che non sono stati caricati */
  googleFonts: boolean;

  // --- Solo modalità raster ---
  rasterPpi: number;

  /** single: un unico PDF con tutte le pagine; separate: un PDF per slide/frame, in un archivio ZIP */
  grouping: 'single' | 'separate';

  // --- Colore e trasparenza (come "Output" e "Avanzate" in InDesign) ---
  /** none: i valori restano quelli del documento; convert: converte nel profilo di destinazione */
  colorConversion: 'none' | 'convert';
  destProfile: 'srgb' | 'p3' | 'adobergb';
  /** include: colori etichettati col profilo (ICC); none: DeviceRGB senza profilo */
  profileInclusion: 'include' | 'none';
  /**
   * live: trasparenza attiva (come PDF/X-4); blend: appiattisce solo i livelli con metodo di fusione,
   * che Anteprima calcola nello spazio colore dello schermo; flatten: appiattisce tutto (come PDF/X-1a)
   */
  transparency: 'live' | 'blend' | 'flatten';
  /** risoluzione delle aree rasterizzate dall'appiattimento */
  flattenPpi: number;
}

/** Editor in cui gira il plugin: Figma Slides o Figma Design */
export type Editor = 'slides' | 'design';

export const DEFAULT_SETTINGS: Settings = {
  mode: 'vector',
  range: 'all',
  customRange: '',
  includeSkipped: false,
  pageWidthPt: 960, // 13,333 in: formato widescreen 16:9 di PowerPoint/Keynote
  downsample: 'bicubic',
  targetPpi: 150,
  thresholdPpi: 225,
  compression: 'auto',
  quality: 0.8,
  dedupe: true,
  embedFonts: true,
  googleFonts: true,
  rasterPpi: 150,
  grouping: 'single',
  colorConversion: 'none',
  destProfile: 'srgb',
  profileInclusion: 'include',
  transparency: 'blend',
  flattenPpi: 300,
};

/** In Design i frame hanno dimensioni libere: di base la pagina resta come in Figma */
export const DESIGN_DEFAULTS: Partial<Settings> = { pageWidthPt: 0 };

export interface UsedFont { family: string; style: string; chars: number }
export interface StoredFont { name: string; bytes: Uint8Array }

/** Una slide (Slides) o un frame di primo livello della pagina (Design) */
export interface SlideInfo {
  index: number; // 1-based, ordine di presentazione o di lettura
  name: string;
  skipped: boolean;
  selected: boolean;
  width: number;
  height: number;
}

// Messaggi plugin -> UI
export type ToUI =
  | { type: 'init'; slides: SlideInfo[]; settings: Settings; docName: string; editor: Editor }
  | { type: 'slides'; slides: SlideInfo[] }
  | { type: 'fonts-used'; fonts: UsedFont[] }
  | { type: 'stored-fonts'; files: StoredFont[] }
  | { type: 'font-stored'; name: string; ok: boolean; error?: string }
  | { type: 'encode-raster'; id: number; bytes: Uint8Array; settings: Settings }
  /** flatImage: PNG dello sfondo appiattito, da mettere al posto del rettangolo FLAT_MARKER */
  | { type: 'slide-pdf'; order: number; name: string; bytes: Uint8Array; width: number; height: number; flatImage?: Uint8Array }
  | { type: 'slide-raster'; order: number; name: string; bytes: Uint8Array; mime: string; width: number; height: number }
  | { type: 'progress'; done: number; total: number; label: string }
  | { type: 'export-done'; total: number }
  | { type: 'error'; message: string };

// Messaggi UI -> plugin
export type ToPlugin =
  | { type: 'export'; settings: Settings }
  | { type: 'cancel' }
  | { type: 'save-settings'; settings: Settings }
  | { type: 'image-result'; id: number; bytes: Uint8Array | null; mime?: string; error?: string }
  | { type: 'store-font'; name: string; bytes: Uint8Array }
  | { type: 'remove-font'; name: string }
  | { type: 'close' };
