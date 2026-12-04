# Export to Presentation

Tool per l'esportazione di presentazioni da Figma a PowerPoint e Keynote, con testo e forme modificabili

Plugin per **Figma Slides** e **Figma Design** (nel menu: *Export to Presentation*) che esporta le slide o i frame
in un file **.pptx**, che si apre in PowerPoint, Keynote e Google Slides. Testi, forme, tracciati, immagini e tabelle
diventano oggetti nativi, modificabili come se la presentazione fosse nata lì.

## Funzioni

| Opzione | Descrizione |
|---|---|
| Predefiniti | Dimensione file minima · Qualità schermo · Alta qualità · Qualità massima · Personalizzato |
| Slide / Frame | Tutte / Selezione / Intervallo (`1-4, 7, 10-`); le slide saltate diventano **slide nascoste** |
| Formato | Widescreen 13,33 × 7,5 in (16:9 di PowerPoint e Keynote), 10 in, oppure 1 px = 1 pt |
| Contenuto | **Modificabile** (oggetti nativi) · **Ibrido** (grafica in immagine, testo modificabile sopra) · **Immagine** (una per slide) |
| Transizioni | Le transizioni di Figma Slides diventano transizioni di PowerPoint/Keynote; Smart Animate diventa **Morph** |
| Font | Elenco dei font usati, con la possibilità di sostituire una famiglia (es. *Neue Regrade* → *Arial*) |
| Immagini | Sottocampionamento bicubico/medio a *X* ppi oltre *Y* ppi, compressione JPEG/PNG, qualità |

## Cosa diventa cosa (modalità Modificabile)

| In Figma | In PowerPoint / Keynote |
|---|---|
| Testo | Casella di testo: font, dimensione, colore, interlinea, spaziatura lettere, allineamento, maiuscole/maiuscoletto, sottolineato, barrato, link, elenchi puntati e numerati, a capo forzati |
| Rettangoli, frame, ellissi | Forme native, anche con angoli arrotondati; contorni interni/esterni/centrati, tratteggi, ombre esterne e interne |
| Vettori, stelle, poligoni, operazioni booleane | Forme a mano libera con gli stessi tracciati di Figma; il contorno dei vettori resta un contorno modificabile |
| Linee e frecce | Linee con le punte (freccia, triangolo, cerchio, rombo) |
| Riempimenti immagine | Oggetti immagine (Riempi, Adatta, Ritaglia), sostituibili e ritagliabili; le immagini ripetute sono salvate una volta sola |
| Sfumature | Sfumature lineari, radiali e a rombo, con le stesse posizioni dei colori |
| Gruppi e frame | Gruppi con il nome del livello |
| Tabelle (Figma Slides) | Tabelle native con testo e colore delle celle |
| Rotazioni e riflessioni | Conservate |

Ciò che PowerPoint e Keynote non sanno disegnare diventa un'**immagine trasparente** alla risoluzione scelta,
nella stessa posizione: sfocature dei livelli, maschere, sfumature angolari, riempimenti a mosaico,
filtri delle immagini, testo su tracciato, video, elementi interattivi. Lo stesso vale per i frame che ritagliano
il contenuto, quando ciò che sborda non è un semplice rettangolo o un'immagine (che vengono ritagliati in modo nativo).
Al termine il plugin riassume quanti elementi sono diventati immagine e perché.

Lo sfondo sfocato (*background blur*) non esiste in PowerPoint: resta il riempimento semitrasparente.

## Font

PowerPoint e Keynote non incorporano i font in modo affidabile: usano quelli **installati sul computer di chi apre
il file**, e sostituiscono quelli che mancano. Per questo il plugin:

- scrive per ogni testo la famiglia di Figma; i pesi Regular e Bold diventano Normale/Grassetto;
- i pesi intermedi (Light, Medium, Semi Bold…) diventano di base Normale o Grassetto della stessa famiglia,
  così il testo resta sempre nel font giusto. Con l'opzione *Pesi intermedi con il loro nome* il font
  diventa invece *Famiglia Peso* (es. *Helvetica Neue Medium*): è il modo in cui PowerPoint e Keynote
  vedono i **font statici** installati, ma non funziona con i font variable (es. Inter scaricato come variable),
  che hanno un'unica famiglia;
