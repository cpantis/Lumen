import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { parseThresholds, type RequirementDef } from "../../src/core/requirements";
import { A4, A5, A8, bootstrapCI, type A4Input, type A5Input, type A8Input } from "../../src/platform/agents2";
import { ALL_BASELINES } from "../../src/platform/all-agents";
import { BaselineClient } from "../../src/platform/llm";
import { advance, answer, approve, newRun, type Run } from "../../src/platform/orchestrator";
import { autoPublishable, compareVersions, gateStates, plan, publish, similarity, wilsonLower, type Candidate, type G4Decision } from "../../src/platform/reconcile";
import { diffSets, exportYaml, Registry, type RequirementSet } from "../../src/platform/registry";
import { Store } from "../../src/platform/store";
import { GitHubTracker, LocalTracker } from "../../src/platform/tracker";

const ROOT = resolve(__dirname, "../..");
const LIB = join(ROOT, ".stamptrace-cache", "fault-library");
const REC = join(LIB, "gs-a-all.mcap");
const YAML = readFileSync(join(ROOT, "config/thresholds.yaml"), "utf8");
const tmp = () => mkdtempSync(join(tmpdir(), "st-p2-"));

beforeAll(() => {
  if (!existsSync(REC)) execFileSync("npx", ["tsx", join(ROOT, "scripts/gen-synthetic.ts"), REC, "--seconds", "20", "--faults", "all"], { cwd: ROOT, stdio: "ignore" });
}, 120_000);

const cand = (cluster: string, signature: string, over: Partial<Candidate> = {}): Candidate => ({
  cluster,
  signature,
  defect_class: "gap_max",
  severity: "Major",
  safety: false,
  title: `t ${cluster}`,
  body: "b",
  fingerprint: { group: "fov:a", persistent: false, requirements: ["REQ-A-01"], topics: ["/a/depth"] },
  occurrence: { recording_sha256: "s", recording: "r.mcap", run: "run-1", component_version: "1.0", window: { start_s: 1, end_s: 2, persistent: false }, at: "" },
  ...over,
});

describe("reconciliation across recordings", () => {
  it("compares versions numerically", () => {
    expect(compareVersions("1.10", "1.9")).toBeGreaterThan(0);
    expect(compareVersions("1.1", "1.1.0")).toBe(0);
    expect(compareVersions("2.0-rc1", "2.0")).toBeGreaterThan(0);
  });
  it("creates, then adds occurrences; reopens a fixed issue from the fix version on; suppresses by-design", async () => {
    const t = new LocalTracker(tmp());
    const p1 = await plan([cand("C1", "s1"), cand("C2", "s2"), cand("C3", "s1")], t, "cam", "1.0");
    expect(p1.map((p) => p.action)).toEqual(["create", "create", "occurrence"]);
    const r1 = await publish(p1, t, "cam", new Set());
    expect(r1.map((r) => r.issue)).toEqual(["LUMEN-1", "LUMEN-2", "LUMEN-1"]);
    expect((t.get("LUMEN-1")).occurrences).toHaveLength(2);
    await t.close("LUMEN-1", "fixed", "1.1");
    await t.close("LUMEN-2", "by-design");
    expect((await plan([cand("C1", "s1")], t, "cam", "1.0"))[0].action).toBe("occurrence-older-version");
    const p2 = await plan([cand("C1", "s1"), cand("C2", "s2")], t, "cam", "1.1");
    expect(p2.map((p) => p.action)).toEqual(["regression-reopen", "suppressed"]);
    await publish(p2, t, "cam", new Set());
    expect(t.get("LUMEN-1")).toMatchObject({ state: "open", labels: expect.arrayContaining(["regression"]) });
    expect(t.get("LUMEN-2").state).toBe("closed");
  });
  it("flags a near match for the reviewer instead of merging, and skips rejected items", async () => {
    const t = new LocalTracker(tmp());
    await publish(await plan([cand("C1", "s1")], t, "cam", "1.0"), t, "cam", new Set());
    const near = cand("C2", "s9", { fingerprint: { group: "fov:a", persistent: false, requirements: ["REQ-A-01"], topics: ["/a/depth", "/a/points"] } });
    const [p] = await plan([near], t, "cam", "1.0");
    expect(p.action).toBe("create");
    expect(p.possible_duplicate_of?.[0]).toMatchObject({ id: "LUMEN-1", similarity: 0.5 });
    expect(similarity(near.fingerprint, { ...near.fingerprint, group: "fov:b" })).toBe(0);
    const r = await publish([p], t, "cam", new Set(["C2"]));
    expect(r[0].action).toBe("skipped");
    expect(await t.list("cam")).toHaveLength(1);
  });
  it("opens a G4a gate only on enough approved cases (Wilson lower bound), never for Critical", () => {
    expect(wilsonLower(73, 73)).toBeGreaterThanOrEqual(0.95);
    expect(wilsonLower(72, 72)).toBeLessThan(0.95);
    const d = (n: number, decision: "approved" | "rejected" = "approved"): G4Decision[] => Array.from({ length: n }, (_, k) => ({ component: "cam", defect_class: "gap_max", action: "occurrence", severity: "Major", safety: false, decision, by: "h", run: `r${k}`, cluster: "C1", signature: "s" }));
    expect(gateStates(d(72)).find((g) => g.rule === "occurrence")?.open).toBe(false);
    const st = gateStates(d(73));
    expect(st.find((g) => g.rule === "occurrence")?.open).toBe(true);
    expect(gateStates([...d(73), ...d(5, "rejected")]).find((g) => g.rule === "occurrence")?.open).toBe(false);
    const item = { ...cand("C1", "s"), action: "occurrence" as const, reason: "" };
    expect(autoPublishable(item, st, "cam")).toBe(true);
    expect(autoPublishable({ ...item, severity: "Critical" }, st, "cam")).toBe(false);
    expect(autoPublishable({ ...item, action: "create" }, st, "cam")).toBe(false);
  });
});

