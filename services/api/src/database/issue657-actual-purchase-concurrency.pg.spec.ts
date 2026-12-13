import { randomUUID } from "node:crypto";

import { PrismaClient } from "@prisma/client";

import { ActualPurchaseBatchService } from "../actual-purchase/actual-purchase-batch.service";
import { AuditService } from "../audit/audit.service";
import type { OperatingLedgerService } from "../operating-ledger/operating-ledger.service";

/**
 * #657 (Wave 0B / T1) 真库并发与跨通道防超付验证（真实 PostgreSQL 16）：
 * 1) 跨通道 INSERT 防超付（SpotProcurementPaymentExecution + ExpenseClaimPaymentExecution 双向校验）；
 * 2) 跨通道 UPDATE 防超付、同额 UPDATE 不误报双重累计、作废释放容量、反作废超容被拒；
 * 3) 已作废实付上的历史退款不参与扣减净已付，防止虚增可付余额；
 * 4) 同一实付双并发退款在真实 PostgreSQL 行锁下严格串行化，恰好 1 笔成功、1 笔被拒。
 *
 * 只允许本机一次性 PostgreSQL 16 专库。运行入口：
 *   node services/api/prisma/run-issue403-actual-purchase-local.cjs
 */
describe("issue 657 actual purchase cross-channel, update, void-refund, and concurrent refund guards PostgreSQL", () => {
  const integrationTest = process.env.ISSUE403_ACTUAL_PURCHASE_RUN === "1" ? it : it.skip;

  integrationTest("blocks cross-channel INSERT/UPDATE/un-void overpay, voided-refund inflation, and concurrent double-refund", async () => {
    const databaseUrl = assertDedicatedDatabase();
    const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
    const fixture = await seedFixture(prisma);
    const ledger = {
      appendConfirmedSourceInTransaction: async () => ({ id: randomUUID() })
    } as unknown as OperatingLedgerService;
    const service = new ActualPurchaseBatchService(
      prisma as never,
      new AuditService(),
      ledger,
      { confirmPassword: async () => undefined } as never
    );

    try {
      // 1) Create a 10,000 yuan (1,000,000 cents) spot_material batch.
      const batch = await service.create(fixture.handlerUserId, {
        kind: "spot_material",
        procurementId: fixture.procurementId,
        supplierName: "并发测试供应商",
        totalAmountCents: "1000000",
        idempotencyKey: `batch-race-${fixture.prefix}`,
        lines: [{ materialName: "钢筋", amountCents: "1000000" }]
      });

      // 2) Pay 600,000 cents via SpotProcurementPayment channel.
      const spotPayment = await createSpotPayment(service, batch.id, "600000", fixture.handlerUserId);
      await prisma.spotProcurementPayment.update({
        where: { id: spotPayment.id },
        data: { status: "approved_pending_payment", approvalAmountCents: 600_000n }
      });
      const spotExecId = await executeSpot(prisma, spotPayment.id, 600_000n, "2026-11-20", "race-spot-1", fixture.handlerUserId);

      // 3) Create an ExpenseClaim linked to the SAME batch for 500,000 cents (exceeds remaining 400,000).
      const claim = await prisma.expenseClaim.create({
        data: {
          code: `LXFY-657-${fixture.prefix}`,
          claimType: "reimbursement",
          status: "approved_pending_payment",
          projectId: fixture.projectId,
          applicantUserId: fixture.handlerUserId,
          applicantNameSnapshot: "物资经办",
          handledByUserId: fixture.handlerUserId,
          handledByNameSnapshot: "物资经办",
          reason: "同批次跨通道垫付报销",
          requestedAmountCents: 500_000n,
          companyPayableAmountCents: 500_000n,
          payeeNameSnapshot: "物资经办",
          actualPurchaseBatchId: batch.id
        }
      });

      // Cross-channel INSERT (claim -> spot): 600k + 500k > 1,000k MUST fail.
      const voucherOver = await createVoucherFile(prisma, fixture.financeStaffUserId, `claim-over-${fixture.prefix}`);
      await expect(prisma.expenseClaimPaymentExecution.create({
        data: {
          expenseClaimId: claim.id,
          amountCents: 500_000n,
          paidAt: new Date("2026-11-21T00:00:00.000Z"),
          paymentMethod: "bank_transfer",
          voucherFileId: voucherOver.id,
          recordedByUserId: fixture.financeStaffUserId
        }
      })).rejects.toThrow(/actual_purchase_batch_overpay/u);

      // Exact remaining 400,000 on claim channel succeeds (net paid = 1,000,000).
      const voucherOk = await createVoucherFile(prisma, fixture.financeStaffUserId, `claim-ok-${fixture.prefix}`);
      const claimExec = await prisma.expenseClaimPaymentExecution.create({
        data: {
          expenseClaimId: claim.id,
          amountCents: 400_000n,
          paidAt: new Date("2026-11-21T00:00:00.000Z"),
          paymentMethod: "bank_transfer",
          voucherFileId: voucherOk.id,
          recordedByUserId: fixture.financeStaffUserId
        }
      });

      // Cross-channel INSERT (spot -> claim): even 1 cent MUST fail.
      await expect(prisma.spotProcurementPaymentExecution.create({
        data: {
          paymentId: spotPayment.id,
          amountCents: 1n,
          paidAt: new Date("2026-11-21T00:00:00.000Z"),
          paymentMethod: "bank_transfer",
          executedByUserId: fixture.financeStaffUserId,
          idempotencyKey: `race-spot-over-${fixture.prefix}`
        }
      })).rejects.toThrow(/actual_purchase_batch_overpay/u);

      // 4) UPDATE overpay guards on BOTH channels + non-overpay UPDATE must not double-count OLD + NEW.
      await expect(prisma.expenseClaimPaymentExecution.update({
        where: { id: claimExec.id },
        data: { amountCents: 400_001n }
      })).rejects.toThrow(/actual_purchase_batch_overpay/u);

      await expect(prisma.spotProcurementPaymentExecution.update({
        where: { id: spotExecId },
        data: { amountCents: 600_001n }
      })).rejects.toThrow(/actual_purchase_batch_overpay/u);

      await expect(prisma.expenseClaimPaymentExecution.update({
        where: { id: claimExec.id },
        data: { amountCents: 400_000n }
      })).resolves.toMatchObject({ id: claimExec.id, amountCents: 400_000n });

      await expect(prisma.spotProcurementPaymentExecution.update({
        where: { id: spotExecId },
        data: { amountCents: 600_000n }
      })).resolves.toMatchObject({ id: spotExecId, amountCents: 600_000n });

      // Voiding spotExec frees 600,000 capacity; replacing it fills 1,000,000; un-voiding MUST fail.
      await prisma.spotProcurementPaymentExecution.update({
        where: { id: spotExecId },
        data: {
          voidedAt: new Date("2026-11-21T12:00:00.000Z"),
          voidedByUserId: fixture.financeStaffUserId,
          voidReason: "测试作废原实付"
        }
      });

      const replacementSpotExec = await prisma.spotProcurementPaymentExecution.create({
        data: {
          paymentId: spotPayment.id,
          amountCents: 600_000n,
          paidAt: new Date("2026-11-21T13:00:00.000Z"),
          paymentMethod: "bank_transfer",
          executedByUserId: fixture.financeStaffUserId,
          idempotencyKey: `race-spot-replace-${fixture.prefix}`
        }
      });

      await expect(prisma.spotProcurementPaymentExecution.update({
        where: { id: spotExecId },
        data: { voidedAt: null, voidedByUserId: null, voidReason: null }
      })).rejects.toThrow(/actual_purchase_batch_overpay/u);

      // 5) Concurrent double-refund race on the 600,000 active spot execution:
      // two simultaneous 400,000 refunds with distinct idempotencyKeys MUST serialize so 1 succeeds & 1 fails.
      const refundAttempt = (suffix: string) => service.recordRefund(fixture.financeStaffUserId, batch.id, {
        executionType: "spot_procurement_payment_execution",
        executionId: replacementSpotExec.id,
        amountCents: "400000",
        receivedAt: "2026-11-22",
        reason: `并发退款-${suffix}`,
        accountId: fixture.accountId,
        idempotencyKey: `race-refund-${suffix}-${fixture.prefix}`,
        confirmationPassword: "current-password"
      });
      const refundResults = await Promise.allSettled([refundAttempt("A"), refundAttempt("B")]);
      const refundFulfilled = refundResults.filter((item) => item.status === "fulfilled");
      const refundRejected = refundResults.filter((item) => item.status === "rejected");
      expect(refundFulfilled).toHaveLength(1);
      expect(refundRejected).toHaveLength(1);
      const totalRefunded = await prisma.paymentExecutionRefund.aggregate({
        where: { spotProcurementPaymentExecutionId: replacementSpotExec.id },
        _sum: { amountCents: true }
      });
      expect(totalRefunded._sum.amountCents).toBe(400_000n);

      // 6) Voided spot execution's refund MUST NOT reduce spot_net_paid or inflate capacity.
      const batch2 = await service.create(fixture.handlerUserId, {
        kind: "spot_material",
        procurementId: fixture.procurementId,
        supplierName: "作废退款校验供应商",
        totalAmountCents: "1000000",
        idempotencyKey: `batch-void-refund-${fixture.prefix}`,
        lines: [{ materialName: "钢板", amountCents: "1000000" }]
      });
      const spotPayment2 = await createSpotPayment(service, batch2.id, "600000", fixture.handlerUserId, "作废退款校验供应商");
      await prisma.spotProcurementPayment.update({
        where: { id: spotPayment2.id },
        data: { status: "approved_pending_payment", approvalAmountCents: 600_000n }
      });
      const voidedTargetExecId = await executeSpot(prisma, spotPayment2.id, 600_000n, "2026-11-20", "void-refund-exec", fixture.handlerUserId);
      await service.recordRefund(fixture.financeStaffUserId, batch2.id, {
        executionType: "spot_procurement_payment_execution",
        executionId: voidedTargetExecId,
        amountCents: "200000",
        receivedAt: "2026-11-22",
        reason: "作废前部分退款",
        accountId: fixture.accountId,
        idempotencyKey: `void-refund-pre-${fixture.prefix}`,
        confirmationPassword: "current-password"
      });
      await prisma.spotProcurementPaymentExecution.update({
        where: { id: voidedTargetExecId },
        data: {
          voidedAt: new Date("2026-11-22T12:00:00.000Z"),
          voidedByUserId: fixture.financeStaffUserId,
          voidReason: "校验作废实付退款不虚增余额"
        }
      });

      // Net paid on batch2 is 0 (NOT -200,000). Attempting 1,000,001 MUST be rejected on BOTH channels.
      await expect(prisma.spotProcurementPaymentExecution.create({
        data: {
          paymentId: spotPayment2.id,
          amountCents: 1_000_001n,
          paidAt: new Date("2026-11-23T00:00:00.000Z"),
          paymentMethod: "bank_transfer",
          executedByUserId: fixture.financeStaffUserId,
          idempotencyKey: `void-refund-spot-over-${fixture.prefix}`
        }
      })).rejects.toThrow(/actual_purchase_batch_overpay/u);

      const claim2 = await prisma.expenseClaim.create({
        data: {
          code: `LXFY-657B-${fixture.prefix}`,
          claimType: "reimbursement",
          status: "approved_pending_payment",
          projectId: fixture.projectId,
          applicantUserId: fixture.handlerUserId,
          applicantNameSnapshot: "物资经办",
          handledByUserId: fixture.handlerUserId,
          handledByNameSnapshot: "物资经办",
          reason: "校验报销通道不被作废退款虚增余额",
          requestedAmountCents: 1_000_001n,
          companyPayableAmountCents: 1_000_001n,
          payeeNameSnapshot: "物资经办",
          actualPurchaseBatchId: batch2.id
        }
      });
      const voucherOver2 = await createVoucherFile(prisma, fixture.financeStaffUserId, `claim-over2-${fixture.prefix}`);
      await expect(prisma.expenseClaimPaymentExecution.create({
        data: {
          expenseClaimId: claim2.id,
          amountCents: 1_000_001n,
          paidAt: new Date("2026-11-23T00:00:00.000Z"),
          paymentMethod: "bank_transfer",
          voucherFileId: voucherOver2.id,
          recordedByUserId: fixture.financeStaffUserId
        }
      })).rejects.toThrow(/actual_purchase_batch_overpay/u);
    } finally {
      await prisma.$disconnect();
    }
  });
});

