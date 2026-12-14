/**
 * Requirements & tests (2.4): Derived / Strict profiles from one YAML source of truth,
 * PASS/FAIL per requirement with evidence and every violation (click → jump),
 * report import (markers on the timeline), report comparison, cross-validation of
 * metrics against external test scripts, exports.
 */
import { ChevronDown, ChevronRight, Download, RefreshCw, Upload } from "lucide-react";
import { Fragment, useMemo, useState } from "react";
import { download, toMarkdownTable } from "../core/inventory";
import { buildMetrics, crossCheck, type CrossCheckRow, type MetricsFile } from "../core/metrics";
import { compareReports, dumpThresholds, parseReport, regenerateDerived, toReport, type TestReport } from "../core/requirements";
import { DEFAULT_THRESHOLDS_TEXT, jumpTo, results, roles, setThresholdsText } from "../state/actions";
import { app, toast, useApp } from "../state/store";
import { sealExport, TOOL_ID, traceLine } from "../state/trace";
import { clusterViolations, type ViolationCluster } from "../core/cluster";
import { issueDraft } from "../core/evidence";
import { lintThresholds } from "../core/reqlint";
import { FileButton, fmt, Section, StatusBadge, verdictKind } from "../ui/primitives";
import { tr, trCore, trField } from "../i18n";

