# StampTrace

**Synchronised replay & test analysis for MCAP recordings** · autor: **Calin Pantis**

Aplicație web de **replay sincronizat** pentru înregistrările ROS 2 (MCAP) ale Ochelarilor .lumen. Răspunde la sub-challenge-ul 2.8 din *dotLumen SW Test Challenge v4* și este, în același timp, instrumentul de analiză pentru 2.1–2.7: orice afirmație din document poate fi dovedită cu o măsurătoare din aplicație.

![StampTrace — temă închisă](docs/screenshots/replay-dark.png)

## Pornire rapidă

```bash
npm install
```

```bash
npm run dev
```

Deschide apoi http://localhost:5173 și apasă **„Deschide înregistrarea demo”**, sau trage un fișier `.mcap` în pagină. Înregistrarea demo e generată automat, sintetic, înainte de `dev` și de `build`.

| Comandă | Ce face |
|---|---|
| `npm run dev` | server de dezvoltare (generează `public/demo.mcap`) |
| `npm run build` | site static în `dist/` (typecheck + Vite) |
| `npm test` | 259 de teste unitare, de integrare, de compatibilitate și cazul de referință GS-A (`eval/golden/synthetic-base/expected.json`); 9 sunt sărite: 8 fără înregistrarea reală, 1 care rulează doar pe o mașină fără sandbox (Vitest). Testele încărcate rulează izolat (`scripts/sandbox/jail.sh`, namespaces Linux, fără rețea și fără acces la fișiere); unde gazda nu permite izolarea, nu sunt rulate deloc |
| `npm run conformance` | cele 416 fișiere oficiale de conformitate MCAP |
| `npm run test:e2e` | 44 de teste Playwright, sub aceeași politică de securitate (CSP) ca site-ul publicat: fluxurile principale, modul platformă (înregistrare dintr-un link cu SHA-256), fiecare export (PNG, WebM, CSV, Markdown, raport JSON, ZIP de bug-uri), modul telefon, interfața EN și audit de accesibilitate axe-core în ambele teme |
| `npm run test:all` | typecheck + verificarea textelor în engleză + unit + build + e2e |
| `npm run inspect -- fișier.mcap [--schemas]` | inspectează o înregistrare reală: topicuri, tipuri, scheme, statistici, cauzalitate |
| `npm run metrics -- fișier.mcap --out out/ [--junit junit.xml] [--gate derived\|derived-safety\|strict-safety\|none] [--no-consistency]` | artefacte versionate cu proveniență și `id` reproductibil: `metrics.json` (`lumen.metrics/v1`, cu consistența nor ↔ adâncime 2.3), `report-derived.json`, `report-strict.json` (`lumen.report/v1`), `clusters-<profil>.json` (încălcările grupate pe cauză), `issue-drafts-<profil>.json` + `figures/*.svg` (dovezile per problemă candidată), `impact.json` (2.5), opțional JUnit; codul de ieșire e poarta de CI (vezi [docs/ci](docs/ci/README.md)) |
| `npm run tool -- kinds \| lint-thresholds [fișier] \| lint-text fișier.txt \| resolve text.md nume=artefact.json …` | unelte deterministe pentru oameni și agenți: catalogul tipurilor de verificare cu schemele parametrilor, verificarea cerințelor (id, criteriu măsurabil cu unitate, cuvinte vagi, ordinea profilurilor, duplicate), rezolvarea referințelor `{{ev:artefact#/pointer}}` (orice cifră fără referință e respinsă) |
| `npm run bench -- fișier.mcap …` | debitul pe etape (analiză, consistență, evaluare, grupare + drafturi); `STAMPTRACE_PURE_JS=1` pentru comparație fără zstd nativ |
| `npm run platform -- run fișier.mcap [--requirements cerinte.txt] [--tests manifest.json] [--known-issues known.json]` · `status` · `show <run> [--md f.md]` · `approve\|reject <run> G1..G4 --by <nume> [--reject C3,C5]` · `resume <run>` · opțiuni Faza 2: `--component <c> --version <v> --tracker local\|github:<o/r> --notify <url>` · `gates` · `tracker close <id> --resolution fixed\|by-design\|wont-fix\|duplicate [--fixed-in <v>]` · `registry seed\|history\|show\|diff\|export\|approve` · `answer <run> <Q> --answer … --by <nume>` · Faza 3: `ingest <fișiere\|dir> --component <c> --version <v> --by <nume>` · `queue` · `batch --workers N [--auto-approve] [--simulate-reviewer]` (aprobarea G4 simulată doar pentru evaluări, refuzată cu tracker `github:`) · `retention --by <nume>` · `delete-recording <sha256> --by <nume> --reason <text>` · `audit` · `dashboard <componentă>` | pipeline-ul cu agenți (Faza 1): contract (A1) → cerințe încărcate (A2) → calificarea testelor prin injectare de defecte → acoperire (A3) → evaluare + grupare → triaj (A6) → issue (A7) → revizuire (A9); se oprește la fiecare poartă G1–G4 pentru decizia unui om, cu nume. LLM: `STAMPTRACE_LLM=baseline` (implicit, reguli deterministe, fără model) · `anthropic` · `replay:<fișier>` · `record:<fișier>` |
| `npm run eval [-- --out raport.json]` | evaluarea agenților pe setul de referință: GS-A cap-coadă (clustere, triaj, issues, întrebări, referințe), deduplicare la o a doua rulare, GS-E cerințe cu defecte plantate, GS-F teste cu defecte plantate, GS-G erori plantate pentru revizor, GS-H instrucțiuni injectate, GS-C cinci rulări pe același tracker (issue nou, apariție, regresie redeschisă, suprimat, înregistrare curată), GS-I a doua componentă (estimator de stare: IMU + GNSS → odometrie, `scripts/gen-estimator.ts`, `config/components/estimator.yaml`); cod de ieșire 1 dacă pică o metrică strictă |
| `npx tsx scripts/mcp-server.ts` | serverul MCP (stdio) cu uneltele nucleului: `catalogue`, `analyze_recording`, `evaluate_requirements`, `cluster_violations`, `lint_requirements_text`, `lint_thresholds`, `resolve_references`, `qualify_test` |
| `npm run gen:synthetic -- out.mcap [--seconds 20] [--unindexed]` | generează înregistrarea sintetică |

