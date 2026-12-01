# IFC Viewer

Visualizzatore di modelli IFC pensato per iPhone, sotto forma di web app installabile (PWA).
Tutto avviene sul telefono: il file IFC non viene caricato su nessun server e, dopo la prima
apertura, l'app funziona anche offline.

## Funzioni

- Apertura di file `.ifc` (IFC2x3, IFC4, IFC4x3) da File, iCloud Drive o con trascinamento su desktop/iPad
- Navigazione touch: un dito ruota, due dita zoom e spostamento, doppio tocco su un elemento per inquadrarlo
- Tocco su un elemento: classe, attributi, tipo, materiali (con spessori degli strati e profili), Pset e quantità con le unità del progetto
- Azioni sull'elemento: inquadra, isola, nascondi, copia GlobalId
- Struttura spaziale (progetto → sito → edificio → piani → elementi) con ricerca e occhio per mostrare/nascondere; un tocco su un piano lo isola
- Filtro per categorie IFC
- Viste predefinite (3D, pianta, fronte, lato) e raggi X
- Sezione orizzontale (pianta) o verticale con cursore e inversione del lato
- Misura di distanze con aggancio ai vertici (in metri)
- File recenti salvati sul telefono per riaprirli al volo
- Tema chiaro/scuro automatico

## Installazione su iPhone

1. Apri l'indirizzo dell'app in **Safari**.
2. Tocca **Condividi** → **Aggiungi alla schermata Home**.
3. Aprila dall'icona: parte a schermo intero e funziona anche senza connessione.

### Aprire un IFC ricevuto su WhatsApp, Mail, Telegram…

iOS non permette alle web app di comparire nel menu "Apri con", quindi:

1. Nell'allegato tocca **Condividi** → **Salva in File**.
2. Apri IFC Viewer → **Apri file IFC** e scegli il file.
3. Da quel momento lo trovi tra i **Recenti**.

## Sviluppo

```bash
npm install
npm run dev       # server di sviluppo, raggiungibile anche dal telefono sulla stessa rete
npm run build     # build di produzione in dist/
npm run preview   # anteprima della build
```

Nota: il service worker (modalità offline) e alcune funzioni del browser richiedono HTTPS;
in sviluppo dal telefono l'app funziona, ma l'installazione offline va provata sulla versione pubblicata.

## Pubblicazione

Il workflow `.github/workflows/deploy.yml` compila l'app e la pubblica su **GitHub Pages**
a ogni push su `main`. Per attivarlo: *Settings → Pages → Build and deployment → Source: GitHub Actions*.

GitHub Pages su repository **privati** richiede un piano a pagamento (GitHub Pro o superiore).
In alternativa la cartella `dist/` può essere pubblicata su qualsiasi hosting statico HTTPS
(Netlify, Cloudflare Pages, Vercel…): l'app usa percorsi relativi e funziona anche in una sottocartella.

## Struttura

| File | Ruolo |
| --- | --- |
| `src/ifc.worker.ts` | Lettura IFC con [web-ifc](https://github.com/ThatOpen/engine_web-ifc) in un Web Worker: geometria, albero spaziale, proprietà |
| `src/viewer.ts` | Scena [three.js](https://threejs.org): geometria unita per prestazioni, selezione con BVH, visibilità, raggi X, sezione, misure |
| `src/main.ts` | Interfaccia: barra strumenti, pannelli, albero, categorie, recenti |
| `src/recent.ts` | File recenti in IndexedDB |
| `vite.config.ts` | Build e configurazione PWA (manifest, service worker) |

## Licenza

MPL-2.0 (come web-ifc).