describe("GitHub tracker adapter (fetch injected, no network)", () => {
  it("searches by signature label and creates with labels and metadata", async () => {
    const calls: Array<{ url: string; method?: string; body?: string; auth?: string }> = [];
    const fake = async (url: string, init?: any) => {
      calls.push({ url, method: init?.method, body: init?.body, auth: init?.headers?.Authorization });
      const ok = { ok: true, status: 200, text: async () => "" };
      if (init?.method === "POST") return { ...ok, status: 201, json: async () => ({ number: 7, title: "T", body: JSON.parse(init.body).body, state: "open", labels: JSON.parse(init.body).labels.map((name: string) => ({ name })), html_url: "u" }) };
      return { ...ok, json: async () => [] };
    };
    const gh = new GitHubTracker("acme/cam", "dummy-token", fake as any, "https://api.test");
    expect(await gh.search("0123456789abcdef0123", "cam")).toEqual([]);
    expect(decodeURIComponent(calls[0].url)).toContain("labels=st-sig:0123456789abcdef,st-component:cam");
    const i = await gh.create({ title: "T", body: "B", signature: "0123456789abcdef0123", component: "cam", severity: "Major", labels: ["stamptrace"], occurrence: cand("C1", "s").occurrence, fingerprint: cand("C1", "s").fingerprint });
    expect(i).toMatchObject({ id: "7", signature: "0123456789abcdef", component: "cam", severity: "Major" });
    expect(i.occurrences).toHaveLength(1);
    expect(calls[1].auth).toBe("Bearer dummy-token");
    expect(() => new GitHubTracker("not a repo")).toThrow();
  });
});

