/**
 * Sub-challenge 2.3 in the core: do the outputs of one FOV agree with each other?
 *
 * The check compares a FOV's point cloud with its depth image **of the same stamp**: every
 * 3D point is projected with the calibration into the depth image, and the relative depth
 * error |Z_cloud − Z_depth| / Z_depth is summarised per frame (median, p90, share of points
 * landing in the image). The calibration comes from CameraInfo + TF when present, from a
 * documented assumption otherwise, and can be estimated (Nelder–Mead) with a confidence
 * per parameter (sensitivity of the cost to ±δ).
 *
 * Message access is abstract (`MessageGetter`), so the browser (Web Worker) and Node
 * (CLI, agents' tools) run exactly this code. Roles and FOVs are passed in, so user
 * overrides in the app and inferred values in the CLI both work.
 */
import { parsePointCloud, type RosPointCloud2 } from "./pointcloud";
import { pixelValue, type RosImage } from "./image";
import {
  assumedIntrinsics,
  consistency,
  estimateCalibration,
  extrinsicsFromTf,
  intrinsicsFromCameraInfo,
  lookupTf,
  sensitivity,
  type Calibration,
  type ParamKey,
  type TfEdge,
} from "./projection";
import type { Analysis, Role, TopicData } from "./types";
import { iterateAll, type OpenedRecording } from "./analyze";
import { makeDecoder, type ChannelInfo } from "./decode";

/** Returns the decoded message `index` of `topic`. */
export type MessageGetter = (topic: string, index: number) => Promise<unknown>;

export interface RoleAccess {
  role: (t: TopicData) => Role;
  fov: (t: TopicData) => string | undefined;
}

export interface FovTopics {
  fov: string;
  image?: TopicData;
  cameraInfo?: TopicData;
  cloud?: TopicData;
  depth?: TopicData;
}

export interface ConsistencySample {
  /** log time of the cloud, ns relative to the recording start */
  t: number;
  /** header.stamp of the pair, ns relative */
  stamp: number;
  cloudIndex: number;
  depthIndex: number;
  medianRelError: number;
  p90RelError: number;
  inImageRatio: number;
  compared: number;
}

export interface FovConsistency {
  fov: string;
  cloud: string;
  depth: string;
  calibration: Calibration;
  /** every cloud/depth pair sharing a stamp (or an even, deterministic sample of them) */
  samples: ConsistencySample[];
  pairsAvailable: number;
}

export function fovTopics(a: Analysis, fov: string, r: RoleAccess): FovTopics {
  const inFov = a.topics.filter((t) => r.fov(t) === fov);
  return {
    fov,
    image: inFov.find((t) => r.role(t) === "input" && /Image/.test(t.type)) ?? a.topics.find((t) => t.topic.includes(fov) && r.role(t) === "input" && /Image/.test(t.type)),
    cameraInfo: a.topics.find((t) => t.type === "sensor_msgs/CameraInfo" && (r.fov(t) === fov || t.topic.includes(fov))),
    cloud: inFov.find((t) => r.role(t) === "output" && t.type === "sensor_msgs/PointCloud2"),
    depth: inFov.find((t) => r.role(t) === "output" && t.type === "sensor_msgs/Image" && /16UC1|32FC1/i.test(t.details["encoding"] ?? "")),
  };
}

export async function tfEdges(a: Analysis, get: MessageGetter): Promise<TfEdge[]> {
  const edges: TfEdge[] = [];
  for (const t of a.topics.filter((x) => x.type === "tf2_msgs/TFMessage")) {
    const n = Math.min(t.count, t.topic.includes("static") ? t.count : 50);
    for (let i = 0; i < n; i++) {
      const m = (await get(t.topic, i)) as { transforms?: Array<{ header: { frame_id: string }; child_frame_id: string; transform: TfEdge["transform"] }> };
      for (const tr of m?.transforms ?? []) if (!edges.some((e) => e.child === tr.child_frame_id)) edges.push({ parent: tr.header.frame_id, child: tr.child_frame_id, transform: tr.transform });
    }
  }
  return edges;
}

/** Calibration from the recording when possible, assumptions otherwise (always labelled). */
export async function autoCalibration(a: Analysis, ft: FovTopics, get: MessageGetter): Promise<Calibration> {
  let intr;
  let note = "";
  if (ft.cameraInfo && ft.cameraInfo.count) {
    intr = intrinsicsFromCameraInfo((await get(ft.cameraInfo.topic, 0)) as { width: number; height: number; k: ArrayLike<number> });
    note += `Intrinsics from ${ft.cameraInfo.topic}. `;
  } else {
    const [w, h] = (ft.image?.details["resolution"] ?? "640×480").split("×").map(Number);
    intr = assumedIntrinsics(w, h, 90);
    note += "ASSUMPTION: no CameraInfo, intrinsics assumed (HFOV 90°, principal point at the centre). ";
  }
  const camFrame = ft.image?.frameIds[0] ?? ft.depth?.frameIds[0];
  const cloudFrame = ft.cloud?.frameIds[0];
  let ext = { tx: 0, ty: 0, tz: 0, roll: 0, pitch: 0, yaw: 0 };
  let source: Calibration["source"] = ft.cameraInfo ? "camera_info" : "assumed";
  if (camFrame && cloudFrame) {
    const tf = lookupTf(await tfEdges(a, get), cloudFrame, camFrame);
    if (tf) {
      ext = extrinsicsFromTf(tf);
      source = ft.cameraInfo ? "camera_info+tf" : "assumed";
      note += `Extrinsics from TF: pose of ${camFrame} in ${cloudFrame}.`;
    } else if (!/optical/.test(cloudFrame)) {
      ext = { ...ext, roll: -Math.PI / 2, yaw: -Math.PI / 2 };
      note += `ASSUMPTION: no TF between ${cloudFrame} and ${camFrame}; link→optical convention (roll −90°, yaw −90°), zero translation.`;
    } else note += "The cloud is already in an optical frame: identity extrinsics.";
  }
  return { intrinsics: intr, extrinsics: ext, source, note: note.trim() };
}

