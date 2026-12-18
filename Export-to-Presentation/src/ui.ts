import { CAPS, DEFAULT_SETTINGS, Editor, ImageData, Settings, SlideInfo, SlideIR, TARGET_NAME, ToPlugin, ToUI, UsedFont } from './shared';
import { buildPptx, EmbeddedFamily, fontFace, Media } from './pptx';
import { buildFace, LoadedFont, loadFonts, panoseHex, Slot, toEOT } from './fontfile';
import { downloadFont, findGoogleFont } from './google-fonts';
import { zip } from './zip';
import { encodeImage, EncodeReport } from './imaging';

const $ = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T;
const send = (msg: ToPlugin) => parent.postMessage({ pluginMessage: msg }, '*');

const PRESETS: Record<string, Partial<Settings>> = {
  smallest: { downsample: 'bicubic', targetPpi: 96, thresholdPpi: 144, compression: 'auto', quality: 0.6, rasterPpi: 96 },
  screen: { downsample: 'bicubic', targetPpi: 150, thresholdPpi: 225, compression: 'auto', quality: 0.8, rasterPpi: 150 },
  high: { downsample: 'bicubic', targetPpi: 220, thresholdPpi: 330, compression: 'auto', quality: 0.92, rasterPpi: 220 },
  max: { downsample: 'none', targetPpi: 300, thresholdPpi: 450, compression: 'none', quality: 0.95, rasterPpi: 300 },
};
const PRESET_KEYS: (keyof Settings)[] = ['downsample', 'targetPpi', 'thresholdPpi', 'compression', 'quality', 'rasterPpi'];

let settings: Settings = { ...DEFAULT_SETTINGS };
let slides: SlideInfo[] = [];
let docName = 'Presentazione';
let editor: Editor = 'slides';
let usedFonts: UsedFont[] = [];
const noun = () => (editor === 'slides' ? 'slide' : 'frame');
let busy = false;

// ---------------------------------------------------------------------------
// Font usati, file dei font e sostituzioni
// ---------------------------------------------------------------------------
interface FontFile { name: string; fonts: LoadedFont[]; error?: string; source?: 'google' }
const fontFiles = new Map<string, FontFile>();
const loadedFonts = () => [...fontFiles.values()].flatMap((f) => f.fonts);

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
function findLoaded(u: { family: string; style: string }): LoadedFont | undefined {
  const fam = norm(u.family), sty = norm(u.style);
  return loadedFonts().find((lf) => norm(lf.family) === fam && norm(lf.style) === sty)
    ?? loadedFonts().find((lf) => norm(lf.key) === fam + sty || norm(lf.key) === `${fam}${sty === 'regular' ? '' : sty}`);
}

/** Licenza del font (OS/2 fsType): 2 = incorporamento vietato, 0x200 = solo bitmap */
const restricted = (lf: LoadedFont) => (lf.fsType & 0x0f) === 2 || (lf.fsType & 0x200) !== 0;

/** Cosa diventano i font con l'app scelta: incorporati (PowerPoint), allegati (Keynote, Canva) o niente */
function fontUse(s = settings): 'embed' | 'attach' | 'none' {
  if (s.mode === 'image' || s.target === 'gslides' || !s.embedFonts) return 'none';
  return s.target === 'powerpoint' ? 'embed' : 'attach';
}

/** "famiglia|stile" dei font usati che verranno incorporati o allegati */
function namedSet(): Set<string> {
  const out = new Set<string>();
  if (fontUse() === 'none') return out;
  for (const u of usedFonts) {
    const lf = findLoaded(u);
    if (lf && !restricted(lf) && !settings.fontMap[u.family]?.trim()) out.add(`${u.family}|${u.style}`);
  }
  return out;
}

// font mancanti scaricati da Google Fonts: non vengono salvati (spazio limitato), si riscaricano
type GState = 'loading' | 'done' | 'none' | 'error';
const googleState = new Map<string, GState>();
const gKey = (u: UsedFont) => `${u.family}|${u.style}`;
let googlePending: Promise<void>[] = [];

