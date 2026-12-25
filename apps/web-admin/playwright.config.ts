import { defineConfig, devices } from "@playwright/test";

const isCI = process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true";
const baseURL = isCI ? "http://127.0.0.1:4173" : (process.env.WEB_BASE_URL ?? "http://127.0.0.1:5173");
const pnpmCommand = JSON.stringify(process.env.PNPM_BIN ?? "pnpm");
const mobileSmokePattern =
  /RC-06 mocked contract detail remains operable on the configured mobile project|@webkit-mobile/u;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "*.e2e.ts",
  timeout: 30_000,
  // Production-build chunks can take longer than Playwright's 5 s default on hosted CI.
  expect: { timeout: 15_000 },
  workers: isCI ? 1 : undefined,
  reporter: isCI
    ? [["line"], ["html", { open: "never", outputFolder: "playwright-report" }]]
    : [["list"]],
  use: {
    baseURL,
    trace: "retain-on-failure"
  },
  webServer: {
    command: isCI
      ? `${pnpmCommand} preview --host 127.0.0.1 --port 4173 --strictPort`
      : `${pnpmCommand} dev --host 127.0.0.1 --force`,
    url: baseURL,
    reuseExistingServer: !isCI,
    timeout: 120_000
  },
  projects: [
    {
      name: "chromium",
      grepInvert: mobileSmokePattern,
      use: { ...devices["Desktop Chrome"] }
    },
    {
      name: "webkit-mobile",
      grep: mobileSmokePattern,
      use: {
        ...devices["iPhone 13"],
        viewport: { width: 390, height: 844 }
      }
    }
  ]
});
