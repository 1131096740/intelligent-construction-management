import { requireLegacyOperatingCents } from "../operating-ledger/operating-money-protocol";
import { BadRequestException } from "@nestjs/common";

import { PaymentExecutionOperatingSourceAdapter } from "./payment-operating-source.adapter";

describe("PaymentExecutionOperatingSourceAdapter", () => {
  it("uses the historical payer in a pre-installation database without reading registered funding", async () => {
    const adapter = new PaymentExecutionOperatingSourceAdapter();
    const tx = paymentTx();
    tx.registeredPaymentFunding.findUnique.mockRejectedValue(new Error("RegisteredPaymentFunding is absent"));
    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1", sourceType: adapter.sourceType, sourceBusinessId: "execution-1"
    });
    expect(adapter.toOperatingFactInput(snapshot!).input.subjects.actualPayer).toEqual({
      kind: "participating_company", id: "company-entity-1"
    });
    expect(tx.registeredPaymentFunding.findUnique).not.toHaveBeenCalled();
  });

  it("checks the catalog once for all historical payment executions in the project", async () => {
    const adapter = new PaymentExecutionOperatingSourceAdapter();
    const tx = paymentTx();
    const execution = await tx.paymentExecution.findUnique();
    tx.paymentExecution.findMany.mockResolvedValue([
      execution,
      { ...execution, id: "execution-2" }
    ]);

    const snapshots = await adapter.readProjectSnapshots(tx as never, "project-1");

    expect(snapshots.map((snapshot) => snapshot.sourceBusinessId)).toEqual(["execution-1", "execution-2"]);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.registeredPaymentFunding.findUnique).not.toHaveBeenCalled();
  });

  it("reads registered funding when installed even if the execution has a legacy voucher", async () => {
    const adapter = new PaymentExecutionOperatingSourceAdapter();
    const tx = paymentTx();
    tx.$queryRaw.mockResolvedValue([{ state: "installed" }]);
    tx.registeredPaymentFunding.findUnique.mockResolvedValue({
      actualPayerKind: "participating_company", actualPayerId: "actual-company",
      accountId: "account-1", balanceRegistrationId: "balance-1",
      openingTreatment: "not_included", actualPayerSnapshot: { name: "实际付款公司" }
    });
    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1", sourceType: adapter.sourceType, sourceBusinessId: "execution-1"
    });
    expect(snapshot?.sourceSnapshot).toMatchObject({
      voucherFileId: "voucher-1", actualPayerId: "actual-company",
      registeredFunding: { accountId: "account-1" }
    });
    expect(tx.registeredPaymentFunding.findUnique).toHaveBeenCalledWith({ where: { executionId: "execution-1" } });
  });

  it("projects registered funding without reading bank-holder attestation", async () => {
    const adapter = new PaymentExecutionOperatingSourceAdapter();
    const tx = paymentTx();
    const execution = await tx.paymentExecution.findUnique();
    tx.paymentExecution.findUnique.mockImplementation(async (query?: { include?: unknown }) => {
      if (query?.include) throw new Error("bank-holder table access denied");
      return execution;
    });
    tx.$queryRaw.mockResolvedValue([{ state: "installed" }]);
    tx.registeredPaymentFunding.findUnique.mockResolvedValue({
      actualPayerKind: "public_cash", actualPayerId: "cash-company",
      accountId: "account-1", balanceRegistrationId: "balance-1",
      openingTreatment: "not_included", actualPayerSnapshot: { name: "虚构现金" }
    });
    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1", sourceType: adapter.sourceType, sourceBusinessId: "execution-1"
    });
    expect(snapshot?.sourceSnapshot).toMatchObject({ actualPayerType: "public_cash", actualPayerId: "cash-company" });
    expect(tx.registeredPaymentFunding.findUnique).toHaveBeenCalledTimes(1);
    expect(tx.paymentExecutionPayerAttestation.findUnique).not.toHaveBeenCalled();
  });

  it("rejects a partially installed payment catalog before projecting a historical payer", async () => {
    const adapter = new PaymentExecutionOperatingSourceAdapter();
    const tx = paymentTx();
    tx.$queryRaw.mockResolvedValue([{ state: "unavailable" }]);
    await expect(adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1", sourceType: adapter.sourceType, sourceBusinessId: "execution-1"
    })).rejects.toMatchObject({ status: 503 });
    expect(tx.registeredPaymentFunding.findUnique).not.toHaveBeenCalled();
  });

  it("maps a partial multi-settlement payment to payable and company funds decreases without cost", async () => {
    const adapter = new PaymentExecutionOperatingSourceAdapter();
    const tx = paymentTx();
    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "execution-1"
    });

    const { entryKind, input } = adapter.toOperatingFactInput(snapshot!);
    expect(entryKind).toBe("original");
    expect(input).toEqual(
      expect.objectContaining({
        sourceType: "payment_execution",
        sourceBusinessId: "execution-1",
        factKind: "downstream_payment",
        amountCents: 600_00n,
        subjects: {
          debtor: { kind: "participating_company", id: "company-entity-1" },
          approvedPayer: {
            kind: "participating_company",
            id: "company-entity-1"
          },
          actualPayer: {
            kind: "participating_company",
            id: "company-entity-1"
          },
          payee: {
            kind: "downstream_counterparty",
            id: "counterparty-version-1"
          }
        }
      })
    );
    expect(input.impacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceImpactKey: "payable:settlement-1",
          impactKind: "payable_decrease",
          amountCents: 250_00n
        }),
        expect.objectContaining({
          sourceImpactKey: "payable:settlement-2",
          impactKind: "payable_decrease",
          amountCents: 350_00n
        }),
        expect.objectContaining({
          sourceImpactKey: "company_project_funds_decrease",
          impactKind: "company_project_funds_decrease",
          amountCents: 600_00n
        })
      ])
    );
    expect(input.impacts.some((impact) => impact.impactKind === "confirmed_cost"))
      .toBe(false);
    expect(
      input.impacts.some((impact) => impact.sourceImpactKey.includes("advance"))
    ).toBe(false);
    expect(
      input.impacts.some(
        (impact) => impact.sourceImpactKey === "inter_subject_proxy_payment"
      )
    ).toBe(false);
    expect(input.operatingLevel).toBe("project");
  });

  it("P0-7: freezes outboundLoanOffset snapshot status as original 'confirmed' so Layer 5 replay has zero drift after correction reverses the offset", async () => {
    const adapter = new PaymentExecutionOperatingSourceAdapter();
    const buildTx = (offsetStatus: "confirmed" | "reversed") => {
      const tx = paymentTx() as Record<string, unknown>;
      tx.paymentExecutionOutboundLoanOffset = {
        findUnique: jest.fn().mockResolvedValue({
          id: "offset-1",
          counterpartyKey: "other:供应商乙",
          cashPaidCents: 150_00n,
          offsetAmountCents: 450_00n,
          status: offsetStatus
        })
      };
      return tx;
    };

    const beforeReversal = await adapter.readSourceSnapshot(buildTx("confirmed") as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "execution-1"
    });
    const afterReversal = await adapter.readSourceSnapshot(buildTx("reversed") as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "execution-1"
    });

    expect(beforeReversal?.sourceSnapshot).toMatchObject({
      outboundLoanOffset: {
        id: "offset-1",
        counterpartyKey: "other:供应商乙",
        cashPaidCents: "15000",
        offsetAmountCents: "45000",
        status: "confirmed"
      }
    });
    expect(afterReversal).toEqual(beforeReversal);
    expect(adapter.toOperatingFactInput(afterReversal!)).toEqual(
      adapter.toOperatingFactInput(beforeReversal!)
    );
  });

  it("maps a signed settlement payment to one payable decrease keyed by the latest confirmed settlement", async () => {
    const adapter = new PaymentExecutionOperatingSourceAdapter();
    const tx = paymentTx();
    tx.paymentRequest.findUnique.mockResolvedValue({
      id: "payment-request-1",
      projectId: "project-1",
      contractId: "contract-1",
      contractVersionId: "contract-version-1",
      code: "PAY-202608-002",
      sourceType: "signed_settlement",
      settlementId: null,
      signedSettlementId: "signed-settlement-1",
      paymentSubjectType: "our_company",
      requestedAmountCents: 1_000_00n,
      approvedAmountCents: 1_000_00n
    });
    tx.paymentExecutionAllocation.findMany.mockResolvedValue([]);

    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "execution-1"
    });
    const { input } = adapter.toOperatingFactInput(snapshot!);

    expect(snapshot?.sourceSnapshot).toMatchObject({
      paymentSourceType: "signed_settlement",
      signedSettlementId: "signed-settlement-1",
      settlementId: null
    });
    expect(input.impacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceImpactKey: "payable:signed-settlement-1",
          impactKind: "payable_decrease",
          amountCents: 600_00n,
          direction: "decrease"
        })
      ])
    );
    expect(input.impacts.some(impact => impact.impactKind === "confirmed_cost"))
      .toBe(false);
  });

  it("preserves different approved and actual payers and forms one inter-subject balance", async () => {
    const adapter = new PaymentExecutionOperatingSourceAdapter();
    const tx = paymentTx({ companyEntityIdSnapshot: "proxy-company-entity" });
    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "execution-1"
    });
    const { entryKind, input } = adapter.toOperatingFactInput(snapshot!);
    expect(entryKind).toBe("original");

    expect(input.subjects.approvedPayer?.id).toBe("company-entity-1");
    expect(input.subjects.actualPayer?.id).toBe("proxy-company-entity");
    expect(input.impacts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceImpactKey: "inter_subject_proxy_payment",
          impactKind: "inter_subject_balance_increase",
          amountCents: 600_00n
        })
      ])
    );
  });

  it("批准施工企业代付也保留我方债务并只形成一次代付往来", async () => {
    const tx = paymentTx({ paymentSubjectType: "affiliate" });
    const request = await tx.paymentRequest.findUnique();
    tx.paymentRequest.findUnique.mockResolvedValue({ ...request, paymentSubjectType: "affiliate" });
    const adapter = new PaymentExecutionOperatingSourceAdapter();
    const snapshot = await adapter.readSourceSnapshot(tx as never, { projectId: "project-1", sourceType: adapter.sourceType, sourceBusinessId: "execution-1" });
    const { input } = adapter.toOperatingFactInput(snapshot!);
    expect(input.subjects.debtor).toEqual({ kind: "participating_company", id: "company-entity-1" });
    expect(input.subjects.approvedPayer).toEqual(input.subjects.actualPayer);
    expect(input.subjects.actualPayer?.kind).toBe("construction_enterprise");
    expect(input.impacts.filter((i) => i.impactKind === "inter_subject_balance_increase")).toHaveLength(1);
    expect(input.impacts.some((i) => i.impactKind === "confirmed_cost")).toBe(false);
  });

  it("表外合同批准我方代付时，施工企业债务人不覆盖批准或实际付款方", async () => {
    const tx = paymentTx();
    const version = await tx.contractVersion.findUnique();
    tx.contractVersion.findUnique.mockResolvedValue({ ...version, signingSubjectType: "affiliate" });
    const adapter = new PaymentExecutionOperatingSourceAdapter();
    const snapshot = await adapter.readSourceSnapshot(tx as never, { projectId: "project-1", sourceType: adapter.sourceType, sourceBusinessId: "execution-1" });
    const { input } = adapter.toOperatingFactInput(snapshot!);
    expect(input.subjects.debtor).toEqual({ kind: "construction_enterprise", id: "affiliate-version-1" });
    expect(input.subjects.approvedPayer).toEqual({ kind: "participating_company", id: "company-entity-1" });
    expect(input.subjects.actualPayer).toEqual(input.subjects.approvedPayer);
    expect(input.impacts.filter((i) => i.impactKind === "inter_subject_balance_increase")).toHaveLength(1);
    expect(input.impacts.filter((i) => i.impactKind === "payable_decrease").reduce((sum, i) => sum + requireLegacyOperatingCents(i), 0n)).toBe(600_00n);
    expect(input.impacts.some((i) => i.impactKind === "confirmed_cost")).toBe(false);
  });

  it("批准付款方不明时拒绝推断为我方，不能以签约主体替代批准记录", async () => {
    const tx = paymentTx();
    const request = await tx.paymentRequest.findUnique();
    tx.paymentRequest.findUnique.mockResolvedValue({ ...request, paymentSubjectType: "unknown" });
    const adapter = new PaymentExecutionOperatingSourceAdapter();
    await expect(adapter.readSourceSnapshot(tx as never, { projectId: "project-1", sourceType: adapter.sourceType, sourceBusinessId: "execution-1" })).rejects.toThrow("批准付款主体类型不明确");
  });

  it("projects the server-issued bank-holder snapshot as the actual payer", async () => {
    const adapter = new PaymentExecutionOperatingSourceAdapter();
    const tx = paymentTx({
      payerAttestationFingerprint: "f".repeat(64),
      payerAttestation: {
        holderCompanyEntityId: "bank-holder-company",
        holderNameSnapshot: "银行法定持有人",
        holderCreditCodeSnapshot: "91310000BANKHOLDER",
        verificationEvidenceContentSha256: "a".repeat(64)
      }
    });
    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "execution-1"
    });

    const { input } = adapter.toOperatingFactInput(snapshot!);
    expect(input.subjects.actualPayer).toEqual({
      kind: "participating_company",
      id: "bank-holder-company"
    });
    expect(input.sourceSnapshot).toEqual(
      expect.objectContaining({ actualPayerId: "bank-holder-company" })
    );
  });

  it("retains bank-holder validation when installed funding is absent", async () => {
    const adapter = new PaymentExecutionOperatingSourceAdapter();
    const tx = paymentTx({ payerAttestationFingerprint: "f".repeat(64) });
    tx.$queryRaw.mockResolvedValue([{ state: "installed" }]);
    await expect(adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1", sourceType: adapter.sourceType, sourceBusinessId: "execution-1"
    })).rejects.toThrow("付款执行银行法定持有人核验事实缺失");
    expect(tx.paymentExecutionPayerAttestation.findUnique).toHaveBeenCalledTimes(1);
  });

  it("rejects incomplete historical bank-holder evidence", async () => {
    const adapter = new PaymentExecutionOperatingSourceAdapter();
    const tx = paymentTx({ payerAttestationFingerprint: "f".repeat(64), payerAttestation: {
      holderCompanyEntityId: "company-1", holderNameSnapshot: "", holderCreditCodeSnapshot: "synthetic",
      verificationEvidenceContentSha256: "a".repeat(64)
    } });
    await expect(adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1", sourceType: adapter.sourceType, sourceBusinessId: "execution-1"
    })).rejects.toThrow("付款执行银行法定持有人核验快照不完整");
  });

  it("keeps direct agreement repayment after a real refund within the approved net amount", async () => {
    const adapter = new PaymentExecutionOperatingSourceAdapter();
    const tx = paymentTx();
    tx.paymentRequest.findUnique.mockResolvedValue({
      ...(await tx.paymentRequest.findUnique()), contractDueBasis: "text_agreement_v1"
    });
    tx.paymentExecution.aggregate.mockResolvedValue({ _sum: { amountCents: 1_200_00n } });
    tx.paymentExecutionAllocation.findMany.mockResolvedValue([{
      allocationType: "contract_due_payment", settlementId: null, allocationOrder: 0,
      sourceRowId: "payment-request:payment-request-1", amountCents: 600_00n
    }]);
    const refunds = jest.fn().mockResolvedValue({ _sum: { amountCents: 200_00n } });
    Object.assign(tx, {
      paymentExecutionRefund: { aggregate: refunds },
      paymentExecutionCorrection: { aggregate: jest.fn().mockResolvedValue({ _sum: { amountDeltaCents: null } }) }
    });
    const source = { projectId: "project-1", sourceType: adapter.sourceType, sourceBusinessId: "execution-1" };
    const snapshot = await adapter.readSourceSnapshot(tx as never, source);
    expect(adapter.toOperatingFactInput(snapshot!).input.impacts).toEqual(expect.arrayContaining([
      expect.objectContaining({ sourceImpactKey: "payable:payment-request:payment-request-1", amountCents: 600_00n })
    ]));
    refunds.mockResolvedValue({ _sum: { amountCents: 199_99n } });
    await expect(adapter.readSourceSnapshot(tx as never, source)).rejects.toThrow("超过付款申请批复金额");
  });

  it("applies refunds when checking signed settlement repayment against approval", async () => {
    const adapter = new PaymentExecutionOperatingSourceAdapter();
    const tx = paymentTx();
    tx.paymentRequest.findUnique.mockResolvedValue({
      ...(await tx.paymentRequest.findUnique()), sourceType: "signed_settlement", contractDueBasis: null
    });
    tx.paymentExecution.aggregate.mockResolvedValue({ _sum: { amountCents: 1_200_00n } });
    const refunds = jest.fn().mockResolvedValue({ _sum: { amountCents: 200_00n } });
    const corrections = jest.fn().mockResolvedValue({ _sum: { amountDeltaCents: null } });
    Object.assign(tx, {
      paymentExecutionRefund: { aggregate: refunds },
      paymentExecutionCorrection: { aggregate: corrections }
    });
    const source = { projectId: "project-1", sourceType: adapter.sourceType, sourceBusinessId: "execution-1" };
    await expect(adapter.readSourceSnapshot(tx as never, source)).resolves.toBeDefined();
    refunds.mockResolvedValue({ _sum: { amountCents: 199_99n } });
    await expect(adapter.readSourceSnapshot(tx as never, source)).rejects.toThrow("超过付款申请批复金额");
    refunds.mockResolvedValue({ _sum: { amountCents: 200_00n } });
    corrections.mockResolvedValue({ _sum: { amountDeltaCents: 1n } });
    await expect(adapter.readSourceSnapshot(tx as never, source)).rejects.toThrow("超过付款申请批复金额");
    // The pending +2 must be excluded; including it with confirmed -1 would exceed approval.
    corrections.mockImplementation(async ({ where }: { where: { status?: string } }) => ({
      _sum: { amountDeltaCents: where.status === "confirmed" ? -1n : 1n }
    }));
    await expect(adapter.readSourceSnapshot(tx as never, source)).resolves.toBeDefined();
    expect(corrections).toHaveBeenCalledWith({
      where: { paymentRequestId: "payment-request-1", status: "confirmed" },
      _sum: { amountDeltaCents: true }
    });
    refunds.mockResolvedValue({ _sum: { amountCents: 1_200_00n } });
    await expect(adapter.readSourceSnapshot(tx as never, source)).rejects.toThrow("超过付款申请批复金额");
  });

  it("fails closed when formal executions exceed the approved amount", async () => {
    const adapter = new PaymentExecutionOperatingSourceAdapter();
    const tx = paymentTx();
    (tx.paymentExecution.aggregate as jest.Mock).mockResolvedValue({
      _sum: { amountCents: 1_000_01n }
    });

    await expect(
      adapter.readSourceSnapshot(tx as never, {
        projectId: "project-1",
        sourceType: adapter.sourceType,
        sourceBusinessId: "execution-1"
      })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("falls back to contract_party_snapshot identity for manual-entry Party B contracts without businessPartyVersionId", async () => {
    const adapter = new PaymentExecutionOperatingSourceAdapter();
    const tx = paymentTx();
    tx.contractPartySnapshot.findFirst.mockResolvedValue({
      id: "party-b-snapshot-1",
      businessPartyVersionId: null,
      snapshot: { name: "昆明砂石建材有限公司" }
    });

    const snapshot = await adapter.readSourceSnapshot(tx as never, {
      projectId: "project-1",
      sourceType: adapter.sourceType,
      sourceBusinessId: "execution-1"
    });
    expect(snapshot?.sourceSnapshot).toMatchObject({
      payeeVersionId: "contract_party_snapshot:party-b-snapshot-1",
      counterpartySnapshotId: "party-b-snapshot-1",
      counterpartyIdentityMode: "contract_party_snapshot"
    });
    expect(adapter.toOperatingFactInput(snapshot!).input.subjects.payee).toEqual({
      kind: "downstream_counterparty",
      id: "contract_party_snapshot:party-b-snapshot-1"
    });
  });

  it("rejects payment execution when neither businessPartyVersionId nor manual Party B name snapshot exists", async () => {
    const adapter = new PaymentExecutionOperatingSourceAdapter();
    const tx = paymentTx();
    tx.contractPartySnapshot.findFirst.mockResolvedValue({
      id: "party-b-empty",
      businessPartyVersionId: null,
      snapshot: { name: "   " }
    });

    await expect(
      adapter.readSourceSnapshot(tx as never, {
        projectId: "project-1",
        sourceType: adapter.sourceType,
        sourceBusinessId: "execution-1"
      })
    ).rejects.toThrow("请先关联或完善客商档案");
  });

  it.each([
    { sourceType: "contract_advance", contractDueBasis: null, settlementId: null },
    { sourceType: "settlement", contractDueBasis: null, settlementId: "settlement-1" },
    { sourceType: "contract_due", contractDueBasis: null, settlementId: null }
  ])(
    "P1-E: deducts refunds and confirmed corrections in snapshot() for $sourceType so re-payment after refund/downward-correction never throws 400",
    async ({ sourceType, contractDueBasis, settlementId }) => {
      const adapter = new PaymentExecutionOperatingSourceAdapter();
      const tx = paymentTx();
      const baseReq = await tx.paymentRequest.findUnique();
      tx.paymentRequest.findUnique.mockResolvedValue({
        ...baseReq,
        sourceType,
        contractDueBasis,
        settlementId,
        approvedAmountCents: 1_000_00n
      });
      if (sourceType !== "contract_due") {
        tx.paymentExecutionAllocation.findMany.mockResolvedValue([]);
      }
      // Gross executions = 1,400.00 (> approved 1,000.00), refund = 250.00, confirmed correction = -150.00 => net = 1,000.00 (valid!)
      tx.paymentExecution.aggregate.mockResolvedValue({ _sum: { amountCents: 1_400_00n } });
      const refundAggregate = jest.fn().mockResolvedValue({ _sum: { amountCents: 250_00n } });
      const correctionAggregate = jest.fn().mockResolvedValue({ _sum: { amountDeltaCents: -150_00n } });
      Object.assign(tx, {
        paymentExecutionRefund: { aggregate: refundAggregate },
        paymentExecutionCorrection: { aggregate: correctionAggregate }
      });

      const source = { projectId: "project-1", sourceType: adapter.sourceType, sourceBusinessId: "execution-1" };
      await expect(adapter.readSourceSnapshot(tx as never, source)).resolves.toBeDefined();

      // Exceeding net approved amount by 1 cent MUST still fail closed
      refundAggregate.mockResolvedValue({ _sum: { amountCents: 249_99n } });
      await expect(adapter.readSourceSnapshot(tx as never, source)).rejects.toThrow("超过付款申请批复金额");

      // Net negative execution total MUST fail closed
      refundAggregate.mockResolvedValue({ _sum: { amountCents: 1_500_00n } });
      await expect(adapter.readSourceSnapshot(tx as never, source)).rejects.toThrow("超过付款申请批复金额");
    }
  );
});

function paymentTx(executionOverrides: Record<string, unknown> = {}) {
  const execution = {
    id: "execution-1",
    idempotencyKey: "e92b167a-d07b-4c10-9878-c9602ee7ccab",
    paymentRequestId: "payment-request-1",
    settlementId: null,
    paymentSubjectType: "our_company",
    companyEntityIdSnapshot: "company-entity-1",
    companyEntityNameSnapshot: "我方公司甲",
    companyEntityCreditCodeSnapshot: "91310000000000001X",
    amountCents: 600_00n,
    paidAt: new Date("2026-08-14T00:00:00.000Z"),
    executedByUserId: "finance-user-1",
    voucherFileId: "voucher-1",
    createdAt: new Date("2026-08-14T01:00:00.000Z"),
    ...executionOverrides
  };
  return {
    $queryRaw: jest.fn().mockResolvedValue([{ state: "absent" }]),
    registeredPaymentFunding: { findUnique: jest.fn().mockResolvedValue(null) },
    paymentExecutionPayerAttestation: { findUnique: jest.fn().mockResolvedValue(executionOverrides.payerAttestation ?? null) },
    paymentExecutionRefund: { aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: null } }) },
    paymentExecutionCorrection: { aggregate: jest.fn().mockResolvedValue({ _sum: { amountDeltaCents: null } }) },
    project: {
      findUnique: jest.fn().mockResolvedValue({
        operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
      })
    },
    projectAffiliateAssignment: {
      findFirst: jest.fn().mockResolvedValue({
        id: "affiliate-assignment-1",
        businessPartyVersionId: "affiliate-version-1",
        affiliateNameSnapshot: "施工企业甲",
        affiliateCreditCodeSnapshot: "91310000000000000X"
      })
    },
    paymentExecution: {
      findUnique: jest.fn().mockResolvedValue(execution),
      findMany: jest.fn().mockResolvedValue([execution]),
      aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 600_00n } })
    },
    paymentRequest: {
      findUnique: jest.fn().mockResolvedValue({
        id: "payment-request-1",
        projectId: "project-1",
        contractId: "contract-1",
        contractVersionId: "contract-version-1",
        code: "PAY-202608-001",
        sourceType: "contract_due",
        settlementId: null,
        paymentSubjectType: "our_company",
        requestedAmountCents: 1_000_00n,
        approvedAmountCents: 1_000_00n
      }),
      findMany: jest.fn().mockResolvedValue([{ id: "payment-request-1" }])
    },
    contractVersion: {
      findUnique: jest.fn().mockResolvedValue({
        signingSubjectType: "our_company",
        companyEntityIdSnapshot: "company-entity-1",
        companyEntityVersionId: "company-version-1",
        affiliateAssignmentId: "affiliate-assignment-1",
        affiliateBusinessPartyVersionId: "affiliate-version-1"
      })
    },
    contractPartySnapshot: {
      findFirst: jest.fn().mockResolvedValue({
        businessPartyVersionId: "counterparty-version-1",
        snapshot: { name: "供应商乙" }
      })
    },
    paymentExecutionAllocation: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: "allocation-1",
          allocationType: "contract_due_payment",
          sourceRowId: "settlement-1",
          settlementId: "settlement-1",
          amountCents: 250_00n,
          allocationOrder: 1
        },
        {
          id: "allocation-2",
          allocationType: "advance_deduction",
          sourceRowId: "advance-1",
          settlementId: null,
          amountCents: 100_00n,
          allocationOrder: 1
        },
        {
          id: "allocation-3",
          allocationType: "contract_due_payment",
          sourceRowId: "settlement-2",
          settlementId: "settlement-2",
          amountCents: 350_00n,
          allocationOrder: 2
        }
      ])
    }
  };
}
