import { PrismaClient } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");
const REPO_ROOT = join(ROOT, "..", "..");
const SCHEMA_PATH = join(ROOT, "prisma", "schema.prisma");
const MIGRATION_DIR = join(ROOT, "prisma", "migrations");
const MIGRATION_405 = "20261216190000_payment_execution_correction_rejection";
const MIGRATION_406 = "20261216200000_self_operated_general_contractor";
const MIGRATION_406_PATH = join(MIGRATION_DIR, MIGRATION_406, "migration.sql");
const MANIFEST_PATH = join(ROOT, "prisma", "database-dynamic-gate-manifest.json");
const STAGED_TAIL_PATH = join(ROOT, "prisma", "local-staged-tail-qualification.cjs");
const GATE_353_PATH = join(ROOT, "prisma", "dynamic-gate-353.cjs");
const DYNAMIC_RUNNER_PATH = join(ROOT, "prisma", "run-database-dynamic-gate-local.cjs");
const POL21_PATH = join(REPO_ROOT, "scripts", "lib", "pol21-cross-domain-acceptance.mjs");

function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/--[^\n]*/gu, "");
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function assertDisposableLocalDatabaseUrl(value: string | undefined): string {
  if (!value || process.env.NODE_ENV === "production") {
    throw new Error("Migration #405 PG16 test requires a non-production local DATABASE_URL");
  }
  const url = new URL(value);
  if (
    !["postgresql:", "postgres:"].includes(url.protocol) ||
    !["127.0.0.1", "localhost", "::1"].includes(url.hostname)
  ) {
    throw new Error("Migration #405 PG16 test refuses non-local database targets");
  }
  return url.toString();
}

describe("Migration #406 static SQL, schema, sealed-table, and baseline contract", () => {
  const schema = readFileSync(SCHEMA_PATH, "utf8");
  const sql = readFileSync(MIGRATION_406_PATH, "utf8");
  const executableSql = stripSqlComments(sql);

  const normalizedModel = (name: string) =>
    (schema.match(new RegExp(`model ${name} \\{([\\s\\S]*?)\\n\\}`, "u"))?.[1] ?? "")
      .replace(/[ \t]+/gu, " ");

  it("places migration #406 strictly after #405 at index 405", () => {
    const dirs = readdirSync(MIGRATION_DIR)
      .filter((entry) => /^\d{14}_/u.test(entry))
      .sort();
    expect(dirs.indexOf(MIGRATION_405)).toBe(404);
    expect(dirs.indexOf(MIGRATION_406)).toBe(405);
    expect(dirs.length).toBeGreaterThanOrEqual(406);
  });

  it("updates Project, ProjectAffiliateAssignment, and ProjectOwnerContract in schema.prisma", () => {
    const projectModel = normalizedModel("Project");
    expect(projectModel).toContain('contractingMode String @default("unconfigured")');
    expect(projectModel).toContain("generalContractorCompanyEntityId String?");
    expect(projectModel).toContain("generalContractorCompanyEntityVersionId String?");
    expect(projectModel).toContain('@@unique([id, contractingMode], map: "Project_id_contractingMode_key")');
    expect(projectModel).toContain(
      '@@unique([id, generalContractorCompanyEntityId], map: "Project_id_generalContractorCompanyEntityId_key")'
    );

    const assignmentModel = normalizedModel("ProjectAffiliateAssignment");
    expect(assignmentModel).toContain('assignmentKind String @default("external_affiliate")');
    expect(assignmentModel).toContain(
      'projectContractingMode String @default("external_construction_enterprise")'
    );
    expect(assignmentModel).toContain("sourceCompanyEntityId String?");
    expect(assignmentModel).toContain("sourceCompanyEntityVersionId String?");

    const ownerContractModel = normalizedModel("ProjectOwnerContract");
    expect(ownerContractModel).toContain("generalContractorCompanyEntityId String?");
    expect(ownerContractModel).toContain("generalContractorCompanyEntityVersionId String?");
    expect(ownerContractModel).toContain("generalContractorNameSnapshot String?");
    expect(ownerContractModel).toContain("generalContractorCreditCodeSnapshot String?");
  });

  it("is transactional, avoids CONCURRENTLY, never touches triggers on the 8 sealed tables, never touches validateOperatingFactReferences or ClearingReconciliation*, and never grants to PUBLIC", () => {
    expect(executableSql).toMatch(/\bBEGIN;/u);
    expect(executableSql).toMatch(/\bCOMMIT;/u);
    expect(executableSql).not.toMatch(/\bCONCURRENTLY\b/iu);
    expect(executableSql).not.toMatch(/GRANT\b[\s\S]*?\bTO\s+PUBLIC\b/iu);
    expect(executableSql).not.toContain("validateOperatingFactReferences");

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

    for (const pol275Table of [
      "ClearingReconciliationItem",
      "ClearingReconciliationRevision",
      "ClearingReconciliationCoverage",
      "ClearingReconciliationResolution",
      "ClearingReconciliationDefinitionReversal",
      "ClearingReconciliationResolutionLine",
      "ClearingReconciliationDecisionSeal"
    ]) {
      expect(executableSql).not.toContain(pol275Table);
    }
  });

  it("syncs dynamic gate manifest, dynamic-gate-353.cjs, local-staged-tail-qualification.cjs, run-database-dynamic-gate-local.cjs, and POL-21 at #406", () => {
    const migrationNames = readdirSync(MIGRATION_DIR)
      .filter((entry) => /^\d{14}_/u.test(entry))
      .sort();
    const ledger406 = migrationNames.slice(0, 406).map((name) => ({
      name,
      sha256: createHash("sha256")
        .update(readFileSync(join(MIGRATION_DIR, name, "migration.sql")))
        .digest("hex"),
      finished: true,
      rolledBack: false
    }));
    const candidate406 = createHash("sha256")
      .update(JSON.stringify(ledger406))
      .digest("hex");
    const checksum406 = ledger406[405]!.sha256;

    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
      migrationBaseline: {
        expectedDirectoryCount: number;
        terminalMigration: string;
        terminalMigrationChecksum: string;
      };
    };
    expect(manifest.migrationBaseline.expectedDirectoryCount).toBeGreaterThanOrEqual(406);
    if (manifest.migrationBaseline.expectedDirectoryCount === 406) {
      expect(manifest.migrationBaseline.terminalMigration).toBe(MIGRATION_406);
      expect(manifest.migrationBaseline.terminalMigrationChecksum).toBe(checksum406);
    }

    const stagedTail = readFileSync(STAGED_TAIL_PATH, "utf8");
    expect(stagedTail).toContain(`CANDIDATE406='${candidate406}'`);
    expect(stagedTail).toContain("fullLedger.length===406&&fullHash===CANDIDATE406");

    const requireFromHere = createRequire(__filename);
    const gate353 = requireFromHere(GATE_353_PATH) as {
      matchesBaseline406?: (baseline: unknown) => boolean;
      commandFor406?: unknown;
      unadmittedGroups406?: unknown;
    };
    expect(typeof gate353.matchesBaseline406).toBe("function");
    expect(typeof gate353.commandFor406).toBe("function");
    expect(typeof gate353.unadmittedGroups406).toBe("function");
    if (manifest.migrationBaseline.expectedDirectoryCount === 406) {
      expect(gate353.matchesBaseline406?.(manifest.migrationBaseline)).toBe(true);
    }

    const runner = readFileSync(DYNAMIC_RUNNER_PATH, "utf8");
    expect(runner).toContain("matchesBaseline406");

    const pol21 = readFileSync(POL21_PATH, "utf8");
    expect(pol21).toContain("migrationCount === 406");
    expect(pol21).toContain("gate353.matchesBaseline406");
  });
});

const LIVE_PG16_ENABLED =
  process.env.SELF_OPERATED_MIGRATION_406_PG16_RUN === "1" ||
  process.env.SELF_OPERATED_MIGRATION_405_PG16_RUN === "1" ||
  process.env.SELF_OPERATED_MIGRATION_404_PG16_RUN === "1";
const describePg16 = LIVE_PG16_ENABLED ? describe : describe.skip;

interface BackfillSeedIds {
  blankProjectId: string;
  legacyAssignmentProjectId: string;
  legacyContractProjectId: string;
  legacyOwnerContractProjectId: string;
}

