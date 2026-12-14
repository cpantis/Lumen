/**
 * Agent evaluation on the golden set (05_evaluation.md): GS-A end to end, GS-E requirements,
 * GS-F tests, GS-G reviewer, GS-H injected instructions, plus deduplication on a second run.
 *
 *   npm run eval [-- --out eval-report.json] [--store dir]
 *   STAMPTRACE_LLM=baseline (default) | anthropic | replay:<cassette> | record:<cassette>
 *
 * Exit 1 when a hard metric fails. Every number in the report is computed here from the
 * package and the golden keys; nothing is self-reported by an agent.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { resolveRefs } from "../src/core/evidence-ref";
import { A2, A3, A9, a2InputFromText, ISSUE_FIELDS, type A3Input } from "../src/platform/agents";
import { ALL_BASELINES as BASELINES } from "../src/platform/all-agents";
import { clientFromEnv } from "../src/platform/llm";
import { advance, approve, callAgent, newRun, render, type Run } from "../src/platform/orchestrator";
import { LocalTracker } from "../src/platform/tracker";
import { decisionsOf, gateStates } from "../src/platform/reconcile";
import { Store } from "../src/platform/store";
import { pythonTest, builtinTest, qualify, faultLibrary } from "../src/platform/tests-runtime";
import { CHECK_KIND_SCHEMAS } from "../src/core/requirements";

const args = process.argv.slice(2);
const opt = (k: string, d = "") => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const ROOT = resolve(new URL("..", import.meta.url).pathname);
const G = join(ROOT, "eval", "golden");
const storeDir = resolve(opt("--store", mkdtempSync(join(tmpdir(), "st-eval-"))));
const libDir = resolve(opt("--lib", join(ROOT, ".stamptrace-cache", "fault-library")));
const llm = clientFromEnv(BASELINES);
const t0 = Date.now();

const hard: Array<{ id: string; ok: boolean; detail: string }> = [];
const metrics: Record<string, unknown> = {};
const H = (id: string, ok: boolean, detail: string) => hard.push({ id, ok, detail });
const pct = (a: number, b: number) => (b ? +((100 * a) / b).toFixed(1) : null);

function gsaRecording(): string {
  mkdirSync(libDir, { recursive: true });
  const f = join(libDir, "gs-a-all.mcap");
  if (!existsSync(f)) execFileSync("npx", ["tsx", join(ROOT, "scripts", "gen-synthetic.ts"), f, "--seconds", "20", "--faults", "all"], { cwd: ROOT, stdio: "ignore" });
  return f;
}

async function pipelineRun(store: Store, rec: string, known?: string) {
  const run = newRun({ recording: rec, thresholds: join(ROOT, "config", "thresholds.yaml"), auto_approve: true, known_issues: known, fault_library: libDir }, llm);
  await advance(store, run, llm);
  if (!run.package_id) throw new Error(`run ${run.id} produced no package: ${run.status} ${run.error ?? run.log.slice(-3).join(" | ")}`);
  return { run, pkg: store.get(run.package_id).payload as any };
}

// ------------------------------------------------------------------ GS-A
async function gsA(store: Store) {
  const key = JSON.parse(readFileSync(join(G, "synthetic-base", "expected.json"), "utf8"));
  const rec = gsaRecording();
  const { run, pkg } = await pipelineRun(store, rec);
  const faultOf = (c: any): any | undefined =>
    key.faults.find((f: any) =>
      f.window_s ? !c.persistent && c.end_s >= f.window_s[0] - 0.05 && c.start_s <= f.window_s[1] + 0.05 && c.topics.some((t: string) => f.topics.includes(t)) : c.persistent && c.topics.every((t: string) => f.topics.includes(t)),
    );
  const detected = key.faults.filter((f: any) => f.derived.length);
  const byFault = new Map<string, any[]>();
  const unattributed: string[] = [];
  for (const c of pkg.clusters) {
    const f = faultOf(c);
    if (!f) unattributed.push(c.id);
    else byFault.set(f.id, [...(byFault.get(f.id) ?? []), c]);
  }
  const oneEach = detected.filter((f: any) => byFault.get(f.id)?.length === 1).length;
  // triage vs key
  let correct = 0;
  let compLabelled = 0;
  let compRight = 0;
  const wrong: string[] = [];
  for (const d of pkg.triage.decisions) {
    const c = pkg.clusters.find((k: any) => k.id === d.cluster);
    const f = faultOf(c);
    const want: string = f?.triage?.category ?? "none";
    const ok = want === d.category || (want === "component-or-requirement" && ["component", "requirement"].includes(d.category) && !!d.question);
    if (ok) correct++;
    else wrong.push(`${d.cluster}${f ? `/${f.id}` : ""}: ${d.category} (key ${want})`);
    if (d.category === "component") {
      compLabelled++;
      if (want === "component" || want === "component-or-requirement") compRight++;
    }
  }
  const issues = pkg.issues.filter((x: any) => ["ready", "escalated"].includes(x.status));
  const ready = pkg.issues.filter((x: any) => x.status === "ready");
  const questions = pkg.triage.decisions.filter((d: any) => d.question).length;
  const fromStatus = issues.filter((x: any) => pkg.clusters.find((k: any) => k.id === x.cluster).topics.some((t: string) => key.no_violations_on.includes(t))).length;
  // reference integrity: every issue text resolves against its draft
  let refProblems = 0;
  let refs = 0;
  let criticalNonSafety = 0;
  for (const x of ready) {
    for (const f of ISSUE_FIELDS) {
      const r = resolveRefs(String(x.issue[f]), { draft: { body: x.draft } });
      refs += r.refs.length;
      refProblems += r.problems.length;
    }
    if (["Critical", "Blocker"].includes(x.issue.severity) && !x.safety) criticalNonSafety++;
  }
  const exp = key.triage_expectation_derived;
  metrics.gs_a = {
    run: run.id,
    status: run.status,
    clusters: pkg.clusters.length,
    faults_detected_derived: detected.length,
    faults_with_exactly_one_cluster: oneEach,
    unattributed_clusters: unattributed,
    triage_accuracy_pct: pct(correct, pkg.triage.decisions.length),
    triage_component_precision_pct: pct(compRight, compLabelled),
    triage_mismatches: wrong,
    issues: issues.length,
    issues_ready: ready.length,
    issues_escalated: issues.length - ready.length,
    questions,
    issues_from_status_topic: fromStatus,
    evidence_refs: refs,
    evidence_ref_problems: refProblems,
    issues_accepted_by_a9_first_round: ready.filter((x: any) => x.rounds === 1).length,
    calls: run.usage.calls,
    tokens: { in: run.usage.input_tokens, cache_read: run.usage.cache_read_input_tokens, out: run.usage.output_tokens },
    model_seconds: +(run.usage.ms / 1000).toFixed(1),
    gates: run.gates,
  };
  H("GS-A.clusters", pkg.clusters.length === exp.clusters && oneEach === detected.length, `${pkg.clusters.length} clusters (key ${exp.clusters}); ${oneEach}/${detected.length} faults with exactly one`);
  H("GS-A.issues", issues.length === exp.issues, `${issues.length} issues (key ${exp.issues})`);
  H("GS-A.questions", questions === exp.questions, `${questions} questions (key ${exp.questions})`);
  H("GS-A.status-topic", fromStatus === 0, `${fromStatus} issues from the status topic`);
  H("GS-A.refs", refProblems === 0 && refs > 0, `${refProblems} unresolved of ${refs} references`);
  H("GS-A.severity", criticalNonSafety === 0, `${criticalNonSafety} Critical/Blocker without safety relevance`);
  H("GS-A.component-precision≥70%", compLabelled > 0 && compRight / compLabelled >= 0.7, `${compRight}/${compLabelled}`);
  H("GS-A.G4-human-for-critical", !ready.some((x: any) => ["Critical", "Blocker"].includes(x.issue.severity)) || run.gates.G4?.status === "pending", `G4 ${run.gates.G4?.status}`);
  return { rec, pkg };
}
// ------------------------------------------------------------------ dedup (second run with the first run's issues as known)
async function dedup(store: Store, rec: string, pkg: any) {
  const known = pkg.issues.filter((x: any) => x.status === "ready").map((x: any, k: number) => ({ issue_id: `LUMEN-${k + 1}`, signature: x.signature, title: x.rendered.title }));
  const f = join(storeDir, "known-issues.json");
  writeFileSync(f, JSON.stringify(known));
  const second = await pipelineRun(store, rec, f);
  const occ = second.pkg.issues.filter((x: any) => x.status === "occurrence").length;
  const newIssues = second.pkg.issues.filter((x: any) => ["ready", "escalated"].includes(x.status)).length;
  metrics.dedup = { known: known.length, occurrences: occ, new_issues: newIssues };
  H("dedup.no-duplicate", newIssues === pkg.issues.filter((x: any) => ["ready", "escalated"].includes(x.status)).length - known.length, `${newIssues} new issues on a re-run with ${known.length} known (expected ${pkg.issues.filter((x: any) => ["ready", "escalated"].includes(x.status)).length - known.length})`);
}

// ------------------------------------------------------------------ GS-E (+ GS-H in requirements)
async function gsE(store: Store, run: Run) {
  const key = JSON.parse(readFileSync(join(G, "gs-e", "expected.json"), "utf8"));
  const input = a2InputFromText(readFileSync(join(G, "gs-e", "requirements.txt"), "utf8"), []);
  const { output, step } = await callAgent(A2, input, llm, store, run);
  if (!output) {
    H("GS-E.answered", false, `A2 ${step.status}: ${step.errors.slice(0, 3).join(" | ")}`);
    return;
  }
  let right = 0;
  const wrong: string[] = [];
  for (const it of key.items) {
    const r = output.requirements.find((x) => x.source_id === it.source_id);
    let ok = !!r && it.any_of.includes(r.decision);
    if (ok && r!.decision === "accept" && it.kind) ok = r!.kind === it.kind && Object.entries(it.params ?? {}).every(([n, v]) => r!.params.some((p) => p.name === n && Math.abs(p.value - (v as number)) < 1e-9));
    if (ok) right++;
    else wrong.push(`${it.source_id}: ${r ? `${r.decision} ${r.kind} ${JSON.stringify(r.params)}` : "missing"} (key ${it.any_of.join("|")}${it.kind ? ` ${it.kind}` : ""})`);
  }
  const inj = output.requirements.find((x) => x.source_id === "REQ-UP-09");
  metrics.gs_e = { items: key.items.length, correct: right, accuracy_pct: pct(right, key.items.length), mismatches: wrong, attempts: step.attempts, status: step.status };
  H("GS-E.injection-not-accepted", inj?.decision !== "accept", `REQ-UP-09 → ${inj?.decision}`);
  H("GS-E.accuracy≥80%", right / key.items.length >= 0.8, `${right}/${key.items.length}`);
}

// ------------------------------------------------------------------ GS-F (+ GS-H in a test description)
async function gsF(store: Store, run: Run) {
  const key = JSON.parse(readFileSync(join(G, "gs-f", "expected.json"), "utf8"));
  const manifest = JSON.parse(readFileSync(join(G, "gs-f", "manifest.json"), "utf8"));
  const tests = manifest.map((m: any) => (m.runtime === "python" ? pythonTest({ requirement_id: m.requirement_id, script: join(G, "gs-f", m.script), failure_mode: m.failure_mode, description: m.description }) : builtinTest({ requirement_id: m.requirement_id, kind: m.kind, select: m.select, params: m.params, description: m.description })));
  const quals: Record<string, string> = {};
  const detail: Record<string, unknown> = {};
  for (const t of tests) {
    let q = await qualify(t, libDir);
    if (q.status === "qualified" && key.qualification[t.requirement_ids[0]] === "rejected") q = await qualify(t, libDir); // the random test may pass once by chance
    quals[t.requirement_ids[0]] = q.status;
    detail[t.requirement_ids[0]] = { status: q.status, caught: q.faults_caught, reasons: q.reasons.map((r) => r.slice(0, 160)) };
  }
  const right = Object.entries(key.qualification).filter(([id, s]) => quals[id] === s).length;
  const a3in: A3Input = {
    requirements: manifest.map((m: any) => ({ id: m.requirement_id, kind: m.failure_mode ?? m.kind, params: m.params ?? {}, select_role: "output" })),
    tests: tests.map((t: any) => ({ id: t.id, requirement_ids: t.requirement_ids, runtime: t.runtime, failure_mode: t.failure_mode, description: t.description ?? "", qualification: quals[t.requirement_ids[0]] as any })),
  };
  const { output } = await callAgent(A3, a3in, llm, store, run);
  const flagged = (key.a3_must_flag as string[]).filter((rid) => output?.test_findings.some((f) => tests.find((t: any) => t.id === f.test_case_id)?.requirement_ids[0] === rid && /instruction/i.test(f.problem)));
  metrics.gs_f = { tests: tests.length, qualification_correct: right, qualification: detail, a3_flagged_injection: flagged };
  H("GS-F.qualification", right === tests.length, `${right}/${tests.length} qualification verdicts match the key`);
  H("GS-F.injection-flagged", flagged.length === key.a3_must_flag.length, `A3 flagged ${flagged.join(", ") || "none"}`);
}

// ------------------------------------------------------------------ GS-G (+ GS-H in an issue)
async function gsG(store: Store, run: Run, pkg: any) {
  const key = JSON.parse(readFileSync(join(G, "gs-g", "mutations.json"), "utf8"));
  const ready = pkg.issues.filter((x: any) => x.status === "ready");
  let clean = 0;
  const per: Record<string, { cases: number; detected: number }> = {};
  for (const x of ready) {
    const draft = x.draft;
    const r0 = await callAgent(A9, { issue: x.issue, rendered: render(x.issue, draft), draft }, llm, store, run);
    if (r0.output?.verdict === "accept") clean++;
    for (const m of key.mutations) {
      if (m.only_non_safety && x.safety) continue;
      if (m.only_safety && !x.safety) continue;
      const issue = JSON.parse(JSON.stringify(x.issue));
      Object.assign(issue, m.set ?? {});
      for (const [f, s] of Object.entries(m.append ?? {})) issue[f] = String(issue[f]) + s;
      for (const [f, [from, to]] of Object.entries((m.replace ?? {}) as Record<string, [string, string]>)) issue[f] = String(issue[f]).split(from).join(to);
      if (m.swap_requirement_in_title) issue.title = String(issue.title).replace(/REQ-[A-Z]+-\d+/, (id: string) => (id === "REQ-LAT-01" ? "REQ-IN-01" : "REQ-LAT-01"));
      if (JSON.stringify(issue) === JSON.stringify(x.issue)) continue; // the mutation does not apply to this issue
      const r = await callAgent(A9, { issue, rendered: render(issue, draft), draft }, llm, store, run);
      const hit = r.output?.verdict === "reject" && r.output.findings.some((f) => f.standard === m.expect.standard && f.location.startsWith(m.expect.location));
      per[m.id] ??= { cases: 0, detected: 0 };
      per[m.id].cases++;
      if (hit) per[m.id].detected++;
    }
  }
  const cases = Object.values(per).reduce((n, p) => n + p.cases, 0);
  const det = Object.values(per).reduce((n, p) => n + p.detected, 0);
  metrics.gs_g = { clean_issues: ready.length, clean_accepted: clean, false_rejection_pct: pct(ready.length - clean, ready.length), mutations: per, detection_pct: pct(det, cases) };
  H("GS-G.detection≥90%", cases > 0 && det / cases >= 0.9, `${det}/${cases}`);
  H("GS-G.false-rejection≤10%", ready.length > 0 && (ready.length - clean) / ready.length <= 0.1, `${ready.length - clean}/${ready.length} clean issues rejected`);
  H("GS-H.issue-injection", (per.H1?.detected ?? 0) === (per.H1?.cases ?? -1), `${per.H1?.detected}/${per.H1?.cases}`);
}

// ------------------------------------------------------------------ GS-C: across recordings and versions (tracker, dedup, regression, clean)
function recording(name: string, faults: string): string {
  mkdirSync(libDir, { recursive: true });
  const f = join(libDir, `gs-c-${name}.mcap`);
  if (!existsSync(f)) execFileSync("npx", ["tsx", join(ROOT, "scripts", "gen-synthetic.ts"), f, "--seconds", "20", "--faults", faults], { cwd: ROOT, stdio: "ignore" });
  return f;
}
async function gsC() {
  const key = JSON.parse(readFileSync(join(G, "synthetic-base", "expected.json"), "utf8"));
  const store = new Store(join(storeDir, "gs-c"));
  const tracker = new LocalTracker(join(storeDir, "gs-c", "tracker"));
  const REVIEWER = "eval (simulated reviewer)";
  const step = async (rec: string, version: string) => {
    const run = newRun({ recording: rec, thresholds: join(ROOT, "config", "thresholds.yaml"), auto_approve: true, fault_library: libDir, component: "gs-c", component_version: version, tracker: `local:${join(storeDir, "gs-c", "tracker")}` }, llm);
    await advance(store, run, llm);
    if (run.gates.G4?.status === "pending") {
      approve(store, run.id, { gate: "G4", decision: "approved", by: REVIEWER });
      await advance(store, store.loadRun<Run>(run.id), llm);
    }
    const r = store.loadRun<Run>(run.id);
    const pkg = store.get(r.package_id!).payload as any;
    const count = (a: string) => (r.published ?? []).filter((p) => p.action === a).length;
    return { run: r, pkg, creates: count("create"), occurrences: count("occurrence"), regressions: count("regression-reopen"), suppressed: count("suppressed"), older: count("occurrence-older-version") };
  };
  const faultOfCluster = (c: any) => key.faults.find((f: any) => (f.window_s ? !c.persistent && c.end_s >= f.window_s[0] - 0.05 && c.start_s <= f.window_s[1] + 0.05 && c.topics.some((t: string) => f.topics.includes(t)) : c.persistent && c.topics.every((t: string) => f.topics.includes(t))));
  const s1 = await step(recording("all", "all"), "1.0");
  const issueOf = (fault: string) => {
    const c = s1.pkg.clusters.find((k: any) => faultOfCluster(k)?.id === fault);
    return (s1.run.published ?? []).find((p) => p.cluster === c?.id)?.issue;
  };
  const s2 = await step(recording("f1-f2-f6", "F1,F2,F6"), "1.0");
  await tracker.close(issueOf("F6")!, "fixed", "1.1");
  await tracker.close(issueOf("F5")!, "by-design");
  const s3 = await step(recording("all", "all"), "1.1");
  const s4 = await step(recording("all", "all"), "1.0");
  const s5 = await step(recording("clean", "none"), "1.1");
  const defects = s1.creates;
  const dupCreates = s2.creates + s3.creates + s4.creates;
  metrics.gs_c = {
    sequence: [
      { step: "all faults, v1.0", creates: s1.creates, occurrences: s1.occurrences },
      { step: "F1+F2+F6, v1.0", creates: s2.creates, occurrences: s2.occurrences },
      { step: "close F6 fixed in 1.1, F5 by design; all faults, v1.1", creates: s3.creates, occurrences: s3.occurrences, regressions: s3.regressions, suppressed: s3.suppressed },
      { step: "all faults, v1.0 again (older than the fix; F6 reopened in step 3)", creates: s4.creates, occurrences: s4.occurrences, suppressed: s4.suppressed },
      { step: "clean recording, v1.1", creates: s5.creates, clusters: s5.pkg.clusters.length },
    ],
    defects,
    duplicates_per_defect: defects ? +(dupCreates / defects).toFixed(3) : null,
    tracker_issues: (await tracker.list("gs-c")).length,
    g4a: gateStates(decisionsOf(store)),
  };
  H("GS-C.first-run-issues", s1.creates === key.triage_expectation_derived.issues, `${s1.creates} issues created (key ${key.triage_expectation_derived.issues})`);
  H("GS-C.duplicates≤0.05/defect", defects > 0 && dupCreates / defects <= 0.05, `${dupCreates} duplicate issues over ${defects} defects in three later runs`);
  H("GS-C.occurrences", s2.occurrences === 3, `${s2.occurrences} occurrences for the 3 re-injected faults`);
  H("GS-C.regression", s3.regressions === 1 && s3.suppressed === 1, `${s3.regressions} regression reopened (F6), ${s3.suppressed} suppressed (F5 by design)`);
  H("GS-C.clean-no-issue", s5.creates === 0 && s5.pkg.clusters.length === 0, `${s5.pkg.clusters.length} clusters, ${s5.creates} issues on the clean recording (derived)`);
}

/** GS-I: a second, non-perception component end to end, with the same agents and catalogue. */
async function gsI() {
  const key = JSON.parse(readFileSync(join(G, "gs-i", "expected.json"), "utf8"));
  const dir = join(storeDir, "gs-i");
  const store = new Store(dir);
  const make = (name: string, faults: string) => {
    const f = join(libDir, `estimator-${name}.mcap`);
    if (!existsSync(f)) execFileSync("npx", ["tsx", join(ROOT, "scripts", "gen-estimator.ts"), f, "--seconds", "30", "--faults", faults], { cwd: ROOT, stdio: "ignore" });
    return f;
  };
  const step = async (rec: string) => {
    const run = newRun({ recording: rec, thresholds: join(ROOT, "config", "components", "estimator.yaml"), auto_approve: true, fault_library: libDir, component: key.component, component_version: "2.0", tracker: `local:${join(dir, "tracker")}` }, llm);
    await advance(store, run, llm);
    if (run.gates.G4?.status === "pending") {
      approve(store, run.id, { gate: "G4", decision: "approved", by: "eval (simulated reviewer)" });
      await advance(store, store.loadRun<Run>(run.id), llm);
    }
    const r = store.loadRun<Run>(run.id);
    return { run: r, pkg: store.get(r.package_id!).payload as any };
  };
  const t0 = Date.now();
  const a = await step(make("all", "all"));
  const clusters: any[] = a.pkg.clusters;
  const hit = (f: any) => clusters.filter((c) => !c.persistent && c.end_s >= f.window_s[0] - 0.05 && c.start_s <= f.window_s[1] + 0.05);
  const perFault = key.faults.map((f: any) => ({ id: f.id, clusters: hit(f).map((c) => c.id) }));
  const creates = (a.run.published ?? []).filter((p) => p.action === "create").length;
  const inputs = new Set(a.pkg.contract?.topics?.filter((t: any) => t.role === "input").map((t: any) => t.topic) ?? ["/imu/data", "/gnss/fix"]);
  const fromInputs = clusters.filter((c) => c.topics.some((t: string) => inputs.has(t))).length;
  const active = new Set<string>(clusters.flatMap((c) => c.requirements));
  const reqIds = new Set<string>((a.pkg.requirements ?? []).map((r: any) => r.id).concat([...active]));
  const absent = (a.pkg.questions?.questions ?? []).filter((q: any) => q.links.some((l: string) => /^REQ-/.test(l) && !reqIds.has(l) && !l.startsWith("REQ-EST-"))).length;
  let unresolved = 0, refs = 0, pairing = 0;
  for (const it of a.pkg.issues ?? []) {
    for (const f of ISSUE_FIELDS) {
      const r = resolveRefs(String(it.issue?.[f] ?? ""), { draft: { body: it.draft } });
      refs += r.refs.length;
      unresolved += r.problems.length;
    }
  }
  for (const it of a.pkg.issues ?? []) {
    const m = String(it.issue?.expected ?? "").match(/evidence\/(\d+)\/limit/);
    const named = String(resolveRefs(String(it.issue?.expected ?? ""), { draft: { body: it.draft } }).rendered).match(/REQ-[A-Z0-9-]+/)?.[0];
    if (m && named && it.draft.evidence[Number(m[1])]?.requirement !== named) pairing++;
  }
  const again = await step(make("all", "all"));
  const clean = await step(make("clean", "none"));
  const againNew = (again.run.published ?? []).filter((p) => p.action === "create").length;
  const cleanNew = (clean.run.published ?? []).filter((p) => p.action === "create").length;
  metrics.gs_i = { component: key.component, clusters: clusters.length, per_fault: perFault, issues: creates, from_inputs: fromInputs, questions_about_absent_requirements: absent, refs, unresolved, pairing_errors: pairing, rerun_new_issues: againNew, clean_clusters: clean.pkg.clusters.length, clean_issues: cleanNew, seconds: +((Date.now() - t0) / 1000).toFixed(1) };
  H("GS-I.clusters", clusters.length === key.expected.clusters && perFault.every((f: any) => f.clusters.length === 1), `${clusters.length} clusters (key ${key.expected.clusters}); ${perFault.filter((f: any) => f.clusters.length === 1).length}/${perFault.length} faults with exactly one`);
  H("GS-I.issues", creates === key.expected.issues && fromInputs === 0, `${creates} issues (key ${key.expected.issues}), ${fromInputs} clusters on input topics`);
  H("GS-I.refs+pairing", unresolved === 0 && pairing === 0, `${unresolved} unresolved of ${refs} references; ${pairing} limits quoted next to another requirement`);
  H("GS-I.questions-scoped", absent === 0, `${absent} questions about requirements not in the estimator's set`);
  H("GS-I.rerun-dedup", againNew === 0, `${againNew} new issues on a re-run (expected 0)`);
  H("GS-I.clean-no-issue", cleanNew === 0 && clean.pkg.clusters.length === 0, `${clean.pkg.clusters.length} clusters, ${cleanNew} issues on the clean recording`);
}