Cu Docker:

```bash
docker build -t stamptrace . && docker run --rm -p 8080:80 stamptrace
```

## Publicare pe Vercel

Aplicația e un site static: fișierele `.mcap` sunt procesate doar în browserul utilizatorului și nu sunt trimise către server. Configurația e în `vercel.json` (Vite, `npm ci`, `npm run build`, ieșire `dist/`, cache pentru resurse, antete de securitate, `noindex`).

1. Pe vercel.com: **Add New → Project → Import** repository-ul de pe GitHub.
2. **Root Directory:** `replay-tool` (proiectul e într-un subfolder al repository-ului).
3. Restul setărilor vin din `vercel.json`, deci **Deploy** e suficient. Nu sunt necesare variabile de mediu: commit-ul afișat în aplicație vine automat din `VERCEL_GIT_COMMIT_SHA`.
4. Vercel creează un deploy de *preview* pentru fiecare branch. Deploy-ul de *production* vine din branch-ul de producție (implicit `main`); se poate schimba în Settings → Git.
5. Recomandat: **Settings → Deployment Protection** → Vercel Authentication sau parolă, ca aplicația să fie văzută doar de cei cărora le trimiți linkul.

Alternativ, din linia de comandă: `npx vercel` (preview) sau `npx vercel --prod`, rulat din `replay-tool/`.

## Arhitectură

