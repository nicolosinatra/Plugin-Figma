// Catena dell'UI senza font e immagini: node test/tmp/run-pipeline.mjs in.pdf out.pdf larghezzaPt [none|convert] [srgb|p3|adobergb] [include|none]
import { PDFDocument } from 'pdf-lib';
import * as fs from 'fs';
import { fitPage, patternFillsToShadings } from '../src/pdf-compat';
import { manageColor } from '../src/pdf-color';
const [, , input, output, widthPt = '960', conversion = 'none', destProfile = 'srgb', profileInclusion = 'include'] = process.argv;
const src = await PDFDocument.load(fs.readFileSync(input));
const out = await PDFDocument.create();
for (const page of await out.copyPages(src, src.getPageIndices())) {
  const w = +widthPt || page.getWidth();
  fitPage(page, w, (page.getHeight() * w) / page.getWidth());
  out.addPage(page);
}
console.log('sfumature riscritte', patternFillsToShadings(out));
await out.flush();
console.log(await manageColor(out, { conversion, destProfile, profileInclusion } as any));
fs.writeFileSync(output, await out.save({ useObjectStreams: true }));
