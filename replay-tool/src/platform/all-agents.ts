/** Every platform agent and its deterministic baseline, for the clients and the evaluator. */
import { AGENTS } from "./agents";
import { A4, A5, A8 } from "./agents2";

export const ALL_AGENTS = { ...AGENTS, A4, A5, A8 } as const;
export const ALL_BASELINES = Object.fromEntries(Object.values(ALL_AGENTS).map((a) => [a.name, (x: unknown) => (a.baseline as (i: unknown) => unknown)(x)]));
