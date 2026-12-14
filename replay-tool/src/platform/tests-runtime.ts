/**
 * Uploaded tests: run and qualify (03_architecture.md §8, Stage 2 step 4.2).
 *
 * Runtimes:
 *   builtin – a catalogue check kind with parameters (YAML/JSON); evaluated in-process by the
 *             core, so it needs no sandbox. Most uploaded "tests" are this.
 *   python  – a script with a fixed contract:
 *               python3 test.py --recording <file> --test-case <json> --out <dir>
 *             writes <dir>/results.json = [{ requirement_id, status, violations: [{topic,
 *             t_start_s, t_end_s, message}] }]. Exit 0 = ran, 2 = could not evaluate, other =
 *             ERROR. Runs with no network (user + network namespace), CPU / memory / wall-time
 *             limits, an empty environment and `python3 -I`.
 *
 * Qualification (before a test counts): (1) PASS on a clean synthetic recording, (2) FAIL with a
 * violation in the fault window on at least one library fault of its failure mode (the faults
 * whose GS-A expectations contain a shipped requirement of the same kind), (3) two runs give the
 * same result (three runs on the clean recording, two on the first fault). A non-zero exit never counts as a FAIL of the component.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { analyzeRecording } from "../core/analyze";
import { computeConsistencyStreaming } from "../core/consistency-stream";
import { canonicalJson } from "../core/provenance";
import { autoRoles, CHECK_KIND_SCHEMAS, evaluate, parseThresholds, type ThresholdsConfig } from "../core/requirements";
import { sha256Hex } from "../core/sha256";
import type { Analysis } from "../core/types";
import { nodeSource } from "../../scripts/node-source";

export interface TestCase {
  id: string;
  requirement_ids: string[];
  runtime: "builtin" | "python";
  /** builtin: the check; python: the script path */
  builtin?: { kind: string; select: Record<string, string>; params: Record<string, number | boolean> };
  script?: string;
  /** failure mode = a catalogue kind; for builtin it is the kind itself */
  failure_mode: string;
  description?: string;
  source_sha256: string;
}

export interface TestViolation {
  topic: string;
  t_start_s: number;
  t_end_s: number;
  message: string;
}
export interface TestResult {
  test_case_id: string;
  requirement_id: string;
  status: "PASS" | "FAIL" | "NOT_TESTABLE" | "ERROR";
  violations: TestViolation[];
  note?: string;
}

export interface Qualification {
  test_case_id: string;
  status: "qualified" | "rejected" | "pending";
  clean_pass: boolean;
  deterministic: boolean;
  faults_mapped: string[];
  faults_caught: string[];
  faults_missed: string[];
  reasons: string[];
}

interface FaultKey {
  faults: Array<{ id: string; window_s: [number, number] | null; derived: string[]; strict: string[] }>;
}

const ROOT = resolve(new URL("../..", import.meta.url).pathname);
const GEN = join(ROOT, "scripts", "gen-synthetic.ts");
const KEY = join(ROOT, "eval", "golden", "synthetic-base", "expected.json");
const THRESHOLDS = join(ROOT, "config", "thresholds.yaml");

export function testCaseId(t: Omit<TestCase, "id" | "source_sha256">, source: string): Pick<TestCase, "id" | "source_sha256"> {
  const source_sha256 = sha256Hex(new TextEncoder().encode(source));
  return { source_sha256, id: `TC-${sha256Hex(new TextEncoder().encode(canonicalJson({ ...t, source_sha256 }))).slice(0, 12)}` };
}

/** A builtin test from an uploaded YAML/JSON object. */
export function builtinTest(o: { requirement_id: string; kind: string; select?: Record<string, string>; params: Record<string, number | boolean>; description?: string }): TestCase {
  if (!CHECK_KIND_SCHEMAS[o.kind]) throw new Error(`unknown check kind ${o.kind}`);
  const base = { requirement_ids: [o.requirement_id], runtime: "builtin" as const, builtin: { kind: o.kind, select: o.select ?? {}, params: o.params }, failure_mode: o.kind, description: o.description };
  return { ...base, ...testCaseId(base, canonicalJson(base.builtin)) };
}

export function pythonTest(o: { requirement_id: string; script: string; failure_mode: string; description?: string }): TestCase {
  if (!CHECK_KIND_SCHEMAS[o.failure_mode]) throw new Error(`failure_mode must be a catalogue kind (got ${o.failure_mode})`);
  const src = readFileSync(o.script, "utf8");
  const base = { requirement_ids: [o.requirement_id], runtime: "python" as const, script: resolve(o.script), failure_mode: o.failure_mode, description: o.description };
  return { ...base, ...testCaseId({ ...base, script: "" }, src) };
}

