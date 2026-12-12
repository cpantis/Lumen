/**
 * Review track B (docs/review/REVIEW.md) regression tests.
 *  RV-B-02  a declared output channel without messages: the analysis says so, and a CLI gate
 *           does not pass a safety-critical requirement that selected no topic.
 *  RV-B-03  an output with a single message: rate_min reports a finite measured value.
 *  Single-fault detection: every injectable fault alone gives exactly one violation cluster
 *  in its window (derived profile; the estimator also in strict), the clean recording none.
 */
import { McapWriter, TempBuffer } from "@mcap/core";
import { parse } from "@foxglove/rosmsg";
import { MessageWriter } from "@foxglove/rosmsg2-serialization";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { analyzeRecording } from "../../src/core/analyze";
import { clusterViolations } from "../../src/core/cluster";
import { computeConsistencyStreaming } from "../../src/core/consistency-stream";
import { BufferReadable } from "../../src/core/readable";
import { autoRoles, evaluate, parseThresholds } from "../../src/core/requirements";
import { SCHEMAS } from "../../scripts/schemas";
import { genEstimator } from "../../scripts/gen-estimator";
import { nodeSource } from "../../scripts/node-source";

const T0 = 1_760_000_000;
const EST = parseThresholds(readFileSync("config/components/estimator.yaml", "utf8"));
type M = { topic: string; type: string; log: number; msg: unknown };
const z9 = new Array(9).fill(0), z36 = new Array(36).fill(0);
const st = (s: number) => ({ sec: T0 + Math.floor(s), nanosec: Math.round((s - Math.floor(s)) * 1e9) });
const imu = (s: number): M => ({ topic: "/imu/data", type: "sensor_msgs/msg/Imu", log: s + 0.0008, msg: { header: { stamp: st(s), frame_id: "imu" }, orientation: { x: 0, y: 0, z: 0, w: 1 }, orientation_covariance: z9, angular_velocity: { x: 0, y: 0, z: 0 }, angular_velocity_covariance: z9, linear_acceleration: { x: 0, y: 0, z: 9.81 }, linear_acceleration_covariance: z9 } });
const odo = (s: number): M => ({ topic: "/estimator/odometry", type: "nav_msgs/msg/Odometry", log: s + 0.012, msg: { header: { stamp: st(s), frame_id: "odom" }, child_frame_id: "base", pose: { pose: { position: { x: 1.3 * s, y: 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } }, covariance: z36 }, twist: { twist: { linear: { x: 1.3, y: 0, z: 0 }, angular: { x: 0, y: 0, z: 0 } }, covariance: z36 } } });
const imus = (sec: number) => Array.from({ length: Math.round(sec * 100) }, (_, k) => imu(k / 100));

async function mcap(msgs: M[], silent: Array<[string, string]> = []): Promise<Uint8Array> {
  msgs.sort((a, b) => a.log - b.log);
  const buf = new TempBuffer();
  const w = new McapWriter({ writable: buf, useChunks: true });
  await w.start({ profile: "ros2", library: "review-core test" });
  const chan = new Map<string, number>(), wr = new Map<string, MessageWriter>();
  for (const [topic, type] of [...msgs.map((m) => [m.topic, m.type] as [string, string]), ...silent]) {
    if (chan.has(topic)) continue;
    const sid = await w.registerSchema({ name: type, encoding: "ros2msg", data: new TextEncoder().encode(SCHEMAS[type]) });
    wr.set(type, new MessageWriter(parse(SCHEMAS[type], { ros2: true })));
    chan.set(topic, await w.registerChannel({ topic, messageEncoding: "cdr", schemaId: sid, metadata: new Map() }));
  }
  let q = 0;
  for (const m of msgs) {
    const l = BigInt(T0) * 1_000_000_000n + BigInt(Math.round(m.log * 1e9));
    await w.addMessage({ channelId: chan.get(m.topic)!, sequence: q++, logTime: l, publishTime: l, data: wr.get(m.type)!.writeMessage(m.msg) });
  }
  await w.end();
  return buf.get();
}
const analyse = async (b: Uint8Array) => (await analyzeRecording({ name: "t.mcap", size: b.length, readable: new BufferReadable(b), readSlice: async (s, e) => b.slice(s, e) }, { hash: false })).analysis;

