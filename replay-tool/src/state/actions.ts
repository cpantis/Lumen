/**
 * App actions: opening files, playback loop, seeking/stepping, effective
 * classification, requirement evaluation (memoised), persistence and URL state.
 */
import defaultThresholds from "../../config/thresholds.yaml?raw";
import { evaluate, parseThresholds, type EffectiveRoles, type RequirementResult } from "../core/requirements";
import { firstAfter, lastAtOrBefore } from "../core/sync";
import { computeParity, type ParityReport } from "../core/parity";
import { messageAt, stampOrder, timeOnBase } from "../core/timebase";
import type { Analysis, Role, TopicData } from "../core/types";
import { worker } from "../worker/client";
import { viewEnabled } from "./features";
import { announce, app, clock, toast, type AppState, type Note, type PanelConfig, uid } from "./store";
import type { Layout } from "react-grid-layout";

// ---------------------------------------------------------------- classification
export function effectiveRole(t: TopicData, s: AppState = app.get()): Role {
  return s.roleOverrides[t.topic] ?? t.autoRole;
}
export function effectiveFov(t: TopicData, s: AppState = app.get()): string | undefined {
  return s.fovOverrides[t.topic] ?? t.autoFov;
}
// ---------------------------------------------------------------- inferred settings + overrides
/** Nominal period (ns) used for staleness: user override, else the inferred median stamp interval. */
export function effectivePeriod(t: TopicData, s: AppState = app.get()): number {
  return s.periodOverrides[t.topic] ?? t.inference?.framePeriodNs?.value ?? t.inference?.nominalPeriodNs.value ?? t.rate.medianPeriodNs;
}
export function effectiveDepth(t: TopicData, s: AppState = app.get()): { unit?: "mm" | "m"; maxM?: number } {
  const o = s.depthOverrides[t.topic] ?? {};
  return { unit: o.unit ?? t.inference?.depthUnit?.value, maxM: o.maxM ?? t.inference?.depthMaxM?.value };
}
export function effectiveCloudColour(t: TopicData, s: AppState = app.get()): string {
  return s.cloudColourOverrides[t.topic] ?? t.inference?.cloudColour?.value ?? "distance";
}

let parityKey = "";
let parityCache: ParityReport | undefined;
/** Python-suite metrics for every output (memoised on roles and trigger overrides). */
export function parity(s: AppState = app.get()): ParityReport | undefined {
  const a = s.analysis;
  if (!a) return undefined;
  const key = `${a.sha256}|${a.analyzedAt}|${JSON.stringify(s.roleOverrides)}|${JSON.stringify(s.fovOverrides)}|${JSON.stringify(s.triggerOverrides)}`;
  if (key !== parityKey || !parityCache) {
    parityKey = key;
    parityCache = computeParity(a.topics, (t) => effectiveRole(t, s) === "output", (t) => effectiveRole(t, s) === "input", a.durationNs, s.triggerOverrides, (t) => effectiveFov(t, s));
  }
  return parityCache;
}
export function effectiveTrigger(output: string, s: AppState = app.get()): string | undefined {
  return parity(s)?.outputs.find((o) => o.output === output)?.trigger;
}

/** Every user override, as saved in deep links and exports. */
export interface Overrides {
  roles?: Record<string, Role>;
  fovs?: Record<string, string>;
  triggers?: Record<string, string>;
  periods_ms?: Record<string, number>;
  depth?: Record<string, { unit?: "mm" | "m"; maxM?: number }>;
  cloud_colour?: Record<string, string>;
  stale_k?: number;
}
const nonEmpty = <T extends object>(o: T) => (Object.keys(o).length ? o : undefined);
export function currentOverrides(s: AppState = app.get()): Overrides {
  const o: Overrides = {
    roles: nonEmpty(s.roleOverrides),
    fovs: nonEmpty(s.fovOverrides),
    triggers: nonEmpty(s.triggerOverrides),
    periods_ms: nonEmpty(Object.fromEntries(Object.entries(s.periodOverrides).map(([k, v]) => [k, v / 1e6]))),
    depth: nonEmpty(s.depthOverrides),
    cloud_colour: nonEmpty(s.cloudColourOverrides),
    stale_k: s.staleK !== 3 ? s.staleK : undefined,
  };
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Overrides;
}
export function applyOverrides(o: Overrides): void {
  app.set({
    roleOverrides: o.roles ?? {},
    fovOverrides: o.fovs ?? {},
    triggerOverrides: o.triggers ?? {},
    periodOverrides: Object.fromEntries(Object.entries(o.periods_ms ?? {}).map(([k, v]) => [k, v * 1e6])),
    depthOverrides: o.depth ?? {},
    cloudColourOverrides: o.cloud_colour ?? {},
    staleK: o.stale_k ?? 3,
  });
}

