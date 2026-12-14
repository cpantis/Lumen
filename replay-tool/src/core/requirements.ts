/**
 * Requirement evaluation against an analysis, for a given threshold profile.
 *
 * Produces a PASS / FAIL / N/A verdict per requirement with the evidence (measured
 * value, limit, per-topic breakdown) and every violation located in time. The output
 * format of violations is exactly the one the app imports as a "test report", so the
 * CLI, the app and external test scripts can exchange reports.
 */
import yaml from "js-yaml";
import { mergeIntervals, windowRate } from "./stats";
import { NS_PER_MS, NS_PER_S } from "./time";
import type { Analysis, Role, TopicData } from "./types";

export type ProfileName = "derived" | "strict";
export type Verdict = "PASS" | "FAIL" | "N/A";

export interface Selector {
  role?: Role;
  fov?: string;
  type?: string;
  topic?: string;
}

export interface RequirementDef {
  id: string;
  /** English title (default UI language) */
  title: string;
  /** optional Romanian title (UI language RO) */
  title_ro?: string;
  kind: string;
  select: Selector;
  safety: boolean;
  verification: string;
  rationale: string;
  derived: Record<string, number | boolean>;
  strict: Record<string, number | boolean>;
}

export interface ThresholdsConfig {
  version: number;
  plausible_ranges: { depthMin: number; depthMax: number; accMax: number; gyroMax: number };
  assumptions: { walking_speed_mps: number; step_length_m: number };
  requirements: RequirementDef[];
}

export interface Violation {
  requirement: string;
  topic: string;
  /** relative ns (internal); exported with absolute ns strings as well */
  startNs: number;
  endNs: number;
  measured: number;
  limit: number;
  unit: string;
  message: string;
}

export interface TopicVerdict {
  topic: string;
  verdict: Verdict;
  measured: number;
  limit: number;
  unit: string;
  note?: string;
}

export interface RequirementResult {
  id: string;
  title: string;
  title_ro?: string;
  kind: string;
  safety: boolean;
  verification: string;
  rationale: string;
  params: Record<string, number | boolean>;
  verdict: Verdict;
  summary: string;
  perTopic: TopicVerdict[];
  violations: Violation[];
}

/**
 * Check-kind catalogue: every requirement kind the evaluator implements, with the
 * parameters each kind reads. A file that names an unknown kind, or a parameter that no
 * rule reads, is rejected: a check that silently becomes N/A, or a setting that looks
 * effective but is ignored, would make a report claim something it did not verify.
 */
export interface ParamSchema {
  type: "number" | "boolean";
  unit: string;
  /** upper: a measurement above fails; lower: below fails; flag: a switch */
  bound: "upper" | "lower" | "flag";
  /** absent = required in every profile the requirement defines */
  default?: number | boolean;
  min?: number;
  max?: number;
  description: string;
}
export interface KindSchema {
  description: string;
  /** what the check needs from the recording */
  needs: string;
  params: Record<string, ParamSchema>;
}

const ratio = (description: string, bound: "upper" | "lower" = "upper"): ParamSchema => ({ type: "number", unit: "ratio", bound, min: 0, max: 1, description });
/** The check-kind catalogue: every kind the evaluator implements, with its parameter schemas. */
export const CHECK_KIND_SCHEMAS: Record<string, KindSchema> = {
  rate_min: { description: "Publication rate over a sliding window stays above a minimum", needs: "log times", params: { min_hz: { type: "number", unit: "Hz", bound: "lower", min: 0, description: "minimum rate in every window" }, window_s: { type: "number", unit: "s", bound: "flag", default: 1, min: 0.01, description: "window length" } } },
  gap_max: { description: "No interval between consecutive messages exceeds a maximum", needs: "log times", params: { max_ms: { type: "number", unit: "ms", bound: "upper", min: 0, description: "longest allowed interval" } } },
  latency: { description: "Input → output latency via exact header.stamp links", needs: "exact input → output edges", params: { p95_ms: { type: "number", unit: "ms", bound: "upper", min: 0, description: "95th percentile limit" }, max_ms: { type: "number", unit: "ms", bound: "upper", default: Infinity, min: 0, description: "single-message limit (absent = none)" } } },
  match_min: { description: "Share of output messages traceable to an input frame", needs: "std_msgs/Header on outputs", params: { min_ratio: ratio("minimum matched share", "lower") } },
  drop_max: { description: "Input frames with no output (skipped frames)", needs: "exact input → output edges", params: { max_ratio: ratio("maximum skipped share"), max_run: { type: "number", unit: "frames", bound: "upper", default: Infinity, min: 0, description: "longest run of consecutive skipped frames (absent = none)" } } },
  empty_max: { description: "Messages with no payload", needs: "decoded messages", params: { max_ratio: ratio("maximum empty share") } },
  invalid_max: { description: "Structurally invalid or undecodable messages", needs: "decoded messages", params: { max_ratio: ratio("maximum invalid share") } },
  nan_max: { description: "NaN / Inf values per message", needs: "decoded payload values", params: { max_ratio: ratio("maximum NaN share in any message") } },
  valid_min: { description: "Valid (finite, non-zero) values per message", needs: "decoded payload values", params: { min_ratio: ratio("minimum valid share in every message", "lower") } },
  out_of_range_max: { description: "Values outside the plausible ranges per message", needs: "decoded payload values + plausible_ranges", params: { max_ratio: ratio("maximum out-of-range share in any message") } },
  duplicate_max: { description: "Identical consecutive payloads (frozen output)", needs: "payload hashes", params: { max_ratio: { ...ratio("maximum duplicate share (absent = no limit on the share)"), default: 1 }, max_run: { type: "number", unit: "messages", bound: "upper", default: Infinity, min: 0, description: "longest run of identical messages (absent = none)" } } },
  stamp_monotonic: { description: "header.stamp increases and is not ahead of the log time", needs: "std_msgs/Header", params: { allow_duplicates: { type: "boolean", unit: "", bound: "flag", default: true, description: "a repeated stamp is not a violation" } } },
  clock_offset_max: { description: "Offset between header.stamp and log time", needs: "std_msgs/Header", params: { p95_ms: { type: "number", unit: "ms", bound: "upper", min: 0, description: "95th percentile of |log − stamp|" } } },
  fov_sync: { description: "Outputs of one FOV published for the same moments, close together", needs: "≥ 2 outputs per FOV with headers", params: { min_complete_ratio: ratio("minimum share of moments with every output", "lower"), max_spread_ms: { type: "number", unit: "ms", bound: "upper", min: 0, description: "publication spread between outputs of one moment" } } },
  consistency_max: { description: "Point cloud and depth image of the same stamp agree after projection", needs: "cloud + depth outputs per FOV, calibration (CameraInfo + TF or assumed)", params: { max_median_rel_error: { type: "number", unit: "ratio", bound: "upper", min: 0, description: "per-pair median relative depth error" }, max_ratio: ratio("maximum share of comparable pairs over the limit") } },
};
/** kind → parameter names (derived from the catalogue) */
export const CHECK_KINDS: Record<string, readonly string[]> = Object.fromEntries(Object.entries(CHECK_KIND_SCHEMAS).map(([k, v]) => [k, Object.keys(v.params)]));

