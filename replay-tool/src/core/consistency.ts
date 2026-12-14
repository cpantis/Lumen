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
import { pixelReader, type RosImage } from "./image";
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
  const px = pixelReader(img);
  return consistency(cloud.positions, cal, (u, v) => px(u, v) * scale, stride);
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
      const px = pixelReader(img);
      return { positions: parsePointCloud(c as RosPointCloud2).positions, depthAt: (u: number, v: number) => px(u, v) * scale };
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

