/**
 * Headless evidence figure for one candidate problem: a deterministic SVG string (no DOM, no
 * canvas), so the CLI and the agents attach the same picture the app would show.
 *
 * Layout: one row per topic of the cluster, every message as a tick on the log-time axis
 * (gaps and skipped frames are visible as missing ticks), violations as red spans on their
 * topic's row, the cluster window shaded; when an exact input → output edge involves the
 * cluster's topics, a latency panel underneath. Text is plain and labelled for screen readers
 * (role="img", <title>, <desc>).
 */
import type { ViolationCluster } from "./cluster";
import type { Analysis } from "./types";

const NS = 1e9;
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const f = (n: number) => (Math.round(n * 10) / 10).toString();

export function clusterFigure(a: Analysis, c: ViolationCluster, opts: { padS?: number; width?: number } = {}): string {
  const W = opts.width ?? 880;
  const pad = opts.padS ?? 1;
  const L = 210, R = 16, rowH = 22, top = 34;
  const t0 = c.persistent ? 0 : Math.max(0, c.start_s - pad);
  const t1 = c.persistent ? a.durationNs / NS : Math.min(a.durationNs / NS, c.end_s + pad);
  const span = Math.max(1e-3, t1 - t0);
  const x = (s: number) => L + ((s - t0) / span) * (W - L - R);
  const topics = c.topics.filter((t) => a.topics.some((x) => x.topic === t));
  const edges = a.edges.filter((e) => e.kind === "exact" && (topics.includes(e.output) || topics.includes(e.input)));
  const latH = edges.length ? 90 : 0;
  const H = top + topics.length * rowH + (latH ? latH + 30 : 0) + 30;
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="t d" font-family="system-ui, sans-serif" font-size="11">`);
  out.push(`<title id="t">${esc(`${c.id}: ${c.requirements.join(", ")} on ${c.group}`)}</title>`);
  out.push(`<desc id="d">${esc(`Messages per topic between ${t0.toFixed(2)} s and ${t1.toFixed(2)} s; ${c.violations} violations in red; cluster window shaded.`)}</desc>`);
  out.push(`<rect width="${W}" height="${H}" fill="#ffffff"/>`);
  out.push(`<text x="8" y="18" font-size="13" font-weight="600" fill="#1a1a1a">${esc(`${c.id} · ${c.group} · ${c.requirements.join(", ")}`)}</text>`);
  if (!c.persistent) out.push(`<rect x="${f(x(c.start_s))}" y="${top - 6}" width="${f(Math.max(1, x(c.end_s) - x(c.start_s)))}" height="${topics.length * rowH + 4}" fill="#f2c94c" fill-opacity="0.25"/>`);
  topics.forEach((name, k) => {
    const t = a.topics.find((x) => x.topic === name)!;
    const y = top + k * rowH;
    out.push(`<text x="8" y="${y + 10}" fill="#1a1a1a">${esc(name.length > 30 ? "…" + name.slice(-29) : name)}</text>`);
    out.push(`<line x1="${L}" x2="${W - R}" y1="${y + 6}" y2="${y + 6}" stroke="#d0d0d0"/>`);
    const ticks: string[] = [];
    for (let i = 0; i < t.count; i++) {
      const s = t.log[i] / NS;
      if (s < t0 || s > t1) continue;
      ticks.push(`M${f(x(s))} ${y}v12`);
    }
    if (ticks.length) out.push(`<path d="${ticks.join("")}" stroke="#3b6ea5" stroke-width="1"/>`);
    for (const m of c.members.filter((m) => m.topic === name)) {
      const xs = x(Math.max(t0, m.start_s)), xe = x(Math.min(t1, m.end_s));
      out.push(`<rect x="${f(xs - 1)}" y="${y - 2}" width="${f(Math.max(3, xe - xs + 2))}" height="16" fill="#c0392b" fill-opacity="0.55"><title>${esc(`${m.requirement}: ${m.message}`)}</title></rect>`);
    }
  });
  // members keyed by FOV name (fov_sync) have no topic row: mark them on the axis
  for (const m of c.members.filter((m) => !topics.includes(m.topic))) out.push(`<path d="M${f(x(m.start_s))} ${top - 8}l-4 -6h8z" fill="#c0392b"><title>${esc(`${m.requirement} (${m.topic}): ${m.message}`)}</title></path>`);
  const axisY = top + topics.length * rowH + 6;
  out.push(`<line x1="${L}" x2="${W - R}" y1="${axisY}" y2="${axisY}" stroke="#606060"/>`);
  for (let k = 0; k <= 5; k++) {
    const s = t0 + (span * k) / 5;
    out.push(`<text x="${f(x(s))}" y="${axisY + 14}" text-anchor="middle" fill="#404040">${s.toFixed(2)} s</text>`);
  }
  if (latH) {
    const y0 = axisY + 30;
    const pts: Array<[number, number, string]> = [];
    let maxL = 0;
    for (const e of edges) {
      const ot = a.topics.find((t) => t.topic === e.output);
      if (!ot) continue;
      for (let j = 0; j < e.latency.length && j < ot.count; j++) {
        const s = ot.log[j] / NS;
        if (s < t0 || s > t1 || !Number.isFinite(e.latency[j])) continue;
        pts.push([s, e.latency[j] / 1e6, e.output]);
        maxL = Math.max(maxL, e.latency[j] / 1e6);
      }
    }
    maxL = Math.max(1, maxL * 1.1);
    const yL = (ms: number) => y0 + latH - (ms / maxL) * latH;
    out.push(`<text x="8" y="${y0 + 10}" fill="#1a1a1a">latency input → output (ms)</text>`);
    out.push(`<line x1="${L}" x2="${W - R}" y1="${y0 + latH}" y2="${y0 + latH}" stroke="#d0d0d0"/>`);
    out.push(`<text x="${L - 4}" y="${f(y0 + 4)}" text-anchor="end" fill="#404040">${maxL.toFixed(0)}</text><text x="${L - 4}" y="${f(y0 + latH)}" text-anchor="end" fill="#404040">0</text>`);
    if (pts.length) out.push(`<path d="${pts.map(([s, ms]) => `M${f(x(s))} ${f(yL(ms))}h0.01`).join("")}" stroke="#3b6ea5" stroke-width="3" stroke-linecap="round"/>`);
  }
  out.push(`</svg>`);
  return out.join("\n");
}