const TOP_KEYS = new Set(["version", "plausible_ranges", "assumptions", "requirements"]);
const REQ_KEYS = new Set(["id", "title", "title_ro", "kind", "select", "safety", "verification", "rationale", "derived", "strict"]);
const SELECT_KEYS = new Set(["role", "fov", "type", "topic"]);

/** Parses and validates a thresholds file; throws with every problem found. */
export function parseThresholds(text: string): ThresholdsConfig {
  const cfg = yaml.load(text) as ThresholdsConfig;
  if (!cfg || !Array.isArray(cfg.requirements)) throw new Error("Invalid thresholds file: the `requirements` list is missing.");
  const errors: string[] = [];
  for (const k of Object.keys(cfg)) if (!TOP_KEYS.has(k)) errors.push(`unknown top-level key \`${k}\` (no rule reads it)`);
  const ids = new Set<string>();
  for (const r of cfg.requirements) {
    const where = r?.id ? `requirement ${r.id}` : "a requirement without id";
    if (!r || typeof r !== "object") { errors.push("a requirement entry is not an object"); continue; }
    if (!r.id) errors.push(`${where}: missing \`id\``);
    else if (ids.has(r.id)) errors.push(`${where}: duplicate id`);
    else ids.add(r.id);
    for (const k of Object.keys(r)) if (!REQ_KEYS.has(k)) errors.push(`${where}: unknown key \`${k}\``);
    r.select ??= {};
    for (const k of Object.keys(r.select)) if (!SELECT_KEYS.has(k)) errors.push(`${where}: unknown selector \`${k}\``);
    const params = CHECK_KINDS[r.kind];
    if (!params) {
      errors.push(`${where}: unknown kind \`${r.kind}\` (known: ${Object.keys(CHECK_KINDS).join(", ")})`);
      continue;
    }
    const schema = CHECK_KIND_SCHEMAS[r.kind].params;
    for (const prof of ["derived", "strict"] as const) {
      const given = r[prof];
      if (given === undefined) continue;
      for (const [k, v] of Object.entries(given)) {
        const ps = schema[k];
        if (!ps) {
          errors.push(`${where}: parameter \`${prof}.${k}\` is not read by kind ${r.kind} (reads: ${params.join(", ")})`);
          continue;
        }
        if (typeof v !== ps.type) errors.push(`${where}: \`${prof}.${k}\` must be a ${ps.type}${ps.unit ? ` (${ps.unit})` : ""}, got ${JSON.stringify(v)}`);
        else if (typeof v === "number" && ((ps.min !== undefined && v < ps.min) || (ps.max !== undefined && v > ps.max))) errors.push(`${where}: \`${prof}.${k}\` = ${v} is outside [${ps.min ?? "-∞"}, ${ps.max ?? "∞"}] ${ps.unit}`);
      }
      for (const [k, ps] of Object.entries(schema)) if (ps.default === undefined && given[k] === undefined) errors.push(`${where}: \`${prof}.${k}\` is required by kind ${r.kind} (no default)`);
    }
  }
  if (errors.length) throw new Error(`Invalid thresholds file:\n- ${errors.join("\n- ")}`);
  return cfg;
}

export function dumpThresholds(cfg: ThresholdsConfig): string {
  return yaml.dump(cfg, { lineWidth: 140, noRefs: true });
}

export interface EffectiveRoles {
  role: (t: TopicData) => Role;
  fov: (t: TopicData) => string | undefined;
}

export const autoRoles: EffectiveRoles = { role: (t) => t.autoRole, fov: (t) => t.autoFov };

