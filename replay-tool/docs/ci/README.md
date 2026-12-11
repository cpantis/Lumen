# Gating a component with StampTrace in CI

The CLI evaluates the requirements of `config/thresholds.yaml` (or your own file) on a
recording and exits with a code that a CI job can use as a gate. All outputs are versioned
artefacts with provenance (commit, thresholds hash, runtime) and a content `id` that does
not change between runs on the same inputs.

```bash
npx tsx scripts/metrics-cli.ts recording.mcap --thresholds my-component.yaml \
  --out out/report --junit out/report/junit.xml --gate derived-safety
```

| `--gate` | Exit code 1 when | Use as |
|---|---|---|
| `derived` (default) | any requirement of the derived profile fails | strict regression check |
| `derived-safety` | a **safety-critical** requirement of the derived profile fails | merge / nightly gate: "no worse than before" on what matters for the user |
| `strict-safety` | a safety-critical requirement of the strict profile fails | release gate: "ready for the product" (waivers are a human decision) |
| `none` | never (only a broken run exits ≠ 0) | reporting only |

Exit code 2 = usage error or invalid thresholds file (unknown key, unknown kind, or a
parameter that no rule reads: such a file is rejected instead of silently ignored).

## Files written to `--out`

| File | Schema | Content |
|---|---|---|
| `metrics.json` | `lumen.metrics/v1` | per-topic rates, gaps, content ratios; per-edge latency; Python-suite metrics per output |
| `report-derived.json`, `report-strict.json` | `lumen.report/v1` | per requirement: verdict, kind, parameters, per-topic measured / limit / unit / margin; every violation located in time |
| `junit.xml` (with `--junit`) | JUnit XML | one test case per requirement and profile |

Report invariant: a requirement is **FAIL if and only if it has at least one located
violation**. Per-message exceedances tolerated by the verdict's statistic (e.g. a few
messages above 2 × a p95 limit while the p95 passes) are counted in the topic note, not
listed as violations. A per-topic FAIL with no located event gets one summary violation
spanning the topic.

## Example job (GitHub Actions)

```yaml
- run: npm ci
  working-directory: replay-tool
- run: npx tsx scripts/metrics-cli.ts "$RECORDING" --thresholds "$THRESHOLDS" --out out/report --junit out/report/junit.xml --gate derived-safety
  working-directory: replay-tool
- uses: actions/upload-artifact@v4
  if: always()
  with: { name: stamptrace-report, path: replay-tool/out/report/ }
```

`GIT_COMMIT` (or `GITHUB_SHA`) is used for provenance when set; otherwise the CLI reads
the commit with `git` and marks uncommitted changes as `code_dirty: true`.
