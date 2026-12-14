/**
 * Versioned artefact envelope: schema name, provenance and a content id.
 *
 * Every machine-readable file the CLI writes carries `schema` (e.g. "lumen.report/v1")
 * and `provenance` (tool and version, code commit, thresholds hash, runtime, core
 * libraries). `id` is the SHA-256 of the canonical JSON of the artefact **without**
 * `generated_at` and `id`, so re-running the same recording with the same code and the
 * same thresholds gives the same id (reproducibility, STD-10), while the timestamp still
 * says when the file was written.
 */
import { sha256Hex } from "./sha256";

export interface Provenance {
  tool: string;
  tool_version: string;
  /** git commit of the code that produced the artefact, or "unknown" */
  code_commit: string;
  /** true when the working tree had uncommitted changes (results not tied to a commit) */
  code_dirty?: boolean;
  /** SHA-256 of the exact thresholds text used, when applicable */
  thresholds_sha256?: string;
  thresholds_file?: string;
  runtime: string;
  core_libraries: string;
}

/** Canonical JSON: object keys sorted recursively; arrays keep their order. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(",")}}`;
}

/** Content id of an artefact: sha256 of its canonical JSON without `id` and `generated_at`. */
export function contentId(artefact: Record<string, unknown>): string {
  const { id: _id, generated_at: _g, ...rest } = artefact;
  return sha256Hex(new TextEncoder().encode(canonicalJson(rest)));
}

/** Returns the artefact with `schema`, `provenance` and `id` set (id computed last). */
export function seal<T extends Record<string, unknown>>(schema: string, provenance: Provenance, body: T): T & { schema: string; provenance: Provenance; id: string } {
  const out = { schema, provenance, ...body } as T & { schema: string; provenance: Provenance; id: string };
  out.id = contentId(out);
  return out;
}
