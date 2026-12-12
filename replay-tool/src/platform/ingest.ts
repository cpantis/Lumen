/**
 * Phase 3 – ingestion at volume, retention, deletion cascade and the audit log.
 *
 * Object storage: recordings are stored once, by content (`<store>/recordings/<sha256>.mcap`),
 * with a `lumen.recording/v1` envelope (component, version, device, source, received_at,
 * retention_until). A local directory stands in for an object store bucket; the layout
 * (content-addressed keys, metadata beside them) is the one a bucket would use.
 *
 * Retention: raw recordings are deleted when their retention date has passed; derived
 * artefacts (metrics, clusters, issues) stay, because they hold no images.
 *
 * Deletion cascade (a data-subject request, or a recording ingested by mistake): the raw
 * file, the cached analysis, every artefact whose context names the recording and the
 * recording path in runs are removed; tracker occurrences keep only the hash and the time
 * window, which identify no person. Every step is written to the audit log.
 *
 * Audit log (REQ-PLAT-SEC-002): one JSON line per access to a raw recording, per gate
 * decision, per ingestion and per deletion: who, when, what, why.
 */
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Store, Envelope } from "./store";

export interface RecordingMeta {
  sha256: string;
  size: number;
  file_name: string;
  component: string;
  component_version: string;
  device?: string;
  source: "ci" | "field" | "upload";
  received_at: string;
  retention_until: string;
  deleted?: { at: string; by: string; reason: string };
}

export interface AuditEntry {
  at: string;
  user: string;
  action: "ingest" | "read-recording" | "gate-decision" | "retention-delete" | "delete-recording" | "answer";
  target: string;
  detail?: string;
}

export const DEFAULT_RETENTION_DAYS = 30;

export function fileSha256(path: string): Promise<string> {
  return new Promise((ok, fail) => {
    const h = createHash("sha256");
    createReadStream(path)
      .on("data", (b) => h.update(b))
      .on("end", () => ok(h.digest("hex")))
      .on("error", fail);
  });
}

export function audit(store: Store, e: Omit<AuditEntry, "at"> & { at?: string }): void {
  appendFileSync(join(store.root, "audit.jsonl"), JSON.stringify({ at: e.at ?? new Date().toISOString(), user: e.user, action: e.action, target: e.target, ...(e.detail ? { detail: e.detail } : {}) }) + "\n");
}

export function readAudit(store: Store): AuditEntry[] {
  const f = join(store.root, "audit.jsonl");
  return existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as AuditEntry) : [];
}

const recDir = (store: Store) => join(store.root, "recordings");
export const recordingPath = (store: Store, sha: string) => join(recDir(store), `${sha}.mcap`);
const metaPath = (store: Store, sha: string) => join(recDir(store), `${sha}.json`);

export function recordingMeta(store: Store, sha: string): RecordingMeta | undefined {
  return existsSync(metaPath(store, sha)) ? (JSON.parse(readFileSync(metaPath(store, sha), "utf8")) as RecordingMeta) : undefined;
}

export function listRecordings(store: Store): RecordingMeta[] {
  if (!existsSync(recDir(store))) return [];
  return readdirSync(recDir(store))
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(readFileSync(join(recDir(store), f), "utf8")) as RecordingMeta)
    .sort((a, b) => a.received_at.localeCompare(b.received_at) || a.sha256.localeCompare(b.sha256));
}

export interface IngestOptions {
  component: string;
  component_version: string;
  device?: string;
  source?: RecordingMeta["source"];
  by: string;
  retention_days?: number;
  now?: Date;
}

