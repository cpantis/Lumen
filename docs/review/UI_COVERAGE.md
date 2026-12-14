# StampTrace – are all capabilities available to the user in the interface? (PROMPT_ui_coverage.md)

## Progress

| Stage | Status |
|---|---|
| 1 – Inventory from the code | done |
| 2 – Users and proposed place | done; decisions taken by the agent (the user asked to run all stages without stopping), marked **[agent decision]** |
| 3 – Browser verification | done (2026-12-14) |
| 4 – Fixes | done (2026-12-14) |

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

## Stage 3 – Browser verification

**Setup.** Built app (`npm run build`) served by `vite preview`, which sends the `vercel.json` headers, so every check ran under the production CSP. Chromium through Playwright, desktop 1440×900 and iPhone 13 profile. Recordings: `gen-synthetic.ts` (20 s, all faults) and `gen-estimator.ts` (10 s, faults E1–E6). The CLI reference outputs come from `metrics-cli.ts` on the same file. Scripts and raw outputs stayed in the session scratchpad; the screenshots are in `docs/review/ui-coverage/`.

**What was measured**

| Check | Result |
|---|---|
| Page errors while opening, switching every view, both feature modes | 0 |
| Default navigation | 5 tabs (Replay, Inventory, Causality & latency, Content quality, FOV consistency). Requirements, Safety and Bugs only with `?features=all` |
| Verdicts UI vs CLI (`report-derived.json`, `report-strict.json`) | 16 requirements per profile, 0 differences in verdict or violation count |
| Metrics UI vs CLI (`metrics.json (app)` vs `metrics-cli`) | 107 numeric fields, 0 differences |
| Envelope of UI exports | UI `metrics.json` lacks `schema`, `provenance`, `id`; UI reports have a `trace` line instead of the sealed provenance |
| Estimator recording, requirements view | badge "3 N/A"; no text says that a safety requirement is verified by nothing (`est-requirements.png`). The CLI prints this warning |
| Violations grouped by cause, issue drafts | no grouping and no draft text in any view |
| Issue markers (`lumen-issues.json`) | no button in Replay, Inventory, Requirements or Bugs; found only by typing in the command palette |
| PNG snapshots at chosen times | visible as a tab of the Export video dialog ("PNG snapshots") |
| Phone (iPhone 13) | 8/8 tabs reachable; top bar shows home, palette, theme, help, settings, close. PNG snapshot, Export video and Inspector are hidden; PNG and video only through the palette (`phone.png`) |
| Romanian + light theme | navigation and labels translated; requirements view still has ~25 English words of ~800 (requirement texts and some labels, `ro-light-requirements.png`) |
| Keyboard | every control reachable with Tab; the view tabs have `role="tab"` but ArrowLeft/Right step the replay instead of moving between tabs |
| Deep link `#?src=./demo.mcap&t=5&view=causality` | opens the demo, selects Causality & latency, keeps t=5.000 |
| Thresholds editor | a duplicate id is reported while typing; requirement text lint (vague words, units, conflicts) is not shown |
| Python-suite parity (F-29b) | "Import requirement YAML" present in the Causality view |

**Matrix (states measured; only rows whose state changed from stage 1 or needed a browser to decide)**

| ID | Capability | State measured | Evidence |
|---|---|---|---|
| F-30…F-34 | Requirements, thresholds, reports, A/B, shading | UI-HIDDEN | default nav has 5 tabs |
| F-35 | Safety | UI-HIDDEN | same |
| F-36 | Bugs & notes | UI-HIDDEN | same |
| F-37 | Issue markers | UI | "Issues…" import button on the timeline; the palette only adds a shortcut to the bundled challenge file (corrected, see UI-05) |
| F-40, F-41 | PNG, video on phone | UI-UNDISCOVERABLE (phone) | hidden in the top bar, present in the palette |
| F-42 | Snapshots at chosen times | UI | tab of the video dialog |
| F-32, F-50 | Report and metrics export from the UI | UI-PARTIAL | same numbers as CLI, no sealed provenance |
| F-51, F-52 | Clusters, drafts | CLI-ONLY | not in any view |
| F-56 | Unverified safety requirements | UI-PARTIAL | only "N/A", no warning |
| F-57 | Lint | UI-PARTIAL | duplicate ids only |
| F-18 | Romanian | UI-PARTIAL | ~3 % English left in the requirements view |
| F-05 | Platform link | UI-UNDISCOVERABLE (by design: links come from the platform) | works |
| F-06 | Deep link | UI | works |
| F-29b | Python parity | UI | present |