function fetchMissingFonts() {
  if (!settings.googleFonts || fontUse() === 'none') return;
  for (const u of usedFonts) {
    const st = googleState.get(gKey(u));
    if (settings.fontMap[u.family]?.trim() || findLoaded(u) || st === 'loading' || st === 'none' || st === 'done') continue;
    googleState.set(gKey(u), 'loading');
    googlePending.push((async () => {
      let state: GState = 'none';
      try {
        const f = await findGoogleFont(u.family, u.style);
        if (f) {
          const name = 'Google Fonts · ' + f.filename;
          if (!fontFiles.has(name)) {
            const bytes = await downloadFont(f);
            if (!bytes) throw new Error('download');
            if (!fontFiles.has(name)) addFontFile(name, bytes, false, 'google');
          }
          state = findLoaded(u) ? 'done' : 'none';
        }
      } catch {
        state = 'error';
      }
      googleState.set(gKey(u), state);
      renderFonts();
    })());
  }
}

function addFontFile(name: string, bytes: Uint8Array, persist: boolean, source?: FontFile['source']) {
  const entry: FontFile = { name, fonts: [], source };
  try {
    entry.fonts = loadFonts(bytes);
    if (!entry.fonts.length) entry.error = 'nessun font nel file';
  } catch (e) {
    entry.error = e instanceof Error ? e.message : 'file non valido';
  }
  fontFiles.set(name, entry);
  if (persist && !entry.error) send({ type: 'store-font', name, bytes });
  renderFonts();
}

async function handleFiles(list: FileList | null) {
  for (const f of Array.from(list ?? [])) addFontFile(f.name, new Uint8Array(await f.arrayBuffer()), true);
}
$('fontFiles').addEventListener('change', (e) => { handleFiles((e.target as HTMLInputElement).files); (e.target as HTMLInputElement).value = ''; });
{
  const drop = $('drop');
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); handleFiles(e.dataTransfer?.files ?? null); });
}

function renderFonts() {
  const ul = $<HTMLUListElement>('fontList');
  ul.innerHTML = '';
  const use = fontUse();
  const named = namedSet();
  const fams = new Map<string, UsedFont[]>();
  for (const f of usedFonts) fams.set(f.family, [...(fams.get(f.family) ?? []), f]);
  for (const [family, styles] of fams) {
    const li = document.createElement('li');
    const mapped = settings.fontMap[family]?.trim();
    li.classList.toggle('mapped', !!mapped);
    const faces = [...new Set(styles.map((s) => {
      const f = fontFace(family, s.style, settings, named);
      return f.face + (f.b ? ' grassetto' : '') + (f.i ? ' corsivo' : '');
    }))];
    // stato dei file dei font (solo se vengono incorporati o allegati)
    let ok = false, state = '';
    if (use !== 'none' && !mapped) {
      const missing = styles.filter((s) => !findLoaded(s));
      const banned = styles.filter((s) => { const lf = findLoaded(s); return lf && restricted(lf); });
      const loading = missing.some((s) => googleState.get(gKey(s)) === 'loading');
      ok = !missing.length && !banned.length;
      const offline = missing.some((s) => googleState.get(gKey(s)) === 'error');
      state = loading ? 'download da Google Fonts…'
        : missing.length ? `manca ${missing.map((s) => s.style).join(', ')}${offline ? ' (Google Fonts non raggiungibile)' : ''}`
          : banned.length ? 'la licenza vieta di incorporarlo'
            : use === 'embed' ? 'incorporato' : 'allegato';
    }
    li.innerHTML = `<span class="st ${ok ? 'ok' : 'miss'}">${ok ? '✓' : 'Aa'}</span><span class="fam"><span class="name"></span><span class="meta"></span></span>`;
    (li.querySelector('.name') as HTMLElement).textContent = family;
    const chars = styles.reduce((n, s) => n + s.chars, 0);
    (li.querySelector('.meta') as HTMLElement).textContent = [state, `${chars} car.`, faces.join(', ')].filter(Boolean).join(' · ');
    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = 'Sostituisci con…';
    input.value = settings.fontMap[family] ?? '';
    input.dataset.family = family;
    li.appendChild(input);
    ul.appendChild(li);
  }
  if (!ul.children.length) {
    const li = document.createElement('li');
    li.innerHTML = '<span class="st miss">–</span><span class="name">Nessun testo rilevato</span>';
    ul.appendChild(li);
  }
  // file caricati (rimovibili)
  if (use === 'none') return;
  for (const f of fontFiles.values()) {
    if (f.source === 'google') continue;
    const li = document.createElement('li');
    li.innerHTML = `<span class="st ${f.error ? 'miss' : 'ok'}">${f.error ? '–' : '✓'}</span><span class="fam"><span class="name"></span><span class="meta"></span></span>`;
    (li.querySelector('.name') as HTMLElement).textContent = f.name;
    const fam = [...new Set(f.fonts.map((lf) => lf.family))].join(', ');
    (li.querySelector('.meta') as HTMLElement).textContent = f.error ?? `${fam} · ${f.fonts.length} ${f.fonts.length === 1 ? 'stile' : 'stili'}${f.fonts.some((lf) => lf.variable) ? ' (variable)' : ''}`;
    const b = document.createElement('button');
    b.textContent = '✕';
    b.title = 'Rimuovi';
    b.onclick = (e) => { e.preventDefault(); fontFiles.delete(f.name); send({ type: 'remove-font', name: f.name }); renderFonts(); };
    li.appendChild(b);
    ul.appendChild(li);
  }
}

