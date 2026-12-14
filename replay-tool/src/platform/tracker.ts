/**
 * Bug-tracker adapter (Phase 2): four operations the orchestrator needs – search by signature,
 * create, comment (occurrence), reopen (regression) – plus close for the tests and the local
 * tracker. Only the orchestrator writes to a tracker, and only after G4 (03_architecture.md §7).
 *
 *   LocalTracker  – a directory of JSON files; the default and the test double.
 *   GitHubTracker – GitHub Issues over REST. The signature is a label `st-sig:<16 hex>` so a
 *                   search is exact. The token comes from the environment (GITHUB_TOKEN), never
 *                   from code. Not used by the tests against the network (fetch is injected).
 *
 * Which tracker .lumen uses is open (Q3); a Jira adapter implements the same interface.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface Occurrence {
  recording_sha256: string;
  recording: string;
  run: string;
  component_version: string;
  window: { start_s: number; end_s: number; persistent: boolean };
  at: string;
}
export interface TrackedIssue {
  id: string;
  title: string;
  body: string;
  signature: string;
  component: string;
  state: "open" | "closed";
  resolution?: "fixed" | "by-design" | "duplicate" | "wont-fix";
  fixed_in?: string;
  severity: string;
  labels: string[];
  occurrences: Occurrence[];
  comments: Array<{ at: string; text: string }>;
  /** what the signature is made of, for near-duplicate search */
  fingerprint?: Fingerprint;
  url?: string;
}
export interface Fingerprint {
  group: string;
  persistent: boolean;
  requirements: string[];
  topics: string[];
}
export interface NewIssue {
  title: string;
  body: string;
  signature: string;
  component: string;
  severity: string;
  labels: string[];
  occurrence: Occurrence;
  fingerprint: Fingerprint;
}

export interface Tracker {
  readonly kind: string;
  search(signature: string, component: string): Promise<TrackedIssue[]>;
  list(component: string): Promise<TrackedIssue[]>;
  create(i: NewIssue): Promise<TrackedIssue>;
  comment(id: string, text: string, occurrence?: Occurrence): Promise<void>;
  reopen(id: string, reason: string, occurrence: Occurrence): Promise<void>;
  close(id: string, resolution: NonNullable<TrackedIssue["resolution"]>, fixedIn?: string): Promise<void>;
  /** Runs fn with exclusive write access to the tracker (publishing from parallel runs). */
  lock<T>(fn: () => Promise<T>): Promise<T>;
}

/**
 * Cross-process lock: a directory created atomically (mkdir fails if it exists). A lock
 * older than staleMs is taken over (its holder died). Waits up to timeoutMs.
 */
export async function withDirLock<T>(lockDir: string, fn: () => Promise<T>, timeoutMs = 60_000, staleMs = 120_000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    try {
      mkdirSync(lockDir);
      break;
    } catch (e: any) {
      if (e.code !== "EEXIST") throw e;
      try {
        if (Date.now() - statSync(lockDir).mtimeMs > staleMs) rmdirSync(lockDir);
      } catch {
        /* released meanwhile */
      }
      if (Date.now() - t0 > timeoutMs) throw new Error(`timed out waiting for the lock ${lockDir}`);
      await new Promise((r) => setTimeout(r, 20 + Math.random() * 30));
    }
  }
  try {
    return await fn();
  } finally {
    rmdirSync(lockDir);
  }
}

/** In-process mutex (a remote tracker; one publisher host). */
function mutex() {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(fn: () => Promise<T>): Promise<T> => {
    const p = tail.then(fn, fn);
    tail = p.catch(() => undefined);
    return p;
  };
}

// ---------------------------------------------------------------- local
export class LocalTracker implements Tracker {
  readonly kind = "local";
  constructor(private dir: string, private prefix = "LUMEN") {
    mkdirSync(dir, { recursive: true });
  }
  private path(id: string) {
    return join(this.dir, `${id}.json`);
  }
  lock<T>(fn: () => Promise<T>): Promise<T> {
    return withDirLock(join(this.dir, ".lock"), fn);
  }
  private all(): TrackedIssue[] {
    return readdirSync(this.dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => JSON.parse(readFileSync(join(this.dir, f), "utf8")) as TrackedIssue)
      .sort((a, b) => Number(a.id.split("-")[1]) - Number(b.id.split("-")[1]));
  }
  private save(i: TrackedIssue) {
    const tmp = `${this.path(i.id)}.tmp`;
    writeFileSync(tmp, JSON.stringify(i, null, 2) + "\n");
    renameSync(tmp, this.path(i.id));
  }
  get(id: string): TrackedIssue {
    if (!existsSync(this.path(id))) throw new Error(`issue ${id} not found`);
    return JSON.parse(readFileSync(this.path(id), "utf8"));
  }
  async search(signature: string, component: string) {
    return this.all().filter((i) => i.signature === signature && i.component === component);
  }
  async list(component: string) {
    return this.all().filter((i) => i.component === component);
  }
  async create(n: NewIssue) {
    const id = `${this.prefix}-${this.all().reduce((m, i) => Math.max(m, Number(i.id.split("-").pop()) || 0), 0) + 1}`;
    const i: TrackedIssue = { id, title: n.title, body: n.body, signature: n.signature, component: n.component, state: "open", severity: n.severity, labels: n.labels, occurrences: [n.occurrence], comments: [], fingerprint: n.fingerprint };
    this.save(i);
    return i;
  }
  async comment(id: string, text: string, occurrence?: Occurrence) {
    const i = this.get(id);
    i.comments.push({ at: new Date().toISOString(), text });
    if (occurrence) i.occurrences.push(occurrence);
    this.save(i);
  }
  async reopen(id: string, reason: string, occurrence: Occurrence) {
    const i = this.get(id);
    i.state = "open";
    i.labels = [...new Set([...i.labels, "regression"])];
    i.comments.push({ at: new Date().toISOString(), text: reason });
    i.occurrences.push(occurrence);
    delete i.resolution;
    this.save(i);
  }
  async close(id: string, resolution: NonNullable<TrackedIssue["resolution"]>, fixedIn?: string) {
    const i = this.get(id);
    i.state = "closed";
    i.resolution = resolution;
    if (fixedIn) i.fixed_in = fixedIn;
    this.save(i);
  }
}

