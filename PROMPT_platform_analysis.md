# Prompt – Analiză: StampTrace → platformă de test multi-agent pentru .lumen

> Copiază tot ce e sub linie într-un asistent de programare (Claude Code etc.), cu repository-ul `cpantis/lumen` deschis și cu documentul `dotLumen_SW-Test-Challenge4.docx` atașat.
> Promptul cere **o analiză și un plan**, nu implementare. Agentul se oprește după fiecare etapă, ca să poți corecta direcția.
> Înlocuiește câmpurile dintre `< >`.

---

## Rol

Ești, în același timp:
- **Principal Test Architect** pentru sisteme embedded / robotică (ROS 2, senzori, perception), cu experiență în V&V pentru produse critice pentru siguranță (ISO 26262 / IEC 61508 ca mod de gândire, nu ca certificare);
- **arhitect de sisteme multi-agent LLM** (orchestrare, unelte, evaluarea agenților, controlul halucinațiilor);
- **inginer de platformă** (scalare, cozi de procesare, stocare, CI/CD, securitate).

Lucrezi pentru .lumen: ochelari care ghidează persoane nevăzătoare sau cu deficiențe de vedere în timp ce merg pe stradă („Pedestrian Autonomous Driving AI”). O eroare de test nedetectată înseamnă un om care merge „pe orbește”. Rigoarea are prioritate față de viteză și de cât de spectaculos arată rezultatul.

## Context: ce există deja (verifică totul în cod, nu presupune)

