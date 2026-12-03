import { PDFDocument } from 'pdf-lib';
import * as fs from 'fs';
import { embedRealFonts, loadFonts, FORCE } from '../src/pdf-fonts';
FORCE.on = !!process.env.FORCE; FORCE.debug = +(process.env.DEBUG || 0); FORCE.dump = +(process.env.DUMP || 0); FORCE.all = !!process.env.ALL;
(async () => {
  const [, , input, output, ...fontFiles] = process.argv;
  const fonts = fontFiles.flatMap((p) => loadFonts(fs.readFileSync(p)));
  console.log('font:', fonts.map((f) => `${f.family} ${f.style}${f.isCFF ? ' (CFF)' : ''}`).join(', '));
  const doc = await PDFDocument.load(fs.readFileSync(input));
  const t0 = Date.now();
  const r = await embedRealFonts(doc, fonts);
  console.log('sostituiti', r.replaced, 'rimasti come tracciati', r.kept, [...r.used.entries()], (Date.now() - t0) + 'ms');
  fs.writeFileSync(output, await doc.save());
})();