function ResultsTable({ profile }: { profile: "derived" | "strict" }) {
  const s = useApp((st) => st);
  const res = results(profile, s);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="table-wrap" tabIndex={0}>
      <table className="t">
        <thead>
          <tr><th /><th>{tr("ID")}</th><th>{tr("Cerință")}</th><th>{tr("Verdict")}</th><th>{tr("Siguranță")}</th><th>{tr("Parametri")}</th><th>{tr("Rezumat")}</th></tr>
        </thead>
        <tbody>
          {res.map((r) => (
            <Fragment key={r.id}>
              <tr className="clickable" onClick={() => setOpen(open === r.id ? null : r.id)}>
                <td>
                  <button className="btn icon sm ghost" aria-expanded={open === r.id} aria-label={`Detalii ${r.id}`} onClick={(e) => (e.stopPropagation(), setOpen(open === r.id ? null : r.id))}>
                    {open === r.id ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  </button>
                </td>
                <td className="mono">{r.id}</td>
                <td>{trField(r.title_ro ?? r.title, r.title)}</td>
                <td><StatusBadge kind={verdictKind(r.verdict)} /></td>
                <td>{r.safety ? <span className="badge warn">{tr("siguranță")}</span> : <span className="muted small">{tr("util")}</span>}</td>
                <td className="mono small">{Object.entries(r.params).map(([k, v]) => `${k}=${v}`).join(" ")}</td>
                <td className="small">{trCore(r.summary)}</td>
              </tr>
              {open === r.id && (
                <tr>
                  <td />
                  <td colSpan={6}>
                    <p className="small"><b>{tr("Verificare:")}</b> {r.verification}<br /><b>{tr("Justificare:")}</b> {r.rationale}</p>
                    <table className="t" style={{ marginBottom: 12 }}>
                      <thead><tr><th>{tr("Topic / pereche")}</th><th>{tr("Verdict")}</th><th className="num">{tr("Măsurat")}</th><th className="num">{tr("Limită")}</th><th>{tr("Unitate")}</th><th>{tr("Notă")}</th></tr></thead>
                      <tbody>
                        {r.perTopic.map((p) => (
                          <tr key={p.topic}><td className="mono small">{p.topic}</td><td><StatusBadge kind={verdictKind(p.verdict)} /></td><td className="num">{fmt.n(p.measured, 3)}</td><td className="num">{fmt.n(p.limit, 3)}</td><td className="small">{p.unit}</td><td className="small">{trCore(p.note ?? "")}</td></tr>
                        ))}
                      </tbody>
                    </table>
                    {r.violations.length > 0 && (
                      <>
                        <h4>Violations ({r.violations.length}) — click to jump in the replay</h4>
                        <div className="table-wrap" tabIndex={0} style={{ maxHeight: 260 }}>
                          <table className="t">
                            <thead><tr><th>{tr("Unde")}</th><th>{tr("Topic")}</th><th className="num">{tr("Măsurat")}</th><th className="num">{tr("Limită")}</th><th>{tr("Cu cât / detalii")}</th></tr></thead>
                            <tbody>
                              {r.violations.slice(0, 500).map((v, i) => (
                                <tr key={i} className="clickable" onClick={() => jumpTo(v.startNs, [v.topic.split(" → ").pop()!])}>
                                  <td className="num">{fmt.s(v.startNs)}{v.endNs > v.startNs ? ` → ${fmt.s(v.endNs)}` : ""}</td>
                                  <td className="mono small">{v.topic}</td>
                                  <td className="num">{fmt.n(v.measured, 3)} {v.unit}</td>
                                  <td className="num">{fmt.n(v.limit, 3)}</td>
                                  <td className="small">{v.message}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </>
                    )}
                  </td>
                </tr>
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CompareReports() {
  const s = useApp((st) => st);
  const a = s.analysis!;
  const options = useMemo(() => {
    const own: Array<{ name: string; report: TestReport }> = (["derived", "strict"] as const).map((p) => ({ name: `app · ${p === "derived" ? "Derived" : "Strict"}`, report: toReport(a, results(p, s), p, TOOL_ID) }));
    const imported = s.reports.filter((r) => Array.isArray((r.raw as TestReport)?.results)).map((r) => ({ name: `imported · ${r.name}`, report: r.raw as TestReport }));
    return [...own, ...imported];
  }, [a, s]);
  const [ia, setIa] = useState(0);
  const [ib, setIb] = useState(1);
  const diff = options[ia] && options[ib] ? compareReports(options[ia].report, options[ib].report) : [];
  return (
    <>
      <div className="row wrap" style={{ marginBottom: 8 }}>
        <select className="input" value={ia} onChange={(e) => setIa(+e.target.value)} aria-label={tr("Raport A")}>{options.map((o, i) => <option key={i} value={i}>{o.name}</option>)}</select>
        <span>⇄</span>
        <select className="input" value={ib} onChange={(e) => setIb(+e.target.value)} aria-label={tr("Raport B")}>{options.map((o, i) => <option key={i} value={i}>{o.name}</option>)}</select>
        <span className="muted small">{diff.filter((d) => d.changed).length} requirements change verdict</span>
      </div>
      <div className="table-wrap" tabIndex={0} style={{ maxHeight: 360 }}>
        <table className="t">
          <thead><tr><th>{tr("Cerință")}</th><th>{tr("Titlu")}</th><th>A</th><th>B</th><th>{tr("Schimbare")}</th></tr></thead>
          <tbody>
            {diff.map((d) => (
              <tr key={d.requirement} style={d.changed ? { outline: "1px solid var(--warn)" } : undefined}>
                <td className="mono">{d.requirement}</td>
                <td>{d.title}</td>
                <td>{d.a === "—" ? "—" : <StatusBadge kind={verdictKind(d.a)} />}</td>
                <td>{d.b === "—" ? "—" : <StatusBadge kind={verdictKind(d.b)} />}</td>
                <td>{d.changed ? <span className="badge warn">{d.a} → {d.b}</span> : <span className="muted small">{tr("identic")}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function CrossCheck() {
  const a = useApp((st) => st.analysis)!;
  const [rows, setRows] = useState<CrossCheckRow[]>();
  const [name, setName] = useState("");
  const [tol, setTol] = useState(1);
  const mine = useMemo(() => buildMetrics(a, TOOL_ID), [a]);
  return (
    <>
      <p className="muted small">
        {tr("Importă")} <code>metrics.json</code> {tr("produs de scripturile de test (același format ca")} <code>npm run metrics</code>{tr("). Aplicația compară fiecare metrică cu propriul calcul, în toleranța aleasă — dovada că aplicația și testele măsoară același lucru.")}
      </p>
      <div className="row wrap" style={{ marginBottom: 8 }}>
        <FileButton accept=".json" onText={(text, n) => { setRows(crossCheck(mine, JSON.parse(text) as MetricsFile, tol / 100)); setName(n); }} tip="Import the metrics.json of the test scripts">
          <Upload size={14} /> {tr("Importă metrics.json")}
        </FileButton>
        <button className="btn sm" onClick={() => download("metrics.json", JSON.stringify(sealExport("lumen.metrics/v1", mine as unknown as Record<string, unknown>), null, 2), "application/json")}><Download size={14} /> {tr("metrics.json (aplicație)")}</button>
        <label className="row small">{tr("toleranță relativă")} <input className="input mono" type="number" min={0} step={0.1} value={tol} onChange={(e) => setTol(+e.target.value)} style={{ width: 70 }} /> %</label>
        {rows && <span className={`badge ${rows.every((r) => r.ok) ? "ok" : "error"}`}>{rows.filter((r) => r.ok).length}/{rows.length} metrics agree</span>}
      </div>
      {rows && (
        <div className="table-wrap" tabIndex={0} style={{ maxHeight: 360 }}>
          <table className="t">
            <thead><tr><th>{tr("Cheie")}</th><th>{tr("Metrică")}</th><th className="num">{tr("Aplicație")}</th><th className="num">{name}</th><th className="num">|Δ|</th><th>{tr("Stare")}</th></tr></thead>
            <tbody>
              {[...rows].sort((x, y) => Number(x.ok) - Number(y.ok)).map((r, i) => (
                <tr key={i}><td className="mono small">{r.key}</td><td className="mono small">{r.metric}</td><td className="num">{r.app ?? "—"}</td><td className="num">{r.other ?? "—"}</td><td className="num">{fmt.n(r.diff, 4)}</td><td><StatusBadge kind={r.ok ? "pass" : "fail"} label={r.ok ? "agrees" : "differs"} /></td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/**
 * Candidate problems (UI-04): the violations of the active profile grouped by cause with
 * the same rule as the CLI (`clusters-<profile>.json`), each with its window, topics,
 * requirements, origin hint and the issue draft (evidence, repro steps, deep link).
 */
function CandidateProblems({ profile }: { profile: "derived" | "strict" }) {
  const s = useApp((st) => st);
  const a = s.analysis!;
  const res = results(profile, s);
  const clusters = useMemo(() => clusterViolations(a, res, roles(s)), [a, res, s]);
  const [open, setOpen] = useState<string | null>(null);
  const appUrl = typeof location !== "undefined" ? `${location.origin}${location.pathname}` : undefined;
  const draft = (c: ViolationCluster) => issueDraft(a, c, res, profile, { appUrl, speedOverride: s.speedOverride });
  const total = res.reduce((n, r) => n + r.violations.length, 0);
  const exportDrafts = () =>
    download(`issue-drafts-${profile}.json`, JSON.stringify(sealExport("lumen.issue-drafts/v1", { file: a.fileName, sha256: a.sha256, profile, drafts: clusters.map(draft) }), null, 2), "application/json");
  if (!clusters.length) return <p className="muted small">{tr("Nicio încălcare în acest profil.")}</p>;
  return (
    <>
      <div className="row wrap" style={{ marginBottom: 8 }}>
        <span className="small" data-testid="cluster-summary">{total} {tr("încălcări")} → {clusters.length} {tr("probleme candidate")}</span>
        <span className="spacer" />
        <button className="btn sm" onClick={exportDrafts}><Download size={14} /> issue-drafts-{profile}.json</button>
      </div>
      <div className="table-wrap" tabIndex={0}>
        <table className="t" data-testid="candidate-problems">
          <thead><tr><th /><th>{tr("ID")}</th><th className="num">{tr("Început")}</th><th className="num">{tr("Sfârșit")}</th><th>{tr("Cerințe")}</th><th>{tr("Topicuri")}</th><th className="num">{tr("Încălcări")}</th><th>{tr("Origine probabilă")}</th><th>{tr("Siguranță")}</th></tr></thead>
          <tbody>
            {clusters.map((c) => (
              <Fragment key={c.id}>
                <tr className="clickable" onClick={() => jumpTo(Math.round(c.start_s * 1e9), c.topics)}>
                  <td>
                    <button className="btn icon sm ghost" aria-expanded={open === c.id} aria-label={`${tr("Detalii")} ${c.id}`} onClick={(e) => (e.stopPropagation(), setOpen(open === c.id ? null : c.id))}>
                      {open === c.id ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    </button>
                  </td>
                  <td className="mono">{c.id}</td>
                  <td className="num">{c.start_s.toFixed(3)} s</td>
                  <td className="num">{c.end_s.toFixed(3)} s</td>
                  <td className="mono small">{c.requirements.join(", ")}</td>
                  <td className="mono small">{c.topics.join(", ")}</td>
                  <td className="num">{c.violations}</td>
                  <td className="small" title={c.origin_reason}>{c.origin_hint}{c.persistent ? ` · ${tr("persistent")}` : ""}</td>
                  <td>{c.safety ? <span className="badge warn">{tr("siguranță")}</span> : <span className="muted small">{tr("util")}</span>}</td>
                </tr>
                {open === c.id && (
                  <tr>
                    <td colSpan={9}>
                      <DraftDetails d={draft(c)} />
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function DraftDetails({ d }: { d: ReturnType<typeof issueDraft> }) {
  return (
    <div className="small" data-testid="issue-draft">
      <p><b>{tr("Origine")}:</b> {d.origin_reason}</p>
      <p><b>{tr("Pași de reproducere")}:</b></p>
      <ol>{d.repro.map((r, i) => <li key={i}>{r}</li>)}</ol>
      <p><b>{tr("Link")}:</b> <a href={d.deep_link}>{d.deep_link}</a></p>
      {d.open.length > 0 && (<><p><b>{tr("De decis de un om")}:</b></p><ul>{d.open.map((o, i) => <li key={i}>{o}</li>)}</ul></>)}
    </div>
  );
}

export function RequirementsView() {
  const s = useApp((st) => st);
  const a = s.analysis!;
  const [editing, setEditing] = useState(false);
  const counts = (p: "derived" | "strict") => {
    const r = results(p, s);
    return { pass: r.filter((x) => x.verdict === "PASS").length, fail: r.filter((x) => x.verdict === "FAIL").length, na: r.filter((x) => x.verdict === "N/A").length };
  };
  const cd = counts("derived"), cs = counts("strict");
  // a safety requirement whose selector matched no topic was verified by nothing (same rule as the CLI)
  const unverified = results(s.profile, s).filter((r) => r.safety && r.verdict === "N/A" && r.perTopic.length === 0);
  const lint = useMemo(() => (s.thresholds ? lintThresholds(s.thresholds) : []), [s.thresholds]);
  const exportReport = (p: "derived" | "strict") => download(`report-${p}.json`, JSON.stringify(sealExport("lumen.report/v1", toReport(a, results(p, s), p, TOOL_ID) as unknown as Record<string, unknown>), null, 2), "application/json");
  const exportMd = () => {
    const lines = (["derived", "strict"] as const).flatMap((p) => [
      `### Profile ${p === "derived" ? "Derived" : "Strict"}`,
      "",
      toMarkdownTable(results(p, s).map((r) => ({ id: r.id, title: r.title, verdict: r.verdict, safety: r.safety ? "yes" : "no", summary: r.summary })), [["id", "ID"], ["title", "Requirement"], ["verdict", "Verdict"], ["safety", "Safety"], ["summary", "Summary"]]),
      "",
    ]);
    download("test-results.md", [`## Test results — ${a.fileName}`, "", ...lines, `<sub>${traceLine()}</sub>`].join("\n"), "text/markdown");
  };

  return (
    <div className="view" id="main-content">
      <div className="view-title">
        <h2>{tr("Cerințe & teste")}</h2>
        <span className="sub">{tr("2.4 · aceleași praguri ca scripturile de test (config/thresholds.yaml) — o singură sursă de adevăr")}</span>
      </div>
      <div className="callout warn" role="note" data-testid="exploratory-note">
        The thresholds on this page are <b>exploratory proposals</b> (derived from this recording or from config/thresholds.yaml), not the project's requirements. To compare with the requirements of the Python test suite, import its YAML in Causality &amp; latency → Python test-suite metrics; StampTrace issues no PASS/FAIL of record.
      </div>
      {unverified.length > 0 && (
        <div className="callout error" role="alert" data-testid="unverified-safety">
          {tr("Cerințe de siguranță neverificate")} ({s.profile}): <b className="mono">{unverified.map((r) => r.id).join(", ")}</b>. {tr("Niciun topic din înregistrare nu corespunde selectorului lor, deci nimic nu le-a verificat. N/A nu înseamnă PASS.")}
        </div>
      )}
      <div className="grid-2" style={{ marginBottom: 16 }}>
        {(["derived", "strict"] as const).map((p) => {
          const c = p === "derived" ? cd : cs;
          return (
            <button key={p} className="card" style={{ textAlign: "left", cursor: "pointer", borderColor: s.profile === p ? "var(--accent)" : undefined, color: "inherit", font: "inherit" }} onClick={() => app.set({ profile: p })} aria-pressed={s.profile === p}>
              <div className="row"><h3 style={{ margin: 0 }}>{tr("Profil")} {p === "derived" ? tr("Derivat") : tr("Strict")}</h3><span className="spacer" />{s.profile === p && <span className="badge ok">{tr("activ")}</span>}</div>
              <p className="muted small">{p === "derived" ? tr("Ce face componenta azi (2.2)") : tr("Ce ar trebui să facă produsul final — justificat prin siguranța utilizatorului (2.5)")}</p>
              <div className="row"><StatusBadge kind="pass" label={`${c.pass} PASS`} /><StatusBadge kind="fail" label={`${c.fail} FAIL`} />{c.na > 0 && <StatusBadge kind="na" label={`${c.na} N/A`} />}</div>
            </button>
          );
        })}
      </div>
      <Section
        title={`${tr("Rezultate — profil")} ${s.profile === "derived" ? tr("Derivat") : tr("Strict")}`}
        sub={tr("Încălcările sunt hașurate și pe timeline și pe graficele de calitate.")}
        actions={
          <div className="row wrap">
            <button className="btn sm" onClick={() => exportReport("derived")}><Download size={14} /> report-derived.json</button>
            <button className="btn sm" onClick={() => exportReport("strict")}><Download size={14} /> report-strict.json</button>
            <button className="btn sm" onClick={exportMd}><Download size={14} /> Markdown</button>
          </div>
        }
      >
        {s.thresholdsError && <div className="callout error">Invalid thresholds file: {s.thresholdsError}</div>}
        <ResultsTable profile={s.profile} />
      </Section>

      <Section
        title={`${tr("Probleme candidate")} — ${s.profile === "derived" ? tr("Derivat") : tr("Strict")}`}
        sub={tr("Încălcările grupate după cauză (aceeași regulă ca npm run metrics): un rând pentru fiecare problemă probabilă, cu ciorna de issue.")}
      >
        <CandidateProblems profile={s.profile} />
      </Section>

      <Section
        title={tr("Praguri (YAML)")}
        sub={tr("Editează direct; rezultatele se recalculează instantaneu. Exportă YAML-ul și pune-l înapoi în config/thresholds.yaml ca testele să folosească aceleași valori.")}
        actions={
          <div className="row wrap">
            <button className="btn sm" onClick={() => setEditing(!editing)}>{editing ? "Hide editor" : "Edit"}</button>
            <button className="btn sm" onClick={() => { if (s.thresholds) { setThresholdsText(dumpThresholds(regenerateDerived(a, s.thresholds, roles(s)))); toast("Derived profile regenerated from the measurements"); } }} data-tip={tr("Recalculează pragurile derivate din ce măsoară această înregistrare")}>
              <RefreshCw size={14} /> {tr("Regenerează „derivat”")}
            </button>
            <FileButton accept=".yaml,.yml" onText={(t) => setThresholdsText(t)}><Upload size={14} /> {tr("Importă YAML")}</FileButton>
            <button className="btn sm" onClick={() => download("thresholds.yaml", s.thresholdsText, "text/yaml")}><Download size={14} /> {tr("Exportă YAML")}</button>
            <button className="btn sm ghost" onClick={() => setThresholdsText(DEFAULT_THRESHOLDS_TEXT)}>{tr("Implicit")}</button>
          </div>
        }
      >
        {lint.length > 0 && (
          <ul className="small" data-testid="thresholds-lint" style={{ marginTop: 0 }}>
            {lint.map((f, i) => (
              <li key={i}><StatusBadge kind={f.severity === "error" ? "fail" : "na"} label={f.severity} /> <span className="mono">{f.id}</span> · {f.message}</li>
            ))}
          </ul>
        )}
        {editing && <textarea className="input mono" style={{ minHeight: 360, fontSize: 12 }} value={s.thresholdsText} onChange={(e) => setThresholdsText(e.target.value)} aria-label={tr("Praguri YAML")} spellCheck={false} />}
      </Section>

      <Section
        title={tr("Rapoarte de test importate")}
        sub='Format: a list of {"requirement","topic","t_start_ns","t_end_ns","measured","limit","message"} or the full CLI report. Times may be absolute (ns) or relative.'
        actions={
          <div className="row">
            <label className="row small"><input type="checkbox" checked={s.showReportMarkers} onChange={(e) => app.set({ showReportMarkers: e.target.checked })} /> {tr("markere pe timeline")}</label>
            <FileButton
              accept=".json"
              onText={(text, name) => {
                try {
                  const raw = JSON.parse(text);
                  const { meta, failures } = parseReport(raw, a.startNs);
                  app.set((st) => ({ reports: [...st.reports.filter((r) => r.name !== name), { name, report: meta, failures, raw }] }));
                  toast(`${failures.length} failures imported from ${name}`);
                  if (meta.sha256 && meta.sha256 !== a.sha256) toast("Warning: the report was generated for another file (different SHA-256)");
                } catch (e) {
                  toast(`Invalid report: ${e instanceof Error ? e.message : e}`);
                }
              }}
            >
              <Upload size={14} /> {tr("Importă raport")}
            </FileButton>
          </div>
        }
      >
        {s.reports.length === 0 && <p className="muted small">{tr("Niciun raport importat.")}</p>}
        {s.reports.map((r) => (
          <details key={r.name} style={{ marginBottom: 8 }}>
            <summary><b className="mono">{r.name}</b> · {r.failures.length} failures {r.report.profile ? `· profile ${r.report.profile}` : ""} {r.report.sha256 && r.report.sha256 !== a.sha256 ? <span className="badge warn">{tr("alt fișier")}</span> : null}
              <button className="btn sm ghost" style={{ marginLeft: 8 }} onClick={(e) => { e.preventDefault(); app.set((st) => ({ reports: st.reports.filter((x) => x.name !== r.name) })); }}>{tr("elimină")}</button>
            </summary>
            <div className="table-wrap" tabIndex={0} style={{ maxHeight: 260, marginTop: 8 }}>
              <table className="t">
                <thead><tr><th>{tr("Unde")}</th><th>{tr("Cerință")}</th><th>{tr("Topic")}</th><th className="num">{tr("Măsurat")}</th><th className="num">{tr("Limită")}</th><th>{tr("Mesaj")}</th></tr></thead>
                <tbody>{r.failures.map((f, i) => <tr key={i} className="clickable" onClick={() => jumpTo(f.startNs, [f.topic])}><td className="num">{fmt.s(f.startNs)}</td><td className="mono">{f.requirement}</td><td className="mono small">{f.topic}</td><td className="num">{fmt.n(f.measured, 3)}</td><td className="num">{fmt.n(f.limit, 3)}</td><td className="small">{f.message}</td></tr>)}</tbody>
              </table>
            </div>
          </details>
        ))}
      </Section>

      <Section title={tr("Comparație de rapoarte")} sub={tr("Ex. Derivat ⇄ Strict: ce cerințe trec din PASS în FAIL când pragurile devin cele ale produsului final.")}>
        <CompareReports />
      </Section>

      <Section title={tr("Validare încrucișată aplicație ⇄ scripturi de test")}>
        <CrossCheck />
      </Section>
    </div>
  );
}
