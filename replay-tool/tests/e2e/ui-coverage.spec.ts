/**
 * Regression tests for the UI coverage review (docs/review/UI_COVERAGE.md, stage 4).
 * Each test fails on the code before the fix.
 */
import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

const OUT = path.resolve("test-results/ui-coverage");
const ESTIMATOR = path.join(OUT, "estimator.mcap");

test.beforeAll(() => {
  mkdirSync(OUT, { recursive: true });
  // an estimator recording: its topics match none of the camera requirements' selectors
  execFileSync("npx", ["tsx", "scripts/gen-estimator.ts", ESTIMATOR, "--seconds", "10"], { stdio: "ignore" });
});

async function start(page: Page) {
  await page.goto("/?features=default");
  await page.evaluate(() => localStorage.setItem("lumen.prefs", JSON.stringify({ tourDone: true, theme: "dark" })));
  await page.reload();
}

async function openDemoRequirements(page: Page) {
  await start(page);
  await page.getByTestId("demo").click();
  await expect(page.locator(".replay")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("tab", { name: /Requirements & tests/ }).click();
}

async function downloadJson(page: Page, name: string | RegExp): Promise<Record<string, unknown>> {
  const [d] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name }).first().click()]);
  return JSON.parse(readFileSync((await d.path())!, "utf8"));
}

test("UI-02: a safety requirement that nothing verified is called out, not shown as a quiet N/A", async ({ page }) => {
  await start(page);
  await page.setInputFiles("[data-testid=file-input]", ESTIMATOR);
  await expect(page.locator("nav.nav")).toBeVisible({ timeout: 60_000 });
  await page.getByRole("tab", { name: /Requirements & tests/ }).click();
  const alert = page.getByTestId("unverified-safety");
  await expect(alert).toBeVisible();
  await expect(alert).toContainText("Unverified safety requirements");
  await expect(alert).toContainText(/REQ-[A-Z]+-\d\d/);
  await expect(alert).toContainText("N/A does not mean PASS");
});

test("UI-02: no warning when every safety requirement was verified", async ({ page }) => {
  await openDemoRequirements(page);
  await expect(page.getByTestId("results-table").or(page.locator(".t").first())).toBeVisible();
  await expect(page.getByTestId("unverified-safety")).toHaveCount(0);
});

test("UI-03: reports and metrics exported from the app carry the CLI envelope, with a reproducible id", async ({ page }) => {
  await openDemoRequirements(page);
  const r1 = await downloadJson(page, "report-derived.json");
  expect(r1.schema).toBe("lumen.report/v1");
  expect(r1.id).toMatch(/^[0-9a-f]{64}$/);
  const prov = r1.provenance as Record<string, string>;
  expect(prov.tool).toBe("StampTrace app");
  expect(prov.thresholds_sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(prov.core_libraries).toContain("@mcap/core");
  expect(typeof r1.generated_at).toBe("string");
  const r2 = await downloadJson(page, "report-derived.json");
  expect(r2.id).toBe(r1.id); // same recording, code and thresholds → same id
  const m = await downloadJson(page, /metrics\.json \(app/);
  expect(m.schema).toBe("lumen.metrics/v1");
  expect(m.id).toMatch(/^[0-9a-f]{64}$/);
});

test("UI-04: violations are grouped into candidate problems, each with an issue draft", async ({ page }) => {
  await openDemoRequirements(page);
  const table = page.getByTestId("candidate-problems");
  await expect(table).toBeVisible();
  const summary = await page.getByTestId("cluster-summary").innerText();
  const [, v, c] = summary.match(/(\d+) violations → (\d+) candidate problems/)!;
  expect(Number(c)).toBeGreaterThan(0);
  expect(Number(c)).toBeLessThanOrEqual(Number(v));
  await expect(table.locator("tbody > tr")).toHaveCount(Number(c));
  await table.getByRole("button", { name: "Details C1" }).click();
  const draft = page.getByTestId("issue-draft");
  await expect(draft).toContainText("Steps to reproduce");
  await expect(draft.locator("ol li").first()).toBeVisible();
  await expect(draft.getByRole("link")).toHaveAttribute("href", /#\?.*t=/);
  const d = await downloadJson(page, /issue-drafts-derived\.json/);
  expect(d.schema).toBe("lumen.issue-drafts/v1");
  expect((d.drafts as unknown[]).length).toBe(Number(c));
});

test("UI-07: the thresholds editor shows the requirement lint", async ({ page }) => {
  await openDemoRequirements(page);
  await expect(page.getByTestId("thresholds-lint")).toHaveCount(0);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "YAML thresholds" });
  await editor.fill((await editor.inputValue()).replace("Camera inputs are published at a constant rate", "Camera inputs are published quickly"));
  const lint = page.getByTestId("thresholds-lint");
  await expect(lint).toBeVisible();
  await expect(lint).toContainText('vague word "quickly"');
  await expect(lint).toContainText("REQ-IN-01");
});
