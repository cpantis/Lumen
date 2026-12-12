# Stage 3 – Multi-agent architecture

> **Point-in-time document.** Written before the implementation, on commit `c0f2ffe`; every figure here was measured on that code (re-checked in review track E: 130 unit tests; 42 derived / 78 strict violations, 22 / 42 explained). Defects listed here are fixed. Current state: `PROGRESS.md` (phases 0a–3) and `../review/REVIEW.md`.

Input to the analysis *StampTrace → multi-agent test platform for .lumen* (`PROMPT_platform_analysis.md`). Builds on `01_audit.md` (findings D1–D5, risks R1–R9) and `02_workflow.md` (steps 0.1–8.4, gates G1–G4).

This is a design, not code. Nothing in it has been built or measured yet; where it relies on existing code, the file is named.

---

## 1. Key decisions

Each decision lists the rejected alternative and why.

| # | Decision | Rejected alternative | Why |
|---|---|---|---|
| K1 | **The orchestrator is a deterministic workflow engine** running the step graph of Stage 2 (a state machine over versioned artefacts). LLM agents are workers called by it. | An LLM "Test Lead" agent that plans and routes | The workflow is known and fixed (Stage 2); LLM routing adds non-determinism, cost and an audit problem (STD-10) for no gain. Planning freedom is needed *inside* a step (e.g. which relation to check), not *between* steps. |
| K2 | **The test executor is code, not an agent.** | "Test Executor" agent from the prompt's list | Running checks has no judgment in it (Stage 2: 4.4, 4.5, 5.5 are D). An LLM there can only add errors. |
| K3 | **All numbers come from an Evidence Store; agents write references, not numbers** (§5). | Asking agents in the prompt not to invent numbers; post-hoc LLM fact-checking | A prompt is a request, not a guarantee. A resolver that rejects any unreferenced number is a guarantee (STD-01) and costs a regex and a lookup. |
| K4 | **Agents get typed tools over the existing core (`src/core`), exposed as a tool server** (MCP or equivalent), never raw files. | Agents writing and running their own analysis scripts | The core is already tested (130 unit tests, independent cross-check, audit §1). Ad-hoc scripts would re-open every definition the audit found settled (percentiles, gap rule, e2e vs processing). |
| K5 | **Agents may only compose existing check kinds**; a new kind is a code change through review, or an uploaded test that passes qualification. | LLM generating check code at run time | A wrong formula in generated code produces confident wrong PASS/FAIL. The audit shows how subtle this is (D1). Qualification by fault injection (Stage 2: 4.2) is the gate for any new check. |
| K6 | **Triage and issue writing are separate agents.** | One "Triage & Issue Writer" (prompt's list) | The agent that decides "is this a real component bug?" should not be the one whose output is an issue. Separation reduces the bias toward filing, and lets triage run on every FAIL while the writer runs only on approved candidates. |
| K7 | **The Reviewer runs with a fresh context and a different prompt (and ideally a different model tier)** and can reject. | Self-review by the producing agent | Shared context means shared blind spots (Stage 2: 8.2). |
| K8 | **Agents never see camera frames by default**; they see metrics, metadata and rendered figures that passed the privacy policy (Stage 2: 0.4). | Multimodal agents on raw frames | Recordings contain faces and number plates; frames are rarely needed for judgment — the D layer already measures them. Exception per component, per policy, logged. |

---

## 2. Team

Nine LLM agents, one deterministic orchestrator, one deterministic tool layer.

| | Role | Stage 2 steps | Kind |
|---|---|---|---|
| **ORC** | Orchestrator | all transitions, gates G1–G4, retries, budgets | deterministic |
| **TOOLS** | Tool server over `src/core` + runners | all D steps | deterministic |
| A1 | Recording Analyst | 1.4 (units), 1.5/1.6 review, 1.7 captions, 1.9 | LLM |
| A2 | Requirements Analyst | 0.2 (proposal), 2.5, 2.6 (semantic), 2.8, 2.9, 2.10 | LLM |
| A3 | Test Designer | 2.2 (tie-breaks), 2.7 (proposal), 4.1, 4.3 (spec) | LLM |
| A4 | Consistency Analyst | 3.1, 3.2, 3.6 | LLM |
| A5 | Safety Analyst | 5.3, 5.4, 6.4 (severity input) | LLM |
| A6 | Failure Triage Analyst | 4.6, 4.7 (cause label) | LLM |
| A7 | Issue Writer | 6.2 (merge explanation), 6.3, 6.6 | LLM |
| A8 | Developer Liaison | 7.2, 7.3 (proposal of change set) | LLM |
| A9 | Reviewer | 8.2, and on demand after any J step | LLM |

Agents from the prompt's list that were **removed or changed**: Orchestrator / Test Lead → deterministic (K1); Test Executor → code (K2); Triage & Issue Writer → split (K6); Consistency Verifier → narrowed to *analyst* (the computation is D).

A4 is optional per component: it runs only when the component's registry entry declares at least one consistency relation (§4.3) or A1 finds outputs of more than one kind in a FOV.

---

## 3. Flow

```mermaid
flowchart TD
  U[/"Upload / CI / device sync:<br/>log + optional requirements + tests"/] --> I0[ORC · intake 0.1–0.5<br/>hash · format · privacy policy]
  I0 --> K{same hash + code + requirement version<br/>already processed?}
  K -- yes --> R0[reuse results]
  K -- no --> T1[TOOLS · inventory, rates, clocks,<br/>content, roles, FOVs, timing]
  T1 --> A1[A1 Recording Analyst<br/>units · role/FOV review · captions]
  A1 --> G1{{G1 human: roles & FOVs<br/>skipped if component contract matches}}
  G1 --> A2[A2 Requirements Analyst<br/>normalise uploaded · lint · derive · compare]
  A2 --> A3[A3 Test Designer<br/>map tests · spec missing checks]
  A3 --> Q[TOOLS · qualify tests<br/>fault injection 4.2]
  Q --> G2{{G2 human: requirement set + test set version}}
  G2 --> A4[A4 Consistency Analyst<br/>relations · estimates via TOOLS]
  G2 --> RUN1[TOOLS · run derived profile]
  A4 --> RUN1
  RUN1 --> CL[TOOLS · cluster violations]
  CL --> A6[A6 Failure Triage<br/>component / check / requirement / data]
  A6 --> A5[A5 Safety Analyst<br/>impact · classes · strict proposal]
  A5 --> G3{{G3 human: strict thresholds}}
  G3 --> RUN2[TOOLS · run strict profile + compare]
  RUN2 --> CL2[TOOLS · cluster + signature + tracker search]
  CL2 --> A7[A7 Issue Writer<br/>new issue or occurrence]
  A7 --> G4{{G4 human: file to tracker}}
  G4 --> TR[(Bug tracker)]
  A1 & A2 & A4 & A6 --> A8[A8 Developer Liaison<br/>questions with branches]
  A8 -. answers .-> A2
  A7 & A8 --> A9[A9 Reviewer<br/>fresh context]
  A9 -- reject --> A7
  A9 --> PK[TOOLS · ref resolver · repro check · package]
  PK --> OUT[/"Report bundle + issues + questions<br/>with provenance"/]
```

**Every arrow out of an LLM agent passes through three deterministic checks before the next step starts:** JSON schema validation, reference resolution (§5), and the step's acceptance criterion (§4). A failure is returned to the agent with the error, at most twice; then the step is escalated to a human with the agent's last output and the errors.

**Gate behaviour.** A gate approves a specific artefact version. ORC records an `Approval` (§6). Any later change to that artefact creates a new version and re-opens the gate *only for the changed items* (diff shown). G1 is skipped when the component's approved I/O contract matches the recording's topic fingerprint exactly; any mismatch re-opens it.

---

## 4. Agent cards

Format per agent: purpose · inputs · tools · must not · output · acceptance (checked by code) · verified by.

Tool names refer to §4.10. "Refs only" means every number in its text is a reference (§5).

### 4.1 A1 – Recording Analyst

- **Purpose.** Turn the D analysis of a recording into a reviewed understanding: units, roles, FOVs, figure captions, section 2.1.
- **Prompt summary.** "You are a senior test engineer seeing this recording for the first time. You only know what the tools return. Confirm or challenge each inferred role and FOV with the evidence given; propose units only from value ranges, encoding and physical plausibility, and write each as an assumption with its basis. Mark anything you cannot support as unknown."
- **Inputs.** `Inventory`, `RoleClaim[]`, `FovGroup[]`, `ContentStats`, `ClockStats`, component registry entry (if known).
- **Tools.** `recording.inventory`, `recording.stats`, `recording.content`, `recording.roles(overrides)`, `recording.fovs`, `figures.render`, `assumptions.add`, `questions.propose`.
- **Must not.** Change a role without citing a D evidence item; state a unit without an `Assumption`; read frames (K8).
- **Output.** `RecordingReview { role_decisions[], fov_decisions[], units[], figure_captions[], anomalies_commented[], section_2_1_text }`.
- **Acceptance.** Every topic has a role decision; every role change has ≥ 1 evidence ref; every numeric field has a unit or an assumption ref; text passes the resolver.
- **Verified by.** G1 (human) for low-confidence roles; A9 for the text.

### 4.2 A2 – Requirements Analyst

- **Purpose.** Produce one requirement set per component version that meets STD-04, from uploaded sources and from the data.
- **Prompt summary.** "Normalise each source statement into one requirement with exactly one metric, one statistic, one threshold with unit, one window and one verification method. Keep the source passage next to your version. Never strengthen or weaken a source threshold. Flag vague, compound, unit-less, conflicting or duplicate statements with a proposed rewrite. Where no requirement exists for a measured behaviour, propose a derived one using the stated margin rule."
- **Inputs.** `RequirementSource[]` (uploaded), current registry version, `Timing`, `ContentStats`, `CheckKind` catalogue.
- **Tools.** `doc.passage(source_id, span)`, `req.lint`, `req.registry.get`, `req.derive_baseline(recording, set, margin_rule)` (wraps `regenerateDerived`, `src/core/requirements.ts:438`), `checks.kinds`, `questions.propose`.
- **Must not.** Invent a threshold for an uploaded requirement; mark a requirement Test-auto if no check kind can evaluate it; edit the approved registry directly (proposals only).
- **Output.** `RequirementProposal { requirements[] (origin uploaded|derived), quality_findings[], conflicts[], uncovered_behaviour[], unmapped_source_statements[] }`.
- **Acceptance (code).** `req.lint` returns no error; every uploaded requirement has `source.passage_ref`; every Test-auto requirement names an existing `check.kind` with valid params (this closes audit D4: unknown kind is an error, not N/A); thresholds of uploaded requirements equal the source value after unit conversion.
- **Verified by.** G2 (human); A9 samples normalisations against passages.

### 4.3 A3 – Test Designer

- **Purpose.** Ensure every Test-auto requirement has at least one qualified test.
- **Prompt summary.** "Link each uploaded test to the requirement(s) it verifies, from its code and description. For each requirement without a test, write a check specification using only catalogue check kinds. If no kind fits, open a 'new check kind needed' request with the exact metric definition; do not write code."
- **Inputs.** `TestSource[]`, approved or proposed requirements, `CheckKind` catalogue, fault library.
- **Tools.** `tests.inspect(test_source)` (static: entry point, declared requirement ids, runtime), `checks.kinds`, `tests.spec_from_kind`, `tests.qualify(test_case, fault)`, `faults.list`.
- **Must not.** Generate executable code (K5); mark a test qualified without a `TestQualification` artefact; link a test to a requirement it does not measure.
- **Output.** `TestPlan { test_cases[] (origin uploaded|generated), links[] (TraceLink), uncovered_requirements[], new_kind_requests[] }`.
- **Acceptance (code).** Every Test-auto requirement has ≥ 1 linked `TestCase` with `qualification.status = qualified`, or appears in `uncovered_requirements` with a reason.
- **Verified by.** `tests.qualify` (D) for every test; G2 for links.

### 4.4 A4 – Consistency Analyst

- **Purpose.** Sub-challenge 2.3: decide which relations must hold, run the D estimation and evaluation, and state confidence.
- **Prompt summary.** "Choose relations from the component's approved relation list; propose a new one only as a formula over named fields with the physical reason. Use tools for every estimate and agreement value. State how much the result can be trusted, citing residuals, confidence intervals and sensitivity."
- **Tools.** `consistency.relations(component)`, `consistency.missing(recording, fov)`, `consistency.estimate(recording, fov, relation, params0)` (wraps `estimateCalibration`, `src/core/projection.ts:292`), `consistency.sensitivity`, `consistency.evaluate`, `figures.render(worst_frames)`.
- **Must not.** Report an agreement value not produced by `consistency.evaluate`; drop the uncertainty of an estimate.
- **Output.** `ConsistencyReport { relations_used[], estimates[] (value, ci, method), results[], worst_frames[], confidence_statement, proposed_requirements[] }`.
- **Acceptance (code).** Every estimate has a CI; every result references an evaluation artefact; proposed requirements pass `req.lint`.
- **Verified by.** A9; new relation types by G2. ⚠ No second implementation of the per-frame agreement exists (Stage 2: 3.5) — §9.

*Prerequisite:* the orchestration now in `src/views/ConsistencyView.tsx` moves to `src/core` + CLI (audit R3).

### 4.5 A5 – Safety Analyst

- **Purpose.** Sub-challenge 2.5: translate measurements into what the user experiences; classify requirements; justify strict thresholds; give the severity basis for issues.
- **Prompt summary.** "The user is blind or visually impaired, walking outdoors. Use only the impact table from the tools. Classify each requirement as Safety-critical, Important or Nice-to-have with one reason. For each strict threshold, write one line that cites an impact row. Never relax a Safety-critical requirement."
- **Tools.** `motion.speed(recording)` (wraps `estimateMotion`, `src/core/motion.ts:28`), `impact.table(timing, speeds)`, `req.registry.get`, `assumptions.add`.
- **Must not.** Use a speed or reaction time that is not a measured value or a registered assumption; propose a strict threshold looser than derived.
- **Output.** `SafetyAssessment { impact_table_ref, classes[], strict_profile_proposal[] (threshold, justification_ref) }`.
- **Acceptance (code).** Every strict value ≤ derived for upper bounds (≥ for lower bounds); every justification references an `ImpactRow`; every requirement has a class.
- **Verified by.** G3 (human; the safety owner for Safety-critical items).

### 4.6 A6 – Failure Triage Analyst

- **Purpose.** Decide, for every failure cluster, whether it is a component issue, a bug in the check, a wrong requirement, or a data/recording problem. The most important judgment in the pipeline (Stage 2, observation 2).
- **Prompt summary.** "For each cluster, state the most likely category and why, using only the evidence given. Ask for an independent re-computation when the value itself is in doubt. Check for known check defects first (verdict and violations disagree, a rule parameter ignored, one cause firing several requirements). When unsure, say 'needs human'."
- **Inputs.** `Cluster[]` with `Violation[]`, `TestResult[]`, `TestQualification`, recording warnings, earlier triage decisions for the same component.
- **Tools.** `violations.cluster` (read), `tests.recompute(test_case, window, method = independent)` (crosscheck path, `scripts/crosscheck.py`), `evidence.plot`, `recording.stats(window)`.
- **Must not.** Mark a cluster "component" if its test is not qualified; merge clusters (that is D, §7); change verdicts.
- **Output.** `Triage[] { cluster_id, category, confidence, reason_refs[], recompute_ref? }`.
- **Acceptance (code).** Every cluster triaged; "component" requires a qualified test; a cluster whose `TestResult` violates the verdict/violation invariant (§6, closes audit D1) is forced to category "check" by code before A6 sees it.
- **Verified by.** Human for low confidence (part of G4 preparation); A9 samples; long-term by Stage 5 metrics.

### 4.7 A7 – Issue Writer

- **Purpose.** Sub-challenge 2.6 at scale: turn approved "component" clusters into new issues or occurrences of existing ones.
- **Prompt summary.** "Write each issue as a .lumen bug report: title = component + symptom + condition; severity with the reason from the safety assessment; affected requirement; evidence references; reproduction steps from the evidence package; expected vs actual. If the signature matches an open issue, write an occurrence note instead and explain the match."
- **Tools.** `issues.search(signature)`, `evidence.package(cluster)` (plot, deep-link, repro command), `evidence.run_repro(command)`, `issues.propose(draft)`.
- **Must not.** Create issues in the tracker (only ORC does, after G4); set severity Critical/Blocker without a Safety-critical requirement; describe a symptom not present in the evidence.
- **Output.** `IssueDraft` or `OccurrenceDraft` (§6).
- **Acceptance (code).** All STD-08 fields present; title length and pattern lint; the repro command was executed and reproduced the FAIL; resolver passes.
- **Verified by.** A9; G4 (human).

### 4.8 A8 – Developer Liaison

- **Purpose.** Sub-challenge 2.7 and the learning loop: ask the questions whose answers change requirements or assumptions; turn answers into change proposals.
- **Prompt summary.** "Rank questions by how much the answer would change a requirement, an assumption with high impact, or an issue. For each, write why it matters and what changes for answer A and answer B. When an answer arrives, propose the exact change set."
- **Tools.** `assumptions.list(impact)`, `questions.list`, `questions.propose`, `changes.propose(answer)`.
- **Must not.** Apply a change (proposal only → G2 or G3); ask a question already answered for this component version.
- **Output.** `Question[]`, `ChangeProposal[]`.
- **Acceptance (code).** Each question has `why`, `branches` (≥ 2) and links to ≥ 1 assumption, requirement or issue; no duplicate of an answered question.
- **Verified by.** A9; human owner of the component.

### 4.9 A9 – Reviewer

- **Purpose.** Independent check of every text deliverable and a sample of structured ones against STD-01…STD-11 and the challenge bullets.
- **Prompt summary.** "You did not produce this. Check each claim against its referenced evidence: does the referenced value support the sentence (right statistic, right topic, right clock)? List each standard as covered / partial / missing with the exact place. Reject with a precise reason; do not rewrite."
- **Tools.** read-only: `evidence.get(ref)`, `doc.passage`, `req.registry.get`, artefact store.
- **Must not.** Edit deliverables; approve gates.
- **Output.** `Review { verdict: accept|reject, findings[] (standard, location, reason) }`.
- **Acceptance (code).** Every reject finding names a location and a standard.
- **Verified by.** Human spot checks; Stage 5 measures its catch rate on planted errors.

### 4.10 Tool layer (deterministic)

Typed functions over the existing core; each returns an artefact id plus the artefact. Signatures (TypeScript-like):

| Tool | Signature | Backed by today |
|---|---|---|
| `recording.open` | `(uri: string[]) → Recording` | `openRecording`, `combineParts`, `nodeSource` |
| `recording.inventory` | `(rec) → Inventory` | `analyzeRecording` |
| `recording.stats` | `(rec, topic, clock: "log"|"stamp", window?) → RateStats` | `stats.ts`, `parity.intervalStats` |
| `recording.content` | `(rec, topic) → ContentStats` | `content.ts` |
| `recording.roles` | `(rec, overrides?) → RoleClaim[]` | `causality.ts`, `infer.ts` |
| `recording.fovs` | `(rec, overrides?) → FovGroup[]` | `buildFovGroup` |
| `timing.parity` | `(rec, trigger_overrides?) → Timing` | `computeParity` |
| `figures.render` | `(rec, FigureSpec) → Figure` | **new** (UI renders today) |
| `consistency.*` | `missing / estimate / sensitivity / evaluate` | primitives in `projection.ts`; orchestration **to move** from UI |
| `motion.speed` | `(rec) → SpeedEstimate` | `estimateMotion` |
| `impact.table` | `(timing, speeds[]) → ImpactRow[]` | **new** (UI today) |
| `req.lint` | `(Requirement[]) → QualityFinding[]` | **new** |
| `req.derive_baseline` | `(rec, set, margin_rule) → Requirement[]` | `regenerateDerived` |
| `req.registry.get / propose` | `(component, version?)` | **new** (`thresholds.yaml` today) |
| `checks.kinds` | `() → CheckKind[]` | the 14 kinds in `requirements.ts` |
| `tests.run` | `(test_cases, rec, req_set, profile) → TestResult[]` | `evaluate`, `toReport`; external runner **new** (§8) |
| `tests.qualify` | `(test_case, fault_id) → TestQualification` | **new**, uses `gen-synthetic.ts` |
| `faults.inject / list` | `(base_rec, FaultSpec) → Recording` | `gen-synthetic.ts` (9 fault types) |
| `tests.recompute` | `(test_case, window, "independent") → Value` | `scripts/crosscheck.py` |
| `violations.cluster` | `(TestResult[], causal graph) → Cluster[]` | **new** (§7) |
| `issues.search / propose` | `(signature) / (draft)` | **new**; tracker adapter |
| `evidence.package / run_repro / plot` | | deep-link + CLI command exist in UI (`bugs.tsx`); headless **new** |
| `refs.resolve` | `(text) → ResolvedText | UnresolvedNumber[]` | **new** (§5) |
| `doc.passage` | `(source_id, span) → string` | **new** |

---

## 5. Anti-hallucination: references instead of numbers

**Rule.** In any text an agent writes, a number may appear only as a reference to an Evidence Store value. Code renders it.

**Syntax.**

```
{{ev:<artefact_id>#<json_pointer>}}            a measured or computed value
{{asm:<assumption_id>}}                        an assumption (rendered with "ASSUMPTION:" and its basis)
{{req:<requirement_id>@<version>.threshold}}   a requirement threshold
{{src:<source_id>#<span>}}                     a quoted passage of an uploaded document
```

Example written by A7:

> `/farfield/Semantic` reached an end-to-end latency of `{{ev:tim_7f3a#/outputs/~1farfield~1Semantic/e2e/max_ms}}` against a limit of `{{req:REQ-LAT-01@v3.threshold}}`.

Rendered (illustrative: the values are the Python-suite reference for the challenge recording quoted in `VERIFICATION.md` §5 and the derived `max_ms` of REQ-LAT-01 in `thresholds.yaml`; the version `v3` is invented for the example):

> `/farfield/Semantic` reached an end-to-end latency of **1897.5 ms (max, e2e, n = 140)** against a limit of **400 ms (max)**.

**Why the render includes statistic, kind and n.** Every evidence value carries metadata (`unit`, `statistic`, `clock`, `n`, `definition_id`). The renderer prints them, so a sentence that says "p95" next to a value whose metadata says "max" is caught by a D check (word-vs-metadata match for statistic names), not by hope. This is exactly the class of error found earlier in this project: "p95 218.7 vs 215.6 ms" came from a subset statistic shown under the name of another (`VERIFICATION.md` §2).

**Checks (all code, in `refs.resolve`).**
1. Every `{{…}}` resolves to an existing artefact of the same recording / component version.
2. **No bare number in prose**, except: requirement / issue / section / figure identifiers by pattern, numbers inside `{{src:…}}` quotes, and an explicit allow-list (e.g. "2.1", "FOV 1").
3. Statistic words in the sentence (p50, p95, p99, max, mean, median, min) match the metadata of the nearest reference.
4. Units are never typed by the agent; the renderer adds them.

A text that fails any check is returned to the agent with the offending spans. A9 then checks the *meaning* (is it the right topic, the right clock, does the value support the claim), which code cannot.

---

## 6. Data contracts (v1)

Every artefact shares one envelope; payloads are versioned JSON schemas (`lumen.<Type>/v1`). This closes audit R1 (unversioned outputs) and R6 (missing provenance).

```ts
interface Envelope<T> {
  schema: `lumen.${string}/v${number}`;
  id: string;                         // content-addressed: sha256 of canonical payload + inputs
  origin: "measured" | "uploaded" | "derived" | "generated" | "human";
  produced_by: { kind: "tool" | "agent" | "human"; name: string; version: string };  // tool: git commit; agent: prompt hash + model tier; human: user id
  inputs: string[];                   // artefact ids this was computed from
  context: {
    recording_sha256?: string;
    component?: string; component_version?: string;
    requirement_set?: string;         // id@version
    code_commit: string;
  };
  created_at: string;                 // excluded from the id → byte-stable payloads (STD-10)
  payload: T;
}
```

Payloads (essential fields only):

```ts
Recording   { files: {name, sha256, size}[]; duration_s; indexed; warnings[]; topic_fingerprint }
Inventory   { topics: { name, type, count, encoding?, frame_id?, rates: {log, stamp?}, gaps, clock, content_ref, role: RoleClaim, fov? }[] }
RoleClaim   { role: "input"|"output"|"unknown"; evidence: {kind, value_ref}[]; confidence: "high"|"med"|"low"; decided_by?: Approval }

Requirement {
  id: string;                         // REQ-<AREA>-NNN
  version: number; status: "proposed"|"approved"|"retired";
  statement: string;                  // "The component shall …"
  metric: string; statistic: "p50"|"p95"|"p99"|"max"|"min"|"mean"|"ratio"|"count";
  operator: "<"|"<="|">"|">="; thresholds: { derived?: number; strict?: number }; unit: string;
  window?: { length_s: number; kind: "sliding"|"whole" };
  select: { role?; fov?; type?; topic? };
  verification: "test-auto"|"analysis"|"inspection"|"not-verifiable-from-log";
  check?: { kind: string; params: Record<string, number|boolean> };   // must exist in the catalogue
  priority: "safety-critical"|"important"|"nice-to-have";
  rationale_refs: string[]; justification_strict_ref?: string;
  source?: { source_id: string; span: string };                       // uploaded only
}

TestCase    { id; requirement_ids[]; runtime: "builtin"|"python"|"node"; entry: string; artefact_sha256;
              qualification?: { status: "qualified"|"rejected"|"pending"; faults_caught[]; clean_pass: boolean; deterministic: boolean } }
TestResult  { requirement_id; test_case_id; profile: "derived"|"strict";
              status: "PASS"|"FAIL"|"NOT_TESTABLE"|"ERROR";
              measured: Value; threshold: Value; margin: { abs: number; pct: number }; sample_size: number;
              violations: Violation[]; per_topic?: {...}[] }
Violation   { requirement_id; topic; t_start_s; t_end_s; clock: "log"|"stamp"; frame_index?; measured: Value; limit: Value; excess: Value }
Value       { v: number; unit: string; statistic?: string; clock?: string; n?: number; definition_id?: string }
Cluster     { id; violation_ids[]; root_topic; window; signature: Signature; members_by_requirement: Record<string, number> }
Triage      { cluster_id; category: "component"|"check"|"requirement"|"data"|"needs-human"; confidence; reason_refs[]; recompute_ref? }
Assumption  { id; statement; basis: string; impact: "high"|"med"|"low"; affects: string[]; status: "open"|"confirmed"|"refuted" }
Issue       { id; tracker_key?; title; component; component_version_first_seen; severity: "Blocker"|"Critical"|"Major"|"Minor"|"Trivial";
              severity_reason_ref; requirement_ids[]; signature: Signature; expected_ref; actual_ref; repro: { command; deep_link; verified: boolean };
              occurrences: Occurrence[]; status }
Occurrence  { recording_sha256; component_version; window; magnitude: Value; cluster_id }
Question    { id; text; priority: number; why; branches: { if: string; then: string }[]; links[]; answer?; answered_by? }
TraceLink   { from: {type, id, version}; to: {type, id, version}; relation: "verifies"|"derived-from"|"violates"|"evidence-of"|"answers"|"supersedes" }
Approval    { gate: "G1"|"G2"|"G3"|"G4"; artefact_ids[]; decision: "approved"|"changed"|"rejected"; by; at; diff_ref? }
```

**Invariants enforced by schema + code** (checked on write):
- `TestResult.status = "FAIL"` ⇔ `violations` non-empty, or a per-topic FAIL with a summary violation. A result that breaks this is rejected as a check defect (closes audit D1).
- `Requirement.check.kind` exists in the catalogue (closes D4).
- Rule parameters actually used are echoed in the result's `definition_id`; a config parameter that no rule reads is a validation error (closes D3).
- Every `Issue` has ≥ 1 `Occurrence`, and each `Occurrence` has a `Cluster` whose `Triage.category = "component"`.

**Traceability matrix** = the `TraceLink` graph. Requirement ←verifies– TestCase; TestResult –evidence-of→ Requirement; Cluster –violates→ Requirement; Issue ←evidence-of– Occurrence ←– Cluster ←– Recording. Any issue can be walked back to source passage, requirement version, test artefact hash, recording hash and time window.

---

## 7. Deduplication: one defect → one issue

Two levels, both deterministic; the LLM only explains.

**Within one recording (clusters).** `violations.cluster` groups violations when they (a) overlap in time within a tolerance of one nominal period of the slower topic, and (b) are connected in the causal graph (same topic, or input → output edge, or same FOV). The cluster's root is the most upstream topic with a violation. Example from the audit (D2): the injected +250 ms spike on `cam_front` produces `REQ-LAT-01` violations and six `REQ-CLK-01` "stamp goes back by 200 ms" violations on `/cam_front/depth` and `/cam_front/points` in the same window → **one cluster**, root `cam_front` output, members by requirement {LAT-01, CLK-01}.

**Across recordings (signatures).**

```ts
Signature {
  component: string;
  failure_mode: "gap"|"stall"|"latency"|"rate"|"drop"|"empty"|"invalid"|"nan"|"coverage"|"range"|"freeze"|"clock"|"fov-sync"|"consistency";
  requirement_ids: string[];            // sorted
  topics: string[];                     // normalised: namespace + role + type, not raw names
  condition?: { key: string; bucket: string }[];   // e.g. speed bucket, scene tag, firmware branch
}
```

Matching: exact on `component`, `failure_mode`, `requirement_ids`; topic sets equal after normalisation. Match against an **open** issue → new `Occurrence`. Match against a **closed** issue → proposal to reopen as a regression, with the version that reintroduced it. No match → new issue. A7 writes one sentence explaining a merge; for Critical/Blocker merges, G4 shows both sides.

Magnitude trend per issue (occurrences × versions) is free from the occurrence list and feeds release gates (Stage 4).

---

## 8. Running an uploaded test

**Interface.** A test is a container command with a fixed contract:

```
run --recording /in/recording/ --requirements /in/requirements.json \
    --test-case /in/test_case.json --out /out/
```

| Aspect | Rule |
|---|---|
| Inputs | Read-only mounts: the recording file(s), the requirement(s) it is linked to (JSON, schema `lumen.Requirement/v1`), its `TestCase`. Nothing else. |
| Output | `/out/results.json` = array of `lumen.TestResult/v1`, validated against the schema and the invariants of §6; optional `/out/figures/*.png`; stdout/stderr kept as logs. |
| Exit codes | 0 = ran (results say PASS/FAIL), 2 = could not evaluate (→ `NOT_TESTABLE` with reason), other = `ERROR`. A non-zero exit never counts as FAIL of the component. |
| Sandbox | No network, CPU / memory / wall-time limits per test, no access to other recordings or to the Evidence Store, non-root. |
| Runtimes | `builtin` (catalogue check kinds, run in-process by the core), `python` (pinned image: Python 3.11, `mcap`, `mcap-ros2-support`, `numpy`; the libraries `crosscheck.py` already uses), `node` (pinned image with the core published as a library). The image digest is part of the test's identity. |
| Identity | `TestCase.artefact_sha256` = hash of the test source + runtime image digest. Any change = new version = requalification. |
| Qualification (Stage 2: 4.2) | Before counting: (1) passes on a clean synthetic recording, (2) fails on each fault from the library that maps to its requirement's failure mode, at the right time window, (3) two runs give identical `results.json`. Rejected tests stay visible with the reason. |

YAML tests that only parameterise a catalogue kind run as `builtin`; this is the path for most uploaded "tests" and needs no sandbox.

---

## 9. How the architecture guarantees each standard

| ID | Guarantee (mechanism, not prompt) | Where |
|---|---|---|
| STD-01 measured | Reference-only numbers, resolver rejects bare numbers, statistic-word check | §5, `refs.resolve` |
| STD-02 assumptions | `Assumption` artefacts; `{{asm:}}` renders "ASSUMPTION:"; A8 must ask about high-impact open assumptions | §5, §6, A8 |
| STD-03 recording | D inventory + A1 review + G1 | A1, G1 |
| STD-04 requirements | Schema with mandatory metric / statistic / unit / window / method; `req.lint`; catalogue check; G2 | §6, A2 |
| STD-05 consistency | Estimates must carry CI; agreement only from tools; confidence statement reviewed | A4 |
| STD-06 PASS/FAIL with evidence | `TestResult` schema + verdict/violation invariant; derived and strict runs | §6, TOOLS |
| STD-07 user impact | `ImpactRow` artefacts; strict thresholds must reference one; G3 | A5 |
| STD-08 issues | Field lint, repro executed, clusters + signatures, G4 | A7, §7 |
| STD-09 questions | `Question` requires `why` and ≥ 2 branches | A8 |
| STD-10 reproducible | Content-addressed artefacts, `created_at` outside the id, code commit + prompt hash + image digest in provenance, reuse key | §6 |
| STD-11 documented | Every tool has a schema and doc comment; every agent has a versioned prompt file and card | §4 |

**Residual risks.** (1) A9 shares the base model's weaknesses even with a fresh context → Stage 5 measures it on planted errors. (2) Per-frame consistency (3.5) has no independent implementation → add a minimal Python re-implementation for one relation to `crosscheck.py`. (3) Triage quality decides issue quality → humans stay in G4 until Stage 5 thresholds are met.

---

## 10. Prerequisite changes to StampTrace (input for the Phase 0 roadmap)

From the audit, in order of dependency:

1. Fix D1, D3, D4 (small, independent).
2. Version the output formats and add provenance to CLI artefacts (R1, R6).
3. Move the orchestration of 2.3, 2.5, issue evidence and figures from React views into `src/core` + CLI (R3).
4. Expose the core as a tool server (§4.10) and as a library for the `node` runtime.
5. Replace the closed `kind` switch by a check-kind catalogue with parameter schemas (R2), keeping the 14 existing kinds.
6. Add `violations.cluster`, `req.lint`, `refs.resolve`, `tests.qualify` (new D tools).
7. Run the real-recording regression (R9) and make it the first golden-set case.

## Open questions for Stage 4

1. Tool transport: MCP server, plain HTTP/JSON, or a job queue with workers? (Depends on where agents run and on .lumen's infrastructure.)
2. Which model tiers are allowed (and where hosted)? K7 assumes at least two.
3. Does .lumen already have a requirement source of truth (Jira, Polarion, documents) that the registry must sync with, rather than replace?
4. Who owns the check-kind catalogue (test team, component teams)?