describe("RV-B-02 a silent output channel is never a silent PASS", () => {
  it("names the channel in the analysis warnings and leaves the safety requirements unverified", async () => {
    const a = await analyse(await mcap(imus(3), [["/estimator/odometry", "nav_msgs/msg/Odometry"]]));
    expect(a.warnings.join(" ")).toMatch(/without any message.*\/estimator\/odometry/);
    const out = evaluate(a, EST, "derived").find((r) => r.id === "REQ-EST-OUT-01")!;
    expect(out).toMatchObject({ verdict: "N/A", safety: true });
    expect(out.perTopic).toHaveLength(0);
  });
  it("fails every CLI gate except none, naming the unverified requirements", async () => {
    const dir = mkdtempSync(join(tmpdir(), "rvb-"));
    writeFileSync(join(dir, "silent.mcap"), await mcap(imus(3), [["/estimator/odometry", "nav_msgs/msg/Odometry"]]));
    const cli = (gate: string) => spawnSync("npx", ["tsx", "scripts/metrics-cli.ts", join(dir, "silent.mcap"), "--thresholds", "config/components/estimator.yaml", "--out", join(dir, "out"), "--no-consistency", "--gate", gate], { encoding: "utf8" });
    for (const gate of ["derived", "derived-safety", "strict-safety"]) {
      const r = cli(gate);
      expect({ gate, status: r.status }).toEqual({ gate, status: 1 });
      expect(r.stdout).toMatch(/unverified safety requirement\(s\), no topic selected: .*REQ-EST-OUT-01/);
    }
    expect(cli("none").status).toBe(0);
  }, 120_000);
});

describe("RV-B-03 rate evidence is a number", () => {
  it("one output message in 3 s: FAIL with a finite measured rate", async () => {
    const a = await analyse(await mcap([...imus(3), odo(1)]));
    const r = evaluate(a, EST, "derived").find((x) => x.id === "REQ-EST-OUT-01")!;
    expect(r.verdict).toBe("FAIL");
    expect(Number.isFinite(r.perTopic[0].measured)).toBe(true);
    expect(r.perTopic[0].measured).toBeCloseTo(1 / (a.durationNs / 1e9), 6);
  });
});

describe("single-fault detection: one cluster per fault, in its window", () => {
  const syn = JSON.parse(readFileSync("eval/golden/synthetic-base/expected.json", "utf8")) as { faults: Array<{ id: string; window_s: [number, number] | null; derived: string[] }> };
  const est = JSON.parse(readFileSync("eval/golden/gs-i/expected.json", "utf8")) as { faults: Array<{ id: string; window_s: [number, number] }> };
  const CAM = parseThresholds(readFileSync("config/thresholds.yaml", "utf8"));
  const dir = mkdtempSync(join(tmpdir(), "rvb-f-"));
  const within = (c: { start_s: number; end_s: number }, w: [number, number] | null) => !w || (c.end_s >= w[0] - 0.05 && c.start_s <= w[1] + 0.05);

  it("camera component (derived): clean → 0 clusters; each fault → 1 cluster in its window, none for strict-only F7", async () => {
    for (const f of [{ id: "none", window_s: null, derived: [] as string[] }, ...syn.faults]) {
      const file = join(dir, `syn-${f.id}.mcap`);
      execFileSync("npx", ["tsx", "scripts/gen-synthetic.ts", file, "--seconds", "20", "--faults", f.id], { stdio: "ignore" });
      const r = await analyzeRecording(nodeSource(file));
      const a = r.analysis;
      a.consistency = await computeConsistencyStreaming(r.opened, a, autoRoles);
      const cl = clusterViolations(a, evaluate(a, CAM, "derived"), autoRoles);
      const want = f.derived.length ? 1 : 0;
      expect({ fault: f.id, clusters: cl.length }).toEqual({ fault: f.id, clusters: want });
      for (const c of cl) expect({ fault: f.id, inWindow: within(c, f.window_s) }).toEqual({ fault: f.id, inWindow: true });
    }
  }, 300_000);

  it("estimator (derived and strict): clean → 0 clusters; each fault → 1 cluster in its window", async () => {
    for (const f of [{ id: "none", window_s: null as [number, number] | null }, ...est.faults]) {
      const a = await analyse(await genEstimator(30, f.id === "none" ? [] : [f.id]));
      for (const p of ["derived", "strict"] as const) {
        const cl = clusterViolations(a, evaluate(a, EST, p), autoRoles);
        expect({ fault: f.id, p, clusters: cl.length }).toEqual({ fault: f.id, p, clusters: f.id === "none" ? 0 : 1 });
        for (const c of cl) expect({ fault: f.id, p, inWindow: within(c, f.window_s) }).toEqual({ fault: f.id, p, inWindow: true });
      }
    }
  }, 120_000);
});
