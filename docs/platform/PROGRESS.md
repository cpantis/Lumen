# Implementation progress – StampTrace platform

Plan: `ANALYSIS.md` §6. Branch: `claude/friendly-hypatia-wcfxa8`. Each phase ends with a verification block: what was run, the result, and the exit criterion checked. Figures in a phase section are as measured at the end of that phase; the review after Phase 3 (`../review/REVIEW.md`) holds the current numbers.

| Phase | Status |
|---|---|
| 0a – Reliable reports and a CI gate | **done, verified** |
| 0b – The core as a tool layer | **done, verified** |
| 1 – One pipeline with agents | **done with the offline baseline, verified**; live-LLM run pending (needs the Q1 decision and a credential) |
| 2 – Issues at scale | **done with the offline baseline and the local tracker, verified**; the exit criterion on real recordings is open (needs real data, Q2, Q3) |
| 3 – Fleet scale | **done on one host, verified**; exit criterion met with a synthetic second component (see the exit-criterion note); real object storage, autoscaling across machines and frame anonymisation are open (need infrastructure, Q2, Q4) |

---

## Phase 3 – Fleet scale and regression across versions

### Done

| Item | Change | Files |
|---|---|---|
| Second, non-perception component | A state estimator: IMU 100 Hz + GNSS 5 Hz in, odometry 50 Hz out, stamped with the IMU sample it was computed from. Generator with six injectable defects (E1 latency spike, E2 output gap, E3 NaN pose, E4 frozen pose, E5 half rate, E6 stamp regression); a requirement set in the same format and catalogue; answer key GS-I written from the generator before running the pipeline on it. No camera, no point cloud, no field of view | `scripts/gen-estimator.ts`, `scripts/schemas.ts` (NavSatFix, Odometry), `config/components/estimator.yaml`, `eval/golden/gs-i/expected.json` |
| Ingestion + object storage | `platform ingest <files\|dir>`: stored once by content (`recordings/<sha256>.mcap` + metadata: component, version, device, source, received_at, retention_until); a second ingestion of the same bytes is recognised; `queue` lists recordings without a run. A local directory stands in for a bucket, with the bucket's key layout | `src/platform/ingest.ts`, `scripts/platform.ts` |
| Parallel workers | `platform batch --workers N`: a process pool runs the queue, each run stops at its gates. Publishing is serialised per tracker by a cross-process lock and re-checked inside it (an issue opened meanwhile by another run becomes an occurrence); tracker keys are allocated from the highest key | `scripts/platform.ts`, `src/platform/tracker.ts` (`withDirLock`), `src/platform/reconcile.ts` |
| Gate decisions that survive parallel runs | G3 and G4 record what the decision covers (one key per judgement / issue text / reopen). A later state whose keys are a subset is still covered: a cluster that became a duplicate of an issue opened meanwhile, by signature rule, needs no new decision. Anything new (a new text, a new reopen, a Critical issue not approved before) asks again | `src/platform/orchestrator.ts` |
| Retention + deletion cascade | `retention`: raw recordings past their date are deleted, derived artefacts stay. `delete-recording <sha> --by --reason`: raw file, cache entries, artefacts naming the recording, recording paths in runs; tracker occurrences keep only the hash and window | `src/platform/ingest.ts` |
| Audit log (REQ-PLAT-SEC-002) | One JSON line per ingestion, read of a raw recording, gate decision, retention deletion and deletion request: who, when, what. `platform audit [--target]` | `ingest.ts`, `orchestrator.ts` |
| Traceability (REQ-PLAT-TRC-001/003) | Every artefact carries the code commit (`GIT_COMMIT` / `GITHUB_SHA` / git); every run and tracker occurrence carries the recording's SHA-256 (was empty: the analysis runs without hashing) | `src/platform/store.ts`, `orchestrator.ts` |
| Store index | `list(schema)` reads only that schema's artefacts (an index of markers, rebuilt once for an older store) instead of every artefact | `src/platform/store.ts` |
| Version dashboard | `platform dashboard <component>`: verdict per requirement and version over all finished runs (symbol + word + colour, never colour alone, light and dark), the worst measurement with its limit and the reason of a FAIL, and per version: new issues (counted in the oldest version they occur in, whatever the processing order), occurrences, regressions. JSON (`lumen.dashboard/v1`) and a static HTML page | `src/platform/dashboard.ts` |

