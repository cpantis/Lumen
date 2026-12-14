/**
 * Streaming path of the 2.3 consistency check (CLI, Web Worker): kept apart from
 * consistency.ts so the app's main thread, which uses the random-access path, does not load
 * the MCAP reader.
 */
import { iterateAll, type OpenedRecording } from "./analyze";
import { makeDecoder, type ChannelInfo } from "./decode";
import { autoCalibration, fovTopics, pairConsistency, stampPairs, type ConsistencySample, type FovConsistency, type FovTopics, type MessageGetter, type RoleAccess } from "./consistency";
import type { Calibration } from "./projection";
import type { Analysis } from "./types";

/**
 * Node / headless path: reads the recording in one forward pass per need instead of random
 * access. Small topics (TF, CameraInfo) are collected first for the calibration; then the
 * clouds and depth images of every FOV are streamed together and each stamp pair is checked
 * as soon as both halves have arrived, so memory stays bounded by the unmatched backlog.
 * Indices are per-channel arrival order, the same as `analyzeRecording`'s.
 */
export async function computeConsistencyStreaming(rec: OpenedRecording, a: Analysis, r: RoleAccess): Promise<FovConsistency[]> {
  const chanOf = new Map<string, ChannelInfo>();
  for (const c of rec.channels.values()) if (!chanOf.has(c.topic)) chanOf.set(c.topic, c);
  const decoders = new Map<number, (d: Uint8Array) => unknown>();
  const decoderFor = (id: number) => {
    let d = decoders.get(id);
    if (!d) {
      const ch = rec.channels.get(id)!;
      d = makeDecoder(ch, rec.schemas.get(ch.schemaId));
      decoders.set(id, d);
    }
    return d;
  };
  const fovs = [...new Set(a.topics.map((t) => r.fov(t)).filter((f): f is string => !!f))].sort();
  const plans = fovs.map((fov) => fovTopics(a, fov, r)).filter((ft) => ft.cloud && ft.depth);
  if (!plans.length) return [];

  // 1. calibration inputs: first message of CameraInfo, TF as tfEdges() reads it
  const small = new Map<string, unknown[]>();
  const smallTopics = [...new Set([...a.topics.filter((t) => t.type === "tf2_msgs/TFMessage").map((t) => t.topic), ...plans.flatMap((p) => (p.cameraInfo ? [p.cameraInfo.topic] : []))])].filter((t) => chanOf.has(t));
  const limit = (topic: string) => (topic.includes("static") ? Infinity : /camera_info/i.test(topic) || a.topics.find((t) => t.topic === topic)?.type === "sensor_msgs/CameraInfo" ? 1 : 50);
  if (smallTopics.length) {
    for await (const m of iterateAll(rec, smallTopics)) {
      const topic = rec.channels.get(m.channelId)?.topic;
      if (!topic) continue;
      const arr = small.get(topic) ?? [];
      if (arr.length < limit(topic))
        try {
          arr.push(decoderFor(m.channelId)(m.data));
        } catch {
          /* undecodable TF / CameraInfo: the calibration falls back to its assumptions */
        }
      small.set(topic, arr);
    }
  }
  const smallGet: MessageGetter = async (topic, index) => small.get(topic)?.[index];
  const cals = new Map<string, Calibration>();
  for (const p of plans) cals.set(p.fov, await autoCalibration(a, p, smallGet));

  // 2. one pass over all clouds and depth images
  const want = new Map<string, { plan: FovTopics; side: "cloud" | "depth"; pair: Map<number, number> }>();
  const samples = new Map<string, ConsistencySample[]>();
  for (const p of plans) {
    const ps = stampPairs(p);
    want.set(p.cloud!.topic, { plan: p, side: "cloud", pair: new Map(ps.map(([c, d]) => [c, d])) });
    want.set(p.depth!.topic, { plan: p, side: "depth", pair: new Map(ps.map(([c, d]) => [d, c])) });
    samples.set(p.fov, []);
  }
  const counter = new Map<number, number>();
  const pendingCloud = new Map<string, Map<number, unknown>>();
  const pendingDepth = new Map<string, Map<number, unknown>>();
  for await (const m of iterateAll(rec, [...want.keys()])) {
    const topic = rec.channels.get(m.channelId)?.topic;
    const w = topic ? want.get(topic) : undefined;
    const idx = counter.get(m.channelId) ?? 0;
    counter.set(m.channelId, idx + 1);
    if (!w || !w.pair.has(idx)) continue;
    let msg: unknown;
    try {
      msg = decoderFor(m.channelId)(m.data);
    } catch {
      continue; // undecodable message: no pair (REQ-CONT-02 reports it)
    }
    const fov = w.plan.fov;
    const mine = (w.side === "cloud" ? pendingCloud : pendingDepth);
    const other = (w.side === "cloud" ? pendingDepth : pendingCloud);
    if (!mine.has(fov)) mine.set(fov, new Map());
    if (!other.has(fov)) other.set(fov, new Map());
    const partner = w.pair.get(idx)!;
    const otherMsg = other.get(fov)!.get(partner);
    if (otherMsg === undefined) {
      mine.get(fov)!.set(idx, msg);
      continue;
    }
    other.get(fov)!.delete(partner);
    const [ci, di, cm, dm] = w.side === "cloud" ? [idx, partner, msg, otherMsg] : [partner, idx, otherMsg, msg];
    let res;
    try {
      res = pairConsistency(cm, dm, cals.get(fov)!);
    } catch {
      continue; // malformed cloud / image: no sample (the content checks report it)
    }
    const c = w.plan.cloud!;
    samples.get(fov)!.push({ t: c.log[ci], stamp: c.stamp[ci], cloudIndex: ci, depthIndex: di, medianRelError: res.medianRelError, p90RelError: res.p90RelError, inImageRatio: res.inImageRatio, compared: res.compared });
  }
  return plans.map((p) => {
    const s = samples.get(p.fov)!.sort((x, y) => x.cloudIndex - y.cloudIndex);
    return { fov: p.fov, cloud: p.cloud!.topic, depth: p.depth!.topic, calibration: cals.get(p.fov)!, samples: s, pairsAvailable: stampPairs(p).length };
  });
}
