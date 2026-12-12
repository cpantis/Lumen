# Stage 2 – The work of a .lumen senior test engineer, step by step

> **Point-in-time document.** Written before the implementation, on commit `c0f2ffe`; every figure here was measured on that code (re-checked in review track E: 130 unit tests; 42 derived / 78 strict violations, 22 / 42 explained). Defects listed here are fixed. Current state: `PROGRESS.md` (phases 0a–3) and `../review/REVIEW.md`.

Input to the analysis *StampTrace → multi-agent test platform for .lumen* (`PROMPT_platform_analysis.md`). Builds on `01_audit.md`.

Sources: the challenge document (sub-challenges 2.1–2.7 and the general recommendations), the "three inputs" section of the prompt (logs, requirements, tests can be uploaded), and the audit. The column **Today** says what StampTrace already does for the step, with the audit reference; it does not say how the platform will do it (that is Stage 3).

## Legend

| Type | Meaning | Rule |
|---|---|---|
| **D** – deterministic | Code computes it. Same input → same output. | No LLM in the computation. Output is a versioned JSON artefact with input hash and code version. |
| **J** – judgment | An LLM proposes, *from D artefacts only*. | Every number it writes is a reference to a D artefact (STD-01). Every guess is written as an assumption (STD-02). Output is checked by an independent verifier (another D check or the Reviewer). |
| **H** – human approval | A person decides. | The platform prepares the decision (options, evidence, recommendation) and records who decided what, when, on which version. |

A step marked **J/H** means: the LLM drafts, a human approves before the result is used downstream (in the first phases of the platform; Stage 5 defines when a gate may be relaxed).

**Independent check** = how the result is verified by something other than the step that produced it. A step without one is a risk and is flagged ⚠.

---

## Overview

```mermaid
flowchart TD
  IN[/"Log (+ optional requirements, tests)"/] --> P0[P0 Intake]
  P0 --> P1[P1 Understand the recording · 2.1]
  P1 --> G1{{H: roles & FOVs confirmed?}}
  G1 --> P2[P2 Component & requirements · 2.2]
  P2 --> G2{{H: requirement set approved?}}
  G2 --> P3[P3 Consistency · 2.3]
  G2 --> P4[P4 Tests & execution · 2.4]
  P3 --> P4
  P4 --> P5[P5 User impact & strict profile · 2.5]
  P5 --> G3{{H: strict thresholds approved?}}
  G3 --> P4b[P4 rerun: strict profile]
  P4b --> P6[P6 Issues · 2.6]
  P6 --> G4{{H: issues approved for filing?}}
  P1 & P2 & P3 & P4 & P5 --> P7[P7 Questions for the developer · 2.7]
  G4 --> P8[P8 Review & package]
  P7 --> P8
  P7 -. answers .-> P2
```

Two loops matter: **answers to questions (P7) change requirements or assumptions (P2) and trigger a rerun**, and **a FAIL is first triaged as "component issue" or "check / requirement issue" (P4.6) before it can become an issue (P6)**.

---

## P0 – Intake (implicit in the challenge, mandatory for a platform)

| ID | Step | Type | Inputs → Outputs | Done when | What can go wrong | Independent check | Today |
|---|---|---|---|---|---|---|---|
| 0.1 | Receive log(s); compute SHA-256; detect format, indexed/unindexed, multi-part, truncation, corruption | D | files → `Recording` (hash, size, duration, parts, warnings) | hash stored; readable or rejected with reason | corrupt chunk read as valid; non-MCAP | MCAP CRC per chunk; conformance suite | yes: `openRecording`, salvage, CRC [audit §2] |
| 0.2 | Identify component, firmware / software version, device, scenario | J/H | MCAP metadata, topic set, uploader form → `RecordingContext` | component + version known or explicitly "unknown" | wrong component → wrong requirement set applied | topic set fingerprint matched against registered components (D) | no (audit §3, "which component") |
| 0.3 | Already processed? (same hash, same code version, same requirement version) | D | hash, versions → reuse or run | decision recorded | stale result reused after a requirement change | key includes all three versions | no |
| 0.4 | Privacy classification: what may leave the trusted store, what may reach an LLM | D (policy) | topic types → allowed data per consumer | policy applied before any agent sees data | camera frames sent to an external model | allow-list by message type, audited | no (everything stays in the browser today) |
| 0.5 | Register uploaded requirements and tests, if any, with their source | D | files → raw `RequirementSource`, `TestSource` | stored with hash and uploader | — | — | partial: YAML only [audit §3] |

