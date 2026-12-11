# Implementation progress – StampTrace platform

Plan: `ANALYSIS.md` §6. Branch: `claude/friendly-hypatia-wcfxa8`. Each phase ends with a verification block: what was run, the result, and the exit criterion checked.

| Phase | Status |
|---|---|
| 0a – Reliable reports and a CI gate | **done, verified** |
| 0b – The core as a tool layer | **done, verified** |
| 1 – One pipeline with agents | next (needs an LLM credential) |
| 2 – Issues at scale | pending |
| 3 – Fleet scale | pending |

---

## Phase 0b – The core as a tool layer

### Done

| Item | Change | Files |
|---|---|---|
| 2.3 consistency headless | The cloud ↔ depth check moved from the app (`src/state/calibration.ts`, browser worker only) to the core behind an abstract message getter; a streaming path reads the recording once and checks every stamp pair. The CLI and the worker run it by default; the app wrapper keeps its API | `src/core/consistency.ts`, `src/core/consistency-stream.ts`, `src/state/calibration.ts`, `src/worker/analysis.worker.ts`, `scripts/metrics-cli.ts` |
| REQ-CON-01 | New kind `consistency_max` (per-pair median relative depth error, share of pairs over the limit). Pairs with no comparable point (empty cloud) are excluded: the content checks own them. Derived 3 % (≈ 10 × the worst normal pair, 0.35 %), strict 2 % (ASSUMPTION: typical depth-sensor accuracy, to confirm with the component owner) | `requirements.ts`, `config/thresholds.yaml` |
| Check-kind catalogue | `CHECK_KIND_SCHEMAS`: 15 kinds, each parameter with type, unit, bound (upper / lower / flag), default or required, range, description. The thresholds file is rejected on a missing required parameter, a wrong type or a value out of range (before: a missing `max_ms` silently became 0) | `requirements.ts`, `npm run tool -- kinds` |
| Requirement lint | Thresholds: id format, verification, safety rationale, vague words, strict looser than derived, missing parameter, duplicate check. Free text: id, "shall", number with unit, vague words (EN + RO), compound obligations, matching check kind. Found one real problem: REQ-CONT-04's title said "sufficient" (rephrased) | `src/core/reqlint.ts`, `src/i18n/vague-ro.ts`, `npm run tool -- lint-thresholds / lint-text` |
| Violation clustering | One candidate per cause: causal group (FOV ∪ exact edges), persistent vs windowed kept apart, overlapping windows ± 1.5 × the slowest median period (≥ 100 ms). Per cluster: members, window, requirements, safety flag, heuristic `origin_hint`, and a `signature` (group, requirements, topics, persistence) for de-duplication across recordings | `src/core/cluster.ts`, `clusters-<profile>.json` |
| Reference resolver | `{{ev:artefact#/json-pointer[\|format]}}` resolved against the artefacts (RFC 6901); any digit outside a reference or an allowed identifier (REQ-…, C3, F7, Phase 0b, code spans that are not numbers) is rejected; each resolution recorded with the artefact `id` | `src/core/evidence-ref.ts`, `npm run tool -- resolve` |
| 2.5 impact + issue evidence | Worst "blind" moments and per-cluster distance walked, deep link in the app's format, reproduction steps, structured issue draft (no prose, no severity), headless SVG figure. The app's Safety view and bug editor now call the same core functions | `src/core/evidence.ts`, `src/core/figure.ts`, `impact.json`, `issue-drafts-<profile>.json`, `figures/`, `SafetyView.tsx`, `bugs.tsx` |
| Performance | Node uses `zlib.zstdDecompressSync` (falls back to fzstd; `STAMPTRACE_PURE_JS=1` forces it); the per-pixel loops use a reader that parses the encoding and builds the DataView once per image instead of per pixel | `scripts/node-source.ts`, `src/core/decode.ts`, `src/core/image.ts` (`pixelReader`), `content.ts`, `consistency.ts` |
| Benchmark | Stage timings (analyse, consistency, evaluate, cluster + drafts) as JSON lines | `scripts/bench.ts`, `npm run bench` |
| App bundle | The streaming path is in its own module, so the app's calibration chunk stays at 3.75 kB (it would have pulled the MCAP reader: 375 kB) | `consistency-stream.ts` |

