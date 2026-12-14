/**
 * Deterministic orchestrator (03_architecture.md K1, §5): a state machine, not an agent.
 *
 *   intake → analysis (core) → A1 contract → G1 → A2 requirements → G2 (requirement set + tests)
 *   → test qualification → A3 coverage → evaluate (derived) → clusters → A6 triage → G3
 *   → drafts → A7 issue → A9 review (retry A7 with the findings) → G4 → package
 *
 * Every call to `advance` recomputes the deterministic steps (cheap, reproducible) and reuses
 * agent outputs from the store (keyed by agent + version + input), so a run can stop at a gate,
 * wait for a human, and resume without new model calls. An approval is bound to the content id
 * of what was approved: if that content changes on resume, the gate opens again.
 *
 * Gates: G1 contract (skipped when the topic contract matches one approved before and A1 changed
 * nothing), G2 requirements and tests, G3 triage, G4 issues. `autoApprove` exists for evaluation
 * runs only and is recorded as such; Critical / Blocker issues are never auto-approved.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import AjvMod from "ajv";
import { clusterViolations, type ViolationCluster } from "../core/cluster";
import { resolveRefs } from "../core/evidence-ref";
import { issueDraft } from "../core/evidence";
import { canonicalJson } from "../core/provenance";
import { CHECK_KIND_SCHEMAS, evaluate, parseThresholds, type RequirementDef, type RequirementResult, type ThresholdsConfig } from "../core/requirements";
import { sha256Hex } from "../core/sha256";
import { audit, fileSha256 } from "./ingest";
import type { Analysis, Role, TopicData } from "../core/types";
import { A1, A2, A3, A6, A7, A9, a2InputFromText, ISSUE_FIELDS, type A1Input, type A2Output, type A3Input, type A3Output, type A6Input, type A6Output, type A7Output, type A9Output, type AgentDef } from "./agents";
import { requestKey, type LlmClient, type LlmUsage } from "./llm";
import { Store, type Envelope } from "./store";
import { autoPublishable, decisionsOf, gateStates, plan as planIssues, publish, type Candidate, type PlanItem, type PublishResult } from "./reconcile";
import { trackerFromSpec, type Tracker } from "./tracker";
import { Registry, type RequirementSet } from "./registry";
import { A4, A5, A8, a4Input, a5Input, type A4Output, type A5Output, type A8Input, type A8Output } from "./agents2";
import { speedOf } from "../core/evidence";
import yaml from "js-yaml";
import { analysisOf, builtinTest, pythonTest, qualify, runTest, type Qualification, type TestCase, type TestResult } from "./tests-runtime";

const Ajv = ((AjvMod as unknown as { default?: unknown }).default ?? AjvMod) as typeof AjvMod;
const ajv = new (Ajv as any)({ allErrors: true, strict: false });
const ROOT = resolve(new URL("../..", import.meta.url).pathname);

export type GateId = "G1" | "G2" | "G3" | "G4";
export interface Gate {
  status: "pending" | "approved" | "rejected" | "auto-approved" | "skipped";
  subject?: string;
  what: string;
  by?: string;
  at?: string;
  note?: string;
  /** G4: clusters the reviewer refused (not published) */
  rejected_items?: string[];
  /**
   * G4: what the decision covers, one key per issue text to open or issue to reopen. A later
   * state whose keys are a subset is still covered (e.g. an issue that a parallel run created
   * meanwhile becomes an occurrence: less to open, nothing new to judge).
   */
  items?: string[];
}
export interface AgentStep {
  agent: string;
  key: string;
  status: "accepted" | "escalated" | "refused" | "cached";
  attempts: number;
  errors: string[];
  usage: LlmUsage;
  ms: number;
  model: string;
  output_id?: string;
}
export interface RunConfig {
  recording: string;
  thresholds: string;
  requirements_text?: string;
  tests_manifest?: string;
  known_issues?: string;
  auto_approve?: boolean;
  max_calls?: number;
  max_tokens?: number;
  fault_library?: string;
  /** component under test and its version (firmware / build): scope of signatures and regressions */
  component?: string;
  component_version?: string;
  /** local | local:<dir> | github:<owner/repo>; absent = no tracker (package only) */
  tracker?: string;
  /** webhook for gate notifications (POST JSON); absent = outbox artefact only */
  notify_url?: string;
  /** SHA-256 of the recording (set by ingestion, or computed on the first step): traceability of every artefact and occurrence */
  recording_sha256?: string;
  /** who started the run (audit log); defaults to "cli" */
  started_by?: string;
}
export interface Run {
  id: string;
  created_at: string;
  status: "running" | "waiting" | "done" | "rejected" | "budget-exceeded" | "failed";
  config: RunConfig;
  llm: { kind: string; model: string };
  gates: Partial<Record<GateId, Gate>>;
  steps: AgentStep[];
  log: string[];
  package_id?: string;
  published?: PublishResult[];
  registry_proposal?: string;
  registry_base?: string;
  escalations?: string[];
  usage: LlmUsage & { calls: number; ms: number };
  error?: string;
}

