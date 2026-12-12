# StampTrace review (PROMPT_review.md)

Status: in progress. Tracks: A (UI) · B (core) · C (platform) · D (security) · E (docs).

| Track | Status |
|---|---|
| A – UI and experience | **done**: 4 findings (1 Major, 3 Minor), all fixed with regression tests |
| B – Core correctness | **done**: 3 findings (1 Major, 2 Minor), all fixed with regression tests; single-fault detection now pinned by a test |
| C – Platform and agents | next |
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

## Track B – Correctness of the deterministic core

**Method.** (1) Independent Python cross-check (`scripts/crosscheck.py`, official `mcap` reader + numpy, no StampTrace code) on the synthetic camera recording, the estimator recording and the 9 files of `fixtures/realworld`. (2) Each injectable fault generated alone (`gen-synthetic --faults Fk`, 10 faults; `gen-estimator --faults Ek`, 6 faults) plus both clean recordings, both profiles, with the invariants checked on every result. (3) Boundary recordings written with the MCAP writer and read through the full pipeline: empty output channel, empty input channel, a single output message, a recording shorter than the 1 s window, equal stamps, stamps going back, an `Inf` position, a two-part recording read in order and reversed. Implementations of the 14 check kinds read line by line for `> / >=` and empty-topic handling.

**Measured, no finding.**
- Cross-check: **0 MISMATCH** on synthetic (133 quantities), estimator (31), `ros2_lz4` / `ros2_zstd` / `ros2_unchunked` (83 each), `foxglove_json` (34), `foxglove_protobuf` (32), `ros1` (14), `misc_encodings` (22). Stamps the independent reader cannot decode (Protobuf, ROS 1, one CDR schema) are reported NOT CHECKED (15 quantities in total); `corrupt_chunk` and `truncated` are NOT CHECKED (the reference reader stops; StampTrace's partial reading has no independent check).
- Single faults, derived profile: clean → **0 clusters**; each of F1–F6, F8–F10 → **exactly 1 cluster, inside the fault window**; F7 (strict only by design) → 0. Estimator, both profiles: clean → 0; each of E1–E6 → exactly 1 cluster in its window.
- Strict profile on the clean camera recording: 8 clusters, all explained by the generator's normal behaviour against the strict limits (45 % NaN points vs 20 %; 4 % random drops vs 99 % FOV completeness; whole-recording content ratios) — the strict profile is the product target, not a no-noise profile. Not a finding.
- Invariants on every result above (34 profile runs of the single-fault recordings, 22 of the boundary recordings): FAIL ⇔ at least one violation ⇔ a failing per-topic verdict; every violation inside the recording; clusters partition the violations. 0 exceptions.
- Limits: `>` / `<` is used consistently, so a value exactly at the limit passes in every kind. Equal and backwards stamps fail REQ-…-CLK-01 and the latency check. Part order does not change any verdict or violation (identical signatures).

| Id | Sev. | Status | Finding | Evidence |
|---|---|---|---|---|
| RV-B-01 | Minor | CONFIRMED → fixed | The independent cross-check itself was unusable outside ROS 2 CDR: it crashed on 4 of 9 fixtures (`TypeError` on stamps it cannot decode, a schema without decoder) and reported **44 false MISMATCH** on `corrupt_chunk` because it decoded the damaged chunk without CRC validation (60 frames with log times 923 s off, where StampTrace correctly skips the chunk) | runs listed above, before the fix |
| RV-B-02 | **Major** | CONFIRMED → fixed | A component that published nothing passes. When the output channel is declared but has **no message**, no topic gets the output role, every output requirement is N/A ("no topic matches"), and every CLI gate exits 0 — also `strict-safety`; the analysis gave no warning | boundary recording `empty-output-channel`: 8 of 9 estimator requirements N/A, gate PASS |
| RV-B-03 | Minor | CONFIRMED → fixed | An output with a single message: `rate_min` gives FAIL (correct) with **measured = NaN** in the report (mean rate of one message) | boundary recording `single-output` |

**Fix pass.**

| Finding | Change | Regression test (fails without the fix, passes with it) |
|---|---|---|
| RV-B-01 | `crosscheck.py` reads with CRC validation, decodes Foxglove `timestamp`, and reports stamps it cannot decode and unreadable files as NOT CHECKED (exit 2), never as MISMATCH or a crash | the runs above (Python tool, not in the unit suite) |
| RV-B-02 | Analysis warning for every channel declared without a message (shown by the replay banner of RV-A-01 and printed by the CLI). Every CLI gate except `none` fails on a safety-critical requirement that selected no topic and prints it as unverified (`docs/ci/README.md`) | `tests/unit/review-core.test.ts` "RV-B-02 …" (2 tests) |
| RV-B-03 | Fewer than two messages: measured = count / recording duration, with a note | "RV-B-03 …" |
| — | Single-fault detection had no test (only all faults together); now pinned | "single-fault detection …" (2 tests, 17 recordings) |

**Note on RV-B-02.** The gate change is stricter: running the camera requirement set on a recording without depth and cloud (e.g. `foxglove_json`) now fails the gates with `REQ-CON-01` unverified. That is intended: a safety requirement nothing verified cannot pass a gate. The CI workflow uses `--gate none` and is unaffected. The agent platform does not yet turn an unverified safety requirement into a question for the developer; carried to track C.

**Verification after track B.** typecheck 0 errors · unit 228 passed, 8 skipped (+5) · e2e 41 / 41 · conformance 416 / 416 · check:english 0 · build OK · eval 27 / 27.
