/**
 * JUnit XML from a test report, for CI systems (GitHub Actions, GitLab, Jenkins).
 *
 * One <testsuite> per profile, one <testcase> per requirement. FAIL → <failure> with the
 * summary and the first located violations; N/A → <skipped>. Safety-critical
 * requirements are marked in the test name, so a CI view shows them at a glance.
 */
import type { TestReport } from "./requirements";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function toJUnit(reports: TestReport[], maxViolations = 10): string {
  const suites = reports.map((r) => {
    const failures = r.results.filter((x) => x.verdict === "FAIL").length;
    const skipped = r.results.filter((x) => x.verdict === "N/A").length;
    const cases = r.results.map((x) => {
      const name = `${x.requirement}${x.safety ? " [safety]" : ""} ${x.title}`;
      const open = `    <testcase classname="stamptrace.${esc(String(r.profile))}" name="${esc(name)}">`;
      if (x.verdict === "PASS") return `${open}</testcase>`;
      if (x.verdict === "N/A") return `${open}<skipped message="${esc(x.summary)}"/></testcase>`;
      const v = r.failures.filter((f) => f.requirement === x.requirement);
      const lines = v.slice(0, maxViolations).map((f) => `${f.topic} @ ${f.t_start_rel_s ?? "?"} s: ${f.message}`);
      if (v.length > maxViolations) lines.push(`… and ${v.length - maxViolations} more`);
      return `${open}\n      <failure message="${esc(x.summary)}">${esc(lines.join("\n"))}</failure>\n    </testcase>`;
    });
    return `  <testsuite name="stamptrace ${esc(String(r.profile))} · ${esc(r.file)}" tests="${r.results.length}" failures="${failures}" skipped="${skipped}">\n${cases.join("\n")}\n  </testsuite>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<testsuites>\n${suites.join("\n")}\n</testsuites>\n`;
}