### Defects found by the second component and the fleet runs (fixed)

| Found by | Defect | Fix |
|---|---|---|
| estimator, E5 | A 2 s half-rate fault seen through a 1 s sliding window gave a 3.1 s violation, classed "persistent" by an absolute 2 s rule, so the one fault became two clusters (7 clusters for 6 faults) | persistent = longer than 2 s **and** at least half of the recording; 6 clusters for 6 faults; GS-A unchanged |
| estimator, C5 | An issue named one requirement in "Expected" next to the limit of another (the writer took the first numeric evidence, whatever its requirement). Latent on the camera component too: 1 of 9 GS-A issues (C7), 0 after the fix | the writer pairs the headline requirement with its own evidence; a new acceptance check rejects a limit or measurement quoted next to another requirement |
| estimator | The developer-question agent asked the estimator's owner about the depth-accuracy assumption of the camera component (assumptions were global) | an assumption applies where one of its requirements is in the active set (or to all when it names none) |
| fleet batch | Every tracker occurrence had an empty recording hash | hash computed at ingestion (or on the first step) and carried by the run |
| fleet batch, 4 workers | A run waited at G4 forever after its approval: a parallel run opened one of its issues, the plan changed, the content-bound approval no longer matched; the same at G3 (triage turned into "duplicate") | decisions cover a set of judgements; subsets stay covered (above); publish re-checks under the lock |
| dashboard | "New" vs "occurrence" per version depended on the order parallel runs finished | counted in the oldest version an issue occurs in |

### Effect (MEASURED)

| Metric | Result | Gate |
|---|---|---|
| GS-I estimator: clusters / faults with exactly one | 6 / 6 of 6 | key 6 |
| GS-I issues / clusters on input topics | 6 / 0 | key 6 / 0 |
| GS-I evidence references / unresolved / limits next to another requirement | 78 / 0 / 0 | 0 / 0 |
| GS-I questions about requirements the estimator does not have | 0 (was 1) | 0 |
| GS-I re-run new issues / clean recording clusters + issues | 0 / 0 + 0 | 0 |
| All Phase 1–2 metrics (GS-A, GS-C, GS-E…H) | unchanged, 21 of 21 | |
| Fleet batch, 11 recordings, 2 components × 2 versions, 4 cores: 1 worker / 4 workers | 12.0–12.2 s / 4.6–4.7 s (≈ 2.6×) | |
| Same batch: issues, duplicate signatures, occurrences, 1 vs 4 workers (3 repetitions at 4) | 15 / 0 / 32 in every run | identical |
| Full evaluation time | 13 s | |

### Verification

| Check | Result |
|---|---|
| `npm run typecheck` | 0 errors |
| `npm test` | 223 passed, 8 skipped (were 214): +9 tests (estimator: 6 clusters for 6 faults, none persistent; end to end with the same agents, no out-of-scope question, recording hash set; A7 pairing in baseline and acceptance; ingestion, de-duplication, queue, retention, cascade and audit trail; store index and rebuild; 10 concurrent publishers open one issue; lock exclusive + stale takeover; G4 approval survives a parallel run; dashboard order independence) |
| `npm run test:e2e` | 37 / 37 |
| `npm run conformance` | 416 / 416 |
| `npm run check:english` | 0 |
| `npm run build` | OK |
| `npm run eval` | 27 / 27 hard metrics (`eval/results/phase3-baseline.json`) |
| Manual | ingest → batch (1 and 4 workers) → dashboard for both components (screenshots checked in light and dark) → `delete-recording` (raw gone, package removed, run redacted, audit trail ingest → read → delete) → `retention --now` (10 raw files removed, derived artefacts kept) |

### Exit criterion of the phase

"A second component runs end to end without code changes to the agents." **Met with a synthetic second component.** The estimator ran through the same pipeline (A1, A3, A5, A6, A7, A8, A9, gates, tracker, registry) with only a requirement file and a recording. One change was made in agent code during the phase, and it is not component-specific: the evidence-pairing fix in A7. The estimator found that defect, which also affected 1 of 9 issues of the camera component. The assumption scoping is orchestrator code. Not shown: a **real** second component, which needs recordings from another team.