// ---------------------------------------------------------------- GitHub
type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; json(): Promise<any>; text(): Promise<string> }>;

const SIG = "st-sig:";
const COMP = "st-component:";
const META = /<!-- stamptrace (\{.*?\}) -->/s;

export class GitHubTracker implements Tracker {
  readonly kind = "github";
  readonly lock = mutex();
  constructor(
    private repo: string,
    private token = process.env.GITHUB_TOKEN ?? "",
    private fetchFn: Fetch = (globalThis.fetch as unknown as Fetch),
    private api = "https://api.github.com",
  ) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`repository must be owner/name (got ${repo})`);
  }
  private async call(path: string, method = "GET", body?: unknown) {
    const r = await this.fetchFn(`${this.api}${path}`, { method, headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${this.token}`, "X-GitHub-Api-Version": "2022-11-28", ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
    if (!r.ok) throw new Error(`GitHub ${method} ${path}: ${r.status} ${(await r.text()).slice(0, 200)}`);
    return r.status === 204 ? null : r.json();
  }
  private toIssue(g: any): TrackedIssue {
    const labels: string[] = (g.labels ?? []).map((l: any) => (typeof l === "string" ? l : l.name));
    const meta = META.exec(g.body ?? "");
    const m = meta ? JSON.parse(meta[1]) : {};
    return {
      id: String(g.number),
      title: g.title,
      body: g.body ?? "",
      signature: (labels.find((l) => l.startsWith(SIG)) ?? "").slice(SIG.length),
      component: (labels.find((l) => l.startsWith(COMP)) ?? "").slice(COMP.length),
      state: g.state === "closed" ? "closed" : "open",
      resolution: m.resolution ?? (g.state_reason === "not_planned" ? "wont-fix" : g.state === "closed" ? "fixed" : undefined),
      fixed_in: m.fixed_in,
      severity: m.severity ?? "",
      labels,
      occurrences: m.occurrences ?? [],
      comments: [],
      fingerprint: m.fingerprint,
      url: g.html_url,
    };
  }
  async search(signature: string, component: string) {
    const r = await this.call(`/repos/${this.repo}/issues?state=all&per_page=100&labels=${encodeURIComponent(`${SIG}${signature.slice(0, 16)},${COMP}${component}`)}`);
    return (r as any[]).filter((g) => !g.pull_request).map((g) => this.toIssue(g));
  }
  async list(component: string) {
    const out: TrackedIssue[] = [];
    for (let page = 1; page < 50; page++) {
      const r = (await this.call(`/repos/${this.repo}/issues?state=all&per_page=100&page=${page}&labels=${encodeURIComponent(COMP + component)}`)) as any[];
      out.push(...r.filter((g) => !g.pull_request).map((g) => this.toIssue(g)));
      if (r.length < 100) break;
    }
    return out;
  }
  async create(n: NewIssue) {
    const meta = { severity: n.severity, occurrences: [n.occurrence], fingerprint: n.fingerprint };
    const g = await this.call(`/repos/${this.repo}/issues`, "POST", { title: n.title, body: `${n.body}\n\n<!-- stamptrace ${JSON.stringify(meta)} -->`, labels: [...n.labels, `${SIG}${n.signature.slice(0, 16)}`, `${COMP}${n.component}`, `severity:${n.severity}`] });
    return this.toIssue(g);
  }
  async comment(id: string, text: string) {
    await this.call(`/repos/${this.repo}/issues/${id}/comments`, "POST", { body: text });
  }
  async reopen(id: string, reason: string) {
    await this.call(`/repos/${this.repo}/issues/${id}`, "PATCH", { state: "open" });
    await this.call(`/repos/${this.repo}/issues/${id}/labels`, "POST", { labels: ["regression"] });
    await this.comment(id, reason);
  }
  async close(id: string, resolution: NonNullable<TrackedIssue["resolution"]>) {
    await this.call(`/repos/${this.repo}/issues/${id}`, "PATCH", { state: "closed", state_reason: resolution === "fixed" ? "completed" : "not_planned" });
  }
}

export function trackerFromSpec(spec: string, storeRoot: string): Tracker {
  if (spec.startsWith("local:")) return new LocalTracker(spec.slice(6));
  if (spec === "local") return new LocalTracker(join(storeRoot, "tracker"));
  if (spec.startsWith("github:")) return new GitHubTracker(spec.slice(7));
  throw new Error(`unknown tracker ${spec} (local | local:<dir> | github:<owner/repo>)`);
}
