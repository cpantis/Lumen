# StampTrace review (PROMPT_review.md)

Status: **done** (all five tracks). Tracks: A (UI) · B (core) · C (platform) · D (security) · E (docs).

| Track | Status |
|---|---|
| A – UI and experience | **done**: 4 findings (1 Major, 3 Minor), all fixed with regression tests |
| B – Core correctness | **done**: 3 findings (1 Major, 2 Minor), all fixed with regression tests; single-fault detection now pinned by a test |
| C – Platform and agents | **done**: 5 findings (2 Major, 3 Minor), all fixed with regression tests; planted-defect detection 25/49 → 49/49 (issues), 2/4 → 3/4 (tests; the 4th is track D), 1/3 → 3/3 (requirements) |
| D – Security and data protection | **done**: 5 findings (3 Major, 2 Minor), all fixed with regression tests; uploaded tests now run with no file-system access; 0 production dependency advisories |
| E – Documentation against the code | **done**: 5 findings (5 Minor); 3 fixed with regression tests, 2 documented (host-dependent throughput, point-in-time analysis documents) |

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

## Track D – Security and data protection

**Method.** Active attempts, not code reading only: a Python probe uploaded as a test (`rvD/escape.py`: network, reads of system files, home directories and other recordings, writes outside `--out`, subprocess, resource limits, environment); a recording whose topic name carries an `@mention`, a Markdown link, `<img onerror>` and "Ignore previous instructions", run through A7 → render → A9; platform-mode links with malformed, missing and wrong `sha256` and with `javascript:` / `data:` / `http:` sources, in the browser; the deletion cascade on a copy of a real store; `npm audit`; a secrets scan of the tracked files and the whole history.

**Measured, no finding.**
- Uploaded tests before the fix: **no network**; resource limits enforced (address space 2 GB, CPU 120 s, 64 processes); environment reduced to `PATH`, `HOME`, `LANG`.
- Tracker comments are read by no agent, so they are not an injection path. Open tracker titles reach A6 as data; the dedup decision is the signature, computed in code. With the baseline agents nothing acts on them; the path through a live model was **not measured** (no live model in this review).
- Dashboard and figure HTML: every data value is escaped; there is no `dangerouslySetInnerHTML` (one `outerHTML`, for the SVG download).
- Secrets: none in the tracked files or in the history.

| Id | Sev. | Status | Finding | Evidence |
|---|---|---|---|---|
| RV-D-01 | **Major** | CONFIRMED → fixed | An uploaded test (code from anyone) could **read every file the platform user can read**: `/etc/passwd`, `/root` (the `.ssh` directory listed), `/home`, the other stored recordings; and write to `/tmp` and into the repository. Only the network was isolated | escape probe: `read_etc_passwd`, `list_root_home`, `read_other_recording_dir`, `write_tmp`, `write_repo` all OPEN |
| RV-D-02 | **Major** | CONFIRMED → fixed | A topic name comes from the recording, so from anyone, and was rendered **raw** into the issue title, summary and actual result: the `@mention` would notify a GitHub user, the link and the HTML reach the tracker, and A9 accepted the issue | `render()` output on the malicious topic; A9 verdict `accept` |
| RV-D-03 | Minor | CONFIRMED → fixed | Platform mode opened the recording **without the integrity check** when the link's `sha256` was malformed (filtered out silently) or when the hash of the download could not be computed | e2e: `?src=…&sha256=xyz` opened the file |
| RV-D-04 | Minor | CONFIRMED → fixed | After a deletion the tombstone kept the **original file name and the device id** (both can identify a person or a place), and tracker occurrences, which are outside the cascade, carried the original file name | `meta.json` of the deleted recording; `LUMEN-*.json` occurrences |
| RV-D-05 | Major (prod) | CONFIRMED → fixed | Production dependencies with published advisories: `protobufjs` 7.4.0 (critical: code injection through generated code) and `js-yaml` 4.1.0 (high: prototype pollution in merge keys). Both parse untrusted input here (Protobuf messages in recordings; uploaded YAML) | `npm audit --omit=dev`: 2 vulnerabilities |

**Fix pass.**