export function selectTopics(a: Analysis, sel: Selector, roles: EffectiveRoles): TopicData[] {
  return a.topics.filter((t) => {
    if (t.count === 0) return false;
    if (sel.role && roles.role(t) !== sel.role) return false;
    if (sel.fov && roles.fov(t) !== sel.fov) return false;
    if (sel.type && !new RegExp(sel.type).test(t.type)) return false;
    if (sel.topic && !new RegExp(sel.topic).test(t.topic)) return false;
    return true;
  });
}

const num = (v: unknown, d = 0) => (typeof v === "number" ? v : d);

const IMAGE_TYPE = /(^|\/)(Image|CompressedImage)$/;

/**
 * Exact-stamp edges of the selected outputs, one per (output, source frame grid).
 * Inputs that carry exactly the same set of stamps (e.g. an image and its CameraInfo)
 * describe the same frames; counting each would report one skipped frame or one late
 * output several times. The image input is kept (the data the component processes),
 * otherwise the first by name.
 */
export function primaryEdges(a: Analysis, outputs: Set<string>): Analysis["edges"] {
  const byOut = new Map<string, Analysis["edges"]>();
  for (const e of a.edges) if (e.kind === "exact" && outputs.has(e.output)) byOut.set(e.output, [...(byOut.get(e.output) ?? []), e]);
  const sig = new Map<string, string>();
  const signature = (topic: string) => {
    let v = sig.get(topic);
    if (v === undefined) {
      const t = a.topics.find((x) => x.topic === topic);
      v = t ? Array.from(new Set(Array.from(t.stamp))).sort((x, y) => x - y).join(",") : topic;
      sig.set(topic, v);
    }
    return v;
  };
  const typeOf = (topic: string) => a.topics.find((x) => x.topic === topic)?.type ?? "";
  const out: Analysis["edges"] = [];
  for (const edges of byOut.values()) {
    const groups = new Map<string, Analysis["edges"]>();
    for (const e of edges) groups.set(signature(e.input), [...(groups.get(signature(e.input)) ?? []), e]);
    for (const g of groups.values()) out.push(g.sort((x, y) => Number(IMAGE_TYPE.test(typeOf(y.input))) - Number(IMAGE_TYPE.test(typeOf(x.input))) || x.input.localeCompare(y.input))[0]);
  }
  return out;
}

/** Key of the topic a per-topic verdict is about: "in → out" → out. */
const verdictKey = (topic: string) => (topic.includes(" → ") ? topic.split(" → ").pop()! : topic);

/**
 * Enforces FAIL ⇔ violations. Violations located under a passing verdict are
 * exceedances of a per-message bound that the verdict's statistic tolerates (e.g. a few
 * messages above 2 × the p95 limit while the p95 passes): they are counted in the
 * topic's note and removed from the violation list, so a consumer of the report never
 * sees evidence of failure under a PASS. A failing verdict without any located violation
 * gets one summary violation spanning the topic, so every FAIL has evidence.
 */
function enforceVerdictInvariant(a: Analysis, def: RequirementDef, perTopic: TopicVerdict[], violations: Violation[]): Violation[] {
  const failing = new Set(perTopic.filter((t) => t.verdict === "FAIL").map((t) => verdictKey(t.topic)));
  const kept = violations.filter((v) => failing.has(v.topic));
  const dropped = new Map<string, number>();
  for (const v of violations) if (!failing.has(v.topic)) dropped.set(v.topic, (dropped.get(v.topic) ?? 0) + 1);
  for (const t of perTopic) {
    const n = dropped.get(verdictKey(t.topic));
    if (n && t.verdict !== "FAIL") t.note = `${t.note ? t.note + "; " : ""}${n} per-message exceedance(s) tolerated by the verdict statistic`;
  }
  for (const t of perTopic) {
    if (t.verdict !== "FAIL") continue;
    const key = verdictKey(t.topic);
    if (kept.some((v) => v.topic === key)) continue;
    const td = a.topics.find((x) => x.topic === key);
    const s = td && td.count ? td.log[0] : 0;
    const e = td && td.count ? td.log[td.count - 1] : a.durationNs;
    kept.push({ requirement: def.id, topic: key, startNs: s, endNs: e, measured: t.measured, limit: t.limit, unit: t.unit, message: `per-topic verdict FAIL over the whole recording: ${+t.measured.toFixed(4)} ${t.unit} vs limit ${t.limit} ${t.unit}${t.note ? ` (${t.note})` : ""}` });
  }
  return kept;
}

/** Groups indices where `bad[i]` is true into time intervals of topic t. */
function runs(t: TopicData, bad: (i: number) => boolean): Array<{ s: number; e: number; i0: number; i1: number }> {
  const out: Array<{ s: number; e: number; i0: number; i1: number }> = [];
  for (let i = 0; i < t.count; i++) {
    if (!bad(i)) continue;
    let j = i;
    while (j + 1 < t.count && bad(j + 1)) j++;
    out.push({ s: t.log[i], e: t.log[j], i0: i, i1: j });
    i = j;
  }
  return out;
}