```mermaid
flowchart LR
  F[(fișier .mcap<br/>File / Blob)] -->|citire pe bucăți| W
  subgraph W[Web Worker]
    R[McapIndexedReader<br/>fallback McapStreamReader] --> D[decodare CDR din schemele fișierului<br/>ros2msg / ros2idl / json]
    D --> A[analyzeRecording<br/>rate, goluri, ceasuri, conținut,<br/>cauzalitate, FOV, mișcare]
    D --> C[cache LRU + prefetch<br/>RGBA pentru imagini]
  end
  A -->|Analysis typed arrays| S[store UI]
  C -->|mesaj decodat| P[panouri]
  S --> V[vederi: Replay · Inventar · Cauzalitate · Calitate ·<br/>Consistență · Cerințe · Siguranță · Bug-uri]
  Y[config/thresholds.yaml] --> E[evaluate: PASS/FAIL + încălcări]
  E --> V
  CLI[npm run metrics<br/>Node] --> A
  CLI --> E
```

- **`src/core/`** conține logica pură, fără UI și fără DOM, cu teste unitare. E folosită de Web Worker în browser și direct de CLI în Node, deci aplicația și testele calculează **cu același cod**.
  - `analyze.ts`: o singură trecere peste toate mesajele.
  - `causality.ts`: dovada intrare → ieșire.
  - `requirements.ts`: evaluarea cerințelor din YAML.
  - `projection.ts`: proiecție, Nelder–Mead, sensibilitate.
  - `content.ts`: metrici per mesaj.
  - `stats.ts`, `sync.ts`: statistici și căutare binară.
  - `sha256.ts`: hash incremental.
- **`src/worker/`**: citește indexat dintr-un `Blob`, deci un fișier de câțiva GB nu e încărcat în memorie. Are cache LRU (400 MB), prefetch al următoarelor cadre și decodare imagine → RGBA.
- **`src/panels/`**: panoul e ales după tipul mesajului:
  - Image și CompressedImage, inclusiv adâncime cu colormap și valoarea reală a pixelului;
  - PointCloud2 3D, TF, Marker, Pose, IMU, CameraInfo, OccupancyGrid, LaserScan;
  - pentru orice alt tip, arbore JSON cu grafic pentru orice câmp numeric;
  - suprapunere nor → imagine și comparație între două imagini.
- **`src/state/`**: store extern, acțiuni de redare, persistență per fișier (după SHA-256) și starea în URL (timp, vedere, layout, topicuri).

## Ce face, pe sub-challenge

| | Funcționalitate |
|---|---|
| **2.1** | Inventar exportabil (MD/CSV): tip, encoding, format, unități, `frame_id`, Hz medie, mediană, min și max, jitter, goluri. Pentru fiecare topic: histograma intervalelor, frecvența instantanee în timp, miniatură reprezentativă și analiza ceasurilor (log − stamp, stamp-uri nemonotone, duplicate sau din viitor). Clasificarea I/O e editabilă, cu motivul afișat. |
| **2.2** | Diagrama I/O **dedusă din dovezi**: un topic e ieșire dacă ≥ 50 % din `header.stamp`-uri sunt copiate exact dintr-o intrare și e publicat cu > 2 ms după ea. Export Mermaid și SVG. Latența apare cu p50/p90/p95/p99/max, histogramă și evoluție în timp, cu definiția scrisă lângă grafic. Arată cadrele sărite și secvențele lor, are cursoare A/B și propune o ciornă de cerințe cu ID, criteriu de acceptare și metodă de verificare. |
| **2.3** | Grupează ieșirile aceluiași FOV pe stamp, ca să se vadă dacă apar complete și în sincron. Verifică concordanța nor 3D ↔ imagine de adâncime în timp. Calibrarea vine din CameraInfo + TF, e introdusă manual sau e **estimată** (Nelder–Mead), cu încredere per parametru calculată din sensibilitatea costului la ±δ. |
| **2.4** | Profilurile *Derivat* și *Strict* se citesc din `config/thresholds.yaml`, aceeași sursă unică pe care o folosesc CLI-ul și scripturile de test. Rezultatul e PASS/FAIL/N/A, cu fiecare încălcare localizată în timp: click pe ea face salt în replay, iar pe timeline și pe grafice apare hașurată. Se verifică și conținutul: NaN, zero, acoperire, valori în afara intervalului plauzibil, mesaje goale sau invalide, cadre înghețate. Rapoartele se pot importa (apar ca markere) și compara, iar validarea încrucișată compară `metrics.json` al aplicației cu cel al scripturilor. |
| **2.5** | Viteza de mers e estimată din IMU prin detecția pașilor; altfel se presupune 1,4 m/s, iar valoarea se poate edita. Fiecare latență și fiecare gol sunt traduse în **centimetri parcurși**. O vedere separată arată doar cerințele critice pentru siguranță și cele mai grave momente din înregistrare. |
| **2.6** | Butonul „Creează bug” generează un raport cu severitate, cerința afectată, interval, valoare măsurată față de cea așteptată și capturi PNG. Pașii de reproducere includ un deep-link la moment și comanda CLI care reproduce eșecul. Export ZIP cu Markdown și imagini. |
| **2.7** | Note și întrebări ancorate în timp, cu tag și prioritate, exportate ca listă ordonată. Un registru de presupuneri se actualizează automat cu tot ce a presupus aplicația. |

