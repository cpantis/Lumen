/**
 * Evidence references: the only way a number may appear in text written by an agent (STD-01:
 * every figure is measured). The agent writes `{{ev:<artefact>#<json-pointer>[|format]}}`; this
 * resolver checks the text and substitutes the measured values. It rejects:
 *   - any digit outside a reference and outside an allowed identifier (bare number),
 *   - a reference to an unknown artefact, a pointer that does not exist, or a value that is not
 *     a number / string,
 *   - an unknown format.
 * Allowed identifiers carry digits but are not quantities: requirement / standard ids
 * (REQ-CON-01, STD-04), cluster ids (C3), faults (F7), defects (D1), questions (Q2), gates (G1),
 * agents (A6), phases ("Phase 0b"), and inline code spans (`/cam_front/points`) unless a code
 * span is itself a number. The resolution record (artefact id, pointer, value) is returned for
 * the audit trail.
 */

export interface Artefact {
  /** content id (lumen.*\/v1 envelopes carry one); used in the audit record */
  id?: string;
  body: unknown;
}

export interface ResolvedRef {
  ref: string;
  artefact: string;
  artefact_id?: string;
  pointer: string;
  value: number | string;
  rendered: string;
}

export interface RefProblem {
  kind: "bare-number" | "unknown-artefact" | "bad-pointer" | "not-a-value" | "bad-format";
  at: number;
  text: string;
  message: string;
}

export interface ResolveResult {
  ok: boolean;
  rendered: string;
  refs: ResolvedRef[];
  problems: RefProblem[];
}

const REF = /\{\{ev:([A-Za-z0-9_.-]+)#([^|}]*)(?:\|([^}]*))?\}\}/g;
/** identifiers with digits that are not quantities */
export const DEFAULT_ALLOWED: RegExp[] = [
  /\b(?:REQ|STD|GS|RISK|ASM|REQ-PLAT)(?:-[A-Z0-9]+)+\b/g,
  /\b[CFDQGAMR]\d{1,3}\b/g,
  /\b[A-Z][A-Z0-9]{1,9}-\d{1,7}\b/g, // tracker keys (LUMEN-12, ABC-345)
  /\b(?:90|95|99) ?% (?:CI|confidence)\b/g, // confidence level of an interval (a convention, not a measurement)
  /\bPhase [0-9][a-z]?\b/g,
  /`[^`\n]+`/g,
];

/** RFC 6901 JSON pointer ("/results/3/per_topic/0/measured"); "" = the whole document. */
export function jsonPointer(doc: unknown, pointer: string): { found: boolean; value?: unknown } {
  if (pointer === "") return { found: true, value: doc };
  if (!pointer.startsWith("/")) return { found: false };
  let cur: unknown = doc;
  for (const raw of pointer.slice(1).split("/")) {
    const k = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(cur)) {
      if (!/^(0|[1-9]\d*)$/.test(k) || +k >= cur.length) return { found: false };
      cur = cur[+k];
    } else if (cur && typeof cur === "object" && Object.prototype.hasOwnProperty.call(cur, k)) cur = (cur as Record<string, unknown>)[k];
    else return { found: false };
  }
  return { found: true, value: cur };
}

function format(v: number | string, fmt: string | undefined): string | undefined {
  if (typeof v === "string") return fmt ? undefined : v;
  if (!fmt) return String(+v.toPrecision(6));
  let m;
  if ((m = /^fixed:(\d)$/.exec(fmt))) return v.toFixed(+m[1]);
  if ((m = /^pct(?::(\d))?$/.exec(fmt))) return `${(v * 100).toFixed(m[1] ? +m[1] : 1)} %`;
  if ((m = /^ms(?::(\d))?$/.exec(fmt))) return `${(v / 1e6).toFixed(m[1] ? +m[1] : 1)} ms`;
  if ((m = /^s(?::(\d))?$/.exec(fmt))) return `${v.toFixed(m[1] ? +m[1] : 2)} s`;
  if (fmt === "int") return Number.isInteger(v) ? String(v) : undefined;
  return undefined;
}

/**
 * A string value from data (a topic name comes from the recording, so from anyone) rendered into
 * Markdown: plain words stay as they are; anything Markdown or a tracker could act on (mentions,
 * links, HTML, emphasis, line breaks) becomes an inline code span, where it is inert text.
 */
export function markdownData(v: string): string {
  if (/^[A-Za-z0-9 /_.,:;+=%°()\-]*$/.test(v)) return v;
  const flat = v.replace(/[\r\n\t]+/g, " ").replace(/`/g, "'");
  return "`" + flat + "`";
}

