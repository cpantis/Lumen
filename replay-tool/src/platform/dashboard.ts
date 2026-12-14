/**
 * Phase 3 – version dashboard for one component: requirement verdicts per version (over all
 * finished runs of that version), the worst measured value per requirement and version
 * (the trend), and the tracker's view per version (new issues, occurrences, regressions).
 * Data first (`lumen.dashboard/v1`, JSON), then a static HTML page that needs no server.
 */
import type { Store } from "./store";
import type { Tracker } from "./tracker";
import { compareVersions } from "./reconcile";

interface PkgVerdict {
  id: string;
  title: string;
  safety: boolean;
  verdict: string;
  violations: number;
  per_topic: Array<{ topic: string; verdict: string; measured: number; limit: number; unit: string; note?: string }>;
}

export interface DashboardCell {
  runs: number;
  pass: number;
  fail: number;
  /** worst measured value over the runs (the one furthest beyond, or closest to, the limit) */
  worst?: { measured: number; limit: number; unit: string; topic: string; run: string; note?: string };
}

export interface DashboardData {
  schema: "lumen.dashboard/v1";
  component: string;
  generated_at: string;
  versions: string[];
  runs_per_version: Record<string, number>;
  requirements: Array<{ id: string; title: string; safety: boolean; cells: Record<string, DashboardCell> }>;
  issues_per_version: Record<string, { new: number; occurrences: number; regressions: number }>;
  open_issues: number;
}

const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
/** how far a measurement is beyond its limit, relative to it (> 0 = violates), for either direction */
function excess(m: number, limit: number, failing: boolean): number {
  const d = Math.abs(m - limit) / (Math.abs(limit) || 1);
  return failing ? d : -d;
}