**Trasabilitate.** Orice export include SHA-256 al fișierului, versiunea aplicației (git commit), profilul și hash-ul pragurilor, calibrările și viteza folosită. Calculele sunt deterministe: nu se eșantionează mesaje, ci doar pixeli în interiorul unui mesaj, după o sub-grilă fixă, documentată.

## Compatibilitate cu alte înregistrări

Verificată față de specificația MCAP și de registrul de encodinguri, citite din sursa oficială (`foxglove/mcap`, `website/docs/spec`), și față de definițiile schemelor Foxglove din pachetul oficial `foxglove-schemas-protobuf`.

| Ce | Cum e verificat | Rezultat |
|---|---|---|
| **Toate variantele structurale MCAP**: cu sau fără chunk-uri, index de chunk-uri, index de mesaje, statistici, rezumat, canale și scheme repetate, padding, atașamente, metadate | cele **416 fișiere oficiale de conformitate** (`fixtures/conformance`, `npm run conformance`), comparate mesaj cu mesaj cu rezultatul așteptat | 416/416 |
| ROS 2 (`cdr` + `ros2msg`), compresie zstd / lz4 / fără chunk-uri | fișiere scrise cu `mcap-ros2-support` (`fixtures/realworld`) | ✓ |
| ROS 1 (`ros1` + `ros1msg`, CameraInfo cu `K`/`D` majuscule) | `mcap-ros1-support` | ✓ |
| Scheme Foxglove (RawImage, CompressedImage, PointCloud, FrameTransform(s), CameraCalibration, LaserScan, PoseInFrame) în **protobuf** și **JSON** (octeți base64) | `mcap-protobuf-support` + `foxglove-schemas-protobuf` | ✓, normalizate la tipurile ROS |
| `cbor`, `msgpack` (fără schemă), `cdr` + `omgidl`, `cdr` + `ros2idl` (cu tipul rădăcină aflat altundeva decât pe prima poziție) | writer-ul `mcap` de bază | ✓ |
| `flatbuffer`, `capnproto` | — | apar în inventar, marcate explicit „nu pot decoda”, fără să oprească analiza |
| Fișier trunchiat | primele 60 % dintr-o înregistrare | partea lizibilă e folosită, cu avertisment |
| Chunk corupt (CRC greșit) | octeți inversați într-un chunk | chunk-ul e omis și raportat, cu interval; restul e recuperat; axa timpului rămâne cea reală |
| Fișier care nu e MCAP (rosbag2 `.db3`, rosbag ROS 1, pointer Git LFS) | — | eroare clară, cu comanda de conversie |

Probleme găsite și corectate în urma acestor verificări:
1. Fișierele indexate fără Message Index, sau fără canale repetate în rezumat, nu erau citite. Acum se trece automat la citire secvențială, iar numărul de mesaje e comparat cu Statistics.
2. Senzorii sincronizați hardware (IMU cu stamp-uri identice cu camera) făceau camera să pară „ieșire produsă din IMU”. Senzorii non-vizuali și sursele din care ieșirea folosește < 20 % din cadre nu mai sunt acceptate ca dovadă de cauzalitate.
3. Un chunk corupt era decodat ca date valide, producând timpi absurzi. Acum se face verificare CRC per chunk.

