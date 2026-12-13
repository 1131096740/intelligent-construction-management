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

test("apiControllerUnsafeInput passes valid decorated DTO classes (including inherited and symbol computed properties)", () => {
  const tmp = createTempRepo({
    "services/api/src/validation/api-validation.ts": `export const API_VALIDATION_ERROR_CODE = Symbol("API_VALIDATION_ERROR_CODE");`,
    "services/api/src/demo/dto/base.dto.ts": `
      import { IsOptional, IsString } from "class-validator";
      export class BaseDemoDto {
        @IsOptional()
        @IsString()
        traceId?: string;
      }
    `,
    "services/api/src/demo/dto/create-demo.dto.ts": `
      import { IsString } from "class-validator";
      import { API_VALIDATION_ERROR_CODE } from "../../validation/api-validation";
      import { BaseDemoDto } from "./base.dto";
      export class CreateDemoDto extends BaseDemoDto {
        @IsString()
        name!: string;
        static version = 1;
        readonly [API_VALIDATION_ERROR_CODE] = "DEMO_ERROR";
      }
    `,
    "services/api/src/demo/dto/query-demo.dto.ts": `
      import { IsOptional, IsString } from "class-validator";
      export class QueryDemoDto {
        @IsOptional()
        @IsString()
        keyword?: string;
      }
    `,
    "services/api/src/demo/demo.controller.ts": `
      import { Body, Controller, Get, Post, Query } from "@nestjs/common";
      import { CreateDemoDto } from "./dto/create-demo.dto";
      import { QueryDemoDto } from "./dto/query-demo.dto";
      const ServiceScopedAuth = (_reason?: string): ClassDecorator => () => undefined;
      @Controller("demos")
      @ServiceScopedAuth("边界单测示例控制器")
      export class DemoController {
        @Get()
        list(@Query() query: QueryDemoDto, @Query("view") view?: string) {
          return { query, view };
        }
        @Post()
        create(@Body() body: CreateDemoDto) {
          return body;
        }
      }
    `
  });

  try {
    const scan = scanArchitectureBoundaries(tmp);
    assert.deepEqual(scan.hardViolations.apiControllerUnsafeInput, []);
    const result = evaluateAgainstBaseline(scan, emptyBaseline());
    assert.deepEqual(result.failures, []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("apiControllerUnsafeInput blocks all unsafe @Body() and whole-object @Query() patterns", () => {
  const tmp = createTempRepo({
    "services/api/src/bad/dto/bad.dto.ts": `
      import { IsString } from "class-validator";
      export interface InterfaceDto { name: string; }
      export type AliasDto = { name: string };
      export class TypeOnlyImportedDto { @IsString() ok!: string; }
      export class SpecifierTypeOnlyDto { @IsString() ok!: string; }
      export class BaseUndecoratedDto { inheritedRaw?: string; }
      export class ChildUndecoratedDto extends BaseUndecoratedDto {
        @IsString()
        decorated!: string;
        undecorated!: string;
      }
    `,
    "services/api/src/bad/bad.controller.ts": `
      import { Body, Controller, Get, Post, Query } from "@nestjs/common";
      import type { TypeOnlyImportedDto } from "./dto/bad.dto";
      import { type SpecifierTypeOnlyDto, AliasDto, ChildUndecoratedDto, InterfaceDto } from "./dto/bad.dto";
      @Controller("bad")
      export class BadController {
        @Post("missing-type")
        missingType(@Body() body) { return body; }

        @Post("inline")
        inlineObj(@Body() body: { name: string }) { return body; }

        @Post("union")
        unionBody(@Body() body: ChildUndecoratedDto | undefined) { return body; }

        @Post("intersection")
        intersectionBody(@Body() body: ChildUndecoratedDto & { extra?: string }) { return body; }

        @Post("unknown")
        unknownBody(@Body() body: unknown) { return body; }

        @Post("record")
        recordBody(@Body() body: Record<string, unknown>) { return body; }

        @Post("omit")
        omitBody(@Body() body: Omit<ChildUndecoratedDto, "decorated">) { return body; }

        @Post("parameters")
        parametersBody(@Body() body: Parameters<(x: string) => void>) { return body; }

        @Post("type-only-clause")
        typeOnlyClause(@Body() body: TypeOnlyImportedDto) { return body; }

        @Post("type-only-specifier")
        typeOnlySpecifier(@Body() body: SpecifierTypeOnlyDto) { return body; }

        @Post("interface")
        ifaceBody(@Body() body: InterfaceDto) { return body; }

        @Post("alias")
        aliasBody(@Body() body: AliasDto) { return body; }

        @Post("undecorated")
        undecoratedBody(@Body() body: ChildUndecoratedDto) { return body; }

        @Get("query-record")
        queryRecord(@Query() query: Record<string, unknown>) { return query; }

        @Get("query-missing")
        queryMissing(@Query() query) { return query; }
      }
    `
  });

  try {
    const scan = scanArchitectureBoundaries(tmp);
    const items = scan.hardViolations.apiControllerUnsafeInput;
    const expectedMarkers = [
      "missingType",
      "inlineObj",
      "unionBody",
      "intersectionBody",
      "unknownBody",
      "recordBody",
      "omitBody",
      "parametersBody",
      "typeOnlyClause",
      "typeOnlySpecifier",
      "ifaceBody",
      "aliasBody",
      "ChildUndecoratedDto.undecorated",
      "BaseUndecoratedDto.inheritedRaw",
      "queryRecord",
      "queryMissing"
    ];
    for (const marker of expectedMarkers) {
      assert.ok(
        items.some((entry) => entry.includes(marker)),
        `Expected apiControllerUnsafeInput to report ${marker}, got:\n${items.join("\n")}`
      );
    }
    const result = evaluateAgainstBaseline(scan, emptyBaseline());
    assert.ok(result.failures.some((f) => f.includes("[硬红线/apiControllerUnsafeInput]")));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("apiControllerMissingAuth & apiLegacyPositionDecoratorUsage enforce explicit route auth and ban legacy position decorators", () => {
  const tmp = createTempRepo({
    "services/api/src/good/good.controller.ts": `
      import { Controller, Get, Post } from "@nestjs/common";
      const Public = (): MethodDecorator => () => undefined;
      const RequireGlobalPositions = (..._p: string[]): MethodDecorator => () => undefined;
      const RequireScopedPositions = (..._p: string[]): MethodDecorator => () => undefined;
      const RequireProjectRole = (_a: string): MethodDecorator => () => undefined;
      const ServiceScopedAuth = (_r?: string): MethodDecorator & ClassDecorator => () => undefined;

      @Controller("good")
      export class GoodController {
        @Public()
        @Get("public")
        pub() { return true; }

        @RequireGlobalPositions("finance_director")
        @Get("global")
        glob() { return true; }

        @RequireScopedPositions("finance_staff")
        @Get("scoped")
        scoped() { return true; }

        @RequireScopedPositions("finance_staff")
        @ServiceScopedAuth("分项目过滤台账")
        @Get("scoped-filtered")
        scopedFiltered() { return true; }

        @RequireProjectRole("contract.create")
        @Post("action")
        action() { return true; }

        @ServiceScopedAuth("本人自服务")
        @Get("self")
        self() { return true; }

        helperNotARoute() { return true; }
      }

      @Controller("good-class")
      @ServiceScopedAuth("整控制器服务层鉴权")
      export class GoodClassController {
        @Get("items")
        items() { return []; }
      }
    `,
    "services/api/src/bad/bad-auth.controller.ts": `
      import { Controller, Get, Post, SetMetadata } from "@nestjs/common";
      const RequirePositions = (..._p: string[]): MethodDecorator => () => undefined;
      const UseAnyProjectPositionScope = (): MethodDecorator => () => undefined;
      const RequireGlobalPositions = (..._p: string[]): MethodDecorator => () => undefined;
      const ServiceScopedAuth = (_r?: string): MethodDecorator => () => undefined;
      const Public = (): MethodDecorator => () => undefined;

      @Controller("bad-auth")
      export class BadAuthController {
        @Get("naked")
        nakedRoute() { return false; }

        @RequirePositions("chairman")
        @Get("legacy")
        legacyRoute() { return false; }

        @UseAnyProjectPositionScope()
        @Get("legacy-any")
        legacyAnyRoute() { return false; }

        @RequireGlobalPositions("chairman")
        @ServiceScopedAuth("禁止混用")
        @Post("mixed-global")
        mixedGlobal() { return false; }

        @Public()
        @ServiceScopedAuth("禁止混用")
        @Get("mixed-public")
        mixedPublic() { return false; }

        @SetMetadata("requiredPositions", ["chairman"])
        @Get("bypass")
        bypassMetadata() { return false; }
      }
    `,
    "services/api/src/bad/legacy-helper.ts": `
      export const LEGACY_KEY = "ANY_PROJECT_POSITION_SCOPE_KEY";
      export function tag(UseAnyProjectPositionScope: unknown) { return UseAnyProjectPositionScope; }
    `
  });

  try {
    const scan = scanArchitectureBoundaries(tmp);
    const missing = scan.hardViolations.apiControllerMissingAuth;
    const legacy = scan.hardViolations.apiLegacyPositionDecoratorUsage;
    assert.ok(missing.some((m) => m.includes("BadAuthController.nakedRoute")), `Expected nakedRoute, got:\n${missing.join("\n")}`);
    assert.ok(missing.some((m) => m.includes("BadAuthController.mixedGlobal")), `Expected mixedGlobal, got:\n${missing.join("\n")}`);
    assert.ok(missing.some((m) => m.includes("BadAuthController.mixedPublic")), `Expected mixedPublic, got:\n${missing.join("\n")}`);
    assert.ok(!missing.some((m) => m.includes("GoodController") || m.includes("GoodClassController")), `Unexpected good violation:\n${missing.join("\n")}`);
    assert.ok(legacy.some((m) => m.includes("RequirePositions")), `Expected RequirePositions, got:\n${legacy.join("\n")}`);
    assert.ok(legacy.some((m) => m.includes("UseAnyProjectPositionScope")), `Expected UseAnyProjectPositionScope, got:\n${legacy.join("\n")}`);
    assert.ok(legacy.some((m) => m.includes("SetMetadata(requiredPositions)")), `Expected SetMetadata bypass, got:\n${legacy.join("\n")}`);
    const result = evaluateAgainstBaseline(scan, emptyBaseline());
    assert.ok(result.failures.some((f) => f.includes("[硬红线/apiControllerMissingAuth]")));
    assert.ok(result.failures.some((f) => f.includes("[硬红线/apiLegacyPositionDecoratorUsage]")));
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