export function roles(s: AppState = app.get()): EffectiveRoles {
  return { role: (t) => effectiveRole(t, s), fov: (t) => effectiveFov(t, s) };
}
export function fovList(a: Analysis, s: AppState = app.get()): string[] {
  return [...new Set(a.topics.map((t) => effectiveFov(t, s)).filter((x): x is string => !!x))].sort();
}
/** Colour of the k-th field of view (two theme tokens, then distinct hues for more FOVs). */
export function fovColor(k: number): string {
  if (k === 0) return "var(--role-fov1)";
  if (k === 1) return "var(--role-fov2)";
  return k < 0 ? "var(--role-unknown)" : `hsl(${(30 + k * 67) % 360} 65% 62%)`;
}
/** Colour token for a topic (consistent everywhere: timeline, panel head, plots). */
export function topicColor(t: TopicData, s: AppState = app.get()): string {
  const role = effectiveRole(t, s);
  if (role === "input") return "var(--role-input)";
  if (role === "unknown") return "var(--role-unknown)";
  const fovs = s.analysis ? fovList(s.analysis, s) : [];
  return fovColor(fovs.indexOf(effectiveFov(t, s) ?? ""));
}

// ---------------------------------------------------------------- time indexing
export { stampOrder } from "../core/timebase";
/** Index of the message shown at time `time` for a topic, under the chosen time source. */
export function indexAt(t: TopicData, time: number, source: AppState["timeSource"] = app.get().timeSource): number {
  return messageAt(t, time, source);
}
/** Time of message i under the chosen time source. */
export function timeOf(t: TopicData, i: number, source: AppState["timeSource"] = app.get().timeSource): number {
  return timeOnBase(t, i, source);
}

// ---------------------------------------------------------------- evaluation memo
let evalKey = "";
let evalCache: { derived?: RequirementResult[]; strict?: RequirementResult[] } = {};
export function results(profile: "derived" | "strict", s: AppState = app.get()): RequirementResult[] {
  if (!s.analysis || !s.thresholds) return [];
  const key = `${s.analysis.sha256}|${s.analysis.analyzedAt}|${s.thresholdsText}|${JSON.stringify(s.roleOverrides)}|${JSON.stringify(s.fovOverrides)}`;
  if (key !== evalKey) {
    evalKey = key;
    evalCache = {};
  }
  return (evalCache[profile] ??= evaluate(s.analysis, s.thresholds, profile, roles(s)));
}

// ---------------------------------------------------------------- thresholds
export function setThresholdsText(text: string): void {
  try {
    app.set({ thresholdsText: text, thresholds: parseThresholds(text), thresholdsError: undefined });
  } catch (e) {
    app.set({ thresholdsText: text, thresholdsError: e instanceof Error ? e.message : String(e) });
  }
}
setThresholdsText(defaultThresholds);
export const DEFAULT_THRESHOLDS_TEXT = defaultThresholds;

// ---------------------------------------------------------------- persistence
const PREFS = "lumen.prefs";
const RECENT = "lumen.recent";
const perFile = (sha: string) => `lumen.file.${sha.slice(0, 16)}`;
const LAYOUTS = "lumen.layouts";

