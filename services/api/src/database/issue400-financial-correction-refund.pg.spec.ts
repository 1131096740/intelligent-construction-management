import { createHash, randomUUID } from "node:crypto";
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
      // 旧版本待确认事实沿用当时的三段快照及请求指纹。
      const repeatExecution = await prisma.paymentExecution.findUniqueOrThrow({ where: { id: repeatExecutionId } });
      const legacyReason = "历史待确认";
      const legacyFingerprint = createHash("sha256").update(JSON.stringify({
        kind: "correction-request", paymentId: repeatPaymentId, executionId: repeatExecutionId,
        actorUserId: fixture.staffUserId, correctedAmountCents: "7000", correctedPaidAt: "2026-11-03", correctionReason: legacyReason
      }), "utf8").digest("hex");
      const legacy = await prisma.paymentExecutionCorrection.create({ data: {
        idempotencyKey: randomUUID(), paymentExecutionId: repeatExecutionId, paymentRequestId: repeatPaymentId,
        projectId: fixture.projectId, correctionReason: "历史待确认", originalAmountCents: 8000n,
        correctedAmountCents: 7000n, amountDeltaCents: -1000n, originalPaidAt: new Date("2026-11-03"),
        correctedPaidAt: new Date("2026-11-03"), originalSnapshot: { entryKind: "original", executionId: repeatExecutionId, paymentRequestId: repeatPaymentId, projectId: fixture.projectId, amountCents: "8000", paidAt: "2026-11-03", executedByUserId: repeatExecution.executedByUserId, companyEntityIdSnapshot: repeatExecution.companyEntityIdSnapshot, fundingAccountId: null, correctionOf: null },
        reversalSnapshot: { entryKind: "reversal", executionId: repeatExecutionId, paymentRequestId: repeatPaymentId, amountCents: "8000", paidAt: "2026-11-03", reason: legacyReason, adjusts: "original" },
        correctionSnapshot: { entryKind: "correction", executionId: repeatExecutionId, paymentRequestId: repeatPaymentId, amountCents: "7000", paidAt: "2026-11-03", reason: legacyReason, adjusts: "original" },
        requestedByUserId: fixture.staffUserId, payloadFingerprint: legacyFingerprint
      } });
      // 模拟旧应用时钟领先：当前资金上限必须计入已确认事实，历史投影则明确拒绝不可靠时间。
      await expect(prisma.$transaction(async tx => {
        const [{ future }] = await tx.$queryRaw<Array<{ future: Date }>>`SELECT clock_timestamp() + interval '1 minute' AS future`;
        await tx.paymentExecutionCorrection.update({ where: { id: legacy.id }, data: {
          status: "confirmed", confirmedByUserId: fixture.directorUserId,
          confirmedAt: future, confirmationKey: randomUUID()
        } });
        const current = await tx.$queryRaw<Array<{ effective_amount: bigint }>>`
          SELECT effective_amount FROM public.jg_read_payment_refund_capacity_v1(${repeatPaymentId}, ${repeatExecutionId})
        `;
        expect(current[0].effective_amount).toBe(7000n);
        await tx.$queryRaw`SELECT * FROM public.jg_read_payment_projection_corrections_v1(${fixture.projectId}, ARRAY[${repeatExecutionId}]::text[], clock_timestamp())`;
      })).rejects.toThrow("payment_correction_history_requires_review");
      await expect(prisma.$transaction(async tx => {
        const [{ future }] = await tx.$queryRaw<Array<{ future: Date }>>`SELECT clock_timestamp() + interval '1 minute' AS future`;
        await tx.paymentExecutionCorrection.update({ where: { id: legacy.id }, data: {
          status: "confirmed", confirmedByUserId: fixture.directorUserId, confirmedAt: future, confirmationKey: randomUUID()
        } });
        await tx.paymentExecutionRefund.create({ data: {
          idempotencyKey: randomUUID(), paymentExecutionId: repeatExecutionId, paymentRequestId: repeatPaymentId,
          projectId: fixture.projectId, amountCents: 7001n, receivedAt: new Date("2026-11-20T00:00:00.000Z"),
          reason: "时钟偏差下的退款上限", recordedByUserId: fixture.staffUserId, payloadFingerprint: "e".repeat(64)
        } });
      })).rejects.toThrow("payment_execution_refund_cap_exceeded");
      // 旧应用时钟落后：审计证明确认事务在水位之后开始时，不能将该更正算进历史。
      await expect(prisma.$transaction(async tx => {
        const [{ before, after }] = await tx.$queryRaw<Array<{ before: Date; after: Date }>>`
          SELECT clock_timestamp() - interval '1 minute' AS before, clock_timestamp() + interval '1 minute' AS after
        `;
        const key = randomUUID();
        await tx.paymentExecutionCorrection.update({ where: { id: legacy.id }, data: {
          status: "confirmed", confirmedByUserId: fixture.directorUserId, confirmedAt: before, confirmationKey: key
        } });
        await tx.auditLog.create({ data: { actorUserId: fixture.directorUserId, action: "payment.execution.correction.confirm",
          businessType: "payment_request", businessId: repeatPaymentId, createdAt: after,
          metadata: { correctionId: legacy.id, executionId: repeatExecutionId, confirmationKey: key } } });
        const rows = await tx.$queryRaw<Array<{ correction_id: string }>>`
          SELECT correction_id FROM public.jg_read_payment_projection_corrections_v1(${fixture.projectId}, ARRAY[${repeatExecutionId}]::text[], clock_timestamp())
        `;
        expect(rows.some(row => row.correction_id === legacy.id)).toBe(false);
        throw new Error("ROLLBACK_CLOCK_SKEW_FIXTURE");
      })).rejects.toThrow("ROLLBACK_CLOCK_SKEW_FIXTURE");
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
      // 旧退款 DATE 与审计输入日不一致时不得猜测或静默修改。
      const oldRefund = await prisma.paymentExecutionRefund.create({ data: {
        idempotencyKey: randomUUID(), paymentExecutionId: unclearExecutionId, paymentRequestId: repeatPaymentId,
        projectId: fixture.projectId, amountCents: 100n, receivedAt: new Date("2026-11-19"),
        reason: "历史退款日期偏移", recordedByUserId: fixture.staffUserId, payloadFingerprint: "e".repeat(64)
      } });
      await prisma.auditLog.create({ data: { actorUserId: fixture.staffUserId, action: "payment.execution.refund",
        businessType: "payment_request", businessId: repeatPaymentId, metadata: {
          refundId: oldRefund.id, executionId: unclearExecutionId, amountCents: "100", receivedAt: "2026-11-20"
        } } });
      await expect(refunds.capability(repeatPaymentId, fixture.staffUserId)).rejects.toThrow("日期待核对");

      // 同一申请的另一笔付款不能掩盖本笔有效实付的退款上限。
      const capPaymentId = randomUUID();
      const capExecutionId = randomUUID();
      await prisma.paymentRequest.create({ data: {
        id: capPaymentId, projectId: fixture.projectId, contractId: fixture.correctionContractId,
        contractVersionId: randomUUID(), paymentTermsVersionId: randomUUID(), code: `PAY-CAP-${fixture.prefix}`,
        status: "paid", requestedAmountCents: 20000n, approvedAmountCents: 20000n, paidAmountCents: 20000n,
        sourceType: "signed_settlement", signedSettlementId: null
      } });
      for (const id of [capExecutionId, randomUUID()]) await prisma.paymentExecution.create({ data: {
        id, paymentRequestId: capPaymentId, amountCents: 10000n, idempotencyKey: randomUUID(),
        paymentSubjectType: "our_company", companyEntityIdSnapshot: randomUUID(),
        companyEntityNameSnapshot: "我方公司", companyEntityCreditCodeSnapshot: "91350000TEST400000",
        paidAt: new Date("2026-11-01T00:00:00.000Z"), executedByUserId: fixture.staffUserId
      } });
      const capCorrection = await corrections.request(capPaymentId, capExecutionId, fixture.staffUserId, {
        correctedAmountCents: "4000", correctedPaidAt: "2026-11-02", correctionReason: "核对有效实付", idempotencyKey: randomUUID()
      });
      await corrections.confirm(capCorrection.correctionId, fixture.directorUserId, {
        confirmationPassword: "current-password", idempotencyKey: randomUUID()
      });
      expect((await refunds.capability(capPaymentId, fixture.staffUserId)).executions)
        .toContainEqual(expect.objectContaining({ executionId: capExecutionId, amountCents: "10000", refundableCents: "4000" }));
      const capInput = { receivedAt: "2026-11-20", reason: "核对退款上限", accountId: fixture.accountId, idempotencyKey: randomUUID() };
      await expect(prisma.paymentExecutionRefund.create({ data: {
        idempotencyKey: randomUUID(), paymentExecutionId: capExecutionId, paymentRequestId: capPaymentId,
        projectId: fixture.projectId, amountCents: 4001n, receivedAt: new Date("2026-11-20T00:00:00.000Z"),
        reason: "数据库有效实付上限", recordedByUserId: fixture.staffUserId, payloadFingerprint: "e".repeat(64)
      } })).rejects.toThrow("payment_execution_refund_cap_exceeded");
      await expect(refunds.recordRefund(capPaymentId, capExecutionId, fixture.staffUserId, {
        ...capInput, amountCents: "4001"
      })).rejects.toThrow();
      expect(await prisma.paymentExecutionRefund.count({ where: { paymentExecutionId: capExecutionId } })).toBe(0);
      const belowRefund = await corrections.request(capPaymentId, capExecutionId, fixture.staffUserId, {
        correctedAmountCents: "3999", correctedPaidAt: "2026-11-02", correctionReason: "不得低于已退", idempotencyKey: randomUUID()
      });
      const effectiveCapRefund = await refunds.recordRefund(capPaymentId, capExecutionId, fixture.staffUserId, { ...capInput, amountCents: "4000" });
      expect(effectiveCapRefund.netPaidCents).toBe("10000");
      expect((await refunds.capability(capPaymentId, fixture.staffUserId)).executions)
        .toContainEqual(expect.objectContaining({ executionId: capExecutionId, amountCents: "10000", refundableCents: "0" }));
      expect((await refunds.recordRefund(capPaymentId, capExecutionId, fixture.staffUserId, { ...capInput, amountCents: "4000" })).idempotent).toBe(true);
      await expect(prisma.paymentExecutionCorrection.update({ where: { id: belowRefund.correctionId }, data: {
        status: "confirmed", confirmedByUserId: fixture.directorUserId, confirmedAt: new Date(), confirmationKey: randomUUID()
      } })).rejects.toThrow("payment_correction_below_refunded");
      await expect(corrections.confirm(belowRefund.correctionId, fixture.directorUserId, {
        confirmationPassword: "current-password", idempotencyKey: randomUUID()
      })).rejects.toThrow();
      expect((await prisma.paymentExecutionCorrection.findUniqueOrThrow({ where: { id: belowRefund.correctionId } })).status).toBe("pending_confirm");
      expect((await prisma.paymentExecution.findUniqueOrThrow({ where: { id: capExecutionId } })).amountCents).toBe(10000n);

      // 上调后可以超过原始金额退款，但不能超过更正后的有效金额。
      const raisedPaymentId = randomUUID();
      const raisedExecutionId = randomUUID();
      await prisma.paymentRequest.create({ data: {
        id: raisedPaymentId, projectId: fixture.projectId, contractId: fixture.correctionContractId,
        contractVersionId: randomUUID(), paymentTermsVersionId: randomUUID(), code: `PAY-RAISE-${fixture.prefix}`,
        status: "partially_paid", requestedAmountCents: 25000n, approvedAmountCents: 25000n, paidAmountCents: 20000n,
        sourceType: "signed_settlement", signedSettlementId: null
      } });
      for (const id of [raisedExecutionId, randomUUID()]) await prisma.paymentExecution.create({ data: {
        id, paymentRequestId: raisedPaymentId, amountCents: 10000n, idempotencyKey: randomUUID(),
        paymentSubjectType: "our_company", companyEntityIdSnapshot: randomUUID(),
        companyEntityNameSnapshot: "我方公司", companyEntityCreditCodeSnapshot: "91350000TEST400000",
        paidAt: new Date("2026-11-01T00:00:00.000Z"), executedByUserId: fixture.staffUserId
      } });
      const raised = await corrections.request(raisedPaymentId, raisedExecutionId, fixture.staffUserId, {
        correctedAmountCents: "15000", correctedPaidAt: "2026-11-02", correctionReason: "核对上调实付", idempotencyKey: randomUUID()
      });
      await corrections.confirm(raised.correctionId, fixture.directorUserId, {
        confirmationPassword: "current-password", idempotencyKey: randomUUID()
      });
      expect((await refunds.capability(raisedPaymentId, fixture.staffUserId)).executions)
        .toContainEqual(expect.objectContaining({ executionId: raisedExecutionId, amountCents: "10000", refundableCents: "15000" }));
      await expect(refunds.recordRefund(raisedPaymentId, raisedExecutionId, fixture.staffUserId, {
        amountCents: "100", receivedAt: "2026-11-01", reason: "退款日期早于有效付款", accountId: fixture.accountId, idempotencyKey: randomUUID()
      })).rejects.toThrow("退款到账日期不能早于更正后的付款日期");
      expect(await prisma.paymentExecutionRefund.count({ where: { paymentExecutionId: raisedExecutionId } })).toBe(0);
      const raisedRefund = await refunds.recordRefund(raisedPaymentId, raisedExecutionId, fixture.staffUserId, {
        amountCents: "12000", receivedAt: "2026-11-20", reason: "上调后的退款", accountId: fixture.accountId, idempotencyKey: randomUUID()
      });
      expect(raisedRefund.netPaidCents).toBe("13000");
      expect(raisedRefund.receivedAt).toBe("2026-11-20");
      await expect(corrections.request(raisedPaymentId, raisedExecutionId, fixture.staffUserId, {
        correctedAmountCents: "15000", correctedPaidAt: "2026-11-21", correctionReason: "日期晚于退款", idempotencyKey: randomUUID()
      })).rejects.toThrow("付款日期不能晚于已收到退款的日期");
      expect((await prisma.paymentRequest.findUniqueOrThrow({ where: { id: raisedPaymentId } })).paidAmountCents).toBe(13000n);
      await verifyDirectRefundCorrectionRace(prisma, databaseUrl, fixture, corrections);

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

      // 5) 驳回闭环 + 数据库触发器不可变校验（迁移 #404）
      const toReject = await corrections.request(
        fixture.selfReviewPaymentId,
        fixture.selfReviewExecutionId,
        fixture.staffUserId,
        {
          correctedAmountCents: "75000",
          correctedPaidAt: "2026-11-02",
          correctionReason: "误填金额待驳回",
          idempotencyKey: randomUUID()
        }
      );
      expect(toReject.status).toBe("pending_confirm");
      const rejectKey = randomUUID();
      const rejected = await corrections.reject(toReject.correctionId, fixture.directorUserId, {
        rejectionReason: "与银行回单不一致，驳回重提",
        idempotencyKey: rejectKey
      });
      expect(rejected).toMatchObject({ status: "rejected", rejectionReason: "与银行回单不一致，驳回重提", idempotent: false });
      const rejectedReplay = await corrections.reject(toReject.correctionId, fixture.directorUserId, {
        rejectionReason: "与银行回单不一致，驳回重提",
        idempotencyKey: rejectKey
      });
      expect(rejectedReplay.idempotent).toBe(true);
      // 终态防删改触发器验证：DELETE / rejected->confirmed / confirmed->rejected 全部由 DB 拒绝
      await expect(prisma.paymentExecutionCorrection.delete({ where: { id: toReject.correctionId } })).rejects.toThrow();
      await expect(prisma.paymentExecutionCorrection.update({
        where: { id: toReject.correctionId },
        data: { status: "confirmed", confirmedByUserId: fixture.directorUserId, confirmedAt: new Date(), confirmationKey: randomUUID() }
      })).rejects.toThrow();
      await expect(corrections.reject(selfRequested.correctionId, fixture.directorUserId, {
        rejectionReason: "已确认单不可驳回",
        idempotencyKey: randomUUID()
      })).rejects.toThrow("不能驳回");
      // 驳回后局部唯一索引释放，可重新发起并确认
      const reRequested = await corrections.request(
        fixture.selfReviewPaymentId,
        fixture.selfReviewExecutionId,
        fixture.staffUserId,
        {
          correctedAmountCents: "70000",
          correctedPaidAt: "2026-11-02",
          correctionReason: "按银行回单重新核正",
          idempotencyKey: randomUUID()
        }
      );
      const reConfirmed = await corrections.confirm(reRequested.correctionId, fixture.directorUserId, {
        confirmationPassword: "current-password",
        idempotencyKey: randomUUID()
      });
      expect(reConfirmed).toMatchObject({ status: "confirmed", netPaidCents: "70000" });

      // 6) 期初已含（openingTreatment = 'included'）实付更正不动当前系统资金账户余额
      const includedBalanceBefore = await readAvailableBalance(prisma, fixture.accountId);
      const includedPaymentId = randomUUID();
      const includedExecutionId = randomUUID();
      await prisma.paymentRequest.create({
        data: {
          id: includedPaymentId, projectId: fixture.projectId, contractId: fixture.correctionContractId,
          contractVersionId: randomUUID(), paymentTermsVersionId: randomUUID(), code: `PAY-INC-${fixture.prefix}`,
          status: "paid", requestedAmountCents: 30000n, approvedAmountCents: 30000n, paidAmountCents: 30000n,
          sourceType: "signed_settlement", signedSettlementId: null
        }
      });
      await prisma.paymentExecution.create({
        data: {
          id: includedExecutionId, paymentRequestId: includedPaymentId, amountCents: 30000n,
          idempotencyKey: randomUUID(), paymentSubjectType: "our_company", companyEntityIdSnapshot: fixture.companyId,
          companyEntityNameSnapshot: "真库对公公司", companyEntityCreditCodeSnapshot: "91350000TEST400000",
          paidAt: new Date("2026-10-30T00:00:00.000Z"), executedByUserId: fixture.staffUserId
        }
      });
      await prisma.registeredPaymentFunding.create({
        data: {
          executionId: includedExecutionId, accountId: fixture.accountId, balanceRegistrationId: fixture.openingId,
          actualPayerKind: "participating_company", actualPayerId: fixture.companyId, actualPayerSnapshot: { name: "真库对公公司" },
          openingTreatment: "included", openingReason: "已含期初", openingEvidence: "期初对账单",
          payloadFingerprint: "c".repeat(64)
        }
      });
      const incReq = await corrections.request(includedPaymentId, includedExecutionId, fixture.staffUserId, {
        correctedAmountCents: "25000", correctedPaidAt: "2026-10-30", correctionReason: "核对历史期初金额", idempotencyKey: randomUUID()
      });
      const incConf = await corrections.confirm(incReq.correctionId, fixture.directorUserId, {
        confirmationPassword: "current-password", idempotencyKey: randomUUID()
      });
      expect(incConf).toMatchObject({ status: "confirmed", netPaidCents: "25000", fundRegistrationId: null });
      expect(await readAvailableBalance(prisma, fixture.accountId)).toBe(includedBalanceBefore);

      // 7) 公共现金实付更正：现任保管人（综合部主管）发起，财务主管确认不被保管人校验误拦 403
      const publicCashBefore = await readAvailableBalance(prisma, fixture.publicCashAccountId);
      const pcPaymentId = randomUUID();
      const pcExecutionId = randomUUID();
      await prisma.paymentRequest.create({
        data: {
          id: pcPaymentId, projectId: fixture.projectId, contractId: fixture.correctionContractId,
          contractVersionId: randomUUID(), paymentTermsVersionId: randomUUID(), code: `PAY-PC-${fixture.prefix}`,
          status: "paid", requestedAmountCents: 20000n, approvedAmountCents: 20000n, paidAmountCents: 20000n,
          sourceType: "signed_settlement", signedSettlementId: null
        }
      });
      await prisma.paymentExecution.create({
        data: {
          id: pcExecutionId, paymentRequestId: pcPaymentId, amountCents: 20000n,
          idempotencyKey: randomUUID(), paymentSubjectType: "our_company", companyEntityIdSnapshot: fixture.companyId,
          companyEntityNameSnapshot: "真库对公公司", companyEntityCreditCodeSnapshot: "91350000TEST400000",
          paidAt: new Date("2026-11-02T00:00:00.000Z"), executedByUserId: fixture.keeperUserId
        }
      });
      await prisma.registeredPaymentFunding.create({
        data: {
          executionId: pcExecutionId, accountId: fixture.publicCashAccountId, balanceRegistrationId: fixture.publicCashOpeningId,
          actualPayerKind: "public_cash", actualPayerId: "public_cash", actualPayerSnapshot: { kind: "public_cash" },
          openingTreatment: "not_included", openingReason: "公共现金实付", openingEvidence: "现金收据",
          payloadFingerprint: "d".repeat(64)
        }
      });
      // 出纳无权发起公共现金更正
      await expect(corrections.request(pcPaymentId, pcExecutionId, fixture.staffUserId, {
        correctedAmountCents: "15000", correctedPaidAt: "2026-11-02", correctionReason: "越权公共现金", idempotencyKey: randomUUID()
      })).rejects.toThrow("公共现金");
      // 综合部主管现任保管人发起，财务主管确认成功并回补公共现金余额 5000 分
      const pcReq = await corrections.request(pcPaymentId, pcExecutionId, fixture.keeperUserId, {
        correctedAmountCents: "15000", correctedPaidAt: "2026-11-02", correctionReason: "现金多记 50 元", idempotencyKey: randomUUID()
      });
      const pcConf = await corrections.confirm(pcReq.correctionId, fixture.directorUserId, {
        confirmationPassword: "current-password", idempotencyKey: randomUUID()
      });
      expect(pcConf).toMatchObject({ status: "confirmed", netPaidCents: "15000" });
      assert.ok(pcConf.fundRegistrationId);
      expect(await readAvailableBalance(prisma, fixture.publicCashAccountId)).toBe(publicCashBefore + 5000n);

      // 8) 跨已确认余额盘点（kind='correction'）拦截旧非期初实付金额更正，但允许新退款到账
      const latestAccountReg = await prisma.fundAccountBalanceRegistration.findFirstOrThrow({
        where: { accountId: fixture.accountId },
        orderBy: { version: "desc" }
      });
      const approvalId = randomUUID();
      await prisma.approvalInstance.create({
        data: {
          id: approvalId, flowType: "fund_account_balance_correction", businessType: "fund_account_balance_registration",
          businessId: randomUUID(), applicantUserId: fixture.staffUserId, status: "approved",
          currentNodeIndex: 1, frozenNodes: []
        }
      });
      const balCorrId = randomUUID();
      await prisma.fundAccountBalanceRegistration.create({
        data: {
          id: balCorrId, accountId: fixture.accountId, version: latestAccountReg.version + 1,
          kind: "correction", status: "confirmed", previousRegistrationId: latestAccountReg.id,
          approvalInstanceId: approvalId, balanceYuan: 5000, asOfDate: "2026-11-15",
          evidenceReference: "BANK-RECON-1", reconciliationNote: "盘点定锚", reason: "银行盘点更正",
          idempotencyKey: `bal-corr-${fixture.prefix}`, payloadFingerprint: "e".repeat(64),
          createdByUserId: fixture.staffUserId, confirmedByUserId: fixture.directorUserId,
          confirmedAt: new Date("2026-11-15T00:00:00.000Z")
        }
      });
      await prisma.fundAccountSourceBatch.create({
        data: {
          id: randomUUID(), registrationId: balCorrId, lineNo: 1, amountYuan: 5000,
          sourceStatus: "known", sourceName: "盘点余额", projectStatus: "project", projectId: fixture.projectId
        }
      });
      await expect(corrections.request(fixture.correctionPaymentId, fixture.correctionExecutionId, fixture.staffUserId, {
        correctedAmountCents: "75000", correctedPaidAt: "2026-11-02", correctionReason: "跨盘点调金额", idempotencyKey: randomUUID()
      })).rejects.toThrow("已完成余额盘点更正");
      // 同一盘点后的账户，今日实际收到退款仍可正常入账
      const postReconRefund = await refunds.recordRefund(fixture.correctionPaymentId, fixture.correctionExecutionId, fixture.staffUserId, {
        amountCents: "10000", receivedAt: "2026-11-20", reason: "盘点后新收到退回款", idempotencyKey: randomUUID()
      });
      expect(postReconRefund.amountCents).toBe("10000");
    } finally {
      await prisma.$disconnect();
    }
  });
});

