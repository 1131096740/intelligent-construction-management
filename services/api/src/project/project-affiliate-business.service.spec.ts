jest.mock("../contract-ledger/contract-proxy-capacity", () => ({ contractProxyPaid: jest.fn().mockResolvedValue(0n), contractProxyPaidForContract: jest.fn().mockResolvedValue(0n) }));
// 该套件验证原审批/归档职责；履约范围事务守卫由 contract-economic-* 与 PostgreSQL 套件独立覆盖。
jest.mock("../contract-ledger/contract-economic-coverage", () => ({ ...jest.requireActual("../contract-ledger/contract-economic-coverage"), assertEconomicContractReady: jest.fn().mockResolvedValue(undefined) }));
import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ProjectAffiliateBusinessService } from "./project-affiliate-business.service";

function roleTables(roleKey: string) {
  return {
    userPosition: { findMany: jest.fn().mockResolvedValue([]) },
    projectMember: {
      findMany: jest.fn().mockResolvedValue([{ positionKey: roleKey }])
    },
    position: { findMany: jest.fn().mockResolvedValue([]) }
  };
}

function contractFact(overrides: Record<string, unknown> = {}) {
  return {
    id: "contract-fact-1",
    ledgerId: "contract-ledger-1",
    projectId: "project-1",
    entryKind: "original",
    adjustsFactId: null,
    effectDirection: "increase",
    contractType: "material_purchase",
    externalContractReference: "GK-HT-2026-001",
    counterpartyName: "材料供应商",
    signedAt: new Date("2026-07-20T00:00:00.000Z"),
    amountNature: "fixed",
    amountCents: 100000n,
    advanceAllowed: false,
    advanceLimitCents: null,
    advanceTermsSummary: null,
    affiliateAssignmentId: "assignment-1",
    affiliateBusinessPartyVersionId: "party-version-1",
    affiliateNameSnapshot: "挂靠建设集团",
    basisType: "written",
    description: null,
    evidenceFileId: "contract-file-1",
    documentVersion: 1,
    fileContentSha256Snapshot: "a".repeat(64),
    idempotencyKey: "2dfca5de-eb12-4b9e-b093-e392653a5cdf",
    requestFingerprint: "b".repeat(64),
    recordedByUserId: "contract-1",
    recordedByRoleKey: "contract_staff",
    status: "confirmed",
    confirmedByUserId: "contract-director-1",
    confirmedAt: new Date("2026-07-28T00:00:00.000Z"),
    confirmationActionId: "e832035b-e073-4c04-8d43-b72583e99c32",
    confirmationSignatureVersionId: "signature-version-1",
    confirmationSignatureFileId: "signature-file-1",
    confirmationSignatureSha256: "c".repeat(64),
    createdAt: new Date("2026-07-27T00:00:00.000Z"),
    updatedAt: new Date("2026-07-28T00:00:00.000Z"),
    ...overrides
  };
}

function settlementFact(overrides: Record<string, unknown> = {}) {
  return {
    id: "settlement-fact-1",
    ledgerId: "settlement-ledger-1",
    projectId: "project-1",
    contractLedgerId: "contract-ledger-1",
    entryKind: "original",
    adjustsFactId: null,
    effectDirection: "increase",
    counterpartyName: "材料供应商",
    settledAt: new Date("2026-07-25T00:00:00.000Z"),
    periodLabel: "2026-07",
    amountCents: 50000n,
    affiliateAssignmentId: "assignment-1",
    affiliateBusinessPartyVersionId: "party-version-1",
    affiliateNameSnapshot: "挂靠建设集团",
    basisType: "written",
    description: null,
    evidenceFileId: "settlement-file-1",
    documentVersion: 1,
    fileContentSha256Snapshot: "d".repeat(64),
    idempotencyKey: "e974f2f0-5b2e-4e6a-9d9d-03b81e1868ad",
    requestFingerprint: "e".repeat(64),
    recordedByUserId: "budget-1",
    recordedByRoleKey: "budget_staff",
    status: "confirmed",
    confirmedByUserId: "budget-1",
    confirmedAt: new Date("2026-07-28T01:00:00.000Z"),
    confirmationActionId: "0763bc87-efb9-42dd-830f-e8f60ce3df59",
    confirmationSignatureVersionId: "signature-version-2",
    confirmationSignatureFileId: "signature-file-2",
    confirmationSignatureSha256: "f".repeat(64),
    createdAt: new Date("2026-07-27T01:00:00.000Z"),
    updatedAt: new Date("2026-07-28T01:00:00.000Z"),
    ...overrides
  };
}

function paymentFact(overrides: Record<string, unknown> = {}) {
  return {
    id: "payment-fact-1",
    ledgerId: "payment-ledger-1",
    projectId: "project-1",
    contractLedgerId: "contract-ledger-1",
    settlementLedgerId: "settlement-ledger-1",
    entryKind: "original",
    adjustsFactId: null,
    effectDirection: "increase",
    counterpartyName: "材料供应商",
    paidAt: new Date("2026-07-29T00:00:00.000Z"),
    amountCents: 5000n,
    paymentKind: "normal",
    externalPaymentReference: "BANK-20260729-001",
    affiliateAssignmentId: "assignment-1",
    affiliateBusinessPartyVersionId: "party-version-1",
    affiliateNameSnapshot: "挂靠建设集团",
    basisType: "oral",
    description: null,
    evidenceFileId: null,
    documentVersion: 1,
    fileContentSha256Snapshot: null,
    idempotencyKey: "cdad0cb7-2e78-48db-ae27-86253bf54bbd",
    requestFingerprint: "1".repeat(64),
    recordedByUserId: "finance-1",
    recordedByRoleKey: "finance_accountant",
    status: "pending_confirm",
    confirmedByUserId: null,
    confirmedAt: null,
    confirmationActionId: null,
    confirmationSignatureVersionId: null,
    confirmationSignatureFileId: null,
    confirmationSignatureSha256: null,
    createdAt: new Date("2026-07-29T01:00:00.000Z"),
    updatedAt: new Date("2026-07-29T01:00:00.000Z"),
    ...overrides
  };
}