describe("requirement registry", () => {
  it("seeds from YAML, exports back unchanged, versions approved proposals and refuses stale ones", () => {
    const store = new Store(tmp());
    const reg = new Registry(store);
    expect(() => reg.seed("cam", YAML, "")).toThrow(/approver/);
    reg.seed("cam", YAML, "alice");
    expect(parseThresholds(exportYaml(reg.current("cam")!.payload as RequirementSet))).toEqual(parseThresholds(YAML));
    const r: RequirementDef = { id: "REQ-UP-07", title: "Empty clouds", kind: "empty_max", select: { role: "output" } as RequirementDef["select"], safety: false, verification: "v", rationale: "r", derived: { max_ratio: 0.02 }, strict: { max_ratio: 0.02 } };
    const p1 = reg.propose("cam", { add: [r] }, "agent:A2", "n");
    const p2 = reg.propose("cam", { remove: ["REQ-CON-01"] }, "bob", "n");
    expect(p1.payload.diff.added).toEqual(["REQ-UP-07"]);
    reg.approve(p1.id, "bob");
    expect(() => reg.approve(p2.id, "bob")).toThrow(/conflict/);
    expect(() => reg.propose("cam", { add: [r] }, "x", "n")).toThrow(/already exists/);
    expect(() => reg.propose("cam", { add: [{ ...r, id: "REQ-UP-08", derived: {} }] }, "x", "n")).toThrow();
    const d = diffSets(reg.get("cam", 1), reg.get("cam", 2));
    expect(d).toMatchObject({ added: ["REQ-UP-07"], removed: [], changed: [] });
    const p3 = reg.propose("cam", { modify: [{ ...r, derived: { max_ratio: 0.01 } }] }, "x", "tighten");
    expect(p3.payload.diff.changed[0].fields.derived).toEqual([{ max_ratio: 0.02 }, { max_ratio: 0.01 }]);
  });
});

describe("Phase 2 agents: acceptance checks", () => {
  it("bootstrap CI is deterministic and brackets the median", () => {
    const xs = Array.from({ length: 50 }, (_, k) => k / 100);
    const a = bootstrapCI(xs, (v) => [...v].sort((p, q) => p - q)[Math.floor(v.length / 2)]);
    expect(a).toEqual(bootstrapCI(xs, (v) => [...v].sort((p, q) => p - q)[Math.floor(v.length / 2)]));
    expect(a[0]).toBeLessThan(0.25);
    expect(a[1]).toBeGreaterThan(0.24);
  });
  it("A4 may not call agreement where the core's requirement fails, and every estimate has a CI", () => {
    const f = { fov: "cam_front", cloud: "/c/points", depth: "/c/depth", calibration_source: "camera_info+tf", calibration_note: "", pairs_available: 10, pairs_compared: 10, median_rel_error: 0.002, median_rel_error_ci95: [0.001, 0.003] as [number, number], p90_rel_error: 0.004, p90_rel_error_ci95: [0.003, 0.005] as [number, number], worst: [{ t: 13.7, median_rel_error: 0.085 }], requirement_verdict: "FAIL" };
    const i: A4Input = { fovs: [f], requirement: { id: "REQ-CON-01", verdict: "FAIL", params: { max_median_rel_error: 0.03 } } };
    const b = A4.baseline(i);
    expect(b.results[0].verdict).toBe("disagree");
    expect(A4.accept(b, i)).toEqual([]);
    expect(A4.accept({ ...b, results: [{ ...b.results[0], verdict: "agree" }] }, i).join()).toMatch(/contradicts/);
    expect(A4.accept({ ...b, estimates: [{ ...b.estimates[0], ci_low_ref: "/fovs/0/nope" }] }, i).join()).toMatch(/bad-pointer|not-a-value/);
    expect(A4.accept({ ...b, confidence_statement: "error is 0.2 %" }, i).join()).toMatch(/bare-number/);
  });
  it("A5 keeps safety requirements Safety-critical and refuses looser strict proposals", () => {
    const i: A5Input = { speed: { speed_mps: 1.3, method: "m", note: "" }, impact_table: [{ id: "IMP-1", requirement: "REQ-IN-01", param: "max_ms", profile: "strict", limit: 200, unit: "ms", seconds: 0.2, metres_walked: 0.26 }], requirements: [{ id: "REQ-IN-01", title: "t", kind: "gap_max", safety: true, derived: { max_ms: 300 }, strict: { max_ms: 200 } }] };
    const b = A5.baseline(i);
    expect(A5.accept(b, i)).toEqual([]);
    expect(A5.accept({ ...b, classes: [{ ...b.classes[0], class: "Important" }] }, i).join()).toMatch(/cannot be classed/);
    expect(A5.accept({ ...b, strict_proposals: [{ id: "REQ-IN-01", param: "max_ms", value: 250, justification_ref: "IMP-1", reason: "r" }] }, i).join()).toMatch(/looser/);
    expect(A5.accept({ ...b, strict_proposals: [{ id: "REQ-IN-01", param: "max_ms", value: 150, justification_ref: "IMP-9", reason: "r" }] }, i).join()).toMatch(/not an impact row/);
  });
  it("A8 needs two branches and links, asks high-impact assumptions, and never repeats an answered question", () => {
    const i: A8Input = { component: "cam", component_version: "1.0", candidates: [{ source: "triage C1", text: "Is half rate intended?", links: ["C1", "REQ-DROP-01"] }], assumptions: [{ id: "ASM-01", text: "depth accuracy", value: 0.02, unit: "ratio", impact: "high", links: ["REQ-CON-01"] }], answered: [] };
    const b = A8.baseline(i);
    expect(b.questions).toHaveLength(2);
    expect(A8.accept(b, i)).toEqual([]);
    expect(A8.accept({ questions: [{ ...b.questions[0], branches: [b.questions[0].branches[0]] }, b.questions[1]] }, i).join()).toMatch(/two branches/);
    expect(A8.accept({ questions: [b.questions[0]] }, i).join()).toMatch(/ASM-01 has no question/);
    const answered = { ...i, answered: [{ text: "Is half rate intended?", links: ["C1", "REQ-DROP-01"], answer: "yes" }] };
    expect(A8.baseline(answered).questions.map((q) => q.links[0])).toEqual(["ASM-01"]);
    expect(A8.accept(b, answered).join()).toMatch(/already answered/);
  });
});