// ---------------------------------------------------------------- analysis cache
const analyses = new Map<string, Promise<Analysis>>();
export function analysisOf(file: string): Promise<Analysis> {
  let p = analyses.get(file);
  if (!p) {
    p = (async () => {
      const r = await analyzeRecording(nodeSource(file), { hash: false });
      r.analysis.consistency = await computeConsistencyStreaming(r.opened, r.analysis, autoRoles);
      return r.analysis;
    })();
    analyses.set(file, p);
  }
  return p;
}

// ---------------------------------------------------------------- running
export async function runTest(t: TestCase, recording: string): Promise<TestResult[]> {
  if (t.runtime === "builtin") return runBuiltin(t, recording);
  return runPython(t, recording);
}

async function runBuiltin(t: TestCase, recording: string): Promise<TestResult[]> {
  const a = await analysisOf(recording);
  const base = parseThresholds(readFileSync(THRESHOLDS, "utf8"));
  const cfg: ThresholdsConfig = { ...base, requirements: [{ id: t.requirement_ids[0], title: t.description ?? t.id, kind: t.builtin!.kind, select: t.builtin!.select, verification: "builtin test", safety: false, rationale: "", derived: t.builtin!.params, strict: {} }] };
  const [r] = evaluate(a, cfg, "derived");
  const status = r.verdict === "N/A" ? "NOT_TESTABLE" : r.verdict;
  return [{ test_case_id: t.id, requirement_id: t.requirement_ids[0], status, violations: r.violations.map((v) => ({ topic: v.topic, t_start_s: +(v.startNs / 1e9).toFixed(6), t_end_s: +(v.endNs / 1e9).toFixed(6), message: v.message })), ...(status === "NOT_TESTABLE" ? { note: r.summary } : {}) }];
}

const JAIL = join(ROOT, "scripts", "sandbox", "jail.sh");
/** "full": own network and file system (jail.sh); "none": the host could not create the namespaces. */
const SANDBOX: "full" | "none" = (() => {
  try {
    execFileSync("unshare", ["-rnm", "true"], { stdio: "ignore" });
    return "full";
  } catch {
    return "none";
  }
})();
/** Uploaded code runs without isolation only when the operator says so (e.g. CI running the repository's own golden tests). */
const ALLOW_UNSANDBOXED = process.env.STAMPTRACE_ALLOW_UNSANDBOXED_TESTS === "1";

function runPython(t: TestCase, recording: string): TestResult[] {
  const out = mkdtempSync(join(tmpdir(), "st-test-"));
  try {
    const tc = join(out, "test_case.json");
    writeFileSync(tc, JSON.stringify(t));
    const limits = ["prlimit", "--as=2147483648", "--cpu=120", "--nproc=64"];
    const fail = (status: TestResult["status"], note: string): TestResult[] => [{ test_case_id: t.id, requirement_id: t.requirement_ids[0], status, violations: [], note }];
    if (SANDBOX === "none" && !ALLOW_UNSANDBOXED) return fail("NOT_TESTABLE", "no sandbox on this host (unshare -rnm failed): uploaded code is not run without network and file-system isolation (set STAMPTRACE_ALLOW_UNSANDBOXED_TESTS=1 only for trusted tests)");
    const argv =
      SANDBOX === "full"
        ? ["unshare", "-rnm", "sh", JAIL, resolve(recording), resolve(t.script!), tc, out, "--", ...limits]
        : [...limits, "python3", "-I", t.script!, "--recording", resolve(recording), "--test-case", tc, "--out", out];
    const p = spawnSync(argv[0], argv.slice(1), { timeout: 180_000, env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: "/out", LANG: "C.UTF-8" }, encoding: "utf8" });
    if (p.error) return fail("ERROR", `could not start: ${p.error.message}`);
    if (p.status === 2) return fail("NOT_TESTABLE", (p.stderr || "exit 2").slice(-500));
    if (p.status !== 0) return fail("ERROR", `exit ${p.status ?? p.signal}: ${(p.stderr || "").slice(-500)}`);
    const file = join(out, "results.json");
    if (!existsSync(file)) return fail("ERROR", "results.json not written");
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, "utf8"));
    } catch (e) {
      return fail("ERROR", `results.json is not JSON: ${(e as Error).message}`);
    }
    const problems: string[] = [];
    const list = Array.isArray(raw) ? raw : [];
    if (!Array.isArray(raw) || !list.length) problems.push("results.json must be a non-empty array");
    const res: TestResult[] = list.map((x: any) => {
      const vs: TestViolation[] = Array.isArray(x?.violations) ? x.violations.map((v: any) => ({ topic: String(v.topic ?? ""), t_start_s: Number(v.t_start_s), t_end_s: Number(v.t_end_s), message: String(v.message ?? "") })) : [];
      if (!["PASS", "FAIL"].includes(x?.status)) problems.push(`status ${JSON.stringify(x?.status)} is not PASS/FAIL`);
      if ((x?.status === "FAIL") !== vs.length > 0) problems.push(`invariant broken: status ${x?.status} with ${vs.length} violations`);
      if (vs.some((v) => !Number.isFinite(v.t_start_s) || !Number.isFinite(v.t_end_s))) problems.push("violation without finite times");
      // a result counts only for a requirement this test case was registered for
      if (!t.requirement_ids.includes(String(x?.requirement_id))) problems.push(`result for requirement ${JSON.stringify(x?.requirement_id)}, which this test case does not cover (${t.requirement_ids.join(", ")})`);
      return { test_case_id: t.id, requirement_id: String(x?.requirement_id ?? t.requirement_ids[0]), status: x?.status, violations: vs };
    });
    if (problems.length) return fail("ERROR", `invalid results: ${[...new Set(problems)].join("; ")}`);
    return res;
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- fault library + qualification
export function faultLibrary(dir: string): { clean: string; fault: (id: string) => string; key: FaultKey } {
  mkdirSync(dir, { recursive: true });
  const key = JSON.parse(readFileSync(KEY, "utf8")) as FaultKey;
  const genVersion = sha256Hex(readFileSync(GEN)).slice(0, 10);
  const make = (name: string, faults: string) => {
    const f = join(dir, `${name}-${genVersion}.mcap`);
    if (!existsSync(f)) execFileSync("npx", ["tsx", GEN, f, "--seconds", "20", "--faults", faults], { cwd: ROOT, stdio: "ignore" });
    return f;
  };
  return { clean: make("clean", "none"), fault: (id) => make(id, id), key };
}

