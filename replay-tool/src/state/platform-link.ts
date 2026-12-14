/**
 * Platform-mode links (pure, testable without a browser): which sources may be fetched, and
 * whether a downloaded recording may be shown given the integrity value the link carries.
 */
export function allowedSource(src: string, base = globalThis.location?.href ?? "https://invalid.invalid/"): URL | null {
  try {
    const u = new URL(src, base);
    if (u.protocol === "https:" || u.origin === new URL(base).origin) return u;
  } catch {
    /* not a URL */
  }
  return null;
}

/** null when the file may be shown; otherwise the reason it may not (no expectation: nothing to check). */
export function integrityProblem(expected: string | undefined, actual: string | undefined): string | null {
  if (expected === undefined) return null;
  if (!/^[0-9a-f]{64}$/i.test(expected)) return "The link carries an integrity value that is not a SHA-256; the recording was not opened.";
  if (!actual) return "The SHA-256 of the downloaded recording could not be computed, so the link's integrity value cannot be checked; it was not opened.";
  if (actual.toLowerCase() !== expected.toLowerCase()) return `Integrity check failed: the downloaded recording has SHA-256 ${actual.slice(0, 12)}…, the link expects ${expected.slice(0, 12)}…. It was not opened.`;
  return null;
}

