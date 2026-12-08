#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { runContractMutationAuthorityManifestCli } from "./inspect-contract-mutation-authority-manifest.mjs";
import { runContractWorkbenchCapabilitiesCli } from "./inspect-contract-workbench-capabilities.mjs";
import { runPol21CrossDomainAcceptanceCli } from "./inspect-pol21-cross-domain-acceptance.mjs";
import { runPol23ReleaseCandidateCli } from "./inspect-pol23-release-candidate.mjs";
import { runWholeSiteCapabilityMatrixCli } from "./inspect-whole-site-capability-matrix.mjs";
import {
  USER_FILL_ENTRY_INVENTORY_PATH,
  inspectUserFillEntryInventory,
  renderUserFillEntryInventory,
  writeOrCheckUserFillEntryInventory
} from "./lib/user-fill-entry-inventory.mjs";
import {
  inspectWholeSitePageActionManifest,
  renderWholeSitePageActionManifest,
  writeOrCheckWholeSitePageActionManifest
} from "./lib/whole-site-page-action-manifest.mjs";
import {
  inspectBuiltNestRouteManifest,
  renderRouteManifest,
  writeOrCheckRouteManifest
} from "./lib/whole-site-route-manifest.mjs";
import {
  inspectWholeSiteRouteUsageManifest,
  renderWholeSiteRouteUsageManifest,
  writeOrCheckWholeSiteRouteUsageManifest
} from "./lib/whole-site-route-usage-manifest.mjs";
import {
  inspectWholeSiteWebApiManifest,
  renderWholeSiteWebApiManifest,
  writeOrCheckWholeSiteWebApiManifest
} from "./lib/whole-site-web-api-manifest.mjs";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const pnpm =
  process.env.PNPM_BIN ??
  (process.platform === "win32" ? "pnpm.cmd" : "pnpm");

const NEST_MANIFEST_PATH = "docs/product/manifests/nest-business-routes.json";
const WEB_MANIFEST_PATH = "docs/product/manifests/web-api-wrappers.json";
const PAGE_ACTION_MANIFEST_PATH = "docs/product/manifests/web-page-actions.json";
const ROUTE_USAGE_MANIFEST_PATH = "docs/product/manifests/route-usage.json";
const CONTRACT_WORKBENCH_MATRIX_PATH =
  "docs/product/contract-workbench-capability-matrix.md";

export const RELEASE_MANIFEST_STEPS = Object.freeze([
  "build-api",
  "whole-site-nest-routes",
  "whole-site-web-api",
  "whole-site-page-actions",
  "whole-site-route-usage",
  "user-fill-entry-inventory",
  "contract-workbench-capabilities",
  "pol21-cross-domain-acceptance",
  "pol23-release-candidate",
  "contract-mutation-authority",
  "whole-site-capability-matrix"
]);

export const RELEASE_MANIFEST_COMMANDS = [
  {
    command: pnpm,
    args: ["--filter", "@jiangkong/api", "build"]
  },
  {
    command: process.execPath,
    args: [
      "scripts/inspect-contract-workbench-capabilities.mjs",
      "--check",
      CONTRACT_WORKBENCH_MATRIX_PATH
    ]
  },
  {
    command: process.execPath,
    args: ["scripts/inspect-whole-site-capabilities.mjs", "--check"]
  },
  {
    command: process.execPath,
    args: [
      "scripts/inspect-whole-site-web-api-manifest.mjs",
      "--check",
      "--require-ready"
    ]
  },
  {
    command: process.execPath,
    args: [
      "scripts/inspect-whole-site-page-action-manifest.mjs",
      "--check",
      "--require-ready"
    ]
  },
  {
    command: process.execPath,
    args: [
      "scripts/inspect-whole-site-route-usage-manifest.mjs",
      "--check",
      "--require-ready"
    ]
  },
  {
    command: process.execPath,
    args: [
      "scripts/inspect-user-fill-entry-inventory.mjs",
      "--check",
      "--require-ready"
    ]
  },
  {
    command: process.execPath,
    args: [
      "scripts/inspect-pol21-cross-domain-acceptance.mjs",
      "--check",
      "--require-ready"
    ]
  },
  {
    command: process.execPath,
    args: [
      "scripts/inspect-pol23-release-candidate.mjs",
      "--check",
      "--require-ready"
    ]
  },
  {
    command: process.execPath,
    args: ["scripts/inspect-contract-mutation-authority-manifest.mjs", "--check"]
  },
  {
    command: process.execPath,
    args: [
      "scripts/inspect-whole-site-capability-matrix.mjs",
      "--check",
      "--require-ready"
    ]
  }
];