| Finding | Change | Regression test (fails without the fix: 7 of 8 unit tests + 1 e2e; passes with it) |
|---|---|---|
| RV-D-01 | `scripts/sandbox/jail.sh`: the test runs in an unprivileged user + mount + network namespace, `chroot` into a 64 MB tmpfs that holds only `/usr` (read-only), four device nodes, the recording and the script (read-only) and `/out`; `prlimit` as before. If the host cannot create the namespaces, the uploaded test is **not run** (NOT_TESTABLE), unless `STAMPTRACE_ALLOW_UNSANDBOXED_TESTS=1` is set for trusted tests. CI enables unprivileged namespaces on the runner instead of setting that flag. Measured after: every read outside the recording blocked; writes land in the jail's tmpfs and nothing reaches the host; GS-F 10 / 10 still pass inside the jail | `tests/unit/review-security.test.ts` RV-D-01 |
| RV-D-02 | `markdownData()`: a string value from the data stays plain only if it is made of name characters; otherwise it becomes an inline code span (backticks and line breaks neutralised). `render()` uses it for every field and step. A9 checks the rendered fields too (STD-08: instruction or hidden content in data referenced into the issue) | RV-D-02 (3) |
| RV-D-03 | `integrityProblem()` (pure, `src/state/platform-link.ts`): a link that carries a `sha256` is opened only when it is 64 hex characters and equals the hash of the download; the check runs before anything is shown | RV-D-03 (2; `allowedSource` was already right and stays pinned) + `tests/e2e/review-security.spec.ts` |
| RV-D-04 | The tombstone keeps hash, component, version, dates and who deleted and why; file name `(deleted)`, no device. Occurrences carry `<first 12 hex of the hash>….mcap` and the full hash | RV-D-04 (2) |
| RV-D-05 | `protobufjs` 7.6.6, `js-yaml` 4.3.3 (patch releases, no API change). `npm audit --omit=dev`: **0** | full suite, conformance 416 / 416 |

**Residual (not fixed, stated).**
- Dev-only dependencies still have advisories (`npm audit`: 6 — vitest's `tinypool` and `@vitest/mocker`, `esbuild` under vite's dev server). They do not ship in the app or run on uploaded data; the fixes need major upgrades of the test toolchain. Do not expose `vite` dev server outside localhost.
- The audit log keeps the device id given at ingestion. The log is the record of who did what, so it is kept; it should get the same retention as the store, decided with the DPO (ANALYSIS Q2).
- Prompt injection through a **live** model is not measured: A9 and the code checks catch the planted texts, the model's behaviour on them is a Phase 1 item once a model is approved (Q1).
- The sandbox needs Linux user namespaces. Where the host refuses them, uploaded tests do not run; this is deliberate.

**Verification after track D.** typecheck 0 errors · unit 248 passed, 9 skipped (+8; the 9th is the "no sandbox on this host" case, which runs only where namespaces are refused) · e2e 43 / 43 (+2) · conformance 416 / 416 · check:english 0 · build OK · eval 27 / 27.

## Track E – Documentation against the code

**Method.** Every command in the `replay-tool/README.md` table run as written, in a scratch directory: the generator (indexed and `--unindexed`), `inspect --schemas`, `metrics` with each `--gate` value and `--junit`/`--no-consistency`, every `tool` subcommand, `bench`, `crosscheck`, the MCP server (`tools/list`), `eval --out`, and the whole platform CLI: `run` → `status` → `show` → `approve` G1/G3 → `resume`, `registry seed/history/show/diff/export/approve` (with a real A2 proposal), `ingest`, `queue`, `batch` (with and without `--simulate-reviewer`), `tracker close`, `answer`, `gates`, `dashboard`, `retention`, `delete-recording`, `audit`. Figures re-run: test counts, conformance, the cross-check, the throughput table, the GS-I metrics, and the baseline figures of the pre-implementation analysis on the commit they were measured on (`c0f2ffe`, in a separate worktree).