async function verifyDirectRefundCorrectionRace(
  observer: PrismaClient, databaseUrl: string,
  fixture: { projectId: string; correctionContractId: string; prefix: string; staffUserId: string; directorUserId: string },
  corrections: PaymentCorrectionService
) {
  for (const isolationLevel of ["ReadCommitted", "Serializable"] as const) for (const first of ["refund", "correction"] as const) {
    const paymentId = randomUUID(), executionId = randomUUID();
    await observer.paymentRequest.create({ data: {
      id: paymentId, projectId: fixture.projectId, contractId: fixture.correctionContractId,
      contractVersionId: randomUUID(), paymentTermsVersionId: randomUUID(), code: `PAY-RACE-${isolationLevel}-${first}-${fixture.prefix}`,
      status: "partially_paid", requestedAmountCents: 20000n, approvedAmountCents: 20000n, paidAmountCents: 10000n,
      sourceType: "signed_settlement", signedSettlementId: null
    } });
    await observer.paymentExecution.create({ data: {
      id: executionId, paymentRequestId: paymentId, amountCents: 10000n, idempotencyKey: randomUUID(),
      paymentSubjectType: "our_company", companyEntityIdSnapshot: randomUUID(), companyEntityNameSnapshot: "我方公司",
      companyEntityCreditCodeSnapshot: "91350000TEST400000", paidAt: new Date("2026-11-01T00:00:00.000Z"), executedByUserId: fixture.staffUserId
    } });
    const pending = await corrections.request(paymentId, executionId, fixture.staffUserId, {
      correctedAmountCents: "4000", correctedPaidAt: "2026-11-02", correctionReason: "并发核对", idempotencyKey: randomUUID()
    });
    const clients = [0, 1].map(() => new PrismaClient({ datasources: { db: { url: databaseUrl } } }));
    let ready!: () => void, failReady!: (error: unknown) => void, release!: () => void;
    let pidReady!: (pid: number) => void, failPid!: (error: unknown) => void;
    const locked = new Promise<void>((resolve, reject) => { ready = resolve; failReady = reject; });
    const proceed = new Promise<void>(resolve => { release = resolve; });
    const secondPid = new Promise<number>((resolve, reject) => { pidReady = resolve; failPid = reject; });
    const refundData = {
      idempotencyKey: randomUUID(), paymentExecutionId: executionId, paymentRequestId: paymentId,
      projectId: fixture.projectId, amountCents: 8000n, receivedAt: new Date("2026-11-20T00:00:00.000Z"),
      reason: "并发退款", recordedByUserId: fixture.staffUserId, payloadFingerprint: "f".repeat(64)
    };
    const confirmData = { status: "confirmed", confirmedByUserId: fixture.directorUserId, confirmedAt: new Date(), confirmationKey: randomUUID() };
    try {
      const primary = clients[0].$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM "PaymentExecution" WHERE id = ${executionId} FOR UPDATE`;
        if (first === "refund") {
          const refund = await tx.paymentExecutionRefund.create({ data: refundData });
          await tx.auditLog.create({ data: { actorUserId: fixture.staffUserId, action: "payment.execution.refund",
            businessType: "payment_request", businessId: paymentId,
            metadata: { refundId: refund.id, executionId, amountCents: "8000", receivedAt: "2026-11-20" } } });
        } else await tx.paymentExecutionCorrection.update({ where: { id: pending.correctionId }, data: confirmData });
        ready();
        await proceed;
      }, { isolationLevel, timeout: 20000 }).catch(error => { failReady(error); throw error; });
      const primaryResult = Promise.allSettled([primary]);
      await locked;
      const competing = clients[1].$transaction(async tx => {
        const rows = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid()::int AS pid`;
        pidReady(rows[0].pid);
        if (first === "refund") await tx.paymentExecutionCorrection.update({ where: { id: pending.correctionId }, data: confirmData });
        else await tx.paymentExecutionRefund.create({ data: refundData });
      }, { isolationLevel, timeout: 20000 }).catch(error => { failPid(error); throw error; });
      const competingResult = Promise.allSettled([competing]);
      // Observe the server-side lock wait before committing the winning fact.
      const pid = await secondPid;
      let waiting = false;
      for (let i = 0; i < 100 && !waiting; i++) {
        const rows = await observer.$queryRaw<Array<{ blocked: boolean }>>`SELECT cardinality(pg_blocking_pids(${pid}::int)) > 0 AS blocked`;
        waiting = rows[0].blocked;
        if (!waiting) await new Promise(resolve => setTimeout(resolve, 20));
      }
      release();
      expect((await primaryResult)[0].status).toBe("fulfilled");
      const result = await competingResult;
      expect(waiting).toBe(true);
      expect(result[0].status).toBe("rejected");
      if (result[0].status === "rejected") {
        const reason = result[0].reason as { code?: string } | undefined;
        expect(`${reason?.code ?? ""} ${String(result[0].reason)}`).toMatch(/payment_correction_below_refunded|payment_execution_refund_cap_exceeded|P2034|40001|serialize|write conflict/i);
      }
      expect(await observer.paymentExecutionRefund.count({ where: { paymentExecutionId: executionId } })).toBe(first === "refund" ? 1 : 0);
      expect((await observer.paymentExecutionCorrection.findUniqueOrThrow({ where: { id: pending.correctionId } })).status)
        .toBe(first === "refund" ? "pending_confirm" : "confirmed");
    } finally {
      release();
      await Promise.all(clients.map(client => client.$disconnect()));
    }
  }
}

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
  const companyId = randomUUID();
  const staffUserId = randomUUID();
  const directorUserId = randomUUID();
  const keeperUserId = randomUUID();
  const accountId = randomUUID();
  const openingId = randomUUID();
  const sourceBatchId = randomUUID();
  const publicCashAccountId = randomUUID();
  const publicCashOpeningId = randomUUID();
  const publicCashSourceBatchId = randomUUID();
  const financeStaffPositionId = randomUUID();
  const financeDirectorPositionId = randomUUID();
  const compDirectorPositionId = randomUUID();
  await prisma.project.create({ data: { id: projectId, code: `P400-${prefix}`, name: `#400 真库项目 ${prefix}` } });
  await prisma.companyEntity.create({
    data: { id: companyId, name: `真库对公公司 ${prefix}`, unifiedSocialCreditCode: `91350000${prefix.toUpperCase()}00`, isActive: true }
  });
  await prisma.user.createMany({
    data: [
      { id: staffUserId, name: "财务经办" },
      { id: directorUserId, name: "财务主管" },
      { id: keeperUserId, name: "综合部主管" }
    ]
  });
  await prisma.position.createMany({
    data: [
      { id: financeStaffPositionId, key: "finance_staff", name: "财务人员" },
      { id: financeDirectorPositionId, key: "finance_director", name: "财务主管" },
      { id: compDirectorPositionId, key: "comprehensive_director", name: "综合部主管" }
    ]
  });
  await prisma.userPosition.createMany({
    data: [
      { userId: staffUserId, positionId: financeStaffPositionId },
      { userId: directorUserId, positionId: financeDirectorPositionId },
      { userId: keeperUserId, positionId: compDirectorPositionId }
    ]
  });
  await prisma.registeredFundAccount.create({
    data: { id: accountId, scopeKey: `company:${companyId}`, kind: "company", companyEntityId: companyId }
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
  await prisma.registeredFundAccount.create({
    data: { id: publicCashAccountId, scopeKey: "public_cash", kind: "public_cash" }
  });
  await prisma.publicCashCustody.create({
    data: {
      accountId: publicCashAccountId,
      currentCustodianId: keeperUserId,
      initialCustodianId: keeperUserId,
      initialIdempotencyKey: `custody-${prefix}`,
      initialRevision: 0
    }
  });
  await prisma.fundAccountBalanceRegistration.create({
    data: {
      id: publicCashOpeningId, accountId: publicCashAccountId, version: 1, kind: "opening", status: "confirmed",
      balanceYuan: 2000, asOfDate: "2026-11-01", evidenceReference: `OPEN-PC-${prefix}`,
      reconciliationNote: "公共现金期初", reason: "公共现金期初", idempotencyKey: `opening-pc-${prefix}`,
      payloadFingerprint: "b".repeat(64), createdByUserId: keeperUserId,
      confirmedByUserId: keeperUserId, confirmedAt: new Date("2026-11-01T00:00:00.000Z")
    }
  });
  await prisma.fundAccountSourceBatch.create({
    data: {
      id: publicCashSourceBatchId, registrationId: publicCashOpeningId, lineNo: 1, amountYuan: 2000,
      sourceStatus: "known", sourceName: "公共现金期初", projectStatus: "project", projectId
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
        companyEntityIdSnapshot: companyId,
        companyEntityNameSnapshot: "我方公司",
        companyEntityCreditCodeSnapshot: "91350000TEST400000",
        paidAt: new Date("2026-11-01T00:00:00.000Z"),
        executedByUserId: staffUserId
      }
    });
    await prisma.registeredPaymentFunding.create({
      data: {
        executionId: execution.id, accountId, balanceRegistrationId: openingId,
        actualPayerKind: "participating_company", actualPayerId: companyId, actualPayerSnapshot: { name: `真库对公公司 ${prefix}` },
        openingTreatment: "not_included", openingReason: "真库测试", openingEvidence: "真库测试",
        payloadFingerprint: "b".repeat(64)
      }
    });
    await prisma.registeredFundPaymentAllocation.create({
      data: { id: randomUUID(), executionId: execution.id, accountId, sourceBatchId, amountCents: execution.amountCents }
    });
  }
  return {
    prefix, projectId, companyId, staffUserId, directorUserId, keeperUserId,
    accountId, openingId, publicCashAccountId, publicCashOpeningId,
    refundContractId, correctionContractId, selfReviewContractId,
    refundPaymentId, correctionPaymentId, selfReviewPaymentId,
    refundExecutionId, correctionExecutionId, selfReviewExecutionId
  };
}
