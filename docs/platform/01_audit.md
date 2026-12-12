# Stage 1 – Audit of StampTrace (facts, not opinions)

> **Point-in-time document.** Written before the implementation, on commit `c0f2ffe`; every figure here was measured on that code (re-checked in review track E: 130 unit tests; 42 derived / 78 strict violations, 22 / 42 explained). Defects listed here are fixed. Current state: `PROGRESS.md` (phases 0a–3) and `../review/REVIEW.md`.

Input to the analysis *StampTrace → multi-agent test platform for .lumen* (`PROMPT_platform_analysis.md`).

| | |
|---|---|
| Repository state audited | `cpantis/lumen` @ `a2add17`, folder `replay-tool/` |
| Read | `README.md`, `IMPLEMENTATION.md`, `VERIFICATION.md`, `config/thresholds.yaml`, `src/core/*` (27 files, entry points and requirement / issue / metrics modules in full), `scripts/metrics-cli.ts`, `scripts/inspect.ts`, `scripts/node-source.ts`, `src/state/{store,trace,features}.ts`, `src/views/bugs.tsx` |
| Run in this audit | `npm ci`; `tsc -p .` → 0 errors; `vitest run` → **130 passed, 8 skipped** (challenge regression, no recording) in 12.6 s; `gen-synthetic.ts` → 3.46 MB, 6 049 messages, 20 s; `metrics-cli.ts` on it → **3.75 s wall time**, exit code 1, 3 files written |
| Not run | Playwright e2e (35 `test(` calls in 11 files, counted, not executed); `crosscheck.py`; anything on the real challenge recording (not in the repository) |

Notation: **[M]** measured in this audit, **[C]** read in code (file cited), **[D]** stated in documentation only.

---

## 1. Coverage of the standards STD-01…STD-11