describe("ProjectAffiliateBusinessService", () => {
  it.each([
    ["contract_staff", ["record_affiliate_contract_fact"]],
    ["contract_director", ["record_affiliate_contract_fact"]],
    ["finance_staff", []]
  ])("derives original contract record capability for %s", async (roleKey, expected) => {
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      companyEntityVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      ...roleTables(roleKey)
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx)
      )
    };
    const service = new ProjectAffiliateBusinessService(prisma as never);

    const capability = await service.getRecordCapability(
      "project-1",
      "actor-1",
      "contract",
      "original",
      undefined
    );

    expect(capability).toMatchObject({
      projectId: "project-1",
      businessType: "contract",
      entryKind: "original",
      availableActions: expected
    });
  });

  it.each([
    ["finance_accountant", []],
    ["finance_director", ["confirm_affiliate_fact", "supplement_affiliate_evidence"]]
  ])("derives oral payment fact capability for %s", async (roleKey, expected) => {
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      companyEntityVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      ...roleTables(roleKey),
      projectAffiliatePaymentFact: {
        findFirst: jest.fn().mockResolvedValue(paymentFact())
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx)
      )
    };
    const service = new ProjectAffiliateBusinessService(prisma as never);

    const capability = await service.getFactCapability(
      "project-1",
      "payment-fact-1",
      "actor-1",
      "payment"
    );

    expect(capability.availableActions).toEqual(expected);
  });

  it("rejects affiliate evidence upload before file storage for the wrong business role", async () => {
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      companyEntityVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      ...roleTables("employee"),
      projectAffiliateContractFact: { findFirst: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx)
      )
    };
    const service = new ProjectAffiliateBusinessService(prisma as never);

    await expect(
      service.assertEvidenceUploadAllowed(
        "project-1",
        "contract-fact-1",
        "employee-1",
        "contract"
      )
    ).rejects.toThrow("当前岗位不能为该施工企业外部事实补充依据");
    expect(tx.projectAffiliateContractFact.findFirst).not.toHaveBeenCalled();
  });

  it("allows contract_director to record and adjust affiliate contracts directly", async () => {
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      companyEntityVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      ...roleTables("contract_director"),
      projectAffiliateContractFact: {
        findMany: jest.fn().mockResolvedValue([contractFact()])
      },
      projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateBusinessEvidence: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx)
      )
    };
    const service = new ProjectAffiliateBusinessService(prisma as never);

    const result = await service.listFacts("project-1", "contract-director-1");

    expect(result.availableActions).toEqual(["record_contract", "record_settlement"]);
    expect(result.contracts[0].availableActions).toEqual([
      "supplement_evidence",
      "record_correction",
      "record_reversal"
    ]);
  });

  it("returns a payment request business code for correction receipts without replacing the hidden id", async () => {
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      companyEntityVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      ...roleTables("finance_accountant"),
      projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliatePaymentFact: {
        findMany: jest.fn().mockResolvedValue([
          paymentFact({ paymentRequestId: "payment-request-uuid-1" })
        ])
      },
      projectAffiliateBusinessEvidence: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          { id: "payment-request-uuid-1", code: "FK-2026-001" }
        ])
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx)
      )
    };
    const service = new ProjectAffiliateBusinessService(prisma as never);

    const result = await service.listFacts("project-1", "finance-1");

    expect(result.payments[0]).toMatchObject({
      paymentRequestId: "payment-request-uuid-1",
      paymentRequestCode: "FK-2026-001"
    });
  });

  it("does not create company approval work when recording an external affiliate contract", async () => {
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      companyEntityVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      projectAffiliateAssignment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "assignment-1",
            businessPartyId: "party-1",
            businessPartyVersionId: "party-version-1",
            affiliateNameSnapshot: "挂靠建设集团",
            affiliateCreditCodeSnapshot: "91310000AFFILIATE",
            effectiveFrom: new Date("2026-07-01T00:00:00.000Z")
          }
        ]),
        findFirst: jest.fn().mockResolvedValue({
          id: "assignment-1",
          businessPartyVersionId: "party-version-1",
          affiliateNameSnapshot: "挂靠建设集团",
          affiliateCreditCodeSnapshot: "91310000AFFILIATE"
        })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: "contract_staff" }])
      },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      fileObject: { findUnique: jest.fn() },
      projectAffiliateContractFact: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation(async ({ data }) => ({
          id: data.id,
          ...data,
          confirmedByUserId: null,
          confirmedAt: null,
          confirmationActionId: null,
          confirmationSignatureVersionId: null,
          confirmationSignatureFileId: null,
          confirmationSignatureSha256: null,
          createdAt: new Date("2026-07-29T03:00:00.000Z")
        }))
      },
      approvalInstance: { create: jest.fn() },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx)
      )
    };
    const service = new ProjectAffiliateBusinessService(prisma as never);

    const result = await service.recordContractFact("project-1", "contract-1", {
      contractType: "material_purchase",
      externalContractReference: "GK-HT-2026-001",
      counterpartyName: "材料供应商",
      signedAt: "2026-07-20",
      amountNature: "fixed",
      amountCents: "100000",
      basisType: "oral",
      advanceAllowed: false,
      idempotencyKey: "2dfca5de-eb12-4b9e-b093-e392653a5cdf"
    });

    expect(result).toMatchObject({
      status: "pending_confirm",
      availableActions: ["supplement_evidence", "void"]
    });
    expect(tx.approvalInstance.create).not.toHaveBeenCalled();
  });

  it("rejects a normal payment for a settlement-required contract without a confirmed settlement", async () => {
    const prisma = {
      $transaction: jest.fn(async (callback: (client: unknown) => unknown) =>
        callback({})
      )
    };
    const service = new ProjectAffiliateBusinessService(prisma as never);

    await expect(
      service.recordPaymentFact("project-1", "finance-1", {
        contractLedgerId: "contract-ledger-1",
        counterpartyName: "材料供应商",
        paidAt: "2026-07-29",
        amountCents: "5000",
        paymentKind: "normal",
        externalPaymentReference: "BANK-20260729-001",
        basisType: "oral",
        idempotencyKey: "cdad0cb7-2e78-48db-ae27-86253bf54bbd"
      })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each(["normal", "direct_contract"] as const)(
    "rejects a post-effective %s payment without an approved payment request",
    async (paymentKind) => {
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      companyEntityVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: {
        findFirst: jest.fn().mockResolvedValue({ id: "project-1" }),
        findUnique: jest.fn().mockResolvedValue({
          operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
        })
      },
      projectAffiliatePaymentFact: {
        findUnique: jest.fn().mockResolvedValue(null)
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx)
      )
    };
    const service = new ProjectAffiliateBusinessService(prisma as never);

      await expect(
        service.recordPaymentFact("project-1", "finance-1", {
        contractLedgerId: "contract-ledger-1",
        ...(paymentKind === "normal"
          ? { settlementLedgerId: "settlement-ledger-1" }
          : {}),
        counterpartyName: "材料供应商",
        paidAt: "2026-08-02",
        amountCents: "5000",
        paymentKind,
        externalPaymentReference: "BANK-20260802-001",
        basisType: "oral",
        idempotencyKey: "a87e7a4f-57c7-4c75-8a75-702d02b5d90a"
        })
      ).rejects.toThrow(
        "经营账生效日后的例外付款必须填写事后补录原因；正常付款请关联已审批付款申请"
      );
    }
  );

  it("rejects a future post-effective exceptional payment", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-08-17T00:00:00.000Z"));
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      companyEntityVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn().mockResolvedValue([{ id: "locked-row" }]),
      project: {
        findFirst: jest.fn().mockResolvedValue({ id: "project-1" }),
        findUnique: jest.fn().mockResolvedValue({
          operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
        })
      },
      ...roleTables("finance_accountant"),
      projectAffiliateContractFact: {
        findMany: jest.fn().mockResolvedValue([contractFact()])
      },
      projectAffiliateSettlementFact: {
        findMany: jest.fn().mockResolvedValue([settlementFact()])
      },
      projectAffiliatePaymentFact: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue(
          paymentFact({
            paidAt: new Date("2026-08-18T00:00:00.000Z"),
            paymentRequestId: null,
            description: "抢险付款事后据实补录"
          })
        )
      },
      fileObject: { findUnique: jest.fn() },
      approvalInstance: { create: jest.fn() },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx)
      )
    };
    const service = new ProjectAffiliateBusinessService(prisma as never);

    try {
      await expect(
        service.recordPaymentFact("project-1", "finance-1", {
          contractLedgerId: "contract-ledger-1",
          settlementLedgerId: "settlement-ledger-1",
          counterpartyName: "材料供应商",
          paidAt: "2026-08-18",
          amountCents: "5000",
          paymentKind: "normal",
          externalPaymentReference: "BANK-FUTURE-EXCEPTION-001",
          basisType: "oral",
          description: "抢险付款事后据实补录",
          idempotencyKey: "18e5064b-8082-4669-b745-56215c47aa2a"
        })
      ).rejects.toThrow("施工企业付款日期不能晚于当前时间");
    } finally {
      jest.useRealTimers();
    }

    expect(tx.projectAffiliatePaymentFact.create).not.toHaveBeenCalled();
  });

  it("records a post-effective exceptional payment for review without fabricating approval", async () => {
    const created = paymentFact({
      paidAt: new Date("2026-08-02T00:00:00.000Z"),
      paymentRequestId: null,
      description: "抢险当日已付，事后据实补录"
    });
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      companyEntityVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn().mockResolvedValue([{ id: "locked-row" }]),
      project: {
        findFirst: jest.fn().mockResolvedValue({ id: "project-1" }),
        findUnique: jest.fn().mockResolvedValue({
          operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
        })
      },
      ...roleTables("finance_director"),
      projectAffiliateContractFact: {
        findMany: jest.fn().mockResolvedValue([contractFact()])
      },
      projectAffiliateSettlementFact: {
        findMany: jest.fn().mockResolvedValue([settlementFact()])
      },
      projectAffiliatePaymentFact: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue(created)
      },
      fileObject: { findUnique: jest.fn() },
      approvalInstance: { create: jest.fn() },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx)
      )
    };
    const service = new ProjectAffiliateBusinessService(prisma as never);

    const result = await service.recordPaymentFact("project-1", "finance-1", {
      contractLedgerId: "contract-ledger-1",
      settlementLedgerId: "settlement-ledger-1",
      counterpartyName: "材料供应商",
      paidAt: "2026-08-02",
      amountCents: "5000",
      paymentKind: "normal",
      externalPaymentReference: "BANK-EXCEPTION-001",
      basisType: "oral",
      description: "抢险当日已付，事后据实补录",
      idempotencyKey: "fb4155df-2a44-48c6-a728-55fd10e59f9d"
    });

    expect(result).toMatchObject({
      status: "pending_confirm",
      paymentRequestId: null,
      description: "抢险当日已付，事后据实补录"
    });
    expect(tx.projectAffiliatePaymentFact.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        paymentRequestId: null,
        status: "pending_confirm",
        description: "抢险当日已付，事后据实补录"
      })
    });
    expect(tx.approvalInstance.create).not.toHaveBeenCalled();
    expect(tx.auditLog.create).toHaveBeenCalled();
  });

  it("records an external settlement without creating company approval work", async () => {
    const created = settlementFact({
      status: "pending_confirm",
      confirmedByUserId: null,
      confirmedAt: null,
      confirmationActionId: null,
      confirmationSignatureVersionId: null,
      confirmationSignatureFileId: null,
      confirmationSignatureSha256: null
    });
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      companyEntityVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      ...roleTables("contract_staff"),
      projectAffiliateContractFact: {
        findMany: jest.fn().mockResolvedValue([contractFact()])
      },
      projectAffiliateSettlementFact: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue(created)
      },
      projectAffiliateCompanyContract: {
        findFirst: jest.fn().mockResolvedValue({
          affiliateAssignmentId: "assignment-1",
          affiliateBusinessPartyVersionId: "party-version-1",
          id: "company-contract-1",
          contractReference: "UPPER-001",
          companyEntityNameSnapshot: "材料供应商"
        })
      },
      fileObject: { findUnique: jest.fn() },
      approvalInstance: { create: jest.fn() },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx)
      )
    };
    const service = new ProjectAffiliateBusinessService(prisma as never);

    await expect(
      service.recordSettlementFact("project-1", "contract-staff-1", {
        contractLedgerId: "company-contract-1",
        affiliateCompanyContractId: "company-contract-1",
        counterpartyName: "材料供应商",
        settledAt: "2026-07-28",
        periodLabel: "2026-07",
        amountCents: "50000",
        basisType: "oral",
        idempotencyKey: "e974f2f0-5b2e-4e6a-9d9d-03b81e1868ad"
      })
    ).resolves.toMatchObject({
      status: "pending_confirm",
      availableActions: ["supplement_evidence"]
    });
    expect(tx.approvalInstance.create).not.toHaveBeenCalled();
  });

  it("rejects a settlement correction below existing construction-enterprise payments", async () => {
    const target = settlementFact({ amountCents: 100000n });
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      companyEntityVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn().mockResolvedValue([{ id: target.id }]),
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      ...roleTables("contract_staff"),
      projectAffiliateContractFact: {
        findMany: jest.fn().mockResolvedValue([contractFact()])
      },
      projectAffiliateSettlementFact: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(target),
        findMany: jest.fn().mockResolvedValue([
          { effectDirection: "increase", amountCents: 100000n }
        ]),
        create: jest.fn()
      },
      projectAffiliatePaymentFact: {
        findMany: jest.fn().mockResolvedValue([
          { effectDirection: "increase", amountCents: 80000n }
        ])
      },
      projectUpstreamFundFact: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx)
      )
    };
    const service = new ProjectAffiliateBusinessService(prisma as never);

    await expect(
      service.recordSettlementFact("project-1", "contract-staff-1", {
        contractLedgerId: "contract-ledger-1",
        counterpartyName: "材料供应商",
        settledAt: "2026-07-28",
        periodLabel: "2026-07",
        amountCents: "30000",
        entryKind: "correction",
        effectDirection: "decrease",
        adjustsFactId: target.id,
        basisType: "oral",
        idempotencyKey: "settlement-correction-below-payment"
      })
    ).rejects.toThrow("施工企业结算有效金额不能低于已登记付款金额");
    expect(tx.projectAffiliateSettlementFact.create).not.toHaveBeenCalled();
  });

  it("does not let another pending settlement increase mask a decrease being recorded", async () => {
    const target = settlementFact({ amountCents: 100000n });
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      companyEntityVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn().mockResolvedValue([{ id: target.id }]),
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      ...roleTables("contract_staff"),
      projectAffiliateContractFact: {
        findMany: jest.fn().mockResolvedValue([contractFact()])
      },
      projectAffiliateSettlementFact: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(target),
        findMany: jest.fn().mockImplementation(
          async (args: { where?: { status?: unknown }; select?: { id?: boolean } }) => {
            if (args.select?.id) return [{ id: target.id }];
            return args.where?.status === "confirmed"
              ? [{ effectDirection: "increase", amountCents: 100000n }]
              : [
                  { effectDirection: "increase", amountCents: 100000n },
                  { effectDirection: "increase", amountCents: 100000n }
                ];
          }
        ),
        create: jest.fn().mockResolvedValue(settlementFact({
          id: "settlement-pending-decrease-1",
          entryKind: "correction",
          effectDirection: "decrease",
          amountCents: 50000n,
          status: "pending_confirm",
          confirmedByUserId: null,
          confirmedAt: null
        }))
      },
      projectAffiliatePaymentFact: {
        findMany: jest.fn().mockResolvedValue([
          { effectDirection: "increase", amountCents: 80000n }
        ])
      },
      projectUpstreamFundFact: {
        findMany: jest.fn().mockResolvedValue([])
      },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx)
      )
    };
    const service = new ProjectAffiliateBusinessService(prisma as never);

    await expect(
      service.recordSettlementFact("project-1", "contract-staff-1", {
        contractLedgerId: "contract-ledger-1",
        counterpartyName: "材料供应商",
        settledAt: "2026-07-28",
        periodLabel: "2026-07",
        amountCents: "50000",
        entryKind: "correction",
        effectDirection: "decrease",
        adjustsFactId: target.id,
        basisType: "oral",
        idempotencyKey: "settlement-pending-increase-must-not-mask-decrease"
      })
    ).rejects.toThrow("施工企业结算有效金额不能低于已登记付款金额");
    expect(tx.projectAffiliateSettlementFact.create).not.toHaveBeenCalled();
  });

  it("aggregates remittances linked to any fact in the settlement ledger", async () => {
    const target = settlementFact({ amountCents: 100000n });
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      companyEntityVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn().mockResolvedValue([{ id: target.id }]),
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      ...roleTables("contract_staff"),
      projectAffiliateContractFact: {
        findMany: jest.fn().mockResolvedValue([contractFact()])
      },
      projectAffiliateSettlementFact: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(target),
        findMany: jest.fn().mockImplementation(({ select }: { select?: { id?: boolean } }) =>
          select?.id
            ? [{ id: target.id }, { id: "settlement-correction-1" }]
            : [{ effectDirection: "increase", amountCents: 100000n }]
        ),
        create: jest.fn()
      },
      projectAffiliatePaymentFact: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectUpstreamFundFact: {
        findMany: jest.fn().mockResolvedValue([
          {
            affiliateSettlementFactId: "settlement-correction-1",
            effectDirection: "increase",
            amountCents: 80000n
          }
        ])
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx)
      )
    };
    const service = new ProjectAffiliateBusinessService(prisma as never);

    await expect(
      service.recordSettlementFact("project-1", "contract-staff-1", {
        contractLedgerId: "contract-ledger-1",
        counterpartyName: "材料供应商",
        settledAt: "2026-07-28",
        periodLabel: "2026-07",
        amountCents: "30000",
        entryKind: "correction",
        effectDirection: "decrease",
        adjustsFactId: target.id,
        basisType: "oral",
        idempotencyKey: "settlement-correction-below-remittance"
      })
    ).rejects.toThrow("施工企业结算有效金额不能低于已登记拨款金额");
    expect(tx.projectAffiliateSettlementFact.create).not.toHaveBeenCalled();
  });

  it("records a normal affiliate payment only against a confirmed matching settlement", async () => {
    const created = paymentFact();
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      companyEntityVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn().mockResolvedValue([{ id: "contract-fact-1" }]),
      project: {
        findFirst: jest.fn().mockResolvedValue({ id: "project-1" }),
        findUnique: jest.fn().mockResolvedValue({
          operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
        })
      },
      ...roleTables("finance_director"),
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-request-1",
          status: "approved_pending_payment",
          sourceType: "settlement",
          paymentSubjectType: "affiliate",
          contractId: "internal-contract-1",
          contractVersionId: "internal-contract-version-1",
          settlementId: "internal-settlement-1",
          approvedAmountCents: 5000n,
          requestedAmountCents: 5000n
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "internal-contract-version-1",
          contractId: "internal-contract-1",
          signingSubjectType: "affiliate",
          affiliateBusinessPartyVersionId: "party-version-1"
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          projectId: "project-1",
          counterparty: "材料供应商",
          code: "GK-HT-2026-001"
        })
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "internal-settlement-1",
          projectId: "project-1",
          contractVersionId: "internal-contract-version-1",
          status: "effective",
          periodLabel: "2026-07"
        })
      },
      projectAffiliateContractFact: {
        findMany: jest.fn().mockResolvedValue([contractFact()])
      },
      projectAffiliateSettlementFact: {
        findMany: jest.fn().mockResolvedValue([settlementFact()])
      },
      projectAffiliatePaymentFact: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue(created)
      },
      fileObject: { findUnique: jest.fn() },
      approvalInstance: { create: jest.fn() },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx)
      )
    };
    const service = new ProjectAffiliateBusinessService(prisma as never);

    const result = await service.recordPaymentFact("project-1", "finance-1", {
      contractLedgerId: "contract-ledger-1",
      settlementLedgerId: "settlement-ledger-1",
      counterpartyName: "材料供应商",
      paidAt: "2026-08-02",
      amountCents: "5000",
      paymentKind: "normal",
      externalPaymentReference: "BANK-20260729-001",
      paymentRequestId: "payment-request-1",
      basisType: "oral",
      idempotencyKey: "cdad0cb7-2e78-48db-ae27-86253bf54bbd"
    });

    expect(result).toMatchObject({
      id: "payment-fact-1",
      paymentSubjectType: "affiliate",
      companyCashExecutionAllowed: false,
      availableActions: ["confirm", "supplement_evidence"]
    });
    expect(tx.approvalInstance.create).not.toHaveBeenCalled();
    expect(tx.projectAffiliatePaymentFact.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        contractLedgerId: "contract-ledger-1",
        settlementLedgerId: "settlement-ledger-1",
        paymentKind: "normal",
        affiliateAssignmentId: "assignment-1",
        amountCents: 5000n
      })
    });

    tx.contract.findUnique.mockResolvedValueOnce({
      projectId: "project-1",
      counterparty: "材料供应商",
      code: "GK-HT-OTHER"
    });
    await expect(
      service.recordPaymentFact("project-1", "finance-1", {
        contractLedgerId: "contract-ledger-1",
        settlementLedgerId: "settlement-ledger-1",
        counterpartyName: "材料供应商",
        paidAt: "2026-08-02",
        amountCents: "5000",
        paymentKind: "normal",
        externalPaymentReference: "BANK-CROSS-CONTRACT",
        paymentRequestId: "payment-request-1",
        basisType: "oral",
        idempotencyKey: "payment-cross-contract"
      })
    ).rejects.toThrow("施工企业付款申请必须与外部合同台账一致");

    tx.contract.findUnique.mockResolvedValueOnce({
      projectId: "project-1",
      counterparty: "材料供应商",
      code: "GK-HT-2026-001"
    });
    tx.settlement.findUnique.mockResolvedValueOnce({
      id: "internal-settlement-1",
      projectId: "project-1",
      contractVersionId: "internal-contract-version-1",
      status: "effective",
      periodLabel: "2026-06"
    });
    await expect(
      service.recordPaymentFact("project-1", "finance-1", {
        contractLedgerId: "contract-ledger-1",
        settlementLedgerId: "settlement-ledger-1",
        counterpartyName: "材料供应商",
        paidAt: "2026-08-02",
        amountCents: "5000",
        paymentKind: "normal",
        externalPaymentReference: "BANK-CROSS-SETTLEMENT",
        paymentRequestId: "payment-request-1",
        basisType: "oral",
        idempotencyKey: "payment-cross-settlement"
      })
    ).rejects.toThrow("施工企业正常付款申请必须与外部结算台账一致");

    tx.contract.findUnique.mockResolvedValueOnce({
      projectId: "project-1",
      counterparty: "材料供应商",
      code: "GK-HT-2026-001"
    });
    tx.settlement.findUnique.mockResolvedValueOnce({
      id: "internal-settlement-1",
      projectId: "project-1",
      contractVersionId: "internal-contract-version-1",
      status: "effective",
      periodLabel: "2026-07"
    });
    tx.projectAffiliateSettlementFact.findMany
      .mockResolvedValueOnce([settlementFact()])
      .mockResolvedValueOnce([
        settlementFact(),
        settlementFact({
          id: "settlement-fact-2",
          ledgerId: "settlement-ledger-2"
        })
      ]);
    await expect(
      service.recordPaymentFact("project-1", "finance-1", {
        contractLedgerId: "contract-ledger-1",
        settlementLedgerId: "settlement-ledger-1",
        counterpartyName: "材料供应商",
        paidAt: "2026-08-02",
        amountCents: "5000",
        paymentKind: "normal",
        externalPaymentReference: "BANK-AMBIGUOUS-SETTLEMENT",
        paymentRequestId: "payment-request-1",
        basisType: "oral",
        idempotencyKey: "payment-ambiguous-settlement"
      })
    ).rejects.toThrow("同一合同和期间存在多笔外部结算，请先明确付款申请对应的债务");
  });

  it("blocks new construction enterprise advances and preserves replay and correction of an existing advance", async () => {
    const advanceContract = contractFact({
      advanceAllowed: true,
      advanceLimitCents: 20000n,
      advanceTermsSummary: "签约后可预付不超过 20,000 分"
    });
    const historical = paymentFact({
      settlementLedgerId: null,
      paymentRequestId: null,
      paymentKind: "advance",
      externalPaymentReference: "BANK-ADVANCE-001",
      amountCents: 10000n,
      recordedByUserId: "finance-director-1",
      recordedByRoleKey: "finance_director",
      status: "confirmed",
      requestFingerprint: "b7286bd1c42748a61899c6fd9d9eee890720d0a44d1bfcfd38b712a8d79ea54b"
    });
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      companyEntityVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn().mockResolvedValue([{ id: "contract-fact-1" }]),
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      ...roleTables("finance_director"),
      projectAffiliateContractFact: {
        findMany: jest.fn().mockResolvedValue([advanceContract])
      },
      projectAffiliateSettlementFact: { findMany: jest.fn() },
      projectAffiliatePaymentFact: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(historical),
        findMany: jest.fn(async ({ where }: { where: { adjustsFactId?: string } }) =>
          where.adjustsFactId ? [] : [historical]
        ),
        create: jest.fn(async ({ data }) => ({ ...historical, ...data }))
      },
      fileObject: { findUnique: jest.fn() },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx)
      )
    };
    const service = new ProjectAffiliateBusinessService(prisma as never);

    const original = {
      contractLedgerId: "contract-ledger-1",
      counterpartyName: "材料供应商",
      paidAt: "2026-07-29",
      amountCents: "10000",
      paymentKind: "advance",
      basisType: "oral",
      idempotencyKey: "46e34999-5ccf-4a18-b010-46ed35fc37d7"
    } as const;
    const registration = { ...original, externalPaymentReference: "BANK-ADVANCE-001" };
    const record = (input: Parameters<typeof service.recordPaymentFact>[2]) =>
      service.recordPaymentFact("project-1", "finance-director-1", input);
    await expect(record(registration)).rejects.toThrow("施工企业预付款已停止新增登记");
    tx.projectAffiliatePaymentFact.findUnique.mockResolvedValueOnce(historical);
    await expect(record(registration)).resolves.toMatchObject({
      id: historical.id, paymentKind: "advance", status: "confirmed"
    });
    expect(tx.projectAffiliatePaymentFact.create).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();

    await expect(record({
      ...original,
      amountCents: "1000",
      entryKind: "correction",
      effectDirection: "decrease",
      adjustsFactId: historical.id,
      idempotencyKey: "66e34999-5ccf-4a18-b010-46ed35fc37d7"
    })).resolves.toMatchObject({
      adjustsFactId: historical.id, paymentKind: "advance", entryKind: "correction", status: "pending_confirm"
    });
  });

  it.each(["advance", "direct_contract"] as const)(
    "enforces the new registration policy for post-effective %s payments with an approved request",
    async (paymentKind) => {
      const contract =
        paymentKind === "advance"
          ? contractFact({ advanceAllowed: true, advanceLimitCents: 20000n })
          : contractFact({ contractType: "general_direct_payment" });
      const created = paymentFact({
        settlementLedgerId: null,
        paymentRequestId: "payment-request-1",
        paymentKind,
        paidAt: new Date("2026-08-02T00:00:00.000Z")
      });
      const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      companyEntityVersion: { findFirst: jest.fn().mockResolvedValue(null) },
        $queryRaw: jest.fn().mockResolvedValue([{ id: "payment-request-1" }]),
        project: {
          findFirst: jest.fn().mockResolvedValue({ id: "project-1" }),
          findUnique: jest.fn().mockResolvedValue({
            operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
          })
        },
        ...roleTables("finance_director"),
        paymentRequest: {
          findFirst: jest.fn().mockResolvedValue({
            id: "payment-request-1",
            status: "approved_pending_payment",
            sourceType: paymentKind === "advance" ? "contract_advance" : "contract_due",
            paymentSubjectType: "affiliate",
            contractId: "internal-contract-1",
            contractVersionId: "internal-contract-version-1",
            settlementId: null,
            approvedAmountCents: 5000n,
            requestedAmountCents: 5000n
          })
        },
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "internal-contract-version-1",
            contractId: "internal-contract-1",
            signingSubjectType: "affiliate",
            affiliateBusinessPartyVersionId: "party-version-1"
          })
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            projectId: "project-1",
            counterparty: "材料供应商",
            code: "GK-HT-2026-001"
          })
        },
        projectAffiliateContractFact: {
          findMany: jest.fn().mockResolvedValue([contract])
        },
        projectAffiliateSettlementFact: {
          findMany: jest.fn()
        },
        projectAffiliatePaymentFact: {
          findUnique: jest.fn().mockResolvedValue(null),
          findMany: jest.fn().mockResolvedValue([]),
          create: jest.fn().mockResolvedValue(created)
        },
        fileObject: { findUnique: jest.fn() },
        auditLog: { create: jest.fn() }
      };
      const prisma = {
        $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
          callback(tx)
        )
      };
      const service = new ProjectAffiliateBusinessService(prisma as never);

      const registration = service.recordPaymentFact("project-1", "finance-1", {
        contractLedgerId: "contract-ledger-1",
        counterpartyName: "材料供应商",
        paidAt: "2026-08-02",
        amountCents: "5000",
        paymentKind,
        externalPaymentReference: `BANK-${paymentKind}-001`,
        paymentRequestId: "payment-request-1",
        basisType: "oral",
        idempotencyKey: "56e34999-5cc7-4a18-b010-46ed35fc37d7"
      });
      if (paymentKind === "advance") {
        await expect(registration).rejects.toThrow("施工企业预付款已停止新增登记");
        expect(tx.projectAffiliatePaymentFact.create).not.toHaveBeenCalled();
      } else {
        await expect(registration).resolves.toMatchObject({ paymentKind, settlementLedgerId: null });
      }
    }
  );

  it("rejects a payment whose counterparty differs from the contract and settlement subject", async () => {
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      companyEntityVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn().mockResolvedValue([{ id: "contract-fact-1" }]),
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      ...roleTables("finance_director"),
      projectAffiliateContractFact: {
        findMany: jest.fn().mockResolvedValue([contractFact()])
      },
      projectAffiliateSettlementFact: {
        findMany: jest.fn().mockResolvedValue([settlementFact()])
      },
      projectAffiliatePaymentFact: {
        findUnique: jest.fn().mockResolvedValue(null)
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx)
      )
    };
    const service = new ProjectAffiliateBusinessService(prisma as never);

    await expect(
      service.recordPaymentFact("project-1", "finance-1", {
        contractLedgerId: "contract-ledger-1",
        settlementLedgerId: "settlement-ledger-1",
        counterpartyName: "另一供应商",
        paidAt: "2026-07-29",
        amountCents: "5000",
        paymentKind: "normal",
        externalPaymentReference: "BANK-20260729-002",
        basisType: "oral",
        idempotencyKey: "fc09b6c6-f1d2-44e1-af8b-688042ed980b"
      })
    ).rejects.toThrow("付款对象必须与施工企业对下合同相对方完全一致");
  });

  it("confirms a settlement decrease that leaves registered payments overpaid (OPS-05)", async () => {
    const confirmedAt = new Date("2026-07-29T04:00:00.000Z");
    const pendingDecrease = settlementFact({
      id: "settlement-decrease-1",
      entryKind: "correction",
      adjustsFactId: "settlement-fact-1",
      effectDirection: "decrease",
      amountCents: 80000n,
      status: "pending_confirm",
      confirmedByUserId: null,
      confirmedAt: null,
      confirmationActionId: null
    });
    const confirmed = {
      ...pendingDecrease,
      status: "confirmed",
      confirmedByUserId: "budget-1",
      confirmedAt,
      confirmationActionId: "settlement-confirm-decrease",
      confirmationSignatureVersionId: "signature-version-2",
      confirmationSignatureFileId: "signature-file-2",
      confirmationSignatureSha256: "f".repeat(64)
    };
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      companyEntityVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ id: "project-1" }])
        .mockResolvedValueOnce([{ id: "settlement-decrease-1" }])
        .mockResolvedValueOnce([{ id: "settlement-ledger-1" }])
        .mockResolvedValueOnce([{ id: "budget-1", isActive: true, name: "签批人甲" }])
        .mockResolvedValueOnce([
          {
            id: "signature-version-2",
            fileId: "signature-file-2",
            contentSha256: "f".repeat(64)
          }
        ])
        .mockResolvedValueOnce([
          {
            id: "signature-file-2",
            contentSha256: "f".repeat(64),
            storageStatus: "active"
          }
        ]),
      ...roleTables("contract_director"),
      projectAffiliateSettlementFact: {
        findUnique: jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(confirmed),
        findFirst: jest.fn().mockResolvedValue(pendingDecrease),
        findMany: jest.fn().mockImplementation(
          async (args: { where?: { OR?: unknown[] }; select?: { id?: boolean } }) =>
            args.select?.id
              ? [
                  { id: "settlement-fact-1" },
                  { id: "settlement-decrease-1" }
                ]
              : args.where?.OR
                ? [
                    { effectDirection: "increase", amountCents: 100000n },
                    { effectDirection: "decrease", amountCents: 80000n }
                  ]
                : [
                    { effectDirection: "increase", amountCents: 100000n },
                    { effectDirection: "decrease", amountCents: 80000n },
                    { effectDirection: "increase", amountCents: 100000n }
                  ]
        ),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      projectAffiliatePaymentFact: {
        findMany: jest.fn().mockResolvedValue([
          { effectDirection: "increase", amountCents: 90000n }
        ])
      },
      projectUpstreamFundFact: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx)
      )
    };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const operatingSources = {
      appendConfirmedSourceIfEnabledInTransaction: jest.fn()
    };
    const service = new ProjectAffiliateBusinessService(
      prisma as never,
      undefined,
      auth as never,
      operatingSources as never
    );

    await expect(
      service.confirmSettlementFact(
        "project-1",
        "settlement-decrease-1",
        "contract-director-1",
        {
          confirmationPassword: "current-password",
          confirmationActionId: "settlement-confirm-decrease"
        },
        confirmedAt
      )
    ).resolves.toMatchObject({ status: "confirmed" });
    expect(tx.projectAffiliateSettlementFact.updateMany).toHaveBeenCalledTimes(1);
  });

  it("requires a finance director to confirm an oral payment and freezes the signature", async () => {
    const confirmedAt = new Date("2026-07-29T04:00:00.000Z");
    const confirmed = paymentFact({
      status: "confirmed",
      confirmedByUserId: "finance-director-1",
      confirmedAt,
      confirmationActionId: "439f38e7-d374-4275-9066-794a59a1cf0d",
      confirmationSignatureVersionId: "signature-version-3",
      confirmationSignatureFileId: "signature-file-3",
      confirmationSignatureSha256: "9".repeat(64)
    });
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      companyEntityVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ id: "project-1" }])
        .mockResolvedValueOnce([{ id: "payment-fact-1" }])
        .mockResolvedValueOnce([{ id: "settlement-1" }])
        .mockResolvedValueOnce([{ id: "finance-director-1", isActive: true, name: "签批人甲" }])
        .mockResolvedValueOnce([
          {
            id: "signature-version-3",
            fileId: "signature-file-3",
            contentSha256: "9".repeat(64)
          }
        ])
        .mockResolvedValueOnce([
          {
            id: "signature-file-3",
            contentSha256: "9".repeat(64),
            storageStatus: "active"
          }
        ]),
      ...roleTables("finance_director"),
      projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([{...settlementFact(),amountCents:100000000n,effectDirection:"increase"}]) },
      projectAffiliatePaymentFact: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(confirmed),
        findFirst: jest.fn().mockResolvedValue(paymentFact()),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      projectUpstreamFundFact: {
        findMany: jest.fn().mockResolvedValue([])
      },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx)
      )
    };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const service = new ProjectAffiliateBusinessService(
      prisma as never,
      undefined,
      auth as never
    );

    const result = await service.confirmPaymentFact(
      "project-1",
      "payment-fact-1",
      "finance-director-1",
      {
        confirmationPassword: "current-password",
        confirmationActionId: "439f38e7-d374-4275-9066-794a59a1cf0d"
      },
      confirmedAt
    );

    expect(result).toMatchObject({
      status: "confirmed",
      confirmationSignatureVersionId: "signature-version-3",
      availableActions: [
        "supplement_evidence",
        "record_correction",
        "record_reversal"
      ],
      settlementCoverage: { overpaidCents: "0", overpaid: false }
    });
    expect(auth.confirmPassword).toHaveBeenCalledWith(
      "finance-director-1",
      "current-password"
    );
    expect(tx.projectAffiliatePaymentFact.updateMany).toHaveBeenCalledWith({
      where: {
        id: "payment-fact-1",
        projectId: "project-1",
        status: "pending_confirm",
        confirmationActionId: null
      },
      data: expect.objectContaining({
        status: "confirmed",
        confirmationActionId: "439f38e7-d374-4275-9066-794a59a1cf0d",
        confirmationSignatureFileId: "signature-file-3"
      })
    });
  });

  it.each([
    ["comprehensive_director", ["record_affiliate_payment_fact"]],
    ["finance_accountant", []],
    ["finance_director", ["record_affiliate_payment_fact"]],
    ["finance_staff", []],
    ["contract_staff", []],
    ["employee", []]
  ])("derives original payment record capability for %s matching recordPaymentFact authorization", async (roleKey, expected) => {
    const tx = {
      contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
      upwardReceiptMatch: { findMany: jest.fn().mockResolvedValue([]) },
      companyEntityVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      ...roleTables(roleKey)
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx)
      )
    };
    const service = new ProjectAffiliateBusinessService(prisma as never);

    const capability = await service.getRecordCapability(
      "project-1",
      "actor-1",
      "payment",
      "original",
      undefined
    );

    expect(capability).toMatchObject({
      projectId: "project-1",
      businessType: "payment",
      entryKind: "original",
      availableActions: expected
    });
  });

  it.each([
    ["comprehensive_director", "correction", "confirmed", ["record_affiliate_payment_fact"]],
    ["comprehensive_director", "reversal", "confirmed", ["record_affiliate_payment_fact"]],
    ["comprehensive_director", "correction", "pending_confirm", []],
    ["finance_staff", "correction", "confirmed", []]
  ])("derives payment %s capability for %s on %s target", async (roleKey, entryKind, targetStatus, expected) => {
    const tx = {
      contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
      upwardReceiptMatch: { findMany: jest.fn().mockResolvedValue([]) },
      companyEntityVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      ...roleTables(roleKey),
      projectAffiliatePaymentFact: {
        findFirst: jest.fn().mockResolvedValue(
          paymentFact({ status: targetStatus, entryKind: "original", basisType: "written" })
        )
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx)
      )
    };
    const service = new ProjectAffiliateBusinessService(prisma as never);

    const capability = await service.getRecordCapability(
      "project-1",
      "actor-1",
      "payment",
      entryKind,
      "payment-fact-1"
    );

    expect(capability.availableActions).toEqual(expected);
  });

  it("includes record_payment and confirmed payment adjustment actions for comprehensive_director while keeping confirm/evidence finance-only", async () => {
    const tx = {
      contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
      upwardReceiptMatch: { findMany: jest.fn().mockResolvedValue([]) },
      companyEntityVersion: { findFirst: jest.fn().mockResolvedValue(null) },
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      ...roleTables("comprehensive_director"),
      projectAffiliateContractFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
      projectAffiliatePaymentFact: {
        findMany: jest.fn().mockResolvedValue([
          paymentFact({ id: "payment-confirmed", status: "confirmed", basisType: "written" }),
          paymentFact({ id: "payment-pending", status: "pending_confirm", basisType: "written" })
        ]),
        findFirst: jest
          .fn()
          .mockResolvedValueOnce(
            paymentFact({ id: "payment-confirmed", status: "confirmed", basisType: "written" })
          )
          .mockResolvedValueOnce(
            paymentFact({ id: "payment-pending", status: "pending_confirm", basisType: "written" })
          )
      },
      projectAffiliateBusinessEvidence: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
        callback(tx)
      )
    };
    const service = new ProjectAffiliateBusinessService(prisma as never);

    const list = await service.listFacts("project-1", "comprehensive-1");
    expect(list.availableActions).toEqual(["record_payment"]);
    expect(list.payments[0].availableActions).toEqual(["record_correction", "record_reversal"]);
    expect(list.payments[1].availableActions).toEqual([]);

    const confirmedFactCapability = await service.getFactCapability(
      "project-1",
      "payment-confirmed",
      "comprehensive-1",
      "payment"
    );
    const pendingFactCapability = await service.getFactCapability(
      "project-1",
      "payment-pending",
      "comprehensive-1",
      "payment"
    );
    expect(confirmedFactCapability.availableActions).toEqual([]);
    expect(pendingFactCapability.availableActions).toEqual([]);
  });

  describe("voidPendingContractFact", () => {
    function buildVoidFixture(options: {
      roleKeys: string[];
      factOverrides?: Record<string, unknown>;
      updateCount?: number;
      confirmPasswordError?: Error;
    }) {
      const pendingFact = contractFact({
        status: "pending_confirm",
        recordedByUserId: "contract-staff-1",
        confirmedByUserId: null,
        confirmedAt: null,
        confirmationActionId: null,
        confirmationSignatureVersionId: null,
        confirmationSignatureFileId: null,
        confirmationSignatureSha256: null,
        voidedAt: null,
        voidedByUserId: null,
        voidReason: null,
        ...options.factOverrides
      });
      const voidedAt = new Date("2026-12-16T08:30:00.000Z");
      let currentFact = { ...pendingFact };
      const updateMany = jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        if ((options.updateCount ?? 1) === 1) {
          currentFact = { ...currentFact, ...data };
        }
        return { count: options.updateCount ?? 1 };
      });
      const auditRecord = jest.fn().mockResolvedValue(undefined);
      const confirmPassword = options.confirmPasswordError
        ? jest.fn().mockRejectedValue(options.confirmPasswordError)
        : jest.fn().mockResolvedValue(undefined);

      const roles = {
        userPosition: { findMany: jest.fn().mockResolvedValue([]) },
        projectMember: {
          findMany: jest.fn().mockResolvedValue(
            options.roleKeys.map((positionKey) => ({ positionKey }))
          )
        },
        position: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const tx = {
        ...roles,
        $queryRaw: jest.fn().mockResolvedValue([{ id: "project-1" }]),
        project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
        projectAffiliateContractFact: {
          findFirst: jest.fn(async () => currentFact),
          findUnique: jest.fn(async () => currentFact),
          findMany: jest.fn(async () => [currentFact]),
          updateMany
        },
        projectAffiliateSettlementFact: { findMany: jest.fn().mockResolvedValue([]) },
        projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) },
        projectAffiliateBusinessEvidence: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const prisma = {
        ...roles,
        projectAffiliateContractFact: tx.projectAffiliateContractFact,
        $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
      };
      const service = new ProjectAffiliateBusinessService(
        prisma as never,
        { record: auditRecord } as never,
        { confirmPassword } as never
      );
      return { service, tx, prisma, updateMany, auditRecord, confirmPassword, voidedAt };
    }

    it("allows the original recorder to void a pending_confirm contract fact and records an audit log", async () => {
      const { service, updateMany, auditRecord, confirmPassword, voidedAt } = buildVoidFixture({
        roleKeys: ["contract_staff"]
      });

      const result = await service.voidPendingContractFact(
        "project-1",
        "contract-fact-1",
        "contract-staff-1",
        {
          confirmationPassword: "valid-password",
          voidReason: "录错相对方，已重新录入正式合同"
        },
        voidedAt
      );

      expect(confirmPassword).toHaveBeenCalledWith("contract-staff-1", "valid-password");
      expect(updateMany).toHaveBeenCalledWith({
        where: {
          id: "contract-fact-1",
          projectId: "project-1",
          status: "pending_confirm",
          confirmedAt: null,
          confirmationActionId: null
        },
        data: {
          status: "voided",
          voidedAt,
          voidedByUserId: "contract-staff-1",
          voidReason: "录错相对方，已重新录入正式合同"
        }
      });
      expect(auditRecord).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          actorUserId: "contract-staff-1",
          action: "project.affiliate_contract_fact.void",
          businessType: "project_affiliate_contract_fact",
          businessId: "contract-fact-1",
          metadata: expect.objectContaining({
            projectId: "project-1",
            voidReason: "录错相对方，已重新录入正式合同",
            externalContractReference: "GK-HT-2026-001",
            counterpartyName: "材料供应商"
          })
        })
      );
      expect(result).toMatchObject({
        id: "contract-fact-1",
        status: "voided",
        voidedAt,
        voidedByUserId: "contract-staff-1",
        voidReason: "录错相对方，已重新录入正式合同",
        availableActions: []
      });
    });

    it("allows the project contract_director to void another user's pending_confirm contract fact", async () => {
      const { service, updateMany, auditRecord, voidedAt } = buildVoidFixture({
        roleKeys: ["contract_director"]
      });

      const result = await service.voidPendingContractFact(
        "project-1",
        "contract-fact-1",
        "contract-director-9",
        {
          confirmationPassword: "director-password",
          voidReason: "相对方填写有误，主管撤回作废"
        },
        voidedAt
      );

      expect(updateMany).toHaveBeenCalledTimes(1);
      expect(auditRecord).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          actorUserId: "contract-director-9",
          action: "project.affiliate_contract_fact.void",
          businessType: "project_affiliate_contract_fact",
          businessId: "contract-fact-1"
        })
      );
      expect(result).toMatchObject({
        status: "voided",
        voidedByUserId: "contract-director-9",
        availableActions: []
      });
    });

    it("rejects unauthorized roles and other contract_staff who did not record the fact", async () => {
      for (const roleKeys of [["finance_staff"], ["contract_staff"], ["project_manager"]]) {
        const { service, updateMany, confirmPassword } = buildVoidFixture({ roleKeys });
        await expect(
          service.voidPendingContractFact("project-1", "contract-fact-1", "other-user-2", {
            confirmationPassword: "pw",
            voidReason: "尝试越权作废"
          })
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(confirmPassword).not.toHaveBeenCalled();
        expect(updateMany).not.toHaveBeenCalled();
      }
    });

    it("rejects super_admin even if also holding contract_director or matching recorder", async () => {
      const { service, updateMany, confirmPassword } = buildVoidFixture({
        roleKeys: ["super_admin", "contract_director"]
      });
      await expect(
        service.voidPendingContractFact("project-1", "contract-fact-1", "contract-staff-1", {
          confirmationPassword: "pw",
          voidReason: "系统管理员不能操作业务"
        })
      ).rejects.toMatchObject({
        status: 403,
        message: "系统管理员不可作废业务合同事实"
      });
      expect(confirmPassword).not.toHaveBeenCalled();
      expect(updateMany).not.toHaveBeenCalled();
    });

    it("rejects voiding an already confirmed contract fact", async () => {
      const { service, updateMany, confirmPassword } = buildVoidFixture({
        roleKeys: ["contract_director"],
        factOverrides: {
          status: "confirmed",
          confirmedByUserId: "contract-director-1",
          confirmedAt: new Date("2026-07-28T00:00:00.000Z"),
          confirmationActionId: "e832035b-e073-4c04-8d43-b72583e99c32"
        }
      });

      await expect(
        service.voidPendingContractFact("project-1", "contract-fact-1", "contract-director-1", {
          confirmationPassword: "pw",
          voidReason: "试图作废已确认记录"
        })
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(confirmPassword).not.toHaveBeenCalled();
      expect(updateMany).not.toHaveBeenCalled();
    });

    it("rejects voiding an already voided contract fact", async () => {
      const { service, updateMany, confirmPassword } = buildVoidFixture({
        roleKeys: ["contract_director"],
        factOverrides: {
          status: "voided",
          voidedAt: new Date("2026-12-16T08:00:00.000Z"),
          voidedByUserId: "contract-director-1",
          voidReason: "已作废"
        }
      });

      await expect(
        service.voidPendingContractFact("project-1", "contract-fact-1", "contract-director-1", {
          confirmationPassword: "pw",
          voidReason: "重复作废"
        })
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(confirmPassword).not.toHaveBeenCalled();
      expect(updateMany).not.toHaveBeenCalled();
    });

    it("rejects blank voidReason or blank confirmationPassword", async () => {
      const { service, updateMany, confirmPassword } = buildVoidFixture({
        roleKeys: ["contract_director"]
      });

      await expect(
        service.voidPendingContractFact("project-1", "contract-fact-1", "contract-director-1", {
          confirmationPassword: "pw",
          voidReason: "   "
        })
      ).rejects.toMatchObject({ status: 400, message: "请填写作废原因" });

      await expect(
        service.voidPendingContractFact("project-1", "contract-fact-1", "contract-director-1", {
          confirmationPassword: "  ",
          voidReason: "录错单位"
        })
      ).rejects.toMatchObject({ status: 400, message: "请输入当前登录密码" });

      expect(confirmPassword).not.toHaveBeenCalled();
      expect(updateMany).not.toHaveBeenCalled();
    });

    it("exposes void capability and list availableActions only for authorized pending_confirm contracts and none for voided rows", async () => {
      const recorderFixture = buildVoidFixture({ roleKeys: ["contract_staff"] });
      const recorderCap = await recorderFixture.service.getFactCapability(
        "project-1",
        "contract-fact-1",
        "contract-staff-1",
        "contract"
      );
      expect(recorderCap.availableActions).toContain("void_affiliate_contract_fact");

      const otherStaffCap = await recorderFixture.service.getFactCapability(
        "project-1",
        "contract-fact-1",
        "contract-staff-other",
        "contract"
      );
      expect(otherStaffCap.availableActions).not.toContain("void_affiliate_contract_fact");

      const directorFixture = buildVoidFixture({ roleKeys: ["contract_director"] });
      const directorList = await directorFixture.service.listFacts("project-1", "contract-director-9");
      expect(directorList.contracts[0].availableActions).toContain("void");
      expect(directorList.contracts[0].availableActions).toContain("confirm");

      const superAdminFixture = buildVoidFixture({ roleKeys: ["super_admin"] });
      const superAdminCap = await superAdminFixture.service.getFactCapability(
        "project-1",
        "contract-fact-1",
        "contract-staff-1",
        "contract"
      );
      expect(superAdminCap.availableActions).toEqual([]);

      const voidedFixture = buildVoidFixture({
        roleKeys: ["contract_director"],
        factOverrides: {
          status: "voided",
          voidedAt: new Date("2026-12-16T08:00:00.000Z"),
          voidedByUserId: "contract-director-1",
          voidReason: "误录作废"
        }
      });
      const voidedCap = await voidedFixture.service.getFactCapability(
        "project-1",
        "contract-fact-1",
        "contract-director-1",
        "contract"
      );
      expect(voidedCap.availableActions).toEqual([]);
      const voidedList = await voidedFixture.service.listFacts("project-1", "contract-director-1");
      expect(voidedList.contracts[0].availableActions).toEqual([]);
    });

    it("rejects supplementing evidence on a voided contract fact", async () => {
      const { service } = buildVoidFixture({
        roleKeys: ["contract_director"],
        factOverrides: {
          status: "voided",
          voidedAt: new Date("2026-12-16T08:00:00.000Z"),
          voidedByUserId: "contract-director-1",
          voidReason: "误录作废"
        }
      });
      await expect(
        service.assertEvidenceUploadAllowed(
          "project-1",
          "contract-fact-1",
          "contract-director-1",
          "contract"
        )
      ).rejects.toMatchObject({
        status: 400,
        message: "已作废的施工企业外部事实不能补充依据"
      });
    });
  });
});

