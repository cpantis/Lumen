# Stage 4 – Scaling and integration into .lumen

> **Point-in-time document.** Written before the implementation, on commit `c0f2ffe`; every figure here was measured on that code (re-checked in review track E: 130 unit tests; 42 derived / 78 strict violations, 22 / 42 explained). Defects listed here are fixed. Current state: `PROGRESS.md` (phases 0a–3) and `../review/REVIEW.md`.

Input to the analysis *StampTrace → multi-agent test platform for .lumen* (`PROMPT_platform_analysis.md`). Builds on `01_audit.md`, `02_workflow.md`, `03_architecture.md`.

Every figure is marked **MEASURED** (with how) or **ESTIMATED** (with method and range). Where an answer depends on .lumen's infrastructure or policy, the recommendation is conditional and the question is listed at the end.

---

## 0. Measurements made for this stage

Environment: this cloud container, 4 vCPU, 15 GB RAM, Node v22.23.5, repository @ `daf725b`. Recordings: the synthetic generator (`scripts/gen-synthetic.ts --seconds N`), which has the challenge's structure (2 cameras, IMU 200 Hz, CameraInfo, TF, depth image + point cloud per FOV) but **not** its image resolution or byte rate. Command: `node --import tsx scripts/metrics-cli.ts <file> --out <dir>`, best of 2 runs.

**M1 – Throughput and memory of the deterministic core (MEASURED)**

| Recording | Size | Messages | Wall time | Throughput | Messages / s |
|---|---|---|---|---|---|
| 20 s | 3.5 MB | 6 049 | 3.45 s | 1.0 MB/s | 1 755 |
| 60 s | 10.5 MB | 18 243 | 8.93 s | 1.2 MB/s | 2 042 |
| 180 s | 31.4 MB | 54 798 | 26.18 s | 1.2 MB/s | 2 093 |
| 600 s | 104.7 MB | 182 780 | 86.88 s | 1.2 MB/s | 2 104 |

- Time is **linear** in recording length; single-threaded (one core busy).
- Peak RSS grew to 2 560 MB at 600 s with default Node settings. Rerun with `--max-old-space-size=256`: **same result, same time (87.1 s), peak RSS 262 MB**. The growth was uncollected garbage, not retained state: the analysis of a 10-minute recording fits in 256 MB of heap. Memory is not a scaling constraint at this size.

**M2 – Where the time goes (MEASURED, V8 CPU profile, 60 s recording)**

| Share of CPU | Where |
|---|---|
| 48 % | per-pixel image content metrics: `pixelValue` (`src/core/image.ts`) 29.9 % + `imageMetrics` (`src/core/content.ts`) 16.5 % |
| 34.5 % | zstd decompression in pure JavaScript (`fzstd`) |
| 3.6 % | SHA-256 in JavaScript (`src/core/sha256.ts`) |
| 3.4 % | garbage collector |
| < 1 % each | decoding, MCAP reading, causality, requirement evaluation |

Consequences:
1. **Requirement evaluation is almost free**; it does not appear in the profile. If the analysis result is cached, re-evaluating a recording after a requirement change costs seconds, not a re-decode.
2. **Two hotspots explain ~83 % of the time**, and both have known remedies: Node 22 in this container exposes native zstd (`zlib.zstdDecompressSync` is a function — checked), and the per-pixel loop can sample a fixed grid with fewer calls or run in a worker pool. Expected gain: **ESTIMATED 2×–5×** single-core (method: removing most of 34.5 % with native zstd bounds the gain from that alone to ≤ 1.5×; the pixel loop is the larger lever; range to be confirmed by benchmark).
3. **Real recordings will be slower per MB than these synthetic ones** if their images are larger (more pixels sampled per message). The throughput above is a planning anchor, not a promise; the first Phase 1 task is to run M1 on the real challenge recording.

---

## 1. Ingestion: where logs come from and how they enter

| Source | Trigger | Typical need |
|---|---|---|
| Manual upload by a tester (StampTrace UI or CLI) | user action | exploratory analysis, bug reproduction |
| CI of the perception / software team (recordings replayed or re-processed by a new build) | pipeline step | regression gate per merge / nightly |
| Test devices in field sessions | end of session sync | release validation, scenario coverage |
| Fleet of devices with users (if consented) | periodic sync | real-world reliability trends |

