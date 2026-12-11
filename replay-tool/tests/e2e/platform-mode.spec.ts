/** Platform mode (Phase 2): a link opens the recording from storage and checks its SHA-256. */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

const SHA = createHash("sha256").update(readFileSync("public/demo.mcap")).digest("hex");

async function go(page: Page, hash: string) {
  await page.goto("/");
  await page.evaluate(() => localStorage.setItem("lumen.prefs", JSON.stringify({ tourDone: true })));
  await page.goto(`/${hash}`);
  await page.reload();
}

test("a platform link opens the recording at the given moment when the SHA-256 matches", async ({ page }) => {
  await go(page, `#?src=${encodeURIComponent("./demo.mcap")}&sha256=${SHA}&t=8.000&view=replay`);
  await expect(page.locator(".replay")).toBeVisible({ timeout: 60_000 });
  await expect(page.locator(".time-display .num")).toContainText("8.000");
});

test("a wrong SHA-256 refuses the recording; a non-https foreign source is not fetched", async ({ page }) => {
  await go(page, `#?src=${encodeURIComponent("./demo.mcap")}&sha256=${"0".repeat(64)}`);
  await expect(page.getByText(/Integrity check failed/)).toBeVisible({ timeout: 60_000 });
  const requests: string[] = [];
  page.on("request", (r) => requests.push(r.url()));
  await go(page, `#?src=${encodeURIComponent("http://example.com/x.mcap")}`);
  await expect(page.getByText(/not on https or on this site/)).toBeVisible({ timeout: 30_000 });
  expect(requests.some((u) => u.includes("example.com"))).toBe(false);
});