- permette di sostituire una famiglia con un'altra (es. per chi non ha il font aziendale);
- imposta la famiglia più usata come font del tema.

L'opzione *Allarga di poco le caselle di testo* (attiva di default) aggiunge circa il 4% alla larghezza delle caselle
di testo a larghezza fissa, dal lato opposto all'allineamento: se il font viene reso un filo più largo che in Figma,
le righe non vanno a capo in punti diversi.

## Modalità Ibrida

Per ogni slide il plugin crea una copia temporanea senza testi, la esporta come immagine di sfondo e poi la elimina;
sopra mette i testi originali come caselle di testo. È la scelta migliore quando la grafica usa effetti che PowerPoint
non ha, ma i testi devono restare correggibili. Le copie temporanee hanno il nome `⧗ pptx-export-tmp` e vengono
rimosse anche se l'esportazione si interrompe (alla successiva apertura del plugin).

## Figma Design

Come in *Export to PDF*: si esportano i **frame di primo livello della pagina aperta**, comprese le sezioni,
in ordine di lettura (righe dall'alto, poi da sinistra a destra). *Selezione* prende i frame che contengono qualcosa
di selezionato. Una presentazione ha un solo formato: le proporzioni sono quelle del primo frame, e i frame di
proporzioni diverse vengono ridotti e centrati. Le impostazioni sono ricordate separatamente da quelle delle Slide.

L'interfaccia segue lo stile di [nsinatra.com](https://nsinatra.com) e si adatta al tema chiaro o scuro di Figma.

## Come funziona

1. Il thread del plugin (`code.ts`) legge ogni slide e ne costruisce un **modello intermedio** indipendente da Figma:
   riquadri non ruotati + rotazione (come `<a:xfrm>`), riempimenti, contorni, ombre, paragrafi e run di testo.
   Le posizioni vengono dalle trasformazioni assolute dei nodi, quindi auto layout, gruppi ruotati e istanze
   finiscono esattamente dove sono in Figma. I tracciati vengono da `fillGeometry`/`strokeGeometry`.
2. L'interfaccia (`ui.ts`) riceve il modello e i byte delle immagini, le sottocampiona in base ai **ppi effettivi**
   (dimensione in pixel / dimensione a cui l'immagine compare nella slide) e le comprime con il `<canvas>`.
3. `pptx.ts` scrive il pacchetto Office Open XML (presentazione, master, layout vuoto, tema e slide in DrawingML)
   e `zip.ts` lo comprime. Il file viene scaricato come `Nome documento.pptx`.

Il risultato è stato verificato aprendolo in Microsoft PowerPoint per Mac (nessuna richiesta di riparazione) e con
l'anteprima di macOS.

## Sviluppo

```bash
npm install
npm run build      # oppure: npm run watch
npm test           # genera sample.pptx con tutti i tipi di elemento
```

In Figma desktop: apri un file Slides o Design → *Plugins → Development → Import plugin from manifest…* → scegli `manifest.json` di questa cartella.
La cartella `dist/` è già compilata e inclusa: per usare il plugin non serve eseguire `npm`.
Il plugin non accede alla rete.

Struttura:

- `src/code.ts` – thread del plugin: scelta delle slide, conversione dei nodi nel modello intermedio, rasterizzazione di ciò che non è convertibile
- `src/shared.ts` – impostazioni, modello intermedio e messaggi
- `src/ui.ts`, `src/ui.html` – interfaccia e composizione del file
- `src/pptx.ts` – scrittura di PresentationML/DrawingML
- `src/imaging.ts` – sottocampionamento e codifica JPEG/PNG via canvas
- `src/zip.ts` – archivio ZIP (deflate) del pacchetto .pptx
- `test/make-sample.ts` – presentazione di prova senza Figma
- `build.mjs` – build esbuild; l'UI viene inlinata in `dist/ui.html`
