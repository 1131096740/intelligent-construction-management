import assert from "node:assert/strict";
import test from "node:test";
import {
  RELEASE_MANIFEST_STEPS,
  runReleaseManifestChecks
} from "./inspect-release-manifests.mjs";

function createFakeDeps(calls, overrides = {}) {
  const nestRoutes = [{ method: "GET", path: "/health" }];
  const nestManifest = { schemaVersion: 1, routes: nestRoutes };
  const webManifest = {
    status: "ready",
    summary: { transportWrapperCount: 1, mainRequestBindingCount: 1 },
    wrappers: []
  };
  const pageManifest = {
    status: "ready",
    summary: { registeredActionCount: 1, blockerCount: 0 },
    actions: []
  };
  const routeUsage = {
    status: "ready",
    summary: { routeCount: 1, unclassifiedCount: 0 },
    routes: []
  };
  const userFillInventory = {
    status: "ready",
    summary: {
      activeBusinessActionCount: 1,
      technicalActionCount: 0,
      retiredWriteEntryCount: 0,
      retainedReadonlyExitCount: 0,
      blockerCount: 0
    }
  };
  const pol21Report = { status: "ready", mainlineCount: 15, blockers: [] };

  return {
    inspectNestManifest: async () => {
      calls.push("inspectNestManifest");
      return nestRoutes;
    },
    renderNestManifest: () => JSON.stringify(nestManifest),
    checkNestManifest: async ({ mode }) => {
      assert.equal(mode, "check");
      calls.push("checkNestManifest");
    },
    inspectWebManifest: async ({ nestManifest: passedNest }) => {
      assert.deepEqual(passedNest, nestManifest);
      calls.push("inspectWebManifest");
      return webManifest;
    },
    renderWebManifest: () => JSON.stringify(webManifest),
    checkWebManifest: async ({ mode }) => {
      assert.equal(mode, "check");
      calls.push("checkWebManifest");
    },
    inspectPageManifest: async ({ webManifest: passedWeb, nestManifest: passedNest }) => {
      assert.equal(passedWeb, webManifest);
      assert.deepEqual(passedNest, nestManifest);
      calls.push("inspectPageManifest");
      return pageManifest;
    },
    renderPageManifest: () => JSON.stringify(pageManifest),
    checkPageManifest: async ({ mode }) => {
      assert.equal(mode, "check");
      calls.push("checkPageManifest");
    },
    inspectUsageManifest: async ({ nestManifest: passedNest, webManifest: passedWeb }) => {
      assert.deepEqual(passedNest, nestManifest);
      assert.equal(passedWeb, webManifest);
      calls.push("inspectUsageManifest");
      return routeUsage;
    },
    renderUsageManifest: () => JSON.stringify(routeUsage),
    checkUsageManifest: async ({ mode, allowMissing }) => {
      assert.equal(mode, "check");
      assert.equal(allowMissing, true);
      calls.push("checkUsageManifest");
    },
    inspectUserFill: async ({ pageManifest: passedPage, routeUsageManifest: passedUsage }) => {
      assert.equal(passedPage, pageManifest);
      assert.equal(passedUsage, routeUsage);
      calls.push("inspectUserFill");
      return userFillInventory;
    },
    renderUserFill: () => JSON.stringify(userFillInventory),
    checkUserFill: async ({ mode, allowMissing }) => {
      assert.equal(mode, "check");
      assert.equal(allowMissing, true);
      calls.push("checkUserFill");
    },
    runContractWorkbench: async (args, opts) => {
      assert.deepEqual(args, ["--check", "docs/product/contract-workbench-capability-matrix.md"]);
      assert.deepEqual(opts.runtimeRoutes, ["GET /health"]);
      assert.equal(opts.liveWebManifest, webManifest);
      assert.equal(opts.routeUsage, routeUsage);
      calls.push("runContractWorkbench");
      return {
        status: "matched",
        target: "docs/product/contract-workbench-capability-matrix.md",
        evidence: { runtimeRouteCount: 1 }
      };
    },
    runPol21: async (args) => {
      assert.deepEqual(args, ["--check", "--require-ready"]);
      calls.push("runPol21");
      return pol21Report;
    },
    runPol23: async (args, opts) => {
      assert.deepEqual(args, ["--check", "--require-ready"]);
      assert.equal(opts.userFillInventory, userFillInventory);
      assert.equal(opts.pol21Report, pol21Report);
      calls.push("runPol23");
      return { status: "ready" };
    },
    runContractMutationAuthority: async (args, opts) => {
      assert.deepEqual(args, ["--check"]);
      assert.equal(opts.nestManifest, nestRoutes);
      assert.equal(opts.routeUsage, routeUsage);
      assert.equal(opts.checkNestManifest, false);
      calls.push("runContractMutationAuthority");
      return {
        status: "ready",
        summary: { routeCount: 1, advertisedActionCount: 1 }
      };
    },
    runCapabilityMatrix: async (args, opts) => {
      assert.deepEqual(args, ["--check", "--require-ready"]);
      assert.deepEqual(opts.precomputed.nestManifest, nestManifest);
      assert.equal(opts.precomputed.webManifest, webManifest);
      assert.equal(opts.precomputed.pageManifest, pageManifest);
      assert.equal(opts.precomputed.usageManifest, routeUsage);
      calls.push("runCapabilityMatrix");
      return { status: "ready", summary: { routeCount: 1, blockerCount: 0 } };
    },
    ...overrides
  };
}

