/**
 * Review track D (docs/review/REVIEW.md): platform-mode links fail closed.
 *  RV-D-03  a malformed integrity value refused the check silently and opened the file.
 *  Script injection through #? parameters: no dialog, no foreign request, nothing rendered as HTML.
 */
import { expect, test, type Page } from "@playwright/test";

async function go(page: Page, hash: string) {
  await page.goto("/");
  await page.evaluate(() => localStorage.setItem("lumen.prefs", JSON.stringify({ tourDone: true })));
  await page.goto(`/${hash}`);
  await page.reload();
}

test("RV-D-03: a malformed sha256 refuses the recording instead of skipping the check", async ({ page }) => {
  await go(page, `#?src=${encodeURIComponent("./demo.mcap")}&sha256=abc123`);
  await expect(page.getByText(/not a SHA-256; the recording was not opened/)).toBeVisible({ timeout: 60_000 });
  await expect(page.locator(".replay")).toHaveCount(0);
});

test("URL parameters cannot inject script or fetch a non-https source", async ({ page }) => {
  const dialogs: string[] = [];
  const requests: string[] = [];
  page.on("dialog", (d) => (dialogs.push(d.message()), d.dismiss()));
  page.on("request", (r) => requests.push(r.url()));
  for (const src of ["javascript:alert(1)", "data:text/html,<script>alert(1)</script>", "http://example.com/x.mcap"]) {
    await go(page, `#?src=${encodeURIComponent(src)}`);
    await expect(page.getByText(/not on https or on this site/)).toBeVisible({ timeout: 30_000 });
  }
  const evil = encodeURIComponent('<img src=x onerror="alert(2)">');
  await go(page, `#?src=${encodeURIComponent("./demo.mcap")}&view=${evil}&t=${evil}`);
  await expect(page.locator(".topbar")).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(1500);
  expect(dialogs).toEqual([]);
  expect(await page.locator("img[src='x']").count()).toBe(0);
  expect(requests.some((u) => u.includes("example.com") || u.startsWith("data:"))).toBe(false);
});