| ID | Standard | What StampTrace does today | Where | How it is tested | Gap for the platform |
|---|---|---|---|---|---|
| STD-01 | Every claim measured | All numbers come from one deterministic library used by app and CLI; no message sampling | `src/core/analyze.ts` (header), `metrics.ts`, `parity.ts` [C] | 130 unit tests [M]; independent re-implementation `crosscheck.py`: 139/139 and 133/133 [D] | No mechanism ties a *sentence* to a number. Free-text fields (bug `severityWhy`, `actual`, notes) accept any text [C: `src/state/store.ts:52`] |
| STD-02 | Assumptions explicit | Assumption register in the UI; `assumptions:` block in YAML (walking speed 1.4 m/s, step 0.7 m) | `config/thresholds.yaml:25` [C]; README §2.7 [D] | not found in unit tests | Register lives in browser state; not in `metrics.json` / `report-*.json` [M: report keys = tool, file, sha256, profile, generated_at, results, failures] |
| STD-03 | Understand the recording (2.1) | Inventory, rates on log and stamp clocks, gaps, clock anomalies, I/O role with reason, FOV groups, motion | `analyze.ts`, `inventory.ts`, `causality.ts`, `infer.ts` [C]; `npm run inspect` [C] | `recording`, `generality`, `compat`, `multipart`, `slow-output` tests [M passed] | Good base. Role inference has a documented failure mode (CameraDepth may be classified as output) [D: VERIFICATION §5] → needs human/agent confirmation step |
| STD-04 | Requirements: unique, unambiguous, testable, criterion + method | 15 requirements, ID, title, `kind`, selector, safety flag, verification text, rationale, two threshold profiles | `config/thresholds.yaml` [C] | evaluated on synthetic recording [M] | Schema has no explicit metric / statistic / unit / window fields (free `params` dict), no status, version, owner, approval, source, component version [C: `requirements.ts:24`]. Unknown `kind` → silent **N/A**, not an error [C: `requirements.ts:316`] |
| STD-05 | Consistency + estimation with confidence (2.3) | Projection, Nelder–Mead calibration estimate, sensitivity per parameter | primitives in `src/core/projection.ts` [C] | `cloud ↔ depth consistency flags exactly the injected +0.8 m offset frames` [M passed] | Orchestration is only in `src/views/ConsistencyView.tsx` [C]; **not reachable from the CLI** → an agent cannot run 2.3 headless |
| STD-06 | PASS/FAIL per requirement with evidence, content checks, where and by how much, two profiles | `evaluate()` → verdict, per-topic measured vs limit, violations with time, measured, limit, unit, message; derived + strict | `requirements.ts:331`, `toReport()` [C]; CLI writes `report-derived.json`, `report-strict.json` [M] | `faults.test.ts`, `core.test.ts` [M passed] | See defects D1, D2 below. CLI exit code reflects only the derived profile [C: `metrics-cli.ts`] |
| STD-07 | User impact (2.5) | Step-based speed from IMU, latency/gap → cm walked, safety-only view | `src/core/motion.ts` [C]; Safety view [D] | not found in unit tests | Distance translation lives in the UI; reports carry only a boolean `safety` [M]. Safety view is behind a feature flag, off by default [C: `features.ts:21`] |
| STD-08 | Issue reports (2.6) | Bug form: title, severity (+ why), requirement, interval, topics, measured, expected, actual, steps (auto: deep-link + CLI command), images; ZIP export | `src/state/store.ts:52`, `src/views/bugs.tsx` [C] | `issues.test.ts` covers **marker import**, not bug content [C] | UI-only, stored in the browser, hidden by default (`issues: false`). No dedup, no tracker integration, no machine-readable bug schema outside the UI |
| STD-09 | Questions for the developer (2.7) | Time-anchored notes with tag and priority, ordered export | README §2.7 [D] | not verified | UI-only; no "what changes depending on the answer" field |
| STD-10 | Reproducible, one command | Deterministic core, SHA-256 of input, same code in app and CLI; `npm run test:all` | `sha256.ts`, `metrics-cli.ts` [C] | SHA-256 unit test [D] | CLI reports carry `generated_at` (not byte-identical) and **no commit and no thresholds hash** [M]; the app's exports do carry both [C: `src/state/trace.ts:44`]. Synthetic recording is not committed but regenerated → generator version must be pinned |
| STD-11 | Documented code | Module doc comments in every core file read; README, IMPLEMENTATION, VERIFICATION | [C] | `check:english` script [C] | README test counts are stale (see §5) |

**Summary.** STD-01, 03, 06 and 10 are well covered by deterministic, headless code. STD-05, 07, 08 and 09 exist but only as **UI workflows** (and three of the relevant views are hidden by default). STD-02 and STD-04 need a richer data model before agents can rely on them.

---

## 2. What an agent can already call without a UI

| Capability | Callable today | Form | Output |
|---|---|---|---|
| Open / merge MCAP (indexed, un-indexed, multi-part, salvage) | yes | `openRecording`, `combineParts`, `analyzeRecording(sources, opts)` with `nodeSource(path)` | `Analysis` (typed arrays in memory) |
| Inventory + causality + FOV + motion | yes | `npm run inspect -- f.mcap [--schemas]` | **text only**, no JSON |
| Metrics (rates, gaps, content, edges, e2e/processing latency, stall) | yes | `npm run metrics -- f.mcap --out d/` | `metrics.json` (schema in `metrics.ts:13`, no version field) |
| Requirement evaluation, two profiles | yes | same CLI, `--thresholds` | `report-derived.json`, `report-strict.json`; exit 1 if derived fails |
| External requirement YAML (Python-suite shape) | yes, informational | `--requirements file.yaml` | `requirements-vs-stamptrace.json`: threshold vs measured, **no PASS/FAIL** [C: `pyreq.ts` header] |
| Cross-check two metrics files | function only | `crossCheck(mine, other)` in `metrics.ts` | rows with diff / ok |
| Verification export | yes | `npm run verify:export` | `verification.json` with rule definitions |
| Compare two reports | function only | `compareReports()` | per-requirement verdict diff |
| Propose derived thresholds from data | function only | `regenerateDerived()` | new `ThresholdsConfig` |
| Consistency 2.3 | **no** (primitives yes: `projectPoints`, `consistency`, `estimateCalibration`, `sensitivity`) | — | — |
| User impact 2.5 | **no** (`estimateMotion` yes) | — | — |
| Bug / issue creation | **no** | — | — |
| Image decoding, panels, video export | browser-bound | — | — |