export interface Approval {
  gate: GateId;
  decision: "approved" | "rejected";
  by: string;
  note?: string;
  /** G4 only: clusters not to publish */
  reject_items?: string[];
}

class BudgetExceeded extends Error {}

export function newRun(cfg: RunConfig, llm: LlmClient): Run {
  const id = `run-${new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "")}-${sha256Hex(new TextEncoder().encode(canonicalJson(cfg) + Math.random())).slice(0, 6)}`;
  return { id, created_at: new Date().toISOString(), status: "running", config: cfg, llm: { kind: llm.kind, model: llm.model }, gates: {}, steps: [], log: [], usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, calls: 0, ms: 0 } };
}

/** Records a developer's answer to a question of a run (A8); the question is not asked again for this component version. */
export function answer(store: Store, runId: string, questionId: string, text: string, by: string) {
  by = namedHuman(by, "an answer");
  const run = store.loadRun<Run>(runId);
  const pkg = run.package_id ? (store.get(run.package_id).payload as any) : null;
  const q = pkg?.questions?.questions?.find((x: any) => x.id === questionId);
  if (!q) throw new Error(`question ${questionId} not found in ${runId}`);
  return store.put({ schema: "lumen.answer/v1", origin: "human", produced_by: { kind: "human", name: by, version: "1" }, inputs: [run.package_id!], context: { code_commit: "", run: runId, component: run.config.component ?? "default" }, payload: { component: run.config.component ?? "default", component_version: run.config.component_version ?? "", question: q.text, links: q.links, answer: text, by, branch: q.branches.find((b: any) => b.answer.toLowerCase().startsWith(text.toLowerCase().slice(0, 3)))?.consequence ?? null } });
}

/** A human decision carries the name of the human: a blank name is not a decision. */
export function namedHuman(by: string | undefined, what: string): string {
  const name = String(by ?? "").trim();
  if (!name) throw new Error(`${what} needs the name of the human who decides (--by <name>)`);
  return name;
}

export function approve(store: Store, runId: string, a: Approval): Run {
  a = { ...a, by: namedHuman(a.by, `a ${a.gate} decision`) };
  const run = store.loadRun<Run>(runId);
  const g = run.gates[a.gate];
  if (!g || g.status !== "pending") throw new Error(`gate ${a.gate} of ${runId} is not waiting for a decision (${g?.status ?? "not reached"})`);
  run.gates[a.gate] = { ...g, status: a.decision, by: a.by, at: new Date().toISOString(), note: a.note, ...(a.reject_items?.length ? { rejected_items: a.reject_items } : {}) };
  if (a.decision === "approved" && a.gate === "G1") store.put({ schema: "lumen.approved-contract/v1", origin: "human", produced_by: { kind: "human", name: a.by, version: "1" }, inputs: [g.subject!], context: { code_commit: "" }, payload: { subject: g.subject } });
  run.status = a.decision === "rejected" ? "rejected" : "running";
  run.log.push(`${a.gate} ${a.decision} by ${a.by}${a.note ? `: ${a.note}` : ""}`);
  store.saveRun(run);
  audit(store, { user: a.by, action: "gate-decision", target: `${runId}/${a.gate}`, detail: `${a.decision}${a.reject_items?.length ? `, rejected ${a.reject_items.join(",")}` : ""}${a.note ? `: ${a.note}` : ""}` });
  return run;
}

