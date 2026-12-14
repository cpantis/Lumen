/**
 * The 2.3 consistency check in the core: the streaming path (CLI, worker) gives the same
 * samples as the random-access path (getter), and native zstd changes no byte of the result.
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { analyzeRecording, iterateAll, type OpenedRecording } from "../../src/core/analyze";
import { computeConsistency } from "../../src/core/consistency";
import { computeConsistencyStreaming } from "../../src/core/consistency-stream";
import { makeDecoder } from "../../src/core/decode";
import { autoRoles, evaluate, parseThresholds } from "../../src/core/requirements";
import type { Analysis } from "../../src/core/types";
import { readFileSync } from "node:fs";
import { NATIVE_ZSTD, nodeSource, useNativeZstd } from "../../scripts/node-source";

const FILE = "fixtures/golden-synthetic.mcap";
let a: Analysis;
let rec: OpenedRecording;

beforeAll(async () => {
  if (!existsSync(FILE)) execFileSync("npx", ["tsx", "scripts/gen-synthetic.ts", FILE], { stdio: "ignore" });
  const r = await analyzeRecording(nodeSource(FILE), { hash: false });
  a = r.analysis;
  rec = r.opened;
}, 120_000);

describe("consistency (2.3) in the core", () => {
  it("streaming and random-access paths give identical samples", async () => {
    const stream = await computeConsistencyStreaming(rec, a, autoRoles);
    // random access from a full in-memory decode (small recording)
    const msgs = new Map<string, unknown[]>();
    const dec = new Map<number, (d: Uint8Array) => unknown>();
    for await (const m of iterateAll(rec)) {
      const ch = rec.channels.get(m.channelId)!;
      if (!dec.has(ch.id)) dec.set(ch.id, makeDecoder(ch, rec.schemas.get(ch.schemaId)));
      const arr = msgs.get(ch.topic) ?? [];
      arr.push(dec.get(ch.id)!(m.data));
      msgs.set(ch.topic, arr);
    }
    const random = await computeConsistency(a, async (t, i) => msgs.get(t)?.[i], autoRoles);
    expect(stream.length).toBe(2);
    expect(JSON.stringify(stream)).toBe(JSON.stringify(random));
  }, 120_000);

  it("REQ-CON-01 is N/A (with the reason) when consistency was not computed", () => {
    const cfg = parseThresholds(readFileSync("config/thresholds.yaml", "utf8"));
    const r = evaluate({ ...a, consistency: undefined }, cfg, "strict").find((x) => x.id === "REQ-CON-01")!;
    expect(r.verdict).toBe("N/A");
    expect(r.summary).toContain("not computed");
    expect(r.violations).toHaveLength(0);
  });

  it("an empty cloud is not counted as a disagreement (content checks own it)", async () => {
    const c = await computeConsistencyStreaming(rec, a, autoRoles);
    const down = c.find((f) => f.fov === "cam_down")!;
    expect(down.samples.some((s) => s.compared === 0)).toBe(true);
    const cfg = parseThresholds(readFileSync("config/thresholds.yaml", "utf8"));
    const r = evaluate({ ...a, consistency: c }, cfg, "strict").find((x) => x.id === "REQ-CON-01")!;
    expect(r.perTopic.find((t) => t.topic === "/cam_down/points")!.verdict).toBe("PASS");
  });

  it("native zstd and pure-JS zstd give byte-identical analyses", async () => {
    expect(NATIVE_ZSTD).toBe(true); // Node ≥ 22.15 in CI; otherwise this test compares JS with JS
    useNativeZstd(false);
    try {
      const js = (await analyzeRecording(nodeSource(FILE), { hash: false })).analysis;
      const strip = (x: Analysis) => JSON.stringify({ ...x, analyzedAt: 0 }, (_k, v) => (ArrayBuffer.isView(v) ? Array.from(v as unknown as ArrayLike<number>) : v instanceof Set ? [...v] : v));
      expect(strip(js)).toBe(strip(a));
    } finally {
      useNativeZstd();
    }
  }, 120_000);
});
