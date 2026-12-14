# StampTrace – are all capabilities available to the user in the interface? (PROMPT_ui_coverage.md)

## Progress

| Stage | Status |
|---|---|
| 1 – Inventory from the code | done |
| 2 – Users and proposed place | done; decisions taken by the agent (the user asked to run all stages without stopping), marked **[agent decision]** |
| 3 – Browser verification | in progress |
| 4 – Fixes | pending |

Independence: the code and this verification were produced by the same agent session.

## Stage 1 – Inventory (from the code)

Sources read: `src/ui/Shell.tsx` (top bar, nav, inspector, command palette, help, settings, tour, keyboard handler), `src/state/{store,actions,features}.ts`, every file in `src/views/`, `src/core/*` exports, `package.json` scripts, `scripts/{metrics-cli,tool,inspect,bench,eval,platform,mcp-server}.ts`, `scripts/crosscheck.py`.

States: `UI` visible by default · `UI-HIDDEN` behind a flag · `UI-UNDISCOVERABLE` only by shortcut/URL/palette · `CLI-ONLY` · `NOT-EXPOSED`. "Code" column = where it is implemented; the stage-1 state is read from the code and is confirmed or corrected in stage 3.

### A. Opening and replaying a recording

| Id | Capability | Code | Stage-1 state |
|---|---|---|---|
| F-01 | Open a file (picker, drag and drop, several parts) | `StartScreen.tsx`, `actions.openFile` | UI |
| F-02 | Open the demo recording | `actions.openDemo` | UI |
| F-03 | Recent files list (re-open needs the file again) | `actions.recentFiles` | UI |
| F-04 | Cancel loading; retry after an error | `StartScreen.tsx` | UI |
| F-05 | Platform mode: open from a link `#?src=…&sha256=…` with integrity check | `actions.openUrl`, `platform-link.ts` | UI-UNDISCOVERABLE (URL only, by design: it is how the platform links into the app) |
| F-06 | Shareable state in the URL (`t`, `view`, panels `p`, time base, overrides `o`) and deep link to a moment | `actions.readUrl/writeUrl/deepLink` | UI (URL updates by itself) |
| F-07 | Synchronised playback: play/pause, seek, frame step, ±1 s, speed, Home/End | `Shell.tsx` keys, `ReplayView` transport | UI |
| F-08 | Time base: log time or header.stamp | transport | UI |
| F-09 | A/B cursors and loop | keys `A`, `B`, `L`; transport | UI (check discoverability in stage 3) |
| F-10 | Timeline: ticks, gaps, empty/invalid, click to jump | `ReplayView` | UI |
| F-11 | Panels: add a topic, image diff A−B, image + point-cloud overlay, remove, resize | `ReplayView` | UI |
| F-12 | Layouts: reset, presets (per FOV rows, columns), save, load | `ReplayView`, palette | UI |
| F-13 | Phone/tablet: one panel with selector | `ReplayView` | UI |
| F-14 | Message inspector (previous / next / jump here) | `Shell.tsx` Inspector, key `I` | UI |
| F-15 | Data-integrity banner in the replay view | `ReplayView` IntegrityBanner | UI |
| F-16 | Command palette: views, actions, topics, timestamps, failures, bugs | `Shell.tsx` Palette | UI |
| F-17 | Help with shortcuts; guided tour | `Shell.tsx` | UI |
| F-18 | Settings: language EN/RO, high contrast, rules in use; theme toggle | `Shell.tsx` | UI |

### B. Analysis views

| Id | Capability | Code | Stage-1 state |
|---|---|---|---|
| F-20 | Inventory: topics, types, rates, gaps, roles, FOV, thumbnails, jump to gaps | `InventoryView` | UI |
| F-21 | Schemas of the recording | `InventoryView` | UI |
| F-22 | Manual roles / FOV / period / trigger / depth unit / cloud colouring (inferred settings) | `InventoryView`, `InferencePanel` | UI |
| F-23 | Classification export / import (JSON) | `InventoryView` | UI |
| F-24 | Inventory export CSV / Markdown | `InventoryView` | UI |
| F-25 | Causality: I/O diagram, latency per edge, jump to worst | `CausalityView` | UI |
| F-26 | Diagram export (Mermaid, SVG), measured values to clipboard | `CausalityView` | UI |
| F-27 | Proposed thresholds from measurements: download YAML, apply to the requirements | `CausalityView` | UI (apply only matters with F-30, hidden) |
| F-28 | Content quality per topic, derived/strict profile toggle | `QualityView` | UI |
| F-29 | FOV consistency cloud ↔ depth, calibration (auto, manual, estimate), export calibration JSON, add an overlay panel | `ConsistencyView` | UI |
| F-29b | Python-suite parity: load the Python requirements, compare, export | `ParitySection` | check in stage 3 |

### C. Requirements, safety, bugs (feature flags off by default)