function safeGet<T>(k: string, d: T): T {
  try {
    const v = localStorage.getItem(k);
    return v ? (JSON.parse(v) as T) : d;
  } catch {
    return d;
  }
}
function safeSet(k: string, v: unknown): void {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* storage full / blocked: non-critical */
  }
}
export const prefs = {
  get: () => safeGet<{ theme?: "dark" | "light"; highContrast?: boolean; lang?: "ro" | "en"; tourDone?: boolean; gapFactor?: number }>(PREFS, {}),
  set: (p: Record<string, unknown>) => safeSet(PREFS, { ...prefs.get(), ...p }),
};
export function recentFiles(): Array<{ name: string; size: number; at: string }> {
  return safeGet(RECENT, []);
}
function pushRecent(f: File) {
  const list = recentFiles().filter((r) => r.name !== f.name);
  safeSet(RECENT, [{ name: f.name, size: f.size, at: new Date().toISOString() }, ...list].slice(0, 8));
}
export function savedLayouts(): Record<string, { panels: PanelConfig[]; layout: Layout[] }> {
  return safeGet(LAYOUTS, {});
}
export function saveLayout(name: string): void {
  const s = app.get();
  safeSet(LAYOUTS, { ...savedLayouts(), [name]: { panels: s.panels, layout: s.layout } });
  toast(`Layout "${name}" saved`);
}
export function loadLayout(name: string): void {
  const l = savedLayouts()[name];
  if (l) app.set({ panels: l.panels, layout: l.layout });
}

/** Per-file state (classification edits, notes, bugs, calibration, layout) keyed by SHA-256. */
function persistFileState() {
  const s = app.get();
  if (!s.analysis) return;
  safeSet(perFile(s.analysis.sha256), {
    roleOverrides: s.roleOverrides,
    fovOverrides: s.fovOverrides,
    overrides: currentOverrides(s),
    notes: s.notes,
    bugs: s.bugs,
    calibrations: s.calibrations,
    manualAssumptions: s.manualAssumptions,
    issueMarkers: s.issueMarkers,
    panels: s.panels,
    layout: s.layout,
    speedOverride: s.speedOverride,
    stepLengthM: s.stepLengthM,
  });
}
let persistTimer: ReturnType<typeof setTimeout> | undefined;
app.subscribe(() => {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(persistFileState, 400);
});

/** Export of the classification and every override as JSON, importable on another machine. */
export function classificationJson(): string {
  const s = app.get();
  const a = s.analysis!;
  const par = parity(s);
  return JSON.stringify(
    {
      file: a.fileName,
      sha256: a.sha256,
      files: a.files,
      overrides: currentOverrides(s),
      topics: Object.fromEntries(
        a.topics.map((t) => [
          t.topic,
          {
            role: effectiveRole(t, s),
            fov: effectiveFov(t, s) ?? null,
            trigger: par?.outputs.find((o) => o.output === t.topic)?.trigger ?? null,
            nominal_period_ms: +(effectivePeriod(t, s) / 1e6).toFixed(6),
            auto: { role: t.autoRole, fov: t.autoFov ?? null, reason: t.roleReason, fov_reason: t.fovReason ?? null, trigger: par?.outputs.find((o) => o.output === t.topic)?.inference.trigger ?? null },
          },
        ]),
      ),
    },
    null,
    2,
  );
}
export function importClassification(json: string): void {
  const obj = JSON.parse(json) as { overrides?: Overrides; topics: Record<string, { role: Role; fov: string | null }> };
  if (obj.overrides) applyOverrides(obj.overrides);
  else {
    const roleOverrides: Record<string, Role> = {};
    const fovOverrides: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj.topics ?? {})) {
      roleOverrides[k] = v.role;
      if (v.fov) fovOverrides[k] = v.fov;
    }
    app.set({ roleOverrides, fovOverrides });
  }
  toast("Classification imported");
}

// ---------------------------------------------------------------- default layout
const VISUAL = /Image|PointCloud2|Imu|OccupancyGrid|LaserScan|Marker|TFMessage|Pose/;

/**
 * Preset "inputs and outputs per FOV" (parity with the Python replay script): one row per
 * inferred field of view, its inputs first then its outputs, one panel per topic; topics
 * without a FOV in a last row. Works for any number of FOVs and topics (rows wrap).
 */
