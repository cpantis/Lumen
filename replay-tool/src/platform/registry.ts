/**
 * Requirement & test registry (Phase 2): one versioned, approved requirement set per component.
 *
 *   version 1  ← seeded from a thresholds YAML (the current tool of record), named approver
 *   version n+1 ← a proposal (from A2 via G2, or a person) approved by a named person; a proposal
 *                 made against an older version is refused (conflict: re-base it)
 *   diff        ← added / removed / changed requirements and tests, field by field
 *   export      ← back to the thresholds YAML format, so the repository file can mirror the
 *                 registry (or the reverse) until .lumen's tool of record is known (Q-registry)
 *
 * Every version is an immutable, content-addressed artefact in the store.
 */
import yaml from "js-yaml";
import { parseThresholds, type RequirementDef, type ThresholdsConfig } from "../core/requirements";
import type { Store } from "./store";
import type { TestsManifestEntry } from "./orchestrator";

export interface RequirementSet {
  component: string;
  version: number;
  parent: string | null;
  config: ThresholdsConfig;
  tests: TestsManifestEntry[];
  approved_by: string;
  approved_at: string;
  note: string;
}
export interface Proposal {
  component: string;
  base: string;
  base_version: number;
  config: ThresholdsConfig;
  tests: TestsManifestEntry[];
  proposed_by: string;
  note: string;
  diff: SetDiff;
}
export interface SetDiff {
  added: string[];
  removed: string[];
  changed: Array<{ id: string; fields: Record<string, [unknown, unknown]> }>;
  tests_added: string[];
  tests_removed: string[];
}

type Change = { add?: RequirementDef[]; remove?: string[]; modify?: RequirementDef[]; tests_add?: TestsManifestEntry[] };
const SET = "lumen.requirement-set/v1";
const PROP = "lumen.requirement-proposal/v1";
const testKey = (t: TestsManifestEntry) => `${t.requirement_id}:${t.runtime}:${t.kind ?? t.script ?? ""}`;

export function diffSets(a: { config: ThresholdsConfig; tests: TestsManifestEntry[] }, b: { config: ThresholdsConfig; tests: TestsManifestEntry[] }): SetDiff {
  const A = new Map(a.config.requirements.map((r) => [r.id, r]));
  const B = new Map(b.config.requirements.map((r) => [r.id, r]));
  const changed: SetDiff["changed"] = [];
  for (const [id, rb] of B) {
    const ra = A.get(id);
    if (!ra) continue;
    const fields: Record<string, [unknown, unknown]> = {};
    for (const k of new Set([...Object.keys(ra), ...Object.keys(rb)]) as Set<keyof RequirementDef>) if (JSON.stringify(ra[k]) !== JSON.stringify(rb[k])) fields[k] = [ra[k], rb[k]];
    if (Object.keys(fields).length) changed.push({ id, fields });
  }
  const ta = new Set(a.tests.map(testKey));
  const tb = new Set(b.tests.map(testKey));
  return { added: [...B.keys()].filter((id) => !A.has(id)), removed: [...A.keys()].filter((id) => !B.has(id)), changed, tests_added: [...tb].filter((k) => !ta.has(k)), tests_removed: [...ta].filter((k) => !tb.has(k)) };
}

export class Registry {
  constructor(private store: Store) {}

  history(component: string) {
    return this.store
      .list(SET)
      .filter((e) => (e.payload as RequirementSet).component === component)
      .sort((x, y) => (x.payload as RequirementSet).version - (y.payload as RequirementSet).version);
  }

  current(component: string) {
    const h = this.history(component);
    return h.length ? h[h.length - 1] : null;
  }

  seed(component: string, thresholdsYaml: string, by: string, tests: TestsManifestEntry[] = []) {
    if (!by) throw new Error("a named approver is required");
    if (this.current(component)) throw new Error(`${component} already has a registry; propose a change instead`);
    const config = parseThresholds(thresholdsYaml);
    return this.store.put<RequirementSet>({ schema: SET, origin: "human", produced_by: { kind: "human", name: by, version: "1" }, inputs: [], context: { component, code_commit: "" }, payload: { component, version: 1, parent: null, config, tests, approved_by: by, approved_at: new Date().toISOString(), note: "seeded from thresholds YAML" } });
  }

  propose(component: string, change: Change, by: string, note: string) {
    const cur = this.current(component);
    if (!cur) throw new Error(`${component} has no registry; seed it first`);
    return this.proposeOn(cur.id, change, by, note);
  }

  /** A proposal against a given version (approving it later fails if that is no longer current). */
  proposeOn(baseId: string, change: Change, by: string, note: string) {
    const cur = this.store.get(baseId);
    const component = (cur.payload as RequirementSet).component;
    const base = cur.payload as RequirementSet;
    const ids = new Set(base.config.requirements.map((r) => r.id));
    for (const r of change.add ?? []) if (ids.has(r.id)) throw new Error(`${r.id} already exists in ${component} v${base.version}`);
    for (const r of [...(change.modify ?? []), ...(change.remove ?? []).map((id) => ({ id }))]) if (!ids.has(r.id)) throw new Error(`${r.id} is not in ${component} v${base.version}`);
    const reqs = base.config.requirements.filter((r) => !(change.remove ?? []).includes(r.id)).map((r) => (change.modify ?? []).find((m) => m.id === r.id) ?? r);
    const config: ThresholdsConfig = { ...base.config, requirements: [...reqs, ...(change.add ?? [])] };
    parseThresholds(yaml.dump(toYamlObject(config))); // the result must still be a valid requirement set
    const tests = [...base.tests, ...(change.tests_add ?? [])];
    const diff = diffSets(base, { config, tests });
    return this.store.put<Proposal>({ schema: PROP, origin: "generated", produced_by: { kind: by.startsWith("agent:") ? "agent" : "human", name: by, version: "1" }, inputs: [cur.id], context: { component, code_commit: "" }, payload: { component, base: cur.id, base_version: base.version, config, tests, proposed_by: by, note, diff } });
  }

  approve(proposalId: string, by: string) {
    if (!String(by ?? "").trim()) throw new Error("a named approver is required");
    const p = this.store.get<Proposal>(proposalId).payload;
    const cur = this.current(p.component)!;
    if (cur.id !== p.base) throw new Error(`conflict: the proposal is based on v${p.base_version}, the registry is at v${(cur.payload as RequirementSet).version}; re-base it`);
    return this.store.put<RequirementSet>({ schema: SET, origin: "human", produced_by: { kind: "human", name: by, version: "1" }, inputs: [proposalId, cur.id], context: { component: p.component, code_commit: "" }, payload: { component: p.component, version: p.base_version + 1, parent: cur.id, config: p.config, tests: p.tests, approved_by: by, approved_at: new Date().toISOString(), note: p.note } });
  }

  get(component: string, version: number) {
    const e = this.history(component).find((x) => (x.payload as RequirementSet).version === version);
    if (!e) throw new Error(`${component} v${version} not found`);
    return e.payload as RequirementSet;
  }
}

export function toYamlObject(c: ThresholdsConfig): Record<string, unknown> {
  const strip = (r: RequirementDef) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined));
  return { version: c.version, plausible_ranges: c.plausible_ranges, assumptions: c.assumptions, requirements: c.requirements.map(strip) };
}

export function exportYaml(set: RequirementSet): string {
  return `# Exported from the StampTrace registry: ${set.component} v${set.version}, approved by ${set.approved_by} at ${set.approved_at}\n# ${set.note}\n` + yaml.dump(toYamlObject(set.config), { lineWidth: 160, noRefs: true });
}