export function resolveRefs(text: string, artefacts: Record<string, Artefact>, allowed: RegExp[] = DEFAULT_ALLOWED, opts: { markdownStrings?: boolean } = {}): ResolveResult {
  const problems: RefProblem[] = [];
  const refs: ResolvedRef[] = [];
  // 1. bare numbers: blank out references and allowed identifiers, then look for digits
  const mask = text.split("");
  const blank = (s: number, e: number) => {
    for (let i = s; i < e; i++) if (mask[i] !== "\n") mask[i] = " ";
  };
  for (const m of text.matchAll(REF)) blank(m.index!, m.index! + m[0].length);
  for (const re of allowed)
    for (const m of text.matchAll(new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g"))) {
      // a code span that is just a number is still a number
      if (m[0].startsWith("`") && /^`\s*[-+]?\d[\d.,eE+-]*\s*%?\s*`$/.test(m[0])) continue;
      blank(m.index!, m.index! + m[0].length);
    }
  const masked = mask.join("");
  for (const m of masked.matchAll(/[-+]?\d[\d.,]*/g)) {
    // context for the message: the original word around the digit
    const s = Math.max(0, m.index! - 12);
    problems.push({ kind: "bare-number", at: m.index!, text: m[0], message: `bare number "${m[0]}" in "…${text.slice(s, m.index! + m[0].length + 12).replace(/\n/g, " ")}…": cite a measurement with {{ev:artefact#pointer}}` });
  }
  // 2. resolve references
  const rendered = text.replace(REF, (whole, name: string, pointer: string, fmt: string | undefined, at: number) => {
    const art = artefacts[name];
    if (!art) {
      problems.push({ kind: "unknown-artefact", at, text: whole, message: `unknown artefact "${name}" (known: ${Object.keys(artefacts).join(", ") || "none"})` });
      return whole;
    }
    const r = jsonPointer(art.body, pointer);
    if (!r.found) {
      problems.push({ kind: "bad-pointer", at, text: whole, message: `"${pointer}" does not exist in ${name}` });
      return whole;
    }
    if (!(typeof r.value === "number" && Number.isFinite(r.value)) && typeof r.value !== "string") {
      problems.push({ kind: "not-a-value", at, text: whole, message: `"${pointer}" in ${name} is ${r.value === null ? "null" : Array.isArray(r.value) ? "an array" : typeof r.value}, not a number or a string` });
      return whole;
    }
    const formatted = format(r.value as number | string, fmt);
    const out = formatted !== undefined && opts.markdownStrings && typeof r.value === "string" ? markdownData(formatted) : formatted;
    if (out === undefined) {
      problems.push({ kind: "bad-format", at, text: whole, message: `format "${fmt}" does not apply to ${typeof r.value} ${JSON.stringify(r.value)} (formats: fixed:N, pct[:N], ms[:N], s[:N], int)` });
      return whole;
    }
    refs.push({ ref: whole, artefact: name, artefact_id: art.id, pointer, value: r.value as number | string, rendered: out });
    return out;
  });
  problems.sort((x, y) => x.at - y.at);
  return { ok: problems.length === 0, rendered, refs, problems };
}
