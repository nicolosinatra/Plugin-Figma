import { PDFDocument } from 'pdf-lib';
import { DEFAULT_SETTINGS, Editor, FLAT_MARKER, Settings, SlideInfo, ToPlugin, ToUI, UsedFont } from './shared';
import { zipStore } from './zip';
import { embedRealFonts, LoadedFont, loadFonts } from './pdf-fonts';
import { downloadFont, findGoogleFont } from './google-fonts';
import { encodeRaster } from './imaging';
import { emptyReport, optimizePdf } from './pdf-optimize';
import { manageColor } from './pdf-color';
import { fitPage, patternFillsToShadings, placeFlatImage } from './pdf-compat';

const $ = <T extends HTMLElement = HTMLInputElement>(id: string) => document.getElementById(id) as T;
const send = (msg: ToPlugin) => parent.postMessage({ pluginMessage: msg }, '*');

const PRESETS: Record<string, Partial<Settings>> = {
  smallest: { mode: 'vector', downsample: 'bicubic', targetPpi: 72, thresholdPpi: 100, compression: 'jpeg', quality: 0.45, dedupe: true },
  screen: { mode: 'vector', downsample: 'bicubic', targetPpi: 150, thresholdPpi: 225, compression: 'auto', quality: 0.8, dedupe: true },
  high: { mode: 'vector', downsample: 'bicubic', targetPpi: 300, thresholdPpi: 450, compression: 'auto', quality: 0.92, dedupe: true },
  print: { mode: 'vector', downsample: 'none', targetPpi: 300, thresholdPpi: 450, compression: 'none', quality: 0.95, dedupe: true },
};
const PRESET_KEYS: (keyof Settings)[] = ['mode', 'downsample', 'targetPpi', 'thresholdPpi', 'compression', 'quality', 'dedupe'];

let settings: Settings = { ...DEFAULT_SETTINGS };
let slides: SlideInfo[] = [];
let docName = 'Presentazione';
let editor: Editor = 'slides';
/** "slide" o "frame" (invariabili al plurale) */
const noun = () => (editor === 'slides' ? 'slide' : 'frame');
let busy = false;

// --- font caricati dall'utente ---
interface FontFile { name: string; fonts: LoadedFont[]; error?: string; size: number; stored?: boolean | string; source?: 'google' }
const fontFiles = new Map<string, FontFile>();
let usedFonts: UsedFont[] = [];
const loadedFonts = () => [...fontFiles.values()].flatMap((f) => f.fonts);

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
function findLoaded(u: UsedFont): LoadedFont | undefined {
  const fam = norm(u.family), sty = norm(u.style);
  return loadedFonts().find((lf) => norm(lf.family) === fam && norm(lf.style) === sty)
    ?? loadedFonts().find((lf) => norm(lf.key) === fam + sty || norm(lf.key) === `${fam}${sty === 'regular' ? '' : sty}`);
}