export function fovRowsPanels(a: Analysis, s: AppState = app.get()): { panels: PanelConfig[]; layout: Layout[] } {
  const panels: PanelConfig[] = [];
  const layout: Layout[] = [];
  const shown = (t: TopicData) => t.count > 0 && (VISUAL.test(t.type) || effectiveRole(t, s) === "output") && t.type !== "sensor_msgs/CameraInfo";
  const order = (t: TopicData) => (effectiveRole(t, s) === "input" ? 0 : effectiveRole(t, s) === "output" ? 1 : 2);
  const rows: TopicData[][] = fovList(a, s).map((f) => a.topics.filter((t) => effectiveFov(t, s) === f && shown(t)).sort((x, y) => order(x) - order(y) || x.topic.localeCompare(y.topic)));
  const rest = a.topics.filter((t) => !effectiveFov(t, s) && shown(t)).sort((x, y) => order(x) - order(y) || x.topic.localeCompare(y.topic));
  if (rest.length) rows.push(rest);
  let y = 0;
  for (const row of rows.filter((r) => r.length)) {
    const perLine = Math.min(row.length, 4);
    const w = Math.floor(12 / perLine);
    for (let k = 0; k < row.length; k += perLine) {
      const line = row.slice(k, k + perLine);
      const h = line.every((t) => /Imu|TFMessage/.test(t.type)) ? 5 : 7;
      line.forEach((t, j) => {
        const id = uid();
        panels.push({ id, topic: t.topic, kind: "auto" });
        layout.push({ i: id, x: j * w, y, w, h, minW: 2, minH: 3 });
      });
      y += h;
    }
  }
  return { panels, layout };
}

/** Default layout = the per-FOV preset. */
export function defaultPanels(a: Analysis, s: AppState = app.get()): { panels: PanelConfig[]; layout: Layout[] } {
  return fovRowsPanels(a, s);
}

/** Preset "inputs | outputs FOV 1 | outputs FOV 2" (three columns, the original layout). */
export function columnPanels(a: Analysis, s: AppState = app.get()): { panels: PanelConfig[]; layout: Layout[] } {
  const panels: PanelConfig[] = [];
  const layout: Layout[] = [];
  const ins = a.topics.filter((t) => effectiveRole(t, s) === "input" && VISUAL.test(t.type) && t.count > 0);
  const fovs = fovList(a, s);
  const columns: TopicData[][] = [ins];
  for (const f of fovs.slice(0, 2)) columns.push(a.topics.filter((t) => effectiveRole(t, s) === "output" && effectiveFov(t, s) === f));
  const rest = a.topics.filter((t) => effectiveRole(t, s) === "output" && !fovs.slice(0, 2).includes(effectiveFov(t, s) ?? "") && t.count > 0);
  if (columns.length < 3) columns.push(rest);
  else columns[2].push(...rest.slice(0, 2));
  columns.forEach((col, c) => {
    let y = 0;
    for (const t of col) {
      const id = uid();
      const h = /Imu|TFMessage/.test(t.type) ? 5 : 7;
      panels.push({ id, topic: t.topic, kind: "auto" });
      layout.push({ i: id, x: c * 4, y, w: 4, h, minW: 2, minH: 3 });
      y += h;
    }
  });
  return { panels, layout };
}

// ---------------------------------------------------------------- opening files
/**
 * Opens one MCAP file, or several consecutive parts of one recording (merged by log time;
 * parts are ordered by their first log time, whatever the order they were picked in).
 */