**Recommendation.** One entry point: recordings are written to **content-addressed object storage** (key = SHA-256). Writing emits an event; the event becomes a job in a queue; the orchestrator (K1) picks it up. Uploaders also send a small manifest (component, version, device, scenario, consent class) or the platform infers it (Stage 2: 0.2).

| Variant | For | Against | Verdict |
|---|---|---|---|
| **A. Object storage + event + queue** | decouples producers from processing; retries; back-pressure; same path for all four sources | needs storage + queue infrastructure | **recommended** |
| B. Upload directly to an API that processes synchronously | simplest | uploads of GB time out; no retry; CI blocks on analysis | rejected |
| C. Keep everything in the browser (today) | privacy by construction | no history, no automation, no agents | kept as a **mode** of StampTrace (local analysis), not the platform |

Multi-part recordings: the manifest lists parts; the existing `combineParts` (`src/core/analyze.ts:312`) already merges by log time. Large files: the core reads through the chunk index and keeps per-message metadata only (M1: 256 MB heap for 10 min).

---

## 2. Execution

### 2.1 Deterministic work (analysis, tests, qualification)

**Unit of work = one recording × one code version.** Recordings are independent, so throughput scales by adding workers. Inside one recording, the single pass can later be split by chunk ranges or topics, merging statistics afterwards (percentiles need the full per-message arrays, which are small: M1).

**Capacity (ESTIMATED; method: size ÷ throughput, M1, one core per job, no optimisation):**

| Weekly volume | Size each | Core-hours / week | Meaning |
|---|---|---|---|
| 50 recordings | 1 GB | ≈ 12 | ≈ 2 % of one 4-core worker (672 core-h/week) |
| 500 recordings | 1 GB | ≈ 116 | ≈ 17 % of one 4-core worker |
| 500 recordings | 10 GB | ≈ 1 160 | ≈ 1.7 four-core workers at full load; a small autoscaled pool, or fewer after optimisation (M2) |

(1 GB ÷ 1.2 MB/s ≈ 833 s ≈ 0.23 h; one 4-core worker = 4 × 168 = 672 core-h/week, i.e. ≈ 2.9 TB/week at this throughput. The real figure depends on the image byte rate; see M2-3. Latency per recording matters more than capacity for CI: a 10 GB recording takes ≈ 2.3 h on one core today, which is why intra-recording parallelism and M2 optimisation matter before capacity does.)

**Caching.** Store the analysis result (per-topic typed arrays + content metrics) as a compact artefact (e.g. Parquet / Arrow) keyed by `(recording sha256, core version)`. Then:
- requirement or threshold changes → re-evaluate only (M2-1: seconds);
- test qualification on synthetic faults → generator output cached by `(fault spec, generator version)`.

**Runtime.** The core runs in Node (it is TypeScript, already headless: CLI). Workers are containers with a pinned image; the image digest is part of every artefact's provenance (Stage 3, §6).

### 2.2 Orchestrator

| Variant | For | Against | Verdict |
|---|---|---|---|
| **A. Durable state machine on PostgreSQL** (jobs table, step states, idempotent steps keyed by artefact id) | small, understandable, the step graph is fixed (K1) | more code to write for retries/timeouts | **recommended for Phases 1–2** |
| B. Workflow engine (Temporal, Argo Workflows) | retries, timers, visibility built in | another system to operate; overkill at the expected volume | move here if volume or step count grows (Phase 3) |
| C. LLM agent framework orchestrating itself | quick demo | non-deterministic routing; rejected in K1 | rejected |

### 2.3 Agents and tools

**Tool transport (answers Stage 3 open question 1).** Two faces of the same functions:
- **Tool server (MCP)** for agents: short calls returning artefact references (`recording.inventory`, `req.lint`, `refs.resolve` …). Agents never start long computations synchronously.
- **Job API / queue** for long D steps (analysis, test runs, qualification): started by the orchestrator, not by agents. An agent that needs a new computation (e.g. A6 asking for an independent recompute) *requests* it; the orchestrator schedules it and resumes the agent with the artefact id.

Rejected: agents calling a CLI through a shell (no typing, no least privilege, hard to audit).