## P1 – Understand the recording (2.1)

| ID | Step | Type | Inputs → Outputs | Done when | What can go wrong | Independent check | Today |
|---|---|---|---|---|---|---|---|
| 1.1 | Inventory: name, type, count, schema per topic | D | recording → `Inventory` | every channel listed, undecodable ones flagged | schema not supported → silently skipped | count vs MCAP Statistics record | yes: `analyzeRecording`, `inspect` (text only) |
| 1.2 | Rate & regularity on both clocks: mean/median Hz, interval percentiles, jitter, gaps (1.5 × median) | D | timestamps → `RateStats` per topic per clock | both clocks for topics with header | gap rule inconsistent between modules (audit D3) | `crosscheck.py` re-implementation | yes: `stats.ts`, `parity.ts` |
| 1.3 | Clock analysis: log − stamp, non-monotonic, duplicate, future stamps | D | → `ClockStats` | — | — | crosscheck | yes |
| 1.4 | Content per stream: encoding, resolution, units, frame_id, value ranges, % NaN / zero / empty, frozen frames | D + J | messages → `ContentStats`; **units** (mm vs m) proposed by J from value ranges + encoding | every numeric field has a unit or "ASSUMPTION" | unit guessed silently | J's unit vs physical plausibility (e.g. ground distance from camera height) | D yes: `content.ts`; unit rule by encoding only [README] |
| 1.5 | Classify each topic input / output with evidence and confidence | D + J/H | stamps, log order, drop propagation → `RoleClaim` (role, evidence, confidence) | every topic classified; low-confidence ones flagged | known failure: a hardware-synced input classified as output (VERIFICATION §5) | drop propagation test; human gate G1 for low confidence | yes: `causality.ts`, `infer.ts` |
| 1.6 | Identify fields of view and the topics in each | D + J/H | namespaces, frame_ids, causality → `FovGroup[]` | each output in exactly one FOV | topics without namespace | consistency with TF tree and CameraInfo | yes: FOV groups |
| 1.7 | One visual per data type, readable by someone who never saw the log | D (render) + J (caption) | → figures with captions | each type has a figure, axes with units | caption claims something the figure does not show | Reviewer (P8) | yes in UI; no headless figure export for all types |
| 1.8 | Anomaly list (gaps, clock issues, few-message topics) | D | stats → `Anomaly[]` | each anomaly has time and magnitude | — | — | partial (in views) |
| 1.9 | Write section 2.1 | J | D artefacts → text | no number without reference | invented values | number-reference check (D) + Reviewer | no |
| **G1** | Confirm roles and FOVs | **H** | 1.5, 1.6 | approved or corrected (corrections saved as overrides) | — | — | overrides exist in UI [README] |

## P2 – Document the component and its requirements (2.2)