function evalOne(a: Analysis, def: RequirementDef, p: Record<string, number | boolean>, roles: EffectiveRoles): Omit<RequirementResult, keyof RequirementDef | "params"> & { verdict: Verdict } {
  const topics = selectTopics(a, def.select, roles);
  const perTopic: TopicVerdict[] = [];
  const violations: Violation[] = [];
  const V = (topic: string, s: number, e: number, measured: number, limit: number, unit: string, message: string) =>
    violations.push({ requirement: def.id, topic, startNs: s, endNs: e, measured, limit, unit, message });

  switch (def.kind) {
    case "rate_min": {
      const min = num(p.min_hz);
      const win = num(p.window_s, 1) * NS_PER_S;
      for (const t of topics) {
        const r = windowRate(t.log, win);
        // ignore the first window (rate ramps up from 0)
        const startOk = t.log[0] + win;
        let worst = Infinity;
        const bad = (i: number) => r.t[i] >= startOk && r.hz[i] < min;
        for (let i = 0; i < r.t.length; i++) if (r.t[i] >= startOk) worst = Math.min(worst, r.hz[i]);
        // also detect gaps longer than the window (no message → no evaluation point)
        for (let i = 1; i < t.count; i++) if (t.log[i] - t.log[i - 1] > win) worst = Math.min(worst, NS_PER_S / (t.log[i] - t.log[i - 1]));
        for (const g of runs(t, bad)) V(t.topic, g.s - win, g.e, Math.min(...Array.from(r.hz.subarray(g.i0, g.i1 + 1))), min, "Hz", `rate over ${win / NS_PER_S} s dropped below ${min} Hz`);
        for (let i = 1; i < t.count; i++) {
          const d = t.log[i] - t.log[i - 1];
          if (d > win) V(t.topic, t.log[i - 1], t.log[i], NS_PER_S / d, min, "Hz", `no message for ${(d / NS_PER_MS).toFixed(0)} ms`);
        }
        if (!Number.isFinite(worst)) worst = t.rate.meanHz;
        // fewer than two messages: no interval, so the mean rate is undefined; measure the count
        // over the recording instead (never a NaN as evidence)
        const short = !Number.isFinite(worst);
        if (short) worst = t.count / Math.max(a.durationNs / NS_PER_S, 1e-9);
        perTopic.push({ topic: t.topic, verdict: worst >= min ? "PASS" : "FAIL", measured: worst, limit: min, unit: "Hz", note: short ? `${t.count} message(s) in ${(a.durationNs / NS_PER_S).toFixed(2)} s of recording` : `mean ${t.rate.meanHz.toFixed(2)} Hz` });
      }
      break;
    }
    case "gap_max": {
      const max = num(p.max_ms) * NS_PER_MS;
      for (const t of topics) {
        for (let i = 1; i < t.count; i++) {
          const d = t.log[i] - t.log[i - 1];
          if (d > max) V(t.topic, t.log[i - 1], t.log[i], d / NS_PER_MS, max / NS_PER_MS, "ms", `gap of ${(d / NS_PER_MS).toFixed(1)} ms (+${((d - max) / NS_PER_MS).toFixed(1)} ms over the limit)`);
        }
        perTopic.push({ topic: t.topic, verdict: t.rate.maxGapNs <= max ? "PASS" : "FAIL", measured: t.rate.maxGapNs / NS_PER_MS, limit: max / NS_PER_MS, unit: "ms" });
      }
      break;
    }
    case "latency": {
      const p95 = num(p.p95_ms) * NS_PER_MS;
      const maxL = num(p.max_ms, Infinity) * NS_PER_MS;
      const names = new Set(topics.map((t) => t.topic));
      for (const e of primaryEdges(a, names)) {
        const t = a.topics.find((x) => x.topic === e.output)!;
        const s = e.latencySummary;
        const bad = (i: number) => e.latency[i] > maxL;
        for (const g of runs(t, bad)) {
          const worst = Math.max(...Array.from(e.latency.subarray(g.i0, g.i1 + 1)));
          V(t.topic, g.s, g.e, worst / NS_PER_MS, maxL / NS_PER_MS, "ms", `latency ${(worst / NS_PER_MS).toFixed(1)} ms vs ${e.input} (+${((worst - maxL) / NS_PER_MS).toFixed(1)} ms)`);
        }
        const ok = s.p95 <= p95 && s.max <= maxL;
        perTopic.push({ topic: `${e.input} → ${e.output}`, verdict: ok ? "PASS" : "FAIL", measured: s.p95 / NS_PER_MS, limit: p95 / NS_PER_MS, unit: "ms (p95)", note: `max ${(s.max / NS_PER_MS).toFixed(1)} ms (limit ${maxL / NS_PER_MS} ms), p50 ${(s.p50 / NS_PER_MS).toFixed(1)} ms` });
      }
      break;
    }
    case "match_min": {
      const min = num(p.min_ratio);
      for (const t of topics) {
        if (!t.hasHeader) {
          perTopic.push({ topic: t.topic, verdict: "N/A", measured: NaN, limit: min, unit: "ratio", note: "no std_msgs/Header — traceability cannot be verified" });
          continue;
        }
        const best = a.edges.filter((e) => e.output === t.topic && e.kind === "exact").sort((x, y) => y.matchRate - x.matchRate)[0];
        const rate = best?.matchRate ?? 0;
        if (best) for (const g of runs(t, (i) => best.inputIndex[i] < 0)) V(t.topic, g.s, g.e, g.i1 - g.i0 + 1, 0, "messages", `${g.i1 - g.i0 + 1} outputs without a matching input stamp`);
        perTopic.push({ topic: t.topic, verdict: rate >= min ? "PASS" : "FAIL", measured: rate, limit: min, unit: "ratio", note: best ? `vs ${best.input}` : "no input with an identical stamp" });
      }
      break;
    }
    case "drop_max": {
      const maxR = num(p.max_ratio);
      const maxRun = num(p.max_run, Infinity);
      const names = new Set(topics.map((t) => t.topic));
      for (const e of primaryEdges(a, names)) {
        let longest = 0;
        for (const [s, en, len] of e.dropRuns) {
          longest = Math.max(longest, len);
          if (len > maxRun) V(e.output, s, en, len, maxRun, "frames", `${len} consecutive frames of ${e.input} without output (+${len - maxRun})`);
        }
        const ok = e.dropRatio <= maxR && longest <= maxRun;
        perTopic.push({ topic: `${e.input} → ${e.output}`, verdict: ok ? "PASS" : "FAIL", measured: e.dropRatio, limit: maxR, unit: "ratio", note: `longest run: ${longest} (limit ${maxRun})` });
      }
      break;
    }
    case "empty_max":
    case "invalid_max": {
      const maxR = num(p.max_ratio);
      for (const t of topics) {
        const bad = def.kind === "empty_max" ? (i: number) => t.content.empty[i] === 1 : (i: number) => t.content.invalid[i] === 1 || t.content.decodeError[i] === 1;
        let n = 0;
        for (let i = 0; i < t.count; i++) if (bad(i)) n++;
        const ratio = n / t.count;
        if (ratio > maxR) for (const g of runs(t, bad)) V(t.topic, g.s, g.e, g.i1 - g.i0 + 1, 0, "messages", `${g.i1 - g.i0 + 1} ${def.kind === "empty_max" ? "empty" : "invalid/undecodable"} messages`);
        perTopic.push({ topic: t.topic, verdict: ratio <= maxR ? "PASS" : "FAIL", measured: ratio, limit: maxR, unit: "ratio", note: `${n} of ${t.count}` });
      }
      break;
    }
    case "nan_max":
    case "valid_min":
    case "out_of_range_max": {
      const lim = num(p.max_ratio ?? p.min_ratio);
      for (const t of topics) {
        const val = (i: number) =>
          def.kind === "nan_max" ? t.content.nanRatio[i] : def.kind === "valid_min" ? 1 - t.content.nanRatio[i] - t.content.zeroRatio[i] : t.content.outOfRangeRatio[i];
        const bad = (i: number) => t.content.empty[i] === 0 && (def.kind === "valid_min" ? val(i) < lim : val(i) > lim);
        let worst = def.kind === "valid_min" ? Infinity : -Infinity;
        let nBad = 0;
        for (let i = 0; i < t.count; i++) {
          if (t.content.empty[i]) continue;
          worst = def.kind === "valid_min" ? Math.min(worst, val(i)) : Math.max(worst, val(i));
          if (bad(i)) nBad++;
        }
        for (const g of runs(t, bad)) {
          const vals = Array.from({ length: g.i1 - g.i0 + 1 }, (_, k) => val(g.i0 + k));
          const w = def.kind === "valid_min" ? Math.min(...vals) : Math.max(...vals);
          V(t.topic, g.s, g.e, w, lim, "ratio", `${vals.length} messages, worst ${(w * 100).toFixed(1)}% (limit ${(lim * 100).toFixed(1)}%)`);
        }
        if (!Number.isFinite(worst)) worst = NaN;
        perTopic.push({ topic: t.topic, verdict: nBad === 0 ? "PASS" : "FAIL", measured: worst, limit: lim, unit: "ratio", note: `${nBad} messages outside the limit` });
      }
      break;
    }
    case "duplicate_max": {
      const maxR = num(p.max_ratio, 1);
      const maxRun = num(p.max_run, Infinity);
      for (const t of topics) {
        const dup = (i: number) => i > 0 && t.content.hash[i] === t.content.hash[i - 1] && t.content.empty[i] === 0;
        let n = 0;
        let longest = 0;
        for (const g of runs(t, dup)) {
          const len = g.i1 - g.i0 + 1;
          n += len;
          longest = Math.max(longest, len);
          if (len >= maxRun) V(t.topic, g.s, g.e, len + 1, maxRun, "frames", `${len + 1} identical consecutive frames (frozen output)`);
        }
        const ratio = n / t.count;
        perTopic.push({ topic: t.topic, verdict: ratio <= maxR && longest < maxRun ? "PASS" : "FAIL", measured: ratio, limit: maxR, unit: "ratio", note: `longest repeat: ${longest + (longest ? 1 : 0)} frames` });
      }
      break;
    }
    case "stamp_monotonic": {
      const allowDup = p.allow_duplicates !== false;
      for (const t of topics.filter((x) => x.clock)) {
        const c = t.clock!;
        const bad = [...c.nonMonotonic, ...(allowDup ? [] : c.duplicates), ...c.future].sort((x, y) => x - y);
        for (const i of c.nonMonotonic) V(t.topic, t.log[i - 1], t.log[i], (t.stamp[i] - t.stamp[i - 1]) / NS_PER_MS, 0, "ms", `stamp goes back by ${((t.stamp[i - 1] - t.stamp[i]) / NS_PER_MS).toFixed(2)} ms`);
        if (!allowDup) for (const i of c.duplicates) V(t.topic, t.log[i], t.log[i], 0, 0, "ms", "duplicate stamp");
        for (const i of c.future) V(t.topic, t.log[i], t.log[i], (t.stamp[i] - t.log[i]) / NS_PER_MS, 0, "ms", `stamp ${((t.stamp[i] - t.log[i]) / NS_PER_MS).toFixed(2)} ms in the future relative to log_time`);
        perTopic.push({ topic: t.topic, verdict: bad.length === 0 ? "PASS" : "FAIL", measured: bad.length, limit: 0, unit: "anomalies", note: `${c.nonMonotonic.length} non-monotonic, ${c.duplicates.length} duplicates, ${c.future.length} from the future` });
      }
      break;
    }
    case "clock_offset_max": {
      const lim = num(p.p95_ms) * NS_PER_MS;
      for (const t of topics.filter((x) => x.clock)) {
        const s = t.clock!.offsetSummary;
        const bad = (i: number) => t.log[i] - t.stamp[i] > lim * 2;
        for (const g of runs(t, bad)) V(t.topic, g.s, g.e, (t.log[g.i0] - t.stamp[g.i0]) / NS_PER_MS, (lim * 2) / NS_PER_MS, "ms", "transport delay above 2× the p95 limit");
        perTopic.push({ topic: t.topic, verdict: s.p95 <= lim ? "PASS" : "FAIL", measured: s.p95 / NS_PER_MS, limit: lim / NS_PER_MS, unit: "ms (p95)", note: `median ${(s.p50 / NS_PER_MS).toFixed(2)} ms, max ${(s.max / NS_PER_MS).toFixed(2)} ms` });
      }
      break;
    }
    case "fov_sync": {
      const minC = num(p.min_complete_ratio);
      const maxS = num(p.max_spread_ms) * NS_PER_MS;
      for (const g of a.fovGroups) {
        if (g.outputs.length < 2) {
          perTopic.push({ topic: g.fov, verdict: "N/A", measured: NaN, limit: minC, unit: "ratio", note: "a single output type in this FOV" });
          continue;
        }
        const full = (1 << g.outputs.length) - 1;
        const intervals: Array<[number, number]> = [];
        let worstSpread = 0;
        for (let i = 0; i < g.stamps.length; i++) {
          worstSpread = Math.max(worstSpread, g.spreadNs[i]);
          if (g.presence[i] !== full) {
            const missing = g.outputs.filter((_, k) => !(g.presence[i] & (1 << k)));
            V(g.fov, g.stamps[i], g.stamps[i], missing.length, 0, "missing outputs", `for stamp ${(g.stamps[i] / NS_PER_S).toFixed(3)} s missing: ${missing.join(", ")}`);
          } else if (g.spreadNs[i] > maxS) intervals.push([g.stamps[i], g.stamps[i]]);
        }
        for (const [s, e] of mergeIntervals(intervals, 0)) V(g.fov, s, e, worstSpread / NS_PER_MS, maxS / NS_PER_MS, "ms", "publication spread between outputs of the same moment over the limit");
        const ok = g.completeRatio >= minC && worstSpread <= maxS;
        perTopic.push({ topic: g.fov, verdict: ok ? "PASS" : "FAIL", measured: g.completeRatio, limit: minC, unit: "complete ratio", note: `max spread ${(worstSpread / NS_PER_MS).toFixed(1)} ms (limit ${maxS / NS_PER_MS} ms)` });
      }
      break;
    }
    case "consistency_max": {
      const lim = num(p.max_median_rel_error);
      const maxR = num(p.max_ratio);
      const names = new Set(topics.map((t) => t.topic));
      if (!a.consistency) {
        perTopic.push({ topic: "(consistency)", verdict: "N/A", measured: NaN, limit: lim, unit: "relative depth error", note: "cloud ↔ depth consistency was not computed for this analysis (the CLI computes it unless --no-consistency)" });
        break;
      }
      for (const f of a.consistency.filter((x) => names.has(x.cloud))) {
        const ss = f.samples;
        if (!ss.length) {
          perTopic.push({ topic: f.cloud, verdict: "N/A", measured: NaN, limit: lim, unit: "relative depth error", note: `no cloud/depth pair shares a header.stamp (${f.fov})` });
          continue;
        }
        // a pair with no comparable point (empty cloud, nothing projects into the image) is not
        // evidence of disagreement: it is reported by the content checks, here only counted
        const comparable = (k: number) => ss[k].compared > 0 && Number.isFinite(ss[k].medianRelError);
        const bad = (k: number) => comparable(k) && ss[k].medianRelError > lim;
        let nBad = 0;
        let nComp = 0;
        let worst = 0;
        for (let k = 0; k < ss.length; k++) {
          if (!comparable(k)) continue;
          nComp++;
          if (bad(k)) nBad++;
          worst = Math.max(worst, ss[k].medianRelError);
        }
        if (!nComp) {
          perTopic.push({ topic: f.cloud, verdict: "N/A", measured: NaN, limit: lim, unit: "relative depth error", note: `no pair has a cloud point that projects into the depth image (${f.fov}); check the calibration` });
          continue;
        }
        const ratio = nBad / nComp;
        if (ratio > maxR)
          for (let k = 0; k < ss.length; k++) {
            if (!bad(k)) continue;
            let j = k;
            while (j + 1 < ss.length && bad(j + 1)) j++;
            const w = Math.max(...ss.slice(k, j + 1).map((x) => x.medianRelError));
            V(f.cloud, ss[k].t, ss[j].t, w, lim, "relative depth error", `${j - k + 1} cloud/depth pairs disagree, worst median ${(w * 100).toFixed(1)}% (limit ${(lim * 100).toFixed(1)}%) vs ${f.depth}`);
            k = j;
          }
        perTopic.push({ topic: f.cloud, verdict: ratio <= maxR ? "PASS" : "FAIL", measured: ratio, limit: maxR, unit: "ratio of pairs", note: `${nBad} of ${nComp} comparable pairs over ${(lim * 100).toFixed(1)}%, worst median ${(worst * 100).toFixed(1)}%${nComp < ss.length ? `; ${ss.length - nComp} pairs without a comparable point` : ""}; calibration: ${f.calibration.source}` });
      }
      break;
    }
    default:
      // parseThresholds rejects unknown kinds; reaching this means a config built in code
      throw new Error(`Unknown requirement kind \`${def.kind}\` in ${def.id} (known: ${Object.keys(CHECK_KINDS).join(", ")})`);
  }
  const located = enforceVerdictInvariant(a, def, perTopic, violations);
  violations.length = 0;
  violations.push(...located);
  const evaluated = perTopic.filter((t) => t.verdict !== "N/A");
  const verdict: Verdict = evaluated.length === 0 ? "N/A" : evaluated.every((t) => t.verdict === "PASS") ? "PASS" : "FAIL";
  const failed = evaluated.filter((t) => t.verdict === "FAIL").length;
  const summary =
    verdict === "N/A"
      ? perTopic.find((t) => t.note)?.note ?? "No topic matches the selector — the requirement cannot be verified from the recording."
      : `${evaluated.length - failed}/${evaluated.length} PASS, ${violations.length} violations located in time`;
  return { verdict, summary, perTopic, violations };
}