// ---------------------------------------------------------------- agent step
async function runAgent<I, O>(def: AgentDef<I, O>, input: I, llm: LlmClient, store: Store, run: Run, maxRetries = 2, extraFeedback: string[] = []): Promise<{ output: O | null; step: AgentStep }> {
  if (llm.kind === "baseline") maxRetries = 0; // deterministic: a retry gives the same answer
  const validate = ajv.compile(def.schema);
  const base = { agent: def.name, agentVersion: def.version, system: def.system, input, schema: def.schema, effort: def.effort };
  const key0 = requestKey({ ...base, feedback: extraFeedback });
  const cached = store.list("lumen.agent-output/v1").find((e) => (e.payload as any).key === key0 && (e.payload as any).llm === llm.kind + ":" + llm.model);
  if (cached) {
    const step: AgentStep = { agent: def.name, key: key0, status: "cached", attempts: 0, errors: [], usage: zero(), ms: 0, model: llm.model, output_id: cached.id };
    run.steps.push(step);
    return { output: (cached.payload as any).output as O, step };
  }
  let feedback = [...extraFeedback];
  const total = zero();
  let ms = 0;
  let model = llm.model;
  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    if (run.usage.calls >= (run.config.max_calls ?? 80)) throw new BudgetExceeded(`call budget ${run.config.max_calls ?? 80} reached`);
    if (run.usage.input_tokens + run.usage.output_tokens >= (run.config.max_tokens ?? 3_000_000)) throw new BudgetExceeded(`token budget reached`);
    const r = await llm.complete({ ...base, feedback });
    run.usage.calls++;
    for (const k of Object.keys(total) as Array<keyof LlmUsage>) {
      total[k] += r.usage[k];
      run.usage[k] += r.usage[k];
    }
    run.usage.ms += r.ms;
    ms += r.ms;
    model = r.model;
    if (r.refusal !== undefined) {
      const step: AgentStep = { agent: def.name, key: key0, status: "refused", attempts: attempt, errors: [`model refused: ${r.refusal}`], usage: total, ms, model };
      run.steps.push(step);
      return { output: null, step };
    }
    const errors: string[] = [];
    if (!validate(r.output)) errors.push(...(validate.errors ?? []).map((e: any) => `schema: ${e.instancePath || "/"} ${e.message}`));
    else errors.push(...def.accept(r.output as O, input));
    if (!errors.length) {
      const env = store.put({ schema: "lumen.agent-output/v1", origin: "generated", produced_by: { kind: "agent", name: def.name, version: def.version }, inputs: [], context: { code_commit: "", run: run.id }, payload: { key: key0, llm: llm.kind + ":" + llm.model, model, attempts: attempt, output: r.output } });
      const step: AgentStep = { agent: def.name, key: key0, status: "accepted", attempts: attempt, errors: [], usage: total, ms, model, output_id: env.id };
      run.steps.push(step);
      return { output: r.output as O, step };
    }
    feedback = [...extraFeedback, ...errors.slice(0, 30)];
    if (attempt === maxRetries + 1) {
      const step: AgentStep = { agent: def.name, key: key0, status: "escalated", attempts: attempt, errors: errors.slice(0, 30), usage: total, ms, model };
      run.steps.push(step);
      return { output: null, step };
    }
  }
  throw new Error("unreachable");
}
const zero = (): LlmUsage => ({ input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });

// ---------------------------------------------------------------- gates
function gate(run: Run, id: GateId, subject: string, what: string, autoReason?: string, items?: string[]): boolean {
  const g = run.gates[id];
  if (g && g.subject === subject && ["approved", "auto-approved", "skipped"].includes(g.status)) return true;
  if (g && items && g.items && ["approved", "auto-approved", "skipped"].includes(g.status) && items.every((k) => g.items!.includes(k))) return true;
  if (g && g.subject === subject && g.status === "rejected") {
    run.status = "rejected";
    return false;
  }
  const it = items ? { items } : {};
  if (autoReason) {
    run.gates[id] = { status: "skipped", subject, what, by: "orchestrator", at: new Date().toISOString(), note: autoReason, ...it };
    return true;
  }
  if (run.config.auto_approve) {
    run.gates[id] = { status: "auto-approved", subject, what, by: "auto-approve (evaluation run, not a human decision)", at: new Date().toISOString(), ...it };
    return true;
  }
  run.gates[id] = { status: "pending", subject, what, ...it };
  run.status = "waiting";
  return false;
}

const idOf = (v: unknown) => sha256Hex(new TextEncoder().encode(canonicalJson(v))).slice(0, 16);

// ---------------------------------------------------------------- the pipeline
export interface TestsManifestEntry {
  requirement_id: string;
  runtime: "builtin" | "python";
  kind?: string;
  select?: Record<string, string>;
  params?: Record<string, number | boolean>;
  script?: string;
  failure_mode?: string;
  description?: string;
}

export async function advance(store: Store, run: Run, llm: LlmClient): Promise<Run> {
  run.status = "running";
  run.steps = [];
  delete run.error;
  try {
    await pipeline(store, run, llm);
    if ((run.status as Run["status"]) === "waiting") await notify(store, run, run.config);
  } catch (e) {
    if (e instanceof BudgetExceeded) {
      run.status = "budget-exceeded";
      run.error = e.message;
    } else {
      run.status = "failed";
      run.error = (e as Error).stack ?? String(e);
    }
  }
  store.saveRun(run);
  return run;
}