export async function openFile(input: File | File[]): Promise<void> {
  const files = (Array.isArray(input) ? input : [input]).slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const file = files.length === 1 ? files[0] : new File([], files.map((f) => f.name).join(" + "));
  Object.defineProperty(file, "size", { value: files.reduce((n, f) => n + f.size, 0) });
  worker.reset();
  app.set({ phase: "loading", file, files, progress: { phase: "opening", fraction: 0 }, error: undefined, playing: false });
  for (const f of files) pushRecent(f);
  try {
    const s0 = app.get();
    const analysis = await worker.open(files, (phase, fraction) => app.set({ progress: { phase, fraction } }), s0.thresholds?.plausible_ranges);
    const saved = safeGet<Partial<AppState> & { overrides?: Overrides }>(perFile(analysis.sha256), {});
    const url0 = readUrl();
    const ov: Overrides = url0.overrides ?? saved.overrides ?? { roles: saved.roleOverrides, fovs: saved.fovOverrides };
    app.set({
      analysis,
      phase: "ready",
      roleOverrides: ov.roles ?? {},
      fovOverrides: ov.fovs ?? {},
      triggerOverrides: ov.triggers ?? {},
      periodOverrides: Object.fromEntries(Object.entries(ov.periods_ms ?? {}).map(([k, v]) => [k, v * 1e6])),
      depthOverrides: ov.depth ?? {},
      cloudColourOverrides: ov.cloud_colour ?? {},
      staleK: ov.stale_k ?? 3,
      // notes saved by older versions used Romanian tags
      notes: (saved.notes ?? []).map((n) => ({ ...n, tag: ({ întrebare: "question", presupunere: "assumption", anomalie: "anomaly" } as Record<string, Note["tag"]>)[n.tag] ?? n.tag })),
      bugs: saved.bugs ?? [],
      calibrations: saved.calibrations ?? {},
      manualAssumptions: saved.manualAssumptions ?? [],
      issueMarkers: saved.issueMarkers,
      speedOverride: saved.speedOverride,
      stepLengthM: saved.stepLengthM ?? 0.7,
      reports: [],
      markA: undefined,
      markB: undefined,
      inspector: undefined,
    });
    const s = app.get();
    const url = readUrl();
    if (url.panels?.length && url.panels.every((p) => analysis.topics.some((t) => t.topic === p.topic))) app.set({ panels: url.panels, layout: url.layout ?? [] });
    else if (saved.panels?.length) app.set({ panels: saved.panels, layout: saved.layout ?? [] });
    else app.set(defaultPanels(analysis, s));
    if (url.view && viewEnabled(url.view as AppState["view"])) app.set({ view: url.view as AppState["view"] });
    if (url.base) app.set({ timeSource: url.base });
    // start at the first output message so the panels are not empty on open
    const firstOut = Math.min(...analysis.topics.filter((t) => effectiveRole(t, app.get()) === "output" && t.count).map((t) => t.log[0]));
    const startT = url.t !== undefined && Number.isFinite(url.t) ? url.t : Number.isFinite(firstOut) ? firstOut : 0;
    clock.set({ t: Math.max(0, Math.min(analysis.durationNs, startT)) });
    announce(`Recording loaded: ${analysis.topics.length} topics, ${(analysis.durationNs / 1e9).toFixed(1)} seconds.`);
    if (!prefs.get().tourDone) app.set({ tourStep: 0 });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (msg === "cancelled") return;
    app.set({ phase: "error", error: msg });
  }
}

export async function openDemo(): Promise<void> {
  app.set({ phase: "loading", progress: { phase: "downloading demo", fraction: 0 } });
  try {
    const res = await fetch("./demo.mcap");
    if (!res.ok) throw new Error(`demo.mcap unavailable (HTTP ${res.status}). Run "npm run gen:synthetic -- public/demo.mcap".`);
    const blob = await res.blob();
    await openFile(new File([blob], "demo-synthetic.mcap"));
  } catch (e) {
    app.set({ phase: "error", error: e instanceof Error ? e.message : String(e) });
  }
}

/**
 * Platform mode (Phase 2): open a recording from a link, e.g. a signed URL to the platform's
 * storage: `#?src=<url>&sha256=<hex>&t=…&view=…`. Only https: or the app's own origin; the
 * SHA-256 given by the platform is checked against the file actually analysed.
 */
export function allowedSource(src: string, base = location.href): URL | null {
  try {
    const u = new URL(src, base);
    if (u.protocol === "https:" || u.origin === new URL(base).origin) return u;
  } catch {
    /* not a URL */
  }
  return null;
}

export async function openUrl(src: string, sha256?: string): Promise<void> {
  const u = allowedSource(src);
  if (!u) {
    app.set({ phase: "error", error: "This link points to a recording that is not on https or on this site; it was not opened." });
    return;
  }
  app.set({ phase: "loading", progress: { phase: "downloading the recording", fraction: 0 } });
  try {
    const res = await fetch(u.href, { credentials: "omit" });
    if (!res.ok) throw new Error(`the recording could not be downloaded (HTTP ${res.status}); a signed link may have expired`);
    const total = Number(res.headers.get("content-length") ?? 0);
    const parts: Uint8Array[] = [];
    let got = 0;
    const reader = res.body?.getReader();
    if (reader)
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        got += value.length;
        if (total) app.set({ progress: { phase: "downloading the recording", fraction: got / total } });
      }
    const blob = reader ? new Blob(parts as BlobPart[]) : await res.blob();
    const name = decodeURIComponent(u.pathname.split("/").pop() || "recording.mcap");
    await openFile(new File([blob], name));
    const a = app.get().analysis;
    if (sha256 && a && a.sha256 && a.sha256.toLowerCase() !== sha256.toLowerCase()) {
      closeFile();
      app.set({ phase: "error", error: `Integrity check failed: the downloaded recording has SHA-256 ${a.sha256.slice(0, 12)}…, the link expects ${sha256.slice(0, 12)}…. It was not opened.` });
    }
  } catch (e) {
    app.set({ phase: "error", error: e instanceof Error ? e.message : String(e) });
  }
}

