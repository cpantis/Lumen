/**
 * Deterministic tools for people and agents (same core as the app). JSON on stdout.
 *
 *   npm run tool -- kinds                               (the check-kind catalogue with parameter schemas)
 *   npm run tool -- lint-thresholds [config/thresholds.yaml]
 *   npm run tool -- lint-text requirements.txt          (one requirement per line, "REQ-…: text")
 *   npm run tool -- resolve text.md name=artefact.json [name2=other.json …]
 *
 * Exit code: 0 = no error finding, 1 = at least one error (lint) or unresolved text (resolve),
 * 2 = usage error.
 */
import { readFileSync } from "node:fs";
import { resolveRefs, type Artefact } from "../src/core/evidence-ref";
import { lintText, lintThresholds, splitText } from "../src/core/reqlint";
import { CHECK_KIND_SCHEMAS, parseThresholds } from "../src/core/requirements";

const [cmd, ...rest] = process.argv.slice(2);
const usage = () => {
  console.error("Usage: npm run tool -- kinds | lint-thresholds [file] | lint-text file | resolve text.md name=artefact.json …");
  process.exit(2);
};
const print = (o: unknown) => console.log(JSON.stringify(o, null, 2));

if (cmd === "kinds") {
  print(JSON.parse(JSON.stringify(CHECK_KIND_SCHEMAS, (_k, v) => (v === Infinity ? "none" : v))));
} else if (cmd === "lint-thresholds") {
  let cfg;
  try {
    cfg = parseThresholds(readFileSync(rest[0] ?? "config/thresholds.yaml", "utf8"));
  } catch (e) {
    print({ ok: false, findings: [{ id: "(file)", severity: "error", rule: "parse", message: (e as Error).message }] });
    process.exit(1);
  }
  const findings = lintThresholds(cfg);
  print({ ok: !findings.some((f) => f.severity === "error"), findings });
  process.exit(findings.some((f) => f.severity === "error") ? 1 : 0);
} else if (cmd === "lint-text" && rest[0]) {
  const findings = lintText(splitText(readFileSync(rest[0], "utf8")));
  print({ ok: !findings.some((f) => f.severity === "error"), findings });
  process.exit(findings.some((f) => f.severity === "error") ? 1 : 0);
} else if (cmd === "resolve" && rest[0]) {
  const arts: Record<string, Artefact> = {};
  for (const a of rest.slice(1)) {
    const m = /^([A-Za-z0-9_.-]+)=(.+)$/.exec(a);
    if (!m) usage();
    const body = JSON.parse(readFileSync(m![2], "utf8"));
    arts[m![1]] = { id: typeof body?.id === "string" ? body.id : undefined, body };
  }
  const r = resolveRefs(readFileSync(rest[0], "utf8"), arts);
  print(r);
  process.exit(r.ok ? 0 : 1);
} else usage();