async function createVoucherFile(prisma: PrismaClient, uploadedByUserId: string, label: string) {
  return prisma.fileObject.create({
    data: {
      bucket: "synthetic-issue657",
      objectKey: `issue657/${label}-${randomUUID()}.png`,
      originalName: `${label}.png`,
      mimeType: "image/png",
      sizeBytes: 64,
      uploadedByUserId,
      contentSha256: "a".repeat(64)
    }
  });
}

async function createSpotPayment(
  service: ActualPurchaseBatchService,
  batchId: string,
  requestedAmountCents: string,
  actorUserId: string,
  payeeName = "并发测试供应商"
) {
  return service.createSpotPayment(actorUserId, batchId, {
    requestedAmountCents,
    paymentType: "company_direct",
    payeeName,
    paymentMethods: ["bank_transfer"],
    channels: [{ channelType: "bank_transfer", accountName: payeeName, accountNumber: "6222000000000001", bankName: "合成银行", isPrimary: true }],
    idempotencyKey: randomUUID()
  });
}

async function executeSpot(prisma: PrismaClient, paymentId: string, amountCents: bigint, paidOn: string, label: string, actorUserId: string) {
  const payment = await prisma.spotProcurementPayment.findUniqueOrThrow({ where: { id: paymentId } });
  const execution = await prisma.spotProcurementPaymentExecution.create({
    data: {
      paymentId,
      amountCents,
      paidAt: new Date(`${paidOn}T00:00:00.000Z`),
      paymentMethod: "bank_transfer",
      executedByUserId: actorUserId,
      idempotencyKey: `${label}-${randomUUID()}`
    }
  });
  const paidAmountCents = payment.paidAmountCents + amountCents;
  await prisma.spotProcurementPayment.update({
    where: { id: paymentId },
    data: {
      paidAmountCents,
      status: paidAmountCents >= payment.approvalAmountCents ? "paid" : "partially_paid"
    }
  });
  return execution.id;
}

