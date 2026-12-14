/**
 * Platform CLI (Phase 1): one pipeline with agents and a human at every gate.
 *
 *   npm run platform -- run <recording.mcap> [--requirements reqs.txt] [--tests manifest.json]
 *                       [--known-issues known.json] [--thresholds file] [--store dir] [--auto-approve]
 *   npm run platform -- status [<run-id>]
 *   npm run platform -- approve <run-id> <G1|G2|G3|G4> --by <name> [--note text]
 *   npm run platform -- reject  <run-id> <G1|G2|G3|G4> --by <name> [--note text]
 *   npm run platform -- resume <run-id>
 *   npm run platform -- answer <run-id> <Q1> --answer "<text>" --by <name>   (not asked again for this component version)
 *   npm run platform -- gates                       (G4a: evidence per component and defect class)
 *   npm run platform -- tracker close <issue> --resolution fixed|by-design|wont-fix [--fixed-in 1.2]   (local tracker)
 *   npm run platform -- registry seed <component> [--thresholds f.yaml] --by <name>
 *   npm run platform -- registry history|show <component> · diff <component> <v1> <v2> · export <component> [--out f.yaml]
 *   npm run platform -- registry approve <proposal-id> --by <name>
 *   run options: --component <name> --version <component version> --tracker local|local:<dir>|github:<owner/repo> --notify <url>
 *   approve G4 options: --reject C3,C5   (those clusters are not published; recorded as G4a evidence)
 *   npm run platform -- show <run-id> [--md out.md]
 * Phase 3 (fleet scale):
 *   npm run platform -- ingest <file.mcap|dir>… --component <c> --version <v> --by <name> [--device id] [--source ci|field|upload] [--retention-days 30]
 *   npm run platform -- queue                       (ingested recordings without a run)
 *   npm run platform -- batch [--workers N] [--tracker spec] [--auto-approve] [--simulate-reviewer] [--by name]   (runs the queue in parallel processes; each run stops at its gates;
 *                        --simulate-reviewer approves G4 for an evaluation, refused with a github: tracker)
 *   npm run platform -- retention --by <name> [--now ISO]   (deletes raw recordings past their retention date; derived artefacts stay)
 *   npm run platform -- delete-recording <sha256> --by <name> --reason <text>   (deletion cascade)
 *   npm run platform -- audit [--target sha|run]    (audit log)
 *   npm run platform -- dashboard <component> [--tracker spec] [--out file.html] [--json file.json]
 *
 * LLM: STAMPTRACE_LLM = baseline (default, no model) | anthropic | replay:<cassette> | record:<cassette>.
 * --auto-approve is for evaluation runs only; it is recorded in the run and never applies to
 * Critical / Blocker issues.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { ALL_BASELINES as BASELINES } from "../src/platform/all-agents";
import { clientFromEnv } from "../src/platform/llm";
import { advance, answer, approve, newRun, type GateId, type Run } from "../src/platform/orchestrator";
import { Store } from "../src/platform/store";
import { decisionsOf, gateStates } from "../src/platform/reconcile";
import { trackerFromSpec } from "../src/platform/tracker";
import { diffSets, exportYaml, Registry, type RequirementSet } from "../src/platform/registry";
import { renderMarkdown } from "../src/platform/package-md";
import { applyRetention, deleteRecording, ingest, pending, readAudit, recordingMeta, recordingPath } from "../src/platform/ingest";
import { buildDashboard, renderDashboardHtml } from "../src/platform/dashboard";
import "./node-source";

const args = process.argv.slice(2);
const opt = (k: string, d = "") => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : d;
};
const store = new Store(resolve(opt("--store", ".stamptrace-store")));
const llm = clientFromEnv(BASELINES);
// positional arguments: everything that is not a flag or a flag's value
const BOOLEAN_FLAGS = new Set(["--auto-approve", "--simulate-reviewer"]);
const positional = args.filter((x, i) => !x.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--") && !BOOLEAN_FLAGS.has(args[i - 1])));
const [cmd, a1, a2] = positional;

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
  for (const p of run.published ?? []) console.log(`  published ${p.cluster} → ${p.action}${p.issue ? ` ${p.issue}` : ""}`);
}

function gateReview(run: Run): string {
  const pending = Object.entries(run.gates).find(([, g]) => g!.status === "pending");
  const out = [`# ${run.id} · ${run.status}`, "", pending ? `Waiting for **${pending[0]}**: ${pending[1]!.what}` : "No gate is waiting.", ""];
  for (const [g, s] of Object.entries(run.gates)) out.push(`- ${g} ${s!.status}${s!.by ? ` · ${s!.by}` : ""}: ${s!.what}`);
  out.push("", "## Log", "", ...run.log.map((l) => `- ${l}`));
  for (const s of run.steps) {
    if (!s.output_id) continue;
    out.push("", `## ${s.agent} (${s.status})`, "", "```json", JSON.stringify(store.get(s.output_id).payload, null, 2), "```");
  }
  return out.join("\n") + "\n";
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
        component: opt("--component") || undefined,
        component_version: opt("--version") || undefined,
        tracker: opt("--tracker") || undefined,
        notify_url: opt("--notify") || undefined,
      },
      llm,
    );
    summary(await advance(store, run, llm));
  } else if (cmd === "resume") {
    summary(await advance(store, store.loadRun<Run>(a1), llm));
  } else if (cmd === "approve" || cmd === "reject") {
    const by = opt("--by");
    if (!by) throw new Error("--by <name> is required: an approval is a named human decision");
    const run = approve(store, a1, { gate: a2 as GateId, decision: cmd === "approve" ? "approved" : "rejected", by, note: opt("--note") || undefined, reject_items: opt("--reject") ? opt("--reject").split(",") : undefined });
    console.log(`${a2} ${run.gates[a2 as GateId]!.status}. Continue with: npm run platform -- resume ${a1}`);
  } else if (cmd === "status") {
    if (a1) summary(store.loadRun<Run>(a1));
    else for (const id of store.listRuns()) summary(store.loadRun<Run>(id));
  } else if (cmd === "answer") {
    const by = opt("--by");
    if (!by || !opt("--answer")) throw new Error("--answer <text> and --by <name> are required");
    const e = answer(store, a1, a2, opt("--answer"), by);
    console.log(`answer recorded (${e.id.slice(0, 12)})${(e.payload as any).branch ? `; consequence: ${(e.payload as any).branch}` : ""}`);
  } else if (cmd === "gates") {
    const st = gateStates(decisionsOf(store));
    if (!st.length) console.log("no G4 decisions recorded yet");
    for (const g of st) console.log(`${g.open ? "OPEN  " : "closed"} ${g.component} · ${g.defect_class} · ${g.rule}: ${g.approved}/${g.cases} approved, Wilson lower bound ${(g.lower_bound * 100).toFixed(1)} %`);
  } else if (cmd === "tracker" && a1 === "close") {
    const t = trackerFromSpec(opt("--tracker", "local"), store.root);
    await t.close(a2, opt("--resolution", "fixed") as any, opt("--fixed-in") || undefined);
    console.log(`${a2} closed as ${opt("--resolution", "fixed")}${opt("--fixed-in") ? ` in ${opt("--fixed-in")}` : ""}`);
  } else if (cmd === "registry") {
    const reg = new Registry(store);
    const by = opt("--by");
    if (a1 === "seed") {
      const e = reg.seed(a2, readFileSync(resolve(opt("--thresholds", "config/thresholds.yaml")), "utf8"), by);
      console.log(`${a2} v1 seeded (${(e.payload as RequirementSet).config.requirements.length} requirements), approved by ${by}`);
    } else if (a1 === "history" || a1 === "show") {
      for (const e of reg.history(a2)) {
        const p = e.payload as RequirementSet;
        console.log(`v${p.version}  ${p.approved_at}  ${p.approved_by.padEnd(12)} ${p.config.requirements.length} requirements, ${p.tests.length} tests · ${p.note}`);
      }
      const pending = store.list("lumen.requirement-proposal/v1").filter((e) => (e.payload as any).component === a2 && !reg.history(a2).some((v) => v.inputs.includes(e.id)));
      for (const e of pending) console.log(`proposal ${e.id.slice(0, 16)} on v${(e.payload as any).base_version} by ${(e.payload as any).proposed_by}: ${JSON.stringify((e.payload as any).diff)}`);
    } else if (a1 === "diff") {
      console.log(JSON.stringify(diffSets(reg.get(a2, Number(positional[3])), reg.get(a2, Number(positional[4]))), null, 2));
    } else if (a1 === "export") {
      const cur = reg.current(a2);
      if (!cur) throw new Error(`${a2} has no registry`);
      const y = exportYaml(cur.payload as RequirementSet);
      if (opt("--out")) writeFileSync(opt("--out"), y);
      else console.log(y);
    } else if (a1 === "approve") {
      const id = store.list("lumen.requirement-proposal/v1").find((e) => e.id.startsWith(a2))?.id;
      if (!id) throw new Error(`proposal ${a2} not found`);
      const v = reg.approve(id, by);
      console.log(`${(v.payload as RequirementSet).component} v${(v.payload as RequirementSet).version} approved by ${by}`);
    } else throw new Error("registry seed | history | diff | export | approve");
  } else if (cmd === "ingest") {
    const files: string[] = [];
    for (let i = 1; i < args.length; i++) {
      if (args[i].startsWith("--")) i += args[i] === "--auto-approve" ? 0 : 1; // flag value
      else files.push(args[i]);
    }
    const list = files.flatMap((f) => (statSync(f).isDirectory() ? readdirSync(f).filter((x) => x.endsWith(".mcap")).sort().map((x) => resolve(f, x)) : [resolve(f)]));
    for (const f of list) {
      const r = await ingest(store, f, { component: opt("--component"), component_version: opt("--version"), device: opt("--device") || undefined, source: (opt("--source", "upload") as any), by: opt("--by"), retention_days: opt("--retention-days") ? Number(opt("--retention-days")) : undefined });
      console.log(`${r.duplicate ? "already stored" : "ingested"}  ${r.meta.sha256.slice(0, 12)}  ${r.meta.component} ${r.meta.component_version}  ${f.split("/").pop()}`);
    }
  } else if (cmd === "queue") {
    for (const m of pending(store)) console.log(`${m.sha256}  ${m.component} ${m.component_version}  ${m.file_name}  received ${m.received_at}`);
  } else if (cmd === "run-ingested") {
    if (args.includes("--simulate-reviewer") && opt("--tracker").startsWith("github:")) throw new Error("--simulate-reviewer is refused with a github: tracker");
    const m = recordingMeta(store, a1);
    if (!m || m.deleted) throw new Error(`recording ${a1} is not stored`);
    const reg = new Registry(store);
    const own = resolve("config", "components", `${m.component}.yaml`);
    const run = newRun(
      {
        recording: recordingPath(store, m.sha256),
        recording_sha256: m.sha256,
        thresholds: resolve(opt("--thresholds", reg.current(m.component) ? "config/thresholds.yaml" : existsSync(own) ? own : "config/thresholds.yaml")),
        auto_approve: args.includes("--auto-approve"),
        max_calls: Number(opt("--max-calls", "80")),
        component: m.component,
        component_version: m.component_version,
        tracker: opt("--tracker") || undefined,
        started_by: opt("--by", "batch"),
      },
      llm,
    );
    const done = await advance(store, run, llm);
    if (done.gates.G4?.status === "pending" && args.includes("--simulate-reviewer")) {
      // evaluation only (refused above for a real tracker): a simulated reviewer approves what
      // --auto-approve never does (Critical / Blocker). Without the flag G4 waits for a human.
      approve(store, done.id, { gate: "G4", decision: "approved", by: opt("--by", "batch") + " (simulated reviewer)" });
      await advance(store, store.loadRun<Run>(done.id), llm);
    }
    const r = store.loadRun<Run>(done.id);
    console.log(JSON.stringify({ sha256: m.sha256, run: r.id, status: r.status, waiting: Object.entries(r.gates).find(([, g]) => g!.status === "pending")?.[0] ?? null, published: (r.published ?? []).map((p) => `${p.cluster}:${p.action}${p.issue ? ":" + p.issue : ""}`) }));
  } else if (cmd === "batch") {
    if (args.includes("--simulate-reviewer") && opt("--tracker").startsWith("github:")) throw new Error("--simulate-reviewer is for evaluations: a real tracker gets Critical / Blocker issues only after a named human approves G4");
    const queue = pending(store);
    const workers = Math.max(1, Number(opt("--workers", "4")));
    const pass = ["--store", store.root, ...(opt("--tracker") ? ["--tracker", opt("--tracker")] : []), ...(args.includes("--auto-approve") ? ["--auto-approve"] : []), ...(args.includes("--simulate-reviewer") ? ["--simulate-reviewer"] : []), "--by", opt("--by", "batch")];
    const t0 = Date.now();
    let next = 0;
    const results: string[] = [];
    const one = (): Promise<void> => {
      const m = queue[next++];
      if (!m) return Promise.resolve();
      return new Promise<void>((ok) => {
        const child = spawn(process.execPath, ["--import", "tsx", resolve("scripts/platform.ts"), "run-ingested", m.sha256, ...pass], { stdio: ["ignore", "pipe", "pipe"], env: process.env });
        let out = "";
        let err = "";
        child.stdout.on("data", (b) => (out += b));
        child.stderr.on("data", (b) => (err += b));
        child.on("close", (code) => {
          const line = out.trim().split("\n").pop() ?? "";
          results.push(code === 0 ? line : JSON.stringify({ sha256: m.sha256, status: "failed", error: err.trim().split("\n").pop() }));
          console.log(results[results.length - 1]);
          ok(one());
        });
      });
    };
    await Promise.all(Array.from({ length: Math.min(workers, queue.length) }, one));
    console.log(`batch: ${queue.length} recordings, ${workers} workers, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    if (results.some((r) => r.includes('"status":"failed"'))) process.exit(1);
  } else if (cmd === "retention") {
    if (!opt("--by")) throw new Error("--by <name> is required");
    const gone = applyRetention(store, opt("--by"), opt("--now") ? new Date(opt("--now")) : new Date());
    console.log(`${gone.length} raw recordings deleted (retention): ${gone.map((x) => x.slice(0, 12)).join(", ") || "none"}`);
  } else if (cmd === "delete-recording") {
    const r = deleteRecording(store, a1, opt("--by"), opt("--reason"), [resolve(".stamptrace-cache")]);
    console.log(`deleted ${a1.slice(0, 12)}: raw ${r.raw ? "yes" : "already gone"}, ${r.artefacts} artefacts, ${r.runs} runs redacted, ${r.cache} cache entries`);
  } else if (cmd === "audit") {
    for (const e of readAudit(store).filter((x) => !opt("--target") || x.target.includes(opt("--target")))) console.log(`${e.at}  ${e.user.padEnd(24)} ${e.action.padEnd(17)} ${e.target}${e.detail ? `  ${e.detail}` : ""}`);
  } else if (cmd === "dashboard") {
    const d = await buildDashboard(store, a1, opt("--tracker") ? trackerFromSpec(opt("--tracker"), store.root) : undefined);
    if (opt("--json")) writeFileSync(opt("--json"), JSON.stringify(d, null, 1) + "\n");
    const out = opt("--out", `dashboard-${a1}.html`);
    writeFileSync(out, renderDashboardHtml(d));
    console.log(`${out}: ${d.versions.length} versions, ${d.requirements.length} requirements, ${Object.values(d.runs_per_version).reduce((a, b) => a + b, 0)} finished runs`);
  } else if (cmd === "show") {
    const run = store.loadRun<Run>(a1);
    // before the package exists (G1–G3) the reviewer sees the gate and the agent outputs it covers
    const md = run.package_id ? renderMarkdown(store.get(run.package_id).payload as any, run) : gateReview(run);
    const out = opt("--md");
    if (out) writeFileSync(out, md);
    else console.log(md);
  } else {
    console.log("commands: run | status | approve | reject | resume | show | answer | gates | tracker | registry | ingest | queue | batch | retention | delete-recording | audit | dashboard (see the header of scripts/platform.ts)");
    process.exit(cmd ? 2 : 0);
  }
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(2);
});
