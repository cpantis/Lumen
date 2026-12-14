/**
 * MCP tool server (stdio, JSON-RPC 2.0, newline-delimited): the core as tools for agents
 * (03_architecture.md §6). Read-only except `qualify_test`, which runs a sandboxed test.
 *
 *   npx tsx scripts/mcp-server.ts            (register it in an MCP client as a stdio server)
 *
 * Tools: catalogue · analyze_recording · evaluate_requirements · cluster_violations ·
 *        lint_requirements_text · lint_thresholds · resolve_references · qualify_test
 * Results are JSON text. Camera frames are never returned (K8): only metrics and verdicts.
 */
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { resolve } from "node:path";
import { buildMetrics } from "../src/core/metrics";
import { clusterViolations } from "../src/core/cluster";
import { resolveRefs } from "../src/core/evidence-ref";
import { lintText, lintThresholds, splitText } from "../src/core/reqlint";
import { autoRoles, CHECK_KIND_SCHEMAS, evaluate, parseThresholds } from "../src/core/requirements";
import { analysisOf, builtinTest, pythonTest, qualify } from "../src/platform/tests-runtime";

const ROOT = resolve(new URL("..", import.meta.url).pathname);
const DEFAULT_THRESHOLDS = resolve(ROOT, "config", "thresholds.yaml");
const VERSION = JSON.parse(readFileSync(resolve(ROOT, "package.json"), "utf8")).version;

type Json = Record<string, unknown>;
interface Tool {
  description: string;
  inputSchema: Json;
  run(a: any): Promise<unknown>;
}
const s = (description: string) => ({ type: "string", description });
const obj = (properties: Json, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });
const cfgOf = (f?: string) => parseThresholds(readFileSync(f ? resolve(f) : DEFAULT_THRESHOLDS, "utf8"));