export function cancelLoading(): void {
  worker.reset();
  app.set({ phase: "start" });
}

export function closeFile(): void {
  worker.reset();
  app.set({ phase: "start", analysis: undefined, file: undefined, playing: false, panels: [], layout: [] });
  history.replaceState(null, "", location.pathname + location.search);
}

// ---------------------------------------------------------------- playback
let raf = 0;
let lastFrame = 0;
let lastAnnounced = 0;
function tick(now: number) {
  const s = app.get();
  if (!s.playing || !s.analysis) return;
  const dt = (now - lastFrame) * 1e6 * s.speed; // ms → ns
  lastFrame = now;
  let t = clock.get().t + dt;
  const lo = s.loop && s.markA !== undefined && s.markB !== undefined ? Math.min(s.markA, s.markB) : 0;
  const hi = s.loop && s.markA !== undefined && s.markB !== undefined ? Math.max(s.markA, s.markB) : s.analysis.durationNs;
  if (t > hi) {
    if (s.loop) t = lo;
    else {
      t = hi;
      app.set({ playing: false });
    }
  }
  announceGaps(clock.get().t, t);
  clock.set({ t });
  raf = requestAnimationFrame(tick);
}

/** aria-live: announce data gaps crossed during playback. */
function announceGaps(from: number, to: number) {
  const a = app.get().analysis;
  if (!a || to - lastAnnounced < 1.5e9) return;
  for (const t of a.topics) {
    for (const g of t.gaps) {
      if (g.startNs >= from && g.startNs < to && g.durationNs > 2.5 * t.rate.medianPeriodNs) {
        announce(`Data gap on ${t.topic}: ${(g.durationNs / 1e6).toFixed(0)} ms`);
        lastAnnounced = to;
        return;
      }
    }
  }
}

export function setPlaying(p: boolean): void {
  const s = app.get();
  if (!s.analysis) return;
  if (p && clock.get().t >= s.analysis.durationNs) clock.set({ t: 0 });
  app.set({ playing: p });
  cancelAnimationFrame(raf);
  if (p) {
    lastFrame = performance.now();
    raf = requestAnimationFrame(tick);
  }
}
export const togglePlay = () => setPlaying(!app.get().playing);

export function seek(t: number): void {
  const a = app.get().analysis;
  if (!a) return;
  clock.set({ t: Math.max(0, Math.min(a.durationNs, t)) });
}

/** Steps to the next/previous message of the step topic (or of any visible panel topic). */
export function step(dir: 1 | -1): void {
  const s = app.get();
  const a = s.analysis;
  if (!a) return;
  setPlaying(false);
  const t = clock.get().t;
  const names = s.stepTopic ? [s.stepTopic] : [...new Set(s.panels.map((p) => p.topic))];
  let best = dir > 0 ? Infinity : -Infinity;
  for (const n of names) {
    const td = a.topics.find((x) => x.topic === n);
    if (!td) continue;
    const times = s.timeSource === "header" && td.hasHeader ? stampOrder(td).sorted : td.log;
    if (dir > 0) {
      const i = firstAfter(times, t);
      if (i < times.length) best = Math.min(best, times[i]);
    } else {
      const i = lastAtOrBefore(times, t - 1);
      if (i >= 0) best = Math.max(best, times[i]);
    }
  }
  if (Number.isFinite(best)) seek(best);
}

export function setSpeed(dir: 1 | -1): void {
  const speeds = [0.1, 0.25, 0.5, 1, 2, 4];
  const s = app.get().speed;
  const i = speeds.indexOf(s);
  const next = speeds[Math.max(0, Math.min(speeds.length - 1, (i < 0 ? 3 : i) + dir))];
  app.set({ speed: next });
  announce(`Speed ${next}×`);
}