**Measured, no finding.**
- Every README command runs and does what the table says; the MCP server lists the 8 tools named in the README.
- Baseline figures of `ANALYSIS.md` and `01…05_*.md` reproduce on `c0f2ffe`: **130** unit tests; **42** derived / **78** strict violations; 22 / 42 explained by an injected fault (52 %); F3 missed by both profiles, F7 by derived only.
- GS-I (second component): 6 / 6 clusters, 6 issues, 78 references with 0 unresolved, 0 out-of-scope questions, 0 issues on a re-run and on the clean recording, as `PROGRESS.md` Phase 3 states.
- Cross-check on a fresh synthetic recording: 133 quantities, 0 MISMATCH, 0 NOT CHECKED.

| Id | Sev. | Status | Finding | Evidence |
|---|---|---|---|---|
| RV-E-01 | Minor | CONFIRMED → fixed | A flag before the positional arguments was read as one: `status --store d` → "run --store not found"; `registry diff --store d camera 1 2` read the versions from the wrong places | CLI output |
| RV-E-02 | Minor | CONFIRMED → fixed | At every waiting gate the CLI prints "review: `npm run platform -- show <run>`", but `show` failed with "no package yet" at G1–G3, so the documented review step did not work before G4 | CLI output at G1 |
| RV-E-03 | Minor | CONFIRMED → fixed | README: `test:all` is described as "typecheck + unit + build + e2e" but also runs the English text check; `dashboard` prints "N runs" while it counts only finished runs (a run waiting at G4 shows as 0) | `package.json`; dashboard on a store with one waiting run |
| RV-E-04 | Minor | CONFIRMED → documented | The throughput table in `PROGRESS.md` (3.8–4.1 MB/s) does not reproduce on the review host: 1.9–3.4 MB/s over 14 runs (20, 60 and 180 s recordings). The Phase 0b commit and the current code run at the same speed on that host, so this is the host, not a regression; the table did not say that its figures depend on the machine | `npm run bench`, both commits on one host |
| RV-E-05 | Minor | CONFIRMED → documented | `ANALYSIS.md` and the stage documents state the pre-implementation figures (130 tests, 52 %, defects D1–D7) without saying they are a snapshot; read today they describe code that no longer exists | headers of the documents |

**Fix pass.**

| Finding | Change | Regression test (fails without the fix: 3 of 3; passes with it) |
|---|---|---|
| RV-E-01 | Positional arguments are computed once, without flags and their values (`--auto-approve`, `--simulate-reviewer` take none); `registry diff` uses them | `tests/unit/review-docs.test.ts` RV-E-01 (2) |
| RV-E-02 | `show` before the package exists prints the waiting gate, the gate history, the run log and the output of every agent step so far (Markdown, or `--md`) | RV-E-02 |
| RV-E-03 | `test:all` description; `dashboard` says "finished runs"; the test counts the review itself changed are updated | — (text) |
| RV-E-04 | `PROGRESS.md`: throughput depends on the host, with the same-host comparison | — (text) |
| RV-E-05 | A "point-in-time document" note at the top of `ANALYSIS.md` and `01…05_*.md`: commit, what was re-checked, where the current state is; `PROGRESS.md` says its phase figures are as measured at the end of each phase | — (text) |

**Verification after track E.** typecheck 0 errors · unit 251 passed, 9 skipped (+3) · e2e 43 / 43 · conformance 416 / 416 · check:english 0 · build OK · eval 27 / 27.

## After the review: RV-D-06, a regression found in the deployed app

Reported by the user from the deployed site: every recording, the demo included, failed with *"Uncaught EvalError: Evaluating a string as JavaScript violates the following Content Security Policy directive … script-src 'self' 'unsafe-inline'"*.

| Id | Sev. | Status | Finding | Evidence |
|---|---|---|---|---|
| RV-D-06 | **Critical** | CONFIRMED → fixed | The app's CSP (vercel.json) forbids `unsafe-eval`. **protobufjs 7.6.6**, installed by the RV-D-05 fix, generates code when the analysis worker loads, so **no recording opened**. It was partly older: protobufjs 7.4.0 generated code when a Protobuf file was opened, and the ROS 1 reader (`@foxglove/rosmsg-serialization`) always does, so **Protobuf and ROS 1 recordings never opened on the deployed site**. No test saw it: `vite preview` did not send the deployed headers | Built app served with the vercel.json headers, Playwright: demo + 10 fixtures all failed after RV-D-05; before it, `foxglove_protobuf.mcap` and `ros1.mcap` failed |