/** (cloud index, depth index) pairs sharing a stamp; an even deterministic sample when maxPairs is finite. */
export function stampPairs(ft: FovTopics, maxPairs = Infinity): Array<[number, number]> {
  if (!ft.cloud || !ft.depth) return [];
  const depthByStamp = new Map<number, number>();
  for (let i = 0; i < ft.depth.count; i++) depthByStamp.set(ft.depth.stamp[i], i);
  const candidates: Array<[number, number]> = [];
  for (let i = 0; i < ft.cloud.count; i++) {
    const j = depthByStamp.get(ft.cloud.stamp[i]);
    if (j !== undefined) candidates.push([i, j]);
  }
  if (!Number.isFinite(maxPairs) || candidates.length <= maxPairs) return candidates;
  const step = Math.max(1, Math.floor(candidates.length / maxPairs));
  return candidates.filter((_, k) => k % step === 0).slice(0, maxPairs);
}

/** Depth unit from the encoding: 16UC1 = mm (REP-118), 32FC1 = m. */
export const depthScale = (encoding: string) => (/16UC1/i.test(encoding) ? 0.001 : 1);

export function pairConsistency(cloudMsg: unknown, depthMsg: unknown, cal: Calibration, stride = 1) {
  const cloud = parsePointCloud(cloudMsg as RosPointCloud2);
  const img = depthMsg as RosImage;
  const scale = depthScale(img.encoding);
  return consistency(cloud.positions, cal, (u, v) => pixelValue(img, u, v) * scale, stride);
}

export async function consistencyOverTime(ft: FovTopics, cal: Calibration, get: MessageGetter, maxPairs = Infinity, onProgress?: (f: number) => void): Promise<ConsistencySample[]> {
  const ps = stampPairs(ft, maxPairs);
  const out: ConsistencySample[] = [];
  for (let k = 0; k < ps.length; k++) {
    const [ci, di] = ps[k];
    const [c, d] = await Promise.all([get(ft.cloud!.topic, ci), get(ft.depth!.topic, di)]);
    const r = pairConsistency(c, d, cal);
    out.push({ t: ft.cloud!.log[ci], stamp: ft.cloud!.stamp[ci], cloudIndex: ci, depthIndex: di, medianRelError: r.medianRelError, p90RelError: r.p90RelError, inImageRatio: r.inImageRatio, compared: r.compared });
    onProgress?.((k + 1) / ps.length);
  }
  return out;
}

/** Estimates the selected parameters on N sampled frames; returns confidence per parameter. */
export async function estimateParameters(ft: FovTopics, start: Calibration, keys: ParamKey[], get: MessageGetter, frames = 8) {
  const ps = stampPairs(ft, frames);
  const loaded = await Promise.all(
    ps.map(async ([ci, di]) => {
      const [c, d] = await Promise.all([get(ft.cloud!.topic, ci), get(ft.depth!.topic, di)]);
      const img = d as RosImage;
      const scale = depthScale(img.encoding);
      return { positions: parsePointCloud(c as RosPointCloud2).positions, depthAt: (u: number, v: number) => pixelValue(img, u, v) * scale };
    }),
  );
  const cost = (cal: Calibration) => loaded.reduce((s, p) => s + consistency(p.positions, cal, p.depthAt, 2).cost, 0) / Math.max(1, loaded.length);
  const res = estimateCalibration(cost, start, keys);
  return { ...res, sensitivity: sensitivity(cost, res.calibration, keys), frames: loaded.length, startCost: cost(start) };
}

/** Runs the check for every FOV that has a cloud and a depth output. */
export async function computeConsistency(a: Analysis, get: MessageGetter, r: RoleAccess, maxPairs = Infinity): Promise<FovConsistency[]> {
  const fovs = [...new Set(a.topics.map((t) => r.fov(t)).filter((f): f is string => !!f))].sort();
  const out: FovConsistency[] = [];
  for (const fov of fovs) {
    const ft = fovTopics(a, fov, r);
    if (!ft.cloud || !ft.depth) continue;
    const calibration = await autoCalibration(a, ft, get);
    const samples = await consistencyOverTime(ft, calibration, get, maxPairs);
    out.push({ fov, cloud: ft.cloud.topic, depth: ft.depth.topic, calibration, samples, pairsAvailable: stampPairs(ft).length });
  }
  return out;
}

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
      if (arr.length < limit(topic)) arr.push(decoderFor(m.channelId)(m.data));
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
    const msg = decoderFor(m.channelId)(m.data);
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
    const res = pairConsistency(cm, dm, cals.get(fov)!);
    const c = w.plan.cloud!;
    samples.get(fov)!.push({ t: c.log[ci], stamp: c.stamp[ci], cloudIndex: ci, depthIndex: di, medianRelError: res.medianRelError, p90RelError: res.p90RelError, inImageRatio: res.inImageRatio, compared: res.compared });
  }
  return plans.map((p) => {
    const s = samples.get(p.fov)!.sort((x, y) => x.cloudIndex - y.cloudIndex);
    return { fov: p.fov, cloud: p.cloud!.topic, depth: p.depth!.topic, calibration: cals.get(p.fov)!, samples: s, pairsAvailable: stampPairs(p).length };
  });
}
