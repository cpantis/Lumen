/**
 * Headless metrics + requirement evaluation, using exactly the same core as the app.
 *
 *   npm run metrics -- recording.mcap [part2.mcap …] [--out out/] [--thresholds config/thresholds.yaml]
 *                      [--requirements python_project/requirements.yaml] [--junit out/junit.xml]
 *                      [--gate derived|derived-safety|strict-safety|none] [--no-consistency]
 *
 * Several files = consecutive parts of one recording (merged by log time).
 * Writes versioned artefacts (each with `schema`, `provenance` and a content `id` that does
 * not depend on the time of the run):
 *   metrics.json         lumen.metrics/v1   (incl. the Python-suite metrics per output)
 *   report-derived.json  lumen.report/v1
 *   report-strict.json   lumen.report/v1
 *   clusters-derived.json, clusters-strict.json  lumen.clusters/v1 (violations grouped by cause)
 *   issue-drafts-<profile>.json  lumen.issue-drafts/v1 (structured evidence per cluster, no prose)
 *   figures/<profile>-C<n>.svg   evidence figure per cluster
 *   impact.json          lumen.impact/v1 (2.5: walking speed, worst "blind" moments)
 *   requirements-vs-stamptrace.json  with --requirements (informational, no PASS/FAIL of record)
 *   junit.xml            with --junit (both profiles)
 * Cloud ↔ depth consistency (2.3) is computed for every FOV with both outputs (all stamp
 * pairs, one streaming pass) and checked by REQ-CON-01; --no-consistency skips it (N/A).
 * Exit code (the CI gate):
 *   --gate derived (default)   1 when any derived requirement fails
 *   --gate derived-safety      1 when a safety-critical derived requirement fails (merge gate)
 *   --gate strict-safety       1 when a safety-critical strict requirement fails (release gate)
 *   --gate none                0 unless the run itself fails
 * Every gate except none also fails on a safety-critical requirement that selected no topic
 * (N/A with nothing evaluated): nothing in the recording verified it.
 *   2 = usage error or invalid thresholds file.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { analyzeRecording, LIBRARY } from "../src/core/analyze";
import { toJUnit } from "../src/core/junit";
import { buildMetrics } from "../src/core/metrics";
import { computeParity } from "../src/core/parity";
import { seal, type Provenance } from "../src/core/provenance";
import { clusterViolations } from "../src/core/cluster";
import { issueDraft, speedOf, worstMoments } from "../src/core/evidence";
import { clusterFigure } from "../src/core/figure";
import { computeConsistencyStreaming } from "../src/core/consistency-stream";
import { autoRoles, evaluate, parseThresholds, toReport, type RequirementResult, type TestReport } from "../src/core/requirements";
import { evaluatePyRequirements, parsePyRequirements } from "../src/core/pyreq";
import { sha256Hex } from "../src/core/sha256";
import { NATIVE_ZSTD, nodeSource } from "./node-source";

const args = process.argv.slice(2);
const VALUE_FLAGS = new Set(["--out", "--thresholds", "--requirements", "--junit", "--gate"]);
const opt = (name: string, def: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : def;
};
const files = args.filter((a, i) => !a.startsWith("--") && !VALUE_FLAGS.has(args[i - 1]));
const GATES = ["derived", "derived-safety", "strict-safety", "none"] as const;
const gate = opt("--gate", "derived") as (typeof GATES)[number];
if (!files.length || !GATES.includes(gate)) {
  console.error("Usage: npm run metrics -- file.mcap [--out out/] [--thresholds config/thresholds.yaml] [--junit junit.xml] [--gate derived|derived-safety|strict-safety|none]");
  process.exit(2);
}
const outDir = opt("--out", "out");
const thresholdsFile = opt("--thresholds", "config/thresholds.yaml");
const thresholdsText = readFileSync(thresholdsFile, "utf8");
let cfg;
try {
  cfg = parseThresholds(thresholdsText);
} catch (e) {
  console.error((e as Error).message);
  process.exit(2);
}

const version = process.env.npm_package_version ?? JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const git = (...a: string[]) => {
  try {
    return execFileSync("git", a, { cwd: dirname(new URL(import.meta.url).pathname), stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return "";
  }
};
const commit = process.env.GIT_COMMIT || process.env.GITHUB_SHA || git("rev-parse", "HEAD") || "unknown";
const dirty = commit !== "unknown" && !process.env.GIT_COMMIT && !process.env.GITHUB_SHA ? git("status", "--porcelain", "--", ".").length > 0 : undefined;
const TOOL = `StampTrace CLI ${version} by Calin Pantis`;
const provenance: Provenance = {
  tool: "StampTrace CLI",
  tool_version: version,
  code_commit: commit,
  ...(dirty !== undefined ? { code_dirty: dirty } : {}),
  thresholds_sha256: sha256Hex(new TextEncoder().encode(thresholdsText)),
  thresholds_file: thresholdsFile,
  runtime: `node ${process.version}${NATIVE_ZSTD ? " (native zstd)" : ""}`,
  core_libraries: LIBRARY,
};

const { analysis, opened } = await analyzeRecording(files.map(nodeSource), { ranges: cfg.plausible_ranges });
if (!args.includes("--no-consistency")) analysis.consistency = await computeConsistencyStreaming(opened, analysis, autoRoles);
mkdirSync(outDir, { recursive: true });
const write = (name: string, obj: unknown) => writeFileSync(join(outDir, name), JSON.stringify(obj, null, 2) + "\n");

write("metrics.json", seal("lumen.metrics/v1", provenance, buildMetrics(analysis, TOOL) as unknown as Record<string, unknown>));
const reports: TestReport[] = [];
const results: Record<string, RequirementResult[]> = {};
for (const profile of ["derived", "strict"] as const) {
  const res = evaluate(analysis, cfg, profile);
  results[profile] = res;
  const rep = seal("lumen.report/v1", provenance, toReport(analysis, res, profile, TOOL) as unknown as Record<string, unknown>) as unknown as TestReport;
  reports.push(rep);
  write(`report-${profile}.json`, rep);
  const clusters = clusterViolations(analysis, res, autoRoles);
  write(`clusters-${profile}.json`, seal("lumen.clusters/v1", provenance, { file: analysis.fileName, sha256: analysis.sha256, profile, report_id: (rep as unknown as { id: string }).id, rule: "same causal group (FOV ∪ exact edges), same persistence, overlapping windows ± 1.5 × slowest median period (≥ 100 ms)", clusters }));
  console.log(`\n== Profile ${profile} ==`);
  for (const r of res) console.log(`${r.verdict.padEnd(4)} ${r.id.padEnd(13)} ${r.safety ? "[safety] " : ""}${r.title} — ${r.summary}`);
  mkdirSync(join(outDir, "figures"), { recursive: true });
  const drafts = clusters.map((c) => {
    const fig = `figures/${profile}-${c.id}.svg`;
    writeFileSync(join(outDir, fig), clusterFigure(analysis, c) + "\n");
    return issueDraft(analysis, c, res, profile, { figure: fig });
  });
  write(`issue-drafts-${profile}.json`, seal("lumen.issue-drafts/v1", provenance, { file: analysis.fileName, sha256: analysis.sha256, profile, clusters_id: (JSON.parse(readFileSync(join(outDir, `clusters-${profile}.json`), "utf8")) as { id: string }).id, drafts }));
  console.log(`${res.flatMap((r) => r.violations).length} violations → ${clusters.length} candidate problems (clusters-${profile}.json, issue-drafts-${profile}.json)`);
}
const speed = speedOf(analysis);
write("impact.json", seal("lumen.impact/v1", provenance, { file: analysis.fileName, sha256: analysis.sha256, speed, worst_moments: worstMoments(analysis, autoRoles, speed.speed_mps) }));
const junit = opt("--junit", "");
if (junit) {
  mkdirSync(dirname(junit), { recursive: true });
  writeFileSync(junit, toJUnit(reports));
}
const reqFile = opt("--requirements", "");
if (reqFile) {
  const { requirements, warnings } = parsePyRequirements(readFileSync(reqFile, "utf8"));
  const par = computeParity(analysis.topics, (t) => t.autoRole === "output", (t) => t.autoRole === "input", analysis.durationNs);
  const rows = evaluatePyRequirements(requirements, analysis.topics, par);
  write("requirements-vs-stamptrace.json", seal("lumen.pyreq-comparison/v1", provenance, { file: analysis.fileName, sha256: analysis.sha256, files: analysis.files, requirements_file: reqFile, note: "informational comparison; no PASS/FAIL of record", warnings, rows }));
  console.log(`\n== ${reqFile}: threshold vs StampTrace ==`);
  for (const w of warnings) console.log(`warning: ${w}`);
  for (const r of rows) console.log(`${r.id.padEnd(16)} ${r.topic.padEnd(34)} ${r.operator} ${r.threshold} ${r.unit}`.padEnd(70) + ` measured: ${r.measured !== undefined ? `${+r.measured.toFixed(4)} ${r.unit}` : `not computed here (${r.notComputed})`}`);
}

// A safety-critical requirement that selected no topic at all was not verified by anything
// (wrong requirement set, or the component published nothing): a gate must not pass it.
const unverified = (p: "derived" | "strict") => results[p].filter((r) => r.safety && r.verdict === "N/A" && r.perTopic.length === 0);
const fails = (p: "derived" | "strict", safetyOnly: boolean) => [...results[p].filter((r) => r.verdict === "FAIL" && (!safetyOnly || r.safety)), ...unverified(p)];
const gating = gate === "derived" ? fails("derived", false) : gate === "derived-safety" ? fails("derived", true) : gate === "strict-safety" ? fails("strict", true) : [];
for (const w of analysis.warnings) console.log(`warning: ${w}`);
const unv = unverified(gate === "strict-safety" ? "strict" : "derived");
if (unv.length) console.log(`unverified safety requirement(s), no topic selected: ${unv.map((r) => r.id).join(", ")}`);
console.log(`\nsha256 ${analysis.sha256}\ncommit ${commit}${dirty ? " (uncommitted changes)" : ""} · thresholds ${provenance.thresholds_sha256!.slice(0, 12)}\nResults written to ${outDir}/`);
console.log(`gate ${gate}: ${gating.length ? `FAIL (${gating.map((r) => r.id).join(", ")})` : "PASS"}`);
process.exit(gating.length ? 1 : 0);