### Effect (MEASURED)

GS-A (synthetic, 20 s, 10 injected faults):

| | After 0a | After 0b |
|---|---|---|
| Faults detected derived / strict | 8 / 9 | **9 / 10** (F3 now caught by REQ-CON-01 in both; F7 is strict only by design) |
| Derived: violations → candidate problems | 22 → (no clustering) | 23 → **9 clusters**, one per detected fault, none mixing two faults |
| Strict: violations → candidate problems | 47 → (none) | 48 → **13 clusters**; each fault in exactly one cluster, none mixing two faults. 3 clusters hold no injected fault (whole-recording content limits on `cam_front`, two FOV-sync spreads: strict-profile findings on normal data), and 2 fault clusters carry one such extra member each (a FOV-sync spread inside the F3 window, one strict member near F1) |

Throughput, full headless pipeline on one core (`npm run bench`, synthetic recordings; Stage 4 baseline M1 was ~1.2 MB/s and ~2100 msg/s for metrics only, without consistency or clustering):

| Recording | Size | Total | MB/s | msg/s | of which consistency |
|---|---|---|---|---|---|
| 20 s | 3.5 MB | 0.91 s | 3.8 | 6 625 | 0.34 s |
| 60 s | 10.5 MB | 2.71 s | 3.9 | 6 739 | 1.01 s |
| 180 s | 31.4 MB | 7.93 s | 4.0 | 6 915 | 2.79 s |
| 600 s | 104.7 MB | 25.6 s | 4.1 | 7 146 | 9.50 s |
| 60 s, fzstd (no native zstd) | 10.5 MB | 11.4 s | 0.9 | 1 601 | 6.83 s |

Linear in size; peak RSS 295 MB on the 600 s recording. CLI wall time on the 600 s recording: 70 s with native zstd only → 28.7 s with the pixel reader as well.

### Verification

| Check | Result |
|---|---|
| `tsc -p .` | 0 errors |
| `vitest run` | **188 passed**, 8 skipped (real recording) — was 147 |
| `playwright test` (e2e incl. axe in both themes) | **35 / 35 passed** |
| `npm run conformance` (official MCAP files, now through native zstd) | **416 / 416** |
| `npm run check:english`, `npm run build` | 0 findings; build OK |
| Byte identity of the optimisations | native zstd vs fzstd: identical `metrics.json` and reports on 60 s and 600 s; pixel reader: identical `metrics.json` on 600 s (reports differ only by the rephrased REQ-CONT-04 title); unit test: `pixelReader` = `pixelValue` for 7 encodings incl. big-endian and fractional coordinates; streaming consistency = random-access consistency (JSON-identical) |
| Reproducibility | two CLI runs: identical `id` for all 8 JSON artefacts, identical SVG figures |
| Exit criteria (`ANALYSIS.md` §6) | strict + consistency detect **10/10** GS-A faults — **met**; clustering turns GS-A into the expected clusters (9 derived, one per fault, no mixing; asserted in `golden-synthetic.test.ts`) — **met**; the resolver rejects every bare number in the 14-case test corpus (`tools.test.ts`) — **met**. Stop condition (consistency cannot be made headless) — not triggered |
| Self-review of the diff | found and fixed: a corrupt message would have aborted the streaming consistency pass (now skipped, as the content checks report it); the app chunk growth above; `--gate derived-safety` now also lists REQ-CON-01 |

### Known limits

- Numbers written as words ("eight percent") pass the resolver; the reviewer agent (A9) and the human gate remain the check for that.
- The worker computes consistency with the automatic roles; if a user overrides a role in the app, REQ-CON-01 evaluates only the FOVs whose cloud topic is still selected.
- `origin_hint` is a heuristic (earliest violating topic, input vs output); triage decides the category.
- Strict thresholds of REQ-CON-01 rest on an assumption (2 %), listed above.

---

## Phase 0a – Reliable reports and a CI gate

### Done

