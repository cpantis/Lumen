/** Deterministic tools for the agents: evidence-reference resolver and requirement lint. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { jsonPointer, resolveRefs } from "../../src/core/evidence-ref";
import { candidateKinds, lintText, lintThresholds, splitText } from "../../src/core/reqlint";
import { parseThresholds } from "../../src/core/requirements";

const report = { id: "abc123", body: { results: [{ requirement: "REQ-LAT-01", per_topic: [{ topic: "/cam_front/depth", measured: 0.0853, limit: 0.05 }], summary: "1/2 PASS" }], duration_s: 20.004 } };
const arts = { "report-strict": report };

describe("evidence references (STD-01)", () => {
  it("substitutes measured values and records where each came from", () => {
    const r = resolveRefs("REQ-LAT-01 measured {{ev:report-strict#/results/0/per_topic/0/measured|pct}} against {{ev:report-strict#/results/0/per_topic/0/limit|pct:0}} on `/cam_front/depth` over {{ev:report-strict#/duration_s|s:1}}.", arts);
    expect(r.problems).toEqual([]);
    expect(r.rendered).toBe("REQ-LAT-01 measured 8.5 % against 5 % on `/cam_front/depth` over 20.0 s.");
    expect(r.refs.map((x) => [x.artefact_id, x.pointer])).toEqual([["abc123", "/results/0/per_topic/0/measured"], ["abc123", "/results/0/per_topic/0/limit"], ["abc123", "/duration_s"]]);
  });
  // every way an agent could slip a quantity in without a reference
  const bare = ["0.85", "85%", "85 %", "1,5 ms", "-3 frames", "2e5", "x2 slower", "v1.2", "`0.85`", "15fps", "at 15 Hz", "the 3rd frame", "(42)", "8.5 %"];
  for (const b of bare)
    it(`rejects the bare number in "${b}"`, () => {
      const r = resolveRefs(`The latency on C3 is ${b} for REQ-LAT-01.`, arts);
      expect(r.ok).toBe(false);
      expect(r.problems.every((p) => p.kind === "bare-number")).toBe(true);
      expect(r.problems.length).toBeGreaterThan(0);
    });
  it("accepts identifiers that carry digits but are not quantities", () => {
    const r = resolveRefs("C3 groups F1 and REQ-CLK-01 (STD-04, Phase 0b, gate G2, agent A6, defect D1, question Q2) on `/cam_down/points` and `REQ-CON-01`.", arts);
    expect(r.problems).toEqual([]);
  });
  it("rejects unknown artefacts, missing pointers, non-values and bad formats", () => {
    const r = resolveRefs("{{ev:nope#/x}} {{ev:report-strict#/results/9/x}} {{ev:report-strict#/results}} {{ev:report-strict#/results/0/summary|pct}} {{ev:report-strict#/duration_s|furlongs}}", arts);
    expect(r.problems.map((p) => p.kind)).toEqual(["unknown-artefact", "bad-pointer", "not-a-value", "bad-format", "bad-format"]);
  });
  it("implements RFC 6901 escapes", () => {
    expect(jsonPointer({ "a/b": { "~k": 1 } }, "/a~1b/~0k")).toEqual({ found: true, value: 1 });
    expect(jsonPointer([1, 2], "/01").found).toBe(false);
  });
});

describe("requirement lint (STD-03)", () => {
  it("finds no error in the shipped thresholds file", () => {
    const f = lintThresholds(parseThresholds(readFileSync("config/thresholds.yaml", "utf8")));
    expect(f).toEqual([]);
  });
  it("catches a strict limit looser than derived, a missing parameter and a duplicate", () => {
    const cfg = parseThresholds(readFileSync("config/thresholds.yaml", "utf8"));
    const lat = cfg.requirements.find((r) => r.id === "REQ-LAT-01")!;
    lat.strict = { ...lat.strict, p95_ms: 1e6 };
    const rate = cfg.requirements.find((r) => r.kind === "rate_min")!;
    delete rate.derived.min_hz;
    cfg.requirements.push({ ...cfg.requirements.find((r) => r.id === "REQ-CON-01")!, id: "REQ-CON-02" });
    const rules = lintThresholds(cfg).map((f) => `${f.id}:${f.rule}`);
    expect(rules).toEqual(expect.arrayContaining(["REQ-LAT-01:profile-order", `${rate.id}:missing-param`, "REQ-CON-02:duplicate"]));
  });
  it("judges free-text requirements the way the challenge asks", () => {
    const f = lintText(splitText(`REQ-LAT-09: The component shall publish depth within 100 ms of the input image.
REQ-X: The output should be fast and robust.
The system must process frames at 15 Hz and must not drop more than 1% of frames.
REQ-RATE-02 Depth shall be published at 15.
REQ-RATE-02 Depth trebuie publicată suficient de repede.`));
    const by = (id: string) => f.filter((x) => x.id === id).map((x) => `${x.severity}:${x.rule}`);
    expect(by("REQ-LAT-09")).toEqual([]);
    expect(by("REQ-X")).toEqual(expect.arrayContaining(["error:no-number", "error:vague-word", "warning:no-shall"]));
    expect(by("line 3")).toEqual(expect.arrayContaining(["error:id-missing", "warning:compound"]));
    expect(by("REQ-RATE-02")).toEqual(expect.arrayContaining(["error:no-unit", "error:vague-word", "error:duplicate-id"]));
    expect(candidateKinds("Depth shall be published at 15 Hz")).toContain("rate_min");
  });
  it("accepts a unit a few words after the number (found by GS-E)", () => {
    const f = lintText(splitText("REQ-UP-02: The point cloud shall not contain more than 5 consecutive frames with identical content."));
    expect(f.map((x) => x.rule)).not.toContain("no-unit");
    expect(lintText(splitText("REQ-UP-10: Depth shall be published at 15.")).map((x) => x.rule)).toContain("no-unit");
  });
});

import { pixelReader, pixelValue, type RosImage } from "../../src/core/image";
describe("pixelReader (hot loop) equals pixelValue", () => {
  const mk = (encoding: string, bytes: number, ch: number, be = false): RosImage => {
    const w = 7, h = 5;
    const data = new Uint8Array(w * h * bytes * ch + 3);
    for (let i = 0; i < data.length; i++) data[i] = (i * 37 + 11) & 255;
    return { width: w, height: h, encoding, step: w * bytes * ch, is_bigendian: be ? 1 : 0, data } as unknown as RosImage;
  };
  for (const [enc, b, ch, be] of [["mono8", 1, 1], ["rgb8", 1, 3], ["16UC1", 2, 1], ["16UC1", 2, 1, true], ["mono16", 2, 1], ["32FC1", 4, 1], ["bgra8", 1, 4]] as Array<[string, number, number, boolean?]>)
    it(`${enc}${be ? " big-endian" : ""}`, () => {
      const img = mk(enc, b, ch, be);
      for (const c of ch > 1 ? [0, 1] : [0]) {
        const px = pixelReader(img, c);
        for (let y = 0; y <= img.height; y++) for (let x = 0; x <= img.width + 1; x++) expect(Object.is(px(x, y), pixelValue(img, x, y, c))).toBe(true);
        expect(Object.is(px(2.5, 1), pixelValue(img, 2.5, 1, c))).toBe(true);
      }
    });
});
