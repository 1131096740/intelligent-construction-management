import { PrismaClient } from "@prisma/client";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import {
  OWNER_CONTRACT_TRIGGER_UPWARD_ADMISSION_SHA256,
  OWNER_CONTRACT_TRIGGER_UPWARD_PROJECTION_SHA256,
  RICH_ARCHIVE_UPWARD_ADMISSION_SHA256,
  RICH_ARCHIVE_UPWARD_PROJECTION_SHA256
} from "../contract/contract-upward-direct-source-pins";

const API_ROOT = resolve(__dirname, "../..");
const REPO_ROOT = resolve(API_ROOT, "../..");
const MIGRATIONS_ROOT = join(API_ROOT, "prisma", "migrations");
const MIGRATION_423 = "20261225020000_explicit_status_machines_for_auditlog_backed_models";
const MIGRATION_424 = "20261225030000_project_owner_contract_trigger_and_takeover_guard";
const MIGRATION_424_SQL_PATH = join(MIGRATIONS_ROOT, MIGRATION_424, "migration.sql");
const MANIFEST_PATH = join(API_ROOT, "prisma", "database-dynamic-gate-manifest.json");
const STAGED_TAIL_PATH = join(API_ROOT, "prisma", "local-staged-tail-qualification.cjs");
const GATE_353_PATH = join(API_ROOT, "prisma", "dynamic-gate-353.cjs");
const DYNAMIC_RUNNER_PATH = join(API_ROOT, "prisma", "run-database-dynamic-gate-local.cjs");
const POL21_PATH = join(REPO_ROOT, "scripts", "lib", "pol21-cross-domain-acceptance.mjs");
const UPWARD_CATALOG_PATH = join(API_ROOT, "src", "contract", "contract-upward-archive-catalog.ts");
const UPWARD_NATIVE_PATH = join(
  API_ROOT,
  "src",
  "contract",
  "contract-upward-direct-archive-native.ts"
);
const PRISMA_CLI = require.resolve("prisma/build/index.js");

const EXPECTED_TERMINAL_CHECKSUM =
  "3dd9e39265aa39245c83ada1f981b237b262892cb7fd48e4cdbef6b6dd96256f";
const EXPECTED_CANDIDATE424 =
  "97d6e1450e830b9a75101dfb3bd5a0895cb4214ae7c618f061e174ac6fa5431d";
const EXPECTED_OLD_ACTIVATE_PROSRC_SHA256 =
  "4998c32d38a9cd65d0ef6424b3aebb4239dbffd6651df6590be30b81f23c0129";
const EXPECTED_NEW_ACTIVATE_PROSRC_SHA256 =
  "d68cc71c455611ad330ac6de2429ac819f0f14a09b5422d20eb8fba64eda799b";
const EXPECTED_CORE_PRIOR_SHA256 =
  "32b67722186f326a80073f5680e1678faa9190151fd7912b62d34426da491234";
const EXPECTED_CORE_SUCCESSOR_SHA256 =
  "61561ef151ea3448032dd8a5fee3d20fd82d95593388794314fdaf28266ea32d";

function sha256Hex(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/--[^\n]*/gu, "");
}

function assertDisposableLocalDatabaseUrl(raw: string): string {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Issue #919 PG16 spec refuses NODE_ENV=production");
  }
  const url = new URL(raw);
  if (
    !["postgresql:", "postgres:"].includes(url.protocol) ||
    !["127.0.0.1", "localhost", "::1"].includes(url.hostname)
  ) {
    throw new Error("Issue #919 PG16 spec refuses non-local database targets");
  }
  if (!/^\/jiangkong_(?:payment_execution_concurrency|issue919)[a-z0-9_]*$/u.test(url.pathname)) {
    throw new Error(`Issue #919 PG16 spec refuses non-disposable database ${url.pathname}`);
  }
  return url.toString();
}

function applyMigration424Sql(databaseUrl: string) {
  execFileSync(
    process.execPath,
    [PRISMA_CLI, "db", "execute", "--file", MIGRATION_424_SQL_PATH, "--url", databaseUrl],
    {
      cwd: API_ROOT,
      env: { ...process.env, CHECKPOINT_DISABLE: "1" },
      stdio: "pipe",
      timeout: 120_000
    }
  );
}