| Item | Change | Files |
|---|---|---|
| D1 | FAIL ⇔ violations enforced for every requirement. Per-message exceedances under a passing verdict are counted in the topic note, not listed; a per-topic FAIL without a located event gets a summary violation spanning the topic | `src/core/requirements.ts` (`enforceVerdictInvariant`) |
| D3 | `gap_factor` removed from the thresholds file and type (it was never read); the file comment states the one gap rule (1.5 × median) | `config/thresholds.yaml`, `requirements.ts` |
| D3/D4 | Thresholds validation: unknown top-level key, requirement key, selector, **kind**, or a **parameter that the kind does not read** → the file is rejected with every problem listed (CLI exit 2). Check-kind catalogue `CHECK_KINDS` (14 kinds with their parameters). Unknown kind at evaluation → error, no silent N/A | `requirements.ts` |
| D5 | README test counts corrected (147 unit / 35 e2e) and new CLI options documented | `README.md` |
| D6 | Topics without `std_msgs/Header` get role `unknown` (nothing links them to an input), not `output` | `src/core/causality.ts` |
| D7 | `latency` and `drop_max` use one edge per output and source frame grid: inputs with identical stamp sets (image + CameraInfo) are counted once, the image kept | `requirements.ts` (`primaryEdges`) |
| Versioned outputs | `metrics.json` = `lumen.metrics/v1`, reports = `lumen.report/v1`, each with `provenance` (tool, version, commit, dirty flag, thresholds SHA-256, runtime, core libraries) and a content `id` that excludes `generated_at` | `src/core/provenance.ts`, `scripts/metrics-cli.ts` |
| Evidence in reports | per requirement: kind, verification, parameters, per-topic measured / limit / unit / **margin** (abs and %), violation count | `requirements.ts` (`toReport`) |
| CI gate | `--junit` (JUnit XML, both profiles), `--gate derived | derived-safety | strict-safety | none` | `src/core/junit.ts`, `metrics-cli.ts`, `docs/ci/README.md` |
| CI workflow | typecheck, English check, unit + golden tests with JUnit, report on the synthetic recording, artefacts uploaded | `.github/workflows/stamptrace.yml` |
| GS-A answer key | per fault and profile: the exact requirements expected; roles; no violations on status topics; triage expectation for later phases | `eval/golden/synthetic-base/expected.json` |
| Tests | `golden-synthetic.test.ts` (answer key, invariant, no status noise, every derived violation attributed, one drop violation per output, file validation), `provenance.test.ts` (canonical JSON, id stability, JUnit) | `tests/unit/` |

### Effect on the synthetic recording (MEASURED, same attribution rule as `05_evaluation.md` §1)

| | Before | After |
|---|---|---|
| Derived violations | 42 | **22** |
| Derived violations explained by an injected fault | 22 (52 %) | **22 (100 %)**, incl. F5 now located as a whole-recording violation |
| Violations on `/component/status` (derived / strict) | 20 / 21 | **0 / 0** |
| REQ-DROP-01 violations for the burst drop F2 | 4 | **2** (one per output) |
| REQ-CLK-02 strict | PASS with 2 violations | PASS, 0 violations |
| Strict violations | 78 | 47 |
| Faults detected derived / strict | 8 / 9 of 10 | 8 / 9 of 10 (unchanged: F3 needs Phase 0b; F7 is caught by strict only) |

### Verification

| Check | Result |
|---|---|
| `tsc -p .` | 0 errors |
| `vitest run` | **147 passed**, 8 skipped (real-recording regression, no file) — was 130 |
| `playwright test` (e2e, incl. axe WCAG AA in both themes) | **35 / 35 passed** |
| Reproducibility: CLI run twice on the same recording | identical `id` for `metrics.json`, `report-derived.json`, `report-strict.json`; only `generated_at` differs |
| Gate | `--gate derived-safety` exits 1 on the synthetic recording, listing REQ-IN-01, OUT-02, DROP-01, CONT-04, CONT-06 |
| Self-review of the diff | checked that Foxglove-normalised and timestamped generic messages still get a header (`normalize.ts`), so D6 does not demote them; old thresholds files containing `gap_factor` are now rejected with an explicit message (intended) |
| Exit criterion (`ANALYSIS.md` §6): all tests + GS-A assertions pass; two reruns give identical artefacts | **met** |

### Not done in this phase

- Real-recording regression (R9): the challenge recording is not available in this environment. Command ready in `replay-tool/VERIFICATION.md` §5.
- The CI workflow has not run on GitHub yet (it runs on the next push if the repository allows workflows).
