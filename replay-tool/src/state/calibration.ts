/**
 * App-side wrapper of the 2.3 consistency check (src/core/consistency.ts): binds the
 * core functions to the Web Worker (message access) and to the user's role / FOV
 * overrides. All computation lives in the core, shared with the CLI and the tests.
 */
import * as core from "../core/consistency";
import type { Calibration, ParamKey } from "../core/projection";
import type { Analysis } from "../core/types";
import { worker } from "../worker/client";
import { effectiveFov, effectiveRole } from "./actions";
import { app } from "./store";

export type { ConsistencySample, FovTopics } from "../core/consistency";

const get: core.MessageGetter = async (topic, index) => (await worker.get(topic, index, undefined, 0)).msg;
const roles = (): core.RoleAccess => {
  const s = app.get();
  return { role: (t) => effectiveRole(t, s), fov: (t) => effectiveFov(t, s) };
};

export const fovTopics = (a: Analysis, fov: string) => core.fovTopics(a, fov, roles());
export const autoCalibration = (a: Analysis, ft: core.FovTopics) => core.autoCalibration(a, ft, get);
export const consistencyOverTime = (ft: core.FovTopics, cal: Calibration, maxPairs = 80, onProgress?: (f: number) => void) => core.consistencyOverTime(ft, cal, get, maxPairs, onProgress);
export const estimate = (ft: core.FovTopics, start: Calibration, keys: ParamKey[], frames = 8) => core.estimateParameters(ft, start, keys, get, frames);