describe("Issue #919 Migration #424 static contract & STAGED_CANDIDATE424_QUALIFICATION", () => {
  const sql = readFileSync(MIGRATION_424_SQL_PATH, "utf8");
  const executableSql = stripSqlComments(sql);

  it("STAGED_CANDIDATE424_QUALIFICATION: migration #424 ledger, manifest, dynamic-gate-353, runner, POL-21, and sealed closure pins are synchronized", () => {
    const dirs = readdirSync(MIGRATIONS_ROOT, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^\d{14}_/u.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, "en"));

    expect(dirs.indexOf(MIGRATION_423)).toBe(422);
    expect(dirs.indexOf(MIGRATION_424)).toBe(423);
    expect(dirs.length).toBeGreaterThanOrEqual(424);

    const ledger424 = dirs.slice(0, 424).map((name) => ({
      name,
      sha256: sha256Hex(readFileSync(join(MIGRATIONS_ROOT, name, "migration.sql"))),
      finished: true,
      rolledBack: false
    }));
    expect(ledger424[423]?.name).toBe(MIGRATION_424);
    expect(ledger424[423]?.sha256).toBe(EXPECTED_TERMINAL_CHECKSUM);

    const candidate424 = sha256Hex(JSON.stringify(ledger424));
    expect(candidate424).toBe(EXPECTED_CANDIDATE424);

    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
      migrationBaseline: {
        expectedDirectoryCount: number;
        terminalMigration: string;
        terminalMigrationChecksum: string;
      };
    };
    expect(manifest.migrationBaseline.expectedDirectoryCount).toBeGreaterThanOrEqual(424);
    if (manifest.migrationBaseline.expectedDirectoryCount === 424) {
      expect(manifest.migrationBaseline.terminalMigration).toBe(MIGRATION_424);
      expect(manifest.migrationBaseline.terminalMigrationChecksum).toBe(EXPECTED_TERMINAL_CHECKSUM);
    }

    const stagedTail = readFileSync(STAGED_TAIL_PATH, "utf8");
    expect(stagedTail).toContain(`CANDIDATE424='${EXPECTED_CANDIDATE424}'`);
    expect(stagedTail).toContain("fullLedger.length===424&&fullHash===CANDIDATE424");

    const requireFromHere = createRequire(__filename);
    const gate353 = requireFromHere(GATE_353_PATH) as {
      commandFor424?: unknown;
      unadmittedGroups424?: unknown;
      matchesBaseline424?: (baseline: unknown) => boolean;
    };
    expect(typeof gate353.commandFor424).toBe("function");
    expect(typeof gate353.unadmittedGroups424).toBe("function");
    expect(typeof gate353.matchesBaseline424).toBe("function");
    if (manifest.migrationBaseline.expectedDirectoryCount === 424) {
      expect(gate353.matchesBaseline424?.(manifest.migrationBaseline)).toBe(true);
    }

    const runner = readFileSync(DYNAMIC_RUNNER_PATH, "utf8");
    expect(runner).toContain("matchesBaseline424");

    const pol21 = readFileSync(POL21_PATH, "utf8");
    expect(pol21).toContain("migrationCount === 424");
    expect(pol21).toContain("gate353.matchesBaseline424");

    // Sealed closure pin parity between migration SQL and TypeScript runtime pins
    expect(sql).toContain(EXPECTED_OLD_ACTIVATE_PROSRC_SHA256);
    expect(sql).toContain(EXPECTED_NEW_ACTIVATE_PROSRC_SHA256);
    expect(sql).toContain(EXPECTED_CORE_PRIOR_SHA256);
    expect(sql).toContain(EXPECTED_CORE_SUCCESSOR_SHA256);
    expect(sql).toContain(RICH_ARCHIVE_UPWARD_PROJECTION_SHA256);
    expect(sql).toContain(OWNER_CONTRACT_TRIGGER_UPWARD_PROJECTION_SHA256);
    expect(sql).toContain(RICH_ARCHIVE_UPWARD_ADMISSION_SHA256);
    expect(sql).toContain(OWNER_CONTRACT_TRIGGER_UPWARD_ADMISSION_SHA256);

    const catalogTs = readFileSync(UPWARD_CATALOG_PATH, "utf8");
    expect(catalogTs).toContain("OWNER_CONTRACT_TRIGGER_UPWARD_PROJECTION_SHA256");

    const nativeTs = readFileSync(UPWARD_NATIVE_PATH, "utf8");
    expect(nativeTs).toContain("OWNER_CONTRACT_TRIGGER_UPWARD_ADMISSION_SHA256");
  });

  it("Option A safety: transactional, zero CONCURRENTLY, zero new triggers on any of the 8 sealed tables, and exact activateProjectOperatingLedger prosrc hash", () => {
    expect(executableSql).toMatch(/\bBEGIN;/u);
    expect(executableSql).toMatch(/\bCOMMIT;/u);
    expect(executableSql).not.toMatch(/\bCONCURRENTLY\b/iu);
    expect(executableSql).not.toMatch(/GRANT\b[\s\S]*?\bTO\s+PUBLIC\b/iu);

    for (const sealedTable of [
      "Project",
      "Contract",
      "ContractVersion",
      "PaymentTermsVersion",
      "ContractArchiveFile",
      "ContractArchiveEvidenceFile",
      "ContractDraftAttachment",
      "FileObject"
    ]) {
      const triggerPattern = new RegExp(
        `(?:CREATE|DROP|ALTER)\\s+(?:CONSTRAINT\\s+)?TRIGGER[\\s\\S]{0,200}ON\\s+(?:public\\.)?"${sealedTable}"`,
        "iu"
      );
      expect(executableSql).not.toMatch(triggerPattern);
    }

    const fnMatch = sql.match(
      /CREATE OR REPLACE FUNCTION public\."activateProjectOperatingLedger"\(\)\nRETURNS TRIGGER AS \$\$([\s\S]*?)\$\$ LANGUAGE plpgsql;/u
    );
    expect(fnMatch).not.toBeNull();
    expect(sha256Hex(fnMatch![1]!)).toBe(EXPECTED_NEW_ACTIVATE_PROSRC_SHA256);
  });
});