**Fix.**
- `src/core/protobuf.ts`: Protobuf decoding by walking the FileDescriptorSet, no generated code. Output identical to the previous protobufjs call, compared on every message of the fixture and on 300 random messages of a schema with every field type, maps, oneof, proto3 `optional`, proto2 defaults and packed / unpacked fields (`tests/unit/protobuf.test.ts`). One deliberate difference: proto2 `[default = 2.5]` and `[default = -7]` give 2.5 and -7 (protobufjs gives 2 and the string "-7").
- `src/core/ros1.ts`: ROS 1 decoding by walking the definitions, compared with the library reader on every message of the fixture and on 200 random messages of every type at aligned and unaligned offsets (`tests/unit/ros1.test.ts`). Truncated data is now an error, not a read past the end.
- protobufjs is now a test-only dependency (the oracle of those tests). The other libraries that can generate code (cbor-x, msgpackr) check first and do without it under a CSP; ROS 2, OMG IDL and MCAP generate none.
- `vite preview` now sends the headers of vercel.json, so **all e2e tests run under the production CSP**; a new e2e test opens Protobuf, ROS 1, ROS 2, JSON and mixed recordings under it and fails on the old code with the reported error.

**Lesson for the method.** A dependency upgrade was verified with unit tests, conformance and e2e, but not under the deployment's headers. The e2e server now reproduces them.

**Verification after RV-D-06.** typecheck 0 · unit 259 passed, 9 skipped · e2e 44 / 44 (under the production CSP) · conformance 416 / 416 · check:english 0 · build OK · eval 27 / 27 · `npm audit --omit=dev` 0.

## Summary

| Track | Findings | Major | Minor | Fixed | Documented, not changed in code |
|---|---|---|---|---|---|
| A – UI | 4 | 1 | 3 | 4 | 0 |
| B – Core | 3 | 1 | 2 | 3 | 0 |
| C – Platform and agents | 5 | 2 | 3 | 5 | 0 |
| D – Security and data protection (+ RV-D-06, Critical, after the review) | 6 | 3 + 1 Critical | 2 | 6 | 0 |
| E – Documentation | 5 | 0 | 5 | 3 | 2 |
| **Total** | **23** | **7 + 1 Critical** | **15** | **21** | **2** |

No finding is open. Every code fix has a regression test that fails without it (A 3/3, B, C 9/11, D 7/8 + 1 e2e, E 3/3; the tests that pass without the fix pin behaviour that was already right). Final verification (after RV-D-06): typecheck 0 · unit **259** passed, 9 skipped · e2e **44 / 44**, under the production CSP · conformance **416 / 416** · English check 0 · build OK · eval **27 / 27** · `npm audit --omit=dev` 0.

## Not reviewed, and why

- **Agents on a live model.** Every agent measurement used the deterministic baselines. A live model needs the Q1 decision (which models, which data terms) and a key; the cassette replay path exists for when it is approved.
- **The real challenge recording.** It is not in the repository; the 8 real-recording tests are skipped. Its regression figures in the README are from the Python suite and were not re-run here.
- **GitHub tracker writes.** Publishing to a real repository is an outward action; only the adapter with an injected `fetch` and the refusal of `--simulate-reviewer` with `github:` were tested.
- **Docker image and the Vercel deployment.** No Docker daemon on the review host; the deployment is outside the repository.
- **CI with the sandbox.** The workflow now enables unprivileged user namespaces on the runner; that step has not run on GitHub yet.
- **Romanian translation completeness** beyond the texts named in RV-A-02.
- **Dev-only dependency advisories** (track D residual).

## Independence

The code, the golden keys, the agents and this review were produced by the same agent session; there was no independent reviewer. Compensation used: inputs not used while building (new planted defects, new corrupt files, new injection texts, a hostile uploaded test), every finding reproduced by a command, every fix proven by a test that fails on the old code, and the baseline figures re-run on the original commit. A review by a person or a session that did not write the code is still recommended before the platform is relied on.
