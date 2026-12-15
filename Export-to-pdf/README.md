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
| Conversione colore | Nessuna conversione / Converti nella destinazione: sRGB IEC61966-2.1, Display P3, Adobe RGB (1998) |
| Inclusione profili | Includi il profilo (colori etichettati ICC) / Non includere profili (DeviceRGB) |
| Trasparenza | **Mantieni** (come PDF/X-4), **Solo fusioni** (predefinito) o **Appiattisci** (come PDF/X-1a), con risoluzione delle aree appiattite |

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

## Colore e trasparenza

Sul modello di *Output* e *Avanzate* di InDesign.

- **Perché "Solo fusioni" è il predefinito.** Anteprima e Safari (Core Graphics) ignorano lo spazio
  colore dei gruppi di trasparenza, anche quello della pagina, e calcolano i metodi di fusione nello
  spazio dello schermo su cui disegnano. Su un Mac con schermo P3 un gradiente in *Luce intensa* esce
  quindi più chiaro o giallastro, qualunque cosa dichiari il PDF. Per questo i livelli con un metodo di
  fusione, e quelli sotto che toccano, vengono appiattiti in un'immagine. Opacità e ombre non cambiano
  tinta e restano vettoriali.
- **Spazio di fusione della trasparenza.** Figma non dichiara in che spazio colore vanno calcolati i
  metodi di fusione (Luce intensa, Moltiplica…) e le trasparenze. Anteprima e Safari li calcolano allora
  nello spazio dello schermo (Display P3 sui Mac recenti), e per esempio un gradiente verde in *Luce
  intensa* vira al giallo. Ogni pagina diventa un gruppo di trasparenza nello spazio RGB del documento,
  come *Modifica › Spazio di fusione trasparenza › RGB documento* in InDesign. Il calcolo resta nello
  spazio del documento anche quando i colori vengono convertiti in un altro profilo, perché è lì che lo fa Figma.
- **Conversione colore.** Con *Converti nella destinazione* vengono convertiti, con intento
  colorimetrico relativo, i colori piatti, le sfumature (comprese le funzioni PostScript che usa Figma,
  ricampionate a 16 bit) e le immagini. Il profilo ICC di destinazione viene generato dal plugin. Gli
  elementi che non si possono convertire (profili a tabella, sfumature a maglia) restano con il loro
  profilo, quindi i colori restano corretti. Le maschere di trasparenza non vengono toccate.
- **Inclusione profili.** I profili sRGB che Figma ripete in ogni slide diventano uno solo. Con
  *Non includere profili* i colori diventano DeviceRGB.
- **Appiattisci.** Come l'appiattitore di InDesign, lavora per "regioni atomiche".
  Diventano un'unica immagine di sfondo, alla risoluzione scelta, i livelli con trasparenza, metodo
  di fusione, effetti o maschera, e quelli sotto di loro che li toccano. Tutti gli altri restano
  vettoriali sopra l'immagine, testo compreso. Il plugin esporta con Figma una copia temporanea
  della slide in cui, come primo livello, c'è un rettangolo segnaposto a tinta unita (Figma esporta
  sempre lo sfondo pieno della slide, quindi l'immagine deve stare dentro lo stesso PDF). Poi
  l'interfaccia sostituisce il segnaposto con l'immagine, direttamente nel PDF. L'immagine non passa
  da Figma come riempimento: `createImage` rifiuta immagini oltre 4096 px e, con immagini pesanti,
  l'export PDF può scrivere una tinta unita al posto dell'immagine non ancora caricata.

### Pagine scalate in Anteprima

Quando la pagina è più piccola della slide (es. 960 pt contro 1920 px), Core Graphics, il motore PDF
di macOS, sbaglia due cose:

- ritaglia le maschere morbide al MediaBox trasformato dalla scala, e resta visibile solo un quarto;
- sbaglia la scala delle sfumature sotto una maschera.

Per evitarlo il MediaBox resta grande come la slide originale e il formato scelto va nel CropBox, che
è quello che usano tutti i lettori. Inoltre i riempimenti con sfumatura (`/Pattern cs … scn … f`)
diventano l'equivalente "tracciato di ritaglio + `sh`". Questo corregge anche le sfumature disegnate
direttamente sulla pagina, che con la scala di pdf-lib restavano grandi come prima in qualsiasi lettore.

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
`npm run test:pipeline -- in.pdf out.pdf 960 convert p3 include` esegue la scala della pagina, la
riscrittura delle sfumature e la gestione colore su un PDF esportato (senza font né immagini JPEG,
che richiedono il browser).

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
- `src/pdf-color.ts`, `src/icc.ts` – spazio di fusione, conversione colore e profili ICC
- `src/pdf-compat.ts` – scala delle pagine e sfumature compatibili con Anteprima
- `src/google-fonts.ts` – ricerca e download dei font dal repository di Google Fonts
- `src/zip.ts` – archivio ZIP per l'export in PDF separati
- `build.mjs` – build esbuild; l'UI viene inlinata in `dist/ui.html`