/** Evaluates every requirement of a profile. */
export function evaluate(a: Analysis, cfg: ThresholdsConfig, profile: ProfileName, roles: EffectiveRoles = autoRoles): RequirementResult[] {
  return cfg.requirements.map((def) => {
    const params = def[profile] ?? {};
    const r = evalOne(a, def, params, roles);
    return { id: def.id, title: def.title, title_ro: def.title_ro, kind: def.kind, safety: !!def.safety, verification: def.verification, rationale: def.rationale, params, ...r };
  });
}

// --- report exchange format ---------------------------------------------------------

export interface ReportEntry {
  requirement: string;
  topic: string;
  t_start_ns: string | number;
  t_end_ns: string | number;
  measured: number;
  limit: number;
  message: string;
  unit?: string;
  t_start_rel_s?: number;
}

/** Per-topic evidence in a report; margin > 0 = inside the limit, < 0 = outside. */
export interface ReportTopicEntry {
  topic: string;
  verdict: Verdict;
  measured: number | null;
  limit: number | null;
  unit: string;
  margin_abs: number | null;
  margin_pct: number | null;
  note?: string;
}

export interface TestReport {
  /** "lumen.report/v1" when written by the CLI (absent in older files) */
  schema?: string;
  id?: string;
  provenance?: unknown;
  tool: string;
  file: string;
  sha256: string;
  profile: ProfileName | string;
  generated_at: string;
  results: Array<{
    requirement: string;
    title: string;
    verdict: Verdict;
    summary: string;
    safety: boolean;
    kind?: string;
    verification?: string;
    params?: Record<string, number | boolean>;
    per_topic?: ReportTopicEntry[];
    violations?: number;
  }>;
  failures: ReportEntry[];
}

