import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { analyzeRecording } from "../../src/core/analyze";
import { clusterViolations } from "../../src/core/cluster";
import { autoRoles, evaluate, parseThresholds } from "../../src/core/requirements";
import { BufferReadable } from "../../src/core/readable";
import { A7 } from "../../src/platform/agents";
import { ALL_BASELINES } from "../../src/platform/all-agents";
import { buildDashboard } from "../../src/platform/dashboard";
import { applyRetention, deleteRecording, ingest, listRecordings, pending, readAudit, recordingPath } from "../../src/platform/ingest";
import { BaselineClient } from "../../src/platform/llm";
import { advance, approve, newRun, type Run } from "../../src/platform/orchestrator";
import { publish, type PlanItem } from "../../src/platform/reconcile";
import { Store } from "../../src/platform/store";
import { LocalTracker, withDirLock } from "../../src/platform/tracker";
import { genEstimator, ESTIMATOR_FAULTS, ESTIMATOR_WINDOWS } from "../../scripts/gen-estimator";

const ROOT = resolve(__dirname, "../..");
const EST_YAML = join(ROOT, "config/components/estimator.yaml");
const tmp = () => mkdtempSync(join(tmpdir(), "st-p3-"));
let dir: string;
let ALL: string;
let SOME: string;
let CLEAN: string;

beforeAll(async () => {
  dir = tmp();
  ALL = join(dir, "est-all.mcap");
  SOME = join(dir, "est-e1e3.mcap");
  CLEAN = join(dir, "est-clean.mcap");
  writeFileSync(ALL, await genEstimator(30, ESTIMATOR_FAULTS));
  writeFileSync(SOME, await genEstimator(30, ["E1", "E3"]));
  writeFileSync(CLEAN, await genEstimator(30, []));
}, 60_000);

const llm = () => new BaselineClient(ALL_BASELINES);
const cfg = (rec: string, extra: Record<string, unknown> = {}) => ({ recording: rec, thresholds: EST_YAML, auto_approve: true, component: "estimator", component_version: "2.0", tracker: "local", ...extra });

describe("second component: state estimator (no camera, no point cloud)", () => {
  it("one cluster per injected defect; a 2 s fault seen through a 1 s window stays windowed", async () => {
    const b = new Uint8Array(readFileSync(ALL));
    const { analysis: a } = await analyzeRecording([{ name: "est.mcap", size: b.length, readable: new BufferReadable(b), readSlice: async (s, e) => b.slice(s, e) }]);
    expect(a.topics.find((t) => t.topic === "/estimator/odometry")?.autoRole).toBe("output");
    const cfgT = parseThresholds(readFileSync(EST_YAML, "utf8"));
    const results = evaluate(a, cfgT, "derived");
    const clusters = clusterViolations(a, results, autoRoles);
    expect(clusters).toHaveLength(6);
    for (const f of ESTIMATOR_FAULTS) {
      const [s, e] = ESTIMATOR_WINDOWS[f];
      expect(clusters.filter((c) => c.end_s >= s - 0.05 && c.start_s <= e + 0.05), f).toHaveLength(1);
    }
    expect(clusters.every((c) => !c.persistent)).toBe(true);
  });

  it("runs end to end with the same agents; no question about a requirement it does not have", async () => {
    const store = new Store(tmp());
    const run = newRun(cfg(ALL), llm());
    await advance(store, run, llm());
    if (run.gates.G4?.status === "pending") {
      approve(store, run.id, { gate: "G4", decision: "approved", by: "reviewer" });
      await advance(store, store.loadRun<Run>(run.id), llm());
    }
    const r = store.loadRun<Run>(run.id);
    expect(r.status).toBe("done");
    expect(r.published?.filter((p) => p.action === "create")).toHaveLength(6);
    const pkg = store.get<any>(r.package_id!).payload;
    expect(pkg.questions.questions.flatMap((q: any) => q.links)).not.toContain("REQ-CON-01");
    expect(pkg.verdicts.find((v: any) => v.id === "REQ-EST-IN-01").verdict).toBe("PASS");
    expect(r.config.recording_sha256).toMatch(/^[0-9a-f]{64}$/);
  }, 120_000);
});

