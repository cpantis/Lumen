import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";

/** Git commit embedded in every export for traceability (falls back to "dev"). */
function gitCommit(): string {
  try {
    return execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return "dev";
  }
}

/**
 * The security headers the deployment sends (vercel.json, rule "/(.*)"), Content-Security-Policy
 * included. `vite preview` sends them too, so the e2e tests run under the production policy.
 */
function deployedHeaders(): Record<string, string> {
  const v = JSON.parse(readFileSync(new URL("./vercel.json", import.meta.url), "utf8")) as { headers: { source: string; headers: { key: string; value: string }[] }[] };
  const all = v.headers.find((h) => h.source === "/(.*)");
  return Object.fromEntries((all?.headers ?? []).map((h) => [h.key, h.value]));
}

export default defineConfig({
  plugins: [react()],
  base: "./",
  define: {
    __APP_VERSION__: JSON.stringify(process.env.npm_package_version ?? "1.0.0"),
    __GIT_COMMIT__: JSON.stringify((process.env.GIT_COMMIT ?? process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7)) || gitCommit()),
  },
  worker: { format: "es" },
  build: { target: "es2022", chunkSizeWarningLimit: 2500 },
  server: { port: 5173 },
  preview: { headers: deployedHeaders() },
  test: {
    include: ["src/**/*.test.ts", "tests/unit/**/*.test.ts"],
    environment: "node",
  },
} as never);