it("maps only the enterprise bank event duplicate to the payment conflict", async () => {
  const findUnique = jest.fn().mockResolvedValue(null);
  const transaction = jest.fn();
  const service = new ProjectAffiliateBusinessService({
    $transaction: transaction, projectAffiliatePaymentFact: { findUnique }
  } as never);
  const record = () => service.recordPaymentFact("project-1", "finance-1", {
    contractLedgerId: "contract-ledger-1", settlementLedgerId: "settlement-ledger-1",
    counterpartyName: "材料供应商", paidAt: "2026-08-02", amountCents: "5000", paymentKind: "normal",
    externalPaymentReference: "BANK-DUPLICATE-001", basisType: "oral", idempotencyKey: "bank-duplicate-001"
  });
  const databaseError = (code: string, message: string) => new Prisma.PrismaClientUnknownRequestError(
    `PostgresError { code: "${code}", message: "${message}", severity: "ERROR" }`, { clientVersion: "5.22.0" }
  );
  const duplicate = "施工企业该银行流水已登记，不得跨入口重复付款";
  for (const other of [databaseError("P0001", "another constraint"), databaseError("42501", duplicate)]) {
    transaction.mockRejectedValueOnce(other);
    await expect(record()).rejects.toBe(other);
  }
  expect(findUnique).not.toHaveBeenCalled();

  transaction.mockRejectedValueOnce(databaseError("P0001", duplicate));
  await expect(record()).rejects.toMatchObject({
    status: 409, message: "同一外部付款已登记，不能跨项目或跨业务重复绑定"
  });
  expect(findUnique).toHaveBeenCalledWith({ where: { idempotencyKey: "bank-duplicate-001" } });
});

