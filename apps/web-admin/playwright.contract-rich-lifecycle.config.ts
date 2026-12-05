import { defineConfig, devices } from "@playwright/test";

const baseURL = "http://127.0.0.1:54927";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "contract-rich-lifecycle.e2e.ts",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers: 1,
  reporter: "list",
  use: { baseURL, serviceWorkers: "block", actionTimeout: 10_000, trace: "retain-on-failure" },
  webServer: {
    command: "pnpm preview --host 127.0.0.1 --port 54927 --strictPort",
    url: baseURL,
    reuseExistingServer: false,
    timeout: 60_000
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 1000 } } }]
});