/** Faults whose expected requirement sets contain a shipped requirement of this kind. */
export function faultsForKind(kind: string, key: FaultKey): string[] {
  const shipped = parseThresholds(readFileSync(THRESHOLDS, "utf8")).requirements.filter((r) => r.kind === kind).map((r) => r.id);
  return key.faults.filter((f) => [...f.derived, ...f.strict].some((r) => shipped.includes(r))).map((f) => f.id);
}

export async function qualify(t: TestCase, libDir: string): Promise<Qualification> {
  const lib = faultLibrary(libDir);
  const reasons: string[] = [];
  const clean1 = await runTest(t, lib.clean);
  const clean2 = await runTest(t, lib.clean);
  const clean3 = await runTest(t, lib.clean);
  const cleanPass = clean1.every((r) => r.status === "PASS");
  if (!cleanPass) reasons.push(`does not pass on the clean recording (${clean1.map((r) => `${r.status}${r.note ? `: ${r.note}` : ""}${r.violations.length ? `, ${r.violations.length} violations, first at ${r.violations[0].t_start_s} s` : ""}`).join("; ")})`);
  const mapped = faultsForKind(t.failure_mode, lib.key);
  const caught: string[] = [];
  const missed: string[] = [];
  let deterministic = canonicalJson(clean1) === canonicalJson(clean2) && canonicalJson(clean1) === canonicalJson(clean3);
  for (const id of mapped) {
    const f = lib.key.faults.find((x) => x.id === id)!;
    const file = lib.fault(id);
    const r1 = await runTest(t, file);
    if (id === mapped[0]) deterministic &&= canonicalJson(r1) === canonicalJson(await runTest(t, file));
    const hit = r1.some((r) => r.status === "FAIL" && r.violations.some((v) => !f.window_s || (v.t_end_s >= f.window_s[0] - 0.5 && v.t_start_s <= f.window_s[1] + 0.5)));
    (hit ? caught : missed).push(id);
  }
  if (!deterministic) reasons.push("two runs gave different results");
  if (!mapped.length) reasons.push(`no fault in the library exercises failure mode ${t.failure_mode}: cannot be qualified by injection (human review)`);
  else if (!caught.length) reasons.push(`catches none of the faults of its failure mode (${mapped.join(", ")})`);
  if ([...clean1].some((r) => r.status === "ERROR")) reasons.push("errors on the clean recording");
  const status = !mapped.length && cleanPass && deterministic ? "pending" : cleanPass && deterministic && caught.length ? "qualified" : "rejected";
  return { test_case_id: t.id, status, clean_pass: cleanPass, deterministic, faults_mapped: mapped, faults_caught: caught, faults_missed: missed, reasons };
}