/** Kinds whose limit is a lower bound (measured must be ≥ limit); all others are upper bounds. */
const LOWER_BOUND_KINDS = new Set(["rate_min", "match_min", "valid_min", "fov_sync"]);

const fin = (v: number, d = 6) => (Number.isFinite(v) ? +v.toFixed(d) : null);

function topicEntry(kind: string, t: TopicVerdict): ReportTopicEntry {
  const lower = LOWER_BOUND_KINDS.has(kind);
  const m = Number.isFinite(t.measured) && Number.isFinite(t.limit) ? (lower ? t.measured - t.limit : t.limit - t.measured) : NaN;
  return {
    topic: t.topic,
    verdict: t.verdict,
    measured: fin(t.measured),
    limit: fin(t.limit),
    unit: t.unit,
    margin_abs: fin(m),
    margin_pct: Number.isFinite(m) && t.limit !== 0 ? fin((m / Math.abs(t.limit)) * 100, 2) : null,
    note: t.note,
  };
}

export function toReport(a: Analysis, results: RequirementResult[], profile: string, tool: string): TestReport {
  const start = BigInt(a.startNs);
  const abs = (rel: number) => (start + BigInt(Math.round(rel))).toString();
  return {
    tool,
    file: a.fileName,
    sha256: a.sha256,
    profile,
    generated_at: new Date().toISOString(),
    results: results.map((r) => ({
      requirement: r.id,
      title: r.title,
      verdict: r.verdict,
      summary: r.summary,
      safety: r.safety,
      kind: r.kind,
      verification: r.verification,
      params: r.params,
      per_topic: r.perTopic.map((t) => topicEntry(r.kind, t)),
      violations: r.violations.length,
    })),
    failures: results.flatMap((r) =>
      r.violations.map((v) => ({
        requirement: v.requirement,
        topic: v.topic,
        t_start_ns: abs(v.startNs),
        t_end_ns: abs(v.endNs),
        t_start_rel_s: +(v.startNs / NS_PER_S).toFixed(6),
        measured: +v.measured.toFixed(6),
        limit: v.limit,
        unit: v.unit,
        message: v.message,
      })),
    ),
  };
}