| Id | Capability | Code | Stage-1 state |
|---|---|---|---|
| F-30 | Requirements & tests: PASS/FAIL per requirement, both profiles, details per topic, jump to violations | `RequirementsView` | UI-HIDDEN |
| F-31 | Edit thresholds YAML, default, regenerate derived | `RequirementsView` | UI-HIDDEN |
| F-32 | Export report-derived.json / report-strict.json / Markdown / metrics.json / thresholds.yaml | `RequirementsView` | UI-HIDDEN |
| F-33 | Compare two reports (A/B) | `RequirementsView` | UI-HIDDEN |
| F-34 | Violation shading on the timeline, FAIL badge on the nav | `ReplayView`, `Shell.tsx` | UI-HIDDEN |
| F-35 | Safety: impact per violation (distance walked), speed override | `SafetyView` | UI-HIDDEN |
| F-36 | Bugs & notes: create a bug (with snapshot, steps, deep link), notes, assumptions, tags, filter, export .md / ZIP / notes | `IssuesView`, `bugs.tsx` | UI-HIDDEN |
| F-37 | Issue markers from `lumen-issues.json` on the timeline | palette only | UI-UNDISCOVERABLE |

### D. Exports from the shell

| Id | Capability | Code | Stage-1 state |
|---|---|---|---|
| F-40 | PNG snapshot of the current view (with provenance text chunks) | top bar | UI (hidden on narrow screens) |
| F-41 | Video export (time range, fps, speed, time base) | `ExportDialog` | UI (hidden on narrow screens) |
| F-42 | PNG snapshots at chosen times | `ExportDialog` tab | UI-UNDISCOVERABLE? (palette, or tab inside the video dialog) |

### E. Core results produced only by the CLI

| Id | Capability | Code | Stage-1 state |
|---|---|---|---|
| F-50 | Versioned artefacts with provenance and reproducible id (`seal`, `lumen.metrics/v1`, `lumen.report/v1`) | `metrics-cli.ts`, `provenance.ts` | CLI-ONLY (the UI report has a trace line, not the sealed id: check in stage 3) |
| F-51 | Violations grouped by cause (clusters) | `cluster.ts` | CLI-ONLY (not imported by any view) |
| F-52 | Issue drafts with evidence, repro steps, deep link | `evidence.issueDraft` | CLI-ONLY |
| F-53 | Evidence figures per cluster (SVG) | `figure.ts` | CLI-ONLY |
| F-54 | Impact per cluster (`impact.json`) | `evidence.clusterImpact` | CLI-ONLY (the Safety view computes impact per violation) |
| F-55 | Gate result for CI (exit code, `--gate`), JUnit | `metrics-cli.ts`, `junit.ts` | CLI-ONLY |
| F-56 | Warnings: channels declared without messages; safety requirements verified by nothing (RV-B-02) | `analyze.ts`, `metrics-cli.ts` | channel warning: UI (Inventory + banner, check); unverified safety: CLI-ONLY |
| F-57 | Requirement text lint (vague words, units, conflicts) and thresholds lint | `reqlint.ts`, `tool.ts` | CLI-ONLY |
| F-58 | Evidence references `{{ev:…}}` resolver | `evidence-ref.ts`, `tool.ts` | CLI-ONLY (tool for agents) |
| F-59 | Check-kind catalogue with parameter schemas | `tool.ts kinds` | CLI-ONLY |
| F-60 | `inspect`: schemas, statistics, causality as text | `inspect.ts` | CLI-ONLY (UI equivalents: F-20, F-21, F-25) |
| F-61 | Throughput benchmark | `bench.ts` | CLI-ONLY |
| F-62 | Independent cross-check with the Python suite | `crosscheck.py` | CLI-ONLY |
| F-63 | Synthetic recording generator with injected faults | `gen-synthetic.ts` | CLI-ONLY |
| F-64 | MCAP conformance run | `conformance.ts` | CLI-ONLY |

### F. Agent platform (`scripts/platform.ts`, `src/platform`)

| Id | Capability | Stage-1 state |
|---|---|---|
| F-70 | Run the agent pipeline on a recording (with uploaded requirements, tests, known issues) | CLI-ONLY |
| F-71 | Status of runs; review what a gate covers (`show`) | CLI-ONLY |
| F-72 | Approve / reject G1–G4, reject single items | CLI-ONLY |
| F-73 | Answer the agents' questions | CLI-ONLY |
| F-74 | Gate statistics (Wilson bound per component / defect class) | CLI-ONLY |
| F-75 | Tracker: issues, occurrences, regressions, close with resolution | CLI-ONLY (local tracker files; GitHub through its own UI) |
| F-76 | Requirement registry: seed, history, diff, export, approve proposals | CLI-ONLY |
| F-77 | Ingest recordings, queue, parallel batch | CLI-ONLY |
| F-78 | Retention, deletion cascade, audit log | CLI-ONLY |
| F-79 | Version dashboard (HTML file written by the CLI) | CLI-ONLY (its output is a page, opened outside the app) |
| F-80 | Agent evaluation on the golden sets | CLI-ONLY |
| F-81 | MCP server with 8 core tools | CLI-ONLY (for agents) |

