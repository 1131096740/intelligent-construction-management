import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  buildBaselineDocument,
  evaluateAgainstBaseline,
  scanArchitectureBoundaries
} from "./check-architecture-boundaries.mjs";

const REPO_ROOT = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "..");

function createTempRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jg-arch-boundaries-"));
  for (const [relPath, content] of Object.entries(files)) {
    const full = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, "utf8");
  }
  return dir;
}

function emptyBaseline() {
  return buildBaselineDocument({
    webLowerLayerUpwardImports: [],
    webCrossPageDomainImports: [],
    apiControllersUsingPrismaDirectly: [],
    apiCrossModuleControllerImports: [],
    apiForwardRefFiles: [],
    apiRuntimeCycles: [],
    webRuntimeCycles: []
  });
}

test("clean minimal three-workspace fixture passes with zero failures", () => {
  const tmp = createTempRepo({
    "packages/shared-domain/src/roles.ts": `export const ROLES = ["chairman"] as const;`,
    "packages/shared-domain/src/index.ts": `export * from "./roles";`,
    "services/api/src/health.controller.ts": `import { PrismaService } from "./database/prisma.service"; export class HealthController { constructor(private readonly prisma: PrismaService) {} }`,
    "services/api/src/database/prisma.service.ts": `export class PrismaService {}`,
    "services/api/src/contract/contract.service.ts": `import { PrismaService } from "../database/prisma.service"; export class ContractService { constructor(private readonly prisma: PrismaService) {} }`,
    "services/api/src/contract/contract.controller.ts": `import { ContractService } from "./contract.service"; export class ContractController { constructor(private readonly service: ContractService) {} }`,
    "apps/web-admin/src/api/http.ts": `export async function request(url: string) { return fetch(url); }`,
    "apps/web-admin/src/auth/auth.store.ts": `export async function refresh() { return fetch("/auth/refresh"); }`,
    "apps/web-admin/src/lib/format.ts": `export const fmt = (v: number) => String(v);`,
    "apps/web-admin/src/components/Badge.vue": `<script setup lang="ts">\nimport { fmt } from "../lib/format";\nexport const out = fmt(1);\n</script>`,
    "apps/web-admin/src/pages/contracts/ContractListPage.vue": `<script setup lang="ts">\nimport { request } from "../../api/http";\nvoid request("/contracts");\n</script>`
  });

  try {
    const scan = scanArchitectureBoundaries(tmp);
    const result = evaluateAgainstBaseline(scan, emptyBaseline());
    assert.deepEqual(result.failures, []);
    assert.deepEqual(result.shrinkable, []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("hard-zero rules reject cross-package bypass, shared-domain impurity/cycle, direct fetch, api->ui, as any, and @ts-ignore", () => {
  const tmp = createTempRepo({
    "packages/shared-domain/src/a.ts": `import fs from "node:fs";\nimport { b } from "./b";\nexport const a = () => ({ fs, b });`,
    "packages/shared-domain/src/b.ts": `import { a } from "./a";\nexport const b = () => a;`,
    "services/api/src/demo/bad.service.ts": `import { a } from "../../../../packages/shared-domain/src/a";\n// @ts-ignore\nexport const val = (a as any)();`,
    "apps/web-admin/src/api/bad.api.ts": `import BadPage from "../pages/demo/BadPage.vue";\nexport const x = BadPage;`,
    "apps/web-admin/src/pages/demo/BadPage.vue": `<script setup lang="ts">\nvoid fetch("/api/bypass");\n</script>`
  });

  try {
    const scan = scanArchitectureBoundaries(tmp);
    const result = evaluateAgainstBaseline(scan, emptyBaseline());
    const joined = result.failures.join("\n");
    assert.match(joined, /\[硬红线\/crossPackageBypass\]/u);
    assert.match(joined, /\[硬红线\/sharedDomainPurity\]/u);
    assert.match(joined, /\[硬红线\/sharedDomainCycles\]/u);
    assert.match(joined, /\[硬红线\/webDirectFetch\]/u);
    assert.match(joined, /\[硬红线\/webApiOrStoreUiImport\]/u);
    assert.match(joined, /\[硬红线\/asAnyUsage\]/u);
    assert.match(joined, /\[硬红线\/tsIgnoreUsage\]/u);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("test files are excluded from production-code escape-hatch and boundary checks", () => {
  const tmp = createTempRepo({
    "services/api/src/demo/demo.spec.ts": `// @ts-ignore\nexport const mock = {} as any;`,
    "apps/web-admin/src/pages/demo/demo.test.ts": `export const run = () => fetch("/mock");`
  });

  try {
    const scan = scanArchitectureBoundaries(tmp);
    const result = evaluateAgainstBaseline(scan, emptyBaseline());
    assert.equal(scan.scannedProductionFiles, 0);
    assert.deepEqual(result.failures, []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("ratchet baseline allows known legacy violations, blocks newly added ones, and flags shrinkable fixes", () => {
  const tmp = createTempRepo({
    "services/api/src/database/prisma.service.ts": `export class PrismaService {}`,
    "services/api/src/legacy/legacy.controller.ts": `import { PrismaService } from "../database/prisma.service";\nexport class LegacyController { constructor(private prisma: PrismaService) {} }`,
    "services/api/src/newmod/new.controller.ts": `import { PrismaService } from "../database/prisma.service";\nexport class NewController { constructor(private prisma: PrismaService) {} }`,
    "services/api/src/cyc/a.ts": `import { b } from "./b";\nexport const a = () => b;`,
    "services/api/src/cyc/b.ts": `import { a } from "./a";\nexport const b = () => a;`,
    "services/api/src/cyc/c.ts": `import { a } from "./a";\nexport const c = () => a;`,
    "services/api/src/mod/x.module.ts": `const forwardRef = (fn: () => unknown) => fn();\nexport const ref = forwardRef(() => 1);`,
    "apps/web-admin/src/pages/alpha/AlphaPage.vue": `<script setup lang="ts">\nimport { beta } from "../beta/helper";\nvoid beta;\n</script>`,
    "apps/web-admin/src/pages/beta/helper.ts": `export const beta = 1;`,
    "apps/web-admin/src/components/SharedCard.vue": `<script setup lang="ts">\nimport { beta } from "../pages/beta/helper";\nvoid beta;\n</script>`
  });

  try {
    const baseline = buildBaselineDocument({
      webLowerLayerUpwardImports: [
        "apps/web-admin/src/components/SharedCard.vue -> apps/web-admin/src/pages/beta/helper.ts",
        "apps/web-admin/src/lib/gone.ts -> apps/web-admin/src/pages/beta/helper.ts"
      ],
      webCrossPageDomainImports: [],
      apiControllersUsingPrismaDirectly: ["services/api/src/legacy/legacy.controller.ts"],
      apiCrossModuleControllerImports: [],
      apiForwardRefFiles: [],
      apiRuntimeCycles: [
        ["services/api/src/cyc/a.ts", "services/api/src/cyc/b.ts"]
      ],
      webRuntimeCycles: []
    });

    const scan = scanArchitectureBoundaries(tmp);
    const result = evaluateAgainstBaseline(scan, baseline);

    // Existing legacy controller & SharedCard & a<->b cycle should NOT fail
    assert.ok(!result.failures.some((f) => f.includes("legacy.controller.ts")));
    assert.ok(!result.failures.some((f) => f.includes("SharedCard.vue")));
    assert.ok(!result.failures.some((f) => f.includes("apiRuntimeCycles")));

    // Newly introduced controller, cross-page import, and forwardRef MUST fail
    assert.ok(result.failures.some((f) => f.includes("new.controller.ts")));
    assert.ok(result.failures.some((f) => f.includes("AlphaPage.vue -> apps/web-admin/src/pages/beta/helper.ts")));
    assert.ok(result.failures.some((f) => f.includes("x.module.ts")));

    // Removed legacy entry MUST appear in shrinkable
    assert.ok(result.shrinkable.some((s) => s.includes("lib/gone.ts")));

    // Expanding an existing cycle with a new file (c.ts joins a<->b) MUST fail
    fs.writeFileSync(
      path.join(tmp, "services/api/src/cyc/a.ts"),
      `import { b } from "./b";\nimport { c } from "./c";\nexport const a = () => [b, c];`,
      "utf8"
    );
    const expandedResult = evaluateAgainstBaseline(scanArchitectureBoundaries(tmp), baseline);
    assert.ok(expandedResult.failures.some((f) => f.includes("[新增循环/apiRuntimeCycles]") && f.includes("cyc/c.ts")));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("type-only circular imports do not trigger false runtime cycle failures", () => {
  const tmp = createTempRepo({
    "services/api/src/typed/a.ts": `import type { BType } from "./b";\nexport interface AType { b?: BType }`,
    "services/api/src/typed/b.ts": `import { type AType } from "./a";\nexport interface BType { a?: AType }`
  });

  try {
    const scan = scanArchitectureBoundaries(tmp);
    const result = evaluateAgainstBaseline(scan, emptyBaseline());
    assert.deepEqual(result.failures, []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("current repository passes architecture-boundaries-baseline.json with zero regressions", () => {
  const baselinePath = path.join(REPO_ROOT, "scripts/architecture-boundaries-baseline.json");
  const baselineDoc = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
  const scan = scanArchitectureBoundaries(REPO_ROOT);
  const evaluation = evaluateAgainstBaseline(scan, baselineDoc);
  assert.deepEqual(evaluation.failures, []);
});
