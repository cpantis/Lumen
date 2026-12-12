/**
 * Requirement lint: the deterministic half of the requirement-quality check (STD-03: every
 * requirement has an id, a measurable criterion with a unit, a verification method; no vague
 * wording). The semantic half (does the rewrite keep the meaning?) belongs to an agent and a
 * human; this file only states what code can decide.
 *
 * Two inputs:
 *   - lintThresholds(cfg): the executable requirements (thresholds.yaml). Checks ids, duplicates,
 *     profile ordering (strict must be at least as tight as derived), safety rationale,
 *     verification text, vague words in titles.
 *   - lintText(lines): free-text requirements as uploaded (Word, Jira, CSV row text). Checks the
 *     id, "shall", a number with a unit, vague words, several requirements in one sentence, and
 *     whether a known check kind could verify it.
 * Each finding has a severity: error (not testable as written) or warning (testable, but weak).
 */
import { VAGUE_RO } from "../i18n/vague-ro";
import { CHECK_KIND_SCHEMAS, CHECK_KINDS, type RequirementDef, type ThresholdsConfig } from "./requirements";

export type LintSeverity = "error" | "warning";
export interface LintFinding {
  id: string;
  severity: LintSeverity;
  rule: string;
  message: string;
}

/** Vague words: an acceptance test cannot be written against them (EN here, RO in src/i18n/vague-ro.ts). */
export const VAGUE = [
  "fast", "quick", "quickly", "rapid", "rapidly", "slow", "real-time", "realtime", "timely", "appropriate", "adequate", "sufficient", "sufficiently", "reasonable", "reasonably", "robust", "reliable", "efficient", "user-friendly", "easy", "simple", "minimal", "maximal", "optimal", "as soon as possible", "approximately", "about", "around", "etc", "and/or", "if possible", "where possible", "normally", "usually", "high", "low", "good", "best",
  ...VAGUE_RO,
];

/** Units a measurable criterion may use. */
const UNIT = /(?:\d)\s*(?:[a-z]+\s+){0,2}(?:%|ms|s|sec|seconds?|Hz|fps|m|mm|cm|km\/h|m\/s|°|deg|rad|px|pixels?|messages?|frames?|points?|MB|GB|bytes?|ratio|x)\b|%/i;

const ID = /^REQ-[A-Z]{2,6}-\d{2,3}$/;


function vagueIn(text: string): string[] {
  const t = ` ${text.toLowerCase()} `;
  return [...new Set(VAGUE.filter((w) => new RegExp(`(^|[^\\p{L}])${w.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}([^\\p{L}]|$)`, "u").test(t)))];
}

export function lintThresholds(cfg: ThresholdsConfig): LintFinding[] {
  const out: LintFinding[] = [];
  const add = (id: string, severity: LintSeverity, rule: string, message: string) => out.push({ id, severity, rule, message });
  const seen = new Map<string, string>();
  for (const r of cfg.requirements) {
    if (!ID.test(r.id)) add(r.id, "error", "id-format", `id "${r.id}" does not match REQ-<AREA>-<NN>`);
    if (!r.verification?.trim()) add(r.id, "error", "verification", "no verification method");
    if (r.safety && !r.rationale?.trim()) add(r.id, "error", "safety-rationale", "safety-critical requirement without a rationale");
    for (const w of vagueIn(r.title)) add(r.id, "warning", "vague-word", `vague word "${w}" in the title`);
    const schema = CHECK_KIND_SCHEMAS[r.kind]?.params ?? {};
    for (const [p, ps] of Object.entries(schema)) {
      const d = r.derived?.[p];
      const s = r.strict?.[p];
      // strict must be at least as tight as derived (upper bound: ≤, lower bound: ≥)
      if (typeof d === "number" && typeof s === "number" && ps.bound !== "flag" && (ps.bound === "lower" ? s < d : s > d)) add(r.id, "error", "profile-order", `strict ${p} = ${s} is looser than derived ${p} = ${d}`);
      if (ps.default === undefined)
        for (const [prof, v] of [["derived", d], ["strict", s]] as const) if (r[prof] && v === undefined) add(r.id, "error", "missing-param", `${prof} profile has no ${p} (required, no default)`);
    }
    const sig = JSON.stringify([r.kind, r.select, r.derived, r.strict]);
    if (seen.has(sig)) add(r.id, "error", "duplicate", `same check, selector and limits as ${seen.get(sig)}`);
    else seen.set(sig, r.id);
  }
  return out;
}

export interface TextRequirement {
  id?: string;
  text: string;
}

/** Splits uploaded text into requirements: lines starting with an id, or one per line. */
export function splitText(raw: string): TextRequirement[] {
  return raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const m = /^(REQ[-_A-Za-z0-9]*)\s*[:.)-]?\s*(.*)$/.exec(l);
      return m ? { id: m[1], text: m[2] } : { text: l };
    });
}

