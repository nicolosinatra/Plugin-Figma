// Nei livelli selezionati sostituisce il segnaposto Inter con Neue Regrade (font locale),
// anche dentro istanze e componenti. Inter Regular (es. "ppi") non viene toccato.
const MAP = { 'Medium': 'Medium', 'Semi Bold': 'Semibold', 'Medium Italic': 'Medium-Italic', 'Light': 'Regular' };

(async () => {
  const sel = figma.currentPage.selection;
  if (!sel.length) { figma.closePlugin('Seleziona la sezione Export-to-Presentation e il frame dei suoi componenti.'); return; }
  for (const style of new Set(Object.values(MAP))) {
    try { await figma.loadFontAsync({ family: 'Neue Regrade', style }); }
    catch { figma.closePlugin(`Neue Regrade ${style} non è installato su questo computer.`); return; }
  }
  let changed = 0;
  const texts = [];
  for (const n of sel) {
    if (n.type === 'TEXT') texts.push(n);
    if ('findAllWithCriteria' in n) texts.push(...n.findAllWithCriteria({ types: ['TEXT'] }));
  }
  for (const t of texts) {
    for (const seg of t.getStyledTextSegments(['fontName'])) {
      const target = seg.fontName.family === 'Inter' && MAP[seg.fontName.style];
      if (!target) continue;
      await figma.loadFontAsync(seg.fontName);
      t.setRangeFontName(seg.start, seg.end, { family: 'Neue Regrade', style: target });
      changed++;
    }
  }
  figma.closePlugin(`Neue Regrade ripristinato in ${changed} parti di testo.`);
})();