export async function buildDashboard(store: Store, component: string, tracker?: Tracker): Promise<DashboardData> {
  const runs = store
    .listRuns()
    .map((id) => store.loadRun<any>(id))
    .filter((r) => r.status === "done" && (r.config.component ?? "default") === component && r.package_id && store.has(r.package_id));
  const byVersion = new Map<string, any[]>();
  for (const r of runs) {
    const v = r.config.component_version || "unversioned";
    byVersion.set(v, [...(byVersion.get(v) ?? []), r]);
  }
  const versions = [...byVersion.keys()].sort(compareVersions);
  const reqs = new Map<string, { id: string; title: string; safety: boolean; cells: Record<string, DashboardCell> }>();
  const worstE = new Map<DashboardCell, number>();
  for (const v of versions) {
    for (const r of byVersion.get(v)!) {
      const verdicts: PkgVerdict[] = (store.get<any>(r.package_id).payload.verdicts ?? []) as PkgVerdict[];
      for (const q of verdicts) {
        const row = reqs.get(q.id) ?? { id: q.id, title: q.title, safety: q.safety, cells: {} };
        reqs.set(q.id, row);
        const cell = (row.cells[v] ??= { runs: 0, pass: 0, fail: 0 });
        cell.runs++;
        if (q.verdict === "PASS") cell.pass++;
        else if (q.verdict === "FAIL") cell.fail++;
        for (const t of q.per_topic) {
          if (!finite(t.measured) || !finite(t.limit)) continue;
          const e = excess(t.measured, t.limit, t.verdict === "FAIL");
          if (!cell.worst || e > (worstE.get(cell) ?? -Infinity)) {
            cell.worst = { measured: t.measured, limit: t.limit, unit: t.unit, topic: t.topic, run: r.id, ...(t.note ? { note: t.note } : {}) };
            worstE.set(cell, e);
          }
        }
      }
    }
  }
  const issues_per_version: DashboardData["issues_per_version"] = Object.fromEntries(versions.map((v) => [v, { new: 0, occurrences: 0, regressions: 0 }]));
  let open_issues = 0;
  if (tracker) {
    for (const i of await tracker.list(component)) {
      if (i.state === "open") open_issues++;
      // order-independent: an issue is "new" in the oldest version it occurs in, whatever the processing order
      const vs = i.occurrences.map((o) => o.component_version || "unversioned");
      const first = [...vs].sort(compareVersions)[0];
      let counted = false;
      for (const v of vs) {
        const slot = (issues_per_version[v] ??= { new: 0, occurrences: 0, regressions: 0 });
        if (v === first && !counted) {
          slot.new++;
          counted = true;
        } else slot.occurrences++;
      }
      for (const c of i.comments) {
        const m = c.text.startsWith("Regression:") ? c.text.match(/\(component (\S+), run /) : null;
        if (m && issues_per_version[m[1]]) issues_per_version[m[1]].regressions++;
      }
    }
  }
  return {
    schema: "lumen.dashboard/v1",
    component,
    generated_at: new Date().toISOString(),
    versions,
    runs_per_version: Object.fromEntries(versions.map((v) => [v, byVersion.get(v)!.length])),
    requirements: [...reqs.values()].sort((a, b) => a.id.localeCompare(b.id)),
    issues_per_version,
    open_issues,
  };
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const num = (x: number) => (Number.isInteger(x) ? String(x) : Math.abs(x) >= 100 ? x.toFixed(0) : Math.abs(x) >= 1 ? x.toFixed(2) : x.toPrecision(2));

/** Static HTML: status matrix (symbol + word + colour, never colour alone), then the tracker table. */
export function renderDashboardHtml(d: DashboardData): string {
  const head = d.versions.map((v) => `<th scope="col">${esc(v)}<br><span class="sub">${d.runs_per_version[v]} run${d.runs_per_version[v] === 1 ? "" : "s"}</span></th>`).join("");
  const rows = d.requirements
    .map((r) => {
      const cells = d.versions
        .map((v) => {
          const c = r.cells[v];
          if (!c) return `<td class="na">–</td>`;
          const state = c.fail ? "fail" : c.pass === c.runs ? "pass" : "na";
          const word = c.fail ? `✗ FAIL ${c.fail}/${c.runs}` : c.pass === c.runs ? "✓ PASS" : "N/A";
          const w = c.worst ? `${num(c.worst.measured)} ${esc(c.worst.unit)} (limit ${num(c.worst.limit)})${c.worst.note ? `; ${esc(c.worst.note)}` : ""}` : "";
          const tip = c.worst ? `${esc(r.id)} on ${esc(v)}: worst ${w} on ${esc(c.worst.topic)}, run ${esc(c.worst.run)}` : `${esc(r.id)} on ${esc(v)}`;
          return `<td class="${state}" title="${tip}"><span class="dot" aria-hidden="true"></span>${word}${w ? `<div class="sub">${w}</div>` : ""}</td>`;
        })
        .join("");
      return `<tr><th scope="row">${esc(r.id)}${r.safety ? ' <span class="tag">safety</span>' : ""}<div class="sub">${esc(r.title)}</div></th>${cells}</tr>`;
    })
    .join("\n");
  const irows = d.versions.map((v) => {
    const i = d.issues_per_version[v] ?? { new: 0, occurrences: 0, regressions: 0 };
    return `<tr><th scope="row">${esc(v)}</th><td>${i.new}</td><td>${i.occurrences}</td><td>${i.regressions}</td></tr>`;
  });
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>StampTrace · ${esc(d.component)} by version</title>
<style>
:root{--surface:#ffffff;--ink:#1f1f1f;--muted:#5e5e5e;--rule:#e2e2e2;--good:#0aac23;--critical:#dc3c3d;--good-text:#006c10;--critical-text:#b3261e}
@media (prefers-color-scheme:dark){:root{--surface:#191919;--ink:#ececec;--muted:#a6a6a6;--rule:#333;--good-text:#53c556;--critical-text:#ff8a80}}
body{margin:0;padding:24px;background:var(--surface);color:var(--ink);font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif}
h1{font-size:20px;margin:0 0 4px}h2{font-size:16px;margin:28px 0 8px}.sub{color:var(--muted);font-size:12px;font-weight:400}
table{border-collapse:collapse;min-width:480px}th,td{border-bottom:1px solid var(--rule);padding:8px 12px;text-align:left;vertical-align:top}
thead th{font-weight:600}td.pass{color:var(--good-text)}td.fail{color:var(--critical-text);font-weight:600}td.na{color:var(--muted)}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px;background:var(--muted)}td.pass .dot{background:var(--good)}td.fail .dot{background:var(--critical)}
.tag{font-size:11px;border:1px solid var(--rule);border-radius:4px;padding:0 4px;color:var(--muted)}
</style></head><body>
<h1>${esc(d.component)} · requirements by version</h1>
<div class="sub">${d.versions.length} versions · ${Object.values(d.runs_per_version).reduce((a, b) => a + b, 0)} finished runs · ${d.open_issues} open issues · generated ${esc(d.generated_at.slice(0, 16).replace("T", " "))} UTC · values under a verdict: the worst measurement of that version and its limit</div>
<h2>Verdicts</h2>
<table><thead><tr><th scope="col">Requirement</th>${head}</tr></thead><tbody>
${rows}
</tbody></table>
<h2>Tracker</h2>
<table><thead><tr><th scope="col">Version</th><th scope="col">New issues</th><th scope="col">Occurrences of known issues</th><th scope="col">Regressions reopened</th></tr></thead><tbody>
${irows.join("\n")}
</tbody></table>
</body></html>
`;
}