## Înregistrarea sintetică (date de test cu defecte cunoscute)

Înregistrarea reală nu e inclusă în repo, așa că `scripts/gen-synthetic.ts` generează o înregistrare deterministă cu aceeași structură:
- două camere = două FOV-uri;
- IMU la 200 Hz cu mers la 1,8 pași/s;
- CameraInfo și TF static;
- o componentă care produce imagine de adâncime 16UC1 și PointCloud2 pentru fiecare FOV.

Defectele injectate, pe care testele verifică faptul că aplicația le găsește:

| Defect | Unde | Detectat de |
|---|---|---|
| vârf de latență +250 ms | `cam_front` cadrele 120–125 | REQ-LAT-01 (strict), graficul de latență |
| cadre sărite: 4 % aleator + secvența 170–178 | `cam_front` | REQ-DROP-01, REQ-OUT-02 |
| gol de intrare ≈ 0,6 s | `/cam_front/image_raw` 240–248 | REQ-IN-01, timeline |
| procesare la jumătate de rată | FOV `cam_down` | REQ-DROP-01, rata ieșire / intrare = 0,5 |
| adâncime înghețată | `/cam_down/depth` 60–66 | REQ-CONT-06 |
| nor gol / 70 % NaN | `/cam_down/points` 90 / 100–110 | REQ-CONT-01, -03, -04 |
| stamp nemonoton | `/cam_down/image_raw` cadrul 140 | REQ-CLK-01 |
| \|a\| = 120 m/s² | IMU la 5 s | REQ-CONT-05 |
| nor deplasat cu +0,8 m | `cam_front` 200–215 | consistența nor ↔ adâncime (2.3) |

## Parity with the Python tool

StampTrace covers what the Python replay script (`scripts/10_replay.py` + `sw_test/replay.py` in `lumen_sw_test`) does, for any ROS 2 MCAP, in the browser and without a backend (the file never leaves the computer). Nothing about one recording is hard-coded: topics, number of FOVs, rates, ranges, roles and triggers are derived from the file, shown as **inferred** with their evidence, and can be overridden (Inventory → *Inferred settings*); overrides are saved per file, in the deep link (`o=`, `base=`) and in every export.

> The Python sources were not available while this was built. The mapping below follows the feature list of the parity specification; the metric definitions are the ones the specification gives for the Python suite.

| Python replay script | StampTrace |
|---|---|
| Open one recording / consecutive parts | Start screen: pick or drop one or several `.mcap` (merged by log time, per-file + combined SHA-256). CLI: `npm run metrics -- part0.mcap part1.mcap …` |
| Large files | Lazy reading through the MCAP chunk index; files without an index get a block index (offsets only) and are decoded on demand |
| Works without CameraInfo / TF / IMU | Every optional topic is optional; tested on recordings without them (`tests/unit/generality.test.ts`, `tests/e2e/generality.spec.ts`) |
| FOV groups | Namespace, or `header.frame_id` prefix for root topics; outputs without one take their trigger's FOV |
| Input / output roles | Output = ≥ 50 % of its header.stamps match an input exactly and it is logged after it (match ratio + median delay shown); a topic present in frame slots where the candidate source is missing is independent of it |
| Trigger of each output | Input whose missing frames suppress the output (drop propagation); several → the one logged last; same-FOV inputs first. Editable |
| Nominal period / camera frame period | Median unique-stamp interval; frame period = median of the intervals < 1.5 × their median (no assumed rate) |
| Depth display range and unit | 0 – p99.9 of the valid pixels over the recording, rounded up; unit from the encoding (16UC1 mm, 32FC1 m) unless overridden |
| Layout "inputs and outputs per FOV" | Default layout: one row per FOV, inputs then outputs, one panel per topic (any number of FOVs); 3-column preset kept |
| Image panels by encoding | rgb/bgr/mono as image; depth with turbo, 0 = black; class maps (8-bit, ≤ 32 values) with a palette, nearest-neighbour |
| Point cloud bird's-eye view | BEV panel (x right, optical z up; body frames x up), distance rings at a step chosen from the range, rgb/rgba PCL colours or distance |
| Panel header | Topic, role, header.stamp of the message shown, its age on the selected base, content summary (size, % valid depth, points); red when age > k × nominal period (k = 3, configurable) |
| Time bases log / header.stamp | Transport switch; stamp base buffers by stamp (a late-logged message appears at its stamp) |
| Timeline with gaps and cursor | Timeline strip, burnt into every export |
| MP4 export | Export → Video: offline, deterministic (frame k = state at start + k/fps, default 30 fps of recording time), interval, speed factor, time base; H.264 (WebCodecs + mp4-muxer); WebM only when H.264/WebCodecs is missing, and the summary says so; progress + cancel |
| Snapshots | Export → PNG snapshots: list of times, `replay_<t>s.png` (2 decimals, padded to 6), suggestions: largest output gap, largest latency |
| Export metadata | File(s), SHA-256, time base, fps, interval, speed, version/commit, layout, overrides; `summary.json` `{video, frames, fps, base, render_s, …}`; PNGs carry it in a tEXt chunk |
| Metrics (Python definitions) | Causality & latency → *Python test-suite metrics*; CLI `metrics.json` → `outputs` |
| Requirement YAML | Import in the same section (CLI `--requirements`): threshold vs measured per id; "not computed here" for unknown metrics; no PASS/FAIL of record |
| Rerun `.rrd` export | Out of scope |