async function pipeline(store: Store, run: Run, llm: LlmClient) {
  const c = run.config;
  const log = (s: string) => run.log.includes(s) || run.log.push(s);
  // ---- intake + analysis
  if (!c.recording_sha256) c.recording_sha256 = await fileSha256(c.recording);
  audit(store, { user: c.started_by ?? "cli", action: "read-recording", target: c.recording_sha256, detail: `run ${run.id}` });
  const a = await analysisOf(c.recording);
  const recSha = c.recording_sha256;
  const registry = new Registry(store);
  // pinned at the first advance, so a resume sees the same base even after G2 created a new version
  const regCur = run.registry_base ? store.get(run.registry_base) : c.component ? registry.current(c.component) : null;
  if (regCur) run.registry_base = regCur.id;
  const regSet = regCur ? (regCur.payload as RequirementSet) : null;
  const baseCfg = regSet ? regSet.config : parseThresholds(readFileSync(c.thresholds, "utf8"));
  if (regSet) log(`requirement set: registry ${regSet.component} v${regSet.version} (approved by ${regSet.approved_by})`);
  log(`analysed ${a.fileName}: ${a.topics.length} topics`);

  // ---- A1 contract
  const a1in: A1Input = {
    topics: a.topics.map((t) => ({ topic: t.topic, type: t.type, count: t.count, has_header: t.hasHeader, frame_ids: t.frameIds.slice(0, 5), auto_role: t.autoRole, role_reason: t.roleReason, auto_fov: t.autoFov ?? "", fov_reason: t.fovReason ?? "", first_error: t.firstError ?? "" })),
    edges: a.edges.map((e) => ({ input: e.input, output: e.output, kind: e.kind, match_rate: +e.matchRate.toFixed(4) })),
  };
  const r1 = await runAgent(A1, a1in, llm, store, run);
  if (!r1.output) return escalate(run, "A1", r1.step);
  const contract = r1.output;
  const fingerprint = idOf(a.topics.map((t) => [t.topic, t.type]).sort());
  const subject1 = idOf({ fingerprint, roles: contract.roles.map((r) => [r.topic, r.role, r.fov]) });
  const knownContract = store.list("lumen.approved-contract/v1").some((e) => (e.payload as any).subject === subject1);
  const unchanged = !contract.roles.some((r) => r.changed) && !contract.anomalies.length;
  if (!gate(run, "G1", subject1, "topic roles and fields of view (A1)", knownContract && unchanged ? "same topic contract approved before; A1 changed nothing and found no anomaly" : undefined)) return;
  const roleOf = new Map(contract.roles.map((r) => [r.topic, r]));
  const roles = { role: (t: TopicData) => (roleOf.get(t.topic)?.role ?? t.autoRole) as Role, fov: (t: TopicData) => roleOf.get(t.topic)?.fov || t.autoFov };

  // ---- A2 requirements (only with uploaded text)
  let reqOut: A2Output | null = null;
  if (c.requirements_text) {
    const r2 = await runAgent(A2, a2InputFromText(readFileSync(c.requirements_text, "utf8"), baseCfg.requirements.map((r) => r.id)), llm, store, run);
    if (!r2.output) return escalate(run, "A2", r2.step);
    reqOut = r2.output;
  }
  const accepted = (reqOut?.requirements ?? []).filter((r) => r.decision === "accept");
  const added: RequirementDef[] = accepted.map((r) => ({
    id: r.id,
    title: r.title,
    kind: r.kind,
    select: r.select_role === "any" ? {} : { role: r.select_role },
    safety: false,
    verification: "uploaded requirement, normalised by A2, approved at G2",
    rationale: r.rationale,
    derived: Object.fromEntries(r.params.map((p) => [p.name, p.value])),
    strict: Object.fromEntries(r.params.map((p) => [p.name, p.value])),
  }));
  const cfg: ThresholdsConfig = { ...baseCfg, requirements: [...baseCfg.requirements, ...added] };

  // ---- uploaded tests
  const dir = c.tests_manifest ? resolve(c.tests_manifest, "..") : ROOT;
  const uploadedTests: TestsManifestEntry[] = (c.tests_manifest ? (JSON.parse(readFileSync(c.tests_manifest, "utf8")) as TestsManifestEntry[]) : []).map((m) => (m.script ? { ...m, script: resolve(dir, m.script) } : m));
  const manifest: TestsManifestEntry[] = [...(regSet?.tests ?? []), ...uploadedTests];
  const tests: TestCase[] = manifest.map((m) => (m.runtime === "python" ? pythonTest({ requirement_id: m.requirement_id, script: resolve(dir, m.script!), failure_mode: m.failure_mode!, description: m.description }) : builtinTest({ requirement_id: m.requirement_id, kind: m.kind!, select: m.select, params: m.params!, description: m.description })));
  const subject2 = idOf({ requirements: reqOut, tests: tests.map((t) => t.id) });
  if ((reqOut || uploadedTests.length) && !gate(run, "G2", subject2, `requirement set (${added.length} accepted of ${reqOut?.requirements.length ?? 0} uploaded) and ${uploadedTests.length} uploaded tests (A2)`)) return;
  // the approved change becomes the next registry version (a human approval only; an evaluation run leaves a proposal)
  if (regCur && (added.length || uploadedTests.length) && !run.registry_proposal) {
    const prop = registry.proposeOn(regCur.id, { add: added, tests_add: uploadedTests }, `agent:A2 (run ${run.id})`, `uploaded requirements and tests, G2 of ${run.id}`);
    run.registry_proposal = prop.id;
    if (run.gates.G2?.status === "approved") {
      const v = registry.approve(prop.id, run.gates.G2.by!);
      log(`registry ${c.component} v${(v.payload as RequirementSet).version} approved by ${run.gates.G2.by}`);
    } else log(`registry proposal ${prop.id.slice(0, 12)} left for a human (G2 was ${run.gates.G2?.status})`);
  }

  // ---- qualification (fault injection) of uploaded tests and of the accepted requirements' checks
  const lib = c.fault_library ?? join(store.root, "fault-library");
  const quals = new Map<string, Qualification>();
  for (const t of tests) quals.set(t.id, await cached(store, "lumen.qualification/v1", t.id, () => qualify(t, lib)));
  const reqChecks = added.map((r) => builtinTest({ requirement_id: r.id, kind: r.kind, select: r.select as Record<string, string>, params: r.derived }));
  const reqQual = new Map<string, Qualification>();
  for (const t of reqChecks) reqQual.set(t.requirement_ids[0], await cached(store, "lumen.qualification/v1", t.id, () => qualify(t, lib)));

  // ---- A3 coverage
  const a3in: A3Input = {
    requirements: cfg.requirements.map((r) => ({ id: r.id, kind: r.kind, params: r.derived, select_role: String(r.select.role ?? "any") })),
    tests: [
      ...tests.map((t) => ({ id: t.id, requirement_ids: t.requirement_ids, runtime: t.runtime, failure_mode: t.failure_mode, description: t.description ?? "", qualification: quals.get(t.id)!.status })),
      ...baseCfg.requirements.map((r) => ({ id: `TC-shipped-${r.id}`, requirement_ids: [r.id], runtime: "builtin", failure_mode: r.kind, description: "shipped check, qualified by the golden suite (tests/unit/golden-synthetic.test.ts)", qualification: "qualified" as const })),
      ...reqChecks.map((t) => ({ id: t.id, requirement_ids: t.requirement_ids, runtime: "builtin", failure_mode: t.failure_mode, description: "built-in check of an accepted uploaded requirement", qualification: reqQual.get(t.requirement_ids[0])!.status })),
    ],
  };
  const r3 = await runAgent(A3, a3in, llm, store, run);
  if (!r3.output) return escalate(run, "A3", r3.step);
  const coverage: A3Output = r3.output;

  // ---- evaluate + uploaded test results
  const results: RequirementResult[] = evaluate(a, cfg, "derived", roles);
  const testResults: TestResult[] = [];
  for (const t of tests) if (quals.get(t.id)!.status === "qualified") testResults.push(...(await runTest(t, c.recording)));
  for (const tr of testResults) {
    if (tr.status !== "FAIL") continue;
    const t = tests.find((x) => x.id === tr.test_case_id)!;
    results.push({ id: tr.requirement_id, title: t.description ?? `uploaded test ${t.id}`, kind: t.failure_mode, safety: false, verification: `uploaded ${t.runtime} test ${t.id}`, rationale: "", params: {}, verdict: "FAIL", summary: `${tr.violations.length} violations`, perTopic: [], violations: tr.violations.map((v) => ({ requirement: tr.requirement_id, topic: v.topic, startNs: v.t_start_s * 1e9, endNs: v.t_end_s * 1e9, measured: NaN, limit: NaN, unit: "", message: v.message })) });
  }
  const clusters: ViolationCluster[] = clusterViolations(a, results, roles);

  // ---- A4 consistency (only when the core found depth / cloud pairs) and A5 safety
  let consistency: A4Output | null = null;
  let a4in: ReturnType<typeof a4Input> | null = null;
  if (a.consistency?.length) {
    const con = results.find((r) => r.kind === "consistency_max");
    a4in = a4Input(a.consistency, con ? { id: con.id, verdict: con.verdict, params: con.params } : null, con?.perTopic ?? []);
    const r4 = await runAgent(A4, a4in, llm, store, run);
    if (!r4.output) return escalate(run, "A4", r4.step);
    consistency = r4.output;
  }
  const a5in = a5Input(cfg.requirements, speedOf(a));
  const r5 = await runAgent(A5, a5in, llm, store, run);
  if (!r5.output) return escalate(run, "A5", r5.step);
  const safety: A5Output = r5.output;
  log(`derived: ${results.flatMap((r) => r.violations).length} violations → ${clusters.length} clusters`);

  // ---- A6 triage
  const component = c.component ?? "default";
  const tracker: Tracker | null = c.tracker ? trackerFromSpec(c.tracker, store.root) : null;
  const known: A6Input["known_issues"] = [
    ...(c.known_issues && existsSync(c.known_issues) ? JSON.parse(readFileSync(c.known_issues, "utf8")) : []),
    ...(tracker ? (await tracker.list(component)).filter((i) => i.state === "open").map((i) => ({ issue_id: i.id, signature: i.signature, title: i.title })) : []),
  ];
  const qualified = [...baseCfg.requirements.map((r) => r.id), ...[...reqQual].filter(([, q]) => q.status === "qualified").map(([id]) => id), ...testResults.map((t) => t.requirement_id)];
  const kindOf = new Map(results.map((r) => [r.id, r.kind]));
  const a6in: A6Input = {
    clusters: clusters.map((k) => ({ id: k.id, signature: k.signature, group: k.group, persistent: k.persistent, start_s: k.start_s, end_s: k.end_s, topics: k.topics, requirements: k.requirements, safety: k.safety, violations: k.violations, origin_hint: k.origin_hint, origin_reason: k.origin_reason, kinds: [...new Set(k.requirements.map((r) => kindOf.get(r) ?? ""))], topic_roles: Object.fromEntries(k.topics.map((t) => [t, roleOf.get(t)?.role ?? "unknown"])) })),
    qualified_requirements: [...new Set(qualified)],
    known_issues: known,
  };
  const r6 = await runAgent(A6, a6in, llm, store, run);
  if (!r6.output) return escalate(run, "A6", r6.step);
  const triage: A6Output = r6.output;
  // G3 covers the judgements; a cluster that matches an open issue by signature is a duplicate by
  // rule (checked in A6's acceptance), so it adds nothing to judge (parallel runs, waiting gates)
  const sigOfC = (cluster: string) => clusters.find((k) => k.id === cluster)?.signature ?? cluster;
  // a safety requirement that selected no topic was verified by nothing: the human at G3 sees it
  // (the CLI gates fail on it; here it is a judgement, e.g. a dead output or the wrong set)
  const unverified = results.filter((r) => r.safety && r.verdict === "N/A" && r.perTopic.length === 0).map((r) => r.id);
  if (unverified.length) run.log.push(`unverified safety requirement(s), no topic selected: ${unverified.join(", ")}`);
  const items3 = [
    ...unverified.map((id) => `UNVERIFIED:${id}`),
    ...triage.decisions.filter((d) => !(d.duplicate_of && known.some((k) => k.issue_id === d.duplicate_of && k.signature === sigOfC(d.cluster)))).map((d) => `${sigOfC(d.cluster)}:${idOf({ ...d, cluster: undefined })}`),
    ...safety.strict_proposals.map((p) => `A5:${idOf(p)}`),
    ...(consistency?.results ?? []).map((r) => `A4:${idOf(r)}`),
  ].sort();
  if (!gate(run, "G3", idOf({ triage, safety: safety.strict_proposals, consistency: consistency?.results, unverified }), `triage of ${clusters.length} clusters (A6), ${safety.strict_proposals.length} strict-threshold proposals (A5)${consistency ? `, consistency verdicts (A4)` : ""}${unverified.length ? `; ${unverified.length} safety requirement(s) NOT VERIFIED by anything in the recording: ${unverified.join(", ")}` : ""}`, undefined, items3)) return;

  // ---- A8 questions for the developers (not re-asked once answered for this component version)
  const answered = store.list("lumen.answer/v1").map((e) => e.payload as any).filter((x) => x.component === component && x.component_version === (c.component_version ?? ""));
  const asmFile = join(ROOT, "config", "assumptions.yaml");
  // an assumption applies to every component (no links) or only where one of its requirements is in the active set
  const activeIds = new Set(cfg.requirements.map((r) => r.id));
  const assumptions = (existsSync(asmFile) ? ((yaml.load(readFileSync(asmFile, "utf8")) as any)?.assumptions ?? []) : []).filter((x: { links?: string[] }) => !x.links?.length || x.links.some((l) => activeIds.has(l)));
  const a8in: A8Input = {
    component,
    component_version: c.component_version ?? "",
    candidates: triage.decisions.filter((d) => d.question).map((d) => ({ source: `triage ${d.cluster}`, text: d.question, links: [d.cluster, ...clusters.find((k) => k.id === d.cluster)!.requirements] })),
    assumptions,
    answered: answered.map((x) => ({ text: x.question, links: x.links, answer: x.answer })),
  };
  const r8 = await runAgent(A8, a8in, llm, store, run);
  if (!r8.output) return escalate(run, "A8", r8.step);
  const questions: A8Output = r8.output;

  // ---- issues: A7 write, A9 review, retry A7 with the review findings
  const issues: any[] = [];
  for (const d of triage.decisions) {
    const k = clusters.find((x) => x.id === d.cluster)!;
    const entry: any = { cluster: k.id, signature: k.signature, triage: d };
    if (d.duplicate_of) {
      issues.push({ ...entry, status: "occurrence", of: d.duplicate_of });
      continue;
    }
    if (d.category === "needs-human" || d.category === "check") {
      issues.push({ ...entry, status: d.category === "check" ? "check-defect" : "needs-human" });
      continue;
    }
    const draft = JSON.parse(JSON.stringify(issueDraft(a, k, results, "derived")));
    draft.group = k.group;
    let feedback: string[] = [];
    let issue: A7Output | null = null;
    let review: A9Output | null = null;
    let rounds = 0;
    for (let round = 0; round < 3; round++) {
      rounds = round + 1;
      const r7 = await runAgent(A7, { draft, triage: { category: d.category, reason: d.reason, question: d.question } }, llm, store, run, 2, feedback);
      if (!r7.output) break;
      issue = r7.output;
      const rendered = render(issue, draft);
      const r9 = await runAgent(A9, { issue: issue as unknown as Record<string, unknown>, rendered, draft }, llm, store, run);
      review = r9.output;
      if (!review || review.verdict === "accept") break;
      feedback = review.findings.map((f) => `reviewer ${f.standard} on ${f.location}: ${f.problem}`);
    }
    const ready = !!issue && review?.verdict === "accept";
    issues.push({ ...entry, status: ready ? "ready" : "escalated", issue, rendered: issue ? render(issue, draft) : null, review, rounds, draft, deep_link: draft.deep_link, safety: k.safety });
  }
  // ---- tracker plan (computed before G4: the reviewer sees what will be written)
  const verdicts = results.map((r) => ({ id: r.id, title: r.title, safety: r.safety, verdict: r.verdict, violations: r.violations.length, per_topic: r.perTopic.map((t) => ({ topic: t.topic, verdict: t.verdict, measured: t.measured, limit: t.limit, unit: t.unit, ...(t.note ? { note: t.note } : {}) })) }));
  const pkgBase = () => ({ verdicts, unverified_safety: unverified, recording_warnings: a.warnings, contract, reqOut, coverage, quals: [...quals.values(), ...reqQual.values()], testResults, clusters, triage, issues, safety, consistency, questions, a8_input: a8in, a4_input: a4in, a5_input: a5in });
  let items: PlanItem[] = [];
  if (tracker) {
    const kindsOf = (k: ViolationCluster) => [...new Set(k.requirements.map((r) => kindOf.get(r) ?? "?"))].sort().join("+");
    const cands: Candidate[] = issues
      .filter((x) => x.status === "ready" || x.status === "occurrence")
      .map((x) => {
        const k = clusters.find((y) => y.id === x.cluster)!;
        return {
          cluster: k.id,
          signature: k.signature,
          defect_class: kindsOf(k),
          severity: x.issue?.severity ?? "",
          safety: k.safety,
          title: x.rendered?.title ?? known.find((i) => i.issue_id === x.of)?.title ?? k.id,
          body: x.rendered ? issueBody(x.rendered, x.deep_link) : "",
          fingerprint: { group: k.group, persistent: k.persistent, requirements: k.requirements, topics: k.topics },
          // the tracker is outside the deletion cascade: it gets the content hash, never the original file name
          occurrence: { recording_sha256: recSha, recording: recSha ? `${recSha.slice(0, 12)}….mcap` : "(not hashed)", run: run.id, component_version: c.component_version ?? "", window: { start_s: k.start_s, end_s: k.end_s, persistent: k.persistent }, at: new Date().toISOString() },
        };
      });
    items = await planIssues(cands, tracker, component, c.component_version ?? "");
    const refused = decisionsOf(store).filter((d) => d.component === component && d.decision === "rejected");
    for (const it of items) {
      const r = refused.find((d) => d.signature === it.signature);
      if (r && it.action === "create") it.reason += `; the same signature was rejected at G4 by ${r.by} in ${r.run}`;
    }
  }
  const states = gateStates(decisionsOf(store));
  const human = tracker ? items.filter((it) => !autoPublishable(it, states, component)) : issues;
  const critical = issues.some((x) => x.issue && ["Critical", "Blocker"].includes(x.issue.severity));
  // G4 covers the texts to open and the issues to reopen, not the tracker's momentary state
  const sigOf = (cluster: string) => clusters.find((k) => k.id === cluster)?.signature ?? cluster;
  const reopened = new Set(items.filter((i) => i.action === "regression-reopen").map((i) => i.cluster));
  const items4 = [
    ...issues.filter((x) => x.status === "ready" && !(tracker && items.find((i) => i.cluster === x.cluster && i.action !== "create"))).map((x) => `${sigOf(x.cluster)}:${idOf(x.issue)}`),
    ...issues.filter((x) => x.status === "escalated").map((x) => `${sigOf(x.cluster)}:escalated`),
    ...[...reopened].map((c) => `${sigOf(c)}:reopen`),
  ].sort();
  const subject4 = idOf({ items4, plan: items.map((i) => [i.cluster, i.action, i.target]) });
  const what = tracker
    ? `${items.filter((i) => i.action === "create").length} new issues, ${items.filter((i) => i.action === "occurrence").length} occurrences, ${items.filter((i) => i.action === "regression-reopen").length} regressions, ${items.filter((i) => i.action === "suppressed").length} suppressed; ${items.length - human.length} auto-publishable (G4a open); ${issues.filter((x) => x.status === "escalated").length} escalated`
    : `${issues.filter((x) => x.status === "ready").length} issues ready to open, ${issues.filter((x) => x.status === "escalated").length} escalated`;
  let passed: boolean;
  if (tracker && !human.length && !issues.some((x) => x.status === "escalated")) passed = gate(run, "G4", subject4, what, "every item is covered by an open G4a gate", items4);
  else if (critical && run.config.auto_approve) {
    // never auto-approved: a human decides Critical / Blocker
    const g = run.gates.G4;
    passed = !!(g && g.status === "approved" && (g.subject === subject4 || (g.items && items4.every((k) => g.items!.includes(k)))));
    if (!passed) {
      run.gates.G4 = { status: "pending", subject: subject4, what: `${what} · incl. Critical/Blocker (never auto-approved)`, items: items4 };
      run.status = "waiting";
    }
  } else passed = gate(run, "G4", subject4, what, undefined, items4);
  savePackage(store, run, a, { ...pkgBase(), plan: items, component, component_version: c.component_version ?? "" });
  if (!passed) return;
  // ---- publish (once), record the human decisions as G4a evidence
  if (tracker && !run.published) {
    const g = run.gates.G4!;
    const rejected = new Set(g.rejected_items ?? []);
    run.published = await publish(items, tracker, component, rejected);
    if (g.status === "approved")
      for (const it of human as PlanItem[])
        store.put({ schema: "lumen.g4-decision/v1", origin: "human", produced_by: { kind: "human", name: g.by ?? "", version: "1" }, inputs: [], context: { code_commit: "", run: run.id, component }, payload: { component, defect_class: it.defect_class, action: it.action, severity: it.severity, safety: it.safety, decision: rejected.has(it.cluster) ? "rejected" : "approved", by: g.by ?? "", run: run.id, cluster: it.cluster, signature: it.signature } });
    run.log.push(`published: ${run.published.map((p) => `${p.cluster} ${p.action}${p.issue ? ` ${p.issue}` : ""}`).join(", ")}`);
  }
  run.status = "done";
}

