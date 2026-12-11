/** Impact (2.5), issue drafts and figures from the core, on the GS-A recording. */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { analyzeRecording } from "../../src/core/analyze";
import { clusterViolations, type ViolationCluster } from "../../src/core/cluster";
import { computeConsistencyStreaming } from "../../src/core/consistency-stream";
import { clusterImpact, deepLink, issueDraft, worstMoments } from "../../src/core/evidence";
import { resolveRefs } from "../../src/core/evidence-ref";
import { clusterFigure } from "../../src/core/figure";
import { autoRoles, evaluate, parseThresholds, type RequirementResult } from "../../src/core/requirements";
import type { Analysis } from "../../src/core/types";
import { nodeSource } from "../../scripts/node-source";

const FILE = "fixtures/golden-synthetic.mcap";
let a: Analysis;
let res: RequirementResult[];
let cl: ViolationCluster[];

beforeAll(async () => {
  if (!existsSync(FILE)) execFileSync("npx", ["tsx", "scripts/gen-synthetic.ts", FILE, "--seconds", "20"], { stdio: "ignore" });
  const r = await analyzeRecording(nodeSource(FILE), { hash: false });
  a = r.analysis;
  a.consistency = await computeConsistencyStreaming(r.opened, a, autoRoles);
  res = evaluate(a, parseThresholds(readFileSync("config/thresholds.yaml", "utf8")), "derived");
  cl = clusterViolations(a, res, autoRoles);
}, 120_000);

describe("impact and issue evidence", () => {
  it("ranks the injected output stalls (F2, F4: ~0.67 s each) as the worst blind moments", () => {
    const w = worstMoments(a, autoRoles, a.motion.speedMps, 4);
    expect(w.every((m) => m.duration_ms > 600 && m.duration_ms < 700)).toBe(true);
    expect(w.every((m) => (m.t_s > 11.2 && m.t_s < 12) || (m.t_s > 15.9 && m.t_s < 16.7))).toBe(true);
    expect(w[0].distance_m).toBeCloseTo((w[0].duration_ms / 1000) * a.motion.speedMps, 3);
  });
  it("gives windowed clusters a distance and persistent ones none", () => {
    const p = cl.find((c) => c.persistent)!;
    expect(clusterImpact(p, a).distance_m).toBeNull();
    const w = cl.find((c) => !c.persistent && c.requirements.includes("REQ-CON-01"))!;
    const i = clusterImpact(w, a);
    expect(i.window_s).toBeCloseTo(w.end_s - w.start_s, 5);
    expect(i.distance_m).toBeCloseTo(i.window_s! * a.motion.speedMps, 3);
    expect(clusterImpact(w, a, 2).distance_m).toBeCloseTo(i.window_s! * 2, 3);
  });
  it("builds a draft with links the app understands and no prose to invent", () => {
    const d = issueDraft(a, cl[0], res, "derived", { appUrl: "https://example.test/app/" });
    expect(d.deep_link).toBe(`https://example.test/app/#?t=${cl[0].start_s.toFixed(3)}&view=replay`);
    expect(deepLink("https://x/#?old=1", 1.5e9, "issues")).toBe("https://x/#?t=1.500&view=issues");
    expect(d.repro[0]).toContain(a.sha256.slice(0, 16));
    expect(d.evidence.length).toBe(cl[0].violations);
    expect(Object.keys(d)).not.toContain("severity");
    // every number of the draft is reachable by an evidence reference
    const r = resolveRefs("C1 starts at {{ev:d#/window/start_s|s:3}} and walks {{ev:d#/impact/speed_mps|fixed:2}} per second.", { d: { body: d } });
    expect(r.ok).toBe(true);
  });
  it("renders a deterministic, labelled SVG with one red span per member on topic rows", () => {
    for (const c of cl) {
      const s1 = clusterFigure(a, c);
      expect(clusterFigure(a, c)).toBe(s1);
      expect(s1).toMatch(/^<svg [^>]*role="img"/);
      expect(s1).toContain(`<title id="t">${c.id}:`);
      const rowMembers = c.members.filter((m) => c.topics.includes(m.topic) && a.topics.some((t) => t.topic === m.topic)).length;
      expect((s1.match(/fill="#c0392b" fill-opacity/g) ?? []).length).toBe(rowMembers);
    }
  });
});