function fontMapFromList(): Record<string, string> {
  const map: Record<string, string> = { ...settings.fontMap };
  document.querySelectorAll<HTMLInputElement>('#fontList input[data-family]').forEach((i) => {
    const v = i.value.trim();
    if (v) map[i.dataset.family!] = v;
    else delete map[i.dataset.family!];
  });
  return map;
}

// ---------------------------------------------------------------------------
// Form <-> settings
// ---------------------------------------------------------------------------
function render() {
  const s = settings;
  document.querySelectorAll<HTMLInputElement>('input[name=range]').forEach((r) => (r.checked = r.value === s.range));
  document.querySelectorAll<HTMLInputElement>('input[name=mode]').forEach((r) => (r.checked = r.value === s.mode));
  document.querySelectorAll<HTMLInputElement>('input[name=target]').forEach((r) => (r.checked = r.value === s.target));
  $<HTMLSelectElement>('slideNumbers').value = s.slideNumbers;
  $('customRange').value = s.customRange;
  $('includeSkipped').checked = s.includeSkipped;
  $<HTMLSelectElement>('slideWidthPt').value = String(s.slideWidthPt);
  $('transitions').checked = s.transitions;
  $('weightsAsFamily').checked = s.weightsAsFamily;
  $('widenText').checked = s.widenText;
  $('embedFonts').checked = s.embedFonts;
  $('googleFonts').checked = s.googleFonts;
  $<HTMLSelectElement>('downsample').value = s.downsample;
  $('targetPpi').value = String(s.targetPpi);
  $('thresholdPpi').value = String(s.thresholdPpi);
  $('rasterPpi').value = String(s.rasterPpi);
  $<HTMLSelectElement>('compression').value = s.compression;
  $('quality').value = String(s.quality);
  renderFonts();
  syncDependent();
}

function read(): Settings {
  const radio = (name: string) => (document.querySelector(`input[name=${name}]:checked`) as HTMLInputElement)?.value;
  const num = (id: string, def: number) => {
    const v = parseFloat($(id).value);
    return Number.isFinite(v) && v > 0 ? v : def;
  };
  return {
    target: (radio('target') as Settings['target']) ?? 'powerpoint',
    slideNumbers: $<HTMLSelectElement>('slideNumbers').value as Settings['slideNumbers'],
    mode: (radio('mode') as Settings['mode']) ?? 'editable',
    range: (radio('range') as Settings['range']) ?? 'all',
    customRange: $('customRange').value,
    includeSkipped: $('includeSkipped').checked,
    slideWidthPt: parseFloat($<HTMLSelectElement>('slideWidthPt').value) || 0,
    transitions: $('transitions').checked,
    weightsAsFamily: $('weightsAsFamily').checked,
    widenText: $('widenText').checked,
    fontMap: fontMapFromList(),
    embedFonts: $('embedFonts').checked,
    googleFonts: $('googleFonts').checked,
    downsample: $<HTMLSelectElement>('downsample').value as Settings['downsample'],
    targetPpi: num('targetPpi', 150),
    thresholdPpi: Math.max(num('thresholdPpi', 225), num('targetPpi', 150)),
    compression: $<HTMLSelectElement>('compression').value as Settings['compression'],
    quality: parseFloat($('quality').value),
    rasterPpi: num('rasterPpi', 150),
  };
}

function matchPreset(s: Settings) {
  for (const [name, p] of Object.entries(PRESETS)) if (PRESET_KEYS.every((k) => p[k] === s[k])) return name;
  return 'custom';
}

