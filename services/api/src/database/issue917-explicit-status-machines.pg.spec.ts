import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { PrismaClient } from "@prisma/client";
import { AuditService } from "../audit/audit.service";
import { PublicCashHandoverService } from "../fund-account/public-cash-handover.service";
import type { PrismaService } from "./prisma.service";

const ownerUrl = process.env.ISSUE917_PG16_OWNER_DATABASE_URL?.trim();
const runtimeUrl = process.env.ISSUE917_PG16_RUNTIME_DATABASE_URL?.trim();
const task407Url = process.env.ISSUE917_PG16_TASK407_DATABASE_URL?.trim();
const pre423Url = process.env.ISSUE917_PG16_PRE423_DATABASE_URL?.trim();

const pg = ownerUrl && runtimeUrl && task407Url && pre423Url ? test : test.skip;

const TERMINAL_MIGRATION = "20261225020000_explicit_status_machines_for_auditlog_backed_models";
const TERMINAL_CHECKSUM = "e18c65de27acef25bb11bb0ffd7e767b01ee7014ce746f12d2cfb927ab189ccd";
const CANDIDATE423 = "866eb5b2e9848cacf55b5ae3e34d682d7d84b96d2777287f7f00f3d3acb98750";
const MIGRATIONS_ROOT = path.resolve(__dirname, "../../prisma/migrations");
const STAGED_TAIL_PATH = path.resolve(__dirname, "../../prisma/local-staged-tail-qualification.cjs");
const GATE_353_PATH = path.resolve(__dirname, "../../prisma/dynamic-gate-353.cjs");
const MIGRATION_423_SQL = path.resolve(
  MIGRATIONS_ROOT,
  "20261225020000_explicit_status_machines_for_auditlog_backed_models/migration.sql"
);
const PRISMA_CLI = require.resolve("prisma/build/index.js");

function assertLocalDisposableUrl(raw: string) {
  const url = new URL(raw);
  expect(url.hostname).toBe("127.0.0.1");
  expect(url.pathname).toMatch(/^\/jiangkong_(?:payment_execution_concurrency|issue917)[a-z0-9_]*$/u);
  expect(process.env.NODE_ENV).toBe("test");
}

function sha256(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

function applyMigration423Sql(databaseUrl: string) {
  execFileSync(
    process.execPath,
    [PRISMA_CLI, "db", "execute", "--file", MIGRATION_423_SQL, "--url", databaseUrl],
    {
      cwd: path.resolve(__dirname, "../.."),
      env: { ...process.env, CHECKPOINT_DISABLE: "1" },
      stdio: "pipe",
      timeout: 120_000
    }
  );
}

async function createActor(
  db: PrismaClient,
  name: string,
  phone: string,
  positionKeys: string[]
): Promise<string> {
  const user = await db.user.create({
    data: {
      id: randomUUID(),
      name,
      phone,
      passwordHash: "synthetic-hash",
      isActive: true,
      mustChangePassword: false
    }
  });
  for (const key of positionKeys) {
    const pos = await db.position.upsert({
      where: { key },
      create: { id: randomUUID(), key, name: key },
      update: {}
    });
    await db.userPosition.create({
      data: { id: randomUUID(), userId: user.id, positionId: pos.id, projectId: null }
    });
  }
  return user.id;
}

async function seedProjectWithClosePrerequisites(
  db: PrismaClient,
  code: string,
  actorId: string
): Promise<{
  projectId: string;
  prereqIds: string[];
  fingerprint: string;
}> {
  const now = new Date("2026-12-20T08:00:00.000Z");
  const project = await db.project.create({
    data: {
      id: randomUUID(),
      name: `测试结项项目-${code}`,
      code
    }
  });
  await db.projectCloseAggregate.create({
    data: { projectId: project.id, revision: 1 }
  });
  const fingerprint = sha256(`proj-close-${project.id}`);

  const stageIds: string[] = [];
  const createStage = async (stageKey: string, prereqs: string[]) => {
    const id = randomUUID();
    await db.$executeRaw`
      INSERT INTO public."ProjectCloseStageVersion" (
        "id", "projectId", "stageKey", "revision", "status", "previousVersionId",
        "prerequisiteStageVersionIds", "projectionReadAt", "projectionCutoffAt",
        "projectionFingerprint", "amountSnapshot", "stateSnapshot", "basisSnapshot",
        "confirmedByUserId", "confirmedAt", "idempotencyKey", "payloadFingerprint", "createdAt"
      ) VALUES (
        ${id}, ${project.id}, ${stageKey}, 1, 'completed', NULL,
        ${JSON.stringify(prereqs)}::jsonb, ${now}, ${now},
        ${fingerprint}, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb,
        ${actorId}, ${now}, ${randomUUID()}, ${sha256(id)}, ${now}
      )
    `;
    stageIds.push(id);
    return id;
  };

  await db.$transaction(async (tx) => {
    const s1 = await createStageInTx(tx, project.id, "construction_completed", [], fingerprint, actorId, now);
    const s2 = await createStageInTx(tx, project.id, "owner_settlement_completed", [s1], fingerprint, actorId, now);
    const s3 = await createStageInTx(tx, project.id, "downstream_cost_confirmed", [s1, s2], fingerprint, actorId, now);
    const a1 = randomUUID();
    const a2 = randomUUID();
    for (const [aid, specialty] of [
      [a1, "contract"],
      [a2, "finance"]
    ] as const) {
      await tx.$executeRaw`
        INSERT INTO public."ProjectCloseProfessionalAttestation" (
          "id", "projectId", "specialty", "revision", "projectionReadAt", "projectionCutoffAt",
          "projectionFingerprint", "basisSnapshot", "attestedByUserId", "attestedAt",
          "idempotencyKey", "payloadFingerprint", "createdAt"
        ) VALUES (
          ${aid}, ${project.id}, ${specialty}, 1, ${now}, ${now},
          ${fingerprint}, '{}'::jsonb, ${actorId}, ${now},
          ${randomUUID()}, ${sha256(aid)}, ${now}
        )
      `;
      await tx.$executeRaw`
        INSERT INTO public."ProjectCloseStageAttestationLink" ("stageVersionId", "attestationId", "specialty")
        VALUES (${s3}, ${aid}, ${specialty})
      `;
    }
    const s4 = await createStageInTx(
      tx,
      project.id,
      "tax_and_enterprise_clearing_completed",
      [s1, s2, s3],
      fingerprint,
      actorId,
      now
    );
    stageIds.push(s1, s2, s3, s4);
  });

  // Avoid unused local helper warning
  void createStage;

  return { projectId: project.id, prereqIds: stageIds, fingerprint };
}

async function createStageInTx(
  tx: Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0],
  projectId: string,
  stageKey: string,
  prereqs: string[],
  fingerprint: string,
  actorId: string,
  now: Date
): Promise<string> {
  const id = randomUUID();
  await tx.$executeRaw`
    INSERT INTO public."ProjectCloseStageVersion" (
      "id", "projectId", "stageKey", "revision", "status", "previousVersionId",
      "prerequisiteStageVersionIds", "projectionReadAt", "projectionCutoffAt",
      "projectionFingerprint", "amountSnapshot", "stateSnapshot", "basisSnapshot",
      "confirmedByUserId", "confirmedAt", "idempotencyKey", "payloadFingerprint", "createdAt"
    ) VALUES (
      ${id}, ${projectId}, ${stageKey}, 1, 'completed', NULL,
      ${JSON.stringify(prereqs)}::jsonb, ${now}, ${now},
      ${fingerprint}, '{}'::jsonb, '{}'::jsonb, '{}'::jsonb,
      ${actorId}, ${now}, ${randomUUID()}, ${sha256(id)}, ${now}
    )
  `;
  return id;
}

