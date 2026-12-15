import { CAPS, DEFAULT_SETTINGS, Editor, ImageData, Settings, SlideInfo, SlideIR, TARGET_NAME, ToPlugin, ToUI, UsedFont } from './shared';
import { buildPptx, fontFace, Media } from './pptx';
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
// Font usati e sostituzioni
// ---------------------------------------------------------------------------
function renderFonts() {
  const ul = $<HTMLUListElement>('fontList');
  ul.innerHTML = '';
  const fams = new Map<string, UsedFont[]>();
  for (const f of usedFonts) fams.set(f.family, [...(fams.get(f.family) ?? []), f]);
  for (const [family, styles] of fams) {
    const li = document.createElement('li');
    const mapped = settings.fontMap[family]?.trim();
    li.classList.toggle('mapped', !!mapped);
    const faces = [...new Set(styles.map((s) => {
      const f = fontFace(family, s.style, settings);
      return f.face + (f.b ? ' grassetto' : '') + (f.i ? ' corsivo' : '');
    }))];
    li.innerHTML = '<span class="st ok">Aa</span><span class="fam"><span class="name"></span><span class="meta"></span></span>';
    (li.querySelector('.name') as HTMLElement).textContent = family;
    const chars = styles.reduce((n, s) => n + s.chars, 0);
    (li.querySelector('.meta') as HTMLElement).textContent = `${chars} car. · ${faces.join(', ')}`;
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
  gslides: 'File .pptx da importare in Google Slides (File › Importa slide, o caricandolo su Drive). Google Slides non ha spaziatura tra le lettere, maiuscoletto, ombre del testo né trasparenza nelle sfumature: il testo resta modificabile senza questi dettagli, le forme che li usano diventano immagini.',
  canva: 'File .pptx da caricare su Canva (Crea un progetto › Importa file). L’import di Canva è limitato: testi, rettangoli, ellissi, linee e immagini restano modificabili; tracciati, sfumature e ombre diventano immagini dall’aspetto identico. Le transizioni non vengono esportate.',
};

const FONT_HINT: Record<Settings['target'], string> = {
  powerpoint: 'PowerPoint usa i font installati sul computer di chi apre il file e sostituisce quelli che mancano. Scrivi accanto a una famiglia il font da usare al suo posto (es. <i>Arial</i>).',
  keynote: 'Keynote usa i font installati sul Mac e sostituisce quelli che mancano. Scrivi accanto a una famiglia il font da usare al suo posto (es. <i>Helvetica Neue</i>).',
  gslides: 'Google Slides usa solo i font del suo catalogo (Google Fonts): gli altri diventano Arial. Sostituisci le famiglie che non sono su Google Fonts con una che c’è (es. <i>Inter</i>).',
  canva: 'Canva usa i font della sua libreria e sostituisce quelli che non ha (con Canva Pro puoi caricare i tuoi). Scrivi accanto a una famiglia il font da usare al suo posto.',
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
  } else if ((t as HTMLInputElement).name === 'target') {
    // ogni app ha il suo modo di chiamare i pesi intermedi dei font
    const target = (t as HTMLInputElement).value as Settings['target'];
    settings = { ...read(), target, weightsAsFamily: CAPS[target].weightNames };
    render();
  } else if (t.id === 'qualityPreset') {
    settings = { ...read(), quality: parseFloat((t as HTMLSelectElement).value) };
    render();
  } else {
    settings = read();
    if (t.id === 'weightsAsFamily' || (t as HTMLInputElement).dataset?.family) {
      if (e.type === 'change') renderFonts();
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

  setStatus('Scrittura della presentazione…');
  const files = buildPptx(parts.filter(Boolean), media, {
    title: docName, widthPt: msg.widthPt, heightPt: msg.heightPt, settings,
  });
  const bytes = await zip(files);
  const safe = (n: string) => n.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim() || 'Presentazione';
  download(bytes, `${safe(docName)}.pptx`);

  const details: string[] = [];
  if (msg.rasterized) details.push(`${msg.rasterized} elementi resi come immagine (${msg.warnings.join(', ')})`);
  if (downsampled) details.push(`${downsampled} immagini sottocampionate`);
  if (failed) details.push(`${failed} immagini non leggibili`);
  if (before) details.push(`immagini ${fmt(before)} → ${fmt(after)}`);
  const n = msg.total;
  setStatus(`✓ Presentazione di ${n} ${n === 1 ? noun() : editor === 'slides' ? 'slide' : 'frame'}, ${fmt(bytes.length)}` + (details.length ? ' · ' + details.join(' · ') : ''));
}

function download(bytes: Uint8Array, name: string) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }));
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
