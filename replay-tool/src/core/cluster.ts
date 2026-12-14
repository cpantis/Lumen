/**
 * Violation clustering: from "every located violation" to "one candidate problem per cause".
 *
 * A single fault usually trips several requirements on several topics (a latency spike breaks
 * the stamp order, the latency limit and the output gap limit at once; an input gap shows up on
 * the input and on every output fed by it). The triage agent should see one candidate per
 * cause, with all its evidence, not one per violation. The rule is deterministic and simple
 * enough to audit:
 *
 *  1. Causal group of a topic: its FOV, joined with every topic linked to it by an exact
 *     input → output edge. A topic with neither stays alone (e.g. an IMU).
 *  2. A violation is *persistent* when it is a whole-recording condition: it spans more than
 *     PERSISTENT_S and at least PERSISTENT_SHARE of the recording (a per-topic summary).
 *     Persistent and windowed violations never merge, because a whole-recording condition
 *     would otherwise swallow every local fault of its FOV. (A long local fault, e.g. 2 s at
 *     half rate seen through a 1 s sliding window, stays windowed.)
 *  3. Two violations of the same group and the same kind (persistent / windowed) belong to one
 *     cluster when their time windows overlap, with a tolerance of 1.5 × the slowest median
 *     message period in the group (one missed message) and at least 100 ms. Transitive.
 *
 * The output carries the evidence a human or an agent needs (window, topics, requirements,
 * member violations) and a `signature` that identifies the same problem across recordings
 * (group, requirements, topics, persistent), used later for de-duplication. Heuristic hints
 * (`origin_hint`) are labelled as such: the decision belongs to triage.
 */
import { sha256Hex } from "./sha256";
import type { RequirementResult, Violation } from "./requirements";
import type { Analysis, Role, TopicData } from "./types";

export const PERSISTENT_S = 2;
export const PERSISTENT_SHARE = 0.5;
const NS = 1e9;

export interface ClusterMember {
  requirement: string;
  topic: string;
  start_s: number;
  end_s: number;
  measured: number;
  limit: number;
  unit: string;
  message: string;
}

export interface ViolationCluster {
  /** stable within a report: C1, C2 … in time order */
  id: string;
  /** same problem across recordings ⇔ same signature */
  signature: string;
  group: string;
  persistent: boolean;
  start_s: number;
  end_s: number;
  topics: string[];
  requirements: string[];
  safety: boolean;
  violations: number;
  /** heuristic, for triage: where the cause most likely sits */
  origin_hint: "input" | "output" | "sensor-or-data" | "unknown";
  origin_reason: string;
  members: ClusterMember[];
}

export interface Roles {
  role: (t: TopicData) => Role;
  fov: (t: TopicData) => string | undefined;
}

/** topic → causal group name (union of FOV membership and exact edges). */
export function causalGroups(a: Analysis, r: Roles): Map<string, string> {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let p = parent.get(x) ?? x;
    if (p !== x) {
      p = find(p);
      parent.set(x, p);
    }
    return p;
  };
  const union = (x: string, y: string) => {
    const [px, py] = [find(x), find(y)];
    if (px !== py) parent.set(px < py ? py : px, px < py ? px : py);
  };
  for (const t of a.topics) {
    parent.set(t.topic, find(t.topic));
    const f = r.fov(t);
    if (f) union(t.topic, `fov:${f}`);
  }
  for (const e of a.edges) if (e.kind === "exact") union(e.input, e.output);
  // name a group after its FOV(s) when it has one, else after its smallest topic
  const names = new Map<string, string[]>();
  for (const k of parent.keys()) if (k.startsWith("fov:")) names.set(find(k), [...(names.get(find(k)) ?? []), k.slice(4)]);
  const out = new Map<string, string>();
  for (const t of a.topics) {
    const root = find(t.topic);
    out.set(t.topic, names.get(root)?.sort().join("+") ?? root);
  }
  return out;
}