**LLM cost.** Agents see artefacts (metrics, tables, figure captions), not recordings (K8), so their token use depends on the **number of topics, requirements and failure clusters**, not on recording length. A 34-second recording and a 30-minute one with the same failures cost about the same in tokens. **ESTIMATED** per run: low tens of agent calls (9 agents, most called once per recording, A6/A7 once per cluster, retries ≤ 2). Prices are not quoted here because they change; Phase 1 measures tokens per run and per agent on the golden set (Stage 5) and sets a per-run budget the orchestrator enforces.

**Model tiers.** At least two (K7): a stronger tier for A2, A6, A9 (semantic judgments), a cheaper one for A1, A7, A8 (structured writing on verified inputs). Which models are allowed and where they run is a .lumen decision (question Q2).

---

## 3. Storage and traceability

| Store | Content | Technology (proposal) | Retention |
|---|---|---|---|
| Recordings | raw MCAP, immutable, key = SHA-256 | object storage, encrypted, region per policy | per consent class (§7); default limited, extendable for recordings linked to open issues |
| Analysis cache | per-topic arrays, content metrics | object storage (Parquet/Arrow) | until the core version is retired; recomputable |
| Artefacts | all JSON artefacts of Stage 3 §6 (content-addressed) | object storage + index | long (they are the evidence) |
| Registry & graph | requirements, tests, issues, occurrences, questions, approvals, `TraceLink` | PostgreSQL | permanent, versioned, append-only history |
| Figures | rendered PNG/SVG | object storage | with their artefact |

**Regression across versions.** Each recording carries `component_version`. Because results, occurrences and issues all carry it too, these queries are joins, not new features:
- PASS/FAIL per requirement × version (release readiness);
- issue occurrences per version (introduced in / fixed in / regressed in);
- metric trends per version (e.g. e2e p95 of an output over the last 20 builds).

**Reproducibility (STD-10).** An artefact is identified by its payload and inputs (`created_at` excluded). Rerunning the same recording with the same code, requirement set and test images gives the same ids; a diff of ids is the regression check of the platform itself.

---

## 4. Registry of requirements and tests

**What it holds.** Per component, versioned sets of `Requirement` and `TestCase` (Stage 3 §6), their `TraceLink`s, their `Approval`s, and the I/O contract of the component (topics, roles, triggers, FOVs, consistency relations, plausible ranges, topic fingerprint).

**How things enter.**

| Path | Who | Result |
|---|---|---|
| UI upload (YAML, `.docx`/PDF, CSV, text, test code) | tester, component owner | `RequirementSource` / `TestSource` → A2 / A3 proposals → G2 |
| CLI / API (`--requirements`, `--tests`) | CI, scripts | same |
| Sync from the requirement tool of record (Jira, Polarion, Confluence…) | scheduled | read-only mirror; changes arrive as new source versions |
| Derived from data | A2 (baseline), A5 (strict) | proposals → G2 / G3 |

**Source of truth (answers Stage 3 open question 3, conditionally).**

| Variant | Verdict |
|---|---|
| **A. If .lumen has a requirement tool of record:** it stays the truth for *statements*; the registry mirrors it, adds the testable form (metric, statistic, thresholds, check) and pushes proposals back as change requests | **recommended** when such a tool exists |
| B. The registry is the truth for everything | recommended only if no tool of record exists |
| C. Two editable copies | rejected (drift guaranteed) |

**When a requirement changes.** A new version is created; G2 shows the diff. Old results stay attached to the version they were evaluated against (never silently re-labelled). The orchestrator re-evaluates cached analyses of the recordings in the affected component's recent window (cheap: M2-1) so dashboards show both "under v3" and "under v4".

**Check-kind catalogue ownership (Stage 3 open question 4).** Recommended: the **test team owns the catalogue** (definitions, implementation, qualification faults); component teams propose kinds through the same review. Rationale: one definition per metric across components is what makes cross-component dashboards and dedup signatures (Stage 3 §7) meaningful.

---

## 5. Integrations

### 5.1 Bug tracker

A thin **tracker adapter** with four operations: `search(signature)`, `create(issue)`, `add_comment(occurrence)`, `reopen(issue, reason)`. Only the orchestrator calls `create` / `reopen`, after G4. The signature (Stage 3 §7) is stored in a dedicated field or label so search is exact, not textual.

