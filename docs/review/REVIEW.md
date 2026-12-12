# StampTrace review (PROMPT_review.md)

Status: in progress. Tracks: A (UI) · B (core) · C (platform) · D (security) · E (docs).

| Track | Status |
|---|---|
| A – UI and experience | **done**: 4 findings (1 Major, 3 Minor), all fixed with regression tests |
| B – Core correctness | next |
| C – Platform and agents | pending |
| D – Security and data protection | pending |
| E – Documentation against the code | pending |

Independence: the code, the golden keys and this review were written by the same agent session. Compensation: adversarial inputs not used while building (new planted defects, new corrupt files, new injection texts), and every finding is reproduced by a command.

## Track A – User interface and experience

**Method.** Built app served with `vite preview`, driven with Playwright: the demo recording and 7 files of `fixtures/realworld` plus an empty file (open, replay); phone (iPhone 13 profile, light theme); desktop light theme in Romanian; 40 keyboard focus stops (name and visible focus measured); 200 % zoom (720×450 CSS px at scale 2); the version dashboard in both themes (screenshots in Phase 3).

**Measured, no finding.** No page error or console error on any file. Wrong type, empty, `.db3`: a specific error message with the remedy. Truncated, damaged-chunk, ROS 1, Protobuf, CBOR / MessagePack / FlatBuffer files: open in the replay view. No horizontal page overflow on phone or at 200 % zoom (scroll width = viewport width: 390 / 390 and 720 / 720). 40 of 40 focus stops have an accessible name and a visible focus indicator.

| Id | Sev. | Status | Finding | Evidence |
|---|---|---|---|---|
| RV-A-01 | Major | CONFIRMED → fixed | A recording with a damaged chunk or a truncated end opens in the replay view without any notice; the missing interval (0.00–3.61 s in `corrupt_chunk.mcap`) looks like "No message up to this moment". The warning existed only on the Inventory tab | screenshot `err-corrupt.png`; core warning "1 of 2 chunks are damaged and were skipped …" |
| RV-A-02 | Minor | CONFIRMED → fixed | Romanian UI shows English texts: the status badge ignores its own dictionary ("No data" instead of "Fără date"), "Live latency", the walked-distance sentence, "Layout preset" | screenshot `desktop-light-ro.png` |
| RV-A-03 | Minor | CONFIRMED → fixed | Before the first output message the latency readout reads "— ≈ — walked at 1.3 m/s" | same screenshot |
| RV-A-04 | Minor | CONFIRMED → fixed | The error screen adds "Truncated files are read sequentially …" after a specific diagnosis (empty file, `.db3`) that has nothing to do with truncation | screenshot `err-empty.png` |

**Fix pass.**

| Finding | Change | Regression test (failed on the old build: 3 of 3; passes now) |
|---|---|---|
| RV-A-01 | Integrity banner in the replay view (desktop and phone): data-loss warnings first, count of the others, "Details in Inventory", dismissible | `tests/e2e/review-ui.spec.ts` "RV-A-01 …" (+ a negative control: no banner on a complete recording) |
| RV-A-02 | Status badge reads the dictionary; latency strip and layout preset go through `tr()` with English entries | "RV-A-02/03 …" |
| RV-A-03 | No output yet at the cursor → "no output message up to the cursor" | "RV-A-02/03 …" |
| RV-A-04 | One hint that fits every error: "If the file should be a valid MCAP recording (ROS 2), run `npm run inspect -- file.mcap` for details." | "RV-A-04 …" |

**Not fixed (noted).** Other views still contain English literals that the Romanian UI does not translate (e.g. timeline legend, "Issues…", tooltips). The English UI is complete (`check:english` 0); the Romanian UI is partial. Not a correctness issue; left as a known limit.

**Verification after track A.** typecheck 0 errors · unit 223 passed, 8 skipped · e2e 41 / 41 (+4) · conformance 416 / 416 · check:english 0 · build OK · eval 27 / 27.