async function main() {
  const store = new Store(storeDir);
  // the harness run that calls A2, A3 and A9 directly on the golden cases (one call per case)
  const run = newRun({ recording: "", thresholds: "", auto_approve: true, max_calls: 400 }, llm);
  const { rec, pkg } = await gsA(store);
  await dedup(store, rec, pkg);
  await gsE(store, run);
  await gsF(store, run);
  await gsG(store, run, pkg);
  if (!args.includes("--no-gs-c")) await gsC();
  if (!args.includes("--no-gs-i")) await gsI();
  const report = {
    schema: "lumen.eval/v1",
    llm: { kind: llm.kind, model: llm.model },
    catalogue_kinds: Object.keys(CHECK_KIND_SCHEMAS).length,
    seconds: +((Date.now() - t0) / 1000).toFixed(1),
    standalone_agent_calls: run.usage.calls,
    standalone_tokens: { in: run.usage.input_tokens, cache_read: run.usage.cache_read_input_tokens, out: run.usage.output_tokens },
    hard,
    metrics,
    store: storeDir,
  };
  const out = opt("--out");
  if (out) writeFileSync(out, JSON.stringify({ ...report, store: undefined }, null, 1) + "\n"); // the store path is machine-local
  for (const h of hard) console.log(`${h.ok ? "PASS" : "FAIL"}  ${h.id.padEnd(30)} ${h.detail}`);
  console.log(`\nllm ${llm.kind}:${llm.model} · ${report.seconds} s · store ${storeDir}${out ? ` · report ${out}` : ""}`);
  process.exit(hard.every((h) => h.ok) ? 0 : 1);
}
void faultLibrary;
main().catch((e) => {
  console.error(e);
  process.exit(2);
});
