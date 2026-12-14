/**
 * Issues across recordings (Phase 2): what to do with each candidate issue of a run, given what
 * the tracker already holds. Deterministic code, not an agent (03_architecture.md §7, "D").
 *
 *   same signature, open issue              → occurrence (comment + occurrence record)
 *   same signature, closed as fixed in V    → regression: reopen when this recording's component
 *                                             version ≥ V (or V unknown); an older version only
 *                                             records the occurrence
 *   same signature, closed by design / won't fix / duplicate → suppressed (occurrence recorded,
 *                                             not reopened)
 *   same signature twice in one run         → the second is an occurrence of the first
 *   no match, a near match in the component → create, flagged `possible_duplicate_of` for the
 *     (same group and persistence, Jaccard     human at G4 (never merged automatically)
 *     of requirements and of topics ≥ 0.5)
 *   no match                                → create
 *
 * The plan is computed before G4, so the reviewer sees exactly what will be written, and
 * executed after it. Per-item decisions at G4 are recorded per component and defect class: they
 * are the evidence for opening a gate automatically later (G4a, 05_evaluation.md §5).
 */
import type { Store } from "./store";
import type { Fingerprint, Occurrence, TrackedIssue, Tracker } from "./tracker";

export type PlanAction = "create" | "occurrence" | "regression-reopen" | "occurrence-older-version" | "suppressed";
export interface PlanItem {
  cluster: string;
  signature: string;
  action: PlanAction;
  target?: string;
  possible_duplicate_of?: Array<{ id: string; similarity: number }>;
  reason: string;
  defect_class: string;
  severity: string;
  safety: boolean;
  title: string;
  body: string;
  fingerprint: Fingerprint;
  occurrence: Occurrence;
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.+-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
  const pb = b.split(/[.+-]/).map((x) => (/^\d+$/.test(x) ? Number(x) : x));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return x - y;
    return String(x) < String(y) ? -1 : 1;
  }
  return 0;
}

const jaccard = (a: string[], b: string[]) => {
  const A = new Set(a);
  const B = new Set(b);
  const inter = [...A].filter((x) => B.has(x)).length;
  return A.size + B.size - inter ? inter / (A.size + B.size - inter) : 0;
};
export function similarity(a: Fingerprint, b: Fingerprint): number {
  if (a.group !== b.group || a.persistent !== b.persistent) return 0;
  return Math.min(jaccard(a.requirements, b.requirements), jaccard(a.topics, b.topics));
}

export interface Candidate {
  cluster: string;
  signature: string;
  defect_class: string;
  severity: string;
  safety: boolean;
  title: string;
  body: string;
  fingerprint: Fingerprint;
  occurrence: Occurrence;
}

export async function plan(cands: Candidate[], tracker: Tracker, component: string, version: string): Promise<PlanItem[]> {
  const out: PlanItem[] = [];
  const all = await tracker.list(component);
  const seenThisRun = new Map<string, string>();
  for (const c of cands) {
    const base = { ...c };
    const matches = all.filter((i) => i.signature === c.signature);
    const open = matches.find((i) => i.state === "open");
    if (open) {
      out.push({ ...base, action: "occurrence", target: open.id, reason: `same signature as open ${open.id}` });
      continue;
    }
    const fixed = matches.find((i) => i.resolution === "fixed");
    if (fixed) {
      const regress = !fixed.fixed_in || !version || compareVersions(version, fixed.fixed_in) >= 0;
      out.push({ ...base, action: regress ? "regression-reopen" : "occurrence-older-version", target: fixed.id, reason: regress ? `${fixed.id} was closed as fixed${fixed.fixed_in ? ` in ${fixed.fixed_in}` : ""}; it occurs again in ${version || "an unversioned recording"}` : `${fixed.id} is fixed in ${fixed.fixed_in}; this recording is from the older ${version}` });
      continue;
    }
    const closed = matches.find((i) => i.state === "closed");
    if (closed) {
      out.push({ ...base, action: "suppressed", target: closed.id, reason: `${closed.id} was closed as ${closed.resolution}: the occurrence is recorded, the issue is not reopened` });
      continue;
    }
    const first = seenThisRun.get(c.signature);
    if (first) {
      out.push({ ...base, action: "occurrence", target: `cluster ${first}`, reason: `same signature as cluster ${first} of this run` });
      continue;
    }
    seenThisRun.set(c.signature, c.cluster);
    const near = all
      .filter((i) => i.fingerprint && i.signature !== c.signature)
      .map((i) => ({ id: i.id, similarity: +similarity(c.fingerprint, i.fingerprint!).toFixed(2) }))
      .filter((x) => x.similarity >= 0.5)
      .sort((a, b) => b.similarity - a.similarity);
    out.push({ ...base, action: "create", reason: near.length ? `new signature; near match ${near.map((n) => `${n.id} (${n.similarity})`).join(", ")}: the reviewer decides` : "new signature", ...(near.length ? { possible_duplicate_of: near } : {}) });
  }
  return out;
}

export interface PublishResult {
  cluster: string;
  action: PlanAction | "skipped";
  issue?: string;
  note: string;
}

export function publish(items: PlanItem[], tracker: Tracker, component: string, rejected: Set<string>): Promise<PublishResult[]> {
  // serialised per tracker, and re-checked inside the lock: the plan may be older than the
  // tracker (G4 waited, or a parallel run created the issue meanwhile)
  return tracker.lock(() => publishLocked(items, tracker, component, rejected));
}