DOM coupling inside `src/core/`: one download helper in `inventory.ts:124` uses `document`. Everything else checked is pure TypeScript.

---

## 3. The three inputs today: logs, requirements, tests

| Input | Can be loaded today | How | What happens | Missing for the platform |
|---|---|---|---|---|
| **Logs** | yes | drag & drop / file picker (app), path arguments (CLI); several files = one recording | MCAP ROS 2/ROS 1/protobuf/JSON/CBOR/msgpack/omgidl decoded; 416/416 conformance files [D]; non-MCAP → clear error [D] | No notion of *which component / firmware version* a log belongs to; no batch / queue; nothing stores results across logs |
| **Requirements (StampTrace YAML)** | yes | app import/edit, CLI `--thresholds` | Evaluated to PASS/FAIL/N/A | Only 14 built-in `kind`s (closed `switch`; 15 requirements use them, IN-01 and OUT-01 share `rate_min`); a new metric needs code. Typos in `kind` → N/A instead of an error. No quality check of the requirement text. `gap_factor` in the YAML is ignored (D3) |
| **Requirements (other formats)** | partly | Python-suite YAML via `--requirements` | Shown as threshold vs measured, never PASS/FAIL; unknown metrics "not computed here" | No import from `.docx`/PDF/Jira/CSV/free text; no normalisation to one schema |
| **Test reports** | yes | app: import report JSON / `metrics.json` | Failures become timeline markers; metrics cross-checked within 1 % | — |
| **Tests (executable)** | **no** | — | — | No plugin / sandbox interface to run a Python or TS test against a log; no `TestCase` entity; no requirement ↔ test link; no "does this test catch an injected fault" gate |
| **Issues** | markers only | JSON (`public/lumen-issues.json` shape) | Shown on the timeline with a jump button | No issue entity outside the browser; no dedup; no tracker sync |

---

## 4. Technical debt and scaling risks

| # | Item | Evidence | Why it matters for agents / scale |
|---|---|---|---|
| R1 | Output files have **no schema version** | `MetricsFile`, `TestReport` interfaces have no `version` [C] | Agents and downstream tools need stable, versioned contracts |
| R2 | Requirement model is a closed enum of 14 `kind`s | `switch (def.kind)` in `requirements.ts:131–318` [C] | Uploaded requirements for other components will mostly be "N/A"; extending needs code changes |
| R3 | 2.3, 2.5, 2.6, 2.7 orchestration is in React views | `ConsistencyView.tsx`, Safety view, `bugs.tsx`, store [C] | Agents cannot run them; logic must move to `src/core` + CLI |
| R4 | Whole analysis is in-process, in memory, single pass | `analyzeRecording` builds typed arrays per message [C] | Measured: 3.46 MB / 20 s → 3.75 s [M]. Behaviour on multi-GB, long recordings is **not measured here**; must be benchmarked before sizing workers |
| R5 | Persistence is per browser (`localStorage`) | `src/state/actions.ts`, `features.ts` [C] | No shared history, no trend across logs or versions |
| R6 | Provenance incomplete in CLI outputs | report keys [M] vs `trace.ts` in app [C] | STD-10 for automated runs requires commit + thresholds hash + generator version in every artefact |
| R7 | Feature-flagged views | `DEFAULT_FEATURES = { requirements:false, safety:false, issues:false }` [C] | The parts closest to the platform's purpose are the least exercised by users |
| R8 | Causality only via identical `header.stamp` | README limitations [D], `causality.ts` [C] | Components that do not copy the input stamp cannot be linked automatically → requires a declared I/O contract per component |
| R9 | Real-recording regression never run | `VERIFICATION.md` §5 [D]; 8 skipped tests [M] | The platform's golden set must start by closing this |