/**
 * Parses an imported report: either a bare array of failures (format from the
 * prompt) or a full TestReport. Times may be absolute ns (string/number, > 1e15) or
 * relative ns.
 */
export function parseReport(json: unknown, startNs: string): { meta: Partial<TestReport>; failures: Violation[] } {
  const start = BigInt(startNs);
  const obj = json as Partial<TestReport> & Record<string, unknown>;
  const list = (Array.isArray(json) ? json : (obj.failures ?? [])) as ReportEntry[];
  const rel = (v: string | number | undefined): number => {
    if (v === undefined) return NaN;
    if (typeof v === "string") {
      const b = BigInt(v.split(".")[0]);
      return b > 1_000_000_000_000_000n ? Number(b - start) : Number(b);
    }
    return v > 1e15 ? Number(BigInt(Math.round(v)) - start) : v;
  };
  return {
    meta: Array.isArray(json) ? {} : { ...obj, failures: undefined },
    failures: list.map((f) => ({
      requirement: String(f.requirement),
      topic: String(f.topic ?? ""),
      startNs: rel(f.t_start_ns),
      endNs: rel(f.t_end_ns ?? f.t_start_ns),
      measured: Number(f.measured),
      limit: Number(f.limit),
      unit: f.unit ?? "",
      message: String(f.message ?? ""),
    })),
  };
}