const TARGET_HINT: Record<Settings['target'], string> = {
  powerpoint: 'File .pptx con testi, forme, tracciati, sfumature e ombre nativi. Metodi di fusione, sfondi sfocati, sfocature e maschere diventano immagini dall’aspetto identico.',
  keynote: 'File .pptx da aprire con Keynote (File › Apri). Come per PowerPoint, ma ombre interne, sfumature a rombo e contorni sfumati diventano immagini; i tratteggi diventano quelli di Keynote e i pesi intermedi dei font usano il loro nome (es. Inter Medium).',
  gslides: 'File .pptx da importare in Google Slides (File › Importa slide, o caricandolo su Drive). Google Slides non ha spaziatura tra le lettere, maiuscoletto, ombre del testo né trasparenza nelle sfumature: il testo resta modificabile senza questi dettagli, le forme che li usano diventano immagini. Le caselle di testo che in Figma non vanno a capo vengono allargate, perché Google Slides le manderebbe a capo.',
  canva: 'File .pptx da caricare su Canva (Crea un progetto › Importa file). L’import di Canva è limitato: testi, rettangoli, ellissi, linee e immagini restano modificabili; tracciati, sfumature e ombre diventano immagini dall’aspetto identico. Le transizioni non vengono esportate.',
};

const FONT_HINT: Record<Settings['target'], string> = {
  powerpoint: 'PowerPoint mostra i font incorporati anche dove non sono installati (Windows e Mac), con il peso esatto. Un plugin non può leggere i font installati: caricali qui una volta e verranno ricordati; quelli gratuiti di Google Fonts vengono scaricati da soli. Per un font che manca, scrivi accanto alla famiglia quello da usare al suo posto (es. <i>Arial</i>).',
  keynote: 'Keynote non legge i font incorporati nei .pptx: usa quelli installati sul Mac. Con i font allegati ottieni uno .zip con la presentazione e i font, con i nomi che la presentazione si aspetta: installali (doppio clic › Installa) prima di aprirla. Allega solo font che la licenza ti permette di condividere. Per un font che manca, scrivi accanto alla famiglia quello da usare al suo posto (es. <i>Helvetica Neue</i>).',
  gslides: 'Google Slides usa solo i font del suo catalogo (Google Fonts) e ignora quelli incorporati: gli altri diventano Arial. Sostituisci le famiglie che non sono su Google Fonts con una che c’è (es. <i>Inter</i>).',
  canva: 'Canva non legge i font incorporati nei .pptx e sostituisce quelli che non ha. Con i font allegati ottieni uno .zip con la presentazione e i font: caricali su Canva (Brand Kit › Font, con Canva Pro) prima di importare la presentazione. Allega solo font che la licenza ti permette di condividere. Per un font che manca, scrivi accanto alla famiglia quello da usare al suo posto.',
};

const EMBED_LABEL: Record<Settings['target'], string> = {
  powerpoint: 'Incorpora i font nel file, così si vedono anche dove non sono installati',
  keynote: 'Allega i font da installare (scarichi uno .zip con presentazione e font)',
  gslides: '',
  canva: 'Allega i font da caricare su Canva (scarichi uno .zip con presentazione e font)',
};

const MODE_HINT: Record<Settings['mode'], string> = {
  editable: 'Testi, forme, tracciati, immagini e tabelle diventano oggetti nativi, modificabili. Solo ciò che l’app non sa disegnare diventa un’immagine, con lo stesso aspetto.',
  hybrid: 'La grafica di ogni slide diventa un’immagine di sfondo e i testi restano modificabili sopra: aspetto identico a Figma, testo correggibile.',
  image: 'Ogni slide diventa un’unica immagine: aspetto identico a Figma, ma nulla è modificabile.',
};