| ID | Step | Type | Inputs → Outputs | Done when | What can go wrong | Independent check | Today |
|---|---|---|---|---|---|---|---|
| 2.1 | Input → output mapping per FOV: stamp match ratio, drop propagation, resolution / frame / intrinsics | D | → `CausalEdge[]` with match ratio | every output has ≥ 1 source or "unknown" | component does not copy stamps → no edge (audit R8) | drop propagation; declared I/O contract if one exists | yes: `causality.ts` |
| 2.2 | Trigger of each output | D + J | edges → trigger with `evidence` vs `tie-break` | ambiguous triggers flagged `check` | wrong trigger → wrong processing latency | human (G1) for `check` triggers | yes: `inferTrigger` |
| 2.3 | Timing: e2e and processing latency (p50/p95/p99/max), output/input rate ratio, skipped frames, FOV-to-FOV offset, longest stall | D | → `Timing` | method and clock assumptions written | log_time is recorder time, not consumer time | crosscheck; Python suite (VERIFICATION) | yes: `parity.ts` |
| 2.4 | I/O diagram and interface table | D (diagram) + J (text) | → Mermaid / SVG, table | every interface has type, format, size, frame, rate | — | Reviewer | yes: `diagram.ts` |
| 2.5 | **Ingest uploaded requirements** (YAML, docx/PDF, Jira, CSV, text) and normalise to `Requirement` | J | `RequirementSource` → `Requirement[]` (origin = uploaded, link to source passage) | each source statement mapped or marked "not a requirement" | meaning changed during normalisation | source passage shown next to normalised form; H in G2 | YAML only, closed `kind` list (audit R2) |
| 2.6 | **Quality check of every requirement** against STD-04: one metric, one statistic, threshold + unit, window, method, no vague words; conflicts; duplicates | D + J | `Requirement[]` → `QualityFinding[]` + proposed rewrite | every requirement passes or has a finding | vague requirement accepted | D lint (required fields, units, forbidden words) + J for meaning | no; unknown `kind` → silent N/A (audit D4) |
| 2.7 | Derive requirements from measurements where none exist (baseline = measured + stated margin rule) | D + J | timing, content → `Requirement[]` (origin = derived) | margin rule stated once, applied to all | thresholds fitted to a faulty recording | baseline must pass on the source log; review in G2 | yes: `regenerateDerived` |
| 2.8 | Compare uploaded vs derived: spec violated systematically; behaviour no requirement covers | D + J | both sets + measurements → `Gap[]` | each gap is either an issue candidate, a question, or accepted | — | Reviewer | no |
| 2.9 | Verifiability: mark each requirement Test-auto / Analysis / Inspection / Not verifiable from log | J | → method per requirement | every requirement has a method | "not verifiable" hides a missing check | D: every Test-auto requirement must map to an existing check | partial: free text `verification` field |
| 2.10 | Write section 2.2 | J | → text | as 1.9 | as 1.9 | as 1.9 | no |
| **G2** | Approve the requirement set and its version | **H** | 2.5–2.9 | approved version id | — | — | no |

## P3 – Check the outputs against each other (2.3)

| ID | Step | Type | Inputs → Outputs | Done when | What can go wrong | Independent check | Today |
|---|---|---|---|---|---|---|---|
| 3.1 | State the physical relations that must hold between outputs of one FOV and with inputs (e.g. cloud projected with intrinsics lands on the depth pixel with the same distance) | J/H | types, fields, FOVs → `Relation[]` | each relation is a formula over named fields | relation invented for data that does not support it | human for new relation types; reuse of approved relations per component | implicit in `ConsistencyView` |
| 3.2 | List missing information (intrinsics, extrinsics, scale, time offset) | D + J | CameraInfo / TF presence → `Missing[]` | — | — | — | partial |
| 3.3 | Estimate missing values with method, residuals, confidence interval | D | → `Estimate` (value, CI, method) | every estimate has uncertainty | optimiser in a local minimum | sensitivity analysis (3.4); bootstrap | yes: `estimateCalibration` (UI only, audit R3) |
| 3.4 | Sensitivity: how the agreement metric moves within the CI | D | → table | — | — | — | yes: `sensitivity` |
| 3.5 | Agreement per frame over the whole log; distributions; 3 worst frames with overlays | D | → `ConsistencyResult` | metric for every frame pair | — | crosscheck of one frame by independent code ⚠ (none today) | yes in UI; not headless |
| 3.6 | Confidence statement and limitations; new CON requirements if justified | J/H | → text, proposed requirements (back to G2) | explicit "how much to trust this" | overconfident conclusion | Reviewer | no |

## P4 – Tests and execution (2.4)