---

## 5. Defects and inconsistencies found during the audit

| # | Finding | Evidence | Proposed classification |
|---|---|---|---|
| D1 | `REQ-CLK-02` reports **PASS with violations**: the verdict uses p95 ≤ limit, the violation list uses per-message delay > 2 × limit | strict profile on synthetic: `PASS … 5/5 PASS, 2 violations` [M]; `requirements.ts:282–290` [C] | Report semantics bug: an agent reading `failures` would open an issue for a passing requirement |
| D2 | One injected defect fires several requirements: the +250 ms latency spike on `cam_front` also produces 6 `REQ-CLK-01` violations (stamp goes back 200 ms on `/cam_front/depth`, `/cam_front/points`) | derived report [M]; synthetic defect table maps it only to REQ-LAT-01 [D: README] | Correct behaviour of the checks, but proves the need for **root-cause grouping / dedup** before issues are opened; README table is incomplete |
| D3 | `gap_factor: 2` in `thresholds.yaml` is **ignored**; code uses `GAP_FACTOR = 1.5` | `config/thresholds.yaml:19` vs `stats.ts:121` and `void gapFactor` in `requirements.ts` [C] | Config that looks effective but is not: violates STD-02/STD-10 |
| D4 | Unknown requirement `kind` returns N/A with a summary, not an error | `requirements.ts:316` [C] | With uploaded requirements, a typo silently removes a check |
| D5 | README test counts stale: "49 unit / 16 e2e" | README table [D] vs 130 unit [M] and 35 e2e calls [counted] | Documentation drift (STD-11) |

| D6 | `/component/status` (1 Hz status topic) is inferred as an **output** and fails REQ-OUT-01 and REQ-OUT-02 | added in Stage 5: 20 of 42 derived violations on the synthetic recording (`05_evaluation.md` §1.2) [M] | Role inference / selector issue; half of the derived report is noise from one topic |
| D7 | REQ-DROP-01 counts the same skipped frame once per input sharing its stamp (`image_raw` and `camera_info`) | added in Stage 5: burst drop F2 → 4 violations for 1 defect [M] | Duplicate evidence; dedup in the check or in clustering |

D1, D3 and D4 are small and fixable independently of the platform work; D6 and D7 were found when the injected faults were mapped to violations in Stage 5.

---

## 6. Claims I could not verify in this audit

1. 416/416 MCAP conformance (`npm run conformance` not run; fixtures present).
2. Cross-check 139/139 and 133/133 (`crosscheck.py` not run).
3. 8/8 deliberate mutations caught.
4. WCAG 2.2 AA / axe-core with no serious violations (e2e not run).
5. Multi-GB files are never loaded in memory (no large file available; R4).
6. Any value on the real challenge recording (file not in the repository).
7. That https://www.stamptrace.click/ serves this commit (host not reachable from this environment).

---

## 7. Open questions for the next stages

1. Which bug tracker does .lumen use (Jira, GitHub Issues, Linear)?
2. Where may recordings live (on-prem, which cloud, region), and may camera frames be sent to an LLM at all?
3. Volume: how many recordings per week, typical size and duration?
4. Is there an existing requirements source (spec documents, Jira epics) per component, and who approves requirements?
5. Do other components copy the input `header.stamp`? If not, R8 requires a declared I/O contract.
6. Is the Python suite (`lumen_sw_test`) to be kept as a second, independent implementation (useful as a cross-check oracle) or retired?