function renderFonts() {
  const ul = $<HTMLUListElement>('fontList');
  ul.innerHTML = '';
  const shown = new Set<LoadedFont>();
  const li = (ok: boolean, name: string, meta: string, file?: FontFile) => {
    const el = document.createElement('li');
    el.innerHTML = `<span class="st ${ok ? 'ok' : 'miss'}">${ok ? '✓' : '–'}</span><span class="name"></span><span class="meta"></span>`;
    (el.querySelector('.name') as HTMLElement).textContent = name;
    (el.querySelector('.meta') as HTMLElement).textContent = meta;
    if (file && file.source !== 'google') {
      const b = document.createElement('button');
      b.textContent = '✕';
      b.title = 'Rimuovi';
      b.onclick = (e) => { e.preventDefault(); fontFiles.delete(file.name); send({ type: 'remove-font', name: file.name }); renderFonts(); };
      el.appendChild(b);
    }
    ul.appendChild(el);
  };
  for (const u of usedFonts) {
    const lf = findLoaded(u);
    if (lf) shown.add(lf);
    const file = lf && [...fontFiles.values()].find((f) => f.fonts.includes(lf));
    const g = googleState.get(gKey(u));
    const meta = lf
      ? (file?.source === 'google' ? 'Google Fonts' : lf.variable ? 'variabile' : 'caricato')
      : g === 'loading' ? 'download da Google Fonts…'
        : g === 'error' ? `${u.chars} car. · Google Fonts non raggiungibile`
          : `${u.chars} car. · manca`;
    li(!!lf, `${u.family} ${u.style}`, meta, file);
  }
  for (const f of fontFiles.values()) {
    if (f.source === 'google') continue; // mostrati solo accanto ai font usati
    if (f.error) { li(false, f.name, f.error, f); continue; }
    const rest = f.fonts.filter((lf) => !shown.has(lf));
    const vars = rest.filter((lf) => lf.variable);
    if (vars.length > 1) li(true, `${vars[0].family} (variable)`, `${vars.length} stili`, f);
    for (const lf of rest) if (!lf.variable || vars.length === 1) li(true, `${lf.family} ${lf.style}`, 'caricato', f);
  }
  if (!ul.children.length) li(false, 'Nessun font usato rilevato', '');
}

async function addFontFile(name: string, bytes: Uint8Array, persist: boolean, source?: FontFile['source']) {
  const entry: FontFile = { name, fonts: [], size: bytes.length, source };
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

// --- font mancanti scaricati da Google Fonts ---
// Non vengono salvati in clientStorage (spazio limitato): si riscaricano a ogni apertura,
// e di solito arrivano dalla cache del browser.
type GState = 'loading' | 'done' | 'none' | 'error';
const googleState = new Map<string, GState>();
const gKey = (u: UsedFont) => `${u.family}|${u.style}`;
let googlePending: Promise<void>[] = [];

function fetchMissingFonts() {
  if (!settings.googleFonts || !settings.embedFonts) return;
  for (const u of usedFonts) {
    const st = googleState.get(gKey(u));
    if (findLoaded(u) || st === 'loading' || st === 'none' || st === 'done') continue;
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
            if (!fontFiles.has(name)) await addFontFile(name, bytes, false, 'google');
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
  renderFonts();
}

async function handleFiles(list: FileList | null) {
  for (const f of Array.from(list ?? [])) await addFontFile(f.name, new Uint8Array(await f.arrayBuffer()), true);
}
$('fontFiles').addEventListener('change', (e) => { handleFiles((e.target as HTMLInputElement).files); (e.target as HTMLInputElement).value = ''; });
const drop = $('drop');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); handleFiles(e.dataTransfer?.files ?? null); });

// ---------------------------------------------------------------------------
// Form <-> settings
// ---------------------------------------------------------------------------
function render() {
  const s = settings;
  document.querySelectorAll<HTMLInputElement>('input[name=range]').forEach((r) => (r.checked = r.value === s.range));
  document.querySelectorAll<HTMLInputElement>('input[name=mode]').forEach((r) => (r.checked = r.value === s.mode));
  document.querySelectorAll<HTMLInputElement>('input[name=grouping]').forEach((r) => (r.checked = r.value === s.grouping));
  $('customRange').value = s.customRange;
  $('includeSkipped').checked = s.includeSkipped;
  $<HTMLSelectElement>('pageWidthPt').value = String(s.pageWidthPt);
  $<HTMLSelectElement>('downsample').value = s.downsample;
  $('targetPpi').value = String(s.targetPpi);
  $('thresholdPpi').value = String(s.thresholdPpi);
  $('rasterPpi').value = String(s.rasterPpi);
  $<HTMLSelectElement>('compression').value = s.compression;
  $('quality').value = String(s.quality);
  $('dedupe').checked = s.dedupe;
  $('embedFonts').checked = s.embedFonts;
  $('googleFonts').checked = s.googleFonts;
  $<HTMLSelectElement>('colorConversion').value = s.colorConversion;
  $<HTMLSelectElement>('destProfile').value = s.destProfile;
  $<HTMLSelectElement>('profileInclusion').value = s.profileInclusion;
  document.querySelectorAll<HTMLInputElement>('input[name=transparency]').forEach((r) => (r.checked = r.value === s.transparency));
  $('flattenPpi').value = String(s.flattenPpi);
  syncDependent();
}

