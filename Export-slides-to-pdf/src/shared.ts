// Tipi condivisi tra il thread del plugin (code.ts) e l'interfaccia (ui.ts)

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
}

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
};

export interface UsedFont { family: string; style: string; chars: number }
export interface StoredFont { name: string; bytes: Uint8Array }

export interface SlideInfo {
  index: number; // 1-based, ordine di presentazione
  name: string;
  skipped: boolean;
  selected: boolean;
  width: number;
  height: number;
}

// Messaggi plugin -> UI
export type ToUI =
  | { type: 'init'; slides: SlideInfo[]; settings: Settings; docName: string }
  | { type: 'slides'; slides: SlideInfo[] }
  | { type: 'fonts-used'; fonts: UsedFont[] }
  | { type: 'stored-fonts'; files: StoredFont[] }
  | { type: 'font-stored'; name: string; ok: boolean; error?: string }
  | { type: 'encode-raster'; id: number; bytes: Uint8Array; settings: Settings }
  | { type: 'slide-pdf'; order: number; bytes: Uint8Array; width: number; height: number }
  | { type: 'slide-raster'; order: number; bytes: Uint8Array; mime: string; width: number; height: number }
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