export function clusterViolations(a: Analysis, results: RequirementResult[], r: Roles): ViolationCluster[] {
  const groups = causalGroups(a, r);
  const byTopic = new Map(a.topics.map((t) => [t.topic, t]));
  const safety = new Map(results.map((x) => [x.id, !!x.safety]));
  const all: Violation[] = results.flatMap((x) => x.violations);
  // violations keyed by FOV name (fov_sync) map to that group directly
  const groupOf = (topic: string) => groups.get(topic) ?? topic;
  const tolOf = new Map<string, number>();
  for (const t of a.topics) {
    const g = groupOf(t.topic);
    const p = Number.isFinite(t.rate.medianPeriodNs) ? t.rate.medianPeriodNs : 0;
    tolOf.set(g, Math.max(tolOf.get(g) ?? 0.1 * NS, 1.5 * p));
  }
  const minPersistentNs = Math.max(PERSISTENT_S * NS, PERSISTENT_SHARE * (a.durationNs || 0));
  const items = all.map((v, i) => ({ v, i, g: groupOf(v.topic), persistent: v.endNs - v.startNs > minPersistentNs }));
  items.sort((x, y) => (x.g < y.g ? -1 : x.g > y.g ? 1 : +x.persistent - +y.persistent || x.v.startNs - y.v.startNs || x.i - y.i));
  // sweep per (group, persistent): merge while the next start is within the running end + tolerance
  const clusters: Array<typeof items> = [];
  let cur: typeof items = [];
  let curEnd = -Infinity;
  for (const it of items) {
    const head = cur[0];
    const tol = tolOf.get(it.g) ?? 0.1 * NS;
    if (head && head.g === it.g && head.persistent === it.persistent && it.v.startNs <= curEnd + tol) {
      cur.push(it);
      curEnd = Math.max(curEnd, it.v.endNs);
    } else {
      if (cur.length) clusters.push(cur);
      cur = [it];
      curEnd = it.v.endNs;
    }
  }
  if (cur.length) clusters.push(cur);

  const out = clusters.map((c) => {
    const vs = c.map((x) => x.v);
    const topics = [...new Set(vs.map((v) => v.topic))].sort();
    const requirements = [...new Set(vs.map((v) => v.requirement))].sort();
    const start = Math.min(...vs.map((v) => v.startNs));
    const end = Math.max(...vs.map((v) => v.endNs));
    const roles = topics.map((t) => (byTopic.get(t) ? r.role(byTopic.get(t)!) : "unknown"));
    const first = [...vs].sort((x, y) => x.startNs - y.startNs)[0];
    const firstRole = byTopic.get(first.topic) ? r.role(byTopic.get(first.topic)!) : "unknown";
    const hasOutput = roles.includes("output");
    const hasInput = roles.includes("input");
    const noFov = topics.every((t) => !byTopic.get(t) || !r.fov(byTopic.get(t)!));
    let origin_hint: ViolationCluster["origin_hint"] = "unknown";
    let origin_reason = "no role information on the topics involved";
    if (hasInput && !hasOutput && noFov) {
      origin_hint = "sensor-or-data";
      origin_reason = "only input topics outside any FOV pipeline: the sensor or its data, not the component";
    } else if (hasInput && (firstRole === "input" || !hasOutput)) {
      origin_hint = "input";
      origin_reason = `the earliest violation is on the input ${first.topic}; the outputs follow it`;
    } else if (hasOutput) {
      origin_hint = "output";
      origin_reason = hasInput ? "outputs violate first, inputs later" : "only outputs violate; the inputs are within limits";
    }
    const g = c[0].g;
    const persistent = c[0].persistent;
    const signature = sha256Hex(new TextEncoder().encode(JSON.stringify({ g, persistent, requirements, topics }))).slice(0, 16);
    return {
      id: "",
      signature,
      group: g,
      persistent,
      start_s: +(start / NS).toFixed(6),
      end_s: +(end / NS).toFixed(6),
      topics,
      requirements,
      safety: requirements.some((q) => safety.get(q)),
      violations: vs.length,
      origin_hint,
      origin_reason,
      members: vs
        .slice()
        .sort((x, y) => x.startNs - y.startNs || (x.requirement < y.requirement ? -1 : 1))
        .map((v) => ({ requirement: v.requirement, topic: v.topic, start_s: +(v.startNs / NS).toFixed(6), end_s: +(v.endNs / NS).toFixed(6), measured: v.measured, limit: v.limit, unit: v.unit, message: v.message })),
    } satisfies ViolationCluster;
  });
  out.sort((x, y) => x.start_s - y.start_s || (x.group < y.group ? -1 : 1));
  out.forEach((c, k) => (c.id = `C${k + 1}`));
  return out;
}