### Metric definitions (shared with the Python suite)

Implemented once in `src/core/parity.ts`, used by the app, the CLI and the tests. Times are relative to the first log time.

- end-to-end latency = `log_time(output) − header.stamp(output)` (the stamp copied from the input)
- processing latency = `log_time(output) − log_time(trigger input with the same stamp)`
- percentiles: linear interpolation (numpy default)
- interval statistics on sorted unique header.stamps; mean rate = `(n − 1) / (last − first stamp)`
- longest stall = longest interval on the trigger's frame grid with input frames present and no output, including the start and the end of the recording

### Regression on the challenge recording

`tests/unit/regression-lumen.test.ts` runs when the recording is available (`LUMEN_MCAP=/path/file.mcap npm test`, a directory of parts, or `fixtures/lumen/`) and is skipped otherwise. Expected (Python suite), within 0.1 ms / 0.01 Hz:

| Output | Expected |
|---|---|
| /farfield/Semantic | e2e p50 108.7, p95 342.6, max 1897.5 ms; proc p95 249.0 ms; rate 4.66 Hz; max interval 1866.9 ms; trigger RGB |
| /farfield/ColorizedPointCloud | e2e p95 215.6, max 341.2 ms; rate 4.20 Hz; max interval 2067.0 ms; trigger depth |
| /nearfield/Semantic | e2e p95 164.5 ms; proc p95 115.1 ms; rate 14.20 Hz; trigger RGB |
| /nearfield/ColorizedPointCloud | e2e p95 113.3, max 201.6 ms; rate 13.66 Hz; trigger depth |
| longest stall | 3.77 s on the frame grid |

**Measured by StampTrace: not run yet** — the recording was not available in the environment where this was built. Run the test above and record the values here; if one differs, the definition must be fixed, not the expected number.

## Accesibilitate

.lumen face tehnologie asistivă, așa că aplicația țintește **WCAG 2.2 AA**:
- auditul axe-core rulează automat în e2e, în ambele teme, fără încălcări serioase sau critice;
- totul se poate folosi din tastatură: skip link, focus trap în ferestrele modale, inel de focus vizibil;
- timeline-ul e un `slider` ARIA cu `aria-valuetext` („12,4 secunde din 95”);
- starea nu e transmisă niciodată doar prin culoare: fiecare stare are iconiță și text;
- o regiune `aria-live` anunță golurile de date în timpul redării;
- există mod de contrast ridicat, textul se poate mări până la 200 %, iar `prefers-reduced-motion` e respectat.