async function publishLocked(items: PlanItem[], tracker: Tracker, component: string, rejected: Set<string>): Promise<PublishResult[]> {
  const out: PublishResult[] = [];
  const createdBySig = new Map<string, string>();
  for (const it of items) {
    if (rejected.has(it.cluster)) {
      out.push({ cluster: it.cluster, action: "skipped", note: "rejected at G4" });
      continue;
    }
    const occText = `Occurrence in \`${it.occurrence.recording}\` (component ${it.occurrence.component_version || "unversioned"}, run ${it.occurrence.run}), window ${it.occurrence.window.persistent ? "the whole recording" : `${it.occurrence.window.start_s.toFixed(2)}–${it.occurrence.window.end_s.toFixed(2)} s`}.`;
    if (it.action === "create" && !createdBySig.has(it.signature)) {
      const meanwhile = (await tracker.search(it.signature, component)).find((i) => i.state === "open");
      if (meanwhile) {
        await tracker.comment(meanwhile.id, `New occurrence: ${occText}`, it.occurrence);
        out.push({ cluster: it.cluster, action: "occurrence", issue: meanwhile.id, note: "the issue was created after this run's plan (parallel run or a waiting gate)" });
        continue;
      }
    }
    if (it.action === "create") {
      const created: TrackedIssue = await tracker.create({ title: it.title, body: it.body, signature: it.signature, component, severity: it.severity, labels: ["stamptrace", ...(it.possible_duplicate_of ? ["possible-duplicate"] : [])], occurrence: it.occurrence, fingerprint: it.fingerprint });
      createdBySig.set(it.signature, created.id);
      out.push({ cluster: it.cluster, action: "create", issue: created.id, note: it.reason });
    } else if (it.action === "regression-reopen") {
      await tracker.reopen(it.target!, `Regression: ${it.reason}. ${occText}`, it.occurrence);
      out.push({ cluster: it.cluster, action: it.action, issue: it.target, note: it.reason });
    } else {
      const target = it.target!.startsWith("cluster ") ? createdBySig.get(it.signature) : it.target;
      if (!target) {
        out.push({ cluster: it.cluster, action: "skipped", note: "the issue it would join was not created" });
        continue;
      }
      await tracker.comment(target, `${it.action === "suppressed" ? "Occurrence of a closed issue (not reopened)" : it.action === "occurrence-older-version" ? "Occurrence in a version older than the fix" : "New occurrence"}: ${occText}`, it.occurrence);
      out.push({ cluster: it.cluster, action: it.action, issue: target, note: it.reason });
    }
  }
  return out;
}

// ---------------------------------------------------------------- G4a: evidence for automatic gates
export interface G4Decision {
  component: string;
  defect_class: string;
  action: PlanAction;
  severity: string;
  safety: boolean;
  decision: "approved" | "rejected";
  by: string;
  run: string;
  cluster: string;
  signature: string;
}

/** Wilson score lower bound (z = 1.96). */
export function wilsonLower(k: number, n: number, z = 1.96): number {
  if (!n) return 0;
  const p = k / n;
  const d = 1 + (z * z) / n;
  return (p + (z * z) / (2 * n) - z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
}

export interface GateRule {
  name: string;
  applies: (d: { action: PlanAction; severity: string; safety: boolean }) => boolean;
  min_cases: number;
  min_lower_bound: number;
}
/** 05_evaluation.md §5: occurrences may become automatic; new non-safety ≤ Major issues after 100 verified cases; Critical / Blocker and safety never. */
export const GATE_RULES: GateRule[] = [
  { name: "occurrence", applies: (d) => (d.action === "occurrence" || d.action === "occurrence-older-version" || d.action === "suppressed") && !["Critical", "Blocker"].includes(d.severity), min_cases: 73, min_lower_bound: 0.95 },
  { name: "new-non-safety", applies: (d) => d.action === "create" && !d.safety && ["Minor", "Major"].includes(d.severity), min_cases: 100, min_lower_bound: 0.95 },
];

export interface GateState {
  component: string;
  defect_class: string;
  rule: string;
  cases: number;
  approved: number;
  lower_bound: number;
  open: boolean;
}

export function gateStates(decisions: G4Decision[]): GateState[] {
  const out: GateState[] = [];
  const keys = new Set(decisions.map((d) => `${d.component}\u0000${d.defect_class}`));
  for (const k of keys) {
    const [component, defect_class] = k.split("\u0000");
    for (const rule of GATE_RULES) {
      const ds = decisions.filter((d) => d.component === component && d.defect_class === defect_class && rule.applies(d));
      if (!ds.length) continue;
      const approved = ds.filter((d) => d.decision === "approved").length;
      const lb = wilsonLower(approved, ds.length);
      out.push({ component, defect_class, rule: rule.name, cases: ds.length, approved, lower_bound: +lb.toFixed(4), open: ds.length >= rule.min_cases && lb >= rule.min_lower_bound });
    }
  }
  return out.sort((a, b) => (a.component + a.defect_class + a.rule).localeCompare(b.component + b.defect_class + b.rule));
}

export function decisionsOf(store: Store): G4Decision[] {
  return store.list("lumen.g4-decision/v1").map((e) => e.payload as G4Decision);
}

/** True when an item may be published without a human, because its gate is open (never Critical, Blocker or safety-relevant new issues). */
export function autoPublishable(it: PlanItem, states: GateState[], component: string): boolean {
  if (["Critical", "Blocker"].includes(it.severity)) return false;
  return GATE_RULES.some((r) => r.applies({ action: it.action, severity: it.severity, safety: it.safety }) && states.some((s) => s.component === component && s.defect_class === it.defect_class && s.rule === r.name && s.open));
}