// ---------------------------------------------------------------- URL state
interface UrlState {
  src?: string;
  sha256?: string;
  t?: number;
  view?: string;
  base?: AppState["timeSource"];
  overrides?: Overrides;
  panels?: PanelConfig[];
  layout?: Layout[];
}
export function readUrl(): UrlState {
  const h = new URLSearchParams(location.hash.replace(/^#\/?/, "").replace(/^[^?]*\?/, ""));
  const out: UrlState = {};
  if (h.has("t")) out.t = Number(h.get("t")) * 1e9;
  if (h.has("src")) out.src = h.get("src")!;
  if (h.has("sha256") && /^[0-9a-f]{64}$/i.test(h.get("sha256")!)) out.sha256 = h.get("sha256")!;
  if (h.has("view")) out.view = h.get("view")!;
  if (h.get("base") === "header" || h.get("base") === "log") out.base = h.get("base") as AppState["timeSource"];
  if (h.has("o")) {
    try {
      out.overrides = JSON.parse(decodeURIComponent(escape(atob(h.get("o")!)))) as Overrides;
    } catch {
      /* ignore malformed */
    }
  }
  if (h.has("p")) {
    try {
      const raw = JSON.parse(decodeURIComponent(escape(atob(h.get("p")!)))) as Array<[string, string, number, number, number, number, string?, string?]>;
      out.panels = raw.map(([id, topic, , , , , kind, topic2]) => ({ id, topic, kind: (kind as PanelConfig["kind"]) ?? "auto", topic2 }));
      out.layout = raw.map(([id, , x, y, w, h]) => ({ i: id, x, y, w, h, minW: 2, minH: 3 }));
    } catch {
      /* ignore malformed */
    }
  }
  return out;
}
export function writeUrl(): void {
  const s = app.get();
  if (s.phase !== "ready") return;
  const p = s.panels.map((pc) => {
    const l = s.layout.find((x) => x.i === pc.id) ?? { x: 0, y: 0, w: 4, h: 6 };
    return [pc.id, pc.topic, l.x, l.y, l.w, l.h, pc.kind === "auto" ? undefined : pc.kind, pc.topic2];
  });
  const params = new URLSearchParams();
  params.set("t", (clock.get().t / 1e9).toFixed(3));
  params.set("view", s.view);
  params.set("p", btoa(unescape(encodeURIComponent(JSON.stringify(p)))));
  if (s.timeSource !== "log") params.set("base", s.timeSource);
  const ov = currentOverrides(s);
  if (Object.keys(ov).length) params.set("o", btoa(unescape(encodeURIComponent(JSON.stringify(ov)))));
  history.replaceState(null, "", `#${s.view === "styleguide" ? "/styleguide" : ""}?${params.toString()}`);
}
let urlTimer: ReturnType<typeof setTimeout> | undefined;
const scheduleUrl = () => {
  clearTimeout(urlTimer);
  urlTimer = setTimeout(writeUrl, 300);
};
app.subscribe(scheduleUrl);
clock.subscribe(scheduleUrl);

/** Deep link to a moment (used in bug reports). */
export function deepLink(t: number): string {
  writeUrl();
  const u = new URL(location.href);
  const params = new URLSearchParams(u.hash.replace(/^#\/?[^?]*\?/, ""));
  params.set("t", (t / 1e9).toFixed(3));
  u.hash = `?${params.toString()}`;
  return u.toString();
}

export function jumpTo(t: number, topics: string[] = []): void {
  setPlaying(false);
  seek(t);
  app.set({ view: "replay", highlightTopics: topics });
  setTimeout(() => app.set({ highlightTopics: [] }), 2500);
}

/** Jumps to an issue marker: its clock, its moment, its view; highlights its topics. */
export function jumpToIssue(i: import("../core/issues").IssueMarker): void {
  app.set({ timeSource: i.clock });
  jumpTo(i.jumpNs, i.topics);
  if (i.view && viewEnabled(i.view as AppState["view"])) app.set({ view: i.view as AppState["view"] });
}

/** Loads issue markers from a JSON file served with the app (or any URL). */
export async function loadIssueFile(url: string): Promise<void> {
  const a = app.get().analysis;
  if (!a) return;
  try {
    const name = url.split("/").pop() ?? url;
    const { parseIssues } = await import("../core/issues");
    const r = parseIssues(await (await fetch(url)).text(), BigInt(a.startNs));
    app.set({ issueMarkers: { name, ...r }, showIssues: true });
    toast(`${r.issues.length} issue markers loaded from ${name}`);
  } catch (e) {
    toast(`Cannot load ${url}: ${e instanceof Error ? e.message : String(e)}`);
  }
}
