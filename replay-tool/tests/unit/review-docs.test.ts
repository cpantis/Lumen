/**
 * Review track E (docs/review/REVIEW.md) regression tests: the platform CLI as the docs use it.
 *  RV-E-01  a flag before the positional arguments (`status --store d`, `registry diff --store d c 1 2`)
 *           was read as the run id or the version.
 *  RV-E-02  `show <run>`, which the CLI prints as the way to review a waiting gate, failed with
 *           "no package yet" at G1–G3.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

const ROOT = resolve(__dirname, "../..");
const REC = join(ROOT, ".stamptrace-cache", "fault-library", "gs-a-all.mcap");
const cli = (...a: string[]) => spawnSync("npx", ["tsx", "scripts/platform.ts", ...a], { cwd: ROOT, encoding: "utf8", env: { ...process.env, STAMPTRACE_LLM: "baseline" } });
let store = "";
let runId = "";
beforeAll(() => {
  if (!existsSync(REC)) execFileSync("npx", ["tsx", join(ROOT, "scripts/gen-synthetic.ts"), REC, "--seconds", "20", "--faults", "all"], { cwd: ROOT, stdio: "ignore" });
  store = mkdtempSync(join(tmpdir(), "st-rve-"));
  const r = cli("run", REC, "--store", store);
  expect(r.status, r.stderr).toBe(0);
  runId = readdirSync(join(store, "runs"))[0].replace(/\.json$/, "");
}, 180_000);

describe("RV-E-01 flags before positional arguments", () => {
  it("status --store <dir> lists the runs", () => {
    const r = cli("status", "--store", store);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain(runId);
  }, 60_000);
  it("registry diff --store <dir> <component> 1 1", () => {
    expect(cli("registry", "seed", "camera", "--by", "alice", "--store", store).status).toBe(0);
    const r = cli("registry", "diff", "--store", store, "camera", "1", "1");
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout).added).toEqual([]);
  }, 60_000);
});

describe("RV-E-02 show reviews a waiting gate", () => {
  it("at G1 show prints the gate and the agent output it covers", () => {
    const md = join(store, "g1.md");
    const r = cli("show", runId, "--store", store, "--md", md);
    expect(r.status, r.stderr).toBe(0);
    const text = readFileSync(md, "utf8");
    expect(text).toMatch(/Waiting for \*\*G1\*\*/);
    expect(text).toMatch(/## A1-contract/);
  }, 60_000);
});
