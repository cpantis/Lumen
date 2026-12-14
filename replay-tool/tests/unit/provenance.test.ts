/** Versioned artefacts: content id independent of key order and of generated_at. */
import { describe, expect, it } from "vitest";
import { canonicalJson, contentId, seal } from "../../src/core/provenance";
import { toJUnit } from "../../src/core/junit";

const prov = { tool: "t", tool_version: "1", code_commit: "abc", runtime: "node", core_libraries: "x" };

describe("provenance", () => {
  it("canonical JSON sorts keys recursively and keeps array order", () => {
    expect(canonicalJson({ b: 1, a: { d: [2, 1], c: null } })).toBe('{"a":{"c":null,"d":[2,1]},"b":1}');
  });
  it("id ignores generated_at and key order, changes with content", () => {
    const x = seal("lumen.report/v1", prov, { generated_at: "2026-01-01", v: 1, w: 2 });
    const y = seal("lumen.report/v1", prov, { w: 2, v: 1, generated_at: "2027-05-05" });
    const z = seal("lumen.report/v1", prov, { w: 3, v: 1, generated_at: "2026-01-01" });
    expect(x.id).toBe(y.id);
    expect(x.id).not.toBe(z.id);
    expect(contentId(x)).toBe(x.id);
  });
  it("id changes with provenance (other commit = other artefact)", () => {
    expect(seal("s/v1", prov, { v: 1 }).id).not.toBe(seal("s/v1", { ...prov, code_commit: "def" }, { v: 1 }).id);
  });
});

describe("junit", () => {
  it("writes failures, skips and escapes XML", () => {
    const xml = toJUnit([
      {
        tool: "t", file: "f<1>.mcap", sha256: "s", profile: "derived", generated_at: "",
        results: [
          { requirement: "R1", title: "a & b", verdict: "FAIL", summary: "1/2 PASS", safety: true },
          { requirement: "R2", title: "c", verdict: "N/A", summary: "no topic", safety: false },
          { requirement: "R3", title: "d", verdict: "PASS", summary: "ok", safety: false },
        ],
        failures: [{ requirement: "R1", topic: "/x", t_start_ns: "1", t_end_ns: "2", t_start_rel_s: 1.5, measured: 3, limit: 2, message: "gap > limit" }],
      },
    ]);
    expect(xml).toContain('tests="3" failures="1" skipped="1"');
    expect(xml).toContain("R1 [safety] a &amp; b");
    expect(xml).toContain("/x @ 1.5 s: gap &gt; limit");
    expect(xml).toContain("f&lt;1&gt;.mcap");
  });
});
