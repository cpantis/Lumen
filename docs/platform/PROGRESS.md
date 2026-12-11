# Implementation progress – StampTrace platform

Plan: `ANALYSIS.md` §6. Branch: `claude/friendly-hypatia-wcfxa8`. Each phase ends with a verification block: what was run, the result, and the exit criterion checked.

| Phase | Status |
|---|---|
| 0a – Reliable reports and a CI gate | **done, verified** |
| 0b – The core as a tool layer | next |
| 1 – One pipeline with agents | pending (needs an LLM credential) |
| 2 – Issues at scale | pending |
| 3 – Fleet scale | pending |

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