/** Stores a recording once by content; a second ingestion of the same bytes returns the existing entry. */
export async function ingest(store: Store, file: string, o: IngestOptions): Promise<{ meta: RecordingMeta; duplicate: boolean }> {
  if (!o.component || !o.component_version) throw new Error("ingest needs --component and --version: signatures and regressions are scoped by them");
  if (!o.by) throw new Error("ingest needs --by <name or service account> for the audit log");
  const sha = await fileSha256(file);
  mkdirSync(recDir(store), { recursive: true });
  const existing = recordingMeta(store, sha);
  if (existing && !existing.deleted) return { meta: existing, duplicate: true };
  const now = o.now ?? new Date();
  const meta: RecordingMeta = {
    sha256: sha,
    size: statSync(file).size,
    file_name: file.split("/").pop() ?? file,
    component: o.component,
    component_version: o.component_version,
    ...(o.device ? { device: o.device } : {}),
    source: o.source ?? "upload",
    received_at: now.toISOString(),
    retention_until: new Date(now.getTime() + (o.retention_days ?? DEFAULT_RETENTION_DAYS) * 86400_000).toISOString(),
  };
  copyFileSync(file, recordingPath(store, sha));
  writeFileSync(metaPath(store, sha), JSON.stringify(meta, null, 2) + "\n");
  audit(store, { user: o.by, action: "ingest", target: sha, detail: `${meta.component} ${meta.component_version} from ${meta.source}${meta.device ? ` (${meta.device})` : ""}`, at: meta.received_at });
  return { meta, duplicate: false };
}

/** Ingested recordings that no run has used yet, oldest first. */
export function pending(store: Store): RecordingMeta[] {
  const used = new Set(store.listRuns().map((id) => (store.loadRun<{ config: { recording_sha256?: string } }>(id).config.recording_sha256 ?? "")));
  return listRecordings(store).filter((m) => !m.deleted && existsSync(recordingPath(store, m.sha256)) && !used.has(m.sha256));
}

/**
 * Removes the raw bytes of a recording and leaves a tombstone: the hash (so a re-upload is
 * recognised), component, version, dates and who deleted it and why. The original file name and
 * the device id may identify a person or a place, so they go with the recording.
 */
function removeRaw(store: Store, sha: string, by: string, reason: string, at: string) {
  const p = recordingPath(store, sha);
  if (existsSync(p)) unlinkSync(p);
  const m = recordingMeta(store, sha);
  if (m) {
    const { device: _device, ...rest } = m;
    writeFileSync(metaPath(store, sha), JSON.stringify({ ...rest, file_name: "(deleted)", deleted: { at, by, reason } }, null, 2) + "\n");
  }
}

/** Deletes every raw recording whose retention date has passed. Derived artefacts stay. */
export function applyRetention(store: Store, by: string, now = new Date()): string[] {
  const gone: string[] = [];
  for (const m of listRecordings(store)) {
    if (m.deleted || new Date(m.retention_until) > now) continue;
    removeRaw(store, m.sha256, by, "retention", now.toISOString());
    audit(store, { user: by, action: "retention-delete", target: m.sha256, detail: `retention until ${m.retention_until}`, at: now.toISOString() });
    gone.push(m.sha256);
  }
  return gone;
}

export interface CascadeResult {
  raw: boolean;
  artefacts: number;
  runs: number;
  cache: number;
}

/**
 * Deletion cascade for one recording: raw file, cached analyses, artefacts whose context
 * names it, recording paths in runs. Tracker occurrences keep the hash and window only.
 */
export function deleteRecording(store: Store, sha: string, by: string, reason: string, cacheDirs: string[] = []): CascadeResult {
  if (!String(by ?? "").trim() || !String(reason ?? "").trim()) throw new Error("a deletion needs --by <name> and --reason <text>");
  const at = new Date().toISOString();
  const raw = existsSync(recordingPath(store, sha));
  removeRaw(store, sha, by, reason, at);
  let artefacts = 0;
  for (const e of store.list() as Envelope[]) {
    if (e.context?.recording_sha256 === sha) {
      store.remove(e.id);
      artefacts++;
    }
  }
  let runs = 0;
  for (const id of store.listRuns()) {
    const run = store.loadRun<{ id: string; config: { recording: string; recording_sha256?: string }; log: string[] }>(id);
    if (run.config.recording_sha256 !== sha) continue;
    run.config.recording = `(deleted ${at.slice(0, 10)})`;
    run.log.push(`recording deleted by ${by}: ${reason}`);
    store.saveRun(run);
    runs++;
  }
  let cache = 0;
  for (const d of cacheDirs) {
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d)) {
      if (f.includes(sha)) {
        rmSync(join(d, f), { recursive: true, force: true });
        cache++;
      }
    }
  }
  audit(store, { user: by, action: "delete-recording", target: sha, detail: `${reason} · raw ${raw ? "deleted" : "already gone"}, ${artefacts} artefacts, ${runs} runs redacted, ${cache} cache entries`, at });
  return { raw, artefacts, runs, cache };
}