**Count:** 66 capabilities: 35 in the UI by default (A, B, D), 8 behind feature flags (F-30…F-36, plus F-34 shading), 3–4 reachable only by URL or palette, 27 CLI-only (E, F).

**Code vs README.** The README documents the hidden views and the CLI commands. Not in the README: issue markers from `lumen-issues.json` (F-37, palette only); PNG snapshots at chosen times (F-42); the Python-parity section (F-29b). The README states that requirement evaluation "remains available from the command line"; correct, but it does not say that clusters, drafts and figures are CLI-only.

## Stage 2 – Users and proposed place

Users (from `docs/platform/02_workflow.md`): **TE** test engineer analysing a recording · **DEV** component developer reproducing an issue · **SAF** safety owner · **GATE** the human at G1–G4 · **CI** CI integrator · **DATA** data administrator.

| Group | Users | Proposed place | Reason |
|---|---|---|---|
| A, B, D (replay, analysis, exports) | TE, DEV | UI (as today) | the daily work of a person looking at a recording |
| F-30…F-34 requirements: verdicts, thresholds, reports, comparison, shading | TE, SAF, DEV | **UI, visible by default** [agent decision] | the PASS/FAIL per requirement is the central result of the challenge (2.4) and the CLI already gives it to everyone; hiding it in the UI hides the main output from the people who do not use the terminal. The original reason for the flag (staged delivery) is over: the views are tested |
| F-35 safety | SAF | **UI, visible by default** [agent decision] | the safety owner's view; same reasoning |
| F-36 bugs & notes | TE, DEV | **UI, visible by default** [agent decision] | writing a bug with evidence is step 6–7 of the workflow |
| F-37 issue markers | TE | UI, with a visible entry (button / menu), not palette only | otherwise nobody finds it |
| F-42 snapshots at chosen times | TE | UI, visible entry | same |
| F-51…F-54 clusters, drafts, figures, impact per cluster | TE, DEV, GATE | **UI**: "candidate problems" list in the Requirements view, each with its window, requirements, draft text and jump [agent decision] | this is what a test engineer turns into issues; today a UI user sees raw violations only (23 for 9 problems on the synthetic recording) |
| F-56 unverified safety requirements | SAF, TE | **UI** warning in the Requirements view [agent decision] | a safety requirement verified by nothing must not look like a non-event |
| F-50 sealed artefacts | CI, TE | UI export should carry the same provenance as the CLI (commit, thresholds hash, id) | a report exported from the UI must be as reproducible as one from the CLI |
| F-57 requirement lint | SAF, TE | UI when editing thresholds: show lint findings next to the editor [agent decision, Minor] | cheap, prevents vague requirements |
| F-55, F-58…F-64 | CI, agents, tool developers | **CLI** | automation, CI, agents and tool maintenance |
| F-70…F-74 agent pipeline and gates | GATE, TE | **CLI for now, UI later** [agent decision] | the decisions at the gates belong in a UI eventually, but the platform has no server: the app is a static, local-only page (no upload, by design for privacy). A gate UI needs the server decided in ANALYSIS Q2–Q4 (where recordings may be stored). Recorded as a gap with a recommendation, not built |
| F-75 tracker | DEV | the tracker's own UI (GitHub, Jira) | the issues live there |
| F-76…F-78 registry, ingestion, retention, audit | SAF, DATA | CLI for now (same reason as F-70) | |
| F-79 dashboard | SAF, TE | CLI generates a page: acceptable | it is a report, already a page |
| F-80, F-81 | tool developers, agents | CLI | |

**End-to-end tasks and whether they can be done in the UI today (from the code; measured in stage 3):**

| Task | User | Today |
|---|---|---|
| T1 Open a recording, find what is wrong and when | TE | partly: gaps, latency, content are visible; **PASS/FAIL per requirement is hidden** |
| T2 Turn a failure into a bug with evidence | TE | **no** (bug editor hidden; no candidate-problem grouping) |
| T3 Reproduce an issue from its deep link | DEV | yes (link opens the moment) – to verify |
| T4 Decide whether a safety requirement passes, with both profiles | SAF | **no** (requirements and safety views hidden) |
| T5 Tune thresholds from measurements and see the effect | SAF, TE | **no** (apply goes to a hidden view) |
| T6 Compare two reports (before / after a fix) | TE, DEV | **no** (hidden) |
| T7 Export evidence (PNG, video, inventory, diagram) | TE | yes – to verify, incl. phone |
| T8 Approve a gate, answer a question | GATE | no (CLI by decision, see above) |