function read(): Settings {
  const radio = (name: string) => (document.querySelector(`input[name=${name}]:checked`) as HTMLInputElement)?.value;
  const num = (id: string, def: number) => {
    const v = parseFloat($(id).value);
    return Number.isFinite(v) && v > 0 ? v : def;
  };
  return {
    mode: radio('mode') as Settings['mode'],
    range: radio('range') as Settings['range'],
    customRange: $('customRange').value,
    includeSkipped: $('includeSkipped').checked,
    pageWidthPt: parseFloat($<HTMLSelectElement>('pageWidthPt').value) || 0,
    downsample: $<HTMLSelectElement>('downsample').value as Settings['downsample'],
    targetPpi: num('targetPpi', 150),
    thresholdPpi: Math.max(num('thresholdPpi', 225), num('targetPpi', 150)),
    compression: $<HTMLSelectElement>('compression').value as Settings['compression'],
    quality: parseFloat($('quality').value),
    dedupe: $('dedupe').checked,
    embedFonts: $('embedFonts').checked,
    googleFonts: $('googleFonts').checked,
    rasterPpi: num('rasterPpi', 150),
    grouping: (radio('grouping') as Settings['grouping']) ?? 'single',
    colorConversion: $<HTMLSelectElement>('colorConversion').value as Settings['colorConversion'],
    destProfile: $<HTMLSelectElement>('destProfile').value as Settings['destProfile'],
    profileInclusion: $<HTMLSelectElement>('profileInclusion').value as Settings['profileInclusion'],
    transparency: (radio('transparency') as Settings['transparency']) ?? 'live',
    flattenPpi: Math.min(1200, num('flattenPpi', 300)),
  };
}

function matchPreset(s: Settings) {
  for (const [name, p] of Object.entries(PRESETS)) {
    if (PRESET_KEYS.every((k) => p[k] === s[k])) return name;
  }
  return 'custom';
}