it("blocks budget_staff from affiliate settlements, blocks finance_accountant from affiliate payments, and requires selfConfirmReason for contract_director settlement self-confirm", async () => {
  const budgetTx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
    ...roleTables("budget_staff"),
    projectAffiliateSettlementFact: { findUnique: jest.fn().mockResolvedValue(null) }
  };
  const budgetSvc = new ProjectAffiliateBusinessService({
    $transaction: jest.fn(async (cb: (tx: typeof budgetTx) => unknown) => cb(budgetTx))
  } as never);
  await expect(
    budgetSvc.recordSettlementFact("project-1", "budget-1", {
      contractLedgerId: "contract-ledger-1",
      counterpartyName: "材料供应商",
      settledAt: "2026-07-28",
      periodLabel: "2026-07",
      amountCents: "50000",
      basisType: "oral",
      idempotencyKey: "budget-blocked-settlement"
    })
  ).rejects.toThrow("只有合同人员或合同部主管可以录入施工企业对下结算事实");

  const accountantTx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: "contract-fact-1" }]),
    project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
    ...roleTables("finance_accountant"),
    projectAffiliatePaymentFact: { findUnique: jest.fn().mockResolvedValue(null) }
  };
  const accountantSvc = new ProjectAffiliateBusinessService({
    $transaction: jest.fn(async (cb: (tx: typeof accountantTx) => unknown) => cb(accountantTx))
  } as never);
  await expect(
    accountantSvc.recordPaymentFact("project-1", "acct-1", {
      contractLedgerId: "contract-ledger-1",
      settlementLedgerId: "settlement-ledger-1",
      counterpartyName: "材料供应商",
      paidAt: "2026-07-29",
      amountCents: "5000",
      paymentKind: "normal",
      externalPaymentReference: "BANK-ACCT-BLOCKED",
      basisType: "oral",
      idempotencyKey: "acct-blocked-payment"
    })
  ).rejects.toThrow("只有综合部主管、财务人员或财务主管可以登记施工企业付款事实");

  const pendingSelfSettlement = settlementFact({
    id: "settlement-self-1",
    recordedByUserId: "contract-director-1",
    recordedByRoleKey: "contract_director",
    status: "pending_confirm",
    confirmedByUserId: null,
    confirmedAt: null,
    confirmationActionId: null
  });
  const selfConfirmTx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: "project-1" }]),
    companyEntityVersion: { findFirst: jest.fn().mockResolvedValue(null) },
    contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
    upwardReceiptMatch: { findMany: jest.fn().mockResolvedValue([]) },
    ...roleTables("contract_director"),
    projectAffiliateSettlementFact: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue(pendingSelfSettlement),
      findMany: jest.fn().mockResolvedValue([{ effectDirection: "increase", amountCents: 100000n }])
    },
    projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) },
    projectUpstreamFundFact: { findMany: jest.fn().mockResolvedValue([]) }
  };
  const selfConfirmSvc = new ProjectAffiliateBusinessService(
    { $transaction: jest.fn(async (cb: (tx: typeof selfConfirmTx) => unknown) => cb(selfConfirmTx)) } as never,
    undefined,
    { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never
  );
  await expect(
    selfConfirmSvc.confirmSettlementFact("project-1", "settlement-self-1", "contract-director-1", {
      confirmationPassword: "pw",
      confirmationActionId: "self-confirm-no-reason"
    })
  ).rejects.toThrow("合同部主管自录自认必须填写自确认说明");
});