/** Diff of two reports per requirement (e.g. derived vs strict). */
export function compareReports(a: TestReport, b: TestReport): Array<{ requirement: string; title: string; a: Verdict | "—"; b: Verdict | "—"; changed: boolean }> {
  const ids = [...new Set([...a.results.map((r) => r.requirement), ...b.results.map((r) => r.requirement)])];
  return ids.map((id) => {
    const ra = a.results.find((r) => r.requirement === id);
    const rb = b.results.find((r) => r.requirement === id);
    return { requirement: id, title: ra?.title ?? rb?.title ?? "", a: ra?.verdict ?? "—", b: rb?.verdict ?? "—", changed: (ra?.verdict ?? "—") !== (rb?.verdict ?? "—") };
  });
}

// --- derived-profile generation (2.2 draft requirements) ------------------------------

/**
 * Proposes "derived" thresholds from the measurements: what the component does today,
 * with a small margin, so that the derived profile passes on this recording unless
 * something is anomalous. Returns a new config (the engineer decides).
 */
export function regenerateDerived(a: Analysis, cfg: ThresholdsConfig, roles: EffectiveRoles = autoRoles): ThresholdsConfig {
  const out: ThresholdsConfig = JSON.parse(JSON.stringify(cfg));
  for (const def of out.requirements) {
    const ts = selectTopics(a, def.select, roles);
    if (!ts.length) continue;
    const names = new Set(ts.map((t) => t.topic));
    const edges = a.edges.filter((e) => e.kind === "exact" && names.has(e.output));
    const d = def.derived;
    switch (def.kind) {
      case "rate_min": {
        // 1st percentile of the 1 s window rate after the first window, minus 10 %
        const p1 = Math.min(
          ...ts.map((t) => {
            const w = windowRate(t.log, NS_PER_S);
            const after = Array.from(w.hz).filter((_, i) => w.t[i] >= t.log[0] + NS_PER_S).sort((x, y) => x - y);
            return (after.length ? after[Math.floor(after.length * 0.01)] : t.rate.meanHz) * 0.9;
          }),
        );
        if (Number.isFinite(p1)) d.min_hz = Math.max(1, Math.floor(p1));
        break;
      }
      case "gap_max":
        d.max_ms = Math.ceil(Math.max(...ts.map((t) => (t.rate.medianPeriodNs * 3) / NS_PER_MS)));
        break;
      case "latency":
        if (edges.length) {
          d.p95_ms = Math.ceil(Math.max(...edges.map((e) => e.latencySummary.p95)) / NS_PER_MS * 1.1);
          d.max_ms = Math.ceil(Math.max(...edges.map((e) => e.latencySummary.p99)) / NS_PER_MS * 1.2);
        }
        break;
      case "drop_max":
        if (edges.length) d.max_ratio = +Math.min(1, Math.max(...edges.map((e) => e.dropRatio)) * 1.2 + 0.01).toFixed(3);
        break;
      case "consistency_max": {
        // 3 × the 99th percentile of today's per-pair median error, never below 1 %
        const meds = (a.consistency ?? []).filter((f) => names.has(f.cloud)).flatMap((f) => f.samples.filter((x) => x.compared > 0 && Number.isFinite(x.medianRelError)).map((x) => x.medianRelError)).sort((x, y) => x - y);
        if (meds.length) d.max_median_rel_error = +Math.max(0.01, meds[Math.floor((meds.length - 1) * 0.99)] * 3).toFixed(3);
        break;
      }
      case "clock_offset_max": {
        const v = Math.max(...ts.filter((t) => t.clock).map((t) => t.clock!.offsetSummary.p95));
        if (Number.isFinite(v)) d.p95_ms = Math.ceil((v / NS_PER_MS) * 1.2);
        break;
      }
    }
  }
  return out;
}
