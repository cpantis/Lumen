/**
 * Impact (2.5) and issue evidence in the core, so the app, the CLI and the agents' tools give
 * the same answer:
 *   - worstMoments: the moments where the wearer walks "blind" the longest (no new output, or
 *     an output that is late), with the distance walked at the estimated speed;
 *   - clusterImpact: the same translation for one candidate problem;
 *   - reproSteps / deepLink: how a developer gets to the moment;
 *   - issueDraft: the structured evidence of one cluster (no prose, no severity: those are the
 *     triage agent's and the human's), ready to be rendered into a bug-tracker issue.
 */
import { distanceM } from "./motion";
import type { ViolationCluster } from "./cluster";
import type { RequirementResult } from "./requirements";
import type { Analysis, Role, TopicData } from "./types";

const NS = 1e9;

export interface Moment {
  t_s: number;
  duration_ms: number;
  distance_m: number;
  what: string;
  topics: string[];
}

export interface Roles {
  role: (t: TopicData) => Role;
}

export function speedOf(a: Analysis, override?: number): { speed_mps: number; method: string; note: string } {
  if (override) return { speed_mps: override, method: "override", note: "speed set by the user" };
  return { speed_mps: a.motion.speedMps, method: a.motion.method, note: a.motion.note };
}

/** Output stalls (> 2 × the median period) and latency spikes (> 1.5 × p95), longest first. */
export function worstMoments(a: Analysis, r: Roles, speedMps: number, max = 25): Moment[] {
  const items: Moment[] = [];
  const add = (t: number, dur: number, what: string, topics: string[]) =>
    items.push({ t_s: +(t / NS).toFixed(6), duration_ms: +(dur / 1e6).toFixed(3), distance_m: +distanceM(dur, speedMps).toFixed(3), what, topics });
  for (const o of a.topics.filter((t) => r.role(t) === "output" && t.count > 1))
    for (let i = 1; i < o.count; i++) {
      const d = o.log[i] - o.log[i - 1];
      if (d > 2 * o.rate.medianPeriodNs) add(o.log[i - 1], d, `no new output on ${o.topic}`, [o.topic]);
    }
  for (const e of a.edges.filter((x) => x.kind === "exact")) {
    const ot = a.topics.find((t) => t.topic === e.output);
    if (!ot) continue;
    for (let j = 0; j < e.latency.length; j++) if (e.latency[j] > e.latencySummary.p95 * 1.5) add(ot.log[j], e.latency[j], `latency ${(e.latency[j] / 1e6).toFixed(1)} ms ${e.input} → ${e.output}`, [e.input, e.output]);
  }
  return items.sort((x, y) => y.duration_ms - x.duration_ms || x.t_s - y.t_s).slice(0, max);
}

export interface ClusterImpact {
  window_s: number | null;
  distance_m: number | null;
  speed_mps: number;
  speed_method: string;
  note: string;
}

/** Distance walked during the cluster window (windowed clusters); persistent ones have none. */
export function clusterImpact(c: ViolationCluster, a: Analysis, speedOverride?: number): ClusterImpact {
  const sp = speedOf(a, speedOverride);
  if (c.persistent) return { window_s: null, distance_m: null, speed_mps: sp.speed_mps, speed_method: sp.method, note: "condition over the whole recording: the effect is permanent, not a window" };
  // a single-message violation has zero width: count at least one median period of its slowest topic
  const periods = c.topics.map((t) => a.topics.find((x) => x.topic === t)?.rate.medianPeriodNs ?? 0).filter(Number.isFinite);
  const w = Math.max((c.end_s - c.start_s) * NS, ...periods, 0);
  return { window_s: +(w / NS).toFixed(6), distance_m: +distanceM(w, sp.speed_mps).toFixed(3), speed_mps: sp.speed_mps, speed_method: sp.method, note: `window × speed (${sp.method}); single-message violations count one median period` };
}

/** App deep link in the format the app reads (`#?t=<s>&view=<view>`); the file is opened by the user. */
export function deepLink(base: string, tNs: number, view = "replay"): string {
  const p = new URLSearchParams();
  p.set("t", (tNs / NS).toFixed(3));
  p.set("view", view);
  return `${base.replace(/#.*$/, "")}#?${p.toString()}`;
}

export function reproSteps(a: Analysis, w: { startNs: number; endNs: number; topics: string[]; requirement?: string; artefact?: string }, link: string): string[] {
  return [
    `Open the recording \`${a.fileName}\` (SHA-256 \`${a.sha256.slice(0, 16)}…\`) in StampTrace.`,
    `Direct link to the moment: ${link}`,
    `Or from the command line: \`npm run metrics -- ${a.fileName} --out out/\` and look for \`${w.requirement || "the requirement"}\` in \`out/${w.artefact ?? "report-strict.json"}\` at t ≈ ${(w.startNs / NS).toFixed(3)} s.`,
    `Observe the topics ${w.topics.join(", ")} in the interval ${(w.startNs / NS).toFixed(3)} s – ${(w.endNs / NS).toFixed(3)} s.`,
  ];
}

export interface IssueDraft {
  cluster: string;
  signature: string;
  profile: string;
  requirements: Array<{ id: string; title: string; safety: boolean; verification: string }>;
  safety: boolean;
  window: { start_s: number; end_s: number; start_abs_ns: string; end_abs_ns: string; persistent: boolean };
  topics: string[];
  origin_hint: string;
  origin_reason: string;
  evidence: ViolationCluster["members"];
  impact: ClusterImpact;
  deep_link: string;
  repro: string[];
  figure?: string;
  /** what the triage agent and the human must still decide */
  open: string[];
}

export function issueDraft(a: Analysis, c: ViolationCluster, results: RequirementResult[], profile: string, opts: { appUrl?: string; figure?: string; speedOverride?: number } = {}): IssueDraft {
  const byId = new Map(results.map((r) => [r.id, r]));
  const abs = (s: number) => (BigInt(a.startNs) + BigInt(Math.round(s * NS))).toString();
  const link = deepLink(opts.appUrl ?? "https://www.stamptrace.click/", c.start_s * NS);
  return {
    cluster: c.id,
    signature: c.signature,
    profile,
    requirements: c.requirements.map((id) => ({ id, title: byId.get(id)?.title ?? "", safety: !!byId.get(id)?.safety, verification: byId.get(id)?.verification ?? "" })),
    safety: c.safety,
    window: { start_s: c.start_s, end_s: c.end_s, start_abs_ns: abs(c.start_s), end_abs_ns: abs(c.end_s), persistent: c.persistent },
    topics: c.topics,
    origin_hint: c.origin_hint,
    origin_reason: c.origin_reason,
    evidence: c.members,
    impact: clusterImpact(c, a, opts.speedOverride),
    deep_link: link,
    repro: reproSteps(a, { startNs: c.start_s * NS, endNs: c.end_s * NS, topics: c.topics, requirement: c.requirements[0], artefact: `clusters-${profile}.json` }, link),
    ...(opts.figure ? { figure: opts.figure } : {}),
    open: ["category: component / test / requirement / data", "severity and its rationale", "title and description (with {{ev:…}} references only)", "duplicate of an existing issue?"],
  };
}
