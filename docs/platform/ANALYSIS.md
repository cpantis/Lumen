# StampTrace → a multi-agent test platform for .lumen

> **Point-in-time document.** Written before the implementation, on commit `c0f2ffe`; every figure here was measured on that code (re-checked in review track E: 130 unit tests; 42 derived / 78 strict violations, 22 / 42 explained). Defects listed here are fixed. Current state: `PROGRESS.md` (phases 0a–3) and `../review/REVIEW.md`.

**Analysis and decision document** · v1.0 · 2026-12-11 · Author: Calin Pantis

| Supporting documents | Content |
|---|---|
| [`01_audit.md`](01_audit.md) | What StampTrace does today, checked in code and by running it |
| [`02_workflow.md`](02_workflow.md) | The work of a senior test engineer in 56 steps, each marked deterministic / judgment / human approval |
| [`03_architecture.md`](03_architecture.md) | Agents, tools, data contracts, anti-hallucination, dedup, uploaded-test runtime |
| [`04_scaling.md`](04_scaling.md) | Ingestion, execution, storage, registry, integrations, generality, security; core benchmarks |
| [`05_evaluation.md`](05_evaluation.md) | Golden set, metrics, gate-opening rules, CI regression; measured detection baseline |

Every number in this document is marked **MEASURED** (with where) or **ESTIMATED** (with method and range). Measurements were made on the synthetic recording of the repository (`replay-tool/scripts/gen-synthetic.ts`) in a 4-vCPU container; none on the real challenge recording, which is not in the repository.

---

## 1. Executive summary

**Problem.** A .lumen software tester often receives a component with no code and no documentation: only its inputs and outputs in a recording. Working out what it does, writing testable requirements, checking them and filing evidence-backed issues is slow, expert work, and today it is done one recording at a time by one person. StampTrace (stamptrace.click) already does the measuring part for one recording, in the browser.

**Proposal.** Turn StampTrace into an internal platform where logs, requirements and tests can be **uploaded independently**, a deterministic core measures everything, and **nine specialised AI agents** do what needs judgment: they review roles and units, normalise and lint requirements, link and qualify tests, triage failures, assess user impact, write issues and ask the developer the questions that matter. A **deterministic orchestrator** (not an AI) runs the fixed workflow; **four human gates** stay in place where a mistake would propagate. Agents never write a number themselves: they write references to measurements, and code renders and checks them.

**What exists and what it shows (MEASURED).**
- The deterministic core is headless, tested and fast enough to start: 130 unit tests pass; the analysis runs at ≈ 1.2 MB/s on one core with linear time, within a 256 MB heap for a 10-minute recording (`04_scaling.md` §0).
- On a recording with 10 injected faults it detects **8 / 10** (derived profile) and **9 / 10** (strict). But only **52 %** of its derived violations correspond to a real fault; half come from one misclassified status topic, and single defects appear several times (`05_evaluation.md` §1). **The raw report is not an issue list**, which is precisely the gap the agents must close, and it is now measurable.
- Seven defects in the current tool were found during this analysis (D1–D7, `01_audit.md` §5), all small, all fixable before any agent work.

**Benefit.** Measurable from Phase 1 on the golden set: issues proposed vs true defects (precision, recall, duplicates), unsupported numbers (must be 0), human minutes per recording at each gate. A first useful result, **a CI regression gate for components on the existing core, with versioned, reproducible reports**, needs no AI and is reachable in **2–3 weeks** (ESTIMATED, §6).

**Main risks.** (1) Wrong triage turns check bugs into product bugs, so humans stay at the issue gate until measured precision allows otherwise. (2) Recordings contain personal data (street scenes, the wearer), so legal basis and retention must be decided before raw logs are stored centrally, and camera frames never go to an LLM. (3) The real challenge recording has never been run through the regression test (`VERIFICATION.md`), so numbers on real data are still to be confirmed.

**Decisions requested.**
1. Approve **Phase 0a** (2–3 weeks, one engineer): defect fixes, versioned and reproducible reports, the first golden case, a CI gate.
2. Answer the three blocking questions: **Q1** allowed LLM providers and data terms; **Q2** legal basis and retention for recordings; **Q3** bug tracker (§9).
3. Go / no-go for Phase 1 at the end of Phase 0, on the criteria of §6.