describe("A7: a quoted limit belongs to the requirement named next to it", () => {
  const draft = {
    requirements: [
      { id: "REQ-B-01", title: "drops" },
      { id: "REQ-A-01", title: "rate" },
    ],
    topics: ["/x"],
    group: "/x",
    safety: false,
    window: { start_s: 1, end_s: 2, persistent: false },
    evidence: [
      { requirement: "REQ-A-01", topic: "/x", measured: 25, limit: 40, unit: "Hz", message: "rate" },
      { requirement: "REQ-B-01", topic: "/x", measured: 3, limit: 2, unit: "frames", message: "run" },
    ],
  };
  it("the baseline pairs them; a mismatched pair is rejected", () => {
    const i = { draft, triage: { category: "component" } } as any;
    const o = A7.baseline(i);
    expect(o.expected).toContain("evidence/1/limit");
    expect(A7.accept(o, i)).toEqual([]);
    const bad = { ...o, expected: o.expected.replace("evidence/1/limit", "evidence/0/limit").replace("evidence/1/unit", "evidence/0/unit") };
    expect(A7.accept(bad, i).join()).toMatch(/quotes evidence of REQ-A-01 next to REQ-B-01/);
  });
});

describe("ingestion, retention, deletion cascade, audit", () => {
  it("stores by content once, queues it, deletes on retention and on request, and logs every step", async () => {
    const store = new Store(tmp());
    await expect(ingest(store, ALL, { component: "", component_version: "1", by: "ci" })).rejects.toThrow(/component/);
    const t0 = new Date("2026-01-01T00:00:00Z");
    const a = await ingest(store, ALL, { component: "estimator", component_version: "2.0", by: "ci", source: "ci", retention_days: 10, now: t0 });
    const again = await ingest(store, ALL, { component: "estimator", component_version: "2.0", by: "ci" });
    expect(again.duplicate).toBe(true);
    const b = await ingest(store, SOME, { component: "estimator", component_version: "2.0", by: "ci", retention_days: 100, now: t0 });
    expect(pending(store).map((m) => m.sha256).sort()).toEqual([a.meta.sha256, b.meta.sha256].sort());
    const run = newRun(cfg(recordingPath(store, a.meta.sha256), { recording_sha256: a.meta.sha256, started_by: "batch" }), llm());
    await advance(store, run, llm());
    expect(pending(store).map((m) => m.sha256)).toEqual([b.meta.sha256]);
    expect(applyRetention(store, "job", new Date("2026-01-05T00:00:00Z"))).toEqual([]);
    expect(applyRetention(store, "job", new Date("2026-01-20T00:00:00Z"))).toEqual([a.meta.sha256]);
    expect(existsSync(recordingPath(store, a.meta.sha256))).toBe(false);
    expect(store.list("lumen.issue-package/v1").length).toBeGreaterThan(0); // derived artefacts stay after retention
    const c = deleteRecording(store, a.meta.sha256, "dpo", "data-subject request");
    expect(c).toMatchObject({ raw: false, runs: 1 });
    expect(c.artefacts).toBeGreaterThan(0);
    expect(store.list("lumen.issue-package/v1").filter((e) => e.context.recording_sha256 === a.meta.sha256)).toHaveLength(0);
    expect(store.loadRun<Run>(run.id).config.recording).toMatch(/^\(deleted/);
    const log = readAudit(store);
    expect(log.map((e) => e.action)).toEqual(expect.arrayContaining(["ingest", "read-recording", "retention-delete", "delete-recording"]));
    expect(log.filter((e) => e.target === a.meta.sha256).map((e) => e.user)).toEqual(["ci", "batch", "job", "dpo"]);
    expect(listRecordings(store).find((m) => m.sha256 === a.meta.sha256)?.deleted?.by).toBe("dpo");
    expect(() => deleteRecording(store, b.meta.sha256, "dpo", "")).toThrow(/reason/);
  }, 120_000);
});

describe("store schema index", () => {
  it("list(schema) matches a full scan, and an index is rebuilt for a store made before it", () => {
    const root = tmp();
    const s = new Store(root);
    for (let k = 0; k < 5; k++) s.put({ schema: k % 2 ? "lumen.a/v1" : "lumen.b/v1", origin: "derived", produced_by: { kind: "tool", name: "t", version: "1" }, inputs: [], context: { code_commit: "" }, payload: { k } });
    const scan = (schema: string) => s.list().filter((e) => e.schema === schema).map((e) => e.id).sort();
    expect(s.list("lumen.a/v1").map((e) => e.id).sort()).toEqual(scan("lumen.a/v1"));
    expect(s.list("lumen.none/v1")).toEqual([]);
    expect(s.list("lumen.b/v1")[0].context.code_commit).not.toBe("");
    rmSync(join(root, "index"), { recursive: true });
    const s2 = new Store(root);
    expect(s2.list("lumen.b/v1").map((e) => e.id).sort()).toEqual(scan("lumen.b/v1"));
  });
});

describe("parallel publishing", () => {
  const item = (cluster: string, run: string): PlanItem => ({
    cluster,
    signature: "sig-same",
    defect_class: "gap_max",
    severity: "Major",
    safety: false,
    title: "t",
    body: "b",
    fingerprint: { group: "g", persistent: false, requirements: ["R"], topics: ["/t"] },
    occurrence: { recording_sha256: "s", recording: "r", run, component_version: "1", window: { start_s: 1, end_s: 2, persistent: false }, at: "" },
    action: "create",
    reason: "",
  });
  it("ten runs planning the same new issue at once open it once (lock + re-check)", async () => {
    const d = tmp();
    const res = await Promise.all(Array.from({ length: 10 }, (_, k) => publish([item("C1", `run-${k}`)], new LocalTracker(d), "c", new Set())));
    const t = new LocalTracker(d);
    const all = await t.list("c");
    expect(all).toHaveLength(1);
    expect(all[0].occurrences).toHaveLength(10);
    expect(res.flat().filter((r) => r.action === "create")).toHaveLength(1);
  });
  it("the directory lock is exclusive and takes over a stale lock", async () => {
    const d = tmp();
    let inside = 0;
    let max = 0;
    await Promise.all(Array.from({ length: 8 }, () => withDirLock(join(d, ".lock"), async () => {
      inside++;
      max = Math.max(max, inside);
      await new Promise((r) => setTimeout(r, 5));
      inside--;
    })));
    expect(max).toBe(1);
    const { mkdirSync, utimesSync } = await import("node:fs");
    mkdirSync(join(d, ".stale"));
    utimesSync(join(d, ".stale"), new Date(0), new Date(0));
    expect(await withDirLock(join(d, ".stale"), async () => "taken", 1000, 10)).toBe("taken");
  });
  it("a G4 approval stays valid when a parallel run opened one of its issues meanwhile", async () => {
    const store = new Store(tmp());
    const c = cfg(SOME, { auto_approve: false });
    const r1 = newRun(c, llm());
    // walk r1 to G4 with named approvals
    await advance(store, r1, llm());
    for (const g of ["G1", "G2", "G3"] as const) {
      const cur = store.loadRun<Run>(r1.id);
      if (cur.gates[g]?.status === "pending") {
        approve(store, r1.id, { gate: g, decision: "approved", by: "alice" });
        await advance(store, store.loadRun<Run>(r1.id), llm());
      }
    }
    expect(store.loadRun<Run>(r1.id).gates.G4?.status).toBe("pending");
    approve(store, r1.id, { gate: "G4", decision: "approved", by: "alice" });
    // meanwhile another run of the same defects publishes first
    const r2 = newRun({ ...c, recording: ALL, auto_approve: true }, llm());
    await advance(store, r2, llm());
    if (r2.gates.G4?.status === "pending") {
      approve(store, r2.id, { gate: "G4", decision: "approved", by: "bob" });
      await advance(store, store.loadRun<Run>(r2.id), llm());
    }
    const done = await advance(store, store.loadRun<Run>(r1.id), llm());
    expect(Object.entries(done.gates).filter(([, g]) => g!.status === "pending").map(([k, g]) => `${k}: ${g!.what}`)).toEqual([]);
    expect(done.status).toBe("done");
    expect(done.published?.every((p) => p.action === "occurrence")).toBe(true);
  }, 180_000);
});

describe("version dashboard", () => {
  it("verdicts per version, and new issues counted in the oldest version whatever the order", async () => {
    const store = new Store(tmp());
    const go = async (rec: string, v: string) => {
      const r = newRun(cfg(rec, { component_version: v }), llm());
      await advance(store, r, llm());
      if (r.gates.G4?.status === "pending") {
        approve(store, r.id, { gate: "G4", decision: "approved", by: "rev" });
        await advance(store, store.loadRun<Run>(r.id), llm());
      }
    };
    await go(SOME, "2.10"); // newer version processed first
    await go(ALL, "2.9");
    await go(CLEAN, "2.10");
    const d = await buildDashboard(store, "estimator", new LocalTracker(join(store.root, "tracker")));
    expect(d.versions).toEqual(["2.9", "2.10"]);
    expect(d.runs_per_version).toEqual({ "2.9": 1, "2.10": 2 });
    expect(d.issues_per_version["2.9"].new).toBe(6);
    expect(d.issues_per_version["2.10"]).toMatchObject({ new: 0, occurrences: 2 });
    const nan = d.requirements.find((r) => r.id === "REQ-EST-CONT-01")!;
    expect(nan.cells["2.10"]).toMatchObject({ runs: 2, pass: 1, fail: 1 });
  }, 180_000);
});
