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
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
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

export class Store {
  constructor(readonly root: string) {
    mkdirSync(join(root, "artefacts"), { recursive: true });
    mkdirSync(join(root, "runs"), { recursive: true });
  }

  /** Writes an artefact (idempotent: the same content gives the same id and file). */
  put<T>(e: Omit<Envelope<T>, "id" | "created_at">): Envelope<T> {
    const id = envelopeId(e as Omit<Envelope, "id" | "created_at">);
    const path = join(this.root, "artefacts", `${id}.json`);
    if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8")) as Envelope<T>;
    const full: Envelope<T> = { ...e, id, created_at: new Date().toISOString() } as Envelope<T>;
    this.atomicWrite(path, full);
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
    return readdirSync(join(this.root, "artefacts"))
      .filter((f) => f.endsWith(".json"))
      .map((f) => JSON.parse(readFileSync(join(this.root, "artefacts", f), "utf8")) as Envelope)
      .filter((e) => !schema || e.schema === schema);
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
