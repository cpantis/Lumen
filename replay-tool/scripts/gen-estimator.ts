/**
 * Synthetic recording of a second, non-perception component: a state estimator.
 * Inputs: /imu/data (sensor_msgs/Imu, 100 Hz) and /gnss/fix (sensor_msgs/NavSatFix, 5 Hz).
 * Output: /estimator/odometry (nav_msgs/Odometry, 50 Hz), stamped with the IMU sample it
 * was computed from (every second one) and logged 12 ms after it.
 *
 * Injected defects (--faults E1,E3|all|none, default all):
 *   E1 latency spike: output logged 180 ms late for 0.5 s at t = 6 s
 *   E2 output gap: no output for 0.6 s at t = 10 s
 *   E3 NaN pose: 5 outputs with NaN position at t = 13 s
 *   E4 frozen output: 1 s of outputs repeating the same pose and stamp at t = 16 s
 *   E5 half rate: every second output dropped for 2 s at t = 20 s
 *   E6 stamp regression: one output stamped 50 ms in the past at t = 24.5 s
 *
 *   npx tsx scripts/gen-estimator.ts out.mcap [--seconds 30] [--faults all]
 */
import { McapWriter, TempBuffer } from "@mcap/core";
import { parse } from "@foxglove/rosmsg";
import { MessageWriter } from "@foxglove/rosmsg2-serialization";
import { writeFileSync } from "node:fs";
import { SCHEMAS } from "./schemas";

export const ESTIMATOR_FAULTS = ["E1", "E2", "E3", "E4", "E5", "E6"] as const;
export const ESTIMATOR_WINDOWS: Record<string, [number, number]> = { E1: [6, 6.5], E2: [10, 10.6], E3: [13, 13.1], E4: [16, 17], E5: [20, 22], E6: [24.5, 24.52] };
const T0 = 1_760_000_000;
const LAT = 0.012;

export async function genEstimator(seconds = 30, faults: readonly string[] = ESTIMATOR_FAULTS): Promise<Uint8Array> {
  const on = (f: string) => faults.includes(f);
  const inW = (f: string, s: number) => on(f) && s >= ESTIMATOR_WINDOWS[f][0] && s < ESTIMATOR_WINDOWS[f][1];
  const stampOf = (s: number) => ({ sec: T0 + Math.floor(s), nanosec: Math.round((s - Math.floor(s)) * 1e9) });
  const msgs: Array<{ topic: string; type: string; log: number; msg: unknown }> = [];
  const z9 = new Array(9).fill(0);
  const z36 = new Array(36).fill(0);
  let frozen: { s: number; x: number } | null = null;
  for (let k = 0; k < seconds * 100; k++) {
    const s = k / 100;
    msgs.push({ topic: "/imu/data", type: "sensor_msgs/msg/Imu", log: s + 0.0008, msg: { header: { stamp: stampOf(s), frame_id: "imu_link" }, orientation: { x: 0, y: 0, z: 0, w: 1 }, orientation_covariance: [-1, 0, 0, 0, 0, 0, 0, 0, 0], angular_velocity: { x: 0, y: 0, z: 0.01 * Math.sin(s) }, angular_velocity_covariance: z9, linear_acceleration: { x: 0.2 * Math.cos(s), y: 0, z: 9.81 }, linear_acceleration_covariance: z9 } });
    if (k % 20 === 0) msgs.push({ topic: "/gnss/fix", type: "sensor_msgs/msg/NavSatFix", log: s + 0.03, msg: { header: { stamp: stampOf(s), frame_id: "gnss" }, status: { status: 0, service: 1 }, latitude: 46.77 + s * 1e-6, longitude: 23.59, altitude: 360, position_covariance: z9, position_covariance_type: 2 } });
    if (k % 2) continue;
    if (inW("E2", s)) continue;
    if (inW("E5", s) && k % 4 === 2) continue;
    let st = s;
    let x = 1.3 * s;
    if (inW("E4", s)) {
      frozen ??= { s, x };
      st = frozen.s;
      x = frozen.x;
    }
    if (on("E6") && k === Math.round(ESTIMATOR_WINDOWS.E6[0] * 100)) st = s - 0.05;
    const nan = inW("E3", s);
    const log = s + LAT + (inW("E1", s) ? 0.18 : 0) + ((k * 7919) % 13) * 1e-4;
    msgs.push({ topic: "/estimator/odometry", type: "nav_msgs/msg/Odometry", log, msg: { header: { stamp: stampOf(st), frame_id: "odom" }, child_frame_id: "base_link", pose: { pose: { position: { x: nan ? NaN : x, y: nan ? NaN : 0, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } }, covariance: z36 }, twist: { twist: { linear: { x: 1.3, y: 0, z: 0 }, angular: { x: 0, y: 0, z: 0 } }, covariance: z36 } } });
  }
  msgs.sort((a, b) => a.log - b.log);
  const buf = new TempBuffer();
  const w = new McapWriter({ writable: buf, useChunks: true, chunkSize: 256 * 1024, compressChunk: undefined });
  await w.start({ profile: "ros2", library: "StampTrace estimator generator" });
  const chan = new Map<string, number>();
  const writers = new Map<string, MessageWriter>();
  for (const m of msgs) {
    if (chan.has(m.topic)) continue;
    const schemaId = await w.registerSchema({ name: m.type, encoding: "ros2msg", data: new TextEncoder().encode(SCHEMAS[m.type]) });
    writers.set(m.type, new MessageWriter(parse(SCHEMAS[m.type], { ros2: true })));
    chan.set(m.topic, await w.registerChannel({ topic: m.topic, messageEncoding: "cdr", schemaId, metadata: new Map() }));
  }
  let seq = 0;
  for (const m of msgs) {
    const log = BigInt(T0) * 1_000_000_000n + BigInt(Math.round(m.log * 1e9));
    await w.addMessage({ channelId: chan.get(m.topic)!, sequence: seq++, logTime: log, publishTime: log, data: writers.get(m.type)!.writeMessage(m.msg) });
  }
  await w.end();
  return buf.get();
}

if (process.argv[1]?.endsWith("gen-estimator.ts")) {
  const args = process.argv.slice(2);
  const opt = (f: string) => (args.indexOf(f) >= 0 ? args[args.indexOf(f) + 1] : undefined);
  const file = args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--")) ?? "estimator.mcap";
  const f = opt("--faults") ?? "all";
  const faults = f === "all" ? ESTIMATOR_FAULTS : f === "none" ? [] : f.split(",");
  writeFileSync(file, await genEstimator(Number(opt("--seconds") ?? 30), faults));
  console.log(`wrote ${file} (faults: ${faults.join(",") || "none"})`);
}
