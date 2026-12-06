import { defineConfig, devices } from "@playwright/test";

const baseURL = "http://127.0.0.1:4187";
const pnpmCommand = JSON.stringify(process.env.PNPM_BIN ?? "pnpm");
const smokeSpec = "p0-browser-smoke.e2e.ts";
const mobileSmoke = /RC-06 mocked contract detail remains operable on the configured mobile project/u;
const credentialedSmoke = /settlement and payment detail failures do not show static samples|temporary-password account is forced through password change when configured/u;

export default defineConfig({
  testDir: "./e2e",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1,
  reporter: "line",
  outputDir: "test-results/suites",
  use: { baseURL, trace: "retain-on-failure" },
  webServer: {
    command: `${pnpmCommand} preview --host 127.0.0.1 --port 4187 --strictPort`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 120_000
  },
  projects: [
    {
      name: "smoke",
      testMatch: smokeSpec,
      grepInvert: [mobileSmoke, credentialedSmoke],
      use: devices["Desktop Chrome"]
    },
    {
      name: "smoke-mobile",
      testMatch: smokeSpec,
      grep: mobileSmoke,
      use: { ...devices["iPhone 13"], viewport: { width: 390, height: 844 } }
    },
    {
      name: "responsive",
      testMatch: [
        "responsive-layout-foundation.e2e.ts",
        "ledger-responsive.e2e.ts",
        "flow-detail-responsive.e2e.ts"
      ],
      use: devices["Desktop Safari"]
    },
    {
      name: "workbenches",
      testMatch: [
        "global-search-workbench.e2e.ts",
        "funds-workbench.e2e.ts",
        "payment-workbench.e2e.ts"
      ],
      use: devices["Desktop Chrome"]
    }
  ]
});