| Issue field (STD-08) | Jira | GitHub Issues | Linear |
|---|---|---|---|
| title | Summary | title | title |
| severity | Priority or custom field | label `severity:*` | Priority |
| requirement | custom field / link to requirement issue | label + body link | label + body |
| evidence, repro, expected vs actual | Description (rendered from references) + attachments | body + attachments | description |
| signature | custom field (hidden) | hidden HTML comment + label | custom attribute |
| occurrences | comments | comments | comments |

Which one .lumen uses is question Q1; the adapter keeps the choice reversible.

### 5.2 CI/CD gates

| Profile | Gate meaning | Recommendation |
|---|---|---|
| derived (baseline) | "**no worse than before**": a FAIL here is a regression | block merge / nightly promotion on any FAIL of a Safety-critical requirement; warn on others |
| strict | "**ready for the product**": distance to target | do not block merges; block **release** on Safety-critical strict FAILs unless a recorded waiver exists (an `Approval` by the safety owner) |

Output to CI: JUnit XML (already planned in the challenge prompts) + a link to the report. Exit codes follow the existing CLI convention (1 = derived FAIL).

### 5.3 Notifications

To the component team's channel: new Critical/Major issue filed, regression reopened, gate blocked, questions awaiting an answer. One message per event type per run, with links; no notification for occurrences of known issues unless magnitude worsens (threshold per issue).

### 5.4 StampTrace as the viewer

Every issue, occurrence and report row links to **StampTrace at the exact moment** (deep-link with time, clock, view and overrides already exists, README "Trasabilitate" and `src/state`). Change needed: today the user must open the file locally. Add a **platform mode**: StampTrace loads the recording from authenticated storage through a short-lived signed URL (still processed in the browser, no server-side rendering of frames). The local mode stays for people without platform access or for recordings that may not leave a machine.

---

## 6. Generality: other components, other sensors

**What is specific to the challenge component today** (from the audit):

| Assumption in the code | Where | Generalisation |
|---|---|---|
| Outputs copy the input `header.stamp` (causality) | `causality.ts`, README limitations | I/O contract in the registry can **declare** the mapping; fallback matchers: sequence ids, nearest-time with tolerance; inference stays the default for unknown components |
| Two FOVs = topic namespaces | `causality.ts`, `buildFovGroup` | FOV becomes a contract field ("group"), any number, any naming |
| Content metrics for images, depth, point clouds, IMU | `content.ts` | add per-type metric plugins via the check-kind catalogue; unknown types get generic numeric-field statistics (exists in the UI JSON panel) |
| Plausible ranges = depth, acceleration, gyro | `thresholds.yaml` `plausible_ranges` | ranges per field, per component contract |
| 14 check kinds oriented to perception pipelines | `requirements.ts` | catalogue (Stage 3, K5) |
| MCAP input | `analyze.ts` | MCAP stays the canonical format; rosbag2 `.db3` converted at ingestion (README already prints the conversion command) |

**Components that are not perception** (e.g. navigation, audio/haptic feedback): the same workflow applies (inputs, outputs, timing, content), but consistency relations (A4) and user-impact rules (A5) are component-specific and live in the contract. The first non-perception component should be onboarded in Phase 3 as the generality test.

---

## 7. Security and compliance

### 7.1 Data classes

| Class | Examples | Who may access | May reach an LLM? |
|---|---|---|---|
| D0 raw sensor data with personal information | camera frames (faces, plates), audio if any, location if any | data-cleared roles only; least privilege per component | **no** (K8) |
| D1 derived signals that may still be personal | IMU gait patterns, trajectories | test team | only aggregated metrics |
| D2 metrics and metadata | rates, latencies, counts, ranges, topic names | platform users | **yes** |
| D3 rendered figures | plots of metrics; images only if blurred / non-identifying | platform users | plots yes; camera images only after anonymisation and per policy |
| D4 uploaded documents and code | specs, tests | per component | yes, as **untrusted data** (§7.3) |

### 7.2 GDPR and data handling

- Recordings of public streets and of the wearer are personal data. Before platform storage of D0: a lawful basis and consent model for wearers and test sessions, a **DPIA**, retention per class, deletion on request, region of storage, processor agreements. These are .lumen legal decisions (Q3); the platform must make them enforceable (retention jobs, access logs, deletion that cascades to caches and figures, not to D2 artefacts that contain no personal data).
- Anonymisation at ingestion (face and plate blurring) for any frame that will be displayed outside the data-cleared group. ESTIMATED effort: a separate work item; not required for Phase 1 if agents never see frames.
- The StampTrace local mode (file never leaves the browser) remains the privacy-preserving option and should stay available.