function syncDependent() {
  const s = settings;
  $('customRow').classList.toggle('hidden', s.range !== 'custom');
  $('thresholdRow').classList.toggle('hidden', s.downsample === 'none');
  $('targetPpi').toggleAttribute('disabled', s.downsample === 'none' || busy);
  $('textSection').classList.toggle('hidden', s.mode === 'image');
  const caps = CAPS[s.target];
  $('transitionsRow').classList.toggle('hidden', editor !== 'slides' || !caps.transitions);
  $('transitionsLabel').textContent = s.target === 'powerpoint' ? 'Converti le transizioni (Smart Animate diventa Morph)' : 'Converti le transizioni';
  $('targetHint').textContent = TARGET_HINT[s.target];
  $('fontHint').innerHTML = FONT_HINT[s.target];
  $('embedRow').classList.toggle('hidden', s.target === 'gslides');
  $('embedLabel').textContent = EMBED_LABEL[s.target];
  const files = fontUse(s) !== 'none';
  $('googleRow').classList.toggle('hidden', !files);
  $('drop').classList.toggle('hidden', !files);
  $('weightsAsFamily').closest('label')!.classList.toggle('hidden', s.target === 'gslides' || s.target === 'canva');
  if (!busy) $('export').textContent = `Esporta per ${TARGET_NAME[s.target]}`;
  $('vectorOpts').classList.toggle('hidden', s.mode !== 'editable');
  $('rasterLabel').textContent = s.mode === 'editable' ? 'Elementi rasterizzati' : s.mode === 'hybrid' ? 'Immagine di sfondo' : 'Risoluzione slide';
  const lossy = s.compression === 'auto';
  $('qualityBlock').classList.toggle('hidden', !lossy);
  $('qualityVal').textContent = Math.round(s.quality * 100) + '%';
  { const q = $<HTMLInputElement>('quality'); const p = (s.quality - +q.min) / (+q.max - +q.min); q.style.setProperty('--p', (p * 100).toFixed(1) + '%'); }
  const qp = $<HTMLSelectElement>('qualityPreset');
  const opts = Array.from(qp.options).map((o) => parseFloat(o.value));
  qp.value = String(opts.reduce((a, b) => (Math.abs(b - s.quality) < Math.abs(a - s.quality) ? b : a)));
  $<HTMLSelectElement>('preset').value = matchPreset(s);
  $('modeHint').textContent = MODE_HINT[s.mode];
  $('itemsLabel').textContent = editor === 'slides' ? 'Slide' : 'Frame';
  const first = slides[0];
  $('sizeHint').textContent = (s.slideWidthPt === 0 && first ? `${Math.round(first.width)} × ${Math.round(first.height)} pt. ` : '')
    + `Le proporzioni seguono la prima ${noun()}; ${editor === 'slides' ? 'le slide' : 'i frame'} di proporzioni diverse vengono centrat${editor === 'slides' ? 'e' : 'i'}. Il formato determina i ppi effettivi delle immagini.`;
  updateCount();
}

function parseRangeCount(text: string, max: number) {
  const out = new Set<number>();
  for (const part of text.split(/[,;\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d*)\s*-\s*(\d*)$/);
    if (m) for (let i = Math.max(1, +m[1] || 1); i <= Math.min(max, m[2] ? +m[2] : max); i++) out.add(i);
    else if (/^\d+$/.test(part) && +part >= 1 && +part <= max) out.add(+part);
  }
  return out.size;
}

function updateCount() {
  const total = slides.length;
  const skipped = slides.filter((x) => x.skipped).length;
  const sel = slides.filter((x) => x.selected).length;
  let n = total;
  if (settings.range === 'all') n = settings.includeSkipped ? total : total - skipped;
  if (settings.range === 'selection') n = sel;
  if (settings.range === 'custom') n = parseRangeCount(settings.customRange, total);
  $('slideCount').textContent = editor === 'slides'
    ? `${n} di ${total} slide verranno esportate` + (skipped ? ` · ${skipped} saltate` : '') + (sel ? ` · ${sel} selezionate` : '')
    : (total ? `${n} di ${total} frame della pagina verranno esportati` + (sel ? ` · ${sel} selezionati` : '') : 'Nessun frame in questa pagina');
  $('includeSkipped').closest('label')!.classList.toggle('hidden', settings.range !== 'all' || !skipped);
  if (!busy) ($('export') as HTMLButtonElement).disabled = n === 0;
}

let saveTimer = 0;
function onChange(e: Event) {
  const t = e.target as HTMLElement;
  if (t.id === 'preset') {
    const p = PRESETS[(t as HTMLSelectElement).value];
    if (p) settings = { ...settings, ...p };
    render();
  } else if (t.id === 'fontFiles') {
    return;
  } else if ((t as HTMLInputElement).name === 'target') {
    // ogni app ha il suo modo di chiamare i pesi intermedi dei font
    const target = (t as HTMLInputElement).value as Settings['target'];
    settings = { ...read(), target, weightsAsFamily: CAPS[target].weightNames };
    render();
    fetchMissingFonts();
  } else if (t.id === 'qualityPreset') {
    settings = { ...read(), quality: parseFloat((t as HTMLSelectElement).value) };
    render();
  } else {
    settings = read();
    if (t.id === 'weightsAsFamily' || t.id === 'embedFonts' || t.id === 'googleFonts' || (t as HTMLInputElement).name === 'mode' || (t as HTMLInputElement).dataset?.family) {
      if (e.type === 'change') { fetchMissingFonts(); renderFonts(); }
    }
    syncDependent();
  }
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => send({ type: 'save-settings', settings }), 400);
}
document.querySelector('main')!.addEventListener('input', onChange);
document.querySelector('main')!.addEventListener('change', onChange);

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------
let parts: SlideIR[] = [];
let encoding: Promise<[string, (Media & EncodeReport) | null]>[] = [];