function syncDependent() {
  const s = settings;
  const raster = s.mode === 'raster';
  $('vectorOpts').classList.toggle('hidden', raster);
  $('rasterOpts').classList.toggle('hidden', !raster);
  $('advanced').classList.toggle('hidden', raster);
  $('textSection').classList.toggle('hidden', raster);
  $('fontsBlock').classList.toggle('hidden', !s.embedFonts);
  $('customRow').classList.toggle('hidden', s.range !== 'custom');
  $('thresholdRow').classList.toggle('hidden', s.downsample === 'none');
  $('targetPpi').toggleAttribute('disabled', s.downsample === 'none');
  const lossy = s.compression === 'auto' || s.compression === 'jpeg';
  $('qualityBlock').classList.toggle('hidden', !lossy);
  $('qualityVal').textContent = Math.round(s.quality * 100) + '%';
  { const q = $<HTMLInputElement>('quality'); const p = (s.quality - +q.min) / (+q.max - +q.min); q.style.setProperty('--p', (p * 100).toFixed(1) + '%'); }
  const qp = $<HTMLSelectElement>('qualityPreset');
  const opts = Array.from(qp.options).map((o) => parseFloat(o.value));
  qp.value = String(opts.reduce((a, b) => (Math.abs(b - s.quality) < Math.abs(a - s.quality) ? b : a)));
  $<HTMLSelectElement>('preset').value = matchPreset(s);
  $('modeHint').textContent = raster
    ? 'Ogni slide diventa un’unica immagine: file prevedibile, ma testo non selezionabile.'
    : 'Testo e forme restano vettoriali; solo le immagini vengono sottocampionate e compresse.';
  const convert = s.colorConversion === 'convert';
  $('destRow').classList.toggle('hidden', !convert);
  $('includeOpt').textContent = convert ? 'Includi profilo di destinazione' : 'Includi profilo del documento';
  const dest = $<HTMLSelectElement>('destProfile').selectedOptions[0]?.textContent ?? '';
  $('colorHint').textContent = (convert
    ? `Tinte piatte, sfumature e immagini vengono convertite in ${dest} (intento colorimetrico relativo).`
    : 'I valori RGB restano quelli di Figma.')
    + (s.profileInclusion === 'include'
      ? ' Spazio di fusione della trasparenza: lo stesso profilo, così fusioni e trasparenze appaiono uguali in ogni lettore PDF.'
      : ' Colori senza profilo (DeviceRGB): ogni lettore li interpreta a modo suo.');
  $('transparencyBlock').classList.toggle('hidden', raster);
  $('flattenRow').classList.toggle('hidden', s.transparency === 'live');
  $('transparencyHint').textContent = s.transparency === 'flatten'
    ? 'Come PDF/X-1a: i livelli con trasparenza, fusione, effetti o maschere, e quelli sotto che toccano, diventano un’immagine. Gli altri restano vettoriali.'
    : s.transparency === 'blend'
      ? 'Solo i livelli con un metodo di fusione (Moltiplica, Luce intensa…), e quelli sotto che toccano, diventano un’immagine: Anteprima e Safari calcolano le fusioni nello spazio colore dello schermo e le tinte cambiano. Opacità e ombre restano vettoriali.'
      : 'Come PDF/X-4: tutto resta vettoriale. Acrobat e la stampa mostrano le fusioni come Figma; in Anteprima e Safari i livelli con metodo di fusione cambiano tinta (es. sfumature che virano al giallo). Per Anteprima usa “Solo fusioni”.';
  $('itemsLabel').textContent = editor === 'slides' ? 'Slide' : 'Frame';
  $('separateLabel').textContent = `Un PDF per ${noun()}`;
  $('groupingHint').textContent = s.grouping === 'separate'
    ? `Ogni ${noun()} diventa un PDF con il suo nome; se sono più di uno vengono scaricati in un archivio ZIP.`
    : editor === 'slides' ? 'Tutte le slide in un unico PDF, una per pagina.' : 'Tutti i frame in un unico PDF, uno per pagina.';
  updateCount();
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

function parseRangeCount(text: string, max: number) {
  const out = new Set<number>();
  for (const part of text.split(/[,;\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d*)\s*-\s*(\d*)$/);
    if (m) for (let i = Math.max(1, +m[1] || 1); i <= Math.min(max, m[2] ? +m[2] : max); i++) out.add(i);
    else if (/^\d+$/.test(part) && +part >= 1 && +part <= max) out.add(+part);
  }
  return out.size;
}

let saveTimer = 0;
function onChange(e: Event) {
  const t = e.target as HTMLElement;
  if (t.id === 'fontFiles') return;
  if (t.id === 'preset') {
    const p = PRESETS[(t as HTMLSelectElement).value];
    if (p) settings = { ...settings, ...p };
    render();
  } else if (t.id === 'qualityPreset') {
    settings = { ...read(), quality: parseFloat((t as HTMLSelectElement).value) };
    render();
  } else {
    settings = read();
    syncDependent();
  }
  if (t.id === 'googleFonts' || t.id === 'embedFonts') fetchMissingFonts();
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => send({ type: 'save-settings', settings }), 400);
}
document.querySelector('main')!.addEventListener('input', onChange);
document.querySelector('main')!.addEventListener('change', onChange);

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------
type Part =
  | { kind: 'pdf'; name: string; bytes: Uint8Array; width: number; height: number; flatImage?: Uint8Array }
  | { kind: 'raster'; name: string; bytes: Uint8Array; mime: string; width: number; height: number };
let parts: Part[] = [];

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
  for (const [k, v] of googleState) if (v === 'error') googleState.delete(k);
  fetchMissingFonts();
  parts = [];
  setBusy(true);
  setStatus('Preparazione…');
  send({ type: 'export', settings });
});

