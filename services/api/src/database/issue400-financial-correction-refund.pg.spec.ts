import { randomUUID } from "node:crypto";
import * as assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";

import { AuditService } from "../audit/audit.service";
import { PaymentCorrectionService } from "../payment/payment-correction.service";
import { PaymentRefundService } from "../payment/payment-refund.service";
import { loadSignedSettlementPaymentBasis } from "../payment/signed-settlement-payment-capacity";
import { availableRegisteredBalance } from "../payment/registered-payment-funding";

/**
 * #400 真库证据（真实 PostgreSQL 16）：
 * 1) 退款关联原实付、累计不超原实付、同键幂等回放；
 * 2) 退款后净已付与合同容量/占用变化，多付退款不新增成本事实；
 * 3) 实付更正“反转+重登”由财务主管确认，原 PaymentExecution 不改；
 * 4) 财务主管本人发起/原登记人确认时强制自审原因；
 * 5) 数据库触发器兜底累计退款上限。
 *
 * 只允许本机一次性 PostgreSQL 16 专库。运行入口：
 *   node services/api/prisma/run-issue400-financial-correction-local.cjs
 */
describe("issue 400 financial correction and refund PostgreSQL", () => {
  const integrationTest = process.env.ISSUE400_FINANCIAL_CORRECTION_RUN === "1" ? it : it.skip;

  integrationTest("registers refunds and corrections as new facts without rewriting the original payment", async () => {
    const databaseUrl = assertDedicatedDatabase();
    const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
    const fixture = await seedFixture(prisma);
    const auth = {
      confirmPassword: async (_userId: string, password: string) => {
        if (password !== "current-password") throw new Error("密码错误");
      }
    };
    const refunds = new PaymentRefundService(prisma as never, new AuditService());
    const corrections = new PaymentCorrectionService(prisma as never, new AuditService(), auth as never);
    try {
      // 1) 已确认结算 1000，付款申请只批 800，实际付 1000（多付 200）。退款 200。
      const before = await loadSignedSettlementPaymentBasis(prisma as never, fixture.refundContractId);
      expect(before.confirmedCents).toBe(100000n);
      expect(before.netPaidCents).toBe(100000n);
      expect(before.remainingCents).toBe(0n);

      const refund = await refunds.recordRefund(
        fixture.refundPaymentId,
        fixture.refundExecutionId,
        fixture.staffUserId,
        {
          amountCents: "20000",
          receivedAt: "2026-11-20",
          reason: "多付款退回",
          evidenceReference: "BANK-REFUND-400-1",
          idempotencyKey: randomUUID()
        }
      );
      expect(refund).toMatchObject({
        amountCents: "20000",
        originalPaidCents: "100000",
        refundedCents: "20000",
        netPaidCents: "80000",
        status: "paid"
      });
      assert.ok(refund.fundRegistrationId);

      const after = await loadSignedSettlementPaymentBasis(prisma as never, fixture.refundContractId);
      expect(after.netPaidCents).toBe(80000n);
      expect(after.outstandingCents).toBe(0n);
      expect(after.remainingCents).toBe(20000n);
      const originalExecution = await prisma.paymentExecution.findUniqueOrThrow({ where: { id: fixture.refundExecutionId } });
      expect(originalExecution.amountCents).toBe(100000n);
      const accountBalance = await readAvailableBalance(prisma, fixture.accountId);
      expect(accountBalance).toBe(220000n);
      expect(await countCostImpacts(prisma)).toBe(0);

      // 2) 同键重试只回放原退款，不新增第二笔。
      const replay = await refunds.recordRefund(
        fixture.refundPaymentId,
        fixture.refundExecutionId,
        fixture.staffUserId,
        {
          amountCents: "20000",
          receivedAt: "2026-11-20",
          reason: "多付款退回",
          evidenceReference: "BANK-REFUND-400-1",
          idempotencyKey: (await prisma.paymentExecutionRefund.findUniqueOrThrow({ where: { id: refund.refundId } })).idempotencyKey
        }
      );
      expect(replay.refundId).toBe(refund.refundId);
      expect(replay.idempotent).toBe(true);
      expect(await prisma.paymentExecutionRefund.count({ where: { paymentExecutionId: fixture.refundExecutionId } })).toBe(1);

      // 3) 累计退款超过原实付被拒；数据库触发器也兜底同一上限。
      // 先补一笔 500 的实付，使“当前净已付”大于“本笔原实付剩余可退”，
      // 从而单独验证按执行事实累计的上限。
      const secondExecutionId = randomUUID();
      await prisma.paymentExecution.create({
        data: {
          id: secondExecutionId, idempotencyKey: `exec-refund-second-${fixture.prefix}`,
          paymentRequestId: fixture.refundPaymentId, paymentSubjectType: "our_company",
          companyEntityIdSnapshot: randomUUID(), companyEntityNameSnapshot: "我方公司",
          companyEntityCreditCodeSnapshot: "91350000TEST400000",
          amountCents: 50000n, paidAt: new Date("2026-11-02T00:00:00.000Z"), executedByUserId: fixture.staffUserId
        }
      });
      await prisma.paymentRequest.update({ where: { id: fixture.refundPaymentId }, data: { paidAmountCents: 130000n, status: "paid" } });
      await expect(refunds.recordRefund(fixture.refundPaymentId, fixture.refundExecutionId, fixture.staffUserId, {
        amountCents: "90000",
        receivedAt: "2026-11-21",
        reason: "重复退款测试",
        idempotencyKey: randomUUID()
      })).rejects.toThrow("累计退款");
      await expect(prisma.paymentExecutionRefund.create({
        data: {
          idempotencyKey: randomUUID(),
          paymentExecutionId: fixture.refundExecutionId,
          paymentRequestId: fixture.refundPaymentId,
          projectId: fixture.projectId,
          amountCents: 90000n,
          receivedAt: new Date("2026-11-21T00:00:00.000Z"),
          reason: "数据库兜底测试",
          recordedByUserId: fixture.staffUserId,
          payloadFingerprint: "f".repeat(64)
        }
      })).rejects.toThrow();
      expect(await prisma.paymentExecutionRefund.count({ where: { paymentExecutionId: fixture.refundExecutionId } })).toBe(1);

      // 4) 实付更正：员工发起，财务主管确认，原实付不改写，净已付 1000→800。
      const requested = await corrections.request(
        fixture.correctionPaymentId,
        fixture.correctionExecutionId,
        fixture.staffUserId,
        {
          correctedAmountCents: "80000",
          correctedPaidAt: "2026-11-02",
          correctionReason: "原登记金额多记 200",
          idempotencyKey: randomUUID()
        }
      );
      expect(requested).toMatchObject({ status: "pending_confirm", originalAmountCents: "100000", correctedAmountCents: "80000", amountDeltaCents: "-20000" });
      const confirmed = await corrections.confirm(requested.correctionId, fixture.directorUserId, {
        confirmationPassword: "current-password",
        idempotencyKey: randomUUID(),
        reviewNote: "核对银行流水后确认"
      });
      expect(confirmed).toMatchObject({ status: "confirmed", netPaidCents: "80000" });
      const correctionPayment = await prisma.paymentRequest.findUniqueOrThrow({ where: { id: fixture.correctionPaymentId } });
      expect(correctionPayment.paidAmountCents).toBe(80000n);
      const untouchedExecution = await prisma.paymentExecution.findUniqueOrThrow({ where: { id: fixture.correctionExecutionId } });
      expect(untouchedExecution.amountCents).toBe(100000n);
      const stored = await prisma.paymentExecutionCorrection.findUniqueOrThrow({ where: { id: requested.correctionId } });
      expect(stored.originalSnapshot).toMatchObject({ entryKind: "original", amountCents: "100000" });
      expect(stored.reversalSnapshot).toMatchObject({ entryKind: "reversal", amountCents: "100000" });
      expect(stored.correctionSnapshot).toMatchObject({ entryKind: "correction", amountCents: "80000" });
      expect(await prisma.paymentExecutionCorrection.count({ where: { paymentRequestId: fixture.correctionPaymentId, status: "confirmed" } })).toBe(1);

      // PAY-14：第二次确认填写的是本笔正确金额，历史事实和审计仍保留。
      const repeatPaymentId = randomUUID();
      const repeatExecutionId = randomUUID();
      await prisma.paymentRequest.create({ data: {
        id: repeatPaymentId, projectId: fixture.projectId, contractId: fixture.correctionContractId,
        contractVersionId: randomUUID(), paymentTermsVersionId: randomUUID(), code: `PAY-REPEAT-${fixture.prefix}`,
        status: "paid", requestedAmountCents: 10000n, approvedAmountCents: 10000n, paidAmountCents: 10000n,
        sourceType: "signed_settlement", signedSettlementId: null
      } });
      await prisma.paymentExecution.create({ data: {
        id: repeatExecutionId, paymentRequestId: repeatPaymentId, amountCents: 10000n,
        idempotencyKey: randomUUID(), paymentSubjectType: "our_company", companyEntityIdSnapshot: randomUUID(),
        companyEntityNameSnapshot: "我方公司", companyEntityCreditCodeSnapshot: "91350000TEST400000",
        paidAt: new Date("2026-11-01T00:00:00.000Z"), executedByUserId: fixture.staffUserId
      } });
      const repeatConfirmations = [];
      for (const amount of ["6000", "8000"]) {
        const requestKey = randomUUID(), confirmationKey = randomUUID();
        const input = { correctedAmountCents: amount, correctedPaidAt: "2026-11-02", correctionReason: `核对后更正为${amount}分`, idempotencyKey: requestKey };
        const next = await corrections.request(repeatPaymentId, repeatExecutionId, fixture.staffUserId, input);
        {
          const saved = await prisma.paymentExecutionCorrection.findUniqueOrThrow({ where: { id: next.correctionId } });
          const storedDay = saved.correctedPaidAt.toISOString().slice(0, 10);
          if (storedDay !== "2026-11-02") {
            throw new Error(storedDay === "2026-11-01" ? "JG400_DATE_COLUMN_PREVIOUS_DAY" : "JG400_DATE_COLUMN_OTHER_MISMATCH");
          }
          if (next.correctedPaidAt !== "2026-11-02") throw new Error("JG400_DATE_VIEW_MISMATCH");
          expect(saved.correctionSnapshot).toMatchObject({ paidAt: "2026-11-02" });
        }
        const confirmation = await corrections.confirm(next.correctionId, fixture.directorUserId, { confirmationPassword: "current-password", idempotencyKey: confirmationKey });
        expect((await corrections.request(repeatPaymentId, repeatExecutionId, fixture.staffUserId, input)).idempotent).toBe(true);
        expect((await corrections.confirm(next.correctionId, fixture.directorUserId, { confirmationPassword: "current-password", idempotencyKey: confirmationKey })).idempotent).toBe(true);
        repeatConfirmations.push(confirmation);
      }
      const repeatRows = await prisma.paymentExecutionCorrection.findMany({ where: { paymentExecutionId: repeatExecutionId }, orderBy: { createdAt: "asc" } });
      expect(repeatRows).toHaveLength(2);
      expect(repeatRows.map(row => row.status)).toEqual(["confirmed", "confirmed"]);
      expect(repeatRows.map(row => row.originalAmountCents)).toEqual([10000n, 6000n]);
      expect(repeatRows.map(row => row.amountDeltaCents)).toEqual([-4000n, 2000n]);
      expect(await prisma.auditLog.count({ where: { businessType: "payment_request", businessId: repeatPaymentId, action: "payment.execution.correction.request" } })).toBe(2);
      expect(await prisma.auditLog.count({ where: { businessType: "payment_request", businessId: repeatPaymentId, action: "payment.execution.correction.confirm" } })).toBe(2);
      expect((await prisma.paymentExecution.findUniqueOrThrow({ where: { id: repeatExecutionId } })).amountCents).toBe(10000n);
      expect(repeatConfirmations.map(row => row.netPaidCents)).toEqual(["6000", "8000"]);
      expect(await prisma.paymentRequest.findUniqueOrThrow({ where: { id: repeatPaymentId } })).toMatchObject({ paidAmountCents: 8000n, status: "partially_paid" });
      await expect(corrections.request(repeatPaymentId, repeatExecutionId, fixture.staffUserId, {
        correctedAmountCents: "8000", correctedPaidAt: "2026-11-02", correctionReason: "核对", idempotencyKey: randomUUID()
      })).rejects.toThrow("无需更正");
      const dateOnly = await corrections.request(repeatPaymentId, repeatExecutionId, fixture.staffUserId, {
        correctedAmountCents: "8000", correctedPaidAt: "2026-11-03", correctionReason: "更正付款日期", idempotencyKey: randomUUID()
      });
      expect(dateOnly.amountDeltaCents).toBe("0");
      expect((await corrections.confirm(dateOnly.correctionId, fixture.directorUserId, {
        confirmationPassword: "current-password", idempotencyKey: randomUUID()
      })).netPaidCents).toBe("8000");
      for (const amount of ["10000", "8000"]) {
        const cycle = await corrections.request(repeatPaymentId, repeatExecutionId, fixture.staffUserId, {
          correctedAmountCents: amount, correctedPaidAt: "2026-11-03", correctionReason: "复核回环", idempotencyKey: randomUUID()
        });
        expect((await corrections.confirm(cycle.correctionId, fixture.directorUserId, {
          confirmationPassword: "current-password", idempotencyKey: randomUUID()
        })).netPaidCents).toBe(amount);
      }
      // 旧版本的待确认快照没有新字段，但其前态仍可由已确认事实证明。
      const legacy = await prisma.paymentExecutionCorrection.create({ data: {
        idempotencyKey: randomUUID(), paymentExecutionId: repeatExecutionId, paymentRequestId: repeatPaymentId,
        projectId: fixture.projectId, correctionReason: "历史待确认", originalAmountCents: 8000n,
        correctedAmountCents: 7000n, amountDeltaCents: -1000n, originalPaidAt: new Date("2026-11-03"),
        correctedPaidAt: new Date("2026-11-03"), originalSnapshot: { paidAt: "2026-11-03" }, reversalSnapshot: { paidAt: "2026-11-03" }, correctionSnapshot: { paidAt: "2026-11-03" },
        requestedByUserId: fixture.staffUserId, payloadFingerprint: "a".repeat(64)
      } });
      expect((await corrections.confirm(legacy.id, fixture.directorUserId, {
        confirmationPassword: "current-password", idempotencyKey: randomUUID()
      })).netPaidCents).toBe("7000");
      const stale = await prisma.paymentExecutionCorrection.create({ data: {
        idempotencyKey: randomUUID(), paymentExecutionId: repeatExecutionId, paymentRequestId: repeatPaymentId,
        projectId: fixture.projectId, correctionReason: "历史待确认前态不符", originalAmountCents: 8000n,
        correctedAmountCents: 6000n, amountDeltaCents: -2000n, originalPaidAt: new Date("2026-11-03"),
        correctedPaidAt: new Date("2026-11-03"), originalSnapshot: { paidAt: "2026-11-03" }, reversalSnapshot: { paidAt: "2026-11-03" }, correctionSnapshot: { paidAt: "2026-11-03" },
        requestedByUserId: fixture.staffUserId, payloadFingerprint: "b".repeat(64)
      } });
      await expect(corrections.confirm(stale.id, fixture.directorUserId, {
        confirmationPassword: "current-password", idempotencyKey: randomUUID()
      })).rejects.toThrow("前态已变化");
      const unclearExecutionId = randomUUID();
      const unclearVoucher = await prisma.fileObject.create({ data: {
        bucket: "private-local", objectKey: `issue400/${fixture.prefix}/${randomUUID()}.pdf`,
        originalName: "历史付款凭证.pdf", mimeType: "application/pdf", sizeBytes: 128,
        uploadedByUserId: fixture.staffUserId, contentSha256: "a".repeat(64), storageStatus: "active"
      } });
      await prisma.paymentExecution.create({ data: {
        id: unclearExecutionId, paymentRequestId: repeatPaymentId, amountCents: 10000n,
        idempotencyKey: randomUUID(), paymentSubjectType: "our_company", companyEntityIdSnapshot: randomUUID(),
        companyEntityNameSnapshot: "我方公司", companyEntityCreditCodeSnapshot: "91350000TEST400000",
        paidAt: new Date("2026-11-01T00:00:00.000Z"), executedByUserId: fixture.staffUserId, voucherFileId: unclearVoucher.id
      } });
      const unclear = await prisma.paymentExecutionCorrection.create({ data: {
        idempotencyKey: randomUUID(), paymentExecutionId: unclearExecutionId, paymentRequestId: repeatPaymentId,
        projectId: fixture.projectId, correctionReason: "历史日期不一致", originalAmountCents: 10000n,
        correctedAmountCents: 6000n, amountDeltaCents: -4000n, originalPaidAt: new Date("2026-11-01"),
        correctedPaidAt: new Date("2026-11-01T16:00:00.000Z"), originalSnapshot: { paidAt: "2026-11-01" },
        reversalSnapshot: { paidAt: "2026-11-01" }, correctionSnapshot: { paidAt: "2026-11-02" },
        requestedByUserId: fixture.staffUserId, payloadFingerprint: "c".repeat(64)
      } });
      await expect(corrections.confirm(unclear.id, fixture.directorUserId, {
        confirmationPassword: "current-password", idempotencyKey: randomUUID()
      })).rejects.toThrow("日期与快照不一致");
      const confirmedVoucher = await prisma.fileObject.create({ data: {
        bucket: "private-local", objectKey: `issue400/${fixture.prefix}/${randomUUID()}.pdf`,
        originalName: "历史付款凭证.pdf", mimeType: "application/pdf", sizeBytes: 128,
        uploadedByUserId: fixture.staffUserId, contentSha256: "a".repeat(64), storageStatus: "active"
      } });
      const confirmedExecution = await prisma.paymentExecution.create({ data: {
        paymentRequestId: repeatPaymentId, amountCents: 10000n, idempotencyKey: randomUUID(),
        paymentSubjectType: "our_company", companyEntityIdSnapshot: randomUUID(), companyEntityNameSnapshot: "我方公司",
        companyEntityCreditCodeSnapshot: "91350000TEST400000", paidAt: new Date("2026-11-01T00:00:00.000Z"),
        executedByUserId: fixture.staffUserId, voucherFileId: confirmedVoucher.id
      } });
      await prisma.paymentExecutionCorrection.create({ data: {
        idempotencyKey: randomUUID(), paymentExecutionId: confirmedExecution.id, paymentRequestId: repeatPaymentId,
        projectId: fixture.projectId, status: "confirmed", correctionReason: "历史确认日期不一致",
        originalAmountCents: 10000n, correctedAmountCents: 6000n, amountDeltaCents: -4000n,
        originalPaidAt: new Date("2026-11-01"), correctedPaidAt: new Date("2026-11-01T16:00:00.000Z"),
        originalSnapshot: { paidAt: "2026-11-01" }, reversalSnapshot: { paidAt: "2026-11-01" },
        correctionSnapshot: { paidAt: "2026-11-02" }, requestedByUserId: fixture.staffUserId,
        confirmedByUserId: fixture.directorUserId, confirmedAt: new Date(), confirmationKey: randomUUID(),
        payloadFingerprint: "d".repeat(64)
      } });
      await expect(corrections.request(repeatPaymentId, confirmedExecution.id, fixture.staffUserId, {
        correctedAmountCents: "8000", correctedPaidAt: "2026-11-03", correctionReason: "核对历史日期", idempotencyKey: randomUUID()
      })).rejects.toThrow("日期与快照不一致");

      // 5) 财务主管本人发起、本人确认：必须填写自审原因。
      const selfRequested = await corrections.request(
        fixture.selfReviewPaymentId,
        fixture.selfReviewExecutionId,
        fixture.directorUserId,
        {
          correctedAmountCents: "80000",
          correctedPaidAt: "2026-11-02",
          correctionReason: "主管本人更正",
          idempotencyKey: randomUUID()
        }
      );
      await expect(corrections.confirm(selfRequested.correctionId, fixture.directorUserId, {
        confirmationPassword: "current-password",
        idempotencyKey: randomUUID()
      })).rejects.toThrow("自审原因");
      const selfConfirmed = await corrections.confirm(selfRequested.correctionId, fixture.directorUserId, {
        confirmationPassword: "current-password",
        idempotencyKey: randomUUID(),
        selfReviewReason: "本人核对原付款凭证后自审"
      });
      expect(selfConfirmed).toMatchObject({ status: "confirmed", netPaidCents: "80000" });
      // 同键重试确认回放，不生成第二份补偿。
      const replayConfirmed = await corrections.confirm(selfRequested.correctionId, fixture.directorUserId, {
        confirmationPassword: "current-password",
        idempotencyKey: (await prisma.paymentExecutionCorrection.findUniqueOrThrow({ where: { id: selfRequested.correctionId } })).confirmationKey!
      });
      expect(replayConfirmed.idempotent).toBe(true);
    } finally {
      await prisma.$disconnect();
    }
  });
});

