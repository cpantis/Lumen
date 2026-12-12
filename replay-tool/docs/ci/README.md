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

Every gate except `none` also exits 1 on a **safety-critical requirement that selected no topic** (N/A with nothing evaluated, printed as `unverified safety requirement(s)`): nothing in the recording verified it, e.g. the component's output channel exists but has no message, or the requirement set does not fit the recording. Channels declared without any message are printed as `warning:` lines.

Exit code 2 = usage error or invalid thresholds file (unknown key, unknown kind, a parameter
that no rule reads, a required parameter missing, a wrong type or a value out of range: such a
file is rejected instead of silently ignored). The catalogue of kinds and parameter schemas:
`npm run tool -- kinds`; a quality check of the file: `npm run tool -- lint-thresholds`.

## Files written to `--out`

| File | Schema | Content |
|---|---|---|
| `metrics.json` | `lumen.metrics/v1` | per-topic rates, gaps, content ratios; per-edge latency; Python-suite metrics per output; cloud ↔ depth consistency per FOV (`--no-consistency` skips it) |
| `report-derived.json`, `report-strict.json` | `lumen.report/v1` | per requirement: verdict, kind, parameters, per-topic measured / limit / unit / margin; every violation located in time |
| `clusters-<profile>.json` | `lumen.clusters/v1` | violations grouped by cause: same causal group (FOV ∪ exact edges), same persistence, overlapping windows; per cluster a `signature` stable across recordings and a heuristic `origin_hint` |
| `issue-drafts-<profile>.json` | `lumen.issue-drafts/v1` | structured evidence per cluster (requirements, window in relative and absolute ns, members, impact, deep link, reproduction steps, figure); no prose, no severity |
| `figures/<profile>-C<n>.svg` | SVG | message ticks per topic, violations, cluster window, latency panel |
| `impact.json` | `lumen.impact/v1` | walking speed (IMU or assumption) and the worst "blind" moments in metres walked |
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