$('cancel').addEventListener('click', () => send(busy ? { type: 'cancel' } : { type: 'close' }));

async function assemble() {
  const s = settings;
  const flatCount = parts.filter((p) => p.kind === 'pdf' && p.flatImage).length;
  let flatMissing = 0;
  const out = await PDFDocument.create();
  out.setTitle(docName);
  out.setCreator(editor === 'slides' ? 'Figma Slides' : 'Figma');
  out.setProducer('Export to PDF');

  for (const p of parts) {
    if (p.kind === 'pdf') {
      const src = await PDFDocument.load(p.bytes);
      const pages = await out.copyPages(src, src.getPageIndices());
      for (const page of pages) {
        // sfondo appiattito: l'immagine prende il posto del segnaposto, prima di scalare la pagina
        if (p.flatImage && !(await placeFlatImage(out, page, p.flatImage, FLAT_MARKER))) flatMissing++;
        fitPage(page, p.width, p.height);
        out.addPage(page);
      }
    } else {
      const img = p.mime === 'image/png' ? await out.embedPng(p.bytes) : await out.embedJpg(p.bytes);
      const page = out.addPage([p.width, p.height]);
      page.drawImage(img, { x: 0, y: 0, width: p.width, height: p.height });
    }
  }

  // sfumature come "ritaglio + sh": identiche in Anteprima anche sulle pagine scalate
  if (s.mode === 'vector') patternFillsToShadings(out);

  let fontInfo = '';
  if (s.mode === 'vector' && s.embedFonts && googlePending.length) {
    setStatus('Download dei font da Google Fonts…');
    await Promise.all(googlePending);
    googlePending = [];
  }
  if (s.mode === 'vector' && s.embedFonts && loadedFonts().length) {
    const fr = await embedRealFonts(out, loadedFonts(), (done, total) => {
      ($('progress') as HTMLProgressElement).value = total ? done / total : 1;
      setStatus(`Incorporazione font ${done}/${total}…`);
    });
    if (fr.replaced) fontInfo = `testo reale: ${[...fr.used.keys()].join(', ')}` + (fr.kept ? ` (${fr.kept} car. restano tracciati)` : '');
    else fontInfo = 'nessun testo abbinato ai font caricati';
  }

  // colore: dopo i font (che riscrivono il testo) e prima della compressione delle immagini
  setStatus('Gestione colore…');
  await out.flush(); // le immagini aggiunte da pdf-lib entrano nel documento solo qui
  const cr = await manageColor(out, { conversion: s.colorConversion, destProfile: s.destProfile, profileInclusion: s.profileInclusion });

  const report = emptyReport();
  if (s.mode === 'vector') {
    await optimizePdf(out, s, report, (done, total) => {
      ($('progress') as HTMLProgressElement).value = total ? done / total : 1;
      setStatus(`Ottimizzazione immagini ${done}/${total}…`);
    });
  }

  setStatus('Salvataggio…');
  const safe = (n: string) => n.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim() || 'Senza nome';
  let bytes: Uint8Array;
  let summary: string;
  if (s.grouping === 'separate' && parts.length > 1) {
    // ogni pagina in un PDF a sé: font e immagini sono già stati elaborati sul documento intero
    const files: { name: string; bytes: Uint8Array }[] = [];
    const used = new Set<string>();
    const pad = String(parts.length).length;
    for (let i = 0; i < parts.length; i++) {
      setStatus(`Salvataggio ${i + 1}/${parts.length}…`);
      const one = await PDFDocument.create();
      one.setTitle(parts[i].name);
      one.setCreator(out.getCreator() ?? 'Figma');
      one.setProducer('Export to PDF');
      const [page] = await one.copyPages(out, [i]);
      one.addPage(page);
      let name = `${String(i + 1).padStart(pad, '0')} ${safe(parts[i].name)}`;
      for (let k = 2; used.has(name.toLowerCase()); k++) name = `${String(i + 1).padStart(pad, '0')} ${safe(parts[i].name)} ${k}`;
      used.add(name.toLowerCase());
      files.push({ name: name + '.pdf', bytes: await one.save({ useObjectStreams: true }) });
    }
    bytes = zipStore(files);
    download(bytes, `${safe(docName)}.zip`, 'application/zip');
    summary = `✓ ${files.length} PDF in un archivio ZIP, ${fmt(bytes.length)}`;
  } else {
    bytes = await out.save({ useObjectStreams: true });
    const name = s.grouping === 'separate' && parts.length === 1 ? parts[0].name : docName;
    download(bytes, `${safe(name)}.pdf`);
    summary = `✓ PDF di ${parts.length} pagine, ${fmt(bytes.length)}`;
  }

  const details: string[] = [];
  if (fontInfo) details.push(fontInfo);
  const conv = [cr.colors && `${cr.colors} colori`, cr.shadings && `${cr.shadings} sfumature`, cr.images && `${cr.images} immagini`].filter(Boolean);
  details.push(s.profileInclusion === 'include' ? `profilo ${cr.profile}` : 'senza profilo');
  if (conv.length) details.push(`convertiti: ${conv.join(', ')}`);
  if (cr.skipped) details.push(`${cr.skipped} elementi lasciati col profilo d’origine`);
  if (flatCount) details.push(`${flatCount} pagine appiattite` + (flatMissing ? ` (${flatMissing} senza sfondo: segnaposto non trovato)` : ''));
  if (report.downsampled) details.push(`${report.downsampled} immagini sottocampionate`);
  if (report.recompressed) details.push(`${report.recompressed} ricompresse`);
  if (report.masksRemoved) details.push(`${report.masksRemoved} maschere inutili rimosse`);
  if (report.deduped) details.push(`${report.deduped} duplicati uniti`);
  if (report.before) details.push(`immagini ${fmt(report.before)} → ${fmt(report.after)}`);
  setStatus(summary + (details.length ? ' · ' + details.join(' · ') : ''));
}