function assertDedicatedDatabase() {
  const url = process.env.ISSUE400_FINANCIAL_CORRECTION_DATABASE_URL;
  assert.ok(url, "缺少 ISSUE400_FINANCIAL_CORRECTION_DATABASE_URL");
  assert.match(url, /^postgresql:\/\/[^/]+\/jiangkong_issue400_[a-z_]+(\?.*)?$/u);
  return url;
}

async function readAvailableBalance(prisma: PrismaClient, accountId: string) {
  const current = await prisma.fundAccountBalanceRegistration.findFirstOrThrow({
    where: { accountId, status: "confirmed" },
    orderBy: { version: "desc" },
    include: { sources: true }
  });
  const available = await availableRegisteredBalance(prisma as never, current);
  return BigInt(available.balanceYuan!.times(100).toFixed(0));
}

async function countCostImpacts(prisma: PrismaClient) {
  return prisma.operatingImpactEntry.count({ where: { impactKind: "confirmed_cost" } });
}

async function seedFixture(prisma: PrismaClient) {
  const prefix = randomUUID().slice(0, 8);
  const projectId = randomUUID();
  const staffUserId = randomUUID();
  const directorUserId = randomUUID();
  const accountId = randomUUID();
  const openingId = randomUUID();
  const sourceBatchId = randomUUID();
  const financeStaffPositionId = randomUUID();
  const financeDirectorPositionId = randomUUID();
  await prisma.project.create({ data: { id: projectId, code: `P400-${prefix}`, name: `#400 真库项目 ${prefix}` } });
  await prisma.user.createMany({ data: [{ id: staffUserId, name: "财务经办" }, { id: directorUserId, name: "财务主管" }] });
  await prisma.position.createMany({
    data: [
      { id: financeStaffPositionId, key: `finance_staff`, name: "财务人员" },
      { id: financeDirectorPositionId, key: `finance_director`, name: "财务主管" }
    ]
  });
  await prisma.userPosition.createMany({
    data: [
      { userId: staffUserId, positionId: financeStaffPositionId },
      { userId: directorUserId, positionId: financeDirectorPositionId }
    ]
  });
  await prisma.registeredFundAccount.create({
    data: { id: accountId, scopeKey: "public_cash", kind: "public_cash" }
  });
  await prisma.fundAccountBalanceRegistration.create({
    data: {
      id: openingId, accountId, version: 1, kind: "opening", status: "confirmed",
      balanceYuan: 5000, asOfDate: "2026-11-01", evidenceReference: `OPEN-${prefix}`,
      reconciliationNote: "真库期初", reason: "真库期初", idempotencyKey: `opening-${prefix}`,
      payloadFingerprint: "a".repeat(64), createdByUserId: staffUserId,
      confirmedByUserId: staffUserId, confirmedAt: new Date("2026-11-01T00:00:00.000Z")
    }
  });
  await prisma.fundAccountSourceBatch.create({
    data: {
      id: sourceBatchId, registrationId: openingId, lineNo: 1, amountYuan: 5000,
      sourceStatus: "known", sourceName: "期初", projectStatus: "project", projectId
    }
  });
  const refundContractId = randomUUID();
  const correctionContractId = randomUUID();
  const selfReviewContractId = randomUUID();
  await prisma.signedContractSettlement.createMany({
    data: [
      { id: randomUUID(), projectId, contractKind: "downstream", contractId: refundContractId, ownerUserId: staffUserId, number: `SS-REFUND-${prefix}`, amountYuan: 1000, state: "confirmed", confirmationNo: 1n, reviewedAt: new Date("2026-11-01T00:00:00.000Z"), reviewedByUserId: directorUserId },
      { id: randomUUID(), projectId, contractKind: "downstream", contractId: correctionContractId, ownerUserId: staffUserId, number: `SS-CORR-${prefix}`, amountYuan: 1000, state: "confirmed", confirmationNo: 2n, reviewedAt: new Date("2026-11-01T00:00:00.000Z"), reviewedByUserId: directorUserId },
      { id: randomUUID(), projectId, contractKind: "downstream", contractId: selfReviewContractId, ownerUserId: staffUserId, number: `SS-SELF-${prefix}`, amountYuan: 1000, state: "confirmed", confirmationNo: 3n, reviewedAt: new Date("2026-11-01T00:00:00.000Z"), reviewedByUserId: directorUserId }
    ]
  });
  const refundPaymentId = randomUUID();
  const correctionPaymentId = randomUUID();
  const selfReviewPaymentId = randomUUID();
  await prisma.paymentRequest.createMany({
    data: [
      { id: refundPaymentId, projectId, contractId: refundContractId, contractVersionId: randomUUID(), paymentTermsVersionId: randomUUID(), code: `PAY-REFUND-${prefix}`, status: "paid", requestedAmountCents: 80000n, approvedAmountCents: 80000n, paidAmountCents: 100000n, sourceType: "signed_settlement", signedSettlementId: null },
      { id: correctionPaymentId, projectId, contractId: correctionContractId, contractVersionId: randomUUID(), paymentTermsVersionId: randomUUID(), code: `PAY-CORR-${prefix}`, status: "paid", requestedAmountCents: 100000n, approvedAmountCents: 100000n, paidAmountCents: 100000n, sourceType: "signed_settlement", signedSettlementId: null },
      { id: selfReviewPaymentId, projectId, contractId: selfReviewContractId, contractVersionId: randomUUID(), paymentTermsVersionId: randomUUID(), code: `PAY-SELF-${prefix}`, status: "paid", requestedAmountCents: 100000n, approvedAmountCents: 100000n, paidAmountCents: 100000n, sourceType: "signed_settlement", signedSettlementId: null }
    ]
  });
  const refundExecutionId = randomUUID();
  const correctionExecutionId = randomUUID();
  const selfReviewExecutionId = randomUUID();
  const executions = [
    { id: refundExecutionId, paymentRequestId: refundPaymentId, amountCents: 100000n, idempotencyKey: `exec-refund-${prefix}` },
    { id: correctionExecutionId, paymentRequestId: correctionPaymentId, amountCents: 100000n, idempotencyKey: `exec-corr-${prefix}` },
    { id: selfReviewExecutionId, paymentRequestId: selfReviewPaymentId, amountCents: 100000n, idempotencyKey: `exec-self-${prefix}` }
  ];
  for (const execution of executions) {
    await prisma.paymentExecution.create({
      data: {
        ...execution,
        paymentSubjectType: "our_company",
        companyEntityIdSnapshot: randomUUID(),
        companyEntityNameSnapshot: "我方公司",
        companyEntityCreditCodeSnapshot: "91350000TEST400000",
        paidAt: new Date("2026-11-01T00:00:00.000Z"),
        executedByUserId: staffUserId
      }
    });
    await prisma.registeredPaymentFunding.create({
      data: {
        executionId: execution.id, accountId, balanceRegistrationId: openingId,
        actualPayerKind: "public_cash", actualPayerId: "public_cash", actualPayerSnapshot: { kind: "public_cash" },
        openingTreatment: "included", openingReason: "真库测试", openingEvidence: "真库测试",
        payloadFingerprint: "b".repeat(64)
      }
    });
    await prisma.registeredFundPaymentAllocation.create({
      data: { id: randomUUID(), executionId: execution.id, accountId, sourceBatchId, amountCents: execution.amountCents }
    });
  }
  return { prefix, projectId, staffUserId, directorUserId, accountId, refundContractId, correctionContractId, selfReviewContractId, refundPaymentId, correctionPaymentId, selfReviewPaymentId, refundExecutionId, correctionExecutionId, selfReviewExecutionId };
}