/** Which check kinds could verify this text (keyword evidence, for the analyst to confirm). */
export function candidateKinds(text: string): Array<keyof typeof CHECK_KINDS> {
  const t = text.toLowerCase();
  const k: Array<keyof typeof CHECK_KINDS> = [];
  if (/\b(hz|rate|frequency|fps|frecven)/.test(t) || /\bpublish(ed)? at\b/.test(t)) k.push("rate_min");
  if (/\b(gap|interrupt|întrerup|pauz)/.test(t)) k.push("gap_max");
  if (/\b(latency|latenț|delay|întârzier)/.test(t) || /\bwithin\b.*\bof\b/.test(t)) k.push("latency");
  if (/\b(drop|skip|lost|pierd|sări)/.test(t)) k.push("drop_max");
  if (/\b(empty|gol)/.test(t)) k.push("empty_max");
  if (/\b(nan|inf)\b/.test(t)) k.push("nan_max");
  if (/\b(freez|frozen|duplicate|îngheț|identic)/.test(t)) k.push("duplicate_max");
  if (/\b(stamp|monoton|timestamp)/.test(t)) k.push("stamp_monotonic");
  if (/\b(clock|ceas|offset)/.test(t)) k.push("clock_offset_max");
  if (/\b(consisten|agree|depth.*cloud|cloud.*depth)/.test(t)) k.push("consistency_max");
  if (/\b(sync|sincron)/.test(t)) k.push("fov_sync");
  if (/\b(range|plausib|interval)/.test(t)) k.push("out_of_range_max");
  return k;
}

export function lintText(reqs: TextRequirement[]): Array<LintFinding & { text: string }> {
  const out: Array<LintFinding & { text: string }> = [];
  const ids = new Map<string, number>();
  reqs.forEach((r, i) => {
    const id = r.id ?? `line ${i + 1}`;
    const add = (severity: LintSeverity, rule: string, message: string) => out.push({ id, severity, rule, message, text: r.text });
    if (!r.id) add("error", "id-missing", "no requirement id");
    else if (!ID.test(r.id)) add("warning", "id-format", `id "${r.id}" does not match REQ-<AREA>-<NN>`);
    if (r.id) ids.set(r.id, (ids.get(r.id) ?? 0) + 1);
    if (!/\b(shall|must|trebuie)\b/i.test(r.text)) add("warning", "no-shall", 'no "shall" / "must": is it a requirement or a description?');
    if (!/\d/.test(r.text)) add("error", "no-number", "no numeric criterion: not testable as written");
    else if (!UNIT.test(r.text)) add("error", "no-unit", "a number without a unit");
    for (const w of vagueIn(r.text)) add("error", "vague-word", `vague word "${w}"`);
    if ((r.text.match(/\b(shall|must|trebuie)\b/gi) ?? []).length > 1) add("warning", "compound", "several obligations in one requirement: split them, so each has one verdict");
    if (!candidateKinds(r.text).length) add("warning", "no-check-kind", "no built-in check kind matches: needs a custom test or a manual verification");
    // dimension check: a delay is a time, a rate is a frequency
    const lower = r.text.toLowerCase();
    if (candidateKinds(r.text).includes("latency") && /\d\s*(hz|fps)\b/.test(lower)) add("error", "unit-mismatch", "a latency or delay is a time (ms, s), but the number is given as a frequency (Hz)");
  });
  // the same statement with a different number: two values for one property cannot both hold as written
  const shape = (x: string) => x.toLowerCase().replace(/\d+([.,]\d+)?/g, "#").replace(/\s+/g, " ").trim();
  const byShape = new Map<string, Array<{ id: string; nums: string }>>();
  reqs.forEach((r, i) => {
    if (!/\d/.test(r.text)) return;
    const k = shape(r.text);
    byShape.set(k, [...(byShape.get(k) ?? []), { id: r.id ?? `line ${i + 1}`, nums: (r.text.match(/\d+([.,]\d+)?/g) ?? []).join(",") }]);
  });
  for (const group of byShape.values()) {
    if (new Set(group.map((g) => g.nums)).size < 2) continue;
    for (const g of group) out.push({ id: g.id, severity: "error", rule: "conflict", message: `same statement with another value in ${group.filter((o) => o.id !== g.id).map((o) => o.id).join(", ")}: which value holds?`, text: reqs.find((r, i) => (r.id ?? `line ${i + 1}`) === g.id)?.text ?? "" });
  }
  for (const [id, n] of ids) if (n > 1) out.push({ id, severity: "error", rule: "duplicate-id", message: `id used ${n} times`, text: "" });
  return out;
}

export type { RequirementDef };