| ID | Step | Type | Inputs → Outputs | Done when | What can go wrong | Independent check | Today |
|---|---|---|---|---|---|---|---|
| 4.1 | **Map uploaded tests to requirements** | J/H | `TestSource` + `Requirement[]` → `TestCase[]` with links | every test linked or rejected; every requirement has ≥ 1 test or is "not verifiable" | test linked to the wrong requirement | human confirms links | no (audit §3) |
| 4.2 | **Prove each test catches its fault**: run it on a log with the matching injected defect, and on a clean log | D | test + fault library → `TestQualification` | test fails on the faulty log and passes on the clean one | a test that always passes; a test that checks only arrival | this step *is* the independent check | partial: synthetic generator with 9 defects; `faults.test.ts` |
| 4.3 | Generate checks for requirements without a test | J (spec) + D (code from a library of check kinds) | → new `TestCase` | passes 4.2 | LLM-written check with a wrong formula | 4.2 + crosscheck | closed list of 14 kinds (audit R2) |
| 4.4 | Run the derived (baseline) profile | D | log + approved requirements + tests → `TestResult[]` | every requirement PASS / FAIL / NOT_TESTABLE with value, threshold, margin, n, violations | report semantics wrong (audit D1: PASS with violations) | schema validation: FAIL ⇔ violations non-empty | yes: CLI `metrics` |
| 4.5 | Content checks, not only arrival: validity, plausible ranges, % missing / empty, temporal consistency | D | (part of 4.4) | — | — | — | yes: CONT-01…06 |
| 4.6 | **Triage every FAIL: real component issue or bug in the check / requirement?** | J/H | FAIL + evidence → `Triage` (component / check / requirement / data) | each FAIL classified with reason | a check bug filed as a product bug | re-compute with an independent method for the disputed value | no |
| 4.7 | Group violations by root cause (one defect firing several requirements) | D + J | violations → `Cluster[]` | every violation in exactly one cluster | one defect reported 7 times (audit D2) | time overlap + topic causality (D), cause label (J) | no |
| 4.8 | Report: PASS/FAIL table, per-requirement plot with threshold and failure markers, JSON, JUnit | D | → report bundle with provenance (commit, requirements version, thresholds hash) | single command reproduces it byte-for-byte except timestamp | provenance missing (audit R6) | rerun and diff | partial: JSON yes, provenance in CLI no |

## P5 – What it means for the user (2.5) and the strict profile

| ID | Step | Type | Inputs → Outputs | Done when | What can go wrong | Independent check | Today |
|---|---|---|---|---|---|---|---|
| 5.1 | Walking speed: from IMU step detection, else stated assumption (1.0 / 1.4 / 2.0 m/s) | D (+ ASSUMPTION) | IMU → speed with method | source of speed written | step length assumed wrong | speed range plausibility | yes: `estimateMotion` |
| 5.2 | Translate each latency, period, gap, stall into distance walked | D | timing × speed → `ImpactTable` | every safety-relevant metric has a distance | — | arithmetic is D | UI only (audit R3) |
| 5.3 | Classify requirements Safety-critical / Important / Nice-to-have, with reason | J/H | → class per requirement | every requirement classified | safety requirement downgraded | human gate G3 | boolean `safety` only |
| 5.4 | Propose strict thresholds, each justified by 5.2 (e.g. "max gap ≤ 200 ms → < 0.3 m walked") | J | → strict profile draft | every tightened value has a one-line justification | arbitrary numbers | D: justification must reference an impact row | strict values exist, justification as free text |
| **G3** | Approve strict thresholds | **H** | — | approved version | — | — | — |
| 5.5 | Run strict profile; baseline vs strict comparison | D | → second report + diff | — | — | — | yes: CLI + `compareReports` |

## P6 – Report the issues (2.6)

| ID | Step | Type | Inputs → Outputs | Done when | What can go wrong | Independent check | Today |
|---|---|---|---|---|---|---|---|
| 6.1 | Candidate issues = clusters triaged as "component" (4.6, 4.7) | D | → candidates | — | — | — | no |
| 6.2 | Deduplicate against existing issues (same component, same requirement, overlapping signature) → new issue or new occurrence | D + J | candidates + tracker → `Occurrence` or new `Issue` | no duplicate opened | two issues for one defect; one issue for two defects | signature match (D), J explains merges | no |
| 6.3 | Rank by user impact and frequency; choose what to file | J/H | → ranked list | top N justified | — | — | no |
| 6.4 | Severity with reason linked to 5.2 | J/H | → severity | reason cites an impact value | severity inflation | human for Critical / Blocker | manual field in UI |
| 6.5 | Evidence package: times (log and stamp), measured vs expected, zoomed plot, deep-link, reproduction command | D | → attachments | reproduction command reproduces the FAIL | repro command fails | run the command (D) | yes in UI: deep-link + CLI command |
| 6.6 | Write the issue: specific title (component + symptom + condition), requirement, expected vs actual | J | → `Issue` | all STD-08 fields filled | vague title; claim without number | D field lint + number-reference check + Reviewer | form in UI, hidden by default |
| **G4** | Approve filing to the tracker | **H** | — | filed with tracker id | — | — | no tracker integration |

## P7 – Questions for the developer (2.7)