function runCommand(command, args) {
  const result = spawnSync(command, args, {
    stdio: "inherit"
  });
  if (result.error) {
    console.error(result.error.message);
    return 1;
  }
  return result.status ?? 1;
}

function writeLine(stream, message) {
  if (stream && typeof stream.write === "function") {
    stream.write(`${message}\n`);
  }
}

export async function runReleaseManifestChecks({
  root = ROOT,
  skipBuild = false,
  runCommand: executeCommand = runCommand,
  stdout = process.stdout,
  stderr = process.stderr,
  deps = {}
} = {}) {
  const resolvedRoot = resolve(root);
  const {
    inspectNestManifest = inspectBuiltNestRouteManifest,
    renderNestManifest = renderRouteManifest,
    checkNestManifest = writeOrCheckRouteManifest,
    inspectWebManifest = inspectWholeSiteWebApiManifest,
    renderWebManifest = renderWholeSiteWebApiManifest,
    checkWebManifest = writeOrCheckWholeSiteWebApiManifest,
    inspectPageManifest = inspectWholeSitePageActionManifest,
    renderPageManifest = renderWholeSitePageActionManifest,
    checkPageManifest = writeOrCheckWholeSitePageActionManifest,
    inspectUsageManifest = inspectWholeSiteRouteUsageManifest,
    renderUsageManifest = renderWholeSiteRouteUsageManifest,
    checkUsageManifest = writeOrCheckWholeSiteRouteUsageManifest,
    inspectUserFill = inspectUserFillEntryInventory,
    renderUserFill = renderUserFillEntryInventory,
    checkUserFill = writeOrCheckUserFillEntryInventory,
    runContractWorkbench = runContractWorkbenchCapabilitiesCli,
    runPol21 = runPol21CrossDomainAcceptanceCli,
    runPol23 = runPol23ReleaseCandidateCli,
    runContractMutationAuthority = runContractMutationAuthorityManifestCli,
    runCapabilityMatrix = runWholeSiteCapabilityMatrixCli
  } = deps;

  if (!skipBuild) {
    const buildStatus = executeCommand(pnpm, [
      "--filter",
      "@jiangkong/api",
      "build"
    ]);
    if (buildStatus !== 0) return buildStatus;
  }

  try {
    // 1. Inspect Nest runtime routes once and check committed baseline.
    const nestRoutes = await inspectNestManifest({ root: resolvedRoot });
    const nestRendered = renderNestManifest(nestRoutes);
    await checkNestManifest({
      mode: "check",
      targetPath: resolve(resolvedRoot, NEST_MANIFEST_PATH),
      rendered: nestRendered
    });
    const nestManifest = JSON.parse(nestRendered);
    writeLine(stdout, `WHOLE_SITE_ROUTE_MANIFEST_OK: ${nestRoutes.length} routes`);

    // 2. Inspect Web API wrappers once against live Nest routes.
    const webManifest = await inspectWebManifest({
      root: resolvedRoot,
      nestManifest
    });
    await checkWebManifest({
      mode: "check",
      targetPath: resolve(resolvedRoot, WEB_MANIFEST_PATH),
      rendered: renderWebManifest(webManifest)
    });
    if (webManifest.status !== "ready") {
      writeLine(
        stderr,
        "WHOLE_SITE_WEB_API_MANIFEST_FAILED: Web API manifest is blocked"
      );
      return 1;
    }
    writeLine(
      stdout,
      `WHOLE_SITE_WEB_API_MANIFEST_READY: ${webManifest.summary.transportWrapperCount} wrappers, ${webManifest.summary.mainRequestBindingCount} bindings`
    );

    // 3. Inspect Web page actions once reusing live Web & Nest manifests.
    const pageManifest = await inspectPageManifest({
      root: resolvedRoot,
      webManifest,
      nestManifest
    });
    await checkPageManifest({
      mode: "check",
      targetPath: resolve(resolvedRoot, PAGE_ACTION_MANIFEST_PATH),
      rendered: renderPageManifest(pageManifest)
    });
    if (pageManifest.status !== "ready") {
      writeLine(
        stderr,
        "WHOLE_SITE_PAGE_ACTION_MANIFEST_FAILED: Page action manifest is blocked"
      );
      return 1;
    }
    writeLine(
      stdout,
      `WHOLE_SITE_PAGE_ACTION_MANIFEST_READY: ${pageManifest.summary.registeredActionCount} actions, ${pageManifest.summary.blockerCount} blockers`
    );

    // 4. Compute route usage once dynamically in memory (drift-checked if file exists).
    const routeUsage = await inspectUsageManifest({
      root: resolvedRoot,
      nestManifest,
      webManifest
    });
    await checkUsageManifest({
      mode: "check",
      targetPath: resolve(resolvedRoot, ROUTE_USAGE_MANIFEST_PATH),
      rendered: renderUsageManifest(routeUsage),
      allowMissing: true
    });
    if (routeUsage.status !== "ready") {
      writeLine(
        stderr,
        "WHOLE_SITE_ROUTE_USAGE_MANIFEST_FAILED: Route usage manifest is blocked"
      );
      return 1;
    }
    writeLine(
      stdout,
      `WHOLE_SITE_ROUTE_USAGE_MANIFEST_READY: ${routeUsage.summary.routeCount} routes, ${routeUsage.summary.unclassifiedCount} unclassified`
    );

    // 5. Compute user-fill entry inventory once dynamically in memory.
    const userFillInventory = await inspectUserFill({
      root: resolvedRoot,
      pageManifest,
      routeUsageManifest: routeUsage
    });
    if (userFillInventory.status !== "ready") {
      writeLine(
        stderr,
        "USER_FILL_ENTRY_INVENTORY_BLOCKED"
      );
      return 1;
    }
    await checkUserFill({
      mode: "check",
      targetPath: resolve(resolvedRoot, USER_FILL_ENTRY_INVENTORY_PATH),
      rendered: renderUserFill(userFillInventory),
      allowMissing: true
    });
    writeLine(
      stdout,
      `用户可填写入口清单：${userFillInventory.status}，当前业务动作 ${userFillInventory.summary.activeBusinessActionCount}，技术动作 ${userFillInventory.summary.technicalActionCount}，旧写入口 410 ${userFillInventory.summary.retiredWriteEntryCount}，只读旧入口 ${userFillInventory.summary.retainedReadonlyExitCount}，阻塞 ${userFillInventory.summary.blockerCount}`
    );

    // 6. Contract workbench capabilities reusing live Nest routes, Web API, and route usage.
    const runtimeRoutes = nestRoutes.map(
      (route) => `${route.method} ${route.path}`
    );
    const contractResult = await runContractWorkbench(
      ["--check", CONTRACT_WORKBENCH_MATRIX_PATH],
      {
        root: resolvedRoot,
        runtimeRoutes,
        liveWebManifest: webManifest,
        routeUsage
      }
    );
    if (contractResult.status !== "matched") {
      writeLine(
        stderr,
        JSON.stringify({ status: contractResult.status, target: contractResult.target })
      );
      return 1;
    }
    writeLine(
      stdout,
      JSON.stringify({
        status: contractResult.status,
        target: contractResult.target,
        ...contractResult.evidence
      })
    );

    // 7. POL-21 cross-domain acceptance once.
    const pol21Report = await runPol21(["--check", "--require-ready"], {
      root: resolvedRoot
    });
    writeLine(
      stdout,
      `POL-21 cross-domain acceptance ready: ${pol21Report.mainlineCount}/15 mainlines`
    );

    // 8. POL-23 release candidate reusing live user-fill inventory and POL-21 report.
    await runPol23(["--check", "--require-ready"], {
      root: resolvedRoot,
      userFillInventory,
      pol21Report
    });
    writeLine(stdout, "POL-23 release candidate ready");

    // 9. Contract mutation authority reusing live Nest routes and route usage.
    const authorityManifest = await runContractMutationAuthority(["--check"], {
      root: resolvedRoot,
      nestManifest: nestRoutes,
      routeUsage,
      checkNestManifest: false
    });
    writeLine(
      stdout,
      `CONTRACT_MUTATION_AUTHORITY_MANIFEST_READY: ${authorityManifest.summary.routeCount} routes, ${authorityManifest.summary.advertisedActionCount} advertised actions`
    );

    // 10. Whole-site capability matrix dynamically verified from the shared live snapshot.
    const matrix = await runCapabilityMatrix(["--check", "--require-ready"], {
      root: resolvedRoot,
      precomputed: {
        nestManifest,
        webManifest,
        pageManifest,
        usageManifest: routeUsage
      }
    });
    writeLine(
      stdout,
      `WHOLE_SITE_CAPABILITY_MATRIX_${matrix.status.toUpperCase()}: ${matrix.summary.routeCount} routes, ${matrix.summary.blockerCount} blockers`
    );

    return 0;
  } catch (error) {
    const label = error?.code ?? error?.message ?? "RELEASE_MANIFESTS_FAILED";
    writeLine(stderr, `RELEASE_MANIFESTS_FAILED: ${label}`);
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const skipBuild = process.argv.slice(2).includes("--skip-build");
  runReleaseManifestChecks({ skipBuild }).then((status) => {
    process.exit(status);
  });
}