**Issues**

| ID | Severity | Finding | Recommendation |
|---|---|---|---|
| UI-01 | Major | The PASS/FAIL per requirement, safety impact and bug editor are hidden by default; tasks T1, T2, T4, T5, T6 cannot be done without knowing `?features=all` | show the three views by default |
| UI-02 | Major | A safety requirement that nothing in the recording verifies shows only as N/A; the CLI warns, the UI does not | add the same warning in the Requirements view |
| UI-03 | Major | Exports from the UI carry no sealed provenance (`schema`, `provenance`, `id`), so a report from the UI cannot be traced as one from the CLI | seal the UI exports with the same function |
| UI-04 | Major | Violations grouped by cause and issue drafts exist only in the CLI; in the UI a tester sees 40+ violations for 9 faults | add a "Candidate problems" list (clusters + draft text) |
| UI-05 | — | **Withdrawn.** The stage-3 script searched for buttons named "issue markers"; the timeline has an "Issues…" import button, visible in the replay view (checked in the browser while fixing) | none |
| UI-06 | Minor | On a phone, PNG and video export are reachable only from the palette | accepted: the palette has them; documented |
| UI-07 | Minor | The thresholds editor shows no requirement lint | show `lintThresholds` findings under the editor |
| UI-08 | Minor | View tabs do not follow the ARIA tabs keyboard pattern (arrows) | accepted for now: the arrows are the replay shortcuts and Tab reaches every tab; recorded |
| UI-09 | Minor | ~3 % English left in the Romanian requirements view | covered by the open translation item in REVIEW.md |

UI-06, UI-08 and UI-09 are recorded, not fixed in stage 4 [agent decision].

## Stage 4 – Fixes

Decisions taken by the agent (the user asked to run all stages without stopping): UI-01, UI-02, UI-03, UI-04 and UI-07 fixed; UI-06, UI-08, UI-09 recorded; UI-05 withdrawn.

| Issue | Fix | Test (`tests/e2e/…`) | Fails on the old code |
|---|---|---|---|
| UI-01 | every view shown by default; `?features=basic` keeps the reduced delivery (`src/state/features.ts`, README) | `exports.spec.ts` "by default every view…", "reduced delivery…" | yes (5 tabs) |
| UI-02 | red alert in the Requirements view naming the safety requirements that no topic matched (same rule as `metrics-cli.ts` and the orchestrator) | `ui-coverage.spec.ts` UI-02 (+ a control: no alert on the demo) | yes; the control passes on both, as intended |
| UI-03 | `report-*.json`, `metrics.json (app)`, `issue-drafts-*.json` and the Python comparison are sealed like the CLI: `schema`, `provenance` (tool, version, commit, thresholds SHA-256, runtime, core libraries), content `id`; timestamp in `generated_at`, outside the id. `LIBRARY` moved to `src/core/library.ts` so the app and the CLI name the same libraries | UI-03: envelope present, same id on two exports | yes |
| UI-04 | "Candidate problems" section: `clusterViolations` with the CLI's rule, one row per cluster (window, requirements, topics, count, origin hint, safety), click to jump, expandable issue draft (origin, repro steps, deep link, open questions), sealed `issue-drafts-<profile>.json` | UI-04 | yes |
| UI-07 | `lintThresholds` findings listed under the thresholds section while editing | UI-07: a vague word in REQ-IN-01 is reported | yes |

The old-code run used the same tests with `?features=all`, so each one failed for its own missing feature and not only because the view was hidden.

**Verification after stage 4.** typecheck 0 · unit 259 passed, 9 skipped · e2e 50 / 50 (under the production CSP) · conformance 416 / 416 · check:english 0 · build OK · agent eval 27 PASS · `npm audit --omit=dev` 0.

**Still not in the UI, by decision:** the agent gates, registry, ingestion, retention and audit (F-70…F-78) need a server; they stay in the CLI until ANALYSIS Q2–Q4 are answered. Figures per cluster (F-53) and impact per cluster (F-54) are in the CLI only; the Safety view covers impact per violation.
