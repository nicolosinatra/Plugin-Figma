/**
 * Font di Google Fonts scaricati dal repository pubblico github.com/google/fonts (nessuna chiave).
 *
 * Ogni famiglia ha una cartella <licenza>/<nome senza spazi>/ con un METADATA.pb che elenca i file
 * (stile normal/italic, peso, nome del file). Le famiglie variable hanno un solo file per stile
 * (es. Inter[opsz,wght].ttf), che contiene tutti i pesi; quelle statiche un file per peso.
 */
const BASE = 'https://raw.githubusercontent.com/google/fonts/main';
const LICENSES = ['ofl', 'apache', 'ufl'];

interface GFile { style: 'normal' | 'italic'; weight: number; filename: string }
interface GFamily { dir: string; files: GFile[] }

const WEIGHTS: [RegExp, number][] = [
  [/thin|hairline/, 100],
  [/extra ?light|ultra ?light/, 200],
  [/semi ?bold|demi ?bold/, 600],
  [/extra ?bold|ultra ?bold/, 800],
  [/light/, 300],
  [/medium/, 500],
  [/bold/, 700],
  [/black|heavy/, 900],
];

/** "Semi Bold Italic" → { weight: 600, italic: true } */
export function parseStyle(style: string): { weight: number; italic: boolean } {
  const s = style.toLowerCase().replace(/[-_]/g, ' ');
  const italic = /italic|oblique/.test(s);
  const weight = WEIGHTS.find(([re]) => re.test(s))?.[1] ?? 400;
  return { weight, italic };
}

function parseMetadata(text: string): GFile[] {
  const files: GFile[] = [];
  for (const block of text.split(/^fonts \{/m).slice(1)) {
    const body = block.slice(0, block.indexOf('\n}'));
    const style = /style:\s*"(\w+)"/.exec(body)?.[1];
    const weight = /weight:\s*(\d+)/.exec(body)?.[1];
    const filename = /filename:\s*"([^"]+)"/.exec(body)?.[1];
    if (filename && weight) files.push({ style: style === 'italic' ? 'italic' : 'normal', weight: +weight, filename });
  }
  return files;
}

const families = new Map<string, Promise<GFamily | null>>();

/** Cerca la famiglia nel catalogo (risultato in cache, anche quando non esiste) */
function lookupFamily(family: string): Promise<GFamily | null> {
  const slug = family.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!slug) return Promise.resolve(null);
  let p = families.get(slug);
  if (!p) {
    p = (async () => {
      let offline = false;
      for (const lic of LICENSES) {
        const dir = `${lic}/${slug}`;
        const res = await fetch(`${BASE}/${dir}/METADATA.pb`).catch(() => { offline = true; return null; });
        if (!res?.ok) continue;
        const files = parseMetadata(await res.text());
        if (files.length) return { dir, files };
      }
      if (offline) {
        families.delete(slug); // errore di rete: si potrà riprovare
        throw new Error('Google Fonts non raggiungibile');
      }
      return null;
    })();
    families.set(slug, p);
  }
  return p;
}

export interface GoogleFontFile { filename: string; url: string }

/** Il file che contiene lo stile richiesto, se la famiglia è su Google Fonts */
export async function findGoogleFont(family: string, style: string): Promise<GoogleFontFile | null> {
  const fam = await lookupFamily(family);
  if (!fam) return null;
  const { weight, italic } = parseStyle(style);
  const same = fam.files.filter((f) => (f.style === 'italic') === italic);
  if (!same.length) return null;
  // un file variable copre tutti i pesi; altrimenti serve il peso esatto
  const file = same.find((f) => f.filename.includes('[')) ?? same.find((f) => f.weight === weight);
  if (!file) return null;
  return { filename: file.filename, url: `${BASE}/${fam.dir}/${encodeURIComponent(file.filename)}` };
}

const downloads = new Map<string, Promise<Uint8Array | null>>();

/** Scarica un file (una sola volta per sessione) */
export function downloadFont(f: GoogleFontFile): Promise<Uint8Array | null> {
  let p = downloads.get(f.url);
  if (!p) {
    p = fetch(f.url)
      .then(async (r) => (r.ok ? new Uint8Array(await r.arrayBuffer()) : null))
      .catch(() => null);
    p.then((b) => { if (!b) downloads.delete(f.url); }); // fallito: si potrà riprovare
    downloads.set(f.url, p);
  }
  return p;
}
