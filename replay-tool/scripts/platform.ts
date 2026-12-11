/**
 * Platform CLI (Phase 1): one pipeline with agents and a human at every gate.
 *
 *   npm run platform -- run <recording.mcap> [--requirements reqs.txt] [--tests manifest.json]
 *                       [--known-issues known.json] [--thresholds file] [--store dir] [--auto-approve]
 *   npm run platform -- status [<run-id>]
 *   npm run platform -- approve <run-id> <G1|G2|G3|G4> --by <name> [--note text]
 *   npm run platform -- reject  <run-id> <G1|G2|G3|G4> --by <name> [--note text]
 *   npm run platform -- resume <run-id>
 *   npm run platform -- show <run-id> [--md out.md]
 *
 * LLM: STAMPTRACE_LLM = baseline (default, no model) | anthropic | replay:<cassette> | record:<cassette>.
 * --auto-approve is for evaluation runs only; it is recorded in the run and never applies to
 * Critical / Blocker issues.
 */
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { BASELINES } from "../src/platform/agents";
import { clientFromEnv } from "../src/platform/llm";
import { advance, approve, newRun, type GateId, type Run } from "../src/platform/orchestrator";
import { Store } from "../src/platform/store";
import { renderMarkdown } from "../src/platform/package-md";
import "./node-source";

const args = process.argv.slice(2);
const opt = (k: string, d = "") => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : d;
};
const store = new Store(resolve(opt("--store", ".stamptrace-store")));
const llm = clientFromEnv(BASELINES);
const [cmd, a1, a2] = args;

function summary(run: Run) {
  console.log(`${run.id}  ${run.status.toUpperCase()}  llm ${run.llm.kind}:${run.llm.model}`);
  for (const [g, s] of Object.entries(run.gates)) console.log(`  ${g} ${s!.status.padEnd(13)} ${s!.what}${s!.by ? ` · ${s!.by}` : ""}${s!.note ? ` · ${s!.note}` : ""}`);
  for (const s of run.steps) console.log(`  ${s.agent.padEnd(16)} ${s.status.padEnd(9)} attempts ${s.attempts}${s.errors.length ? ` · ${s.errors[0]}` : ""}`);
  console.log(`  calls ${run.usage.calls} · tokens in ${run.usage.input_tokens} (cache read ${run.usage.cache_read_input_tokens}) out ${run.usage.output_tokens} · model time ${(run.usage.ms / 1000).toFixed(1)} s`);
  for (const l of run.log.slice(-6)) console.log(`  · ${l}`);
  if (run.error) console.log(`  error: ${run.error.split("\n")[0]}`);
  const pending = Object.entries(run.gates).find(([, g]) => g!.status === "pending");
  if (pending) console.log(`\nWaiting for ${pending[0]}: ${pending[1]!.what}\n  review: npm run platform -- show ${run.id}\n  then:   npm run platform -- approve ${run.id} ${pending[0]} --by <name>`);
  if (run.package_id) console.log(`  package ${run.package_id}`);
}

async function main() {
  if (cmd === "run") {
    if (!a1) throw new Error("usage: run <recording.mcap> …");
    const run = newRun(
      {
        recording: resolve(a1),
        thresholds: resolve(opt("--thresholds", "config/thresholds.yaml")),
        requirements_text: opt("--requirements") ? resolve(opt("--requirements")) : undefined,
        tests_manifest: opt("--tests") ? resolve(opt("--tests")) : undefined,
        known_issues: opt("--known-issues") ? resolve(opt("--known-issues")) : undefined,
        auto_approve: args.includes("--auto-approve"),
        max_calls: Number(opt("--max-calls", "80")),
      },
      llm,
    );
    summary(await advance(store, run, llm));
  } else if (cmd === "resume") {
    summary(await advance(store, store.loadRun<Run>(a1), llm));
  } else if (cmd === "approve" || cmd === "reject") {
    const by = opt("--by");
    if (!by) throw new Error("--by <name> is required: an approval is a named human decision");
    const run = approve(store, a1, { gate: a2 as GateId, decision: cmd === "approve" ? "approved" : "rejected", by, note: opt("--note") || undefined });
    console.log(`${a2} ${run.gates[a2 as GateId]!.status}. Continue with: npm run platform -- resume ${a1}`);
  } else if (cmd === "status") {
    if (a1) summary(store.loadRun<Run>(a1));
    else for (const id of store.listRuns()) summary(store.loadRun<Run>(id));
  } else if (cmd === "show") {
    const run = store.loadRun<Run>(a1);
    if (!run.package_id) throw new Error("no package yet");
    const md = renderMarkdown(store.get(run.package_id).payload as any, run);
    const out = opt("--md");
    if (out) writeFileSync(out, md);
    else console.log(md);
  } else {
    console.log("commands: run | status | approve | reject | resume | show (see the header of scripts/platform.ts)");
    process.exit(cmd ? 2 : 0);
  }
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(2);
});
