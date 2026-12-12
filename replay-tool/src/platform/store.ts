/**
 * Artefact store and run state of the platform (Node only).
 *
 * Every artefact is an immutable envelope (03_architecture.md §6): schema, content id, origin,
 * producer, inputs, context, payload. The id is the SHA-256 of the canonical JSON of everything
 * except `id` and `created_at`, so the same computation on the same inputs gives the same id
 * (STD-10) and an artefact can be cited by id in agent text ({{ev:<id>#/pointer}}).
 *
 * Storage is a directory (artefacts/<id>.json, runs/<run>.json). The interface is small on
 * purpose so it can move to PostgreSQL / object storage (04_scaling.md) without touching the
 * orchestrator; for Phase 1 one directory per deployment is enough and keeps runs inspectable.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { canonicalJson } from "../core/provenance";
import { sha256Hex } from "../core/sha256";

export type Origin = "measured" | "uploaded" | "derived" | "generated" | "human";

export interface Envelope<T = unknown> {
  schema: string;
  id: string;
  origin: Origin;
  produced_by: { kind: "tool" | "agent" | "human"; name: string; version: string };
  inputs: string[];
  context: { recording_sha256?: string; component?: string; requirement_set?: string; code_commit: string; run?: string };
  created_at: string;
  payload: T;
}

export function envelopeId(e: Omit<Envelope, "id" | "created_at">): string {
  return sha256Hex(new TextEncoder().encode(canonicalJson(e)));
}

let commit: string | undefined;
/** Code commit stamped on every artefact (REQ-PLAT-TRC-001): GIT_COMMIT / GITHUB_SHA, else git, else "unknown". */
export function codeCommit(): string {
  if (commit === undefined) {
    commit = process.env.GIT_COMMIT || process.env.GITHUB_SHA || "";
    if (!commit) {
      try {
        commit = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
      } catch {
        commit = "unknown";
      }
    }
  }
  return commit;
}

export class Store {
  constructor(readonly root: string) {
    mkdirSync(join(root, "artefacts"), { recursive: true });
    mkdirSync(join(root, "runs"), { recursive: true });
    // schema index: index/<schema>/<id> markers, so list(schema) reads only that schema's artefacts.
    // Built once from the artefacts of a store created before the index existed.
    if (!existsSync(join(root, "index", ".complete"))) {
      for (const f of readdirSync(join(root, "artefacts")).filter((x) => x.endsWith(".json"))) {
        const e = JSON.parse(readFileSync(join(root, "artefacts", f), "utf8")) as Envelope;
        this.mark(e.schema, e.id);
      }
      mkdirSync(join(root, "index"), { recursive: true });
      writeFileSync(join(root, "index", ".complete"), "");
    }
  }

  private indexDir(schema: string) {
    return join(this.root, "index", schema.replace(/[^A-Za-z0-9._-]/g, "_"));
  }

  private mark(schema: string, id: string) {
    mkdirSync(this.indexDir(schema), { recursive: true });
    writeFileSync(join(this.indexDir(schema), id), "");
  }

  /** Writes an artefact (idempotent: the same content gives the same id and file). */
  put<T>(e: Omit<Envelope<T>, "id" | "created_at">): Envelope<T> {
    if (!e.context.code_commit) e = { ...e, context: { ...e.context, code_commit: codeCommit() } };
    const id = envelopeId(e as Omit<Envelope, "id" | "created_at">);
    const path = join(this.root, "artefacts", `${id}.json`);
    if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8")) as Envelope<T>;
    const full: Envelope<T> = { ...e, id, created_at: new Date().toISOString() } as Envelope<T>;
    this.atomicWrite(path, full);
    this.mark(full.schema, id);
    return full;
  }

  get<T = unknown>(id: string): Envelope<T> {
    const path = join(this.root, "artefacts", `${id}.json`);
    if (!existsSync(path)) throw new Error(`artefact ${id} not found`);
    return JSON.parse(readFileSync(path, "utf8")) as Envelope<T>;
  }

  has(id: string): boolean {
    return existsSync(join(this.root, "artefacts", `${id}.json`));
  }

  list(schema?: string): Envelope[] {
    if (schema) {
      const d = this.indexDir(schema);
      if (!existsSync(d)) return [];
      return readdirSync(d)
        .filter((id) => this.has(id))
        .map((id) => this.get(id))
        .filter((e) => e.schema === schema);
    }
    return readdirSync(join(this.root, "artefacts"))
      .filter((f) => f.endsWith(".json"))
      .map((f) => JSON.parse(readFileSync(join(this.root, "artefacts", f), "utf8")) as Envelope);
  }

  /** Removes an artefact and its index entry (deletion cascade only). */
  remove(id: string): void {
    const path = join(this.root, "artefacts", `${id}.json`);
    if (!existsSync(path)) return;
    const e = this.get(id);
    unlinkSync(path);
    const m = join(this.indexDir(e.schema), id);
    if (existsSync(m)) unlinkSync(m);
  }

  saveRun<T extends { id: string }>(run: T): void {
    this.atomicWrite(join(this.root, "runs", `${run.id}.json`), run);
  }

  loadRun<T>(id: string): T {
    const path = join(this.root, "runs", `${id}.json`);
    if (!existsSync(path)) throw new Error(`run ${id} not found`);
    return JSON.parse(readFileSync(path, "utf8")) as T;
  }

  listRuns(): string[] {
    return readdirSync(join(this.root, "runs")).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort();
  }

  private atomicWrite(path: string, obj: unknown) {
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(obj, null, 2) + "\n");
    renameSync(tmp, path);
  }
}