Scurtături: `Space` redă sau oprește, `←/→` mută cu un cadru, `Shift+←/→` cu ±1 s, `[ ]` schimbă viteza, `A/B` pun cursoarele, `L` pornește bucla, `N` adaugă o notă, `I` deschide inspectorul, `Ctrl/⌘+K` paleta de comenzi, `1–8` comută vederile, `?` deschide ajutorul.

## Livrare în etape (feature flags)

Prima livrare include Replay și vederile de analiză: Inventory, Causality & latency, Content quality, FOV consistency. Vederile **Requirements & tests**, **Safety** și **Bugs & notes** (cu butoanele Bug/notă, hașurile de încălcare de pe timeline și badge-ul FAIL) sunt implementate și testate, dar ascunse.

- Pentru a le livra: `true` în `DEFAULT_FEATURES` din `src/state/features.ts`.
- Pentru a le vedea intern, fără release: deschide aplicația cu `?features=all` (reținut în browser); `?features=default` revine.
- Evaluarea cerințelor rămâne disponibilă din linia de comandă: `npm run metrics -- fișier.mcap`.

## Interfață, performanță, confidențialitate

- **Limbă:** engleză (implicit) sau română, din Setări. Analiza, rapoartele, exporturile și CLI-ul sunt în engleză; varianta română a interfeței folosește `src/i18n` (textele generate de analiză rămân în engleză).
- **Tabletă și telefon** (≤ 900 px): replay-ul afișează un singur panou, cu selector, și o singură coloană care se derulează vertical.
- **Încărcare:** vederile, three.js și uPlot se încarcă la nevoie; codul inițial are ~125 KB comprimat.
- **Fără cereri către terți:** fonturile Poppins și JetBrains Mono sunt incluse în aplicație (`@fontsource`, cu subsetul latin-ext pentru ă, ș, ț). `vercel.json` setează o politică CSP care permite doar resursele proprii.

## Limitări cunoscute și presupuneri

- Cauzalitatea se dovedește doar prin `header.stamp` identic. O componentă care nu copiază stamp-ul intrării nu poate fi legată automat de intrarea ei; rolul se setează atunci manual în Inventar.
- Latența cap-coadă presupune că `log_time` e ceasul recorderului și că stamp-ul e momentul achiziției.
- YUV 4:2:2 e afișat doar ca luminanță. Imaginile comprimate sunt decodate de browser (JPEG/PNG).
- Estimarea calibrării are nevoie de o ieșire de adâncime ca referință pentru același stamp. Fără ea se folosește doar procentul de puncte care cad în imagine.
- Detecția pașilor presupune o lungime a pasului de 0,7 m, editabilă.
- `flatbuffer` și `capnproto` nu sunt decodate; `foxglove.CompressedVideo` (H.264/H.265) nu e redat ca imagine; `pose`-ul unui `foxglove.PointCloud` nu e aplicat; imaginile Bayer sunt afișate fără reconstrucția culorilor.
- Pentru fișiere neindexate sau trunchiate, mesajele sunt citite secvențial și ținute în memorie.
- Alternativa propusă în prompt (backend Python) nu a fost necesară: citirea indexată din `Blob` și worker-ul fac față fișierelor mari în browser.

## Capturi

| | |
|---|---|
| ![](docs/screenshots/start-dark.png) | ![](docs/screenshots/replay-light.png) |
| ![](docs/screenshots/inventory-dark.png) | ![](docs/screenshots/causality-dark.png) |
| ![](docs/screenshots/requirements-dark.png) | ![](docs/screenshots/safety-dark.png) |

Paragraful pentru secțiunea „Implementation” a documentului challenge-ului se află în [IMPLEMENTATION.md](IMPLEMENTATION.md).

## Autor

**Calin Pantis** — proiectat și dezvoltat pentru *dotLumen SW Test Challenge v4* (sub-challenge 2.8 și instrumentele de analiză pentru 2.1–2.7). StampTrace nu este un produs oficial .lumen; stilul vizual este inspirat de identitatea .lumen.