export const TOOLS: Record<string, Tool> = {
  catalogue: {
    description: "The check-kind catalogue: every check the evaluator implements, with parameter names, units, bounds and defaults.",
    inputSchema: obj({}),
    run: async () => CHECK_KIND_SCHEMAS,
  },
  analyze_recording: {
    description: "Analyse an MCAP recording with the deterministic core: topics, roles with evidence, rates, gaps, clocks, latency, content and consistency metrics (lumen.metrics/v1 body). No images.",
    inputSchema: obj({ recording: s("path to the .mcap file on the tool host") }, ["recording"]),
    run: async (a) => buildMetrics(await analysisOf(resolve(a.recording)), `StampTrace MCP ${VERSION}`),
  },
  evaluate_requirements: {
    description: "Evaluate the requirement set against a recording: PASS / FAIL / N/A per requirement with violations (time windows, measured vs limit).",
    inputSchema: obj({ recording: s("path to the .mcap file"), profile: { type: "string", enum: ["derived", "strict"] }, thresholds: s("optional thresholds YAML path (default: config/thresholds.yaml)") }, ["recording", "profile"]),
    run: async (a) => {
      const res = evaluate(await analysisOf(resolve(a.recording)), cfgOf(a.thresholds), a.profile);
      return res.map((r) => ({ id: r.id, kind: r.kind, safety: r.safety, verdict: r.verdict, summary: r.summary, params: r.params, violations: r.violations.map((v) => ({ topic: v.topic, start_s: v.startNs / 1e9, end_s: v.endNs / 1e9, measured: v.measured, limit: v.limit, unit: v.unit, message: v.message })) }));
    },
  },
  cluster_violations: {
    description: "Group the violations of a profile into candidate problems (one per cause): causal group, persistence, window, origin hint with its reason, stable signature for deduplication.",
    inputSchema: obj({ recording: s("path to the .mcap file"), profile: { type: "string", enum: ["derived", "strict"] }, thresholds: s("optional thresholds YAML path") }, ["recording", "profile"]),
    run: async (a) => {
      const an = await analysisOf(resolve(a.recording));
      return clusterViolations(an, evaluate(an, cfgOf(a.thresholds), a.profile), autoRoles);
    },
  },
  lint_requirements_text: {
    description: "Check free-text requirements (one per line, optionally prefixed by an id) for testability: id, shall, number, unit, vague words, compound obligations, matching check kinds.",
    inputSchema: obj({ text: s("the requirements, one per line") }, ["text"]),
    run: async (a) => lintText(splitText(String(a.text))),
  },
  lint_thresholds: {
    description: "Validate a thresholds YAML: schema, parameter ranges and types, ids, safety rationale, vague titles, profile order, duplicate checks.",
    inputSchema: obj({ thresholds: s("thresholds YAML path (default: config/thresholds.yaml)") }),
    run: async (a) => lintThresholds(cfgOf(a.thresholds)),
  },
  resolve_references: {
    description: "Resolve {{ev:artefact#/json/pointer|format}} references in a text against JSON artefacts, and report bare numbers (claims without a measurement).",
    inputSchema: obj({ text: s("text with references"), artefacts: { type: "object", description: "name → JSON body", additionalProperties: true } }, ["text", "artefacts"]),
    run: async (a) => resolveRefs(String(a.text), Object.fromEntries(Object.entries(a.artefacts ?? {}).map(([k, v]) => [k, { body: v }]))),
  },
  qualify_test: {
    description: "Qualify an uploaded test by fault injection: it must PASS on a clean synthetic recording, FAIL in the fault window of the faults of its failure mode, and be deterministic. Python tests run without network and with resource limits.",
    inputSchema: obj(
      {
        requirement_id: s("the requirement the test verifies"),
        runtime: { type: "string", enum: ["builtin", "python"] },
        kind: s("builtin: catalogue kind"),
        params: { type: "object", additionalProperties: { type: ["number", "boolean"] } },
        select: { type: "object", additionalProperties: { type: "string" } },
        script: s("python: path to the script on the tool host"),
        failure_mode: s("python: the catalogue kind whose faults the test must catch"),
      },
      ["requirement_id", "runtime"],
    ),
    run: async (a) => {
      const t = a.runtime === "python" ? pythonTest({ requirement_id: a.requirement_id, script: resolve(a.script), failure_mode: a.failure_mode }) : builtinTest({ requirement_id: a.requirement_id, kind: a.kind, params: a.params ?? {}, select: a.select });
      return qualify(t, resolve(ROOT, ".stamptrace-cache", "fault-library"));
    },
  },
};

export async function handle(msg: any): Promise<Json | null> {
  const reply = (result: unknown) => ({ jsonrpc: "2.0", id: msg.id, result });
  const fail = (code: number, message: string) => ({ jsonrpc: "2.0", id: msg.id, error: { code, message } });
  if (msg.id === undefined) return null; // notification (e.g. notifications/initialized)
  switch (msg.method) {
    case "initialize":
      return reply({ protocolVersion: msg.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "stamptrace", version: VERSION } });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: Object.entries(TOOLS).map(([name, t]) => ({ name, description: t.description, inputSchema: t.inputSchema })) });
    case "tools/call": {
      const t = TOOLS[msg.params?.name];
      if (!t) return fail(-32602, `unknown tool ${msg.params?.name}`);
      try {
        const out = await t.run(msg.params?.arguments ?? {});
        return reply({ content: [{ type: "text", text: JSON.stringify(out) }], isError: false });
      } catch (e) {
        return reply({ content: [{ type: "text", text: (e as Error).message }], isError: true });
      }
    }
    default:
      return fail(-32601, `method not found: ${msg.method}`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const rl = createInterface({ input: process.stdin });
  rl.on("line", async (line) => {
    if (!line.trim()) return;
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }) + "\n");
      return;
    }
    const r = await handle(msg);
    if (r) process.stdout.write(JSON.stringify(r) + "\n");
  });
}
