/**
 * Review view of a run's package (the minimal approval UI of Phase 1): what each gate asks a
 * human to decide, with the evidence next to it. Every quantity shown here is rendered from an
 * evidence reference or copied from a core artefact; nothing is typed by an agent.
 */
import type { Run } from "./orchestrator";
import { resolveRefs } from "../core/evidence-ref";

export function renderMarkdown(p: any, run: Run): string {
  const L: string[] = [];
  const refsOut = (t: string, input: unknown = p.a8_input) => resolveRefs(t, { input: { body: input } }).rendered;
  L.push(`# StampTrace run ${run.id}`, "", `Recording: \`${p.recording}\` · LLM: ${run.llm.kind}:${run.llm.model} · status: **${run.status}**`, "");
  L.push("## Gates", "", "| Gate | Status | Subject | Decided by |", "|---|---|---|---|");
  for (const [g, s] of Object.entries(run.gates) as Array<[string, any]>) L.push(`| ${g} | ${s.status} | ${s.what} | ${s.by ?? ""}${s.note ? ` (${s.note})` : ""} |`);
  if (p.contract) {
    L.push("", "## G1 · Topic contract (A1)", "", "| Topic | Role | FOV | Changed | Reason |", "|---|---|---|---|---|");
    for (const r of p.contract.roles) L.push(`| \`${r.topic}\` | ${r.role} | ${r.fov} | ${r.changed ? "**yes**" : ""} | ${r.reason} |`);
    for (const x of p.contract.anomalies) L.push(`- anomaly (${x.kind}) \`${x.topic}\`: ${x.text}`);
  }
  if (p.reqOut) {
    L.push("", "## G2 · Uploaded requirements (A2)", "", "| Source | Decision | Id | Kind | Params | Question / issues |", "|---|---|---|---|---|---|");
    for (const r of p.reqOut.requirements) L.push(`| ${r.source_id}: ${r.source_text.replace(/\|/g, "\\|")} | **${r.decision}** | ${r.id} | ${r.kind} | ${r.params.map((x: any) => `${x.name}=${x.value}`).join(", ")} | ${[r.question, ...r.issues.map((i: any) => `${i.rule}`)].filter(Boolean).join("; ")} |`);
  }
  if (p.quals?.length) {
    L.push("", "## Test qualification (fault injection)", "", "| Test | Status | Clean PASS | Deterministic | Caught | Missed | Reasons |", "|---|---|---|---|---|---|---|");
    for (const q of p.quals) L.push(`| ${q.test_case_id} | **${q.status}** | ${q.clean_pass ? "yes" : "no"} | ${q.deterministic ? "yes" : "no"} | ${q.faults_caught.join(", ")} | ${q.faults_missed.join(", ")} | ${q.reasons.join("; ").replace(/\s+/g, " ").replace(/\|/g, "\\|").slice(0, 300)} |`);
  }
  if (p.coverage) {
    const gaps = p.coverage.links.filter((l: any) => l.coverage !== "full");
    L.push("", `## Coverage (A3)`, "", `${p.coverage.links.length - gaps.length} of ${p.coverage.links.length} requirements fully covered by qualified tests.`);
    for (const l of gaps) L.push(`- ${l.requirement_id}: ${l.coverage} (${l.note})`);
    for (const f of p.coverage.test_findings) L.push(`- test ${f.test_case_id}: ${f.problem}`);
  }
  if (p.consistency) {
    L.push("", "## Consistency depth ↔ point cloud (A4)", "");
    for (const r of p.consistency.results) L.push(`- ${r.fov}: **${r.verdict}**`);
    L.push("", `Confidence: ${refsOut(p.consistency.confidence_statement, p.a4_input)}`);
  }
  if (p.safety) {
    const n = (c: string) => p.safety.classes.filter((x: any) => x.class === c).length;
    L.push("", "## Safety classes (A5)", "", `${n("Safety-critical")} Safety-critical, ${n("Important")} Important, ${n("Nice-to-have")} Nice-to-have.`);
    for (const sp of p.safety.strict_proposals) L.push(`- strict proposal ${sp.id}.${sp.param} = ${sp.value} (${sp.justification_ref}): ${refsOut(sp.reason, p.a5_input)}`);
  }
  if (p.triage) {
    L.push("", "## G3 · Triage (A6)", "", "| Cluster | Window (s) | Requirements | Topics | Category | Reason | Question |", "|---|---|---|---|---|---|---|");
    for (const d of p.triage.decisions) {
      const c = p.clusters.find((k: any) => k.id === d.cluster);
      L.push(`| ${d.cluster}${c.safety ? " (safety)" : ""} | ${c.persistent ? "whole recording" : `${c.start_s.toFixed(2)}–${c.end_s.toFixed(2)}`} | ${c.requirements.join(", ")} | ${c.topics.map((t: string) => `\`${t}\``).join(", ")} | **${d.category}**${d.duplicate_of ? ` = ${d.duplicate_of}` : ""} | ${d.reason.replace(/\{\{ev:[^}]*\}\}/g, c.origin_reason)} | ${d.question ? `${d.question} (yes → ${d.question_if_yes}; no → ${d.question_if_no})` : ""} |`);
    }
  }
  if (p.questions?.questions?.length) {
    L.push("", "## Questions for the developers (A8)", "");
    for (const q of p.questions.questions) L.push(`- **${q.id}** (${q.priority}) ${refsOut(q.text)} – why: ${refsOut(q.why)} – ${q.branches.map((b: any) => `${b.answer} → ${b.consequence}`).join("; ")} – links: ${q.links.join(", ")}`);
    L.push("", "Record an answer with `answer <run> <Q> --answer <text> --by <name>`.");
  }
  if (p.plan?.length) {
    L.push("", `## G4 · Tracker plan (component ${p.component}${p.component_version ? ` ${p.component_version}` : ""})`, "", "| Cluster | Action | Target | Severity | Reason |", "|---|---|---|---|---|");
    for (const it of p.plan) L.push(`| ${it.cluster} | **${it.action}**${it.possible_duplicate_of ? " ⚠ possible duplicate" : ""} | ${it.target ?? ""} | ${it.severity} | ${it.reason.replace(/\|/g, "\\|")} |`);
    L.push("", "Reject single items with `approve <run> G4 --by <name> --reject C3,C5`.");
  }
  if (run.published?.length) {
    L.push("", "## Published", "");
    for (const x of run.published) L.push(`- ${x.cluster}: ${x.action}${x.issue ? ` → ${x.issue}` : ""} (${x.note})`);
  }
  if (p.issues) {
    L.push("", "## G4 · Issues (A7, reviewed by A9)", "");
    for (const x of p.issues) {
      if (!x.rendered) {
        L.push(`### ${x.cluster} · ${x.status}${x.of ? ` of ${x.of}` : ""}`, "");
        continue;
      }
      const r = x.rendered;
      L.push(`### ${x.cluster} · ${x.status} · ${r.severity}`, "", `**${r.title}**`, "", r.summary, "", `- Expected: ${r.expected}`, `- Actual: ${r.actual}`, `- ${r.impact}`, `- Severity rationale: ${r.severity_rationale}`, `- Deep link: ${x.deep_link}`, "", r.steps, "");
      if (x.review) L.push(`Review: **${x.review.verdict}**${x.review.findings.length ? ` – ${x.review.findings.map((f: any) => `${f.standard} ${f.location}: ${f.problem}`).join("; ")}` : ""}`, "");
    }
  }
  return L.join("\n") + "\n";
}