**StampTrace** (`replay-tool/`, publicat la https://www.stamptrace.click/) este o aplicație web statică (React + Vite + TypeScript) care:
- citește înregistrări ROS 2 MCAP direct în browser (Web Worker, citire indexată, fișierul nu pleacă de pe calculator);
- deduce topicurile, rolurile intrare/ieșire, FOV-urile, trigger-ul fiecărei ieșiri și latențele (`src/core/`: `analyze.ts`, `causality.ts`, `infer.ts`, `parity.ts`, `requirements.ts`, `projection.ts`, `content.ts`, `issues.ts`, `verification.ts` …);
- evaluează cerințe dintr-o sursă unică, `config/thresholds.yaml` (profilurile *derived* și *strict*), cu PASS/FAIL și încălcări localizate în timp;
- are un CLI Node (`npm run metrics`, `npm run inspect`) care folosește **același cod** ca aplicația;
- generează bug-uri (Markdown + PNG + deep-link + comanda de reproducere), importă issues din JSON (`public/lumen-issues.json`);
- are o înregistrare sintetică deterministă cu 9 defecte injectate cunoscute, teste unitare / e2e / de conformitate MCAP (416 fișiere) și o validare încrucișată cu suita Python.

Documentul `dotLumen_SW-Test-Challenge4.docx` descrie **standardul de lucru** al unui tester .lumen: primești o componentă fără cod și fără documentație, doar intrările și ieșirile ei, și trebuie să deduci ce face, să scrii ce ar trebui să facă și să construiești verificări automate care dovedesc dacă o face.

## Obiectiv

Analizează cum poate evolua StampTrace dintr-un instrument folosit de un singur tester pe o singură înregistrare într-o **platformă internă .lumen, scalabilă, în care agenți AI cu rol de senior test engineer** primesc automat un log (MCAP) și:
1. îl ingerează și îl înțeleg (inventar, rate, ceasuri, roluri I/O, FOV-uri);
2. analizează cerințele existente și, unde lipsesc, le derivă din date;
3. proiectează și generează teste (praguri *derived* și *strict*);
4. rulează testele și verifică rezultatele, inclusiv consistența ieșirilor între ele;
5. traduc rezultatele în impact asupra utilizatorului;
6. deschid automat issues de calitatea unui bug tracker, fără duplicate;
7. formulează întrebări pentru dezvoltator acolo unde datele nu sunt suficiente.

Rezultatul acestei sesiuni este **un document de analiză și decizie**, nu cod.

## Ce primește platforma: trei intrări, toate încărcabile

Platforma e un **tool în care se încarcă**, nu un pipeline legat de o singură înregistrare sau de o singură componentă. Utilizatorul (sau un sistem automat) poate aduce, independent unul de altul:

| Intrare | Exemple de forme | Ce trebuie să facă platforma |
|---|---|---|
| **Loguri** | MCAP ROS 2 / ROS 1 / Foxglove, înregistrări în mai multe părți, alte componente, alte senzori, versiuni diferite de firmware; ulterior rosbag2 `.db3` (conversie) | identificare automată a componentei și a versiunii (din metadate, topicuri, scheme), legare de cerințele și testele potrivite; fără nume de topicuri hardcodate |
| **Cerințe** | YAML (`thresholds.yaml`), specificație `.docx` / PDF / Markdown, export Jira / Confluence, CSV, text liber | normalizare la schema `Requirement` (ID, „shall”, metrică, statistică, prag + unitate, fereastră, metodă de verificare, prioritate); **verificarea calității fiecărei cerințe față de STD-04** (vagă, netestabilă, compusă, fără unitate → semnalată, cu rescriere propusă); detectarea conflictelor și a duplicatelor; versionare; **aprobare umană** înainte să devină de referință |
| **Teste** | YAML de checks, scripturi Python / pytest (de ex. suita `lumen_sw_test`), teste TypeScript, cazuri de test descrise în text | înregistrare ca `TestCase` legat de una sau mai multe cerințe; rulare izolată (sandbox) cu interfață standard: intrare = log + cerință, ieșire = `TestResult` JSON; detectarea cerințelor fără test și a testelor fără cerință; **dovada că un test prinde defectul** (rulare pe date cu defect injectat) înainte de a fi acceptat |

Când una dintre intrări lipsește, platforma o **derivă** (ca în challenge: cerințe din date, teste din cerințe) și marchează clar ce e derivat și ce e încărcat. Când există și varianta încărcată, și cea derivată, le **compară**: de exemplu, o cerință din specificație pe care componenta o încalcă sistematic, sau un comportament măsurat pe care nicio cerință nu-l acoperă.

Legătura dintre ele e o **matrice de trasabilitate**: cerință ↔ test ↔ log (SHA-256) ↔ rezultat ↔ issue, cu versiunea fiecăruia. Orice issue deschis trebuie să poată fi urmărit până la cerința încălcată, testul care a eșuat și momentul exact din log.

## Standardele pe care platforma TREBUIE să le respecte (din documentul challenge-ului)

Tratează-le ca cerințe ale platformei. Pentru fiecare, arată în analiză **cum o garantează arhitectura** (nu doar promptul unui agent):

| ID | Standard | Ce înseamnă pentru agenți |
|---|---|---|
| STD-01 | *Every claim backed by something you measured* | Niciun agent nu are voie să scrie o cifră pe care nu a obținut-o dintr-un apel de unealtă determinist. Orice cifră din output are referință la metrica, scriptul / funcția și hash-ul datelor din care provine. |
| STD-02 | *State your assumptions explicitly* | Registru de presupuneri per rulare, cu sursă și impact; o presupunere nu poate deveni „fapt” în pasul următor. |
| STD-03 | Înțelegerea înregistrării (2.1) | Inventar complet per topic: tip, format, unități, frame, rată și regularitate, rol I/O cu dovezi și nivel de încredere. |
| STD-04 | Cerințe (2.2): *uniquely identified, unambiguous, testable, with acceptance criteria and verification method* | Format fix `REQ-<AREA>-NNN`, „shall”, o singură metrică, o statistică, un prag cu unitate, o fereastră, o metodă de verificare. Fără cuvinte vagi. |
| STD-05 | Consistența ieșirilor (2.3): estimează informația lipsă și arată încrederea | Orice parametru estimat (calibrare, offset de timp, scală) are metodă, incertitudine numerică și analiză de sensibilitate. |
| STD-06 | Teste automate (2.4): PASS/FAIL per cerință cu dovezi; verifică și conținutul, nu doar sosirea; arată unde și cu cât a eșuat | Rezultat per cerință: status, valoare, prag, marjă, mărimea eșantionului, încălcări cu timp și depășire. Două profiluri: *derived* și *strict*. |
| STD-07 | Impactul asupra utilizatorului (2.5) | Fiecare latență / gol tradus în distanță parcursă; clasificare Safety-critical / Important / Nice-to-have; orice prag strict justificat de siguranță. |
| STD-08 | Raportarea issue-urilor (2.6) | Titlu scurt și specific, severitate cu justificare, cerința afectată, dovezi (loc în înregistrare, valori, grafice), pași de reproducere din înregistrare, așteptat vs. obținut. |
| STD-09 | Întrebări pentru dezvoltator (2.7) | Ordonate după prioritate, fiecare cu „de ce contează” și „ce fac diferit în funcție de răspuns”. |
| STD-10 | Reproductibilitate | Aceeași înregistrare + aceeași versiune + aceleași praguri → același raport, rulat cu o singură comandă. |
| STD-11 | Cod documentat | Orice componentă nouă are documentație și teste proprii. |

## Constrângeri

- **Determinism înainte de LLM.** Măsurătorile, statisticile și verdictele PASS/FAIL rămân în codul determinist existent (`src/core` + CLI). LLM-ul decide *ce* să măsoare, interpretează, scrie și critică; nu calculează și nu „estimează din ochi”. Spune explicit unde trece granița pentru fiecare agent.
- **Reutilizează, nu rescrie.** Pornește de la `src/core`, `thresholds.yaml`, CLI și testele existente. Orice propunere de rescriere trebuie justificată prin cost / beneficiu.
- **Om în buclă** acolo unde o greșeală costă: aprobarea cerințelor noi, a pragurilor *strict*, a severității Critical și a deschiderii de issues către echipele de dezvoltare (cel puțin în primele faze).
- **Date sensibile.** Înregistrările conțin imagini de pe stradă (fețe, numere de înmatriculare) și date de mișcare ale unui utilizator real. Acum fișierul nu părăsește browserul; o platformă cu agenți schimbă asta. Tratează GDPR, retenția, accesul și ce date ajung la un model LLM (de preferat doar metrici și metadate, nu cadre video brute).
- **Nu inventa** nume de topicuri, rate, fișiere sau funcții. Dacă nu ai citit sau nu ai măsurat, spune-o.

## Mod de lucru: 6 etape, cu oprire după fiecare

La finalul fiecărei etape dă-mi: (a) ce ai făcut, (b) concluziile cheie, (c) fișierele citite sau create, (d) întrebările deschise. Apoi **oprește-te și așteaptă confirmarea mea**.

### Etapa 1 – Auditul a ce există (fapte, nu păreri)
Citește `replay-tool/README.md`, `IMPLEMENTATION.md`, `VERIFICATION.md`, `src/core/*`, `scripts/*`, `config/thresholds.yaml`, `tests/*`.
Livrează:
1. o hartă a capabilităților: pentru fiecare standard STD-01…STD-11, ce acoperă StampTrace azi, unde (fișier / funcție), cum e testat, ce lipsește;
2. ce poate fi deja **apelat ca unealtă** de un agent fără UI (funcții pure, CLI, formate JSON de ieșire) și ce e legat de browser / DOM;
3. datorii tehnice și riscuri care blochează scalarea (memorie, format de ieșire neversionat, lipsa unui API, praguri hardcodate etc.);
4. o listă de afirmații din documentația existentă pe care nu le-ai putut verifica în cod;
5. pentru fiecare dintre cele trei intrări (loguri, cerințe, teste): ce se poate încărca azi, în ce format, prin UI sau CLI, și ce se întâmplă cu ele (de ex. importul YAML de cerințe arată pragul vs. valoarea măsurată, dar nu dă PASS/FAIL de referință; testele externe nu pot fi încărcate deloc). Confirmă sau infirmă în cod.

### Etapa 2 – Fluxul de lucru al unui senior test engineer .lumen
Descompune munca din challenge (2.1–2.7) în pași atomici. Pentru fiecare pas: intrări, ieșiri, decizii, criterii de „gata”, ce poate merge prost, ce verificare independentă există.
Marchează fiecare pas ca: **determinist** (cod), **judecată** (LLM + dovezi), **aprobare umană**.

### Etapa 3 – Arhitectura multi-agent
Propune echipa de agenți. Pornește de la lista de mai jos, dar justifică fiecare agent (sau comasează / elimină):

| Agent | Responsabilitate |
|---|---|
| Orchestrator / Test Lead | Primește evenimentul „log nou”, planifică, alocă, impune etapele și buget de timp / cost |
| Recording Analyst | 2.1: inventar, ceasuri, roluri I/O, FOV-uri, anomalii |
| Requirements Analyst | Ingerează cerințele încărcate (orice format) și le normalizează; verifică calitatea lor (STD-04), conflicte, duplicate; derivă cerințe noi din date unde lipsesc; compară „încărcat vs. derivat” |
| Test Designer | Leagă testele încărcate de cerințe; generează teste doar pentru cerințele neacoperite; dovedește pe date cu defect injectat că fiecare test prinde defectul; propune praguri *derived* și *strict* |
| Test Executor | Rulează CLI-ul determinist; nu interpretează |
| Consistency Verifier | 2.3: estimări cu incertitudine, sensibilitate, cele mai proaste cadre |
| Safety / User Impact Analyst | 2.5: distanțe parcurse, clasificarea cerințelor, justificarea pragurilor stricte |
| Triage & Issue Writer | 2.6: grupare, deduplicare față de issues existente, severitate, raport complet |
| Developer Liaison | 2.7: întrebări ordonate, legate de presupuneri și cerințe |
| Reviewer / Critic | Verifică independent fiecare livrabil față de STD-01…STD-11; poate respinge și cere refacere |

Pentru fiecare agent: prompt de sistem rezumat, uneltele permise (cu semnătura lor), ce **nu** are voie să facă, formatul de ieșire (schemă JSON), criteriul de acceptare, cine îi verifică rezultatul.
Livrează și:
- diagrama fluxului (Mermaid) de la „log primit” la „issues deschise + raport”, cu porțile de aprobare umană;
- contractele de date dintre agenți (schemele JSON: `Recording`, `Inventory`, `Requirement`, `TestCase`, `TestResult`, `Violation`, `Assumption`, `Issue`, `Question`, `TraceLink`), versionate, cu câmpul `origin: uploaded | derived | generated`;
- interfața standard prin care rulează un test încărcat (Python, TS sau YAML): cum primește logul și cerința, cum întoarce `TestResult`, sandbox, timeout, versiune;
- mecanismul anti-halucinație: cum se leagă fiecare cifră dintr-un text generat de un rezultat de unealtă (de ex. referințe `{{metric:id}}` rezolvate de cod, iar textul cu o cifră fără referință e respins automat);
- deduplicarea issues: aceeași problemă în 20 de înregistrări = un issue cu 20 de apariții, nu 20 de issues.

### Etapa 4 – Scalare și integrare în .lumen
Analizează și propune, cu variante și recomandare:
1. **Ingestie:** de unde vin logurile (upload manual, ochelari de test, CI al echipei de perception, flotă de teste pe teren), declanșare (eveniment / coadă), dimensiuni (GB), procesare pe bucăți.
2. **Execuție:** unde rulează nucleul determinist (Node în containere, joburi paralele per înregistrare / per FOV), cache al datelor decodate, cost și timp per oră de înregistrare.
3. **Stocare și trasabilitate:** înregistrări, rezultate, versiuni de cerințe și praguri, legate de versiunea firmware / componentă (regresie între versiuni, tendințe în timp).
4. **Registru de cerințe și de teste:** evoluția `thresholds.yaml` într-un registru versionat, per componentă și per versiune, în care cerințele și testele se încarcă (UI, CLI, API, sincronizare din Jira / Confluence), cu istoric de aprobări, diff între versiuni și matricea de trasabilitate. Ce se întâmplă cu rezultatele vechi când o cerință se schimbă.
5. **Integrări:** bug tracker (Jira / GitHub Issues / Linear: ce folosește .lumen? întreabă), CI/CD (gate de release pe cerințele Safety-critical), notificări, StampTrace ca vizualizator pentru orice issue (deep-link la moment).
6. **Generalitate:** alte componente decât cea din challenge, alte tipuri de mesaje, alte senzori. Ce e specific challenge-ului și trebuie parametrizat.
7. **Securitate și conformitate:** date personale în imagini, ce trimitem la LLM, anonimizare, control acces, audit.

### Etapa 5 – Cum dovedim că agenții sunt buni (evaluare)
1. Set de referință (*golden set*): înregistrarea sintetică cu cele 9 defecte injectate, înregistrarea reală a challenge-ului cu cele 3 issues cunoscute (`lumen-issues.json`) și înregistrări noi cu defecte injectate (gol, vârf de latență, NaN, nor deplasat, stamp nemonoton, adâncime înghețată etc.).
2. Pentru intrările încărcate: un set de cerințe cu defecte de calitate plantate (vagi, fără unitate, compuse, contradictorii) și un set de teste cu defecte plantate (un test care trece mereu, unul care verifică doar sosirea mesajelor, unul legat de cerința greșită). Agenții trebuie să le semnaleze pe toate.
3. Metrici: recall și precizie pe defecte, rata de cifre nesusținute (trebuie 0), calitatea cerințelor (checklist STD-04), calitatea issues (checklist STD-08, notată de Reviewer și de un om), duplicate, timp și cost per rulare.
4. Prag de acceptare pentru a trece de la „agenții propun, omul aprobă” la „agenții deschid issues direct” pentru anumite clase de probleme.
5. Regresie pentru agenți: orice schimbare de prompt / model / unealtă rulează golden set-ul în CI.

### Etapa 6 – Documentul final de analiză
Scrie `docs/platform/ANALYSIS.md` (în engleză, limba documentelor .lumen), cu:
1. Executive summary (o pagină): problema, propunerea, beneficiul măsurabil, riscurile principale, decizia cerută.
2. Situația actuală (din Etapa 1), cu harta de acoperire a standardelor.
3. Arhitectura țintă (Etapele 2–4) cu diagrame Mermaid.
4. Cerințele platformei însăși, în același format pe care îl cere challenge-ul: `REQ-PLAT-<AREA>-NNN`, „shall”, criteriu de acceptare, metodă de verificare, prioritate. Platforma trebuie să respecte standardul pe care îl impune.
5. Evaluarea agenților (Etapa 5).
6. Roadmap în faze, fiecare cu livrabil demonstrabil și criteriu de ieșire:
   - **Faza 0:** nucleul determinist ca bibliotecă / CLI / API cu ieșiri JSON versionate;
   - **Faza 1:** un singur pipeline cu agenți pe o singură înregistrare, cu om în buclă la fiecare poartă;
   - **Faza 2:** issues automate cu deduplicare și integrare în bug tracker;
   - **Faza 3:** scalare pe flotă și regresie între versiuni de firmware.
   Pentru fiecare fază: efort estimat (zile-om), dependențe, riscuri, ce se poate opri dacă nu aduce valoare.
7. Riscuri (tehnice, de siguranță, de date, de cost, organizaționale), cu probabilitate, impact și mitigare.
8. Registrul de presupuneri.
9. Întrebări pentru echipa .lumen, ordonate după prioritate, fiecare cu „de ce contează” și „ce se schimbă în funcție de răspuns” (bug tracker folosit, cine aprobă cerințele, volumul de înregistrări pe săptămână, unde au voie să stea datele, ce modele LLM sunt permise, componentele prioritare).

Fiecare recomandare are: alternativa respinsă și motivul. Fiecare cifră (efort, cost, timp) e marcată fie **MĂSURAT** (cu sursa), fie **ESTIMAT** (cu metoda și intervalul).

## Criterii de calitate pentru analiză (le folosesc la verificare)

- Nicio afirmație despre codul existent fără fișier / funcție citată.
- Niciun agent fără unelte, limite, schemă de ieșire și verificator definite.
- Granița cod determinist ↔ LLM este explicită pentru fiecare pas.
- Logurile, cerințele și testele pot fi încărcate independent, iar pentru fiecare e clar ce se întâmplă când lipsește, când e de proastă calitate și când contrazice datele.
- Orice issue e trasabil: cerință ↔ test ↔ log ↔ rezultat.
- Fiecare standard STD-01…STD-11 este garantat de arhitectură, nu doar de un prompt.
- Cerințele platformei respectă exact formatul cerut de challenge.
- Roadmap-ul începe cu ceva util în 2–3 săptămâni, nu cu „platforma completă”.

**Începe cu Etapa 1.** Nu propune încă arhitectura.

---

## Prompturi scurte de corecție

| Situație | Ce scrii |
|---|---|
| O afirmație fără sursă | Show me the file and function (or the measurement) behind this. If you did not read or measure it, say so. |
| Un agent prea „magic” | For agent X: list its exact tools, what it may not do, its JSON output schema and who verifies it. |
| LLM-ul face calcule | Move every computation in this step into deterministic code; the agent may only call it and interpret the result. |
| Cerință vagă | Rewrite REQ-XXX with one metric, one statistic, one threshold with unit, one window and one verification method. |
| Prea mult, prea abstract | Cut this section by 40%. Keep every decision, number and trade-off; remove everything else. |
| Roadmap nerealist | What is the smallest version of Phase 1 that delivers value in 2 weeks? What do we drop? |
| Verificare finală | Act as a strict senior test engineer at .lumen. Check the analysis against every standard STD-01…STD-11 and every quality criterion: covered / partial / missing, with the exact place. Give a prioritised fix list. |