test("release manifest orchestration builds once and runs each shared inspection pass exactly once", async () => {
  const buildCalls = [];
  const stepCalls = [];
  const stdout = { lines: [], write(text) { this.lines.push(text); } };
  const stderr = { lines: [], write(text) { this.lines.push(text); } };

  const status = await runReleaseManifestChecks({
    runCommand(command, args) {
      buildCalls.push({ command, args });
      return 0;
    },
    stdout,
    stderr,
    deps: createFakeDeps(stepCalls)
  });

  assert.equal(status, 0);
  assert.equal(RELEASE_MANIFEST_STEPS.length, 11);
  assert.equal(buildCalls.length, 1);
  assert.deepEqual(buildCalls[0].args, ["--filter", "@jiangkong/api", "build"]);
  assert.deepEqual(stepCalls, [
    "inspectNestManifest",
    "checkNestManifest",
    "inspectWebManifest",
    "checkWebManifest",
    "inspectPageManifest",
    "checkPageManifest",
    "inspectUsageManifest",
    "checkUsageManifest",
    "inspectUserFill",
    "checkUserFill",
    "runContractWorkbench",
    "runPol21",
    "runPol23",
    "runContractMutationAuthority",
    "runCapabilityMatrix"
  ]);
  assert.equal(stepCalls.filter((c) => c === "inspectNestManifest").length, 1);
  assert.equal(stepCalls.filter((c) => c === "inspectWebManifest").length, 1);
  assert.equal(stepCalls.filter((c) => c === "inspectPageManifest").length, 1);
  assert.equal(stepCalls.filter((c) => c === "inspectUsageManifest").length, 1);
  assert.equal(stderr.lines.length, 0);
});

test("release manifest orchestration stops immediately when API build or any downstream check fails", async () => {
  const stepCalls = [];
  const buildFailedStatus = await runReleaseManifestChecks({
    runCommand() {
      return 17;
    },
    deps: createFakeDeps(stepCalls)
  });
  assert.equal(buildFailedStatus, 17);
  assert.equal(stepCalls.length, 0);

  const blockedCalls = [];
  const stderr = { lines: [], write(text) { this.lines.push(text); } };
  const blockedStatus = await runReleaseManifestChecks({
    skipBuild: true,
    stdout: { write() {} },
    stderr,
    deps: createFakeDeps(blockedCalls, {
      inspectWebManifest: async () => {
        blockedCalls.push("inspectWebManifest");
        return {
          status: "blocked",
          summary: { transportWrapperCount: 0, mainRequestBindingCount: 0 },
          wrappers: []
        };
      }
    })
  });
  assert.equal(blockedStatus, 1);
  assert.deepEqual(blockedCalls, [
    "inspectNestManifest",
    "checkNestManifest",
    "inspectWebManifest",
    "checkWebManifest"
  ]);
  assert.match(stderr.lines.join(""), /WHOLE_SITE_WEB_API_MANIFEST_FAILED/);
});

test("release manifest orchestration skips redundant API build when skipBuild is enabled", async () => {
  const buildCalls = [];
  const stepCalls = [];
  const status = await runReleaseManifestChecks({
    skipBuild: true,
    runCommand(command, args) {
      buildCalls.push({ command, args });
      return 0;
    },
    stdout: { write() {} },
    stderr: { write() {} },
    deps: createFakeDeps(stepCalls)
  });

  assert.equal(status, 0);
  assert.equal(buildCalls.length, 0);
  assert.equal(stepCalls.includes("runCapabilityMatrix"), true);
});
