/**
 * Traceability: every export carries the MCAP SHA-256, the app version (git commit),
 * the threshold profile and the estimated parameters in use, so anyone can reproduce
 * exactly the same image or report.
 */
import { app } from "./store";
import { LIBRARY } from "../core/library";
import { seal, type Provenance } from "../core/provenance";
import { sha256Hex } from "../core/sha256";
import { AUTHOR } from "../ui/primitives";

export { AUTHOR };

declare const __APP_VERSION__: string;
declare const __GIT_COMMIT__: string;

export const APP_VERSION = typeof __APP_VERSION__ !== "undefined" ? __APP_VERSION__ : "dev";
export const GIT_COMMIT = typeof __GIT_COMMIT__ !== "undefined" ? __GIT_COMMIT__ : "dev";
export const TOOL_ID = `StampTrace ${APP_VERSION} (${GIT_COMMIT}) by ${AUTHOR}`;

export interface Trace {
  tool: string;
  author: string;
  file: string;
  sha256: string;
  profile: string;
  thresholds_hash: string;
  calibrations: Record<string, unknown>;
  speed_mps: number;
  generated_at: string;
}

function hashText(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, "0");
}

export function trace(): Trace {
  const s = app.get();
  return {
    tool: TOOL_ID,
    author: AUTHOR,
    file: s.analysis?.fileName ?? "",
    sha256: s.analysis?.sha256 ?? "",
    profile: s.profile,
    thresholds_hash: hashText(s.thresholdsText),
    calibrations: s.calibrations,
    speed_mps: s.speedOverride ?? s.analysis?.motion.speedMps ?? NaN,
    generated_at: new Date().toISOString(),
  };
}

export function traceLine(): string {
  const t = trace();
  const cal = Object.keys(t.calibrations).length ? ` · calibrations: ${Object.entries(t.calibrations).map(([k, v]) => `${k}=${(v as { source: string }).source}`).join(", ")}` : "";
  return `${t.tool} · ${t.file} · SHA-256 ${t.sha256} · profile ${t.profile} (thresholds #${t.thresholds_hash})${cal} · speed ${t.speed_mps.toFixed(2)} m/s · ${t.generated_at}`;
}

/**
 * Provenance of an artefact exported from the app: the same envelope as the CLI
 * (`schema`, `provenance`, content `id`, UI-03), so a report from the app can be traced
 * and compared like one from `npm run metrics`. The thresholds hash is the SHA-256 of the
 * exact thresholds text in use (the CLI's `thresholds_sha256`).
 */
export function appProvenance(): Provenance {
  const s = app.get();
  return {
    tool: "StampTrace app",
    tool_version: APP_VERSION,
    code_commit: GIT_COMMIT,
    thresholds_sha256: sha256Hex(new TextEncoder().encode(s.thresholdsText)),
    thresholds_file: "app (thresholds in use)",
    runtime: typeof navigator !== "undefined" ? `browser ${navigator.userAgent}` : "browser",
    core_libraries: LIBRARY,
  };
}

/**
 * Seals an app export like the CLI does. The trace (file, profile, calibrations, speed)
 * goes in without its timestamp, which moves to `generated_at` (left out of the id), so
 * the same recording, code and thresholds give the same id.
 */
export function sealExport<T extends Record<string, unknown>>(schema: string, body: T) {
  const { generated_at, ...t } = trace();
  return { ...seal(schema, appProvenance(), { ...body, trace: t }), generated_at };
}