function setStatus(text: string, err = false) {
  const el = $('status');
  el.textContent = text;
  el.classList.toggle('err', err);
}

function setBusy(b: boolean) {
  busy = b;
  ($('export') as HTMLButtonElement).disabled = b;
  $('cancel').textContent = b ? 'Annulla' : 'Chiudi';
  $('progress').classList.toggle('hidden', !b);
  document.querySelectorAll<HTMLInputElement>('main input, main select').forEach((el) => (el.disabled = b));
  if (!b) syncDependent();
}

const fmt = (n: number) => (n > 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');

$('export').addEventListener('click', () => {
  settings = read();
  parts = [];
  encoding = [];
  setBusy(true);
  setStatus('Preparazione…');
  send({ type: 'export', settings });
});

$('cancel').addEventListener('click', () => send(busy ? { type: 'cancel' } : { type: 'close' }));

function queueImage(img: ImageData) {
  const s = settings;
  encoding.push(encodeImage(img.bytes, img.displayPt, s, img.crop)
    .then((m): [string, (Media & EncodeReport) | null] => [img.ref, m])
    .catch((): [string, null] => [img.ref, null]));
}

interface PreparedFonts {
  families: EmbeddedFamily[];
  files: { name: string; bytes: Uint8Array }[];
  named: Set<string>;
  count: number;
  missing: string[];
  failed: string[];
}

/**
 * Un font statico per ogni stile usato, con il nome che compare nelle caselle di testo:
 * in EOT dentro il .pptx (PowerPoint) o come file .ttf/.otf da installare (Keynote, Canva).
 */
function prepareFonts(use: 'embed' | 'attach'): PreparedFonts {
  const out: PreparedFonts = { families: [], files: [], named: new Set(), count: 0, missing: [], failed: [] };
  const candidates = namedSet();
  const fams = new Map<string, EmbeddedFamily>();
  const done = new Set<string>();
  for (const u of [...usedFonts].sort((a, b) => b.chars - a.chars)) {
    if (settings.fontMap[u.family]?.trim()) continue;
    const label = `${u.family} ${u.style}`;
    const lf = findLoaded(u);
    if (!lf) { out.missing.push(label); continue; }
    if (restricted(lf)) { out.failed.push(label); continue; }
    const f = fontFace(u.family, u.style, settings, candidates);
    const slot: Slot = f.b ? (f.i ? 'boldItalic' : 'bold') : f.i ? 'italic' : 'regular';
    const k = `${f.face}|${slot}`;
    if (done.has(k)) continue; // due stili di Figma con lo stesso nome in PowerPoint: vale il più usato
    try {
      const face = buildFace(lf, f.face, slot);
      if (use === 'embed') {
        const fam = fams.get(f.face) ?? { typeface: f.face, panose: panoseHex(face), slots: {} };
        fam.slots[slot] = toEOT(face);
        fams.set(f.face, fam);
      } else {
        const ext = face.sfnt[0] === 0x4f ? 'otf' : 'ttf'; // 'OTTO'
        out.files.push({ name: `Font da installare/${face.full.replace(/[\\/:*?"<>|]+/g, '_')}.${ext}`, bytes: face.sfnt });
      }
      done.add(k);
      out.named.add(`${u.family}|${u.style}`);
      out.count++;
    } catch {
      out.failed.push(label);
    }
  }
  out.families = [...fams.values()];
  return out;
}

async function assemble(msg: Extract<ToUI, { type: 'export-done' }>) {
  setStatus('Compressione delle immagini…');
  const results = await Promise.all(encoding);
  encoding = [];
  const media = new Map<string, Media>();
  let before = 0, after = 0, downsampled = 0, failed = 0;
  for (const [ref, m] of results) {
    if (!m) { failed++; continue; }
    media.set(ref, { bytes: m.bytes, ext: m.ext });
    before += m.before;
    after += m.bytes.length;
    if (m.downsampled) downsampled++;
  }

  // font: incorporati (PowerPoint) o allegati (Keynote, Canva)
  const use = fontUse();
  let fonts: PreparedFonts = { families: [], files: [], named: new Set(), count: 0, missing: [], failed: [] };
  if (use !== 'none') {
    if (googlePending.length) {
      setStatus('Download dei font da Google Fonts…');
      await Promise.allSettled(googlePending);
      googlePending = [];
    }
    setStatus(use === 'embed' ? 'Incorporazione dei font…' : 'Preparazione dei font…');
    await new Promise((r) => setTimeout(r, 0));
    fonts = prepareFonts(use);
  }

  setStatus('Scrittura della presentazione…');
  const files = buildPptx(parts.filter(Boolean), media, {
    title: docName, widthPt: msg.widthPt, heightPt: msg.heightPt, settings,
    fonts: fonts.families, namedWeights: fonts.named,
  });
  const pptx = await zip(files);
  const safe = (n: string) => n.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim() || 'Presentazione';
  let bytes = pptx;
  if (fonts.files.length) {
    bytes = await zip([{ name: `${safe(docName)}.pptx`, bytes: pptx }, ...fonts.files]);
    download(bytes, `${safe(docName)}.zip`, 'application/zip');
  } else {
    download(bytes, `${safe(docName)}.pptx`, 'application/vnd.openxmlformats-officedocument.presentationml.presentation');
  }

  const details: string[] = [];
  if (fonts.count) details.push(`${fonts.count} ${fonts.count === 1 ? 'stile' : 'stili'} di font ${use === 'embed' ? 'incorporati' : 'allegati'}`);
  if (fonts.missing.length) details.push(`senza file: ${fonts.missing.join(', ')}`);
  if (fonts.failed.length) details.push(`non incorporabili: ${fonts.failed.join(', ')}`);
  if (msg.rasterized) details.push(`${msg.rasterized} elementi resi come immagine (${msg.warnings.join(', ')})`);
  if (downsampled) details.push(`${downsampled} immagini sottocampionate`);
  if (failed) details.push(`${failed} immagini non leggibili`);
  if (before) details.push(`immagini ${fmt(before)} → ${fmt(after)}`);
  const n = msg.total;
  setStatus(`✓ Presentazione di ${n} ${n === 1 ? noun() : editor === 'slides' ? 'slide' : 'frame'}, ${fmt(bytes.length)}` + (details.length ? ' · ' + details.join(' · ') : ''));
}

function download(bytes: Uint8Array, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ---------------------------------------------------------------------------
// Messaggi dal plugin
// ---------------------------------------------------------------------------
window.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data?.pluginMessage as ToUI | undefined;
  if (!msg) return;
  switch (msg.type) {
    case 'init':
      slides = msg.slides;
      docName = msg.docName;
      editor = msg.editor;
      settings = { ...DEFAULT_SETTINGS, ...msg.settings, fontMap: { ...(msg.settings.fontMap ?? {}) } };
      render();
      break;
    case 'slides':
      slides = msg.slides;
      syncDependent();
      break;
    case 'fonts-used':
      usedFonts = msg.fonts;
      renderFonts();
      fetchMissingFonts();
      break;
    case 'stored-fonts':
      for (const f of msg.files) addFontFile(f.name, f.bytes, false);
      fetchMissingFonts();
      break;
    case 'font-stored':
      if (!msg.ok) setStatus(`Il font ${msg.name} è caricato ma non può essere ricordato (spazio esaurito).`, true);
      break;
    case 'slide':
      parts[msg.order] = msg.slide;
      break;
    case 'image':
      queueImage(msg.image);
      break;
    case 'progress':
      ($('progress') as HTMLProgressElement).value = msg.total ? msg.done / msg.total : 0;
      setStatus(msg.label);
      break;
    case 'export-done':
      try {
        await assemble(msg);
      } catch (e) {
        setStatus('Errore durante la scrittura della presentazione: ' + (e instanceof Error ? e.message : e), true);
      } finally {
        parts = [];
        setBusy(false);
      }
      break;
    case 'error':
      parts = [];
      encoding = [];
      setBusy(false);
      setStatus(msg.message, true);
      break;
  }
};

render();
