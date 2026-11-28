import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

type Actor = "contract_staff" | "comprehensive_director" | "project_manager" | "finance_director" | "contract_director" | "chairman" | "finance_staff";
type Result = { status: number; body: { id: string; refundId: string; message?: string | string[]; expectedPaymentUpdatedAt: string;
  reviewApprovalContext: { expectedPaymentUpdatedAt: string; expectedApprovalInstanceId: string;
    expectedNodeIndex: number; expectedApprovalUpdatedAt: string } } };
type Call = (actor: Actor, path: string, method?: "GET" | "POST", body?: Record<string, unknown>) => Promise<Result>;

/** Continue a contract and settlement created through public APIs in this same database.
 * The caller supplies only authenticated public HTTP and a separate read-only observation client. */
export async function verifyProjectChainPayment(input: {
  withPaymentCreation: (run: (call: Call) => Promise<string>) => Promise<string>;
  call: Call; observer: PrismaClient; runtimeRead: PrismaClient; projectId: string; contractId: string; settlementId: string; positiveSettlementId: string;
  companyId: string; passwordFor: (actor: Actor) => string; date: string;
}) {
  const { call, observer, runtimeRead, projectId, contractId, settlementId, positiveSettlementId, companyId, passwordFor, date } = input;
  const scopeKey = `company:${companyId}`;
  const opening = await call("finance_staff", "/fund-accounts/openings", "POST", {
    scopeKey, balanceYuan: "100.0000", asOfDate: date, evidenceReference: "合成期初凭据",
    reconciliationNote: "同项目期初", reason: "隔离业务验收", idempotencyKey: randomUUID(),
    sources: [{ projectId, amountYuan: "100.0000", sourceStatus: "known", sourceName: "项目资金", projectStatus: "project" }]
  });
  expect(opening.status).toBe(201);
  const paymentId = await input.withPaymentCreation(async call => {
  const request = await call("contract_staff", "/payments", "POST", {
    sourceType: "signed_settlement", signedSettlementId: settlementId, code: `CHAIN-${randomUUID()}`,
    requestedAmountCents: "10000", paymentMatter: "同合同结算付款", amountCalculationExplanation: "按已确认结算申请"
  });
  if (request.status !== 201) throw new Error(`PROJECT_CHAIN_PAYMENT_CREATE_STATUS_${request.status}`);
  expect(request).toMatchObject({ status: 201, body: { status: "approval_pending", signedSettlementId: settlementId } });
  const paymentId = request.body.id as string;
  const duties: Actor[] = [];
  for (let step = 0; step < 12; step++) {
    const round = await observer.approvalInstance.findFirst({ where: { businessType: "payment_request", businessId: paymentId, status: "in_progress" } });
    if (!round) break;
    const node = (round.frozenNodes as unknown as Array<{ roleKeys: Actor[]; approvedRoleKeys?: Actor[] }>)[round.currentNodeIndex];
    const actor = node?.roleKeys.find(role => !node.approvedRoleKeys?.includes(role));
    if (!actor) throw new Error("PROJECT_CHAIN_PAYMENT_DUTY_MISSING");
    const detail = await call(actor, `/payments/${paymentId}`);
    expect(detail.status).toBe(200);
    const coordinates = detail.body.reviewApprovalContext;
    expect(coordinates).toMatchObject({ expectedApprovalInstanceId: round.id, expectedNodeIndex: round.currentNodeIndex });
    const approval = await input.call(actor, `/payments/${paymentId}/approval`, "POST", {
      expectedPaymentUpdatedAt: coordinates.expectedPaymentUpdatedAt,
      expectedApprovalInstanceId: coordinates.expectedApprovalInstanceId,
      expectedNodeIndex: coordinates.expectedNodeIndex,
      expectedApprovalUpdatedAt: coordinates.expectedApprovalUpdatedAt,
      decision: "approve", confirmationPassword: passwordFor(actor)
    });
    if (approval.status !== 201) throw new Error(`PROJECT_CHAIN_APPROVAL_${actor.toUpperCase()}_${approval.status}`);
    expect(approval.status).toBe(201);
    duties.push(actor);
  }
  expect(duties).toEqual(["comprehensive_director", "project_manager", "finance_director", "contract_director", "chairman"]);
  return paymentId;
  });
  const account = await runtimeRead.registeredFundAccount.findUniqueOrThrow({ where: { scopeKey } });
  const registrationPath = `/payment-executions/${paymentId}/registrations`;
  const optionsPath = `/payment-executions/${paymentId}/registration-options`;
  async function registration(amountCents: string, amounts: string[]) {
    const options = await call("finance_staff", optionsPath);
    expect(options.status).toBe(200);
    const current = await runtimeRead.fundAccountBalanceRegistration.findFirstOrThrow({
      where: { accountId: account.id, status: "confirmed" }, orderBy: { version: "desc" },
      include: { sources: { orderBy: { lineNo: "asc" } } }
    });
    expect(current.sources).toHaveLength(amounts.length);
    return { idempotencyKey: randomUUID(), expectedPaymentUpdatedAt: options.body.expectedPaymentUpdatedAt,
      amountCents, paidAt: date, scopeKey, expectedRegistrationId: current.id, openingTreatment: "not_included",
      openingReason: "本次实付未计入期初", openingEvidence: "合成隔离凭据", confirmationPassword: passwordFor("finance_staff"),
      sourceAllocations: current.sources.map((source, index) => ({ sourceBatchId: source.id, amountCents: amounts[index] })) };
  }
  const firstCommand = await registration("6000", ["6000"]);
  const first = await call("finance_staff", registrationPath, "POST", firstCommand);
  expect(first.status).toBe(201);
  expect(await call("finance_staff", registrationPath, "POST", firstCommand)).toEqual(first);
  const refundCommand = { amountCents: "2000", receivedAt: date, accountId: account.id,
    reason: "合成部分退款", idempotencyKey: randomUUID() };
  const refundPath = `/payment-financial/payments/${paymentId}/executions/${first.body.id}/refunds`;
  const refund = await call("finance_staff", refundPath, "POST", refundCommand);
  expect(refund).toMatchObject({ status: 201, body: { executionId: first.body.id, idempotent: false } });
  expect(await call("finance_staff", refundPath, "POST", refundCommand)).toMatchObject({ status: 201, body: { refundId: refund.body.refundId, idempotent: true } });
  const afterRefund = await call("finance_staff", optionsPath);
  expect(afterRefund).toMatchObject({ status: 200, body: { paidAmountCents: "4000", remainingAmountCents: "6000" } });
  expect(await observer.paymentRequest.findUniqueOrThrow({ where: { id: paymentId } }))
    .toMatchObject({ paidAmountCents: 4000n, approvedAmountCents: 10000n, status: "partially_paid" });
  const secondCommand = await registration("6000", ["4000", "2000"]);
  const second = await call("finance_staff", registrationPath, "POST", secondCommand);
  if (second.status !== 201) {
    const message = Array.isArray(second.body.message) ? second.body.message.join(" ") : second.body.message ?? "";
    const category = /实付金额超过付款申请剩余可实付金额/u.test(message) ? "PAYMENT_REMAINING"
      : /已签结算累计可付|结算.*可付|结算.*实付/u.test(message) ? "SETTLEMENT_CAPACITY"
      : /来源|余额|资金/u.test(message) ? "FUND_SOURCE"
      : /金额|超出|不足/u.test(message) ? "AMOUNT"
      : /日期|时间/u.test(message) ? "DATE" : "OTHER";
    throw new Error(`PROJECT_CHAIN_SECOND_PAYMENT_STATUS_${second.status}_${category}`);
  }
  expect(second.status).toBe(201);
  expect(second.body.id).not.toBe(first.body.id);
  expect(await call("finance_staff", registrationPath, "POST", secondCommand)).toEqual(second);
  const funds = await call("finance_staff", "/fund-accounts");
  expect(funds).toMatchObject({ status: 200, body: { accounts: expect.arrayContaining([
    expect.objectContaining({ scopeKey, balanceYuan: "0.0000" })
  ]) } });
  const settlementFacts = await observer.operatingFact.findMany({ where: { projectId, sourceType: "signed_contract_settlement",
    sourceBusinessId: { in: [positiveSettlementId, settlementId] } } });
  expect(settlementFacts).toHaveLength(2);
  const settlementImpacts = await observer.operatingImpactEntry.findMany({ where: { projectId,
    sourceType: "signed_contract_settlement", sourceBusinessId: { in: [positiveSettlementId, settlementId] } } });
  expect(settlementImpacts).toHaveLength(4);
  for (const [id, direction, yuan, cents, payable] of [
    [positiveSettlementId, "increase", "120.0000", 12000n, "payable_increase"],
    [settlementId, "decrease", "20.0000", 2000n, "payable_decrease"]
  ] as const) {
    const impact = settlementImpacts.filter(row => row.sourceBusinessId === id);
    expect(impact).toHaveLength(2);
    expect(impact).toEqual(expect.arrayContaining([
      expect.objectContaining({ impactKind: "confirmed_cost", direction }),
      expect.objectContaining({ impactKind: payable, direction })
    ]));
    for (const row of impact) {
      if (row.numericProtocolVersion === 1) expect(row).toMatchObject({ amountCents: cents, amountYuan: null });
      else {
        expect(row).toMatchObject({ numericProtocolVersion: 2, amountCents: null });
        expect(row.amountYuan?.toFixed(4)).toBe(yuan);
      }
    }
  }
  const persisted = await observer.paymentRequest.findUniqueOrThrow({ where: { id: paymentId } });
  expect(persisted).toMatchObject({ projectId, contractId, signedSettlementId: settlementId, paidAmountCents: 10000n, status: "paid" });
  expect(await observer.paymentExecution.count({ where: { paymentRequestId: paymentId } })).toBe(2);
  expect(await runtimeRead.paymentExecutionRefund.findMany({ where: { paymentRequestId: paymentId } })).toEqual([
    expect.objectContaining({ id: refund.body.refundId, paymentExecutionId: first.body.id, amountCents: 2000n })
  ]);
  const executionIds = [first.body.id, second.body.id] as string[];
  expect(await observer.operatingFact.count({ where: { sourceType: "payment_execution", sourceBusinessId: { in: executionIds } } })).toBe(2);
  expect(await observer.operatingImpactEntry.findMany({ where: { sourceType: "payment_execution", sourceBusinessId: { in: executionIds } } }))
    .toEqual(expect.arrayContaining(executionIds.flatMap(id => ["payable_decrease", "company_project_funds_decrease"].map(impactKind =>
      expect.objectContaining({ sourceBusinessId: id, impactKind, amountCents: 6000n })))));
  return { projectId, contractId, settlementId, paymentId, executionIds, refundId: refund.body.refundId,
    settlementLedgerNetYuan: "100.0000", operatingProjectionHttpCovered: false };
}
