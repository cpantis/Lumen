/**
 * GS-A golden case: the deterministic layer must detect exactly what the answer key
 * (eval/golden/synthetic-base/expected.json) says, per fault and per profile, and must
 * keep the report invariants (FAIL ⇔ violations; no noise from status topics; one
 * skipped-frame violation per output for one defect). A change in detection is only
 * legitimate together with an updated answer key.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { analyzeRecording } from "../../src/core/analyze";
import { computeConsistencyStreaming } from "../../src/core/consistency";
import { autoRoles, evaluate, parseThresholds, type RequirementResult, type Violation } from "../../src/core/requirements";
import type { Analysis } from "../../src/core/types";
import { nodeSource } from "../../scripts/node-source";

interface Fault { id: string; window_s: [number, number] | null; topics: string[]; derived: string[]; strict: string[]; drop_violations_per_output?: number }
const key = JSON.parse(readFileSync("eval/golden/synthetic-base/expected.json", "utf8")) as { faults: Fault[]; no_violations_on: string[]; roles: Record<string, string>; recording: { args: string[] } };
const FILE = "fixtures/golden-synthetic.mcap";
const cfg = parseThresholds(readFileSync("config/thresholds.yaml", "utf8"));
let a: Analysis;
const res: Record<"derived" | "strict", RequirementResult[]> = { derived: [], strict: [] };

beforeAll(async () => {
  execFileSync("npx", ["tsx", "scripts/gen-synthetic.ts", FILE, ...key.recording.args], { stdio: "ignore" });
  const r = await analyzeRecording(nodeSource(FILE));
  a = r.analysis;
  a.consistency = await computeConsistencyStreaming(r.opened, a, autoRoles);
  res.derived = evaluate(a, cfg, "derived");
  res.strict = evaluate(a, cfg, "strict");
}, 60_000);

const s = (ns: number) => ns / 1e9;
const all = (p: "derived" | "strict") => res[p].flatMap((r) => r.violations);
function belongs(v: Violation, f: Fault): boolean {
  if (!f.topics.includes(v.topic)) return false;
  const span = s(v.endNs - v.startNs);
  if (!f.window_s) return span > 2; // whole-recording fault: only whole-recording evidence
  const [a0, b0] = f.window_s;
  return span <= 2 && s(v.endNs) >= a0 - 0.05 && s(v.startNs) <= b0 + 0.05;
}

describe("GS-A synthetic-base answer key", () => {
  for (const profile of ["derived", "strict"] as const) {
    it(`detects each fault with exactly the expected requirements (${profile})`, () => {
      const got: Record<string, string[]> = {};
      const want: Record<string, string[]> = {};
      for (const f of key.faults) {
        got[f.id] = [...new Set(all(profile).filter((v) => belongs(v, f)).map((v) => v.requirement))].sort();
        want[f.id] = [...f[profile]].sort();
      }
      expect(got).toEqual(want);
    });
    it(`keeps FAIL ⇔ violations for every requirement (${profile})`, () => {
      for (const r of res[profile]) expect({ id: r.id, failWithEvidence: r.verdict === "FAIL" ? r.violations.length > 0 : r.violations.length === 0 }).toEqual({ id: r.id, failWithEvidence: true });
    });
    it(`reports nothing on status topics (${profile})`, () => {
      expect(all(profile).filter((v) => key.no_violations_on.includes(v.topic))).toEqual([]);
    });
  }
  it("infers the expected roles", () => {
    for (const [t, role] of Object.entries(key.roles)) expect(a.topics.find((x) => x.topic === t)?.autoRole).toBe(role);
  });
  it("attributes every derived violation to an injected fault", () => {
    const orphans = all("derived").filter((v) => !key.faults.some((f) => belongs(v, f)));
    expect(orphans.map((v) => `${v.requirement} ${v.topic} ${s(v.startNs).toFixed(2)}s`)).toEqual([]);
  });
  it("reports one skipped-frame violation per output for one defect (no duplicates via CameraInfo)", () => {
    for (const f of key.faults.filter((x) => x.drop_violations_per_output)) {
      const v = all("derived").filter((x) => x.requirement === "REQ-DROP-01" && belongs(x, f));
      const perOutput = new Map<string, number>();
      for (const x of v) perOutput.set(x.topic, (perOutput.get(x.topic) ?? 0) + 1);
      for (const n of perOutput.values()) expect(n).toBe(f.drop_violations_per_output);
    }
  });
});

describe("thresholds file validation", () => {
  const base = readFileSync("config/thresholds.yaml", "utf8");
  it("rejects an unknown kind", () => {
    expect(() => parseThresholds(base.replace("kind: gap_max", "kind: gap_maxx"))).toThrow(/unknown kind `gap_maxx`/);
  });
  it("rejects a parameter no rule reads", () => {
    expect(() => parseThresholds(base.replace("derived: { max_ms: 500 }", "derived: { max_ms: 500, max_gap: 3 }"))).toThrow(/derived.max_gap/);
  });
  it("rejects an unknown top-level key (e.g. the removed gap_factor)", () => {
    expect(() => parseThresholds(base.replace("version: 1\n", "version: 1\ngap_factor: 2\n"))).toThrow(/gap_factor/);
  });
  it("accepts the shipped file", () => {
    expect(parseThresholds(base).requirements.length).toBe(16);
  });
});