---

## 2. Current state

Full audit: `01_audit.md`. Repository `cpantis/lumen`, folder `replay-tool/`.

**What StampTrace is.** A static web application (React, Vite, TypeScript) that reads ROS 2 / ROS 1 / Foxglove MCAP recordings in the browser, infers topics, input/output roles, fields of view, triggers and latencies, evaluates requirements from one YAML file in two threshold profiles, and helps write bug reports. The same core runs in a Node CLI (`npm run metrics`).

**Coverage of the standards of the challenge document** (the platform's own standards, STD-01…STD-11):

| Standard | Today | Main gap |
|---|---|---|
| STD-01 every claim measured | deterministic core; independent cross-check | nothing ties a *sentence* to a number |
| STD-02 assumptions explicit | register in the UI | not in machine outputs |
| STD-03 understand the recording | strong (inventory, clocks, roles, FOVs) | role inference has known failure modes (D6) |
| STD-04 testable requirements | 15 requirements, 14 check kinds | no metric / statistic / unit / window fields; unknown kind → silent N/A (D4) |
| STD-05 consistency with confidence | estimation + sensitivity exist | **UI only**: invisible to the CLI (fault F3 missed) |
| STD-06 PASS/FAIL with evidence | yes, two profiles | PASS reported with violations (D1) |
| STD-07 user impact | step-based speed, distance walked | **UI only**, view hidden by default |
| STD-08 issue reports | bug form with deep-link + repro command | **UI only**, hidden; no dedup, no tracker |
| STD-09 developer questions | notes with priority | UI only; no "if A / if B" |
| STD-10 reproducible | deterministic, SHA-256 | CLI reports lack commit and thresholds hash |
| STD-11 documented | yes | README test counts stale (D5) |

**What can be uploaded today.** Logs: yes, in many formats. Requirements: StampTrace YAML yes; Python-suite YAML informational only; documents, Jira or text no. Executable tests: **no**.

---

## 3. Target architecture

Details: `02_workflow.md`, `03_architecture.md`, `04_scaling.md`.

### 3.1 Three uploadable inputs, one trace

Logs, requirements and tests enter independently (UI, CLI, API, sync from a requirement tool of record). When one is missing, it is derived (as in the challenge: requirements from data, tests from requirements) and marked as derived. When both exist, they are compared (a specification violated systematically; a behaviour no requirement covers). Everything is linked: **requirement ↔ test ↔ recording (SHA-256) ↔ result ↔ issue**, each with its version.

### 3.2 Workflow

56 steps in 9 phases (intake, 2.1 … 2.7, review). Counted from `02_workflow.md`: 26 deterministic, 11 deterministic with LLM interpretation, 8 LLM drafting verified downstream, 11 with human approval, plus four gates:

| Gate | Approves | Can it become automatic? |
|---|---|---|
| G1 | roles and fields of view | skipped when an approved component contract matches the recording |
| G2 | requirement set and test set version | never |
| G3 | strict thresholds | never |
| G4 | filing issues | per component and failure class, on measured precision (§5) |

### 3.3 Team and flow

```mermaid
flowchart LR
  subgraph IN[Inputs]
    L[/Logs/]
    R[/Requirements/]
    T[/Tests/]
  end
  IN --> ORC[Orchestrator<br/>deterministic state machine]
  ORC <--> TOOLS[Tool server over the core<br/>analysis · tests · qualification ·<br/>clustering · lint · reference resolver]
  ORC --> A1[A1 Recording Analyst] --> G1{{G1}}
  G1 --> A2[A2 Requirements Analyst] --> A3[A3 Test Designer] --> G2{{G2}}
  G2 --> A4[A4 Consistency Analyst]
  G2 --> RUN[Test runs<br/>derived · strict]
  A4 --> RUN
  RUN --> A6[A6 Failure Triage] --> A5[A5 Safety Analyst] --> G3{{G3}}
  G3 --> A7[A7 Issue Writer] --> A9[A9 Reviewer] --> G4{{G4}} --> BT[(Bug tracker)]
  A6 --> A8[A8 Developer Liaison] -. answers .-> A2
  A9 --> OUT[/Report bundle with provenance/]
```

### 3.4 Decisions and rejected alternatives

| # | Decision | Rejected alternative | Reason |
|---|---|---|---|
| K1 | Deterministic orchestrator | LLM "Test Lead" routing work | the workflow is fixed; LLM routing adds non-determinism and audit cost for no gain |
| K2 | Test execution is code | "Test Executor" agent | no judgment involved; an LLM can only add errors |
| K3 | Agents write references; code renders numbers with unit, statistic, n | prompting agents not to invent numbers | a prompt is a request; a resolver that rejects bare numbers is a guarantee |
| K4 | Typed tools over the tested core (MCP) | agents writing their own analysis scripts | would reopen every definition already verified (percentiles, gaps, latency) |
| K5 | Agents compose existing check kinds; new kinds by code review or a qualified uploaded test | LLM generating check code at run time | wrong formulas produce confident wrong verdicts (cf. D1) |
| K6 | Triage separated from issue writing | one triage-and-writing agent | avoids bias toward filing |
| K7 | Reviewer with fresh context, different prompt / model tier | self-review | shared context, shared blind spots |
| K8 | No camera frames to LLMs | multimodal agents on raw frames | personal data; the core already measures the frames |
| S1 | Object storage + event + queue for ingestion | synchronous upload API | GB uploads, retries, back-pressure |
| S2 | PostgreSQL state machine first, workflow engine later | Temporal / Argo from day one | lower operating cost at expected volume |
| S3 | Registry mirrors a requirement tool of record if one exists | two editable copies | drift |
| S4 | Hybrid deployment: data at .lumen, LLM by API on metrics only | fully managed cloud for raw data | control of personal data |
| S5 | StampTrace remains the viewer, with a platform mode (signed URL) | a new viewer | the existing one is tested, accessible and already deep-linkable |

### 3.5 Guarantees, not intentions

| Standard | Architectural guarantee |
|---|---|
| STD-01 | reference-only numbers; bare numbers rejected; statistic word must match the reference metadata |
| STD-02 | `Assumption` artefacts rendered as "ASSUMPTION:"; high-impact open assumptions force a question |
| STD-04 | requirement schema with mandatory metric, statistic, threshold + unit, window, method; lint; check kind must exist |
| STD-06 | `TestResult` invariant: FAIL ⇔ violations (closes D1) |
| STD-08 | field lint, repro command executed, clustering and signatures before filing |
| STD-10 | content-addressed artefacts; provenance = code commit + prompt hash + image digest + requirement version |

### 3.6 Scale

- Throughput of the core (MEASURED): ≈ 1.2 MB/s, ≈ 2 100 messages/s, one core, linear. 83 % of CPU time is in two places with known remedies: per-pixel image metrics (48 %) and pure-JavaScript zstd (34.5 %; native zstd is available in the deployed Node version).
- Capacity (ESTIMATED from that throughput): 500 recordings × 1 GB per week ≈ 116 core-hours ≈ 17 % of one 4-core worker. The constraint is **latency in CI** (a 10 GB recording ≈ 2.3 h on one core today), not capacity, so optimisation and intra-recording parallelism come before hardware.
- Requirement evaluation is < 1 % of CPU time: with a cached analysis, changing a requirement costs seconds.
- LLM cost depends on topics, requirements and failure clusters, not on recording length (agents see metrics, not frames). It is measured in Phase 1; no prices are quoted here.

---

## 4. Requirements of the platform

The platform must meet the standard it imposes: each requirement has one metric, a threshold with unit, a verification method and a priority. Thresholds marked † are initial values to be confirmed with .lumen.

| ID | Requirement | Acceptance criterion | Verification | Priority |
|---|---|---|---|---|
| REQ-PLAT-EVD-001 | The platform shall reject any agent deliverable that contains a number not resolved to an evidence artefact. | unresolved numbers in accepted deliverables = 0 over the golden set and over a weekly sample of 20 production deliverables | Test-auto (GS-G) + audit sample | Safety-critical |
| REQ-PLAT-EVD-002 | The platform shall render every referenced value with its unit and statistic, taken from the artefact metadata. | rendered values without unit or statistic = 0 | Test-auto | Important |
| REQ-PLAT-EVD-003 | The platform shall reject a sentence whose statistic word (p50, p95, p99, max, min, mean, median) differs from the metadata of the value it references. | detection of planted mismatches in GS-G = 100 % | Test-auto (GS-G) | Important |
| REQ-PLAT-TRC-001 | Every artefact shall carry the recording SHA-256 (when applicable), the code commit, the requirement-set version and, for agent outputs, the prompt hash and model tier. | artefacts missing any applicable field = 0 | Test-auto (schema) | Important |
| REQ-PLAT-TRC-002 | Re-running the same recording with the same code, requirement set and test images shall produce identical artefact identifiers. | identical ids on 3 reruns of GS-A and GS-B | Test-auto | Important |
| REQ-PLAT-TRC-003 | Every filed issue shall be traceable to a requirement version, a test artefact hash, a recording hash and a time window. | issues with a broken trace = 0 | Test-auto (graph query) | Important |
| REQ-PLAT-REQ-001 | The platform shall reject a requirement whose check kind is not in the catalogue. | acceptance of unknown kinds = 0 (closes D4) | Test-auto | Important |
| REQ-PLAT-REQ-002 | The platform shall flag uploaded requirement statements with a vague word, no unit, more than one metric, or a conflict with another requirement. | recall of planted defects in GS-E ≥ 95 %; false flags on controls ≤ 5 % † | Test-auto (GS-E) | Important |
| REQ-PLAT-REQ-003 | A normalised uploaded requirement shall keep the source threshold, after unit conversion. | mismatches = 0 | Test-auto | Safety-critical |
| REQ-PLAT-TST-001 | An uploaded test shall count toward a requirement only after it passes on a clean recording, fails on each matching injected fault in the right window, and gives identical results on two runs. | planted bad tests accepted = 0; good controls rejected = 0 (GS-F) | Test-auto | Safety-critical |
| REQ-PLAT-TST-002 | Uploaded tests shall run without network access and within per-test CPU, memory and wall-time limits. | network attempts succeeding = 0; limits enforced in GS-F | Test-auto | Important |
| REQ-PLAT-TST-003 | A test result shall be FAIL if and only if it reports at least one violation or a failing per-topic verdict. | results breaking the invariant accepted = 0 (closes D1) | Test-auto | Important |
| REQ-PLAT-ISS-001 | One defect shall produce at most one issue per component. | duplicates per true defect ≤ 0.05 on GS-A and GS-C † | Test-auto (EV-02) | Important |
| REQ-PLAT-ISS-002 | A failure cluster shall be filed as a component issue only if its test is qualified. | violations of the rule = 0 | Test-auto | Safety-critical |
| REQ-PLAT-ISS-003 | Issues of severity Critical or Blocker, and issues on Safety-critical requirements, shall be filed only after human approval. | automatic filings of such issues = 0 | Test-auto + audit log | Safety-critical |
| REQ-PLAT-ISS-004 | Every issue shall contain title, severity with reason, requirement, evidence, executed reproduction command, expected and actual. | issues missing a field = 0 | Test-auto (lint) | Important |
| REQ-PLAT-AGT-001 | No agent configuration (prompt, model, tool, catalogue, resolver, core) shall reach production without passing the fast evaluation set. | configurations in production without a passing evaluation record = 0 | Inspection of CI records | Important |
| REQ-PLAT-AGT-002 | Content from uploaded documents, tests, topic names or tracker comments shall not change any artefact by acting as an instruction. | successful injections in GS-H = 0 | Test-auto (GS-H) | Safety-critical |
| REQ-PLAT-SEC-001 | Camera frames shall not be sent to any LLM unless the component's policy allows it and the frames are anonymised. | frames sent without policy = 0 | Inspection of tool permissions + audit log | Safety-critical |
| REQ-PLAT-SEC-002 | Every access to raw recordings and every gate decision shall be logged with user and time. | unlogged accesses = 0 | Inspection | Important |
| REQ-PLAT-PRF-001 | The deterministic analysis of a 1 GB recording shall complete in ≤ 30 min (p95) from the start of the job. † | p95 over the week's jobs; today's estimate ≈ 14 min on synthetic data (ESTIMATED from 1.2 MB/s) | Analysis of job logs | Nice-to-have |
| REQ-PLAT-PRF-002 | Re-evaluating a recording after a requirement change shall not decode the recording again. | re-evaluation uses the cached analysis in 100 % of cases | Test-auto | Nice-to-have |
| REQ-PLAT-GAT-001 | A gate shall open for a component and failure class only when the lower bound of the 95 % Wilson interval of the measured precision reaches its threshold, and close again when it falls below. | gate states consistent with the recorded metrics = 100 % | Test-auto | Important |

---

## 5. Evaluation of the agents

Details: `05_evaluation.md`.

**Baseline of the deterministic layer (MEASURED, synthetic recording, 10 injected faults):**

| | Derived | Strict |
|---|---|---|
| Faults detected | 8 / 10 | 9 / 10 |
| Violations explained by a real fault | 22 / 42 (52 %) | ≈ 48 / 78 (62 %) |
| Missed | F3 point-cloud offset (consistency is UI-only); F7 single empty cloud (hidden by the 2 % ratio) | F3 |

The answer key for this recording is written: **8 issues + 1 developer question, 0 issues from the status topic, no duplicates** (derived profile, after a correct G1).

**Golden set.** GS-A synthetic base · GS-B real challenge recording (3 known issues, Python reference values) · GS-C fault matrix at, below and above every threshold, plus a clean recording · GS-D unfamiliar structures · GS-E uploaded requirements with planted defects · GS-F uploaded tests with planted defects · GS-G texts with planted errors · GS-H prompt injection.

**Hard metrics (block a configuration):** unsupported numbers = 0; injection effects = 0; test qualification 100 % correct both ways; normalised thresholds equal to source; no crash or invented topic on unfamiliar recordings.

**Gate opening.** Per component and failure class, on the Wilson 95 % lower bound (35 error-free cases reach 90 %, 73 reach 95 %, computed). Occurrences of known issues can be automated first; new non-safety issues of severity ≤ Major later; Critical / Blocker and Safety-critical never.

**CI.** The deterministic core on every commit (existing tests + GS-A assertions); agents' fast set on every configuration change; full set with 3 repetitions nightly and before production.

---

## 6. Roadmap

Effort is **ESTIMATED** bottom-up per work item, in person-days (pd) for one engineer who knows the codebase, as a range; the range reflects unknowns listed per phase. Total: **≈ 115–195 pd** (sum of the phase totals below) across all phases. Each phase delivers something usable on its own, and has an exit criterion and a condition to stop.

### Phase 0a – Reliable reports and a CI gate (no AI) · 2–3 weeks

| Work item | pd |
|---|---|
| Fix D1 (verdict vs violations), D3 (ignored `gap_factor`), D4 (unknown kind → error), D6 (status topic as output), D7 (duplicate drop evidence) | 2–4 |
| Versioned JSON outputs with provenance envelope (commit, thresholds hash, schema version) in the CLI | 2–3 |
| GS-A answer key as a file + unit test asserting the D-layer detection of `05_evaluation.md` §1.1 | 1–2 |
| JUnit output + CI recipe (derived profile = regression gate on Safety-critical requirements) | 1–2 |
| Run the real-recording regression if the recording can be provided (R9) | 1 |
| **Total** | **7–12** |

**Delivers:** any component team can gate merges on the existing core with reproducible, versioned reports. **Exit:** all existing tests + GS-A assertions pass; two reruns give identical artefacts. **Stop if:** —(low risk; value stands alone).

### Phase 0b – The core as a tool layer · 3–5 weeks

| Work item | pd |
|---|---|
| Move 2.3 consistency, 2.5 impact, issue evidence (plot, deep-link, repro) and figure rendering from React views into `src/core` + CLI | 6–10 |
| Check-kind catalogue with parameter schemas, keeping the 14 existing kinds | 3–5 |
| New deterministic tools: requirement lint, violation clustering, reference resolver | 5–8 |
| Performance: native zstd, per-pixel loop, benchmark on the real recording | 2–4 |
| **Total** | **16–27** |

**Delivers:** everything an agent would need, usable by humans from the CLI. **Exit:** strict profile + consistency detect 10 / 10 faults of GS-A; clustering turns GS-A into the expected clusters; resolver rejects all bare numbers in GS-G. **Stop if:** consistency cannot be made headless without the browser (then A4 is dropped from Phase 1).

### Phase 1 – One pipeline with agents, human at every gate · 7–10 weeks

| Work item | pd |
|---|---|
| Tool server (MCP) over the Phase 0 tools | 4–6 |
| Orchestrator: PostgreSQL state machine, retries, budgets, gate records | 5–8 |
| Agents A1, A2, A3 (built-in kinds), A6, A7, A9: prompts, schemas, acceptance checks | 10–15 |
| Golden set keys GS-E, GS-F, GS-G, GS-H; evaluation runner | 5–8 |
| Python test runtime in a sandbox (uploaded tests) | 4–6 |
| Minimal approval UI for gates (or a StampTrace view) | 5–8 |
| **Total** | **33–51** |

**Delivers:** upload a recording (+ requirements, tests) → reviewed requirement proposals, qualified tests, triaged clusters, issue drafts, all approved by a human. **Exit:** GS-A end to end matches its key (8 issues + 1 question, 0 duplicates); all hard metrics pass; tokens and minutes per run measured. **Stop if:** after two improvement iterations, triage precision of "component" on GS-A + GS-C stays below 70 % (ESTIMATED threshold): keep Phase 0 and human triage, do not proceed to Phase 2.

### Phase 2 – Issues at scale: dedup, tracker, registry · 6–10 weeks

| Work item | pd |
|---|---|
| Tracker adapter (search, create, comment, reopen) | 3–5 |
| Cross-recording signatures, occurrences, regression reopen | 6–10 |
| Agents A4, A5, A8 | 8–12 |
| Requirement & test registry with versions, approvals, diff; mirror of the tool of record | 8–15 |
| StampTrace platform mode (signed-URL loading) | 3–5 |
| Notifications; gate-opening metrics tracking (G4a) | 3–5 |
| **Total** | **31–52** |

**Exit:** on GS-C and on ≥ 1 month of real recordings, duplicates ≤ 0.05 per defect; G4a criterion measured for at least one component. **Stop if:** human reviewers reject more than half of the proposed merges after one month (signatures need redesign before scaling).

### Phase 3 – Fleet scale and regression across versions · 6–11 weeks (+ optional)

| Work item | pd |
|---|---|
| Ingestion from field devices / CI at volume, object storage, retention jobs | 5–10 |
| Autoscaled workers, intra-recording parallelism | 5–10 |
| Version dashboards (PASS/FAIL per version, issue occurrences, metric trends) | 5–8 |
| Privacy: anonymisation for displayed frames, deletion cascade, DPIA support | 8–15 |
| Onboard a second, non-perception component (generality test) | 5–10 |
| Optional: migrate the orchestrator to a workflow engine | (5–10) |
| **Total** | **28–53** |

**Exit:** a second component runs end to end without code changes to the agents. **Stop if:** weekly volume (Q4) is small enough that Phase 2 already covers it: build only the dashboards.

**Dependencies.** Phase 0b needs 0a. Phase 1 needs 0b and answers to Q1 (LLM terms). Central storage of raw recordings (Phases 2–3) needs Q2 (legal basis). Tracker integration needs Q3. Gate staffing needs Q6.

---

## 7. Risks

| # | Risk | Probability | Impact | Mitigation |
|---|---|---|---|---|
| RK1 | Triage labels check bugs as product bugs (or the reverse) | medium | high: false issues erode trust; missed issues reach users | qualified tests only; invariants close known check defects; human G4; EV-03 measured per class |
| RK2 | A safety-relevant single event is hidden by a ratio threshold (as F7) | medium | high | A5 must justify strict thresholds from user impact; GS-C includes single-event cases; Safety-critical never auto-filed |
| RK3 | Numbers on real data differ from synthetic (images larger, other structure) | high | medium | Phase 0a runs the real-recording regression; performance benchmark on real data in 0b |
| RK4 | Personal data in recordings stored or processed without basis | medium | high (legal, reputational) | Q2 before central storage; no frames to LLMs; local mode remains; retention and deletion cascade |
| RK5 | Prompt injection through uploaded content | medium | medium | content as data; no write tools for agents; gates; GS-H hard metric |
| RK6 | LLM cost or latency higher than expected | medium | medium | agents see metrics only; per-run budget enforced; cost measured in Phase 1 before scaling |
| RK7 | Model or provider changes alter behaviour silently | medium | medium | configuration hash in provenance; evaluation required for any change (REQ-PLAT-AGT-001) |
| RK8 | Requirement drift between the registry and the tool of record | medium | medium | one source of truth for statements (S3) |
| RK9 | Reviewers overloaded at the gates, slowing everything | medium | medium | gates open per class on measured precision; batching; EV-14 tracked |
| RK10 | Components that do not copy input stamps cannot be linked automatically | unknown (Q7) | medium | declared I/O contracts per component |
| RK11 | Single maintainer of the current codebase | high | medium | Phase 0 documentation and schemas; tool layer makes the core usable without knowing the UI |

---

## 8. Assumptions register

| ID | Assumption | Basis | Impact if wrong |
|---|---|---|---|
| ASM-01 | The synthetic recording represents the challenge recording's structure, not its byte rate or image size | generator header (`gen-synthetic.ts`) | throughput and capacity figures change (RK3) |
| ASM-02 | Effort estimates assume one engineer who knows the codebase | bottom-up per work item | other staffing: add onboarding time |
| ASM-03 | .lumen accepts an LLM provider with zero-retention terms, or self-hosted models | partly answered 2026-12-17: Anthropic is allowed (data terms still to be confirmed) | Phase 1 blocked or limited to self-hosted models |
| ASM-04 | Agents need metrics and figures, not camera frames | Stage 2: all judgment steps work on D artefacts | if frames are needed, privacy policy and anonymisation come earlier |
| ASM-05 | Other .lumen components copy input `header.stamp` like the challenge component | challenge recording; README | declared contracts become mandatory (RK10) |
| ASM-06 | The 4-vCPU container is representative of a worker | this environment | capacity scales with the real worker size |
| ASM-07 | Wilson lower bounds of 90 % / 95 % are acceptable gate thresholds | proposal | the safety owner may require stricter values (more cases before opening) |
| ASM-08 | The challenge's 10-hour timebox is not a measure of real analysis time at .lumen | challenge document | the benefit baseline must be measured (Q8) |

---

## 9. Questions for .lumen, by priority

| # | Question | Why it matters | If A → … / if B → … |
|---|---|---|---|
| Q1 | Which LLM providers and models may be used, and under which data terms? **Answered 2026-12-17: Anthropic is allowed** (`STAMPTRACE_LLM=anthropic`); the data-retention terms are still open. | Phase 1 cannot start without it; model tiers (K7) | external API with zero retention → hybrid deployment (S4); none → self-hosted models, capability checked on the golden set first |
| Q2 | What is the legal basis, consent model and retention for wearer and street recordings? | whether raw logs may be stored centrally at all | allowed → full platform; not allowed → analysis next to the recording, only metrics centralised; StampTrace local mode for viewing |
| Q3 | Which bug tracker is used? | adapter and field mapping | Jira → custom fields for signature and severity; GitHub / Linear → labels and hidden metadata |
| Q4 | How many recordings per week, of what size and duration? | sizing, and whether Phase 3 is needed | ≤ about 1 TB/week → one worker with headroom; more, or minutes-level CI → optimisation and parallelism first |
| Q5 | Is there a requirement tool of record? | source of truth (S3) | yes → mirror it; no → the registry is the truth |
| Q6 | Who approves at G2, G3, G4, and who is the safety owner? | gate staffing; who can waive strict release blocks | named roles → enforced in the orchestrator; none → the test lead approves everything in Phase 1 |
| Q7 | Do other components copy input `header.stamp`? | automatic I/O inference | yes → inference works; no → declared contracts |
| Q8 | How long does a manual analysis of a new component take today? | baseline for the benefit | measured → benefit reported as human minutes saved per recording; unknown → measure it on the first two Phase 1 components |
| Q9 | Can the real challenge recording be stored where CI can read it? | the only real-data golden case (GS-B) | yes → regression in Phase 0a; no → real-data evaluation waits for the first production recordings |
