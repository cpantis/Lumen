/**
 * Throughput benchmark of the headless pipeline, stage by stage (same code as the CLI).
 *
 *   npm run bench -- a.mcap [b.mcap …]       (JSON lines on stdout)
 *   STAMPTRACE_PURE_JS=1 npm run bench -- …  (fzstd instead of native zstd, for comparison)
 *
 * Stages: analyse (read + per-message metrics), consistency (2.3, one streaming pass),
 * evaluate (both profiles), cluster + issue drafts + figures. Wall time on one core.
 */
import { statSync, readFileSync } from "node:fs";
import { analyzeRecording } from "../src/core/analyze";
import { clusterViolations } from "../src/core/cluster";
import { computeConsistencyStreaming } from "../src/core/consistency-stream";
import { issueDraft } from "../src/core/evidence";
import { clusterFigure } from "../src/core/figure";
import { autoRoles, evaluate, parseThresholds } from "../src/core/requirements";
import { NATIVE_ZSTD, nodeSource } from "./node-source";

const cfg = parseThresholds(readFileSync("config/thresholds.yaml", "utf8"));
for (const f of process.argv.slice(2)) {
  const t: Record<string, number> = {};
  let k = performance.now();
  const lap = (name: string) => {
    const n = performance.now();
    t[name] = +((n - k) / 1000).toFixed(3);
    k = n;
  };
  const { analysis, opened } = await analyzeRecording(nodeSource(f), { hash: false, ranges: cfg.plausible_ranges });
  lap("analyse_s");
  analysis.consistency = await computeConsistencyStreaming(opened, analysis, autoRoles);
  lap("consistency_s");
  const res = (["derived", "strict"] as const).map((p) => evaluate(analysis, cfg, p));
  lap("evaluate_s");
  let drafts = 0;
  res.forEach((r, i) => {
    for (const c of clusterViolations(analysis, r, autoRoles)) {
      clusterFigure(analysis, c);
      issueDraft(analysis, c, r, i ? "strict" : "derived");
      drafts++;
    }
  });
  lap("cluster_draft_s");
  const total = Object.values(t).reduce((a, b) => a + b, 0);
  const mb = statSync(f).size / 1e6;
  const msgs = analysis.topics.reduce((n, x) => n + x.count, 0);
  console.log(JSON.stringify({ file: f.split("/").pop(), mb: +mb.toFixed(1), duration_s: +(analysis.durationNs / 1e9).toFixed(1), messages: msgs, native_zstd: NATIVE_ZSTD, ...t, total_s: +total.toFixed(3), mb_per_s: +(mb / total).toFixed(2), msg_per_s: Math.round(msgs / total), drafts, rss_mb: Math.round(process.memoryUsage().rss / 1e6) }));
}