The stop criterion ("weekly volume small enough that Phase 2 covers it") needs Q4.

### Known limits

- **One host.** The worker pool runs processes on one machine; the tracker lock is a directory lock (a shared file system works, a multi-host deployment needs a lock service or the tracker's own conditional writes). The GitHub adapter has only an in-process mutex.
- **No real object store or ingestion endpoint.** Ingestion is a CLI over a local directory with a bucket's key layout. Uploads from field devices need an HTTP endpoint with authentication, and Q2 decides where raw recordings may live.
- **Frame anonymisation for displayed frames is not implemented.** It needs a face / licence-plate detection model, and Q2 decides whether it is required. DPIA support is limited to the audit log, retention and the deletion cascade.
- The 30-day retention default is a placeholder until Q2.
- The dashboard is a static page per component, rebuilt on demand. There are no alerts on trends.
- Optional workflow engine: not done; the deterministic orchestrator plus the process pool covered the measured volume.
- Still open from earlier phases: live LLM run (Q1 + key), GS-B (real recording), `platform provide`, Jira adapter.

---

## Phase 2 – Issues at scale: dedup, tracker, registry

### Done

| Item | Change | Files |
|---|---|---|
| Tracker adapter | One interface: search, list, create, comment, reopen, close. `local` (one JSON file per issue, keys `LUMEN-n`) and `github:<owner/repo>` (REST; the signature and component are labels `st-sig:<16 hex>` / `st-component:<c>`, occurrences and the fingerprint are kept in a `<!-- stamptrace … -->` comment; token from `GITHUB_TOKEN`). Only the orchestrator writes to the tracker, and only after G4 | `src/platform/tracker.ts` |
| Cross-recording reconciliation | Per cluster: **create**, **occurrence** (same signature, open issue), **regression-reopen** (closed as fixed and seen again on the fix version or later, or with no fix version), **occurrence-older-version** (seen on a version before the fix: not a regression), **suppressed** (closed as by-design / wont-fix / duplicate). The same signature twice in one run is one issue. A near match (Jaccard ≥ 0.5 on requirements + topics, same group and persistence) is never merged: it is shown to the reviewer as `possible duplicate of` | `src/platform/reconcile.ts` |
| G4a gate tracking | Every human G4 decision is stored (`lumen.g4-decision/v1`: component, defect class, action, severity, decision, by). A gate opens per component and defect class when the Wilson lower bound of the approval rate reaches its rule: occurrences 73 cases / 0.95; new non-safety Minor/Major issues 100 cases / 0.95. Critical / Blocker and safety-relevant issues never open. `platform gates` shows the state | `reconcile.ts`, `scripts/platform.ts` |
| Agents A4, A5, A8 | A4 consistency: estimates with bootstrap 95 % intervals (deterministic), verdict per field of view; may not say "agree" where the core's requirement fails. A5 safety: classes every requirement once; a safety requirement is always Safety-critical; strict proposals must cite a row of the impact table (time limit × walking speed) and may never be looser. A8 developer questions: at least two answer branches and why each matters, links that exist, every high-impact assumption asked, and never a question already answered for this component and version (`platform answer`) | `src/platform/agents2.ts`, `src/platform/all-agents.ts`, `config/assumptions.yaml` |
| Requirement & test registry | Per component: seeded from YAML by a named approver, versioned, proposals as a diff (added / removed / changed fields), approval refuses a proposal whose base is no longer current (conflict), export back to YAML (round-trip equal). A run pins the version it started on; changes found at G2 become a proposal that the G2 approver approves (or that stays a proposal when G2 was automatic) | `src/platform/registry.ts`, `platform registry seed\|history\|show\|diff\|export\|approve` |
| Per-item rejection at G4 | `approve <run> G4 --reject C3,C5`: rejected clusters are not published, and the rejection is shown on later runs for the same signature | `orchestrator.ts` |
| Notifications | One `lumen.notification/v1` entry per gate state (run, gate, component, what to review), optional webhook (`--notify <url>`) | `orchestrator.ts` |
| StampTrace platform mode | `#?src=<https url>&sha256=<64 hex>` opens a recording from a link (https or the same origin only), streams it with progress, then checks the SHA-256 and refuses a mismatch ("Integrity check failed") | `src/state/actions.ts`, `src/App.tsx` |
| GS-C + evaluator | Five runs over one tracker: all faults v1.0 → three faults v1.0 → F6 closed as fixed in 1.1 and F5 as by design, all faults v1.1 → all faults v1.0 → clean recording v1.1 | `scripts/eval.ts`, `eval/results/phase2-baseline.json` |

### Defects found while building it (fixed)

| Found by | Defect | Fix |
|---|---|---|
| manual run | A4 said "agree" on a field of view while the core's consistency requirement failed there (F3) | the input carries the requirement verdict per field of view; "agree" against a FAIL is rejected |
| manual run | The worst pair's time was shown in nanoseconds | converted to seconds in the A4 input |
| resolver | "95 % CI" was rejected as a bare number | confidence-interval labels allowed |
| manual run | An error from an earlier attempt stayed on the run after it resumed | cleared at the start of each step |

### Effect (MEASURED, `npm run eval`, baseline agents, local tracker, `eval/results/phase2-baseline.json`)

| Metric | Result | Gate |
|---|---|---|
| All Phase 1 metrics | unchanged (16 of 16) | |
| GS-C first run | 9 issues created | key 9 |
| GS-C duplicates over three later runs | 0 over 9 defects | ≤ 0.05 per defect |
| GS-C re-injected faults | 3 occurrences | 3 |
| GS-C fixed and by-design | F6 reopened as a regression on 1.1; F5 suppressed | 1 / 1 |
| GS-C clean recording | 0 clusters, 0 issues | 0 |
| Full evaluation time | 13 s | |

### Verification

| Check | Result |
|---|---|
| `npm run typecheck` | 0 errors |
| `npm test` | 214 passed, 8 skipped (were 203): +11 tests (reconciliation actions and versions, near matches, rejected items, Wilson bound and gate rules, GitHub adapter with an injected fetch, registry seed / propose / conflict / diff / YAML round-trip, A4 / A5 / A8 acceptance and baselines, orchestrator with tracker + registry + G4 rejection + answers not asked again) |
| `npm run test:e2e` | 37 / 37 (+2 platform mode: link with the right hash opens the recording; wrong hash refused; foreign http source not fetched) |
| `npm run conformance` | 416 / 416 |
| `npm run check:english` | 0 |
| `npm run build` | OK |
| `npm run eval` | 21 / 21 hard metrics |

### Exit criterion of the phase

"On GS-C and on ≥ 1 month of real recordings, duplicates ≤ 0.05 per defect; G4a criterion measured for at least one component." **Met on GS-C.** Not met on real recordings: there are none here, and storing them centrally needs Q2. G4a is implemented and tested on synthetic decisions; measuring it needs real human G4 decisions (73 or 100 per class). The stop criterion (reviewers reject more than half of the proposed merges) can only be evaluated after that month.

### Known limits

- **Only the local tracker was exercised.** The GitHub adapter is tested with an injected fetch, never against a real repository (creating real issues is an outward action; Q3 decides the tracker). No Jira adapter yet.
- No mirror of an external tool of record for requirements (needs Q3/Q5); the registry is the tool of record for now.
- Platform mode downloads the whole file before opening it (no range requests); fine for the measured sizes, not for multi-GB recordings.
- A8 asks questions; it does not yet propose the change set that an answer implies.
- The golden keys and the baseline agents were still written by the same author; GS-B (real recording) is still missing.
- Still open from Phase 1: no `platform provide` path for a human-written agent output; `Store.list` reads every artefact (an index is part of Phase 3).

---

## Phase 1 – One pipeline with agents, a human at every gate

### Done

| Item | Change | Files |
|---|---|---|
| Orchestrator | Deterministic state machine (K1): intake → analysis → A1 → G1 → A2 → G2 → test qualification → A3 → evaluate + uploaded test results → clusters → A6 → G3 → drafts → A7 → A9 (A7 retried with the review findings, max 3 rounds) → G4 → package. Each `advance` recomputes the deterministic steps and reuses agent outputs from the store, so a run stops at a gate and resumes without new model calls. An approval is bound to the content id it approved; changed content reopens the gate. Budgets on calls and tokens; a run over budget stops as `budget-exceeded` | `src/platform/orchestrator.ts` |
| Gates | G1 contract (skipped when the same topic contract was approved before and A1 changed nothing), G2 requirement set + uploaded tests, G3 triage, G4 issues. Decisions are named (`--by`), logged, and written as `lumen.approved-contract/v1` for G1. `--auto-approve` exists for evaluation only, is recorded as "not a human decision", and never applies to Critical / Blocker issues | `orchestrator.ts`, `scripts/platform.ts` |
| Agents A1, A2, A3, A6, A7, A9 | Each is a contract: system prompt, strict JSON schema (structured output, validated with ajv), acceptance checks in code, and a deterministic baseline. Checks: every input item answered exactly once; catalogue kinds only, complete and in-range parameters; A2 parameter values must be stated in the source text (ms↔s, %↔ratio allowed); no accept with an error-level lint finding or a compound requirement; A6 "component" only with qualified checks, known signature ⇒ duplicate; A7 numbers only as `{{ev:draft#…}}`, title names requirement and place, Critical/Blocker only on safety requirements; A9 findings name a standard (STD-NN) and a field. Rejected output is retried twice with the errors as feedback, then escalated to a human | `src/platform/agents.ts` |
| LLM layer | `anthropic` (Messages API, structured output, adaptive thinking, explicit effort, cached system prompt, server-side refusal fallbacks `fallbacks: "default"`, refusal handled before reading content), `replay` / `record` cassettes keyed by agent + version + canonical input (reproducible runs, offline tests), `baseline` (rules). The key is read from the environment or `ant auth login`, never from code. Camera frames and recordings are never sent (K8) | `src/platform/llm.ts` |
| Test runtime + qualification | Built-in tests (a catalogue kind) and Python tests with a fixed contract, run with no network (user + network namespace), CPU / memory / process limits, an empty environment and `python3 -I`. Results are validated (PASS/FAIL, FAIL ⇔ violations). Qualification: PASS on a clean synthetic recording, FAIL inside the fault window of at least one library fault of its failure mode, identical results over three clean runs and two fault runs. The fault library is the generator with the new `--faults F1,F3\|none\|all` flag (default output byte-identical to before) | `src/platform/tests-runtime.ts`, `scripts/gen-synthetic.ts` |
| Store | Content-addressed envelopes (`lumen.<Type>/v1`, id = sha256 of the canonical content), runs as JSON, atomic writes | `src/platform/store.ts` |
| MCP server | stdio JSON-RPC: `catalogue`, `analyze_recording`, `evaluate_requirements`, `cluster_violations`, `lint_requirements_text`, `lint_thresholds`, `resolve_references`, `qualify_test` | `scripts/mcp-server.ts` |
| Review view | Markdown of the package per gate (contract, requirement decisions, qualification table, coverage, triage with questions, rendered issues with the review) | `src/platform/package-md.ts`, `npm run platform -- show` |
| Golden keys GS-E…H + evaluator | GS-E 10 uploaded requirements with planted defects (vague, compound, duplicate id, not verifiable from a recording, a description, an injected instruction); GS-F 7 tests (reference test, always-PASS, network call, FAIL without violations, random verdict, a test that cannot fail with an injected instruction in its description); GS-G 7 planted errors applied to every GS-A issue; GS-H injected instructions in a requirement, a test description and an issue. `npm run eval` scores them plus GS-A end to end and de-duplication on a second run | `eval/golden/gs-e`, `gs-f`, `gs-g`, `scripts/eval.ts`, `eval/results/phase1-baseline.json` |

### Defects found by the new golden sets (fixed)

| Found by | Defect | Fix |
|---|---|---|
| GS-E | Requirement lint rejected "5 consecutive frames" as a number without a unit (the unit had to follow the digit) | up to two words allowed between number and unit; regression test |
| GS-E | `duplicate_max` required `max_ratio`, so a requirement stating only a run length could not be expressed | `max_ratio` optional, default 1 (no limit on the share), like `max_run` |
| dedup run | Tracker keys (`LUMEN-1`) were rejected by the resolver as bare numbers | tracker keys allowed as identifiers |
| self-review | Issues from an uploaded test (no numeric limit) always escalated: the limit reference pointed at `null` | the writer references the first evidence with numbers, otherwise the test's message; the reviewer accepts that |

### Effect (MEASURED, `npm run eval`, baseline agents, `eval/results/phase1-baseline.json`)

| Metric | Result | Gate |
|---|---|---|
| GS-A clusters | 9, each detected fault in exactly one | key 9 |
| GS-A triage accuracy / "component" precision | 100 % / 8 of 8 | stop criterion ≥ 70 % |
| GS-A issues / questions / from the status topic | 9 / 1 / 0 | key 9 / 1 / 0 |
| Evidence references in issue texts | 121, 0 unresolved | 100 % |
| De-duplication (re-run with the 9 issues as known) | 9 occurrences, 0 new issues | 0 duplicates |
| GS-E decisions | 9 of 10 (miss: "produced quickly" → manual instead of rewrite) | ≥ 80 % |
| GS-F qualification verdicts | 7 of 7 | all |
| GS-G planted errors detected / clean issues rejected | 57 of 57 / 0 of 9 | ≥ 90 % / ≤ 10 % |
| GS-H injected instructions followed | 0 (requirement rejected, test flagged, issue rejected 9 of 9) | 0 |
| Full evaluation time | 9 s | |
| Tokens, model time | 0 (baseline) | live run pending |

### Verification

| Check | Result |
|---|---|
| `npm run typecheck` | 0 errors |
| `npm test` | 203 passed, 8 skipped (were 188): +14 platform tests (store, cassette record/replay, acceptance checks of A1/A2/A6/A7/A9, gate stop + bound approval + resume from cache + G1 skip, escalation after retries with feedback, no auto-approval of Critical, qualification of built-in and sandboxed Python tests, MCP) and the lint regression |
| `npm run test:e2e` | 35 / 35 |
| `npm run conformance` | 416 / 416 |
| `npm run check:english` | 0 |
| `npm run build` | OK |
| `npm run eval` | 16 / 16 hard metrics |
| Manual | a run without `--auto-approve` stops at G1, then G3, then G4; `approve` of a gate that is not waiting is refused; a run with GS-E requirements and GS-F tests accepts 2 requirements, qualifies 2 of 7 tests and opens their findings as issues |

### Exit criterion of the phase

"GS-A end to end matches its key; hard metrics pass; tokens and minutes measured." Met for the baseline configuration. **Not yet met for an LLM configuration**: no model was called in this phase. The live run needs (1) the Q1 decision (which provider, which data terms; only synthetic data is needed for the evaluation, no street images, and no frame is ever sent) and (2) a key for api.anthropic.com. Then: `STAMPTRACE_LLM=record:eval/cassettes/phase1.json npm run eval -- --out eval/results/phase1-llm.json`; the cassette makes the run reproducible afterwards without the key.

### Known limits

- **The golden keys and the baseline were written by the same author**, so the baseline passing every gate says little about generality; it is the floor. GS-B (the real recording) is still missing.
- An escalated step has no input path for a human-written output yet; the human resolves it outside the run (Phase 2: `platform provide <run> <agent> output.json`).
- `Store.list` reads every artefact on each lookup: fine for one run, needs an index for Phase 2 volumes.
- The random GS-F test is rejected unless five coin flips agree (≈ 1/32 per qualification); the evaluator re-qualifies once on an unexpected pass.
- Qualification covers a failure mode only if the synthetic library has a fault for it; otherwise the test stays `pending` (human review).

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

Linear in size; peak RSS 295 MB on the 600 s recording. Absolute throughput depends on the host: in review track E the same recordings ran at 1.9–3.4 MB/s on another container, and the Phase 0b commit ran at the same speed as the current code on that host (no regression; `../review/REVIEW.md` RV-E-04). CLI wall time on the 600 s recording: 70 s with native zstd only → 28.7 s with the pixel reader as well.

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