function issueBody(r: Record<string, string>, link: string): string {
  return [r.summary, "", `**Expected:** ${r.expected}`, `**Actual:** ${r.actual}`, `**${r.impact}**`, `**Severity:** ${r.severity} – ${r.severity_rationale}`, "", "**Steps to reproduce**", r.steps, "", `[Open in StampTrace](${link})`, "", "_Written by the StampTrace platform; numbers come from referenced measurements; approved at gate G4._"].join("\n");
}

async function notify(store: Store, run: Run, c: RunConfig) {
  const pending = Object.entries(run.gates).find(([, g]) => g!.status === "pending");
  if (!pending && run.status !== "waiting") return;
  const body = { run: run.id, status: run.status, gate: pending?.[0] ?? null, what: pending?.[1]?.what ?? run.log[run.log.length - 1], component: c.component ?? "default" };
  const key = idOf(body);
  if (store.list("lumen.notification/v1").some((e) => (e.payload as any).key === key)) return; // once per gate state
  let delivered = "outbox";
  if (c.notify_url) {
    try {
      const r = await fetch(c.notify_url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      delivered = r.ok ? "webhook" : `webhook failed: ${r.status}`;
    } catch (e) {
      delivered = `webhook failed: ${(e as Error).message}`;
    }
  }
  store.put({ schema: "lumen.notification/v1", origin: "generated", produced_by: { kind: "tool", name: "orchestrator", version: "1" }, inputs: [], context: { code_commit: "", run: run.id }, payload: { key, ...body, delivered } });
}

function cached<T>(store: Store, schema: string, key: string, make: () => Promise<T>): Promise<T> {
  const hit = store.list(schema).find((e) => (e.payload as any).key === key);
  if (hit) return Promise.resolve((hit.payload as any).value as T);
  return make().then((value) => {
    store.put({ schema, origin: "measured", produced_by: { kind: "tool", name: "qualify", version: "1" }, inputs: [], context: { code_commit: "" }, payload: { key, value } });
    return value;
  });
}

function escalate(run: Run, agent: string, step: AgentStep) {
  run.escalations = [...(run.escalations ?? []).filter((e) => e !== agent), agent];
  run.status = "waiting";
  run.log.push(`${agent} ${step.status} after ${step.attempts} attempts: ${step.errors.slice(0, 5).join(" | ")} → a human takes over this step`);
}

export function render(issue: A7Output, draft: unknown): Record<string, string> {
  const art = { draft: { body: draft } };
  const out: Record<string, string> = {};
  // strings from the data (topic names, groups) are rendered inert for Markdown and the tracker
  for (const f of ISSUE_FIELDS) out[f] = resolveRefs(String(issue[f]), art, undefined, { markdownStrings: true }).rendered;
  out.steps = issue.steps.map((s, k) => `${k + 1}. ${resolveRefs(s, art, undefined, { markdownStrings: true }).rendered}`).join("\n");
  out.severity = issue.severity;
  return out;
}

function savePackage(store: Store, run: Run, a: Analysis, p: Record<string, unknown>) {
  const env: Envelope = store.put({
    schema: "lumen.issue-package/v1",
    origin: "generated",
    produced_by: { kind: "tool", name: "orchestrator", version: "1" },
    inputs: run.steps.map((s) => s.output_id).filter(Boolean) as string[],
    context: { recording_sha256: run.config.recording_sha256 || a.sha256 || undefined, code_commit: "", run: run.id },
    payload: { recording: a.fileName, gates: run.gates, llm: run.llm, ...p },
  });
  run.package_id = env.id;
}

export { CHECK_KIND_SCHEMAS };

/** One agent call outside a pipeline (evaluation): same validation, acceptance and retries. */
export async function callAgent<I, O>(def: AgentDef<I, O>, input: I, llm: LlmClient, store: Store, run: Run): Promise<{ output: O | null; step: AgentStep }> {
  return runAgent(def, input, llm, store, run);
}