function assertDedicatedDatabase(): string {
  const raw = process.env.ISSUE403_DATABASE_URL?.trim();
  if (!raw) throw new Error("ISSUE403_DATABASE_URL 未配置");
  const url = new URL(raw);
  if (process.env.NODE_ENV === "production" || url.hostname !== "127.0.0.1" || !url.pathname.includes("issue403")) {
    throw new Error("仅允许本机一次性 #403/#657 专库");
  }
  return raw;
}

async function seedFixture(prisma: PrismaClient) {
  const prefix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const companyId = randomUUID();
  const handlerUserId = randomUUID();
  const financeStaffUserId = randomUUID();
  const positionIds: Record<string, string> = {};
  const accountId = randomUUID();
  const openingId = randomUUID();
  const sourceBatchId = randomUUID();
  const procurementId = randomUUID();
  const versionId = randomUUID();

  await prisma.companyEntity.create({ data: { id: companyId, name: `合成费用公司 ${prefix}`, dataStatus: "complete" } });
  await prisma.project.create({
    data: {
      id: projectId,
      code: `P657-${prefix}`,
      name: `#657 真库项目 ${prefix}`,
      operatingLedgerEffectiveDate: new Date("2026-11-01")
    }
  });
  await prisma.user.createMany({
    data: [
      { id: handlerUserId, name: "物资经办" },
      { id: financeStaffUserId, name: "财务经办" }
    ]
  });
  for (const [key, name] of [["material_staff", "物资员"], ["finance_staff", "财务人员"]] as const) {
    const existing = await prisma.position.findUnique({ where: { key } });
    positionIds[key] = existing?.id ?? (await prisma.position.create({ data: { key, name } })).id;
  }
  await prisma.userPosition.createMany({
    data: [
      { userId: handlerUserId, positionId: positionIds.material_staff!, projectId },
      { userId: financeStaffUserId, positionId: positionIds.finance_staff! }
    ]
  });
  await prisma.projectMember.create({ data: { projectId, userId: handlerUserId, positionKey: "material_staff" } });
  const party = await prisma.businessParty.create({ data: { name: `合成施工企业 ${prefix}`, normalizedName: `party-657-${prefix}`, createdByUserId: handlerUserId } });
  const partyVersion = await prisma.businessPartyVersion.create({ data: { businessPartyId: party.id, versionNo: 1, snapshot: { name: party.name }, createdByUserId: handlerUserId } });
  await prisma.projectAffiliateAssignment.create({
    data: {
      projectId,
      businessPartyId: party.id,
      businessPartyVersionId: partyVersion.id,
      affiliateNameSnapshot: party.name,
      effectiveFrom: new Date("2020-01-01"),
      changeReason: "并发防超付真库",
      assignedByUserId: handlerUserId
    }
  });
  await prisma.spotProcurement.create({
    data: {
      id: procurementId,
      projectId,
      code: `LXCG-657-${prefix}`,
      applicantUserId: handlerUserId,
      handlerUserId,
      status: "approved_in_progress"
    }
  });
  await prisma.spotProcurementVersion.create({
    data: {
      id: versionId,
      procurementId,
      versionNo: 1,
      requestProtocolVersion: 2,
      status: "approved",
      reason: "真库并发防超付测试",
      handlerUserId,
      applicationDepartmentSnapshot: "物资部",
      applicationNameSnapshot: "物资经办",
      purchaserNameSnapshot: "物资经办",
      purchaserDepartmentNameSnapshot: "物资部",
      createdByUserId: handlerUserId,
      approvedAt: new Date("2026-11-19T00:00:00.000Z")
    }
  });
  await prisma.spotProcurement.update({ where: { id: procurementId }, data: { currentVersionId: versionId } });
  await prisma.spotProcurementLine.create({
    data: { versionId, sortOrder: 1, materialName: "钢筋", quantity: 10, unitPrice: 1000, amountCents: 1_000_000n }
  });
  await prisma.registeredFundAccount.create({ data: { id: accountId, scopeKey: `public_cash_657_${prefix}`, kind: "public_cash" } });
  await prisma.fundAccountBalanceRegistration.create({
    data: {
      id: openingId,
      accountId,
      version: 1,
      kind: "opening",
      status: "confirmed",
      balanceYuan: 5000,
      asOfDate: "2026-11-01",
      evidenceReference: `OPEN-657-${prefix}`,
      reconciliationNote: "真库期初",
      reason: "真库期初",
      idempotencyKey: `opening-657-${prefix}`,
      payloadFingerprint: "d".repeat(64),
      createdByUserId: financeStaffUserId,
      confirmedByUserId: financeStaffUserId,
      confirmedAt: new Date("2026-11-01T00:00:00.000Z")
    }
  });
  await prisma.fundAccountSourceBatch.create({
    data: {
      id: sourceBatchId,
      registrationId: openingId,
      lineNo: 1,
      amountYuan: 5000,
      sourceStatus: "known",
      sourceName: "期初",
      projectStatus: "project",
      projectId
    }
  });
  return {
    prefix,
    projectId,
    companyId,
    handlerUserId,
    financeStaffUserId,
    accountId,
    procurementId,
    versionId
  };
}
