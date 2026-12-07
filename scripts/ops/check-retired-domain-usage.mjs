#!/usr/bin/env node
// Read-only preflight & retired-domain audit runner (#457 Stage 2, #458 Stage 0,
// and 356 -> 360 rollout preflight). Executes strictly inside SET TRANSACTION
// READ ONLY and never mutates schema or business rows.
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const sqlPath = join(here, "check-retired-domain-usage.sql");

function asCount(value) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function evaluateRetiredDomainAudit(rawAudit) {
  const issue457 = rawAudit.issue457GlobalInvoice ?? {};
  const sub = issue457.subtables ?? {};
  const hasGlobalInvoiceData =
    asCount(issue457.globalInvoiceRecords?.total) > 0 ||
    asCount(sub.InvoiceClearingAllocation) > 0 ||
    asCount(sub.InvoiceLifecycleEvent) > 0 ||
    asCount(sub.InvoiceEvidenceRepairImpact) > 0 ||
    asCount(sub.InvoiceEvidenceRepairResolution) > 0 ||
    asCount(sub.InvoiceRedAllocationReference) > 0 ||
    asCount(issue457.auditLogs?.total) > 0;

  const issue458 = rawAudit.issue458PaymentTerms ?? {};
  const pr = issue458.paymentRequests ?? {};
  const ls = issue458.legacySettlements ?? {};
  const hasBlockingPaymentStageUsage =
    asCount(issue458.activeNontrivialStageVersions) > 0 ||
    asCount(pr.stageBoundInFlight) > 0 ||
    asCount(pr.contractAdvanceInFlight) > 0 ||
    asCount(pr.contractDueInFlight) > 0 ||
    asCount(ls.inFlight) > 0;

  const rollout = rawAudit.rollout356To360Preflight ?? {};
  const needsExecuteGrantsFor358 = rollout.currentRoleOwnsPublic === false;

  return {
    issue457Verdict: hasGlobalInvoiceData
      ? "GLOBAL_INVOICE_DATA_FOUND"
      : "GLOBAL_INVOICE_UNUSED",
    issue457Recommendation: hasGlobalInvoiceData
      ? "存在全局发票历史记录或审计痕迹：按方案 3A 永久只读封存，不删除 5 张子表与共享主表 InvoiceRecord。"
      : "全局发票记录与 5 张子表均为 0 行：仍推荐按方案 3A 永久只读封存以不扰动 PG 密码学闭环；若需 3B 物理清理须另行审批。",
    issue458Stage2Verdict: hasBlockingPaymentStageUsage
      ? "PAYMENT_TERMS_STAGE_IN_FLIGHT_OR_MULTI_STAGE_FOUND"
      : "PAYMENT_TERMS_STAGE_READY_FOR_STAGE2",
    issue458Stage2Recommendation: hasBlockingPaymentStageUsage
      ? "存在活跃非占位多阶段合同或未终态旧阶段/预付/旧结算在途单：暂缓 #458 阶段 2 旧引擎分支下线。"
      : "无活跃非占位多阶段合同且旧阶段/预付/旧结算在途单已清零：满足 #458 阶段 2 前端旧分支与旧引擎瘦身前置条件。",
    rollout358NeedsExecuteGrants: needsExecuteGrantsFor358,
    rollout359HasInFlightFundExecutions: asCount(rollout.inFlightFundExecutionCases) > 0,
    rollout459HasInFlightV1ChangeDrafts: asCount(rollout.inFlightV1ContractChangeDrafts) > 0
  };
}

function receiptPath(argv) {
  const index = argv.indexOf("--receipt");
  return index >= 0 && argv[index + 1] ? resolve(argv[index + 1]) : null;
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error("缺少 DATABASE_URL：只读盘点仅接受只读连接");
  }
  const { PrismaClient } = createRequire(
    new URL("../../services/api/package.json", import.meta.url)
  )("@prisma/client");
  const sql = await readFile(sqlPath, "utf8");
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  try {
    const audit = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
        const rows = await tx.$queryRawUnsafe(sql);
        const row = Array.isArray(rows) ? rows[0] : null;
        if (!row || typeof row !== "object" || !row.audit) {
          throw new Error("只读盘点未返回结构化结果");
        }
        const [col360] = await tx.$queryRaw`
          SELECT EXISTS (
            SELECT 1
            FROM pg_catalog.pg_attribute a
            JOIN pg_catalog.pg_class c ON c.oid = a.attrelid
            JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public'
              AND c.relname = 'ContractVersion'
              AND a.attname = 'paymentAgreementText'
              AND NOT a.attisdropped
          ) AS "available"
        `;
        let post360 = { columnPresent: false, unbackfilledNonBlankCount: null, disabledContractVersionTriggers: null };
        if (col360?.available) {
          const [check] = await tx.$queryRaw`
            SELECT
              (
                SELECT count(*)
                FROM public."ContractVersion" cv
                WHERE cv."paymentAgreementText" IS NULL
                  AND EXISTS (
                    SELECT 1 FROM public."PaymentTermsVersion" ptv
                    WHERE ptv."contractVersionId" = cv.id
                      AND btrim(coalesce(ptv."originalText", '')) <> ''
                  )
              ) AS "unbackfilled",
              (
                SELECT count(*)
                FROM pg_catalog.pg_trigger t
                JOIN pg_catalog.pg_class c ON c.oid = t.tgrelid
                JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
                WHERE n.nspname = 'public'
                  AND c.relname = 'ContractVersion'
                  AND NOT t.tgisinternal
                  AND t.tgenabled = 'D'
              ) AS "disabledTriggers"
          `;
          post360 = {
            columnPresent: true,
            unbackfilledNonBlankCount: Number(check?.unbackfilled ?? 0),
            disabledContractVersionTriggers: Number(check?.disabledTriggers ?? 0)
          };
        }
        return {
          ...row.audit,
          post360Verification: post360,
          verdicts: evaluateRetiredDomainAudit(row.audit)
        };
      },
      { isolationLevel: "RepeatableRead", timeout: 30_000 }
    );
    const receipt = { ok: true, command: "check-retired-domain-usage", audit };
    const output = `${JSON.stringify(receipt, null, 2)}\n`;
    const target = receiptPath(process.argv.slice(2));
    if (target) await writeFile(target, output, { mode: 0o600 });
    process.stdout.write(output);
  } finally {
    await prisma.$disconnect();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(
      `${JSON.stringify({
        ok: false,
        command: "check-retired-domain-usage",
        message: error instanceof Error ? error.message : String(error)
      })}\n`
    );
    process.exitCode = 1;
  });
}
