# Export to Presentation

Tool per l'esportazione di presentazioni da Figma a PowerPoint e Keynote, con testo e forme modificabili

Plugin per **Figma Slides** e **Figma Design** (nel menu: *Export to Presentation*) che esporta le slide o i frame
per **PowerPoint, Keynote, Google Slides e Canva**. Testi, forme, tracciati, immagini e tabelle diventano oggetti
nativi, modificabili come se la presentazione fosse nata lì; l'aspetto resta quello di Figma.

Il file è sempre un **.pptx**: è il formato che tutte e quattro le app importano mantenendo il testo modificabile
(il formato di Keynote e quello di Canva non sono documentati). Cambia però il contenuto: per ogni app il plugin usa
solo ciò che quell'app sa leggere, e il resto lo semplifica o lo rende come immagine dall'aspetto identico.
Le opzioni prendono spunto da *Pitchdeck Presentation Studio* (Hypermatic) oltre che da InDesign.

## Funzioni

| Opzione | Descrizione |
|---|---|
| Esporta per | **PowerPoint** · **Keynote** · **Google Slides** · **Canva**: il .pptx viene ottimizzato per l'app scelta |
| Predefiniti | Dimensione file minima · Qualità schermo · Alta qualità · Qualità massima · Personalizzato |
| Slide / Frame | Tutte / Selezione / Intervallo (`1-4, 7, 10-`); le slide saltate diventano **slide nascoste** |
| Formato | Widescreen 13,33 × 7,5 in (16:9 di PowerPoint e Keynote), 10 in, oppure 1 px = 1 pt |
| Contenuto | **Modificabile** (oggetti nativi) · **Ibrido** (grafica in immagine, testo modificabile sopra) · **Immagine** (una per slide) |
| Transizioni | Le transizioni di Figma Slides diventano transizioni native; Smart Animate diventa **Morph** in PowerPoint (dissolvenza altrove). Non per Canva |
| Numeri slide | Campo numero di slide nativo, in basso a sinistra, al centro o a destra: si aggiorna se le slide vengono riordinate |
| Font | Elenco dei font usati, con la possibilità di sostituire una famiglia (es. *Neue Regrade* → *Arial*) |
| Immagini | Sottocampionamento bicubico/medio a *X* ppi oltre *Y* ppi, compressione JPEG/PNG, qualità |

## Per quale app

| | PowerPoint | Keynote | Google Slides | Canva |
|---|---|---|---|---|
| Testo modificabile | sì | sì | sì | sì |
| Spaziatura lettere, maiuscoletto | sì | sì | tolti (maiuscoletto → maiuscolo) | spaziatura sì, maiuscoletto → maiuscolo |
| Ombre e contorno del testo | sì | sì (senza ombra interna) | tolti | tolti |
| Sfumature lineari e radiali | sì | sì | sì, se senza trasparenza | immagine |
| Sfumature a rombo, contorni sfumati, ombre interne | sì | immagine | immagine | immagine |
| Ombre delle forme | sì | sì | sì | immagine |
| Tracciati (vettori, poligoni, booleane) | sì | sì | sì | immagine |
| Immagini in forme arrotondate o ellissi | sì | sì | sì | immagine |
| Tratteggi | personalizzati | il predefinito più vicino | il predefinito più vicino | il predefinito più vicino |
| Pesi intermedi dei font | Normale/Grassetto | con il loro nome (*Inter Medium*) | Normale/Grassetto | Normale/Grassetto |
| Transizioni | sì, Morph compreso | sì | sì | no |

"Immagine" vuol dire che quell'elemento diventa un'immagine trasparente con lo stesso aspetto, nella stessa
posizione; il testo non diventa mai immagine per queste semplificazioni, perde solo il dettaglio che l'app non ha.
La colonna di Canva è volutamente prudente: l'import di Canva converte in modo approssimativo ciò che va oltre
testi, rettangoli, ellissi, linee e immagini, quindi il resto arriva già come immagine.

Come aprire il file: **Keynote** › File › Apri; **Google Slides** › File › Importa slide (o carica il file su Drive e
aprilo con Presentazioni Google); **Canva** › Crea un progetto › Importa file.

## Metodi di fusione e sfondi sfocati

Nessuna delle quattro app ha i metodi di fusione (Moltiplica, Luce intensa…) né lo sfondo sfocato. Come l'appiattitore
di InDesign, il plugin lavora per **zone**: il livello con il metodo di fusione e tutti i livelli sotto di lui che
toccano la sua area diventano un'unica immagine, ritagliata su quell'area; i livelli sopra, e quelli che non la
toccano, restano oggetti nativi e modificabili. Zone che si toccano diventano un'unica immagine.

