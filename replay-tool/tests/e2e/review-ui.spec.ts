/**
 * Regression tests for the UI review (docs/review/REVIEW.md, track A).
 */
import { expect, test } from "@playwright/test";
import path from "node:path";

async function start(page: import("@playwright/test").Page, prefs: Record<string, unknown> = {}) {
  await page.goto("/?features=all");
  await page.evaluate((p) => localStorage.setItem("lumen.prefs", JSON.stringify({ tourDone: true, theme: "dark", ...p })), prefs);
  await page.reload();
}

test("RV-A-01: a damaged recording says so in the replay view, with a way to the details", async ({ page }) => {
  await start(page);
  await page.setInputFiles("[data-testid=file-input]", path.resolve("fixtures/realworld/corrupt_chunk.mcap"));
  const banner = page.getByTestId("integrity-banner");
  await expect(banner).toBeVisible({ timeout: 60_000 });
  await expect(banner).toContainText(/damaged and (was|were) skipped/);
  await expect(banner).toContainText("0.00 s – 3.61 s");
  await banner.getByRole("button", { name: "Details in Inventory" }).click();
  await expect(page.getByRole("tab", { name: /Inventory/, selected: true })).toBeVisible();
});

test("RV-A-01: a complete recording shows no integrity banner", async ({ page }) => {
  await start(page);
  await page.getByTestId("demo").click();
  await expect(page.locator(".replay")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("integrity-banner")).toHaveCount(0);
});

test("RV-A-02/03: Romanian UI translates the status badge and the latency strip; no placeholder sentence at t = 0", async ({ page }) => {
  await start(page, { lang: "ro" });
  await page.getByTestId("demo").click();
  await expect(page.locator(".replay")).toBeVisible({ timeout: 60_000 });
  const strip = page.getByTestId("latency-strip");
  await expect(strip).toContainText("Latență live");
  await expect(strip).not.toContainText("— walked");
  await expect(page.getByText("Fără date").first()).toBeVisible();
  await expect(page.getByText("No data", { exact: true })).toHaveCount(0);
});

test("RV-A-04: the error screen gives no unrelated hint", async ({ page }) => {
  await start(page);
  await page.setInputFiles("[data-testid=file-input]", { name: "empty.mcap", mimeType: "application/octet-stream", buffer: Buffer.alloc(0) });
  await expect(page.getByRole("alert")).toContainText("too small to be MCAP");
  await expect(page.getByRole("alert")).not.toContainText("Truncated files are read sequentially");
});