describe("orchestrator with tracker, registry and answers", () => {
  it("publishes after G4 with a per-item rejection, records G4a evidence, and does not re-ask an answered question", async () => {
    const store = new Store(tmp());
    new Registry(store).seed("cam", YAML, "alice");
    const llm = new BaselineClient(ALL_BASELINES);
    const cfg = { recording: REC, thresholds: join(ROOT, "config/thresholds.yaml"), auto_approve: true, fault_library: LIB, component: "cam", component_version: "1.0", tracker: "local" };
    const run = newRun(cfg, llm);
    await advance(store, run, llm);
    expect(run.log.join()).toMatch(/registry cam v1/);
    expect(run.gates.G4?.status).toBe("pending");
    expect(store.list("lumen.notification/v1")).toHaveLength(1);
    approve(store, run.id, { gate: "G4", decision: "approved", by: "bob", reject_items: ["C3"] });
    const done = await advance(store, store.loadRun<Run>(run.id), llm);
    expect(done.status).toBe("done");
    expect(done.published?.filter((p) => p.action === "create")).toHaveLength(8);
    expect(done.published?.find((p) => p.cluster === "C3")?.action).toBe("skipped");
    const dec = store.list("lumen.g4-decision/v1").map((e) => e.payload as G4Decision);
    expect(dec).toHaveLength(9);
    expect(dec.filter((d) => d.decision === "rejected").map((d) => d.cluster)).toEqual(["C3"]);
    const pkg = store.get(done.package_id!).payload as any;
    const q = pkg.questions.questions.find((x: any) => x.links.includes("C1"));
    answer(store, run.id, q.id, "yes, intended", "dev");
    const again = newRun(cfg, llm);
    await advance(store, again, llm);
    const pkg2 = store.get(again.package_id!).payload as any;
    expect(pkg2.questions.questions.some((x: any) => x.text === q.text)).toBe(false);
    expect(pkg2.plan.filter((p: any) => p.action === "occurrence")).toHaveLength(8);
    expect(pkg2.plan.find((p: any) => p.cluster === "C3").reason).toMatch(/rejected at G4 by bob/);
  }, 180_000);
});