### 7.3 LLM-specific risks

| Risk | Mitigation (architectural) |
|---|---|
| Data sent to a model provider is retained or used for training | provider terms with zero retention / no training, or self-hosted models (Q2); only D2–D4 sent (K8) |
| **Prompt injection** through uploaded documents, test code, topic names or issue comments | content from D4 and the tracker is passed as data with provenance, never as instructions; agents have no tool that writes outside proposals; every write goes through a gate (G2/G4) or a deterministic check; tests run in a sandbox without network |
| An agent exfiltrates data through a tool | tools are least privilege per agent (Stage 3 cards); no general HTTP tool; tracker writes only by the orchestrator |
| Confident wrong conclusions | references-only numbers (Stage 3 §5), Reviewer, human gates, Stage 5 measurement |

### 7.4 Platform security baseline

SSO and role-based access per component; encryption at rest and in transit; audit log of every read of D0 and every gate decision; pinned and scanned container images for workers and test runtimes; secrets outside artefacts; signed URLs with short lifetime for the viewer.

---

## 8. Deployment variants

| Variant | Data | LLM | For | Against | Verdict |
|---|---|---|---|---|---|
| **A. Hybrid** | recordings, workers, registry in .lumen's environment (on-prem or .lumen's cloud account) | API of an approved provider, receiving D2–D4 only | data stays under .lumen's control; best models available; little to operate for LLMs | depends on provider terms | **recommended default** (pending Q2, Q3) |
| B. Fully self-hosted | all in .lumen's environment | self-hosted open models | nothing leaves | weaker models for the hardest judgments (A2, A6, A9); GPU operations | if policy forbids any external model |
| C. Fully managed cloud | provider storage + compute | provider API | fastest to start | D0 outside .lumen's direct control | only for synthetic / non-personal data pilots |

---

## 9. Summary of recommendations

1. One ingestion path: content-addressed object storage → event → queue → deterministic orchestrator (PostgreSQL state machine first).
2. Scale deterministic work by recordings in parallel; cache the analysis so requirement changes cost seconds (M2-1); optimise the two hotspots (native zstd, per-pixel loop) before buying hardware (M2-2).
3. Agents talk to an MCP tool server; long computations are jobs scheduled by the orchestrator, never by agents.
4. Registry mirrors a requirement tool of record if one exists; test team owns the check-kind catalogue.
5. Tracker through an adapter, writes only after G4; CI gates: derived = regression, strict = release.
6. StampTrace gets a platform mode (signed-URL loading) and stays the viewer for every issue.
7. No camera frames to LLMs; DPIA and retention before storing raw recordings centrally; hybrid deployment as default.

## Questions for .lumen (input for the final document)

| # | Question | Why it matters | If A → … / if B → … |
|---|---|---|---|
| Q1 | Which bug tracker? | adapter, field mapping | Jira → custom fields for signature and severity; GitHub/Linear → labels + hidden metadata |
| Q2 | Which LLM providers / models are allowed, and with which data terms? | deployment variant, model tiers (K7) | external API with zero retention → variant A; none → variant B and a capability check of local models on the golden set |
| Q3 | Legal basis, consent and retention for wearer and street recordings? | whether D0 may be stored centrally at all | allowed with retention → full platform; not allowed → platform on D2 artefacts produced at the edge (CLI next to the recording), StampTrace local mode for viewing |
| Q4 | Weekly volume and typical size / duration of recordings? | worker sizing (§2.1) | up to ~1 TB/week → one 4-core worker with headroom; more, or CI needing results in minutes → optimise M2 and split recordings across cores first, then autoscale |
| Q5 | Is there a requirement tool of record? | source of truth (§4) | yes → mirror (variant A); no → registry is the truth (variant B) |
| Q6 | Who approves at G2 / G3 / G4, and who is the safety owner? | gate staffing | named roles → enforce in the orchestrator; none yet → Phase 1 runs with the test lead approving everything |
| Q7 | Do other components copy the input `header.stamp`? | generality (§6) | yes → inference works; no → declared I/O contracts become mandatory for those components |
