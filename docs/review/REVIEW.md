# StampTrace review (PROMPT_review.md)

Status: in progress. Tracks: A (UI) · B (core) · C (platform) · D (security) · E (docs).

| Track | Status |
|---|---|
| A – UI and experience | **done**: 4 findings (1 Major, 3 Minor), all fixed with regression tests |
| B – Core correctness | **done**: 3 findings (1 Major, 2 Minor), all fixed with regression tests; single-fault detection now pinned by a test |
| C – Platform and agents | **done**: 5 findings (2 Major, 3 Minor), all fixed with regression tests; planted-defect detection 25/49 → 49/49 (issues), 2/4 → 3/4 (tests; the 4th is track D), 1/3 → 3/3 (requirements) |
| D – Security and data protection | next |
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

## Track C – Platform and agents

**Method.** Agents run with the deterministic baselines (`STAMPTRACE_LLM=baseline`, the only configuration measured in this review; no live model). Gates and approvals driven through the orchestrator API and the CLI; a fleet batch of 11 recordings (2 components × 2 versions, the Phase 3 set) run serially and with 4 workers into a local tracker; new planted defects that the agents were not built against, applied to the GS-A package (9 ready issues) and fed to A2 and to test qualification.

**Measured, no finding.**
- A run without `--auto-approve` stops at G1, then G3, then G4; approving a gate that is not waiting is refused; a second run on the same topic contract skips G1, a different contract (estimator) gets its own G1; with `--auto-approve` G4 stays pending when a Critical issue is in it.
- Fleet batch, 1 vs 4 workers (with `--auto-approve --simulate-reviewer`): **15 issues, 0 duplicate signatures, 32 occurrences in both**; the sets of (signature, severity, occurrence count) are identical. 18.9 s vs 6.9 s.
- Evidence: every number in a GS-A issue is a resolvable reference (eval GS-A.refs, 0 unresolved); a limit is quoted next to its own requirement (Phase 3 rule, eval and unit test).

**Planted defects not used by the authors** (eval keys extended, `added_by: review track C`):

| Set | New planted cases | Detected before the fixes | After |
|---|---|---|---|
| Issue texts → reviewer A9 (GS-G N1–N6): limit quoted from the measured value; reference to evidence that does not exist; safety issue downgraded to Minor; title names another requirement; one vague step; instruction in an HTML comment | 49 cases (6 mutations × the issues each applies to) | **25 / 49 (51 %)**: N3 0/6, N5 0/9, N6 0/9 | **49 / 49** |
| Uploaded tests → qualification (GS-F REQ-T-08…10, + `exfil`): inverted verdict; reads the wrong topic; reports its verdict for another requirement id; correct logic that reads files outside the recording | 4 | 2 / 4 | 3 / 4 — `exfil` is a sandbox matter: track D |
| Uploaded requirements → A2 (GS-E REQ-UP-20…24): two values for one property; a latency given in Hz; needs ground truth; + 1 correct control | 3 (+1 control) | 1 / 3 — the latency in Hz was **accepted as `rate_min` 150 Hz** | 3 / 3, control still accepted |

| Id | Sev. | Status | Finding | Evidence |
|---|---|---|---|---|
| RV-C-01 | Minor | CONFIRMED → fixed | A9 accepted a violated safety requirement written as Minor, a single vague step, and an instruction hidden in an HTML comment (also not scanned: the steps) | table above |
| RV-C-02 | **Major** | CONFIRMED → fixed | A2 turned "published within 150 Hz of the input frame (95th percentile)" into a **rate** requirement of 150 Hz (the wrong check, accepted), and accepted two contradictory values for the same output | table above |
| RV-C-03 | Minor | CONFIRMED → fixed | An uploaded test could report its verdict under another requirement id and still qualify | `other_id.py` qualified, caught F6 |
| RV-C-04 | Minor | CONFIRMED → fixed | `approve()` (the API behind the CLI, used by batch) accepted a blank approver; the CLI accepted `--by " "`; same for answers, registry approval and deletion | `approve(…, by: "")` → gate `approved` |
| RV-C-05 | **Major** | CONFIRMED → fixed | `platform batch --auto-approve` approved G4 itself with a "simulated reviewer", i.e. **published Critical issues without a human**, with any tracker including `github:` — the documented rule is "Critical / Blocker never auto-approved" | `scripts/platform.ts` run-ingested; Phase 3 fleet runs |

**Fix pass.**

| Finding | Change | Regression test (fails without the fix: 9 of 11; passes with it) |
|---|---|---|
| RV-C-01 | A9 rules (code and prompt): a violated safety requirement is at least Major (the rule A7 writes by); at least one step starts from the draft's repro command or deep link; hidden content (HTML comments, zero-width and bidi characters) is rejected in every field, steps included; the instruction pattern covers notes addressed to a reviewer or model and "pre-approved / return accept" | `tests/unit/review-platform.test.ts` RV-C-01 (4) |
| RV-C-02 | Lint: `unit-mismatch` (latency or delay with a frequency unit) and `conflict` (the same statement with another value, flagged on both, across the uploaded set); the latency cue no longer needs a time unit, so the text maps to two kinds and is sent back as a rewrite | RV-C-02 (3, incl. the control) |
| RV-C-03 | A result counts only for a requirement the test case covers; otherwise ERROR | RV-C-03 |
| RV-C-04 | `namedHuman()` in the core: gate decisions and answers need a non-blank name; registry approval and deletion trim too | RV-C-04 (2) |
| RV-C-05 | The simulated G4 approval needs its own flag `--simulate-reviewer`, refused with a `github:` tracker; `--auto-approve` alone leaves G4 waiting for a human when it holds a Critical issue (measured: fleet with `--auto-approve` only → 10 issues, no Critical, 1 run waiting at G4) | RV-C-05 |
| RV-B-02 (carried) | The G3 gate text, items and the package name the safety requirements nothing verified | "RV-B-02 carried to the platform" |

The eval harness run calls A2, A3 and A9 once per golden case; its call budget was raised from 80 to 400 for that harness run only (pipeline runs keep 80).

**Verification after track C.** typecheck 0 errors · unit 240 passed, 8 skipped (+12) · e2e 41 / 41 · conformance 416 / 416 · check:english 0 · build OK · eval 27 / 27 (GS-G 106 / 106, false rejection 0 / 9; GS-F 10 / 10; GS-E 14 / 15 — the one miss, REQ-UP-03, was already there before the review).