describePg16("Migration #404 live PostgreSQL 16 verification", () => {
  jest.setTimeout(60_000);
  const databaseUrl = LIVE_PG16_ENABLED
    ? assertDisposableLocalDatabaseUrl(process.env.DATABASE_URL)
    : undefined;
  const prisma = databaseUrl
    ? new PrismaClient({ datasources: { db: { url: databaseUrl } } })
    : new PrismaClient();

  let financeDirectorUserId: string;
  let financeStaffUserId: string;
  let contractStaffUserId: string;
  let gcCompanyId: string;
  let gcCompanyVersionId: string;
  let otherCompanyId: string;
  let otherCompanyVersionId: string;
  let externalPartyId: string;
  let externalPartyVersionId: string;
  let sampleFileId: string;
  let sampleFileSha256: string;
  let sampleSignatureVersionId: string;
  let sampleSignatureFileId: string;
  let sampleSignatureSha256: string;

  async function ensurePosition(key: string, name: string): Promise<string> {
    const existing = await prisma.position.findUnique({ where: { key } });
    if (existing) return existing.id;
    const created = await prisma.position.create({
      data: { id: randomUUID(), key, name }
    });
    return created.id;
  }

  async function createUserWithGlobalPosition(
    prefix: string,
    positionKey: string,
    positionName: string
  ): Promise<string> {
    const userId = randomUUID();
    const posId = await ensurePosition(positionKey, positionName);
    await prisma.user.create({
      data: {
        id: userId,
        phone: `138${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`,
        passwordHash: "test-hash",
        name: `${prefix}测试`,
        isActive: true
      }
    });
    await prisma.userPosition.create({
      data: {
        id: randomUUID(),
        userId,
        positionId: posId,
        projectId: null
      }
    });
    return userId;
  }

  async function createFileObject(uploadedByUserId: string, label: string) {
    const id = randomUUID();
    const sha = sha256Hex(`${label}:${id}`);
    await prisma.fileObject.create({
      data: {
        id,
        bucket: "private-local",
        objectKey: `test/${id}.pdf`,
        originalName: `${label}.pdf`,
        mimeType: "application/pdf",
        sizeBytes: 128,
        contentSha256: sha,
        uploadedByUserId
      }
    });
    return { id, sha };
  }

  beforeAll(async () => {
    await prisma.$connect();

    financeDirectorUserId = await createUserWithGlobalPosition(
      "m404_fd",
      "finance_director",
      "财务总监"
    );
    financeStaffUserId = await createUserWithGlobalPosition(
      "m404_fs",
      "finance_staff",
      "出纳"
    );
    contractStaffUserId = await createUserWithGlobalPosition(
      "m404_cs",
      "contract_staff",
      "合同专员"
    );

    gcCompanyId = randomUUID();
    gcCompanyVersionId = randomUUID();
    await prisma.companyEntity.create({
      data: {
        id: gcCompanyId,
        name: `自营总包公司_${gcCompanyId.slice(0, 6)}`,
        unifiedSocialCreditCode: `91330100GC${gcCompanyId.slice(0, 8).toUpperCase()}`,
        isActive: true
      }
    });
    await prisma.companyEntityVersion.create({
      data: {
        id: gcCompanyVersionId,
        companyEntityId: gcCompanyId,
        versionNo: 1,
        name: `自营总包公司_${gcCompanyId.slice(0, 6)}`,
        unifiedSocialCreditCode: `91330100GC${gcCompanyId.slice(0, 8).toUpperCase()}`,
        isActive: true,
        action: "create",
        actorUserId: financeDirectorUserId
      }
    });

    otherCompanyId = randomUUID();
    otherCompanyVersionId = randomUUID();
    await prisma.companyEntity.create({
      data: {
        id: otherCompanyId,
        name: `协办参与公司_${otherCompanyId.slice(0, 6)}`,
        unifiedSocialCreditCode: `91330100OT${otherCompanyId.slice(0, 8).toUpperCase()}`,
        isActive: true
      }
    });
    await prisma.companyEntityVersion.create({
      data: {
        id: otherCompanyVersionId,
        companyEntityId: otherCompanyId,
        versionNo: 1,
        name: `协办参与公司_${otherCompanyId.slice(0, 6)}`,
        unifiedSocialCreditCode: `91330100OT${otherCompanyId.slice(0, 8).toUpperCase()}`,
        isActive: true,
        action: "create",
        actorUserId: financeDirectorUserId
      }
    });

    externalPartyId = randomUUID();
    externalPartyVersionId = randomUUID();
    const extPartyName = `外部施工企业_${externalPartyId.slice(0, 6)}`;
    await prisma.businessParty.create({
      data: {
        id: externalPartyId,
        name: extPartyName,
        normalizedName: extPartyName,
        unifiedSocialCreditCode: `91330100EX${externalPartyId.slice(0, 8).toUpperCase()}`,
        status: "active",
        categories: [],
        createdByUserId: contractStaffUserId
      }
    });
    await prisma.businessPartyVersion.create({
      data: {
        id: externalPartyVersionId,
        businessPartyId: externalPartyId,
        versionNo: 1,
        snapshot: { name: extPartyName },
        createdByUserId: contractStaffUserId
      }
    });

    const f = await createFileObject(contractStaffUserId, "sample-voucher");
    sampleFileId = f.id;
    sampleFileSha256 = f.sha;

    const sigFile = await createFileObject(financeDirectorUserId, "sample-sig");
    sampleSignatureFileId = sigFile.id;
    sampleSignatureSha256 = sigFile.sha;
    sampleSignatureVersionId = randomUUID();
    await prisma.$executeRaw`
      INSERT INTO public."HandwrittenSignatureVersion" ("id", "userId", "fileId", "contentSha256", "source")
      VALUES (${sampleSignatureVersionId}, ${financeDirectorUserId}, ${sampleSignatureFileId}, ${sampleSignatureSha256}, 'canvas')
    `;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("preserves the 8 sealed tables SHA-256 trigger closure with zero drift and enforces PUBLIC execute revocation", async () => {
    // 1. Live runtime SHA-256 closure across ALL 8 sealed tables (exact metadata + prosrc SHA-256)
    const sealedSnapshot = await prisma.$queryRaw<
      Array<{
        relname: string;
        tgname: string;
        tgtype: number;
        tgenabled: string;
        tgattr: string;
        proname: string;
        prosrcSha256: string;
      }>
    >`
      SELECT c.relname::text AS relname,
             t.tgname::text AS tgname,
             t.tgtype::int AS tgtype,
             t.tgenabled::text AS tgenabled,
             t.tgattr::text AS tgattr,
             p.proname::text AS proname,
             encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex') AS "prosrcSha256"
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_proc p ON p.oid = t.tgfoid
      WHERE n.nspname = 'public'
        AND NOT t.tgisinternal
        AND c.relname IN (
          'Project',
          'Contract',
          'ContractVersion',
          'PaymentTermsVersion',
          'ContractArchiveFile',
          'ContractArchiveEvidenceFile',
          'ContractDraftAttachment',
          'FileObject'
        )
      ORDER BY c.relname, t.tgname
    `;
    expect(sealedSnapshot.length).toBeGreaterThan(0);
    if (process.env.MIGRATION_404_SEALED_BEFORE_JSON) {
      const beforeSnapshot = JSON.parse(process.env.MIGRATION_404_SEALED_BEFORE_JSON);
      expect(sealedSnapshot).toEqual(beforeSnapshot);
    }

    // 2. Project must still have ONLY the 2 existing non-internal triggers
    const projectTriggers = sealedSnapshot.filter((t) => t.relname === "Project");
    expect(projectTriggers.map((t) => t.tgname)).toEqual([
      "Project_activate_operating_ledger",
      "Project_reject_initial_operating_ledger"
    ]);

    // 3. All 14 new/modified functions have PUBLIC EXECUTE revoked and explicit search_path
    const fns = await prisma.$queryRaw<
      Array<{ proname: string; proconfig: string[] | null; pub_exec: boolean }>
    >`
      SELECT p.proname,
             p.proconfig,
             has_function_privilege('public', p.oid, 'EXECUTE') AS pub_exec
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public'
        AND p.proname IN (
          'jg_guard_project_affiliate_contracting_mode_v1',
          'jg_guard_owner_contract_contracting_mode_v1',
          'jg_guard_operating_fact_self_operated_v1',
          'jg_guard_operating_impact_self_operated_v1',
          'jg_guard_self_operated_gc_participant_v1',
          'jg_forbid_external_only_on_self_operated_project_v1',
          'jg_guard_upstream_fund_fact_contracting_mode_v1',
          'jg_guard_upward_remittance_3state_date',
          'jg_upward_remittance_fund_predecessor',
          'jg_upward_remittance_receipt_check',
          'jg_upward_remittance_correction_check',
          'jg_upward_remittance_reversal_check',
          'requireOperatingImpactMoneyProtocol',
          'requireProjectOwnerSettlementSource'
        )
      ORDER BY p.proname
    `;
    expect(fns).toHaveLength(14);
    for (const fn of fns) {
      expect(fn.pub_exec).toBe(false);
      expect(fn.proconfig?.some((entry) => entry.startsWith("search_path="))).toBe(true);
    }
  });

  it("verifies accurate backfill from #403 -> #404 when backfill seed is provided", async () => {
    const raw = process.env.MIGRATION_404_BACKFILL_SEED_JSON;
    if (!raw) return;
    const seed = JSON.parse(raw) as BackfillSeedIds;
    const [blank, withAssign, withContract, withOwnerContract] = await Promise.all([
      prisma.project.findUniqueOrThrow({ where: { id: seed.blankProjectId } }),
      prisma.project.findUniqueOrThrow({ where: { id: seed.legacyAssignmentProjectId } }),
      prisma.project.findUniqueOrThrow({ where: { id: seed.legacyContractProjectId } }),
      prisma.project.findUniqueOrThrow({ where: { id: seed.legacyOwnerContractProjectId } })
    ]);
    expect(blank.contractingMode).toBe("unconfigured");
    expect(blank.generalContractorCompanyEntityId).toBeNull();
    expect(withAssign.contractingMode).toBe("external_construction_enterprise");
    expect(withContract.contractingMode).toBe("external_construction_enterprise");
    expect(withOwnerContract.contractingMode).toBe("external_construction_enterprise");
  });

  it("enforces Project three-state CHECKs, legacy external auto-promotion, composite FK mode lock, and self_operated_anchor invariants", async () => {
    // 1. Blank project defaults to 'unconfigured'
    const extProject = await prisma.project.create({
      data: { id: randomUUID(), code: `M404-EXT-${randomUUID().slice(0, 6)}`, name: "外部项目测试" }
    });
    expect(extProject.contractingMode).toBe("unconfigured");

    // 2. Rejects invalid CHECK combinations on Project
    await expect(
      prisma.project.update({
        where: { id: extProject.id },
        data: { contractingMode: "self_operated" }
      })
    ).rejects.toThrow(/Project_general_contractor_mode_check/u);

    await expect(
      prisma.project.update({
        where: { id: extProject.id },
        data: {
          contractingMode: "unconfigured",
          generalContractorCompanyEntityId: gcCompanyId,
          generalContractorCompanyEntityVersionId: gcCompanyVersionId
        }
      })
    ).rejects.toThrow(/Project_general_contractor_mode_check/u);

    // 3. Legacy behavior: inserting external_affiliate on unconfigured project auto-promotes Project
    const extAssignment = await prisma.projectAffiliateAssignment.create({
      data: {
        id: randomUUID(),
        projectId: extProject.id,
        businessPartyId: externalPartyId,
        businessPartyVersionId: externalPartyVersionId,
        affiliateNameSnapshot: "外部施工企业",
        effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
        changeReason: "兼容旧测试自动升迁",
        assignedByUserId: contractStaffUserId
      }
    });
    expect(extAssignment.assignmentKind).toBe("external_affiliate");
    expect(extAssignment.projectContractingMode).toBe("external_construction_enterprise");

    const promoted = await prisma.project.findUniqueOrThrow({ where: { id: extProject.id } });
    expect(promoted.contractingMode).toBe("external_construction_enterprise");

    // 4. Composite FK ON UPDATE RESTRICT blocks direct UPDATE Project.contractingMode without any trigger on Project
    await expect(
      prisma.project.update({
        where: { id: extProject.id },
        data: {
          contractingMode: "self_operated",
          generalContractorCompanyEntityId: gcCompanyId,
          generalContractorCompanyEntityVersionId: gcCompanyVersionId
        }
      })
    ).rejects.toThrow(/ProjectAffiliateAssignment_project_mode_fkey/u);

    // 5. Self-operated project binding + anchor creation + operating ledger activation
    const selfProject = await prisma.project.create({
      data: { id: randomUUID(), code: `M404-SELF-${randomUUID().slice(0, 6)}`, name: "自营项目测试" }
    });
    await prisma.project.update({
      where: { id: selfProject.id },
      data: {
        contractingMode: "self_operated",
        generalContractorCompanyEntityId: gcCompanyId,
        generalContractorCompanyEntityVersionId: gcCompanyVersionId
      }
    });

    // Reject external_affiliate on self_operated project
    await expect(
      prisma.projectAffiliateAssignment.create({
        data: {
          id: randomUUID(),
          projectId: selfProject.id,
          businessPartyId: externalPartyId,
          businessPartyVersionId: externalPartyVersionId,
          affiliateNameSnapshot: "外部施工企业",
          effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
          changeReason: "应被拦",
          assignedByUserId: contractStaffUserId
        }
      })
    ).rejects.toThrow(/自营总包项目不可绑定外部施工企业/u);

    // Reject self_operated_anchor with mismatched company
    await expect(
      prisma.projectAffiliateAssignment.create({
        data: {
          id: randomUUID(),
          projectId: selfProject.id,
          assignmentKind: "self_operated_anchor",
          projectContractingMode: "self_operated",
          sourceCompanyEntityId: otherCompanyId,
          sourceCompanyEntityVersionId: otherCompanyVersionId,
          businessPartyId: otherCompanyId,
          businessPartyVersionId: otherCompanyVersionId,
          affiliateNameSnapshot: "错公司",
          effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
          changeReason: "应被拦",
          assignedByUserId: contractStaffUserId
        }
      })
    ).rejects.toThrow(/自营总包锚点必须与项目的自营总包公司及版本精确一致/u);

    // Valid self_operated_anchor succeeds
    const anchor = await prisma.projectAffiliateAssignment.create({
      data: {
        id: randomUUID(),
        projectId: selfProject.id,
        assignmentKind: "self_operated_anchor",
        projectContractingMode: "self_operated",
        sourceCompanyEntityId: gcCompanyId,
        sourceCompanyEntityVersionId: gcCompanyVersionId,
        businessPartyId: gcCompanyId,
        businessPartyVersionId: gcCompanyVersionId,
        affiliateNameSnapshot: "自营总包公司",
        effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
        changeReason: "绑定自营总包",
        assignedByUserId: contractStaffUserId
      }
    });

    // Direct UPDATE of Project.contractingMode or generalContractorCompanyEntityId is blocked by composite FK
    await expect(
      prisma.project.update({
        where: { id: selfProject.id },
        data: {
          contractingMode: "external_construction_enterprise",
          generalContractorCompanyEntityId: null,
          generalContractorCompanyEntityVersionId: null
        }
      })
    ).rejects.toThrow(/ProjectAffiliateAssignment_project_(mode|gc)_fkey/u);

    await expect(
      prisma.project.update({
        where: { id: selfProject.id },
        data: {
          generalContractorCompanyEntityId: otherCompanyId,
          generalContractorCompanyEntityVersionId: otherCompanyVersionId
        }
      })
    ).rejects.toThrow(/ProjectAffiliateAssignment_project_gc_fkey/u);

    // Updating or deleting self_operated_anchor is blocked
    await expect(
      prisma.projectAffiliateAssignment.update({
        where: { id: anchor.id },
        data: { endedAt: new Date("2026-02-01T00:00:00.000Z") }
      })
    ).rejects.toThrow(/自营总包锚点不可更换或结束/u);

    await expect(
      prisma.projectAffiliateAssignment.delete({ where: { id: anchor.id } })
    ).rejects.toThrow(/自营总包锚点不可删除/u);

    // Add GC + secondary participating company & activate operating ledger through untouched sealed Project trigger
    const gcParticipant = await prisma.projectParticipatingCompany.create({
      data: {
        id: randomUUID(),
        projectId: selfProject.id,
        companyEntityId: gcCompanyId,
        companyEntityVersionId: gcCompanyVersionId,
        companyNameSnapshot: "自营总包公司",
        effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
        changeReason: "自营总包自动加入",
        addedByUserId: contractStaffUserId
      }
    });
    const otherParticipant = await prisma.projectParticipatingCompany.create({
      data: {
        id: randomUUID(),
        projectId: selfProject.id,
        companyEntityId: otherCompanyId,
        companyEntityVersionId: otherCompanyVersionId,
        companyNameSnapshot: "协办参与公司",
        effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
        changeReason: "协办参与",
        addedByUserId: contractStaffUserId
      }
    });

    await prisma.project.update({
      where: { id: selfProject.id },
      data: { operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00.000Z") }
    });

    // ProjectParticipatingCompany_self_operated_gc_guard blocks DELETE / stop / moving effectiveFrom later
    await expect(
      prisma.projectParticipatingCompany.delete({ where: { id: gcParticipant.id } })
    ).rejects.toThrow(/总包公司参与记录不可删除/u);
    await expect(
      prisma.projectParticipatingCompany.update({
        where: { id: gcParticipant.id },
        data: { endedAt: new Date("2026-03-01T00:00:00.000Z") }
      })
    ).rejects.toThrow(/总包公司参与记录不可停止/u);
    await expect(
      prisma.projectParticipatingCompany.update({
        where: { id: gcParticipant.id },
        data: { effectiveFrom: new Date("2026-01-15T00:00:00.000Z") }
      })
    ).rejects.toThrow(/参与生效日不得晚于/u);

    // Non-GC participating company can still be stopped and deleted normally
    await prisma.projectParticipatingCompany.update({
      where: { id: otherParticipant.id },
      data: { endedAt: new Date("2026-02-01T00:00:00.000Z"), endedByUserId: contractStaffUserId }
    });
    await prisma.projectParticipatingCompany.delete({ where: { id: otherParticipant.id } });
  });

  it("enforces ProjectOwnerContract exclusivity, OperatingFact/Impact self-operated firewalls, and 6 external-only table blocks", async () => {
    // Prepare one self_operated and one external project
    const selfProject = await prisma.project.create({
      data: {
        id: randomUUID(),
        code: `M404-FW-S-${randomUUID().slice(0, 6)}`,
        name: "防火墙自营项目",
        contractingMode: "self_operated",
        generalContractorCompanyEntityId: gcCompanyId,
        generalContractorCompanyEntityVersionId: gcCompanyVersionId
      }
    });
    const anchor = await prisma.projectAffiliateAssignment.create({
      data: {
        id: randomUUID(),
        projectId: selfProject.id,
        assignmentKind: "self_operated_anchor",
        projectContractingMode: "self_operated",
        sourceCompanyEntityId: gcCompanyId,
        sourceCompanyEntityVersionId: gcCompanyVersionId,
        businessPartyId: gcCompanyId,
        businessPartyVersionId: gcCompanyVersionId,
        affiliateNameSnapshot: "自营总包公司",
        effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
        changeReason: "绑定自营",
        assignedByUserId: contractStaffUserId
      }
    });
    await prisma.projectParticipatingCompany.create({
      data: {
        id: randomUUID(),
        projectId: selfProject.id,
        companyEntityId: gcCompanyId,
        companyEntityVersionId: gcCompanyVersionId,
        companyNameSnapshot: "自营总包公司",
        effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
        changeReason: "自动加入",
        addedByUserId: contractStaffUserId
      }
    });
    await prisma.project.update({
      where: { id: selfProject.id },
      data: { operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00.000Z") }
    });

    const extProject = await prisma.project.create({
      data: { id: randomUUID(), code: `M404-FW-E-${randomUUID().slice(0, 6)}`, name: "防火墙外部项目" }
    });
    const extAssign = await prisma.projectAffiliateAssignment.create({
      data: {
        id: randomUUID(),
        projectId: extProject.id,
        businessPartyId: externalPartyId,
        businessPartyVersionId: externalPartyVersionId,
        affiliateNameSnapshot: "外部施工企业",
        effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
        changeReason: "外部绑定",
        assignedByUserId: contractStaffUserId
      }
    });

    // 1. ProjectOwnerContract checks
    const ownerFile1 = await createFileObject(contractStaffUserId, "owner-contract-self");
    const ownerContractSelf = await prisma.projectOwnerContract.create({
      data: {
        id: randomUUID(),
        projectId: selfProject.id,
        ownerName: "某水务局",
        contractName: "水务局运维总包合同",
        contractCode: `OC-SELF-${randomUUID().slice(0, 6)}`,
        signedAt: new Date("2026-01-05T00:00:00.000Z"),
        amountNature: "fixed",
        amountCents: BigInt(100_000_00),
        taxRateBps: 900,
        pricingMethod: "固定总价",
        paymentTermsSummary: "按季结算",
        retentionSummary: "质保金3%",
        generalContractorCompanyEntityId: gcCompanyId,
        generalContractorCompanyEntityVersionId: gcCompanyVersionId,
        generalContractorNameSnapshot: "自营总包公司",
        fileId: ownerFile1.id,
        fileContentSha256Snapshot: ownerFile1.sha,
        recordedByUserId: contractStaffUserId,
        recordedByRoleKey: "contract_staff",
        status: "pending_confirm"
      }
    });
    expect(ownerContractSelf.generalContractorCompanyEntityId).toBe(gcCompanyId);

    const ownerFile2 = await createFileObject(contractStaffUserId, "owner-contract-mix");
    await expect(
      prisma.projectOwnerContract.create({
        data: {
          id: randomUUID(),
          projectId: selfProject.id,
          ownerName: "某水务局",
          contractName: "混填合同",
          contractCode: `OC-MIX-${randomUUID().slice(0, 6)}`,
          signedAt: new Date("2026-01-05T00:00:00.000Z"),
          amountNature: "fixed",
          amountCents: BigInt(50_000_00),
          taxRateBps: 900,
          pricingMethod: "固定总价",
          paymentTermsSummary: "按季",
          retentionSummary: "3%",
          affiliateAssignmentId: anchor.id,
          affiliateBusinessPartyVersionId: gcCompanyVersionId,
          affiliateNameSnapshot: "自营总包公司",
          generalContractorCompanyEntityId: gcCompanyId,
          generalContractorCompanyEntityVersionId: gcCompanyVersionId,
          generalContractorNameSnapshot: "自营总包公司",
          fileId: ownerFile2.id,
          fileContentSha256Snapshot: ownerFile2.sha,
          recordedByUserId: contractStaffUserId,
          recordedByRoleKey: "contract_staff",
          status: "pending_confirm"
        }
      })
    ).rejects.toThrow(/ProjectOwnerContract_contractor_party_exclusive_check|自营总包项目的业主主合同/u);

    const ownerFile3 = await createFileObject(contractStaffUserId, "owner-contract-ext-gc");
    await expect(
      prisma.projectOwnerContract.create({
        data: {
          id: randomUUID(),
          projectId: extProject.id,
          ownerName: "外部业主",
          contractName: "外部误填自营总包",
          contractCode: `OC-EXTGC-${randomUUID().slice(0, 6)}`,
          signedAt: new Date("2026-01-05T00:00:00.000Z"),
          amountNature: "fixed",
          amountCents: BigInt(50_000_00),
          taxRateBps: 900,
          pricingMethod: "固定总价",
          paymentTermsSummary: "按季",
          retentionSummary: "3%",
          generalContractorCompanyEntityId: gcCompanyId,
          generalContractorCompanyEntityVersionId: gcCompanyVersionId,
          generalContractorNameSnapshot: "自营总包公司",
          fileId: ownerFile3.id,
          fileContentSha256Snapshot: ownerFile3.sha,
          recordedByUserId: contractStaffUserId,
          recordedByRoleKey: "contract_staff",
          status: "pending_confirm"
        }
      })
    ).rejects.toThrow(/非自营总包项目的业主主合同不可填写自营总包公司字段/u);

    // 2. OperatingFact & OperatingImpactEntry self-operated firewall
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          INSERT INTO public."OperatingLedgerWriteContext" ("backendPid", "transactionId", "actorUserId")
          VALUES (pg_backend_pid(), txid_current(), ${financeDirectorUserId})
          ON CONFLICT ("backendPid", "transactionId") DO UPDATE SET "actorUserId" = EXCLUDED."actorUserId"
        `;
        await tx.$executeRaw`
          INSERT INTO public."OperatingFact" (
            "id", "projectId", "sourceType", "sourceBusinessId", "sourceVersion", "sourceBusinessCode",
            "occurredAt", "confirmedAt", "affiliateAssignmentId", "affiliateBusinessPartyVersionId",
            "affiliateNameSnapshot", "operatingLedgerEffectiveDateSnapshot", "isBeforeOperatingLedgerEffectiveDate",
            "factKind", "operatingLevel", "evidenceLevel", "amountCents", "numericProtocolVersion",
            "currencyCode", "direction", "debtorSubjectKind", "debtorSubjectId",
            "creditorSubjectKind", "creditorSubjectId", "subjectSnapshot", "sourceSnapshot",
            "entryKind", "idempotencyKey", "recordedByUserId", "confirmedByUserId", "status"
          ) VALUES (
            ${randomUUID()}, ${selfProject.id}, 'upstream_fund_fact', ${randomUUID()}, 1, 'TEST-CE-FACT',
            '2026-01-10T00:00:00Z'::timestamp, '2026-01-10T00:00:00Z'::timestamp, ${anchor.id}, ${gcCompanyVersionId},
            '自营总包公司', '2026-01-01'::date, false,
            'owner_receipt', 'construction_enterprise', 'A', 10000, 1,
            'CNY', 'inflow', 'owner', 'owner:某水务局',
            'construction_enterprise', ${gcCompanyVersionId}, '{}'::jsonb, '{}'::jsonb,
            'original', ${`ce-fact-${randomUUID()}`}, ${financeDirectorUserId}, ${financeDirectorUserId}, 'confirmed'
          )
        `;
      })
    ).rejects.toThrow(/自营总包项目禁止写入施工企业级或施工企业主体的经营事实/u);

    // 3. All 6 external-only tables hard-blocked on self_operated project
    await expect(
      prisma.$executeRaw`
        INSERT INTO public."ProjectAffiliateContractFact" (
          "id", "ledgerId", "projectId", "contractType", "externalContractReference", "counterpartyName",
          "signedAt", "amountCents", "affiliateAssignmentId", "affiliateBusinessPartyVersionId",
          "affiliateNameSnapshot", "basisType", "evidenceFileId", "fileContentSha256Snapshot",
          "idempotencyKey", "requestFingerprint", "recordedByUserId", "recordedByRoleKey", "updatedAt"
        ) VALUES (
          ${randomUUID()}, ${randomUUID()}, ${selfProject.id}, 'material_purchase', 'EXT-REF-1', '测试供应商',
          '2026-01-10T00:00:00Z'::timestamp, 10000, ${anchor.id}, ${gcCompanyVersionId},
          '自营总包公司', 'written', ${sampleFileId}, ${sampleFileSha256},
          ${`acf-${randomUUID()}`}, ${sha256Hex("acf")}, ${contractStaffUserId}, 'contract_staff', NOW()
        )
      `
    ).rejects.toThrow(/自营总包项目禁止写入外部施工企业专用业务表/u);

    await expect(
      prisma.$executeRaw`
        INSERT INTO public."ProjectAffiliateSettlementFact" (
          "id", "ledgerId", "projectId", "contractLedgerId", "counterpartyName", "settledAt",
          "periodLabel", "amountCents", "affiliateAssignmentId", "affiliateBusinessPartyVersionId",
          "affiliateNameSnapshot", "basisType", "evidenceFileId", "fileContentSha256Snapshot",
          "idempotencyKey", "requestFingerprint", "recordedByUserId", "recordedByRoleKey", "updatedAt"
        ) VALUES (
          ${randomUUID()}, ${randomUUID()}, ${selfProject.id}, ${randomUUID()}, '测试供应商', '2026-01-10T00:00:00Z'::timestamp,
          '2026-01', 10000, ${anchor.id}, ${gcCompanyVersionId},
          '自营总包公司', 'written', ${sampleFileId}, ${sampleFileSha256},
          ${`asf-${randomUUID()}`}, ${sha256Hex("asf")}, ${contractStaffUserId}, 'contract_staff', NOW()
        )
      `
    ).rejects.toThrow(/自营总包项目禁止写入外部施工企业专用业务表/u);

    await expect(
      prisma.$executeRaw`
        INSERT INTO public."ProjectAffiliatePaymentFact" (
          "id", "ledgerId", "projectId", "contractLedgerId", "counterpartyName", "paidAt",
          "amountCents", "paymentKind", "externalPaymentReference", "affiliateAssignmentId", "affiliateBusinessPartyVersionId",
          "affiliateNameSnapshot", "basisType", "evidenceFileId", "fileContentSha256Snapshot",
          "idempotencyKey", "requestFingerprint", "recordedByUserId", "recordedByRoleKey", "updatedAt"
        ) VALUES (
          ${randomUUID()}, ${randomUUID()}, ${selfProject.id}, ${randomUUID()}, '测试供应商', '2026-01-10T00:00:00Z'::timestamp,
          10000, 'progress', 'EXT-PAY-REF-1', ${anchor.id}, ${externalPartyVersionId},
          '自营总包公司', 'written', ${sampleFileId}, ${sampleFileSha256},
          ${`apf-${randomUUID()}`}, ${sha256Hex("apf")}, ${contractStaffUserId}, 'contract_staff', NOW()
        )
      `
    ).rejects.toThrow(/自营总包项目禁止写入外部施工企业专用业务表/u);

    await expect(
      prisma.$executeRaw`
        INSERT INTO public."ProjectAffiliateCompanyContract" (
          "id", "projectId", "contractReference", "contractName", "signedAt", "rightsObligationsSummary",
          "affiliateAssignmentId", "affiliateBusinessPartyVersionId", "affiliateNameSnapshot",
          "companyEntityId", "companyEntityVersionId", "companyEntityNameSnapshot", "companyEntityCreditCodeSnapshot",
          "fileId", "fileContentSha256Snapshot", "idempotencyKey", "requestFingerprint",
          "recordedByUserId", "recordedByRoleKey", "updatedAt"
        ) VALUES (
          ${randomUUID()}, ${selfProject.id}, 'PACC-1', '内部协议', '2026-01-10T00:00:00Z'::timestamp, '摘要',
          ${anchor.id}, ${externalPartyVersionId}, '自营总包公司',
          ${gcCompanyId}, ${gcCompanyVersionId}, '自营总包公司', '91330100GC00000000',
          ${sampleFileId}, ${sampleFileSha256}, ${`pacc-${randomUUID()}`}, ${sha256Hex("pacc")},
          ${contractStaffUserId}, 'contract_staff', NOW()
        )
      `
    ).rejects.toThrow(/自营总包项目禁止写入外部施工企业专用业务表/u);

    await expect(
      prisma.$executeRaw`
        INSERT INTO public."ExternalContractApplication" (
          "id", "applicationCode", "applicationType", "projectId", "contractTypeKey", "contractName",
          "affiliateAssignmentId", "affiliateBusinessPartyVersionId", "affiliateNameSnapshot",
          "counterpartyName", "amountNature", "amountCents", "summary", "applicantUserId", "applicantRoleKey", "updatedAt"
        ) VALUES (
          ${randomUUID()}, ${`ECA-${randomUUID().slice(0, 8)}`}, 'new_contract', ${selfProject.id},
          'material_purchase', '外签申请', ${anchor.id}, ${gcCompanyVersionId}, '自营总包公司',
          '测试供应商', 'fixed', 10000, '摘要', ${contractStaffUserId}, 'contract_staff', NOW()
        )
      `
    ).rejects.toThrow(/自营总包项目禁止写入外部施工企业专用业务表/u);

    await expect(
      prisma.$executeRaw`
        INSERT INTO public."AffiliateClearingAuthorityVersion" (
          "id", "projectId", "constructionEnterpriseAssignmentId", "affiliateCompanyContractId",
          "protocolNameSnapshot", "protocolReferenceSnapshot", "assignmentNameSnapshot",
          "effectiveFrom", "coverageKind", "evidenceFileId", "evidenceSha256", "evidenceManifestSha256",
          "authoritySnapshotRef", "authorityFingerprint",
          "idempotencyKey", "requestFingerprint", "createdByUserId", "updatedAt"
        ) VALUES (
          ${randomUUID()}, ${selfProject.id}, ${anchor.id}, ${randomUUID()},
          '协议', 'REF', '自营总包公司', '2026-01-01'::date,
          'all_project_obligations', ${sampleFileId}, ${sampleFileSha256}, ${sha256Hex("manifest")},
          ${`ref-${randomUUID()}`}, ${sha256Hex(`fp-${randomUUID()}`)},
          ${`acav-${randomUUID()}`}, ${sha256Hex("acav")}, ${contractStaffUserId}, NOW()
        )
      `
    ).rejects.toThrow(/自营总包项目禁止写入外部施工企业专用业务表/u);

    // Silence unused extAssign
    expect(extAssign.id).toBeTruthy();
  });

  it("enforces owner_payment_to_company <-> owner_direct_{receipt,correction,reversal} 3-state fund linkage, role checks, anti-cross-pairing, and mode firewall", async () => {
    const selfProject = await prisma.project.create({
      data: {
        id: randomUUID(),
        code: `M404-FD-S-${randomUUID().slice(0, 6)}`,
        name: "业主直付自营项目",
        contractingMode: "self_operated",
        generalContractorCompanyEntityId: gcCompanyId,
        generalContractorCompanyEntityVersionId: gcCompanyVersionId
      }
    });
    const anchor = await prisma.projectAffiliateAssignment.create({
      data: {
        id: randomUUID(),
        projectId: selfProject.id,
        assignmentKind: "self_operated_anchor",
        projectContractingMode: "self_operated",
        sourceCompanyEntityId: gcCompanyId,
        sourceCompanyEntityVersionId: gcCompanyVersionId,
        businessPartyId: gcCompanyId,
        businessPartyVersionId: gcCompanyVersionId,
        affiliateNameSnapshot: "自营总包公司",
        effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
        changeReason: "绑定自营",
        assignedByUserId: contractStaffUserId
      }
    });
    await prisma.projectParticipatingCompany.create({
      data: {
        id: randomUUID(),
        projectId: selfProject.id,
        companyEntityId: gcCompanyId,
        companyEntityVersionId: gcCompanyVersionId,
        companyNameSnapshot: "自营总包公司",
        effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
        changeReason: "自动加入",
        addedByUserId: contractStaffUserId
      }
    });
    await prisma.project.update({
      where: { id: selfProject.id },
      data: { operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00.000Z") }
    });

    const extProject = await prisma.project.create({
      data: { id: randomUUID(), code: `M404-FD-E-${randomUUID().slice(0, 6)}`, name: "业主直付外部项目" }
    });
    const extAssign = await prisma.projectAffiliateAssignment.create({
      data: {
        id: randomUUID(),
        projectId: extProject.id,
        businessPartyId: externalPartyId,
        businessPartyVersionId: externalPartyVersionId,
        affiliateNameSnapshot: "外部施工企业",
        effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
        changeReason: "外部绑定",
        assignedByUserId: contractStaffUserId
      }
    });

    // Mode firewall on ProjectUpstreamFundFact
    await expect(
      prisma.projectUpstreamFundFact.create({
        data: {
          id: randomUUID(),
          projectId: selfProject.id,
          factType: "affiliate_remittance_to_company",
          entryKind: "original",
          effectDirection: "increase",
          occurredAt: new Date("2026-01-10T04:00:00.000Z"),
          amountCents: BigInt(100_00),
          counterpartyName: "外部施工企业",
          basisType: "written",
          companyEntityId: gcCompanyId,
          affiliateAssignmentId: anchor.id,
          affiliateBusinessPartyVersionId: gcCompanyVersionId,
          affiliateNameSnapshot: "自营总包公司",
          idempotencyKey: `uff-block-1-${randomUUID()}`,
          requestFingerprint: sha256Hex(`b1-${randomUUID()}`),
          recordedByUserId: financeStaffUserId,
          recordedByRoleKey: "finance_staff",
          status: "pending_confirm"
        }
      })
    ).rejects.toThrow(/自营总包项目仅允许登记业主直付我方收款/u);

    await expect(
      prisma.projectUpstreamFundFact.create({
        data: {
          id: randomUUID(),
          projectId: selfProject.id,
          factType: "owner_payment_to_company",
          entryKind: "original",
          effectDirection: "increase",
          occurredAt: new Date("2026-01-10T04:00:00.000Z"),
          amountCents: BigInt(100_00),
          counterpartyName: "某水务局",
          basisType: "written",
          companyEntityId: otherCompanyId,
          affiliateAssignmentId: anchor.id,
          affiliateBusinessPartyVersionId: gcCompanyVersionId,
          affiliateNameSnapshot: "自营总包公司",
          idempotencyKey: `uff-block-wrong-gc-${randomUUID()}`,
          requestFingerprint: sha256Hex(`b2-${randomUUID()}`),
          recordedByUserId: financeStaffUserId,
          recordedByRoleKey: "finance_staff",
          status: "pending_confirm"
        }
      })
    ).rejects.toThrow(/业主直付收款公司必须为项目绑定的自营总包公司/u);

    await expect(
      prisma.projectUpstreamFundFact.create({
        data: {
          id: randomUUID(),
          projectId: extProject.id,
          factType: "owner_payment_to_company",
          entryKind: "original",
          effectDirection: "increase",
          occurredAt: new Date("2026-01-10T04:00:00.000Z"),
          amountCents: BigInt(100_00),
          counterpartyName: "某业主",
          basisType: "written",
          companyEntityId: gcCompanyId,
          affiliateAssignmentId: extAssign.id,
          affiliateBusinessPartyVersionId: externalPartyVersionId,
          affiliateNameSnapshot: "外部施工企业",
          idempotencyKey: `uff-block-ext-${randomUUID()}`,
          requestFingerprint: sha256Hex(`b3-${randomUUID()}`),
          recordedByUserId: financeStaffUserId,
          recordedByRoleKey: "finance_staff",
          status: "pending_confirm"
        }
      })
    ).rejects.toThrow(/非自营总包项目禁止登记业主直付我方收款/u);

    // Create a company fund account with opening balance = 1000.0000 on 2026-01-01
    const accountId = randomUUID();
    const openRegId = randomUUID();
    const openBatchId = randomUUID();
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        INSERT INTO public."RegisteredFundAccount" (
          "id", "scopeKey", "kind", "companyEntityId"
        ) VALUES (
          ${accountId}, ${`company:${gcCompanyId}`}, 'company', ${gcCompanyId}
        )
      `;
      await tx.$executeRaw`
        INSERT INTO public."FundAccountBalanceRegistration" (
          "id", "accountId", "version", "kind", "asOfDate", "balanceYuan", "status",
          "evidenceReference", "reconciliationNote", "reason", "idempotencyKey", "payloadFingerprint",
          "coveredExecutionIds", "createdByUserId", "confirmedByUserId", "confirmedAt", "createdAt"
        ) VALUES (
          ${openRegId}, ${accountId}, 1, 'opening', '2026-01-01', 1000.0000::numeric(24,4), 'confirmed',
          'OPEN-REF-1', '期初核对', '期初开账', ${`open-${openRegId}`}, ${sha256Hex(`open-${openRegId}`)},
          ARRAY[]::text[], ${financeDirectorUserId}, ${financeDirectorUserId}, NOW(), NOW()
        )
      `;
      await tx.$executeRaw`
        INSERT INTO public."FundAccountSourceBatch" (
          "id", "registrationId", "lineNo", "amountYuan", "sourceStatus", "sourceName", "projectStatus"
        ) VALUES (
          ${openBatchId}, ${openRegId}, 1, 1000.0000::numeric(24,4), 'known', '期初余额', 'company_daily'
        )
      `;
    });

    // Cross-pairing owner_payment_to_company with upward_remittance_receipt MUST fail
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`UPDATE public."RegisteredFundAccount" SET "writeRevision" = "writeRevision" + 1 WHERE "id" = ${accountId}`;
        const regId = randomUUID();
        const rootBatchId = randomUUID();
        const carriedBatchId = randomUUID();
        await tx.$executeRaw`
          INSERT INTO public."FundAccountBalanceRegistration" (
            "id", "accountId", "version", "kind", "asOfDate", "balanceYuan", "status",
            "previousRegistrationId", "evidenceReference", "reconciliationNote", "reason", "idempotencyKey", "payloadFingerprint",
            "coveredExecutionIds", "createdByUserId", "confirmedByUserId", "confirmedAt", "createdAt"
          ) VALUES (
            ${regId}, ${accountId}, 2, 'upward_remittance_receipt', '2026-01-01', 1500.0000::numeric(24,4), 'confirmed',
            ${openRegId}, 'BANK-REF-CROSS', '串配测试', '串配测试', ${`cross-${regId}`}, ${sha256Hex(`cross-${regId}`)},
            ARRAY[]::text[], ${financeStaffUserId}, ${financeStaffUserId}, NOW(), NOW()
          )
        `;
        await tx.$executeRaw`
          INSERT INTO public."FundAccountSourceBatch" (
            "id", "registrationId", "lineNo", "amountYuan", "sourceStatus", "sourceName", "projectStatus", "previousSourceBatchId"
          ) VALUES (
            ${carriedBatchId}, ${regId}, 1, 1000.0000::numeric(24,4), 'known', '期初余额', 'company_daily', ${openBatchId}
          )
        `;
        await tx.$executeRaw`
          INSERT INTO public."FundAccountSourceBatch" (
            "id", "registrationId", "lineNo", "amountYuan", "sourceStatus", "sourceName", "projectStatus", "projectId"
          ) VALUES (
            ${rootBatchId}, ${regId}, 2, 500.0000::numeric(24,4), 'known', '某水务局', 'project', ${selfProject.id}
          )
        `;
        await tx.projectUpstreamFundFact.create({
          data: {
            id: randomUUID(),
            projectId: selfProject.id,
            factType: "owner_payment_to_company",
            entryKind: "original",
            effectDirection: "increase",
            occurredAt: new Date("2026-01-10T04:00:00.000Z"),
            amountCents: BigInt(500_00),
            counterpartyName: "某水务局",
            basisType: "written",
            companyEntityId: gcCompanyId,
            affiliateAssignmentId: anchor.id,
            affiliateBusinessPartyVersionId: gcCompanyVersionId,
            affiliateNameSnapshot: "自营总包公司",
            evidenceReference: "BANK-REF-CROSS",
            fundOpeningTreatment: "post_opening_add",
            fundAnchorAsOfDate: "2026-01-01",
            fundAccountId: accountId,
            fundRegistrationId: regId,
            fundSourceBatchId: rootBatchId,
            idempotencyKey: `uff-cross-${randomUUID()}`,
            requestFingerprint: sha256Hex(`cross-${randomUUID()}`),
            recordedByUserId: financeStaffUserId,
            recordedByRoleKey: "finance_staff",
            status: "confirmed",
            confirmedByUserId: financeStaffUserId,
            confirmedAt: new Date("2026-01-10T05:00:00.000Z"),
            confirmationActionId: randomUUID(),
            confirmationSignatureVersionId: sampleSignatureVersionId,
            confirmationSignatureFileId: sampleSignatureFileId,
            confirmationSignatureSha256: sampleSignatureSha256
          }
        });
        await tx.$executeRawUnsafe("SET CONSTRAINTS ALL IMMEDIATE");
      })
    ).rejects.toThrow(/invariants failed|matching receipt registration kind/u);

    // Valid owner_direct_receipt by finance_staff (written with optional evidenceFileId = NULL)
    const receiptFactId = randomUUID();
    const receiptRegId = randomUUID();
    const receiptRootBatchId = randomUUID();
    const receiptCarriedBatchId = randomUUID();
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE public."RegisteredFundAccount" SET "writeRevision" = "writeRevision" + 1 WHERE "id" = ${accountId}`;
      await tx.$executeRaw`
        INSERT INTO public."FundAccountBalanceRegistration" (
          "id", "accountId", "version", "kind", "asOfDate", "balanceYuan", "status",
          "previousRegistrationId", "evidenceReference", "reconciliationNote", "reason", "idempotencyKey", "payloadFingerprint",
          "coveredExecutionIds", "createdByUserId", "confirmedByUserId", "confirmedAt", "createdAt"
        ) VALUES (
          ${receiptRegId}, ${accountId}, 2, 'owner_direct_receipt', '2026-01-01', 1500.0000::numeric(24,4), 'confirmed',
          ${openRegId}, 'BANK-REF-001', '业主直付收款', '业主直付收款', ${`rcpt-${receiptRegId}`}, ${sha256Hex(`rcpt-${receiptRegId}`)},
          ARRAY[]::text[], ${financeStaffUserId}, ${financeStaffUserId}, NOW(), NOW()
        )
      `;
      await tx.$executeRaw`
        INSERT INTO public."FundAccountSourceBatch" (
          "id", "registrationId", "lineNo", "amountYuan", "sourceStatus", "sourceName", "projectStatus", "previousSourceBatchId"
        ) VALUES (
          ${receiptCarriedBatchId}, ${receiptRegId}, 1, 1000.0000::numeric(24,4), 'known', '期初余额', 'company_daily', ${openBatchId}
        )
      `;
      await tx.$executeRaw`
        INSERT INTO public."FundAccountSourceBatch" (
          "id", "registrationId", "lineNo", "amountYuan", "sourceStatus", "sourceName", "projectStatus", "projectId"
        ) VALUES (
          ${receiptRootBatchId}, ${receiptRegId}, 2, 500.0000::numeric(24,4), 'known', '某水务局', 'project', ${selfProject.id}
        )
      `;
      await tx.projectUpstreamFundFact.create({
        data: {
          id: receiptFactId,
          projectId: selfProject.id,
          factType: "owner_payment_to_company",
          entryKind: "original",
          effectDirection: "increase",
          occurredAt: new Date("2026-01-10T04:00:00.000Z"),
          amountCents: BigInt(500_00),
          counterpartyName: "某水务局",
          basisType: "written",
          companyEntityId: gcCompanyId,
          affiliateAssignmentId: anchor.id,
          affiliateBusinessPartyVersionId: gcCompanyVersionId,
          affiliateNameSnapshot: "自营总包公司",
          evidenceReference: "BANK-REF-001",
          fundOpeningTreatment: "post_opening_add",
          fundAnchorAsOfDate: "2026-01-01",
          fundAccountId: accountId,
          fundRegistrationId: receiptRegId,
          fundSourceBatchId: receiptRootBatchId,
          idempotencyKey: `uff-receipt-${randomUUID()}`,
          requestFingerprint: sha256Hex(`rcpt-${randomUUID()}`),
          recordedByUserId: financeStaffUserId,
          recordedByRoleKey: "finance_staff",
          status: "confirmed",
          confirmedByUserId: financeStaffUserId,
          confirmedAt: new Date("2026-01-10T05:00:00.000Z"),
          confirmationActionId: randomUUID(),
          confirmationSignatureVersionId: sampleSignatureVersionId,
          confirmationSignatureFileId: sampleSignatureFileId,
          confirmationSignatureSha256: sampleSignatureSha256
        }
      });
      await tx.$executeRawUnsafe("SET CONSTRAINTS ALL IMMEDIATE");
    });

    // owner_direct_correction by finance_staff MUST fail with 42501
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`UPDATE public."RegisteredFundAccount" SET "writeRevision" = "writeRevision" + 1 WHERE "id" = ${accountId}`;
        await tx.$executeRaw`
          INSERT INTO public."FundAccountBalanceRegistration" (
            "id", "accountId", "version", "kind", "asOfDate", "balanceYuan", "status",
            "previousRegistrationId", "evidenceReference", "reconciliationNote", "reason", "idempotencyKey", "payloadFingerprint",
            "coveredExecutionIds", "createdByUserId", "confirmedByUserId", "confirmedAt", "createdAt"
          ) VALUES (
            ${randomUUID()}, ${accountId}, 3, 'owner_direct_correction', '2026-01-01', 1600.0000::numeric(24,4), 'confirmed',
            ${receiptRegId}, 'BANK-REF-ERR', '越权更正', '越权更正', ${`err-corr-${randomUUID()}`}, ${sha256Hex("err-corr")},
            ARRAY[]::text[], ${financeStaffUserId}, ${financeStaffUserId}, NOW(), NOW()
          )
        `;
      })
    ).rejects.toThrow(/requires active finance_director/u);

    // Valid owner_direct_correction by finance_director (500 -> 650, net +150 -> balance 1650)
    const corrRegId = randomUUID();
    const corrFactId = randomUUID();
    const corrChildBatchId = randomUUID();
    const corrCarriedBatchId = randomUUID();
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE public."RegisteredFundAccount" SET "writeRevision" = "writeRevision" + 1 WHERE "id" = ${accountId}`;
      await tx.$executeRaw`
        INSERT INTO public."FundAccountBalanceRegistration" (
          "id", "accountId", "version", "kind", "asOfDate", "balanceYuan", "status",
          "previousRegistrationId", "evidenceReference", "reconciliationNote", "reason", "idempotencyKey", "payloadFingerprint",
          "coveredExecutionIds", "createdByUserId", "confirmedByUserId", "confirmedAt", "createdAt"
        ) VALUES (
          ${corrRegId}, ${accountId}, 3, 'owner_direct_correction', '2026-01-01', 1650.0000::numeric(24,4), 'confirmed',
          ${receiptRegId}, 'BANK-REF-002', '业主直付更正', '业主直付更正', ${`corr-${corrRegId}`}, ${sha256Hex(`corr-${corrRegId}`)},
          ARRAY[]::text[], ${financeDirectorUserId}, ${financeDirectorUserId}, NOW(), NOW()
        )
      `;
      await tx.$executeRaw`
        INSERT INTO public."FundAccountSourceBatch" (
          "id", "registrationId", "lineNo", "amountYuan", "sourceStatus", "sourceName", "projectStatus", "previousSourceBatchId"
        ) VALUES (
          ${corrCarriedBatchId}, ${corrRegId}, 1, 1000.0000::numeric(24,4), 'known', '期初余额', 'company_daily', ${receiptCarriedBatchId}
        )
      `;
      await tx.$executeRaw`
        INSERT INTO public."FundAccountSourceBatch" (
          "id", "registrationId", "lineNo", "amountYuan", "sourceStatus", "sourceName", "projectStatus", "projectId", "previousSourceBatchId"
        ) VALUES (
          ${corrChildBatchId}, ${corrRegId}, 2, 650.0000::numeric(24,4), 'known', '某水务局', 'project', ${selfProject.id}, ${receiptRootBatchId}
        )
      `;
      // Sibling reversal with fundRegistrationId = NULL
      await tx.projectUpstreamFundFact.create({
        data: {
          id: randomUUID(),
          projectId: selfProject.id,
          factType: "owner_payment_to_company",
          entryKind: "reversal",
          adjustsFactId: receiptFactId,
          effectDirection: "decrease",
          occurredAt: new Date("2026-01-10T04:00:00.000Z"),
          amountCents: BigInt(500_00),
          counterpartyName: "某水务局",
          basisType: "written",
          companyEntityId: gcCompanyId,
          affiliateAssignmentId: anchor.id,
          affiliateBusinessPartyVersionId: gcCompanyVersionId,
          affiliateNameSnapshot: "自营总包公司",
          evidenceReference: "BANK-REF-001",
          fundOpeningTreatment: "post_opening_add",
          fundAnchorAsOfDate: "2026-01-01",
          fundAccountId: accountId,
          idempotencyKey: `uff-corr-sibrev-${randomUUID()}`,
          requestFingerprint: sha256Hex(`sibrev-${randomUUID()}`),
          recordedByUserId: financeDirectorUserId,
          recordedByRoleKey: "finance_director",
          status: "confirmed",
          confirmedByUserId: financeDirectorUserId,
          confirmedAt: new Date("2026-01-11T05:00:00.000Z"),
          confirmationActionId: randomUUID(),
          confirmationSignatureVersionId: sampleSignatureVersionId,
          confirmationSignatureFileId: sampleSignatureFileId,
          confirmationSignatureSha256: sampleSignatureSha256
        }
      });
      await tx.projectUpstreamFundFact.create({
        data: {
          id: corrFactId,
          projectId: selfProject.id,
          factType: "owner_payment_to_company",
          entryKind: "correction",
          adjustsFactId: receiptFactId,
          effectDirection: "increase",
          occurredAt: new Date("2026-01-11T04:00:00.000Z"),
          amountCents: BigInt(650_00),
          counterpartyName: "某水务局",
          basisType: "written",
          companyEntityId: gcCompanyId,
          affiliateAssignmentId: anchor.id,
          affiliateBusinessPartyVersionId: gcCompanyVersionId,
          affiliateNameSnapshot: "自营总包公司",
          evidenceReference: "BANK-REF-002",
          fundOpeningTreatment: "post_opening_add",
          fundAnchorAsOfDate: "2026-01-01",
          fundAccountId: accountId,
          fundRegistrationId: corrRegId,
          fundSourceBatchId: corrChildBatchId,
          idempotencyKey: `uff-corr-${randomUUID()}`,
          requestFingerprint: sha256Hex(`corr-${randomUUID()}`),
          recordedByUserId: financeDirectorUserId,
          recordedByRoleKey: "finance_director",
          status: "confirmed",
          confirmedByUserId: financeDirectorUserId,
          confirmedAt: new Date("2026-01-11T05:00:00.000Z"),
          confirmationActionId: randomUUID(),
          confirmationSignatureVersionId: sampleSignatureVersionId,
          confirmationSignatureFileId: sampleSignatureFileId,
          confirmationSignatureSha256: sampleSignatureSha256
        }
      });
      await tx.$executeRawUnsafe("SET CONSTRAINTS ALL IMMEDIATE");
    });

    // Valid owner_direct_reversal by finance_director (reversing 650 -> balance back to 1000)
    const revRegId = randomUUID();
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE public."RegisteredFundAccount" SET "writeRevision" = "writeRevision" + 1 WHERE "id" = ${accountId}`;
      await tx.$executeRaw`
        INSERT INTO public."FundAccountBalanceRegistration" (
          "id", "accountId", "version", "kind", "asOfDate", "balanceYuan", "status",
          "previousRegistrationId", "evidenceReference", "reconciliationNote", "reason", "idempotencyKey", "payloadFingerprint",
          "coveredExecutionIds", "createdByUserId", "confirmedByUserId", "confirmedAt", "createdAt"
        ) VALUES (
          ${revRegId}, ${accountId}, 4, 'owner_direct_reversal', '2026-01-01', 1000.0000::numeric(24,4), 'confirmed',
          ${corrRegId}, 'BANK-REF-002', '业主直付红冲', '业主直付红冲', ${`rev-${revRegId}`}, ${sha256Hex(`rev-${revRegId}`)},
          ARRAY[]::text[], ${financeDirectorUserId}, ${financeDirectorUserId}, NOW(), NOW()
        )
      `;
      await tx.$executeRaw`
        INSERT INTO public."FundAccountSourceBatch" (
          "id", "registrationId", "lineNo", "amountYuan", "sourceStatus", "sourceName", "projectStatus", "previousSourceBatchId"
        ) VALUES (
          ${randomUUID()}, ${revRegId}, 1, 1000.0000::numeric(24,4), 'known', '期初余额', 'company_daily', ${corrCarriedBatchId}
        )
      `;
      await tx.$executeRaw`
        INSERT INTO public."FundAccountSourceBatch" (
          "id", "registrationId", "lineNo", "amountYuan", "sourceStatus", "sourceName", "projectStatus", "projectId", "previousSourceBatchId"
        ) VALUES (
          ${randomUUID()}, ${revRegId}, 2, 0.0000::numeric(24,4), 'known', '某水务局', 'project', ${selfProject.id}, ${corrChildBatchId}
        )
      `;
      await tx.projectUpstreamFundFact.create({
        data: {
          id: randomUUID(),
          projectId: selfProject.id,
          factType: "owner_payment_to_company",
          entryKind: "reversal",
          adjustsFactId: corrFactId,
          effectDirection: "decrease",
          occurredAt: new Date("2026-01-12T04:00:00.000Z"),
          amountCents: BigInt(650_00),
          counterpartyName: "某水务局",
          basisType: "written",
          companyEntityId: gcCompanyId,
          affiliateAssignmentId: anchor.id,
          affiliateBusinessPartyVersionId: gcCompanyVersionId,
          affiliateNameSnapshot: "自营总包公司",
          evidenceReference: "BANK-REF-002",
          fundOpeningTreatment: "post_opening_add",
          fundAnchorAsOfDate: "2026-01-01",
          fundAccountId: accountId,
          fundRegistrationId: revRegId,
          idempotencyKey: `uff-rev-${randomUUID()}`,
          requestFingerprint: sha256Hex(`rev-${randomUUID()}`),
          recordedByUserId: financeDirectorUserId,
          recordedByRoleKey: "finance_director",
          status: "confirmed",
          confirmedByUserId: financeDirectorUserId,
          confirmedAt: new Date("2026-01-12T05:00:00.000Z"),
          confirmationActionId: randomUUID(),
          confirmationSignatureVersionId: sampleSignatureVersionId,
          confirmationSignatureFileId: sampleSignatureFileId,
          confirmationSignatureSha256: sampleSignatureSha256
        }
      });
      await tx.$executeRawUnsafe("SET CONSTRAINTS ALL IMMEDIATE");
    });

    const latestReg = await prisma.$queryRaw<Array<{ version: number; kind: string; balanceYuan: string }>>`
      SELECT "version", "kind", "balanceYuan"::text AS "balanceYuan"
      FROM public."FundAccountBalanceRegistration"
      WHERE "accountId" = ${accountId}
      ORDER BY "version" DESC
      LIMIT 1
    `;
    expect(latestReg[0]).toEqual({
      version: 4,
      kind: "owner_direct_reversal",
      balanceYuan: "1000.0000"
    });
  });

  it("enforces self-operated owner settlement DB protocol, subjectKind parity, and same-bucket negative cumulative check", async () => {
    const selfProject = await prisma.project.create({
      data: {
        id: randomUUID(),
        code: `M404-OS-${randomUUID().slice(0, 6)}`,
        name: "自营业主结算项目",
        contractingMode: "self_operated",
        generalContractorCompanyEntityId: gcCompanyId,
        generalContractorCompanyEntityVersionId: gcCompanyVersionId
      }
    });
    const anchor = await prisma.projectAffiliateAssignment.create({
      data: {
        id: randomUUID(),
        projectId: selfProject.id,
        assignmentKind: "self_operated_anchor",
        projectContractingMode: "self_operated",
        sourceCompanyEntityId: gcCompanyId,
        sourceCompanyEntityVersionId: gcCompanyVersionId,
        businessPartyId: gcCompanyId,
        businessPartyVersionId: gcCompanyVersionId,
        affiliateNameSnapshot: "自营总包公司",
        effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
        changeReason: "绑定自营",
        assignedByUserId: contractStaffUserId
      }
    });
    await prisma.projectParticipatingCompany.create({
      data: {
        id: randomUUID(),
        projectId: selfProject.id,
        companyEntityId: gcCompanyId,
        companyEntityVersionId: gcCompanyVersionId,
        companyNameSnapshot: "自营总包公司",
        effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
        changeReason: "自动加入",
        addedByUserId: contractStaffUserId
      }
    });
    await prisma.project.update({
      where: { id: selfProject.id },
      data: { operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00.000Z") }
    });

    const insertOwnerSettlement = async (
      amountYuanStr: string,
      opts?: {
        creditorKind?: string;
        creditorId?: string;
        impactSubjectKind?: string;
      }
    ) => {
      const numericAmount = Number(amountYuanStr);
      const isNegative = numericAmount < 0;
      const absStr = Math.abs(numericAmount).toFixed(4);
      const entryId = randomUUID();
      const factId = randomUUID();
      const settledAt = new Date("2026-01-15T00:00:00.000Z");
      const recordedAt = new Date("2026-01-15T01:00:00.000Z");
      const creditorKind = opts?.creditorKind ?? "participating_company";
      const creditorId = opts?.creditorId ?? gcCompanyId;
      const impactSubjectKind = opts?.impactSubjectKind ?? creditorKind;
      const numericFacts = {
        protocolVersion: 2,
        amountState: "known",
        amountYuan: absStr
      };

      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.operating_ledger_actor', ${contractStaffUserId}, true)`;
        await tx.$executeRaw`
          INSERT INTO public."OperatingLedgerWriteContext" ("backendPid", "transactionId", "actorUserId")
          VALUES (pg_backend_pid(), txid_current(), ${contractStaffUserId})
          ON CONFLICT ("backendPid", "transactionId") DO UPDATE SET "actorUserId" = EXCLUDED."actorUserId"
        `;
        await tx.$executeRaw`
          INSERT INTO public."ProjectOwnerSettlementEntry" (
            "id", "projectId", "ownerName", "ownerSubjectId", "settledAt", "amountYuan",
            "affiliateAssignmentId", "affiliateBusinessPartyVersionId", "voucherFileId",
            "voucherSha256", "recordedByUserId", "recordedAt", "idempotencyKey"
          ) VALUES (
            ${entryId}, ${selfProject.id}, '某水务局', 'owner:某水务局', ${settledAt}, ${amountYuanStr}::numeric(24,4),
            ${anchor.id}, ${gcCompanyVersionId}, ${sampleFileId},
            ${sampleFileSha256}, ${contractStaffUserId}, ${recordedAt}, ${`ose-${entryId}`}
          )
        `;
        await tx.$executeRaw`
          INSERT INTO public."OperatingFact" (
            "id", "projectId", "sourceType", "sourceBusinessId", "sourceVersion", "sourceBusinessCode",
            "occurredAt", "confirmedAt", "affiliateAssignmentId", "affiliateBusinessPartyVersionId",
            "affiliateNameSnapshot", "operatingLedgerEffectiveDateSnapshot", "isBeforeOperatingLedgerEffectiveDate",
            "factKind", "operatingLevel", "evidenceLevel", "amountCents", "numericProtocolVersion",
            "amountYuan", "currencyCode", "direction", "debtorSubjectKind", "debtorSubjectId",
            "creditorSubjectKind", "creditorSubjectId", "subjectSnapshot", "sourceSnapshot", "basisSnapshot",
            "entryKind", "idempotencyKey", "recordedByUserId", "confirmedByUserId", "status"
          ) VALUES (
            ${factId}, ${selfProject.id}, 'project_owner_settlement_entry', ${entryId}, 1, ${`OSE-${entryId.slice(0, 6)}`},
            ${settledAt}, ${recordedAt}, ${anchor.id}, ${gcCompanyVersionId},
            '自营总包公司', '2026-01-01'::date, false,
            'owner_settlement', 'project', 'A', NULL, 2,
            ${absStr}::numeric(24,4), 'CNY', ${isNegative ? "outflow" : "inflow"}, 'owner', 'owner:某水务局',
            ${creditorKind}, ${creditorId},
            ${JSON.stringify({
              debtor: { kind: "owner", id: "owner:某水务局" },
              creditor: { kind: creditorKind, id: creditorId }
            })}::jsonb,
            ${JSON.stringify({ numericFacts })}::jsonb,
            ${JSON.stringify({ voucherFileId: sampleFileId, voucherSha256: sampleFileSha256 })}::jsonb,
            'original', ${`ose-fact-${entryId}`}, ${contractStaffUserId}, ${contractStaffUserId}, 'confirmed'
          )
        `;
        const impactDir = isNegative ? "decrease" : "increase";
        const receivableKind = isNegative ? "receivable_decrease" : "receivable_increase";
        await tx.$executeRaw`
          INSERT INTO public."OperatingImpactEntry" (
            "id", "factId", "projectId", "sourceType", "sourceBusinessId", "sourceImpactKey",
            "idempotencyKey", "impactKind", "amountCents", "numericProtocolVersion", "amountYuan",
            "direction", "subjectRole", "subjectKind", "subjectId", "impactSnapshot"
          ) VALUES (
            ${randomUUID()}, ${factId}, ${selfProject.id}, 'project_owner_settlement_entry', ${entryId}, 'confirmed_income',
            ${`ose-imp-inc-${entryId}`}, 'confirmed_income', NULL, 2, ${absStr}::numeric(24,4),
            ${impactDir}, 'creditor', ${impactSubjectKind}, ${creditorId},
            ${JSON.stringify({ numericFacts })}::jsonb
          ), (
            ${randomUUID()}, ${factId}, ${selfProject.id}, 'project_owner_settlement_entry', ${entryId}, ${receivableKind},
            ${`ose-imp-rec-${entryId}`}, ${receivableKind}, NULL, 2, ${absStr}::numeric(24,4),
            ${impactDir}, 'creditor', ${impactSubjectKind}, ${creditorId},
            ${JSON.stringify({ numericFacts })}::jsonb
          )
        `;
      });
    };

    // 1. Positive settlement (+1000.0000) under participating_company + gcCompanyId succeeds
    await insertOwnerSettlement("1000.0000");

    // 2. Rejects construction_enterprise creditor on self_operated project
    await expect(
      insertOwnerSettlement("100.0000", {
        creditorKind: "construction_enterprise",
        creditorId: gcCompanyVersionId
      })
    ).rejects.toThrow(/自营总包项目禁止写入施工企业|业主结算金额、主体或凭证与登记来源不一致/u);

    // 3. Rejects wrong participating_company creditorId (otherCompanyId instead of gcCompanyId)
    await expect(
      insertOwnerSettlement("100.0000", {
        creditorKind: "participating_company",
        creditorId: otherCompanyId
      })
    ).rejects.toThrow(/业主结算金额、主体或凭证与登记来源不一致/u);

    // 4. Rejects mismatched subjectKind between OperatingImpactEntry and OperatingFact (requireOperatingImpactMoneyProtocol fix!)
    await expect(
      insertOwnerSettlement("100.0000", {
        creditorKind: "participating_company",
        creditorId: gcCompanyId,
        impactSubjectKind: "construction_enterprise"
      })
    ).rejects.toThrow(/自营总包项目禁止写入施工企业|经营影响必须与原事实使用同一来源及金额协议/u);

    // 5. Negative settlement within cumulative (-400.0000) succeeds (cumulative becomes 600.0000)
    await insertOwnerSettlement("-400.0000");

    // 6. Negative settlement exceeding remaining cumulative (-700.0000) MUST fail
    await expect(insertOwnerSettlement("-700.0000")).rejects.toThrow(/业主累计结算不能低于零/u);
  });
});
