# Export to PDF

Tool per l'esportazione di file Pdf da Figma con controllo su compressione e qualità delle immagini

Plugin per **Figma Slides** e **Figma Design** (nel menu: *Export to PDF*) che esporta le slide o i frame in PDF
con controllo su qualità e compressione delle immagini, sul modello di *Esporta Adobe PDF → Compressione* di InDesign.

## Funzioni

| Opzione | Descrizione |
|---|---|
| Predefiniti | Dimensione file minima · Qualità schermo · Alta qualità · Qualità tipografica · Personalizzato |
| Slide / Frame | Tutte / Selezione / Intervallo (`1-4, 7, 10-`), slide saltate incluse o escluse |
| File | **Unico PDF** oppure **un PDF per slide/frame** (più file arrivano in un archivio ZIP) |
| Pagina | Widescreen 13,33×7,5 in, 10 in, larghezza A4/A3, oppure 1 px = 1 pt |
| Contenuto | **Vettoriale** (testo selezionabile, solo le immagini vengono ottimizzate) o **Rasterizzato** (ogni pagina è un'immagine) |
| Sottocampionamento | Nessuno / Bicubico / Medio a *X* ppi per immagini superiori a *Y* ppi |
| Compressione | Automatica (JPEG, PNG se trasparente) / JPEG / ZIP-PNG / Nessuna |
| Qualità immagine | Minima · Bassa · Media · Alta · Massima + cursore fine |
| Extra | Ricompressione JPEG delle immagini che Figma scrive senza perdita; unione delle immagini ripetute |
| Font | **Incorpora i font**: il testo resta testo reale invece di diventare tracciati |
| Google Fonts | I font usati e disponibili su Google Fonts vengono scaricati automaticamente (disattivabile) |

## Figma Design

Nei file Design il plugin esporta i **frame di primo livello della pagina aperta**, compresi quelli dentro
le sezioni, i componenti e le istanze (gli elementi nascosti sono esclusi). L'ordine è quello di lettura:
per righe dall'alto, e in ogni riga da sinistra a destra. *Selezione* prende i frame che contengono
qualcosa di selezionato. Di base la pagina resta grande come il frame (1 px = 1 pt), e le impostazioni
vengono ricordate separatamente da quelle delle Slide.

Con *Un PDF per slide/frame* ogni pagina diventa un file con il nome del frame, numerato in ordine
(es. `01 Copertina.pdf`); se i file sono più di uno vengono scaricati in un unico archivio ZIP.

L'interfaccia segue lo stile di [nsinatra.com](https://nsinatra.com) e si adatta al tema chiaro o scuro di Figma.

## Come funziona

L'export PDF nativo di Figma (`exportAsync({ format: 'PDF' })`) non ha parametri di qualità, quindi:

1. Ogni slide o frame viene esportato in PDF con il motore di Figma, **senza modificare il documento**.
2. Nell'UI i PDF vengono uniti con [pdf-lib](https://pdf-lib.js.org) e scalati alla dimensione pagina scelta.
3. Le immagini ripetute su più slide diventano un unico oggetto.
4. Il plugin interpreta i contenuti di ogni pagina per sapere a che dimensione è disegnata ogni immagine,
   e quindi i suoi **ppi effettivi**. Se superano la soglia l'immagine viene sottocampionata e ricompressa
   (JPEG alla qualità scelta, oppure ZIP senza perdita), mantenendo il profilo colore originale.
5. Le maschere di trasparenza completamente opache, che Figma aggiunge a ogni immagine, vengono rimosse.
   Le altre vengono sottocampionate insieme all'immagine e restano senza perdita.

## Testo e font incorporati

Figma scrive i testi nel PDF come **tracciati vettoriali** visibili, più un livello di testo invisibile
(font Type 3 "FigmaGlyphs" con glifi vuoti) per selezione e ricerca. Con *Incorpora i font* il plugin:

1. legge i glifi invisibili (posizione esatta, larghezza, carattere);
2. associa a ogni glifo i tracciati che lo disegnano, anche dentro i gruppi di trasparenza;
3. misura la forma reale del glifo e cerca il glifo identico nei font caricati
   (maiuscole/minuscole e varianti OpenType comprese), con un controllo di coerenza per riga;
4. rimuove i tracciati e scrive al loro posto testo reale con il font incorporato,
   nelle stesse posizioni, con lo stesso colore e lo stesso ordine di sovrapposizione.
   Il testo è scritto come maschera riempita col colore: così Anteprima e Safari, che ispessiscono
   il testo con l'ammorbidimento dei font di macOS, lo mostrano identico ai tracciati di Figma,
   e resta comunque selezionabile e ricercabile.

I font TrueType vengono incorporati in sottoinsieme; quelli OpenType/CFF (.otf) per intero.
I testi i cui font non sono stati caricati restano tracciati, come nell'export di Figma.
Un plugin non può leggere i font installati: i file vanno caricati una volta (vengono ricordati
in `figma.clientStorage`).

Il confronto include l'area del disegno di ogni glifo: nelle famiglie a larghezza uniforme
(es. Neue Regrade) Light, Regular e Bold hanno le stesse larghezze, e solo l'area li distingue.
Se il peso giusto non è stato caricato il testo resta tracciato, mai scritto col peso sbagliato.

**Testo con spaziatura tra le lettere:** in questi testi Figma disegna ogni lettera leggermente spostata
rispetto alla posizione registrata nel livello invisibile. Il confronto tollera uno spostamento
orizzontale uniforme (la forma, la larghezza e l'area devono comunque coincidere) e il testo reale
viene collocato con lo stesso spostamento. Così una riga non resta mai in parte testo e in parte tracciati.

**Apostrofi, sottolineature e grafiche sovrapposte:** per i segni sopra la linea di base (’ ' - “ ”)
Figma dichiara l'ingombro in modo diverso, e il plugin ne tiene conto. Se nel riquadro di una lettera
cadono altri disegni (i pezzi della sottolineatura dei link, forme decorative), il plugin prova a
escluderli: la lettera viene sostituita solo se ciò che resta coincide col glifo, e i disegni esclusi
restano al loro posto.

**Font variable (.ttf):** ogni istanza con nome del file (Light, Regular, Bold, Italic…) diventa
un font a sé. Il plugin incorpora un sottoinsieme con i contorni e le larghezze già interpolati,
senza hinting. Basta quindi caricare il solo file variable. I variable in formato CFF2 (.otf) non
sono supportati: in quel caso servono la versione .ttf o i file statici.

**Pesi intermedi:** in Figma un font variable si può usare con un valore qualsiasi degli assi
(es. Neue Regrade a peso 450), che non corrisponde a nessuna istanza con nome. Per i glifi che nessun
font ritrova, il plugin ricava il peso dalle larghezze scritte da Figma, crea quell'istanza e la usa
solo se ritrova davvero i glifi (larghezza, ingombro e area). Nel resoconto finale compare come
*Neue Regrade 450*.

## Google Fonts

Con l'opzione *Scarica automaticamente da Google Fonts i font mancanti* (attiva di default), per ogni
font usato nelle slide o nei frame e non caricato il plugin cerca la famiglia nel repository pubblico
[github.com/google/fonts](https://github.com/google/fonts), senza chiavi API:

1. legge il `METADATA.pb` della famiglia (cartelle `ofl/`, `apache/`, `ufl/`);
2. sceglie il file dello stile richiesto: per le famiglie variable un solo file contiene tutti i pesi;
3. lo scarica e lo usa come un font caricato a mano.

I file scaricati non vengono salvati in `figma.clientStorage`, il cui spazio resta ai font caricati
a mano: a ogni apertura si riscaricano, di norma dalla cache del browser. Se la rete non risponde
il font compare come *Google Fonts non raggiungibile* e il download viene ritentato all'export.
Per questo `manifest.json` consente l'accesso solo a `https://raw.githubusercontent.com`.

I font di Google Fonts hanno licenze libere (OFL, Apache), che ne consentono l'incorporamento nel PDF.
Se la versione su GitHub è diversa da quella usata da Figma, alcuni glifi possono non essere
riconosciuti e restano tracciati.

Test: `test/make-figma-like.ts` genera un PDF con la stessa struttura di Figma,
`test/run-fonts.ts` esegue la sostituzione da riga di comando.

## Sviluppo

```bash
npm install
npm run build      # oppure: npm run watch
```

In Figma desktop: apri un file Slides o Design → *Plugins → Development → Import plugin from manifest…* → scegli `manifest.json` di questa cartella.
La cartella `dist/` è già compilata e inclusa: per usare il plugin non serve eseguire `npm`.

Struttura:

- `src/code.ts` – thread del plugin (accesso al documento, clone, sostituzione immagini, export)
- `src/ui.ts`, `src/ui.html` – interfaccia e composizione del PDF
- `src/imaging.ts` – sottocampionamento/codifica JPEG-PNG via canvas
- `src/pdf-optimize.ts` – ricompressione delle immagini nel PDF e deduplica
- `src/pdf-fonts.ts`, `src/content.ts` – sostituzione dei tracciati con testo reale e font incorporati
- `src/google-fonts.ts` – ricerca e download dei font dal repository di Google Fonts
- `src/zip.ts` – archivio ZIP per l'export in PDF separati
- `build.mjs` – build esbuild; l'UI viene inlinata in `dist/ui.html`