it("P0-4: blocks single-row confirmPaymentFact on paired reversal/correction rows and strips confirm capability while keeping original intact", async () => {
  for (const entryKind of ["reversal", "correction"] as const) {
    const pairedFact = paymentFact({
      id: `pay-${entryKind}-1`,
      entryKind,
      adjustsFactId: "pay-orig-1",
      effectDirection: entryKind === "reversal" ? "decrease" : "increase",
      status: "pending_confirm",
      confirmedByUserId: null,
      confirmedAt: null,
      confirmationActionId: null
    });
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "project-1" }]),
      project: {
        findFirst: jest.fn().mockResolvedValue({
          id: "project-1",
          isActive: true,
          contractingMode: "affiliate"
        })
      },
      ...roleTables("finance_director"),
      projectAffiliatePaymentFact: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(pairedFact),
        updateMany: jest.fn()
      },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (cb: (client: typeof tx) => unknown) => cb(tx))
    };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const service = new ProjectAffiliateBusinessService(
      prisma as never,
      undefined,
      auth as never
    );

    await expect(
      service.confirmPaymentFact("project-1", pairedFact.id, "finance-director-1", {
        confirmationPassword: "pw",
        confirmationActionId: `single-confirm-${entryKind}`
      })
    ).rejects.toThrow("禁止单笔确认，请在项目经营页通过成对更正确认入口一并确认");
    expect(tx.projectAffiliatePaymentFact.updateMany).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();

    const cap = await service.getFactCapability(
      "project-1",
      pairedFact.id,
      "finance-director-1",
      "payment"
    );
    expect(cap.availableActions).not.toContain("confirm_affiliate_fact");
  }
});