describe("#917 Migration #423 静态契约：显式收回 DELETE/TRUNCATE 且哈希与动态门同步", () => {
  it("revokes UPDATE, DELETE, TRUNCATE from jiangkong_runtime on both append-only tables and syncs CANDIDATE423", () => {
    const sql = fs.readFileSync(MIGRATION_423_SQL, "utf8");
    expect(sql).toContain(
      'REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public."PublicCashHandover" FROM jiangkong_runtime;'
    );
    expect(sql).toContain(
      'REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public."ProjectCloseDecisionSubmission" FROM jiangkong_runtime;'
    );

    const migDirs = fs
      .readdirSync(MIGRATIONS_ROOT, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort((a, b) => a.localeCompare(b, "en"));
    expect(migDirs.length).toBeGreaterThanOrEqual(423);
    const ledger423 = migDirs.slice(0, 423).map((name) => ({
      name,
      sha256: createHash("sha256")
        .update(fs.readFileSync(path.join(MIGRATIONS_ROOT, name, "migration.sql")))
        .digest("hex"),
      finished: true,
      rolledBack: false
    }));
    const last = ledger423[ledger423.length - 1]!;
    expect(last.name).toBe(TERMINAL_MIGRATION);
    expect(last.sha256).toBe(TERMINAL_CHECKSUM);
    expect(sha256(JSON.stringify(ledger423))).toBe(CANDIDATE423);

    const stagedTail = fs.readFileSync(STAGED_TAIL_PATH, "utf8");
    expect(stagedTail).toContain(`CANDIDATE423='${CANDIDATE423}'`);

    const requireFromHere = createRequire(__filename);
    const gate353 = requireFromHere(GATE_353_PATH) as {
      matchesBaseline423: (baseline: unknown) => boolean;
    };
    expect(
      gate353.matchesBaseline423({
        expectedDirectoryCount: 423,
        terminalMigration: TERMINAL_MIGRATION,
        terminalMigrationChecksum: TERMINAL_CHECKSUM
      })
    ).toBe(true);
  });
});

describe("#917 真实 PostgreSQL 16 显式状态机迁移、DB 级防线与受限角色集成验证", () => {
  let ownerDb: PrismaClient | undefined;
  let runtimeDb: PrismaClient | undefined;
  let task407Db: PrismaClient | undefined;
  let pre423Db: PrismaClient | undefined;

  beforeAll(async () => {
    if (!ownerUrl || !runtimeUrl || !task407Url || !pre423Url) return;
    assertLocalDisposableUrl(ownerUrl);
    assertLocalDisposableUrl(runtimeUrl);
    assertLocalDisposableUrl(task407Url);
    assertLocalDisposableUrl(pre423Url);
    ownerDb = new PrismaClient({ datasources: { db: { url: ownerUrl } } });
    runtimeDb = new PrismaClient({ datasources: { db: { url: runtimeUrl } } });
    task407Db = new PrismaClient({ datasources: { db: { url: task407Url } } });
    pre423Db = new PrismaClient({ datasources: { db: { url: pre423Url } } });
    await Promise.all([
      ownerDb.$connect(),
      runtimeDb.$connect(),
      task407Db.$connect(),
      pre423Db.$connect()
    ]);
  });

  afterAll(async () => {
    await Promise.all([
      ownerDb?.$disconnect(),
      runtimeDb?.$disconnect(),
      task407Db?.$disconnect(),
      pre423Db?.$disconnect()
    ]);
  });

  pg(
    "423 迁移台账与 CANDIDATE423 哈希核验 + 预置历史 AuditLog 幂等回填（全 4 表）与双次重跑幂等",
    async () => {
      // 1. 验证 423 迁移目录台账与 CANDIDATE423 精确匹配，且 PG16 实例版本为 16
      const [pgVer] = await ownerDb!.$queryRaw<Array<{ version_num: number }>>`
        SELECT current_setting('server_version_num')::int AS version_num
      `;
      expect(Math.floor(pgVer!.version_num / 10000)).toBe(16);

      const migDirs = fs
        .readdirSync(MIGRATIONS_ROOT, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort((a, b) => a.localeCompare(b, "en"));
      expect(migDirs.length).toBeGreaterThanOrEqual(423);
      const ledgerRows = migDirs.slice(0, 423).map((name) => ({
        name,
        sha256: createHash("sha256")
          .update(fs.readFileSync(path.join(MIGRATIONS_ROOT, name, "migration.sql")))
          .digest("hex"),
        finished: true,
        rolledBack: false
      }));
      const last = ledgerRows[ledgerRows.length - 1]!;
      expect(last.name).toBe(TERMINAL_MIGRATION);
      expect(last.sha256).toBe(TERMINAL_CHECKSUM);
      expect(sha256(JSON.stringify(ledgerRows))).toBe(CANDIDATE423);

      // 验证 FundMovement 两个临时禁用过的触发器均为启用态 tgenabled = 'O'
      const triggers = await ownerDb!.$queryRaw<Array<{ tgname: string; tgenabled: string }>>`
        SELECT tgname, tgenabled::text
        FROM pg_catalog.pg_trigger
        WHERE tgrelid = 'public."FundMovement"'::regclass
          AND NOT tgisinternal
          AND tgname IN ('FundMovement_require_write_context', 'FundMovement_insert_forces_draft')
        ORDER BY tgname ASC
      `;
      expect(triggers).toEqual([
        { tgname: "FundMovement_insert_forces_draft", tgenabled: "O" },
        { tgname: "FundMovement_require_write_context", tgenabled: "O" }
      ]);

      // 2. 在停留在 #422 的 pre423Db 预置 4 张表的历史数据与 AuditLog
      const now = new Date("2026-12-20T10:00:00.000Z");
      const actorFinance = await createActor(pre423Db!, "历史财务", "13900917001", ["finance_director"]);
      const actorCashA = await createActor(pre423Db!, "历史出纳甲", "13900917002", ["comprehensive_director"]);
      const actorCashB = await createActor(pre423Db!, "历史出纳乙", "13900917003", ["comprehensive_director"]);
      const actorChair = await createActor(pre423Db!, "历史董事长", "13900917004", ["chairman"]);

      const companyId = randomUUID();
      await pre423Db!.$executeRaw`
        INSERT INTO public."CompanyEntity" ("id", "name", "unifiedSocialCreditCode", "dataStatus", "currentVersionNo", "createdAt", "updatedAt")
        VALUES (${companyId}, '历史回填公司', '91350100MA91700001', 'complete', 1, ${now}, ${now})
      `;
      const project = await seedProjectWithClosePrerequisites(pre423Db!, `PRE423-${randomUUID()}`, actorFinance);

      // 2a. FundMovement: fmAbandoned (draft rev=3 + withdraw + abandon) & fmWithdrawn (draft rev=2 + withdraw)
      const fmAbandonedId = randomUUID();
      const fmWithdrawnId = randomUUID();
      await pre423Db!.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.fund_movement_actor', ${actorFinance}, true)`;
        await tx.$executeRaw`
          INSERT INTO public."OperatingLedgerWriteContext" ("backendPid", "transactionId", "actorUserId")
          VALUES (pg_backend_pid(), txid_current(), ${actorFinance})
          ON CONFLICT ("backendPid", "transactionId") DO UPDATE SET "actorUserId" = EXCLUDED."actorUserId"
        `;
        await tx.$executeRaw`
          INSERT INTO public."FundMovement" (
            "id", "kind", "status", "revision", "sourceProjectId", "beneficiaryProjectId",
            "sourceCompanyEntityId", "beneficiaryCompanyEntityId",
            "paymentAmountCents", "projectFundUsedCents", "companyAdvanceCents",
            "payloadFingerprint", "idempotencyKey", "createdByUserId", "createdAt", "updatedAt"
          ) VALUES
          (${fmAbandonedId}, 'company_advance', 'draft', 3, ${project.projectId}, ${project.projectId},
           ${companyId}, ${companyId}, 10000, 0, 10000, ${sha256(fmAbandonedId)}, ${randomUUID()}, ${actorFinance}, ${now}, ${now}),
          (${fmWithdrawnId}, 'company_advance', 'draft', 2, ${project.projectId}, ${project.projectId},
           ${companyId}, ${companyId}, 20000, 0, 20000, ${sha256(fmWithdrawnId)}, ${randomUUID()}, ${actorFinance}, ${now}, ${now})
        `;
      });

      // 2b. CompanyHistoryExpenseBatch: draft(withdrawn), abandoned(tie-breaker), partially_activated, activated
      const batchDraftId = randomUUID();
      const batchAbandonedId = randomUUID();
      const batchPartialId = randomUUID();
      const batchActivatedId = randomUUID();
      const insertBatch = async (id: string, batchNo: string, activatedAt: Date | null) => {
        await pre423Db!.$executeRaw`
          INSERT INTO public."CompanyHistoryExpenseBatch" (
            "id", "companyEntityId", "batchNo", "importFingerprint", "revision",
            "activatedAt", "createdByUserId", "createdAt"
          ) VALUES (
            ${id}, ${companyId}, ${batchNo}, ${sha256(id)}, 1, ${activatedAt}, ${actorFinance}, ${now}
          )
        `;
      };
      const insertRow = async (batchId: string, rowNo: number, reviewStatus: string) => {
        await pre423Db!.$executeRaw`
          INSERT INTO public."CompanyHistoryExpenseRow" (
            "id", "batchId", "rowNo", "businessRef", "occurredAt", "amountCents",
            "paymentStatus", "costCategoryCode", "valuesSnapshot", "issues",
            "duplicateStatus", "reviewStatus", "revision"
          ) VALUES (
            ${randomUUID()}, ${batchId}, ${rowNo}, ${`REF-${rowNo}`}, DATE '2026-10-01', 5000,
            'unpaid', 'project_daily_expense', '{}'::jsonb, '[]'::jsonb,
            'none', ${reviewStatus}, 1
          )
        `;
      };
      await insertBatch(batchDraftId, "B-DRAFT", null);
      await insertRow(batchDraftId, 1, "pending");
      await insertBatch(batchAbandonedId, "B-ABANDON", null);
      await insertRow(batchAbandonedId, 1, "pending");
      await insertBatch(batchPartialId, "B-PARTIAL", now);
      await insertRow(batchPartialId, 1, "activated");
      await insertRow(batchPartialId, 2, "pending");
      await insertBatch(batchActivatedId, "B-ACTIVATED", now);
      await insertRow(batchActivatedId, 1, "activated");

      // 2c. PublicCashHandover: confirmed(null expectedBalance), awaiting_reconciliation, withdrawn, superseded, pending
      const cashAccountId = randomUUID();
      await pre423Db!.$executeRaw`
        INSERT INTO public."RegisteredFundAccount" (
          "id", "kind", "scopeKey", "writeRevision", "createdAt"
        ) VALUES (
          ${cashAccountId}, 'public_cash', 'public_cash', 1, ${now}
        )
      `;
      await pre423Db!.$executeRaw`
        INSERT INTO public."PublicCashCustody" (
          "accountId", "initialCustodianId", "currentCustodianId", "initialRevision",
          "initialIdempotencyKey", "assignedAt"
        ) VALUES (
          ${cashAccountId}, ${actorCashA}, ${actorCashA}, 1, ${randomUUID()}, ${now}
        )
      `;

      // Handover 1 (rev 1): expectedBalanceYuan IS NULL + amountReceivedYuan = deliveredYuan -> must backfill to 'confirmed'!
      const hoConfirmedNullId = randomUUID();
      await pre423Db!.$executeRaw`
        INSERT INTO public."PublicCashHandover" (
          "id", "accountId", "fromCustodianId", "toCustodianId", "startedByUserId",
          "startedRevision", "deliveredYuan", "expectedBalanceYuan", "evidenceReference",
          "idempotencyKey", "payloadFingerprint", "createdAt"
        ) VALUES (
          ${hoConfirmedNullId}, ${cashAccountId}, ${actorCashA}, ${actorCashB}, ${actorCashA},
          1, 100.0000, NULL, '交接凭据-1', ${randomUUID()}, ${sha256(hoConfirmedNullId)}, ${now}
        )
      `;
      await pre423Db!.$transaction(async (tx) => {
        await tx.$executeRaw`
          INSERT INTO public."PublicCashHandoverReceipt" (
            "handoverId", "confirmedByUserId", "amountReceivedYuan", "discrepancyYuan",
            "idempotencyKey", "payloadFingerprint", "createdAt"
          ) VALUES (
            ${hoConfirmedNullId}, ${actorCashB}, 100.0000, NULL,
            ${randomUUID()}, ${sha256(`rcpt-${hoConfirmedNullId}`)}, ${now}
          )
        `;
        await tx.$executeRaw`UPDATE public."RegisteredFundAccount" SET "writeRevision" = 2 WHERE "id" = ${cashAccountId}`;
        await tx.$executeRaw`UPDATE public."PublicCashCustody" SET "currentCustodianId" = ${actorCashB} WHERE "accountId" = ${cashAccountId}`;
      });

      // Handover 2 (rev 2): withdrawn via AuditLog
      const hoWithdrawnId = randomUUID();
      await pre423Db!.$executeRaw`
        INSERT INTO public."PublicCashHandover" (
          "id", "accountId", "fromCustodianId", "toCustodianId", "startedByUserId",
          "startedRevision", "deliveredYuan", "expectedBalanceYuan", "evidenceReference",
          "idempotencyKey", "payloadFingerprint", "createdAt"
        ) VALUES (
          ${hoWithdrawnId}, ${cashAccountId}, ${actorCashB}, ${actorCashA}, ${actorCashB},
          2, 80.0000, 80.0000, '交接凭据-2', ${randomUUID()}, ${sha256(hoWithdrawnId)}, ${now}
        )
      `;
      await pre423Db!.$executeRaw`UPDATE public."RegisteredFundAccount" SET "writeRevision" = 3 WHERE "id" = ${cashAccountId}`;

      // Handover 3 (rev 3): superseded (no receipt, no withdraw audit, writeRevision moves to 4)
      const hoSupersededId = randomUUID();
      await pre423Db!.$executeRaw`
        INSERT INTO public."PublicCashHandover" (
          "id", "accountId", "fromCustodianId", "toCustodianId", "startedByUserId",
          "startedRevision", "deliveredYuan", "expectedBalanceYuan", "evidenceReference",
          "idempotencyKey", "payloadFingerprint", "createdAt"
        ) VALUES (
          ${hoSupersededId}, ${cashAccountId}, ${actorCashB}, ${actorCashA}, ${actorCashB},
          3, 70.0000, 70.0000, '交接凭据-3', ${randomUUID()}, ${sha256(hoSupersededId)}, ${now}
        )
      `;
      await pre423Db!.$executeRaw`UPDATE public."RegisteredFundAccount" SET "writeRevision" = 4 WHERE "id" = ${cashAccountId}`;

      // Handover 4 (rev 4): pending (matches current revision 4 & custodian actorCashB)
      const hoPendingId = randomUUID();
      await pre423Db!.$executeRaw`
        INSERT INTO public."PublicCashHandover" (
          "id", "accountId", "fromCustodianId", "toCustodianId", "startedByUserId",
          "startedRevision", "deliveredYuan", "expectedBalanceYuan", "evidenceReference",
          "idempotencyKey", "payloadFingerprint", "createdAt"
        ) VALUES (
          ${hoPendingId}, ${cashAccountId}, ${actorCashB}, ${actorCashA}, ${actorCashB},
          4, 60.0000, 60.0000, '交接凭据-4', ${randomUUID()}, ${sha256(hoPendingId)}, ${now}
        )
      `;

      // 2d. ProjectCloseDecisionSubmission: rev 1 withdrawn via AuditLog, rev 2 confirmed via ProjectCloseProfitConfirmation
      const subWithdrawnId = randomUUID();
      const subConfirmedId = randomUUID();
      await pre423Db!.$executeRaw`
        INSERT INTO public."ProjectCloseDecisionSubmission" (
          "id", "projectId", "decisionKind", "revision", "previousSubmissionId",
          "prerequisiteStageVersionIds", "projectionReadAt", "projectionCutoffAt",
          "projectionFingerprint", "amountSnapshot", "stateSnapshot", "participantsSnapshot",
          "proposalSnapshot", "basisSnapshot", "preparedByUserId", "preparedAt",
          "submittedByUserId", "submittedAt", "idempotencyKey", "payloadFingerprint", "createdAt"
        ) VALUES (
          ${subWithdrawnId}, ${project.projectId}, 'final_profit', 1, NULL,
          ${JSON.stringify(project.prereqIds)}::jsonb, ${now}, ${now},
          ${project.fingerprint}, '{}'::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, '{}'::jsonb,
          ${actorFinance}, ${now}, ${actorFinance}, ${now}, ${randomUUID()}, ${sha256(subWithdrawnId)}, ${now}
        )
      `;
      await pre423Db!.$executeRaw`
        INSERT INTO public."ProjectCloseDecisionSubmission" (
          "id", "projectId", "decisionKind", "revision", "previousSubmissionId",
          "prerequisiteStageVersionIds", "projectionReadAt", "projectionCutoffAt",
          "projectionFingerprint", "amountSnapshot", "stateSnapshot", "participantsSnapshot",
          "proposalSnapshot", "basisSnapshot", "preparedByUserId", "preparedAt",
          "submittedByUserId", "submittedAt", "idempotencyKey", "payloadFingerprint", "createdAt"
        ) VALUES (
          ${subConfirmedId}, ${project.projectId}, 'final_profit', 2, ${subWithdrawnId},
          ${JSON.stringify(project.prereqIds)}::jsonb, ${now}, ${now},
          ${project.fingerprint}, '{}'::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, '{}'::jsonb,
          ${actorFinance}, ${now}, ${actorFinance}, ${now}, ${randomUUID()}, ${sha256(subConfirmedId)}, ${now}
        )
      `;
      await pre423Db!.$transaction(async (tx) => {
        const stage5 = await createStageInTx(
          tx,
          project.projectId,
          "final_profit_confirmed",
          project.prereqIds,
          project.fingerprint,
          actorChair,
          now
        );
        const confId = randomUUID();
        await tx.$executeRaw`
          INSERT INTO public."ProjectCloseProfitConfirmation" (
            "id", "projectId", "stageVersionId", "submissionId", "revision",
            "finalProfitCents", "projectionReadAt", "projectionCutoffAt",
            "projectionFingerprint", "formulaVersion", "amountSnapshot", "sourceSnapshot",
            "basisSnapshot", "confirmedByUserId", "confirmedAt", "idempotencyKey",
            "payloadFingerprint", "createdAt"
          ) VALUES (
            ${confId}, ${project.projectId}, ${stage5}, ${subConfirmedId}, 1,
            50000, ${now}, ${now}, ${project.fingerprint}, 'v1',
            '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, ${actorChair}, ${now},
            ${randomUUID()}, ${sha256(confId)}, ${now}
          )
        `;
      });

      // Seed AuditLog rows driving backfill across all 4 tables
      const insertAudit = async (
        businessType: string,
        businessId: string,
        action: string,
        actorUserId: string,
        metadata: Record<string, unknown>,
        createdAt: Date
      ) => {
        await pre423Db!.$executeRaw`
          INSERT INTO public."AuditLog" (
            "id", "actorUserId", "action", "businessType", "businessId", "metadata", "createdAt"
          ) VALUES (
            ${randomUUID()}, ${actorUserId}, ${action}, ${businessType}, ${businessId},
            ${JSON.stringify(metadata)}::jsonb, ${createdAt}
          )
        `;
      };
      await insertAudit("fund_movement", fmAbandonedId, "fund_movement.withdraw", actorFinance, { reason: "先撤回修改" }, new Date("2026-12-20T10:01:00.000Z"));
      await insertAudit("fund_movement", fmAbandonedId, "fund_movement.abandon", actorFinance, { reason: "作废草稿" }, new Date("2026-12-20T10:02:00.000Z"));
      await insertAudit("fund_movement", fmWithdrawnId, "fund_movement.withdraw", actorFinance, { reason: "金额重算" }, new Date("2026-12-20T10:03:00.000Z"));

      await insertAudit("company_history_expense_batch", batchDraftId, "company_history_expense.withdraw", actorFinance, { previousRevision: 1, reason: "补原始单据" }, new Date("2026-12-20T10:04:00.000Z"));
      // Same timestamp tie-breaker: abandon (priority 3) beats withdraw (priority 1)
      await insertAudit("company_history_expense_batch", batchAbandonedId, "company_history_expense.withdraw", actorFinance, { previousRevision: 1, reason: "撤回" }, new Date("2026-12-20T10:05:00.000Z"));
      await insertAudit("company_history_expense_batch", batchAbandonedId, "company_history_expense.abandon", actorFinance, { previousRevision: 1, reason: "重复导入放弃" }, new Date("2026-12-20T10:05:00.000Z"));

      await insertAudit("public_cash_handover", hoWithdrawnId, "fund_account.cash_handover.withdraw", actorCashB, { reason: "交接金额录错" }, new Date("2026-12-20T10:06:00.000Z"));
      await insertAudit("project_close_decision_submission", subWithdrawnId, "project_close.submission.withdraw", actorFinance, { reason: "待补发票撤回" }, new Date("2026-12-20T10:07:00.000Z"));

      const auditSnapshotBefore = await pre423Db!.$queryRaw<
        Array<{ id: string; action: string; businessType: string; businessId: string | null }>
      >`SELECT "id", "action", "businessType", "businessId" FROM public."AuditLog" ORDER BY "id" ASC`;
      expect(auditSnapshotBefore).toHaveLength(8);

      // 2e. 模拟生产库 pg_default_acl（arwd）：在 #423 执行前授予 jiangkong_runtime 默认建表 arwd
      //     以及 PublicCashHandover / ProjectCloseDecisionSubmission 的 SELECT/INSERT/UPDATE/DELETE/TRUNCATE，
      //     验证 #423 能干净收回 DELETE/TRUNCATE 且自检断言全部通过。
      await pre423Db!.$executeRawUnsafe(
        `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO jiangkong_runtime`
      );
      await pre423Db!.$executeRawUnsafe(
        `GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public."PublicCashHandover", public."ProjectCloseDecisionSubmission" TO jiangkong_runtime`
      );
      const [preAcl] = await pre423Db!.$queryRaw<
        Array<{ ho_del: boolean; ho_trunc: boolean; sub_del: boolean; sub_trunc: boolean }>
      >`
        SELECT
          has_table_privilege('jiangkong_runtime', 'public."PublicCashHandover"', 'DELETE') AS ho_del,
          has_table_privilege('jiangkong_runtime', 'public."PublicCashHandover"', 'TRUNCATE') AS ho_trunc,
          has_table_privilege('jiangkong_runtime', 'public."ProjectCloseDecisionSubmission"', 'DELETE') AS sub_del,
          has_table_privilege('jiangkong_runtime', 'public."ProjectCloseDecisionSubmission"', 'TRUNCATE') AS sub_trunc
      `;
      expect(preAcl).toEqual({
        ho_del: true,
        ho_trunc: true,
        sub_del: true,
        sub_trunc: true
      });

      // 3. 第 1 次执行 Migration #423 SQL
      applyMigration423Sql(pre423Url!);

      const [postAcl] = await pre423Db!.$queryRaw<
        Array<{
          ho_sel: boolean;
          ho_ins: boolean;
          ho_status_upd: boolean;
          ho_delivered_upd: boolean;
          ho_del: boolean;
          ho_trunc: boolean;
          sub_sel: boolean;
          sub_ins: boolean;
          sub_status_upd: boolean;
          sub_amount_upd: boolean;
          sub_del: boolean;
          sub_trunc: boolean;
        }>
      >`
        SELECT
          has_table_privilege('jiangkong_runtime', 'public."PublicCashHandover"', 'SELECT') AS ho_sel,
          has_table_privilege('jiangkong_runtime', 'public."PublicCashHandover"', 'INSERT') AS ho_ins,
          has_column_privilege('jiangkong_runtime', 'public."PublicCashHandover"', 'status', 'UPDATE') AS ho_status_upd,
          has_column_privilege('jiangkong_runtime', 'public."PublicCashHandover"', 'deliveredYuan', 'UPDATE') AS ho_delivered_upd,
          has_table_privilege('jiangkong_runtime', 'public."PublicCashHandover"', 'DELETE') AS ho_del,
          has_table_privilege('jiangkong_runtime', 'public."PublicCashHandover"', 'TRUNCATE') AS ho_trunc,
          has_table_privilege('jiangkong_runtime', 'public."ProjectCloseDecisionSubmission"', 'SELECT') AS sub_sel,
          has_table_privilege('jiangkong_runtime', 'public."ProjectCloseDecisionSubmission"', 'INSERT') AS sub_ins,
          has_column_privilege('jiangkong_runtime', 'public."ProjectCloseDecisionSubmission"', 'status', 'UPDATE') AS sub_status_upd,
          has_column_privilege('jiangkong_runtime', 'public."ProjectCloseDecisionSubmission"', 'amountSnapshot', 'UPDATE') AS sub_amount_upd,
          has_table_privilege('jiangkong_runtime', 'public."ProjectCloseDecisionSubmission"', 'DELETE') AS sub_del,
          has_table_privilege('jiangkong_runtime', 'public."ProjectCloseDecisionSubmission"', 'TRUNCATE') AS sub_trunc
      `;
      expect(postAcl).toEqual({
        ho_sel: true,
        ho_ins: true,
        ho_status_upd: true,
        ho_delivered_upd: false,
        ho_del: false,
        ho_trunc: false,
        sub_sel: true,
        sub_ins: true,
        sub_status_upd: true,
        sub_amount_upd: false,
        sub_del: false,
        sub_trunc: false
      });

      const readBackfilledSnapshot = async () => {
        const [fms, batches, handovers, subs, preTriggers, audits] = await Promise.all([
          pre423Db!.$queryRaw<Array<Record<string, unknown>>>`
            SELECT "id", "status", "revision", "lastWithdrawnByUserId", "withdrawReason", "abandonedByUserId", "abandonReason"
            FROM public."FundMovement" WHERE "id" IN (${fmAbandonedId}, ${fmWithdrawnId}) ORDER BY "id"
          `,
          pre423Db!.$queryRaw<Array<Record<string, unknown>>>`
            SELECT "id", "status", "withdrawnByUserId", "withdrawReason", "abandonedByUserId", "abandonReason"
            FROM public."CompanyHistoryExpenseBatch"
            WHERE "id" IN (${batchDraftId}, ${batchAbandonedId}, ${batchPartialId}, ${batchActivatedId})
            ORDER BY "id"
          `,
          pre423Db!.$queryRaw<Array<Record<string, unknown>>>`
            SELECT "id", "status", "withdrawnByUserId", "withdrawReason"
            FROM public."PublicCashHandover"
            WHERE "id" IN (${hoConfirmedNullId}, ${hoWithdrawnId}, ${hoSupersededId}, ${hoPendingId})
            ORDER BY "id"
          `,
          pre423Db!.$queryRaw<Array<Record<string, unknown>>>`
            SELECT "id", "status", "withdrawnByUserId", "withdrawReason"
            FROM public."ProjectCloseDecisionSubmission"
            WHERE "id" IN (${subWithdrawnId}, ${subConfirmedId})
            ORDER BY "id"
          `,
          pre423Db!.$queryRaw<Array<{ tgname: string; tgenabled: string }>>`
            SELECT tgname, tgenabled::text FROM pg_catalog.pg_trigger
            WHERE tgrelid = 'public."FundMovement"'::regclass AND NOT tgisinternal
              AND tgname IN ('FundMovement_require_write_context', 'FundMovement_insert_forces_draft')
            ORDER BY tgname ASC
          `,
          pre423Db!.$queryRaw<
            Array<{ id: string; action: string; businessType: string; businessId: string | null }>
          >`SELECT "id", "action", "businessType", "businessId" FROM public."AuditLog" ORDER BY "id" ASC`
        ]);
        return { fms, batches, handovers, subs, preTriggers, audits };
      };

      const afterFirst = await readBackfilledSnapshot();
      expect(afterFirst.audits).toEqual(auditSnapshotBefore);
      expect(afterFirst.preTriggers).toEqual([
        { tgname: "FundMovement_insert_forces_draft", tgenabled: "O" },
        { tgname: "FundMovement_require_write_context", tgenabled: "O" }
      ]);

      const fmMap = new Map(afterFirst.fms.map((r) => [r.id as string, r]));
      expect(fmMap.get(fmAbandonedId)).toMatchObject({
        status: "abandoned",
        revision: 3, // revision strictly preserved!
        lastWithdrawnByUserId: actorFinance,
        withdrawReason: "先撤回修改",
        abandonedByUserId: actorFinance,
        abandonReason: "作废草稿"
      });
      expect(fmMap.get(fmWithdrawnId)).toMatchObject({
        status: "draft",
        revision: 2,
        lastWithdrawnByUserId: actorFinance,
        withdrawReason: "金额重算",
        abandonedByUserId: null,
        abandonReason: null
      });

      const batchMap = new Map(afterFirst.batches.map((r) => [r.id as string, r]));
      expect(batchMap.get(batchDraftId)).toMatchObject({
        status: "draft",
        withdrawnByUserId: actorFinance,
        withdrawReason: "补原始单据"
      });
      expect(batchMap.get(batchAbandonedId)).toMatchObject({
        status: "abandoned",
        abandonedByUserId: actorFinance,
        abandonReason: "重复导入放弃"
      });
      expect(batchMap.get(batchPartialId)).toMatchObject({ status: "partially_activated" });
      expect(batchMap.get(batchActivatedId)).toMatchObject({ status: "activated" });

      const hoMap = new Map(afterFirst.handovers.map((r) => [r.id as string, r]));
      expect(hoMap.get(hoConfirmedNullId)).toMatchObject({ status: "confirmed" });
      expect(hoMap.get(hoWithdrawnId)).toMatchObject({
        status: "withdrawn",
        withdrawnByUserId: actorCashB,
        withdrawReason: "交接金额录错"
      });
      expect(hoMap.get(hoSupersededId)).toMatchObject({ status: "superseded" });
      expect(hoMap.get(hoPendingId)).toMatchObject({ status: "pending" });

      const subMap = new Map(afterFirst.subs.map((r) => [r.id as string, r]));
      expect(subMap.get(subWithdrawnId)).toMatchObject({
        status: "withdrawn",
        withdrawnByUserId: actorFinance,
        withdrawReason: "待补发票撤回"
      });
      expect(subMap.get(subConfirmedId)).toMatchObject({ status: "confirmed" });

      // 4. 第 2 次重跑 Migration #423 SQL 验证双次幂等
      applyMigration423Sql(pre423Url!);
      const afterSecond = await readBackfilledSnapshot();
      expect(afterSecond).toEqual(afterFirst);
    },
    120_000
  );

  pg(
    "DB 级强拦截：已放弃 FundMovement 不可提交/编辑、已撤回 ProjectCloseDecisionSubmission 不可经原始 SQL 确认、已撤回/失效 PublicCashHandover 不可签收、草稿/已放弃历史费用批次受触发器拦截",
    async () => {
      const now = new Date("2026-12-21T08:00:00.000Z");
      const actorFinance = await createActor(ownerDb!, "拦截测试财务", "13900917101", ["finance_director"]);
      const actorSubmitter = await createActor(ownerDb!, "拦截测试出纳提交", "13900917105", ["finance_staff"]);
      const actorChair = await createActor(ownerDb!, "拦截测试董事长", "13900917102", ["chairman"]);
      const actorCashA = await createActor(ownerDb!, "拦截测试出纳甲", "13900917103", ["comprehensive_director"]);
      const actorCashB = await createActor(ownerDb!, "拦截测试出纳乙", "13900917104", ["comprehensive_director"]);

      const companyId = randomUUID();
      await ownerDb!.companyEntity.create({
        data: {
          id: companyId,
          name: "拦截测试公司",
          unifiedSocialCreditCode: "91350100MA91700002",
          dataStatus: "complete",
          currentVersionNo: 1
        }
      });
      const proj = await seedProjectWithClosePrerequisites(ownerDb!, `GUARD-${randomUUID()}`, actorFinance);

      // 1. FundMovement: draft -> submitted -> draft (direct withdraw) -> abandoned, then DB rejects submit/edit
      const fmId = randomUUID();
      await ownerDb!.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.fund_movement_actor', ${actorFinance}, true)`;
        await tx.$executeRaw`
          INSERT INTO public."OperatingLedgerWriteContext" ("backendPid", "transactionId", "actorUserId")
          VALUES (pg_backend_pid(), txid_current(), ${actorFinance})
          ON CONFLICT ("backendPid", "transactionId") DO UPDATE SET "actorUserId" = EXCLUDED."actorUserId"
        `;
        await tx.$executeRaw`
          INSERT INTO public."FundMovement" (
            "id", "kind", "status", "revision", "sourceProjectId", "beneficiaryProjectId",
            "sourceCompanyEntityId", "beneficiaryCompanyEntityId",
            "paymentAmountCents", "projectFundUsedCents", "companyAdvanceCents",
            "payloadFingerprint", "idempotencyKey", "createdByUserId", "createdAt", "updatedAt"
          ) VALUES (
            ${fmId}, 'company_advance', 'draft', 1, ${proj.projectId}, ${proj.projectId},
            ${companyId}, ${companyId}, 30000, 0, 30000, ${sha256(fmId)}, ${randomUUID()}, ${actorFinance}, ${now}, ${now}
          )
        `;
        // draft -> submitted (SoD: submitter != creator)
        await tx.$executeRaw`
          UPDATE public."FundMovement"
          SET "status" = 'submitted', "revision" = 2, "submittedByUserId" = ${actorSubmitter}, "submittedAt" = ${now}
          WHERE "id" = ${fmId}
        `;
        // direct submitted -> draft (single UPDATE withdraw; lastWithdrawnByUserId = OLD.submittedByUserId)
        await tx.$executeRaw`
          UPDATE public."FundMovement"
          SET "status" = 'draft', "revision" = 3, "submittedByUserId" = NULL, "submittedAt" = NULL,
              "lastWithdrawnByUserId" = ${actorSubmitter}, "lastWithdrawnAt" = ${now}, "withdrawReason" = '直接撤回'
          WHERE "id" = ${fmId}
        `;
        // draft -> abandoned
        await tx.$executeRaw`
          UPDATE public."FundMovement"
          SET "status" = 'abandoned', "revision" = 4,
              "abandonedByUserId" = ${actorFinance}, "abandonedAt" = ${now}, "abandonReason" = '测试放弃'
          WHERE "id" = ${fmId}
        `;
      });

      // DB rejects submitting abandoned FundMovement
      await expect(
        ownerDb!.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.fund_movement_actor', ${actorSubmitter}, true)`;
          await tx.$executeRaw`
            INSERT INTO public."OperatingLedgerWriteContext" ("backendPid", "transactionId", "actorUserId")
            VALUES (pg_backend_pid(), txid_current(), ${actorSubmitter})
            ON CONFLICT ("backendPid", "transactionId") DO UPDATE SET "actorUserId" = EXCLUDED."actorUserId"
          `;
          await tx.$executeRaw`
            UPDATE public."FundMovement"
            SET "status" = 'submitted', "revision" = 5, "submittedByUserId" = ${actorSubmitter}, "submittedAt" = ${now},
                "abandonedByUserId" = NULL, "abandonedAt" = NULL, "abandonReason" = NULL
            WHERE "id" = ${fmId}
          `;
        })
      ).rejects.toThrow(/FundMovement_confirmed_immutable/i);

      // DB rejects editing payload of abandoned FundMovement
      await expect(
        ownerDb!.$transaction(async (tx) => {
          await tx.$executeRaw`SELECT set_config('app.fund_movement_actor', ${actorFinance}, true)`;
          await tx.$executeRaw`
            INSERT INTO public."OperatingLedgerWriteContext" ("backendPid", "transactionId", "actorUserId")
            VALUES (pg_backend_pid(), txid_current(), ${actorFinance})
            ON CONFLICT ("backendPid", "transactionId") DO UPDATE SET "actorUserId" = EXCLUDED."actorUserId"
          `;
          await tx.$executeRaw`
            UPDATE public."FundMovement"
            SET "paymentAmountCents" = 40000, "companyAdvanceCents" = 40000
            WHERE "id" = ${fmId}
          `;
        })
      ).rejects.toThrow(/FundMovement_confirmed_immutable/i);

      // 2. ProjectCloseDecisionSubmission: raw SQL INSERT into ProjectCloseProfitConfirmation & ProjectCloseDistribution MUST fail for withdrawn submission
      const withdrawnFinalSubId = randomUUID();
      await ownerDb!.$executeRaw`
        INSERT INTO public."ProjectCloseDecisionSubmission" (
          "id", "projectId", "decisionKind", "revision", "previousSubmissionId",
          "prerequisiteStageVersionIds", "projectionReadAt", "projectionCutoffAt",
          "projectionFingerprint", "amountSnapshot", "stateSnapshot", "participantsSnapshot",
          "proposalSnapshot", "basisSnapshot", "preparedByUserId", "preparedAt",
          "submittedByUserId", "submittedAt", "idempotencyKey", "payloadFingerprint", "createdAt"
        ) VALUES (
          ${withdrawnFinalSubId}, ${proj.projectId}, 'final_profit', 1, NULL,
          ${JSON.stringify(proj.prereqIds)}::jsonb, ${now}, ${now},
          ${proj.fingerprint}, '{}'::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, '{}'::jsonb,
          ${actorFinance}, ${now}, ${actorFinance}, ${now}, ${randomUUID()}, ${sha256(withdrawnFinalSubId)}, ${now}
        )
      `;
      await ownerDb!.$executeRaw`
        UPDATE public."ProjectCloseDecisionSubmission"
        SET "status" = 'withdrawn', "withdrawnAt" = ${now}, "withdrawnByUserId" = ${actorFinance}, "withdrawReason" = '撤回最终利润确认单'
        WHERE "id" = ${withdrawnFinalSubId}
      `;
      await expect(
        ownerDb!.$transaction(async (tx) => {
          const stage5 = await createStageInTx(
            tx,
            proj.projectId,
            "final_profit_confirmed",
            proj.prereqIds,
            proj.fingerprint,
            actorChair,
            now
          );
          await tx.$executeRaw`
            INSERT INTO public."ProjectCloseProfitConfirmation" (
              "id", "projectId", "stageVersionId", "submissionId", "revision",
              "finalProfitCents", "projectionReadAt", "projectionCutoffAt",
              "projectionFingerprint", "formulaVersion", "amountSnapshot", "sourceSnapshot",
              "basisSnapshot", "confirmedByUserId", "confirmedAt", "idempotencyKey",
              "payloadFingerprint", "createdAt"
            ) VALUES (
              ${randomUUID()}, ${proj.projectId}, ${stage5}, ${withdrawnFinalSubId}, 1,
              10000, ${now}, ${now}, ${proj.fingerprint}, 'v1',
              '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, ${actorChair}, ${now},
              ${randomUUID()}, ${sha256("conf-fail")}, ${now}
            )
          `;
        })
      ).rejects.toThrow(/POL-109 decision submission is withdrawn or already confirmed|23514/i);

      // Now submit rev 2 final_profit, confirm it (auto-marks status = 'confirmed'), then submit & withdraw distribution submission and verify raw SQL INSERT into ProjectCloseDistribution fails!
      const confirmedFinalSubId = randomUUID();
      await ownerDb!.$executeRaw`
        INSERT INTO public."ProjectCloseDecisionSubmission" (
          "id", "projectId", "decisionKind", "revision", "previousSubmissionId",
          "prerequisiteStageVersionIds", "projectionReadAt", "projectionCutoffAt",
          "projectionFingerprint", "amountSnapshot", "stateSnapshot", "participantsSnapshot",
          "proposalSnapshot", "basisSnapshot", "preparedByUserId", "preparedAt",
          "submittedByUserId", "submittedAt", "idempotencyKey", "payloadFingerprint", "createdAt"
        ) VALUES (
          ${confirmedFinalSubId}, ${proj.projectId}, 'final_profit', 2, ${withdrawnFinalSubId},
          ${JSON.stringify(proj.prereqIds)}::jsonb, ${now}, ${now},
          ${proj.fingerprint}, '{}'::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, '{}'::jsonb,
          ${actorFinance}, ${now}, ${actorFinance}, ${now}, ${randomUUID()}, ${sha256(confirmedFinalSubId)}, ${now}
        )
      `;
      const profitConfId = randomUUID();
      let profitStageId = "";
      await ownerDb!.$transaction(async (tx) => {
        profitStageId = await createStageInTx(
          tx,
          proj.projectId,
          "final_profit_confirmed",
          proj.prereqIds,
          proj.fingerprint,
          actorChair,
          now
        );
        await tx.$executeRaw`
          INSERT INTO public."ProjectCloseProfitConfirmation" (
            "id", "projectId", "stageVersionId", "submissionId", "revision",
            "finalProfitCents", "projectionReadAt", "projectionCutoffAt",
            "projectionFingerprint", "formulaVersion", "amountSnapshot", "sourceSnapshot",
            "basisSnapshot", "confirmedByUserId", "confirmedAt", "idempotencyKey",
            "payloadFingerprint", "createdAt"
          ) VALUES (
            ${profitConfId}, ${proj.projectId}, ${profitStageId}, ${confirmedFinalSubId}, 1,
            10000, ${now}, ${now}, ${proj.fingerprint}, 'v1',
            '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, ${actorChair}, ${now},
            ${randomUUID()}, ${sha256(profitConfId)}, ${now}
          )
        `;
      });
      const confirmedSubRow = await ownerDb!.projectCloseDecisionSubmission.findUniqueOrThrow({
        where: { id: confirmedFinalSubId }
      });
      expect(confirmedSubRow.status).toBe("confirmed");

      // Distribution submission -> withdraw -> raw SQL INSERT into ProjectCloseDistribution MUST fail
      const withdrawnDistSubId = randomUUID();
      await ownerDb!.$executeRaw`
        INSERT INTO public."ProjectCloseDecisionSubmission" (
          "id", "projectId", "decisionKind", "revision", "previousSubmissionId",
          "prerequisiteStageVersionIds", "profitConfirmationId", "profitStageVersionId",
          "projectionReadAt", "projectionCutoffAt",
          "projectionFingerprint", "amountSnapshot", "stateSnapshot", "participantsSnapshot",
          "proposalSnapshot", "basisSnapshot", "preparedByUserId", "preparedAt",
          "submittedByUserId", "submittedAt", "idempotencyKey", "payloadFingerprint", "createdAt"
        ) VALUES (
          ${withdrawnDistSubId}, ${proj.projectId}, 'distribution', 1, NULL,
          '[]'::jsonb, ${profitConfId}, ${profitStageId},
          ${now}, ${now},
          ${proj.fingerprint}, '{}'::jsonb, '{}'::jsonb, '[]'::jsonb, '{}'::jsonb, '{}'::jsonb,
          ${actorFinance}, ${now}, ${actorFinance}, ${now}, ${randomUUID()}, ${sha256(withdrawnDistSubId)}, ${now}
        )
      `;
      await ownerDb!.$executeRaw`
        UPDATE public."ProjectCloseDecisionSubmission"
        SET "status" = 'withdrawn', "withdrawnAt" = ${now}, "withdrawnByUserId" = ${actorFinance}, "withdrawReason" = '撤回分配方案'
        WHERE "id" = ${withdrawnDistSubId}
      `;
      await expect(
        ownerDb!.$transaction(async (tx) => {
          const stage6 = await createStageInTx(
            tx,
            proj.projectId,
            "profit_distribution_completed",
            [...proj.prereqIds, profitStageId],
            proj.fingerprint,
            actorChair,
            now
          );
          await tx.$executeRaw`
            INSERT INTO public."ProjectCloseDistribution" (
              "id", "projectId", "stageVersionId", "submissionId", "profitConfirmationId",
              "revision", "totalProfitCents", "projectionReadAt", "projectionCutoffAt",
              "projectionFingerprint", "basisSnapshot", "confirmedByUserId", "confirmedAt",
              "idempotencyKey", "payloadFingerprint", "createdAt"
            ) VALUES (
              ${randomUUID()}, ${proj.projectId}, ${stage6}, ${withdrawnDistSubId}, ${profitConfId},
              1, 10000, ${now}, ${now}, ${proj.fingerprint}, '{}'::jsonb, ${actorChair}, ${now},
              ${randomUUID()}, ${sha256("dist-fail")}, ${now}
            )
          `;
        })
      ).rejects.toThrow(/POL-109 decision submission is withdrawn or already confirmed|23514/i);

      // 3. PublicCashHandover: DB rejects confirming withdrawn or superseded handovers
      const cashAccId = randomUUID();
      await ownerDb!.$executeRaw`
        INSERT INTO public."RegisteredFundAccount" (
          "id", "kind", "scopeKey", "writeRevision", "createdAt"
        ) VALUES (${cashAccId}, 'public_cash', 'public_cash', 1, ${now})
      `;
      await ownerDb!.$executeRaw`
        INSERT INTO public."PublicCashCustody" (
          "accountId", "initialCustodianId", "currentCustodianId", "initialRevision",
          "initialIdempotencyKey", "assignedAt"
        ) VALUES (${cashAccId}, ${actorCashA}, ${actorCashA}, 1, ${randomUUID()}, ${now})
      `;
      const withdrawnHoId = randomUUID();
      await ownerDb!.$executeRaw`
        INSERT INTO public."PublicCashHandover" (
          "id", "accountId", "fromCustodianId", "toCustodianId", "startedByUserId",
          "startedRevision", "deliveredYuan", "expectedBalanceYuan", "evidenceReference",
          "idempotencyKey", "payloadFingerprint", "status", "createdAt"
        ) VALUES (
          ${withdrawnHoId}, ${cashAccId}, ${actorCashA}, ${actorCashB}, ${actorCashA},
          1, 50.0000, NULL, '撤回交接单', ${randomUUID()}, ${sha256(withdrawnHoId)}, 'pending', ${now}
        )
      `;
      // Withdraw BEFORE writeRevision changes -> even if writeRevision is still 1, DB receipt insert MUST fail!
      await ownerDb!.$executeRaw`
        UPDATE public."PublicCashHandover"
        SET "status" = 'withdrawn', "withdrawnAt" = ${now}, "withdrawnByUserId" = ${actorCashA}, "withdrawReason" = '主动撤回'
        WHERE "id" = ${withdrawnHoId}
      `;
      await expect(
        ownerDb!.$executeRaw`
          INSERT INTO public."PublicCashHandoverReceipt" (
            "handoverId", "confirmedByUserId", "amountReceivedYuan", "discrepancyYuan",
            "idempotencyKey", "payloadFingerprint", "createdAt"
          ) VALUES (
            ${withdrawnHoId}, ${actorCashB}, 50.0000, NULL,
            ${randomUUID()}, ${sha256("rcpt-withdrawn-fail")}, ${now}
          )
        `
      ).rejects.toThrow(/Public cash handover receipt does not match current custody and count|23514/i);

      // Advance writeRevision to 2, create pending handover at rev 2, then bump writeRevision to 3 -> auto-superseded by trigger -> receipt insert MUST fail!
      await ownerDb!.$executeRaw`UPDATE public."RegisteredFundAccount" SET "writeRevision" = 2 WHERE "id" = ${cashAccId}`;
      const supersededHoId = randomUUID();
      await ownerDb!.$executeRaw`
        INSERT INTO public."PublicCashHandover" (
          "id", "accountId", "fromCustodianId", "toCustodianId", "startedByUserId",
          "startedRevision", "deliveredYuan", "expectedBalanceYuan", "evidenceReference",
          "idempotencyKey", "payloadFingerprint", "status", "createdAt"
        ) VALUES (
          ${supersededHoId}, ${cashAccId}, ${actorCashA}, ${actorCashB}, ${actorCashA},
          2, 60.0000, NULL, '失效交接单', ${randomUUID()}, ${sha256(supersededHoId)}, 'pending', ${now}
        )
      `;
      await ownerDb!.$executeRaw`UPDATE public."RegisteredFundAccount" SET "writeRevision" = 3 WHERE "id" = ${cashAccId}`;
      const supersededRow = await ownerDb!.publicCashHandover.findUniqueOrThrow({ where: { id: supersededHoId } });
      expect(supersededRow.status).toBe("superseded");
      await expect(
        ownerDb!.$executeRaw`
          INSERT INTO public."PublicCashHandoverReceipt" (
            "handoverId", "confirmedByUserId", "amountReceivedYuan", "discrepancyYuan",
            "idempotencyKey", "payloadFingerprint", "createdAt"
          ) VALUES (
            ${supersededHoId}, ${actorCashB}, 60.0000, NULL,
            ${randomUUID()}, ${sha256("rcpt-superseded-fail")}, ${now}
          )
        `
      ).rejects.toThrow(/Public cash handover receipt does not match current custody and count|23514/i);

      // 4. CompanyHistoryExpenseBatch: draft row cannot be verified; abandoned batch & rows immutable
      const batchId = randomUUID();
      const rowId = randomUUID();
      await ownerDb!.companyHistoryExpenseBatch.create({
        data: {
          id: batchId,
          companyEntityId: companyId,
          batchNo: `GUARD-B-${randomUUID().slice(0, 8)}`,
          importFingerprint: sha256(batchId),
          status: "under_review",
          createdByUserId: actorFinance
        }
      });
      await ownerDb!.companyHistoryExpenseRow.create({
        data: {
          id: rowId,
          batchId,
          rowNo: 1,
          businessRef: "ROW-1",
          occurredAt: new Date("2026-10-01"),
          amountCents: 1000n,
          paymentStatus: "unpaid",
          costCategoryCode: "project_daily_expense",
          valuesSnapshot: {},
          issues: [],
          duplicateStatus: "none",
          reviewStatus: "pending"
        }
      });
      await ownerDb!.companyHistoryExpenseBatch.update({
        where: { id: batchId },
        data: { status: "draft", withdrawnAt: now, withdrawnByUserId: actorFinance, withdrawReason: "退回草稿" }
      });
      await expect(
        ownerDb!.companyHistoryExpenseRow.update({
          where: { id: rowId },
          data: { reviewStatus: "verified" }
        })
      ).rejects.toThrow(/company_history_expense_batch_draft_cannot_review|23514/i);
      await ownerDb!.companyHistoryExpenseBatch.update({
        where: { id: batchId },
        data: { status: "abandoned", abandonedAt: now, abandonedByUserId: actorFinance, abandonReason: "作废" }
      });
      await expect(
        ownerDb!.companyHistoryExpenseBatch.update({
          where: { id: batchId },
          data: { status: "under_review", abandonedAt: null, abandonedByUserId: null, abandonReason: null }
        })
      ).rejects.toThrow(/company_history_expense_batch_abandoned_immutable|23514/i);
    },
    60_000
  );

  pg(
    "受限角色最小权限验证（jiangkong_runtime 列级 UPDATE + 拒 DELETE/越权列）与 Task407 jg_task01_runtime 零 UPDATE 兼容（start + confirm + expectedBalanceYuan=NULL -> confirmed）",
    async () => {
      // 1. 验证 jiangkong_runtime 是非超级用户、非库主，且对 PublicCashHandover & ProjectCloseDecisionSubmission 仅具 4 列 UPDATE（无 DELETE/TRUNCATE/越权列）
      const [rtIdentity] = await runtimeDb!.$queryRaw<
        Array<{ current_user: string; rolsuper: boolean; is_db_owner: boolean }>
      >`
        SELECT current_user, r.rolsuper, (d.datdba = r.oid) AS is_db_owner
        FROM pg_roles r
        JOIN pg_database d ON d.datname = current_database()
        WHERE r.rolname = current_user
      `;
      expect(rtIdentity).toEqual({
        current_user: "jiangkong_runtime",
        rolsuper: false,
        is_db_owner: false
      });

      const [rtPrivs] = await runtimeDb!.$queryRaw<
        Array<{
          ho_status_upd: boolean;
          ho_delivered_upd: boolean;
          ho_del: boolean;
          sub_status_upd: boolean;
          sub_amount_upd: boolean;
          sub_del: boolean;
        }>
      >`
        SELECT
          has_column_privilege('jiangkong_runtime', 'public."PublicCashHandover"', 'status', 'UPDATE') AS ho_status_upd,
          has_column_privilege('jiangkong_runtime', 'public."PublicCashHandover"', 'deliveredYuan', 'UPDATE') AS ho_delivered_upd,
          has_table_privilege('jiangkong_runtime', 'public."PublicCashHandover"', 'DELETE') AS ho_del,
          has_column_privilege('jiangkong_runtime', 'public."ProjectCloseDecisionSubmission"', 'status', 'UPDATE') AS sub_status_upd,
          has_column_privilege('jiangkong_runtime', 'public."ProjectCloseDecisionSubmission"', 'amountSnapshot', 'UPDATE') AS sub_amount_upd,
          has_table_privilege('jiangkong_runtime', 'public."ProjectCloseDecisionSubmission"', 'DELETE') AS sub_del
      `;
      expect(rtPrivs).toEqual({
        ho_status_upd: true,
        ho_delivered_upd: false,
        ho_del: false,
        sub_status_upd: true,
        sub_amount_upd: false,
        sub_del: false
      });

      await expect(
        runtimeDb!.$executeRawUnsafe(`UPDATE public."PublicCashHandover" SET "deliveredYuan" = 1`)
      ).rejects.toThrow(/42501|permission denied/i);
      await expect(
        runtimeDb!.$executeRawUnsafe(`DELETE FROM public."PublicCashHandover"`)
      ).rejects.toThrow(/42501|permission denied/i);
      await expect(
        runtimeDb!.$executeRawUnsafe(`UPDATE public."ProjectCloseDecisionSubmission" SET "amountSnapshot" = '{}'::jsonb`)
      ).rejects.toThrow(/42501|permission denied/i);
      await expect(
        runtimeDb!.$executeRawUnsafe(`DELETE FROM public."ProjectCloseDecisionSubmission"`)
      ).rejects.toThrow(/42501|permission denied/i);

      // 2. 验证 Task407 jg_task01_runtime 对 PublicCashHandover 与 PublicCashHandoverReceipt 零 UPDATE 权限
      const [t407Check] = await task407Db!.$queryRaw<
        Array<{
          current_user: string;
          rolsuper: boolean;
          ho_any_update: boolean;
          rcpt_any_update: boolean;
        }>
      >`
        SELECT
          current_user,
          (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS rolsuper,
          has_any_column_privilege('jg_task01_runtime', 'public."PublicCashHandover"', 'UPDATE') AS ho_any_update,
          has_any_column_privilege('jg_task01_runtime', 'public."PublicCashHandoverReceipt"', 'UPDATE') AS rcpt_any_update
      `;
      expect(t407Check).toEqual({
        current_user: "jg_task01_runtime",
        rolsuper: false,
        ho_any_update: false,
        rcpt_any_update: false
      });

      // 3. 复用或预置无预期余额的 public_cash 账户与两名现金保管人，全程通过 jg_task01_runtime 调用真实 PublicCashHandoverService.start() & confirm()
      const now = new Date("2026-12-21T09:00:00.000Z");
      const existingAccount = await ownerDb!.registeredFundAccount.findUnique({
        where: { scopeKey: "public_cash" },
        include: { publicCashCustody: true }
      });
      let custodianA: string;
      let custodianB: string;
      let startRev: number;
      if (existingAccount && existingAccount.publicCashCustody) {
        custodianA = existingAccount.publicCashCustody.currentCustodianId;
        custodianB = await createActor(ownerDb!, "Task407保管人乙", "13900917202", ["comprehensive_director"]);
        startRev = existingAccount.writeRevision;
      } else {
        custodianA = await createActor(ownerDb!, "Task407保管人甲", "13900917201", ["comprehensive_director"]);
        custodianB = await createActor(ownerDb!, "Task407保管人乙", "13900917202", ["comprehensive_director"]);
        const cashAccId = randomUUID();
        await ownerDb!.$executeRaw`
          INSERT INTO public."RegisteredFundAccount" (
            "id", "kind", "scopeKey", "writeRevision", "createdAt"
          ) VALUES (${cashAccId}, 'public_cash', 'public_cash', 1, ${now})
        `;
        await ownerDb!.$executeRaw`
          INSERT INTO public."PublicCashCustody" (
            "accountId", "initialCustodianId", "currentCustodianId", "initialRevision",
            "initialIdempotencyKey", "assignedAt"
          ) VALUES (${cashAccId}, ${custodianA}, ${custodianA}, 1, ${randomUUID()}, ${now})
        `;
        startRev = 1;
      }

      const task407Service = new PublicCashHandoverService(
        task407Db as unknown as PrismaService,
        new AuditService(task407Db as unknown as PrismaService)
      );

      // 3a. start() + confirm() under jg_task01_runtime (ZERO UPDATE privilege on PublicCashHandover!)
      // expectedBalanceYuan IS NULL + amountReceivedYuan === deliveredYuan -> MUST resolve to 'confirmed' in both API & DB!
      const started = await task407Service.start(custodianA, {
        toCustodianId: custodianB,
        deliveredYuan: "125.5000",
        evidenceReference: "Task407交接单-1",
        expectedRevision: startRev,
        idempotencyKey: randomUUID()
      });
      expect(started.expectedBalanceYuan).toBeNull();

      const confirmed = await task407Service.confirm(custodianB, started.id, {
        receivedYuan: "125.5000",
        idempotencyKey: randomUUID()
      });
      expect(confirmed.discrepancyYuan).toBeNull();
      expect(confirmed.handoverDifferenceYuan).toBe("0.0000");
      expect(confirmed.status).toBe("confirmed");

      const persistedConfirmed = await ownerDb!.publicCashHandover.findUniqueOrThrow({
        where: { id: started.id }
      });
      expect(persistedConfirmed.status).toBe("confirmed");

      // 3b. Second handover with expectedBalanceYuan IS NULL + amountReceivedYuan !== deliveredYuan -> 'awaiting_reconciliation'
      // (start #1 bumped writeRevision +1, confirm #1 bumped +1 -> startRev + 2)
      const startedMismatch = await task407Service.start(custodianB, {
        toCustodianId: custodianA,
        deliveredYuan: "100.0000",
        evidenceReference: "Task407交接单-2",
        expectedRevision: startRev + 2,
        idempotencyKey: randomUUID()
      });
      const confirmedMismatch = await task407Service.confirm(custodianA, startedMismatch.id, {
        receivedYuan: "99.0000",
        idempotencyKey: randomUUID()
      });
      expect(confirmedMismatch.discrepancyYuan).toBeNull();
      expect(confirmedMismatch.handoverDifferenceYuan).toBe("-1.0000");
      expect(confirmedMismatch.status).toBe("awaiting_reconciliation");
      const persistedMismatch = await ownerDb!.publicCashHandover.findUniqueOrThrow({
        where: { id: startedMismatch.id }
      });
      expect(persistedMismatch.status).toBe("awaiting_reconciliation");

      // 4. 通过受限角色 jiangkong_runtime 调用 PublicCashHandoverService.withdraw() -> 持久化为 withdrawn 且 list() 零 AuditLog 查询
      // (start #2 bumped +1, confirm #2 bumped +1 -> startRev + 4)
      const runtimeService = new PublicCashHandoverService(
        runtimeDb as unknown as PrismaService,
        new AuditService(runtimeDb as unknown as PrismaService)
      );
      const startedForWithdraw = await runtimeService.start(custodianA, {
        toCustodianId: custodianB,
        deliveredYuan: "88.0000",
        evidenceReference: "待撤回交接单",
        expectedRevision: startRev + 4,
        idempotencyKey: randomUUID()
      });
      const withdrawn = await runtimeService.withdraw(custodianA, startedForWithdraw.id, {
        reason: "金额复核后重提"
      });
      expect(withdrawn.status).toBe("draft");

      const persistedWithdrawn = await ownerDb!.publicCashHandover.findUniqueOrThrow({
        where: { id: startedForWithdraw.id }
      });
      expect(persistedWithdrawn).toMatchObject({
        status: "withdrawn",
        withdrawnByUserId: custodianA,
        withdrawReason: "金额复核后重提"
      });

      // 撤销 jiangkong_runtime 对 AuditLog 的 SELECT 权限，证明 list() 在内核级零 AuditLog 查询下仍返回精确显式状态
      await ownerDb!.$executeRawUnsafe(`REVOKE SELECT ON public."AuditLog" FROM jiangkong_runtime`);
      try {
        const listed = await runtimeService.list(custodianA);
        const byId = new Map(listed.handovers.map((h) => [h.id, h]));
        expect(byId.get(started.id)?.status).toBe("confirmed");
        expect(byId.get(startedMismatch.id)?.status).toBe("awaiting_reconciliation");
        expect(byId.get(startedForWithdraw.id)).toMatchObject({
          status: "withdrawn",
          withdrawReason: "金额复核后重提"
        });
      } finally {
        await ownerDb!.$executeRawUnsafe(`GRANT SELECT ON public."AuditLog" TO jiangkong_runtime`);
      }
    },
    60_000
  );
});