| ID | Step | Type | Inputs → Outputs | Done when | What can go wrong | Independent check | Today |
|---|---|---|---|---|---|---|---|
| 7.1 | Collect sources: assumptions, low-confidence inferences, N/A requirements, triage "requirement" or "data" cases, missing calibration | D | all artefacts → raw list | every assumption with impact > threshold produces a question | — | — | assumption register in UI |
| 7.2 | Write and prioritise: questions that could invalidate an assumption or change a requirement first | J | → `Question[]` with "why it matters" and "if A → …, if B → …" | each question has both branches | generic questions | Reviewer | notes with priority (UI) |
| 7.3 | Record answers and propagate: update assumption / requirement → new version → rerun affected steps | D + H | answer → change set | rerun triggered | answer applied to the wrong version | provenance on every artefact | no |

## P8 – Review and package

| ID | Step | Type | Inputs → Outputs | Done when | What can go wrong | Independent check | Today |
|---|---|---|---|---|---|---|---|
| 8.1 | Number reference check: every number in every text resolves to an artefact value | D | texts + artefacts → list of unresolved numbers | zero unresolved | — | — | no |
| 8.2 | Independent review against STD-01…STD-11 and the challenge bullets | J (separate agent, fresh context) | → covered / partial / missing list | no "missing" on core items | reviewer shares the author's blind spots | a different model or prompt; human spot-check | no |
| 8.3 | Reproducibility: rerun from a clean environment, diff artefacts | D | → diff | identical except timestamps | — | — | `npm run test:all` for the tool itself |
| 8.4 | Package: documents, reports, issues, provenance | D | → bundle | — | — | — | partial (ZIP of bugs in UI) |

---

## Totals and observations

**Step count** (excluding the four gates, counted from the tables above): 56 steps.

| Type | Steps | Share |
|---|---|---|
| D only (incl. policy and stated-assumption steps) | 26 | 46 % |
| D + J (code computes, LLM interprets, labels or writes the spec) | 11 | 20 % |
| J only (draft text, verified downstream) | 8 | 14 % |
| J/H, D + J/H, D + H (a human approves) | 11 | 20 % |
| Gates H | 4 | — |

**What this means for the design**

1. **Most of the work is deterministic, and much of it already exists.** Of the 26 D-only steps, 22 exist today at least in part (column "Today"; several only in the UI, audit R3). The 4 that do not exist at all are platform steps: reuse of earlier results (0.3), privacy policy (0.4), building issue candidates (6.1) and the number-reference check (8.1). The LLM's job is narrower than "test the component": it is units and roles review, requirement normalisation and quality, triage, root-cause labels, writing, and questions.
2. **The two steps that decide whether automatic issues are trustworthy are 4.6 (triage: component vs check bug) and 4.7 (root-cause grouping).** The audit already shows both failure modes on the synthetic recording: D1 (a check that reports violations under a PASS) and D2 (one defect, seven violations across two requirements).
3. **Uploaded tests need a qualification gate (4.2) before they count.** It is the only step that proves a test is useful, and the fault-injection generator is the asset that makes it possible.
4. **Uploaded requirements need two different checks:** a deterministic lint (fields, units, forbidden words) and a semantic one (does the normalised form mean what the source said). Only the second needs an LLM, and it must show the source passage next to its output.
5. **Steps without an independent check today (⚠):** 3.5 (consistency per frame; no second implementation). Everything else either has one or gets one from a gate.
6. **Human gates are four, at the points where a mistake propagates:** roles/FOVs (G1), requirement set (G2), strict thresholds (G3), issue filing (G4). A gate approves a *versioned* artefact; any later change creates a new version and re-opens the gate only for what changed.
7. **Feedback loop P7 → P2 is the platform's learning mechanism:** every developer answer becomes a requirement, assumption or relation version, so the next log of the same component starts with fewer questions.

## Open questions for Stage 3

1. Should G1 be skipped for a component whose I/O contract is already approved and whose topic fingerprint matches (0.2)? Proposal: yes, with automatic reopening on any mismatch.
2. Who staffs the gates at .lumen (test lead, component owner, safety owner)? G3 and Critical severity in G4 probably need the safety owner.
3. Is a "Not verifiable from log" requirement acceptable to the release process, or must it have another verification path (bench test, inspection)?