function download(bytes: Uint8Array, name: string, type = 'application/pdf') {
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
      settings = msg.settings;
      render();
      break;
    case 'slides':
      slides = msg.slides;
      updateCount();
      break;
    case 'fonts-used':
      usedFonts = msg.fonts;
      renderFonts();
      fetchMissingFonts();
      break;
    case 'stored-fonts':
      for (const f of msg.files) await addFontFile(f.name, f.bytes, false);
      break;
    case 'font-stored':
      if (!msg.ok) setStatus(`Il font ${msg.name} è caricato ma non può essere ricordato (spazio esaurito).`, true);
      break;
    case 'encode-raster':
      try {
        const r = await encodeRaster(msg.bytes, msg.settings);
        send({ type: 'image-result', id: msg.id, bytes: r.bytes, mime: r.mime });
      } catch (e) {
        send({ type: 'image-result', id: msg.id, bytes: null, error: String(e) });
      }
      break;
    case 'slide-pdf':
      parts[msg.order] = { kind: 'pdf', name: msg.name, bytes: msg.bytes, width: msg.width, height: msg.height, flatImage: msg.flatImage };
      break;
    case 'slide-raster':
      parts[msg.order] = { kind: 'raster', name: msg.name, bytes: msg.bytes, mime: msg.mime, width: msg.width, height: msg.height };
      break;
    case 'progress':
      ($('progress') as HTMLProgressElement).value = msg.total ? msg.done / msg.total : 0;
      setStatus(msg.label);
      break;
    case 'export-done':
      try {
        await assemble();
      } catch (e) {
        setStatus('Errore durante la composizione del PDF: ' + (e instanceof Error ? e.message : e), true);
      } finally {
        parts = [];
        setBusy(false);
      }
      break;
    case 'error':
      parts = [];
      setBusy(false);
      setStatus(msg.message, true);
      break;
  }
};

render();