Allo stesso modo, un gruppo semitrasparente i cui livelli si sovrappongono diventa un'immagine: in Figma l'opacità
vale per l'insieme, mentre passarla a ciascun livello li farebbe vedere uno attraverso l'altro.

L'**auto layout** non esiste nelle presentazioni: gli elementi finiscono nella posizione esatta che hanno in Figma
e diventano oggetti liberi.

## Livelli come immagine: `[PNG]`

Come in Pitchdeck, un livello con `[PNG]` (o `[IMG]`) nel nome viene esportato come immagine, con tutto ciò che
contiene: utile per loghi complessi, illustrazioni o testi decorativi che devono restare identici.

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

Ciò che nessuna delle app sa disegnare diventa un'**immagine trasparente** alla risoluzione scelta,
nella stessa posizione: sfocature dei livelli, maschere, sfumature angolari, riempimenti a mosaico,
filtri delle immagini, testo su tracciato, video, elementi interattivi. Lo stesso vale per i frame che ritagliano
il contenuto, quando ciò che sborda non è un semplice rettangolo o un'immagine (che vengono ritagliati in modo nativo).
Al termine il plugin riassume quanti elementi sono diventati immagine e perché.


## Font

I font **non vengono incorporati**. Keynote, Google Slides e Canva ignorano i font incorporati in un .pptx: Keynote usa
quelli installati sul Mac, Google Slides solo quelli di Google Fonts, Canva quelli della sua libreria. Solo PowerPoint
li legge, ma servirebbero i file dei font, che Figma non mette a disposizione dei plugin, e molte licenze non lo
permettono. Il testo quindi resta testo vero, con il nome del font di Figma, e l'app lo mostra con quel font se ce
l'ha. Per questo il plugin:

- scrive per ogni testo la famiglia di Figma; i pesi Regular e Bold diventano Normale/Grassetto;
- i pesi intermedi (Light, Medium, Semi Bold…) diventano di base Normale o Grassetto della stessa famiglia,
  così il testo resta sempre nel font giusto. Con l'opzione *Pesi intermedi con il loro nome* il font
  diventa invece *Famiglia Peso* (es. *Helvetica Neue Medium*): è il modo in cui PowerPoint e Keynote
  vedono i **font statici** installati, ma non funziona con i font variable (es. Inter scaricato come variable),
  che hanno un'unica famiglia;
- permette di sostituire una famiglia con un'altra (es. per chi non ha il font aziendale);
- imposta la famiglia più usata come font del tema;
- per Keynote attiva di default i pesi con il loro nome, che Keynote riconosce; per Google Slides e Canva usa
  famiglia + grassetto, gli unici che il loro import capisce.

Per Google Slides conviene sostituire le famiglie che non sono su Google Fonts (es. con *Inter*): altrimenti diventano
Arial.

L'opzione *Allarga di poco le caselle di testo* (attiva di default) aggiunge circa il 4% alla larghezza delle caselle
di testo a larghezza fissa, dal lato opposto all'allineamento: se il font viene reso un filo più largo che in Figma,
le righe non vanno a capo in punti diversi.

## Modalità Ibrida

Per ogni slide il plugin crea una copia temporanea con i testi trasparenti, la esporta come immagine di sfondo e poi
la elimina; sopra mette i testi originali come caselle di testo. È la scelta migliore quando la grafica usa effetti
che l'app non ha, ma i testi devono restare correggibili.

## Copie temporanee

Per le zone appiattite, gli sfondi non convertibili e la modalità Ibrida il plugin esporta copie temporanee della
slide. Non compaiono nella barra laterale: in Figma Slides sono frame fuori dall'area visibile (una slide copiata
entrerebbe nella griglia), in Figma Design vanno su un'altra pagina del file, se c'è. Hanno il nome
`⧗ pptx-export-tmp` e vengono rimosse anche se l'esportazione si interrompe (alla successiva apertura del plugin).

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

Il risultato è stato verificato aprendolo in Microsoft PowerPoint per Mac (nessuna richiesta di riparazione), per
tutte e quattro le destinazioni. Le differenze tra Keynote, Google Slides e Canva seguono quanto documentato dai loro
import e non sono state provate su quelle app.

## Sviluppo

```bash
npm install
npm run build      # oppure: npm run watch
npm test           # genera sample.pptx con tutti i tipi di elemento
npm test -- prova.pptx keynote   # stesso file, ottimizzato per keynote, gslides o canva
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