const ownerUrl = process.env.ISSUE919_PG16_OWNER_DATABASE_URL?.trim();
const describePg16 = ownerUrl ? describe : describe.skip;

describePg16("Issue #919 Migration #424 real PostgreSQL 16 verification", () => {
  jest.setTimeout(60_000);

  let prisma: PrismaClient;
  let validatedUrl: string;
  let contractStaffId: string;
  let contractDirectorId: string;
  let companyId: string;
  let companyVersionId: string;
  let companyName: string;
  let companyCreditCode: string;
  let externalPartyAId: string;
  let externalPartyAVersionId: string;
  let externalPartyBId: string;
  let externalPartyBVersionId: string;

  async function createUser(prefix: string, phoneSuffix: string): Promise<string> {
    const id = randomUUID();
    await prisma.user.create({
      data: {
        id,
        name: `${prefix}_${id.slice(0, 6)}`,
        phone: `1390919${phoneSuffix}`,
        passwordHash: "synthetic-hash",
        isActive: true,
        mustChangePassword: false
      }
    });
    return id;
  }

  async function createFileObject(uploadedByUserId: string, label: string) {
    const id = randomUUID();
    const contentSha256 = sha256Hex(`${label}:${id}`);
    await prisma.fileObject.create({
      data: {
        id,
        bucket: "private-local",
        objectKey: `test/issue919/${id}.pdf`,
        originalName: `${label}.pdf`,
        mimeType: "application/pdf",
        sizeBytes: 256,
        contentSha256,
        uploadedByUserId
      }
    });
    return { id, contentSha256 };
  }

  async function seedExternalProject(params: {
    codeSuffix: string;
    assignmentEffectiveFrom: string;
    participantEffectiveFrom: string;
    partyId?: string;
    partyVersionId?: string;
  }): Promise<{ projectId: string; assignmentId: string }> {
    const projectId = randomUUID();
    const assignmentId = randomUUID();
    const participantId = randomUUID();
    const partyId = params.partyId ?? externalPartyAId;
    const partyVersionId = params.partyVersionId ?? externalPartyAVersionId;

    await prisma.$executeRaw`
      INSERT INTO public."Project" (
        "id", "name", "code", "isActive", "takeoverStatus", "contractingMode", "createdAt", "updatedAt"
      ) VALUES (
        ${projectId},
        ${`测试项目_${params.codeSuffix}`},
        ${`PRJ-919-${params.codeSuffix}-${projectId.slice(0, 6)}`},
        TRUE,
        'preparing',
        'external_construction_enterprise',
        NOW(),
        NOW()
      )
    `;

    await prisma.$executeRaw`
      INSERT INTO public."ProjectAffiliateAssignment" (
        "id", "projectId", "businessPartyId", "businessPartyVersionId",
        "affiliateNameSnapshot", "affiliateCreditCodeSnapshot",
        "effectiveFrom", "endedAt", "assignmentKind", "projectContractingMode",
        "changeReason", "assignedByUserId", "createdAt", "updatedAt"
      ) VALUES (
        ${assignmentId},
        ${projectId},
        ${partyId},
        ${partyVersionId},
        '外部施工企业测试',
        '91330100919TEST001',
        ${params.assignmentEffectiveFrom}::date,
        NULL,
        'external_affiliate',
        'external_construction_enterprise',
        '测试施工企业绑定',
        ${contractStaffId},
        NOW(),
        NOW()
      )
    `;

    await prisma.$executeRaw`
      INSERT INTO public."ProjectParticipatingCompany" (
        "id", "projectId", "companyEntityId", "companyEntityVersionId",
        "companyNameSnapshot", "companyCreditCodeSnapshot",
        "effectiveFrom", "endedAt",
        "changeReason", "addedByUserId", "createdAt", "updatedAt"
      ) VALUES (
        ${participantId},
        ${projectId},
        ${companyId},
        ${companyVersionId},
        ${companyName},
        ${companyCreditCode},
        ${params.participantEffectiveFrom}::date,
        NULL,
        '测试参与公司',
        ${contractStaffId},
        NOW(),
        NOW()
      )
    `;

    return { projectId, assignmentId };
  }

  async function insertOwnerContract(params: {
    projectId: string;
    signedAtIso: string;
    status: "effective" | "pending_confirm" | "voided";
    voidedAtIso?: string | null;
    affiliateAssignmentId?: string | null;
    affiliateBusinessPartyVersionId?: string | null;
    codeSuffix: string;
  }): Promise<string> {
    const id = randomUUID();
    const file = await createFileObject(contractStaffId, `owner-contract-${params.codeSuffix}`);
    const confirmedByUserId = params.status === "effective" ? contractDirectorId : null;
    const confirmedAt = params.status === "effective" ? new Date(params.signedAtIso) : null;
    const voidedAt = params.voidedAtIso ? new Date(params.voidedAtIso) : null;
    const voidedByUserId = params.voidedAtIso ? contractDirectorId : null;
    const voidReason = params.voidedAtIso ? "测试作废" : null;

    await prisma.$executeRaw`
      INSERT INTO public."ProjectOwnerContract" (
        "id", "projectId", "ownerName", "contractName", "contractCode",
        "signedAt", "amountNature", "amountCents", "taxRateBps",
        "pricingMethod", "paymentTermsSummary", "retentionSummary",
        "affiliateAssignmentId", "affiliateBusinessPartyVersionId",
        "affiliateNameSnapshot", "affiliateCreditCodeSnapshot",
        "fileId", "documentVersion", "fileContentSha256Snapshot",
        "recordedByUserId", "recordedByRoleKey",
        "confirmedByUserId", "confirmedAt",
        "status", "voidedAt", "voidedByUserId", "voidReason",
        "createdAt", "updatedAt"
      ) VALUES (
        ${id},
        ${params.projectId},
        '测试建设单位',
        ${`业主主合同_${params.codeSuffix}`},
        ${`OC-919-${params.codeSuffix}-${id.slice(0, 6)}`},
        ${new Date(params.signedAtIso)},
        'fixed',
        1000000::bigint,
        900,
        'fixed_total',
        '按形象进度付款',
        '质保金3%',
        ${params.affiliateAssignmentId ?? null},
        ${params.affiliateBusinessPartyVersionId ?? null},
        ${params.affiliateAssignmentId ? "外部施工企业测试" : null},
        ${params.affiliateAssignmentId ? "91330100919TEST001" : null},
        ${file.id},
        1,
        ${file.contentSha256},
        ${contractStaffId},
        'contract_staff',
        ${confirmedByUserId},
        ${confirmedAt},
        ${params.status},
        ${voidedAt},
        ${voidedByUserId},
        ${voidReason},
        NOW(),
        NOW()
      )
    `;

    return id;
  }

  beforeAll(async () => {
    validatedUrl = assertDisposableLocalDatabaseUrl(ownerUrl!);
    prisma = new PrismaClient({ datasources: { db: { url: validatedUrl } } });
    await prisma.$connect();

    contractStaffId = await createUser("m424_cs", "0001");
    contractDirectorId = await createUser("m424_cd", "0002");

    companyId = randomUUID();
    companyVersionId = randomUUID();
    companyName = `我方测试公司_${companyId.slice(0, 6)}`;
    companyCreditCode = `91330100919C${companyId.slice(0, 6).toUpperCase()}`;
    await prisma.companyEntity.create({
      data: {
        id: companyId,
        name: companyName,
        unifiedSocialCreditCode: companyCreditCode,
        isActive: true
      }
    });
    await prisma.companyEntityVersion.create({
      data: {
        id: companyVersionId,
        companyEntityId: companyId,
        versionNo: 1,
        name: companyName,
        unifiedSocialCreditCode: companyCreditCode,
        isActive: true,
        action: "create",
        actorUserId: contractDirectorId
      }
    });

    externalPartyAId = randomUUID();
    externalPartyAVersionId = randomUUID();
    const partyAName = `施工企业A_${externalPartyAId.slice(0, 6)}`;
    await prisma.businessParty.create({
      data: {
        id: externalPartyAId,
        name: partyAName,
        normalizedName: partyAName,
        unifiedSocialCreditCode: `91330100919A${externalPartyAId.slice(0, 6).toUpperCase()}`,
        status: "active",
        categories: [],
        createdByUserId: contractStaffId
      }
    });
    await prisma.businessPartyVersion.create({
      data: {
        id: externalPartyAVersionId,
        businessPartyId: externalPartyAId,
        versionNo: 1,
        snapshot: { name: partyAName },
        createdByUserId: contractStaffId
      }
    });

    externalPartyBId = randomUUID();
    externalPartyBVersionId = randomUUID();
    const partyBName = `施工企业B_${externalPartyBId.slice(0, 6)}`;
    await prisma.businessParty.create({
      data: {
        id: externalPartyBId,
        name: partyBName,
        normalizedName: partyBName,
        unifiedSocialCreditCode: `91330100919B${externalPartyBId.slice(0, 6).toUpperCase()}`,
        status: "active",
        categories: [],
        createdByUserId: contractStaffId
      }
    });
    await prisma.businessPartyVersion.create({
      data: {
        id: externalPartyBVersionId,
        businessPartyId: externalPartyBId,
        versionNo: 1,
        snapshot: { name: partyBName },
        createdByUserId: contractStaffId
      }
    });
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it("verifies PG16 baseline, exact Project 2-trigger count, preserved pg_proc metadata, and double-apply idempotency", async () => {
    const [ver] = await prisma.$queryRaw<Array<{ version_num: number }>>`
      SELECT current_setting('server_version_num')::int AS version_num
    `;
    expect(Math.floor(ver!.version_num / 10000)).toBe(16);

    const projectTriggers = await prisma.$queryRaw<Array<{ tgname: string; tgenabled: string }>>`
      SELECT t.tgname::text AS tgname, t.tgenabled::text AS tgenabled
      FROM pg_catalog.pg_trigger t
      WHERE t.tgrelid = 'public."Project"'::regclass
        AND NOT t.tgisinternal
      ORDER BY t.tgname ASC
    `;
    expect(projectTriggers).toEqual([
      { tgname: "Project_activate_operating_ledger", tgenabled: "O" },
      { tgname: "Project_reject_initial_operating_ledger", tgenabled: "O" }
    ]);

    const [fnMetaBefore] = await prisma.$queryRaw<
      Array<{ prosrcSha256: string; prosecdef: boolean; proconfig: string[] | null; metadata: unknown }>
    >`
      SELECT encode(public.digest(convert_to(p.prosrc, 'UTF8'), 'sha256'), 'hex') AS "prosrcSha256",
             p.prosecdef,
             p.proconfig,
             to_jsonb(p) - 'prosrc' AS metadata
      FROM pg_catalog.pg_proc p
      WHERE p.oid = pg_catalog.to_regprocedure('public."activateProjectOperatingLedger"()')
    `;
    expect(fnMetaBefore?.prosrcSha256).toBe(EXPECTED_NEW_ACTIVATE_PROSRC_SHA256);
    expect(fnMetaBefore?.prosecdef).toBe(false);
    expect(fnMetaBefore?.proconfig).toBeNull();

    // Double-apply idempotency on real PG16
    applyMigration424Sql(validatedUrl);

    const [fnMetaAfter] = await prisma.$queryRaw<
      Array<{ prosrcSha256: string; metadata: unknown }>
    >`
      SELECT encode(public.digest(convert_to(p.prosrc, 'UTF8'), 'sha256'), 'hex') AS "prosrcSha256",
             to_jsonb(p) - 'prosrc' AS metadata
      FROM pg_catalog.pg_proc p
      WHERE p.oid = pg_catalog.to_regprocedure('public."activateProjectOperatingLedger"()')
    `;
    expect(fnMetaAfter?.prosrcSha256).toBe(EXPECTED_NEW_ACTIVATE_PROSRC_SHA256);
    expect(fnMetaAfter?.metadata).toEqual(fnMetaBefore?.metadata);

    const projectTriggersAfter = await prisma.$queryRaw<Array<{ tgname: string }>>`
      SELECT t.tgname::text AS tgname
      FROM pg_catalog.pg_trigger t
      WHERE t.tgrelid = 'public."Project"'::regclass
        AND NOT t.tgisinternal
      ORDER BY t.tgname ASC
    `;
    expect(projectTriggersAfter.map((t) => t.tgname)).toEqual([
      "Project_activate_operating_ledger",
      "Project_reject_initial_operating_ledger"
    ]);
  });

  it("activateProjectOperatingLedger recognizes effective non-voided ProjectOwnerContract for effectiveFrom guard, constructionEnterpriseLockedAt, and affiliateAssignment consistency", async () => {
    // Case 1: effective non-voided ProjectOwnerContract signed BEFORE assignment.effectiveFrom -> blocked with 23514
    const p1 = await seedExternalProject({
      codeSuffix: "eff-late-assign",
      assignmentEffectiveFrom: "2026-06-20",
      participantEffectiveFrom: "2026-06-01"
    });
    await insertOwnerContract({
      projectId: p1.projectId,
      signedAtIso: "2026-06-10T00:00:00.000Z",
      status: "effective",
      affiliateAssignmentId: p1.assignmentId,
      affiliateBusinessPartyVersionId: externalPartyAVersionId,
      codeSuffix: "eff-late-assign"
    });

    await expect(
      prisma.$executeRaw`
        UPDATE public."Project"
        SET "operatingLedgerEffectiveDate" = DATE '2026-07-01'
        WHERE "id" = ${p1.projectId}
      `
    ).rejects.toThrow(/施工企业生效日不得晚于项目已有正式经营事实日期/u);

    // Case 2: effective non-voided ProjectOwnerContract signed ON/AFTER assignment.effectiveFrom -> succeeds & locks constructionEnterpriseLockedAt
    const p2 = await seedExternalProject({
      codeSuffix: "eff-ok",
      assignmentEffectiveFrom: "2026-06-01",
      participantEffectiveFrom: "2026-06-01"
    });
    await insertOwnerContract({
      projectId: p2.projectId,
      signedAtIso: "2026-06-10T08:30:00.000Z",
      status: "effective",
      affiliateAssignmentId: p2.assignmentId,
      affiliateBusinessPartyVersionId: externalPartyAVersionId,
      codeSuffix: "eff-ok"
    });

    await prisma.$executeRaw`
      UPDATE public."Project"
      SET "operatingLedgerEffectiveDate" = DATE '2026-07-01'
      WHERE "id" = ${p2.projectId}
    `;
    const [lockedRow] = await prisma.$queryRaw<
      Array<{ lockedAt: Date | null; effectiveDate: Date | null }>
    >`
      SELECT "constructionEnterpriseLockedAt" AS "lockedAt",
             "operatingLedgerEffectiveDate" AS "effectiveDate"
      FROM public."Project"
      WHERE "id" = ${p2.projectId}
    `;
    expect(lockedRow?.lockedAt?.toISOString()).toBe("2026-06-10T08:30:00.000Z");
    expect(lockedRow?.effectiveDate?.toISOString().slice(0, 10)).toBe("2026-07-01");

    // Case 3: effective non-voided ProjectOwnerContract referencing a different affiliateAssignmentId -> blocked with 23514
    const p3 = await seedExternalProject({
      codeSuffix: "eff-mismatch",
      assignmentEffectiveFrom: "2026-06-01",
      participantEffectiveFrom: "2026-06-01"
    });
    const staleAssignmentId = randomUUID();
    await prisma.$executeRaw`
      INSERT INTO public."ProjectAffiliateAssignment" (
        "id", "projectId", "businessPartyId", "businessPartyVersionId",
        "affiliateNameSnapshot", "affiliateCreditCodeSnapshot",
        "effectiveFrom", "endedAt", "assignmentKind", "projectContractingMode",
        "changeReason", "assignedByUserId", "createdAt", "updatedAt"
      ) VALUES (
        ${staleAssignmentId},
        ${p3.projectId},
        ${externalPartyBId},
        ${externalPartyBVersionId},
        '历史外部施工企业B',
        '91330100919TEST002',
        DATE '2026-05-01',
        DATE '2026-05-31',
        'external_affiliate',
        'external_construction_enterprise',
        '历史已结束施工企业',
        ${contractStaffId},
        NOW(),
        NOW()
      )
    `;
    await insertOwnerContract({
      projectId: p3.projectId,
      signedAtIso: "2026-06-10T00:00:00.000Z",
      status: "effective",
      affiliateAssignmentId: staleAssignmentId,
      affiliateBusinessPartyVersionId: externalPartyBVersionId,
      codeSuffix: "eff-mismatch"
    });

    await expect(
      prisma.$executeRaw`
        UPDATE public."Project"
        SET "operatingLedgerEffectiveDate" = DATE '2026-07-01'
        WHERE "id" = ${p3.projectId}
      `
    ).rejects.toThrow(/项目已有正式经营事实引用的施工企业与当前映射不一致/u);
  });

  it("activateProjectOperatingLedger ignores voided (voidedAt IS NOT NULL) and pending_confirm ProjectOwnerContract rows", async () => {
    // Case A: status = 'effective' but voidedAt IS NOT NULL (earlier signedAt than assignment) -> ignored!
    const pVoidedEff = await seedExternalProject({
      codeSuffix: "voided-eff",
      assignmentEffectiveFrom: "2026-06-20",
      participantEffectiveFrom: "2026-06-01"
    });
    await insertOwnerContract({
      projectId: pVoidedEff.projectId,
      signedAtIso: "2026-05-01T00:00:00.000Z",
      status: "effective",
      voidedAtIso: "2026-05-05T00:00:00.000Z",
      affiliateAssignmentId: pVoidedEff.assignmentId,
      affiliateBusinessPartyVersionId: externalPartyAVersionId,
      codeSuffix: "voided-eff"
    });

    // Also add a status = 'voided' contract with earlier signedAt
    await insertOwnerContract({
      projectId: pVoidedEff.projectId,
      signedAtIso: "2026-04-15T00:00:00.000Z",
      status: "voided",
      voidedAtIso: "2026-04-20T00:00:00.000Z",
      affiliateAssignmentId: pVoidedEff.assignmentId,
      affiliateBusinessPartyVersionId: externalPartyAVersionId,
      codeSuffix: "voided-status"
    });

    // Also add a status = 'pending_confirm' contract with earlier signedAt
    await insertOwnerContract({
      projectId: pVoidedEff.projectId,
      signedAtIso: "2026-04-01T00:00:00.000Z",
      status: "pending_confirm",
      affiliateAssignmentId: pVoidedEff.assignmentId,
      affiliateBusinessPartyVersionId: externalPartyAVersionId,
      codeSuffix: "pending-confirm"
    });

    await prisma.$executeRaw`
      UPDATE public."Project"
      SET "operatingLedgerEffectiveDate" = DATE '2026-07-01'
      WHERE "id" = ${pVoidedEff.projectId}
    `;

    const [row] = await prisma.$queryRaw<
      Array<{ lockedAt: Date | null; effectiveDate: Date | null }>
    >`
      SELECT "constructionEnterpriseLockedAt" AS "lockedAt",
             "operatingLedgerEffectiveDate" AS "effectiveDate"
      FROM public."Project"
      WHERE "id" = ${pVoidedEff.projectId}
    `;
    expect(row?.effectiveDate?.toISOString().slice(0, 10)).toBe("2026-07-01");
    expect(row?.lockedAt).toBeNull();
  });

  it("Project_takeover_completed_date_check blocks takeover_completed with NULL takeoverCompletedDate (23514) and allows non-null date", async () => {
    const projectId = randomUUID();
    await prisma.$executeRaw`
      INSERT INTO public."Project" (
        "id", "name", "code", "isActive", "takeoverStatus", "takeoverCompletedDate", "createdAt", "updatedAt"
      ) VALUES (
        ${projectId},
        '接管约束测试项目',
        ${`PRJ-919-TK-${projectId.slice(0, 6)}`},
        TRUE,
        'balance_review',
        NULL,
        NOW(),
        NOW()
      )
    `;

    // 1. Direct UPDATE to takeover_completed with NULL date -> blocked by CHECK constraint (23514)
    await expect(
      prisma.$executeRaw`
        UPDATE public."Project"
        SET "takeoverStatus" = 'takeover_completed', "takeoverCompletedDate" = NULL
        WHERE "id" = ${projectId}
      `
    ).rejects.toThrow(/Project_takeover_completed_date_check|23514/u);

    // 2. Direct INSERT with takeover_completed and NULL date -> blocked by CHECK constraint (23514)
    const badProjectId = randomUUID();
    await expect(
      prisma.$executeRaw`
        INSERT INTO public."Project" (
          "id", "name", "code", "isActive", "takeoverStatus", "takeoverCompletedDate", "createdAt", "updatedAt"
        ) VALUES (
          ${badProjectId},
          '非法接管项目',
          ${`PRJ-919-BAD-${badProjectId.slice(0, 6)}`},
          TRUE,
          'takeover_completed',
          NULL,
          NOW(),
          NOW()
        )
      `
    ).rejects.toThrow(/Project_takeover_completed_date_check|23514/u);

    // 3. UPDATE to takeover_completed WITH non-null takeoverCompletedDate -> succeeds
    await prisma.$executeRaw`
      UPDATE public."Project"
      SET "takeoverStatus" = 'takeover_completed', "takeoverCompletedDate" = DATE '2026-08-12'
      WHERE "id" = ${projectId}
    `;

    // 4. Clearing takeoverCompletedDate while staying takeover_completed -> blocked (23514)
    await expect(
      prisma.$executeRaw`
        UPDATE public."Project"
        SET "takeoverCompletedDate" = NULL
        WHERE "id" = ${projectId}
      `
    ).rejects.toThrow(/Project_takeover_completed_date_check|23514/u);

    const [verified] = await prisma.$queryRaw<
      Array<{ takeoverStatus: string; takeoverCompletedDate: Date | null }>
    >`
      SELECT "takeoverStatus", "takeoverCompletedDate"
      FROM public."Project"
      WHERE "id" = ${projectId}
    `;
    expect(verified?.takeoverStatus).toBe("takeover_completed");
    expect(verified?.takeoverCompletedDate?.toISOString().slice(0, 10)).toBe("2026-08-12");
  });

  it("verifies sealed closure 3-function pin patch advances 20261206 -> 424 cleanly and is double-apply idempotent", async () => {
    const m1130Path = join(
      MIGRATIONS_ROOT,
      "20261130010000_registered_payment_voucher_runtime_v2",
      "migration.sql"
    );
    const m1206Path = join(
      MIGRATIONS_ROOT,
      "20261206000000_contract_rich_html_pdf_archive_v1",
      "migration.sql"
    );
    const m1130Sql = readFileSync(m1130Path, "utf8");
    const m1206Sql = readFileSync(m1206Path, "utf8");

    const extractCreateFn = (src: string, fnSignature: string): string => {
      const start = src.indexOf(`CREATE OR REPLACE FUNCTION ${fnSignature}`);
      expect(start).toBeGreaterThanOrEqual(0);
      const end = src.indexOf("$function$\n;", start);
      expect(end).toBeGreaterThan(start);
      return src.slice(start, end + "$function$\n;".length);
    };

    const extractPatchBlock = (src: string): string => {
      const start = src.indexOf("DO $closure_patch$");
      expect(start).toBeGreaterThanOrEqual(0);
      const end = src.indexOf("$closure_patch$;", start);
      expect(end).toBeGreaterThan(start);
      return src.slice(start, end + "$closure_patch$;".length);
    };

    const fnCore1130 = extractCreateFn(
      m1130Sql,
      "public.jg_require_contract_direct_upward_source_v2()"
    );
    const fnProj1130 = extractCreateFn(
      m1130Sql,
      "public.jg_upward_archive_catalog_projection_v2()"
    );
    const fnAdm1130 = extractCreateFn(m1130Sql, "public.jg_upward_direct_archive_admission_v1()");
    const patch1206 = extractPatchBlock(m1206Sql);
    const patch424 = extractPatchBlock(readFileSync(MIGRATION_424_SQL_PATH, "utf8"));

    // Run inside a rolled-back transaction so synthetic closure row leaves zero residue
    await expect(
      prisma.$transaction(async (tx) => {
        // Ensure the 3 functions start at 20261130 baseline, insert synthetic protocolVersion=2 row
        // (bypassing the append-only installer trigger strictly inside this rolled-back test tx)
        await tx.$executeRawUnsafe(fnCore1130);
        await tx.$executeRawUnsafe(fnProj1130);
        await tx.$executeRawUnsafe(fnAdm1130);

        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
        await tx.$executeRawUnsafe(`
          INSERT INTO public.jg_contract_direct_upward_closure_v2 (
            "protocolVersion", "recipeVersion", "databaseOid", "namespaceOid",
            "anchorOwnerOid", "applicationRoleOid", "runtimeSessionOid",
            "issuerBindingOid", "issuerBindingSha256",
            "routines", "splices", "triggers",
            "priorConstraintOid", "priorConstraintDefinition",
            "constraintOid", "constraintDefinition"
          ) VALUES (
            2, 'contract-upward-direct-archive-v2/1', 1, 1,
            1, 1, 1,
            1, repeat('a', 64),
            '[]'::jsonb, '[]'::jsonb, '[]'::jsonb,
            1, 'CHECK (true)',
            2, 'CHECK (true)'
          )
          ON CONFLICT ("protocolVersion") DO NOTHING
        `);
        await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'origin'");

        // Apply 20261206 closure patch first -> reaches exact 1206 SHA-256 baseline
        await tx.$executeRawUnsafe(patch1206);

        // Apply #424 closure patch (1st time) -> advances all 3 functions to exact #424 SHAs
        await tx.$executeRawUnsafe(patch424);

        const afterFirst = await tx.$queryRaw<Array<{ sig: string; sha: string }>>`
          SELECT s.sig, encode(public.digest(convert_to(p.prosrc, 'UTF8'), 'sha256'), 'hex') AS sha
          FROM (VALUES
            ('public.jg_require_contract_direct_upward_source_v2()'),
            ('public.jg_upward_archive_catalog_projection_v2()'),
            ('public.jg_upward_direct_archive_admission_v1()')
          ) AS s(sig)
          JOIN pg_catalog.pg_proc p ON p.oid = pg_catalog.to_regprocedure(s.sig)
          ORDER BY s.sig ASC
        `;
        const bySig = Object.fromEntries(afterFirst.map((r) => [r.sig, r.sha]));
        expect(bySig["public.jg_require_contract_direct_upward_source_v2()"]).toBe(
          EXPECTED_CORE_SUCCESSOR_SHA256
        );
        expect(bySig["public.jg_upward_archive_catalog_projection_v2()"]).toBe(
          OWNER_CONTRACT_TRIGGER_UPWARD_PROJECTION_SHA256
        );
        expect(bySig["public.jg_upward_direct_archive_admission_v1()"]).toBe(
          OWNER_CONTRACT_TRIGGER_UPWARD_ADMISSION_SHA256
        );

        // Apply #424 closure patch (2nd time) -> must be 100% idempotent!
        await tx.$executeRawUnsafe(patch424);

        const afterSecond = await tx.$queryRaw<Array<{ sig: string; sha: string }>>`
          SELECT s.sig, encode(public.digest(convert_to(p.prosrc, 'UTF8'), 'sha256'), 'hex') AS sha
          FROM (VALUES
            ('public.jg_require_contract_direct_upward_source_v2()'),
            ('public.jg_upward_archive_catalog_projection_v2()'),
            ('public.jg_upward_direct_archive_admission_v1()')
          ) AS s(sig)
          JOIN pg_catalog.pg_proc p ON p.oid = pg_catalog.to_regprocedure(s.sig)
          ORDER BY s.sig ASC
        `;
        expect(afterSecond).toEqual(afterFirst);

        throw new Error("ROLLBACK_SYNTHETIC_CLOSURE_TEST");
      })
    ).rejects.toThrow("ROLLBACK_SYNTHETIC_CLOSURE_TEST");
  });
});
