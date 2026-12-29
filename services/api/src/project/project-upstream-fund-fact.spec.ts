import { Test } from "@nestjs/testing";
import { ProjectController } from "./project.controller";
import { FileService } from "../file/file.service";
jest.mock("../file/file-business-binding",()=>({...jest.requireActual("../file/file-business-binding"),acquireFileBusinessBindingTransactionLock:jest.fn().mockResolvedValue(undefined)}));
jest.mock("../contract-ledger/contract-bank-event",()=>({requireContractBankEvent:jest.fn().mockResolvedValue({id:"verified-bank"}),claimContractBankEvent:jest.fn()}));
import { Prisma } from "@prisma/client";
import { claimContractBankEvent, requireContractBankEvent } from "../contract-ledger/contract-bank-event";
import { ProjectService } from "./project.service";

const confirmedAt = new Date("2026-07-29T02:00:00.000Z");

function fundFact(overrides: Record<string, unknown> = {}) {
  return {
    id: "fund-fact-1",
    projectId: "project-1",
    factType: "owner_payment_to_affiliate",
    entryKind: "original",
    adjustsFactId: null,
    effectDirection: "increase",
    occurredAt: new Date("2026-07-29T00:00:00.000Z"),
    amountCents: 10000n,
    counterpartyName: "建设单位",
    basisType: "written",
    deductionCategory: null,
    upstreamSettlementId: null,
    affiliateSettlementFactId: null,
    affiliateAssignmentId: "assignment-1",
    affiliateBusinessPartyVersionId: "party-version-1",
    affiliateNameSnapshot: "挂靠建设集团",
    description: null,
    evidenceFileId: "file-1",
    documentVersion: 1,
    fileContentSha256Snapshot: "a".repeat(64),
    idempotencyKey: "5a516b76-2822-4f52-a4ca-963d48221637",
    requestFingerprint: "b".repeat(64),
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
    ...overrides
  };
}

function roleTables(roleKey: "finance_staff" | "finance_accountant" | "finance_director") {
  return {
    userPosition: { findMany: jest.fn().mockResolvedValue([]) },
    projectMember: {
      findMany: jest.fn().mockResolvedValue([{ positionKey: roleKey }])
    },
    position: { findMany: jest.fn().mockResolvedValue([]) }
  };
}

function upstreamFundEntrySnapshotService() {
  return {
    freeze: jest.fn().mockResolvedValue({
      sceneKey: "project_upstream_fund_fact",
      definitionVersion: 1,
      revision: 1,
      values: { amountYuan: "100.00" }
    })
  };
}

describe("ProjectService upstream fund facts", () => {
  it("lists only confirmed readable references for upstream fund entry", async () => {
    const prisma = {
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      projectAffiliateCompanyContract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "company-contract-1",
            contractReference: "GL-2026-001",
            contractName: "项目管理协议",
            companyEntityId: "company-1",
            companyEntityNameSnapshot: "我方公司"
          }
        ])
      },
      projectAffiliateSettlementFact: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-fact-1",
            ledgerId: "settlement-ledger-1",
            affiliateCompanyContractId: "company-contract-1",
            periodLabel: "2026-07",
            counterpartyName: "我方公司",
            effectDirection: "increase",
            amountCents: 12000n
          }
        ])
      },
      invoiceRecord: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "invoice-1",
            invoiceCode: "FP-2026",
            invoiceNumber: "001",
            externalIdentifier: null,
            issueDate: new Date("2026-07-28T00:00:00.000Z"),
            sellerName: "我方公司",
            buyerName: "挂靠建设集团",
            totalAmountCents: 12000n
          }
        ])
      },
      projectUpstreamSettlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "upstream-settlement-1",
            periodLabel: "2026-07",
            approvingPartyName: "建设单位",
            approvedAmountCents: 50000n,
            settledAt: new Date("2026-07-31T00:00:00.000Z")
          }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "payment-request-1",
            code: "FK-2026-001",
            sourceType: "settlement",
            status: "approved_pending_payment",
            contractId: "contract-1",
            contractVersionId: "contract-version-1",
            settlementId: "settlement-1",
            requestedAmountCents: 50000n,
            approvedAmountCents: 50000n,
            paidAmountCents: 20000n
          }
        ])
      }
    };
    const service = new ProjectService(prisma as never);

    await expect(
      service.getUpstreamFundReferenceOptions("project-1")
    ).resolves.toEqual({
      projectId: "project-1",
      affiliateCompanyContracts: [
        expect.objectContaining({
          id: "company-contract-1",
          contractReference: "GL-2026-001",
          companyEntityNameSnapshot: "我方公司"
        })
      ],
      affiliateSettlements: [
        expect.objectContaining({
          id: "settlement-fact-1",
          affiliateCompanyContractId: "company-contract-1",
          amountCents: "12000"
        })
      ],
      invoices: [
        expect.objectContaining({
          id: "invoice-1",
          issueDate: "2026-07-28T00:00:00.000Z",
          totalAmountCents: "12000"
        })
      ],
      upstreamSettlements: [
        expect.objectContaining({
          id: "upstream-settlement-1",
          approvedAmountCents: "50000"
        })
      ],
      affiliatePaymentRequests: [
        expect.objectContaining({
          id: "payment-request-1",
          code: "FK-2026-001",
          approvedAmountCents: "50000",
          paidAmountCents: "20000",
          remainingAmountCents: "30000"
        })
      ]
    });
    expect(prisma.invoiceRecord.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { projectId: "project-1", status: "active", invalidatedAt: null }
      })
    );
    expect(prisma.paymentRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          projectId: "project-1",
          paymentSubjectType: "affiliate"
        })
      })
    );
  });

  it.each([
    ["finance_staff", "written", []],
    ["finance_accountant", "oral", []],
    ["finance_director", "oral", ["confirm_upstream_fund_fact"]],
    ["finance_accountant", "written", ["confirm_upstream_fund_fact"]]
  ])(
    "derives %s confirmation capability for a %s upstream fund fact",
    async (roleKey, basisType, expected) => {
      const prisma = {
        projectUpstreamFundFact: {
          findFirst: jest.fn().mockResolvedValue(
            fundFact({ basisType, status: "pending_confirm" })
          )
        },
        ...roleTables(roleKey as "finance_staff" | "finance_accountant" | "finance_director")
      };
      const service = new ProjectService(prisma as never);

      const capability = await service.getUpstreamFundFactConfirmationCapability(
        "project-1",
        "fund-fact-1",
        "actor-1"
      );

      expect(capability.availableActions).toEqual(expected);
    }
  );

  it.each([
    ["2026-11-05", "2026-11-04T16:00:00.000Z", false],
    ["2026-11-04T11:15:00-05:00", "2026-11-04T16:15:00.000Z", false],
    ["2026-11-05", "2026-11-04T16:00:00.000Z", true]
  ])("records the owner receipt %s at the exact Beijing/offset instant (direct: %s)", async (occurredAt, expected, direct) => {
    jest.useFakeTimers({ now: new Date("2026-11-04T16:30:00Z"), doNotFake: ["nextTick", "queueMicrotask", "setImmediate", "clearImmediate", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "hrtime", "performance"] });
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      $queryRaw: jest.fn().mockImplementation(async (query: { sql?: string }) => {
        const sql = query.sql ?? "";
        if (sql.includes('FROM "User"')) return [{ id: "finance-1", isActive: true, name: "财务样本" }];
        if (sql.includes('FROM "HandwrittenSignatureVersion"')) return [{ id: "signature-1", fileId: "signature-file", contentSha256: "b".repeat(64) }];
        if (sql.includes('FROM "FileObject"')) return [{ id: "signature-file", storageStatus: "active", contentSha256: "b".repeat(64) }];
        return [];
      }),
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      projectAffiliateAssignment: {
        findMany: jest.fn().mockResolvedValue([{
          id: "assignment-1",
          businessPartyId: "party-1",
          businessPartyVersionId: "party-version-1",
          affiliateNameSnapshot: "挂靠建设集团",
          affiliateCreditCodeSnapshot: "91310000AFFILIATE",
          effectiveFrom: new Date("2026-07-01T00:00:00.000Z")
        }]),
        findFirst: jest.fn().mockResolvedValue({
          id: "assignment-1",
          businessPartyVersionId: "party-version-1",
          affiliateNameSnapshot: "挂靠建设集团",
          affiliateCreditCodeSnapshot: "91310000AFFILIATE"
        })
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          uploadedByUserId: "finance-1",
          storageStatus: "active",
          contentSha256: "a".repeat(64)
        })
      },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: direct ? "finance_staff" : "finance_director" }])
      },
      position: { findMany: jest.fn().mockResolvedValue([]) },
      projectUpstreamFundFact: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation(async ({ data }) => ({
          id: "fund-fact-1",
          confirmedByUserId: null,
          confirmedAt: null,
          confirmationSignatureVersionId: null,
          confirmationSignatureFileId: null,
          confirmationSignatureSha256: null,
          ...data,
          createdAt: new Date("2026-07-29T01:00:00.000Z")
        }))
      },
      approvalInstance: { create: jest.fn() },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
    };
    const entrySnapshots = upstreamFundEntrySnapshotService();
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const sources = { appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue(undefined) };
    const service = new ProjectService(
      prisma as never,
      undefined,
      auth as never,
      sources as never,
      undefined,
      entrySnapshots as never
    ) as ProjectService & {
      recordUpstreamFundFact(
        projectId: string,
        actorUserId: string,
        input: {
          factType: string;
          basisType: string;
          occurredAt: string;
          amountCents: string;
          counterpartyName: string;
          evidenceFileId: string;
          idempotencyKey: string;
        }
      ): Promise<Record<string, unknown>>;
    };

    const module = await Test.createTestingModule({ controllers: [ProjectController], providers: [{ provide: ProjectService, useValue: service }, { provide: FileService, useValue: {} }] }).compile();
    const app = module.createNestApplication({ logger: false }); app.use((request: { user?: unknown }, _response: unknown, next: () => void) => { request.user = { id: "finance-1" }; next(); });
    await app.listen(0, "127.0.0.1");
    const body = { factType: "owner_payment_to_affiliate", basisType: "written", occurredAt, amountCents: "10000", counterpartyName: "建设单位", evidenceFileId: "file-1", idempotencyKey: "5a516b76-2822-4f52-a4ca-963d48221637" };
    try {
      const url = `${await app.getUrl()}/projects/project-1/upstream-fund-facts`;
      const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, ...(direct ? { confirmedReceipt: true, confirmationPassword: "isolated-password" } : {}) }) });
      expect(response.status).toBe(201);
      const result = await response.json(); expect(result.occurredAt).toBe(expected);
      expect(tx.projectUpstreamFundFact.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ occurredAt: new Date(expected) }) }));
    expect(result).toMatchObject({
      id: "fund-fact-1",
      factType: "owner_payment_to_affiliate",
      status: direct ? "confirmed" : "pending_confirm",
      cashEffectCents: "0",
      entrySnapshot: expect.objectContaining({
        sceneKey: "project_upstream_fund_fact",
        revision: 1
      })
    });
    expect(tx.approvalInstance.create).not.toHaveBeenCalled();
    if (direct) {
      expect(auth.confirmPassword).toHaveBeenCalledWith("finance-1", "isolated-password");
      expect(sources.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledWith(tx, {
        projectId: "project-1", sourceType: "project_upstream_fund_fact", sourceBusinessId: "fund-fact-1"
      }, "finance-1");
    } else {
      expect(sources.appendConfirmedSourceIfEnabledInTransaction).not.toHaveBeenCalled();
    }
    expect(tx.projectUpstreamFundFact.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        projectId: "project-1",
        factType: "owner_payment_to_affiliate",
        basisType: "written",
        status: direct ? "confirmed" : "pending_confirm",
        amountCents: 10000n,
        evidenceFileId: "file-1",
        fileContentSha256Snapshot: "a".repeat(64),
        idempotencyKey: "5a516b76-2822-4f52-a4ca-963d48221637"
      })
    });
    expect(entrySnapshots.freeze).toHaveBeenCalledWith(
      tx,
      "finance-1",
      expect.objectContaining({ id: "fund-fact-1" })
    );

    entrySnapshots.freeze.mockRejectedValueOnce(new Error("snapshot freeze failed"));
    tx.auditLog.create.mockClear();
    await expect(service.recordUpstreamFundFact("project-1", "finance-1", {
      factType: "owner_payment_to_affiliate",
      basisType: "written",
      occurredAt: "2026-07-29T00:00:00.000Z",
      amountCents: "10000",
      counterpartyName: "建设单位",
      evidenceFileId: "file-1",
      idempotencyKey: "snapshot-freeze-failure",
      ...(direct ? { confirmedReceipt: true, confirmationPassword: "isolated-password" } : {})
    })).rejects.toThrow("snapshot freeze failed");
    expect(tx.auditLog.create).not.toHaveBeenCalled();
      tx.projectUpstreamFundFact.create.mockClear(); prisma.$transaction.mockClear();
      const future = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, occurredAt: "2026-11-05T00:31:00+08:00" }) });
      expect(future.status).toBe(400); expect(tx.projectUpstreamFundFact.create).not.toHaveBeenCalled(); expect(prisma.$transaction).not.toHaveBeenCalled();
    } finally { await app.close(); jest.useRealTimers(); }
  });

  it("rejects an owner payment whose counterparty differs from the linked upstream settlement", async () => {
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      projectAffiliateAssignment: {
        findFirst: jest.fn().mockResolvedValue({
          id: "assignment-1",
          businessPartyVersionId: "party-version-1",
          affiliateNameSnapshot: "施工企业甲",
          affiliateCreditCodeSnapshot: "91310000AFFILIATE"
        })
      },
      projectUpstreamFundFact: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation(async ({ data }) =>
          fundFact({ ...data, id: "owner-payment-mismatch-1" })
        )
      },
      projectUpstreamSettlement: {
        findFirst: jest.fn().mockResolvedValue({
          id: "upstream-settlement-1",
          approvingPartyName: "建设单位"
        })
      },
      ...roleTables("finance_director"),
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
    };
    const service = new ProjectService(
      prisma as never,
      undefined,
      undefined,
      undefined,
      undefined,
      upstreamFundEntrySnapshotService() as never
    );

    await expect(
      service.recordUpstreamFundFact("project-1", "finance-1", {
        factType: "owner_payment_to_affiliate",
        basisType: "oral",
        occurredAt: "2026-07-29T00:00:00.000Z",
        amountCents: "10000",
        counterpartyName: "另一建设单位",
        upstreamSettlementId: "upstream-settlement-1",
        idempotencyKey: "owner-payment-counterparty-mismatch"
      })
    ).rejects.toThrow("业主付款对象必须与关联上游结算的审批单位完全一致");
    expect(tx.projectUpstreamFundFact.create).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it("inherits the upstream settlement link when reversing an owner payment", async () => {
    let created: Record<string, unknown> | null = null;
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      projectAffiliateAssignment: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn().mockResolvedValue({
          id: "assignment-1",
          businessPartyVersionId: "party-version-1",
          affiliateNameSnapshot: "挂靠建设集团",
          affiliateCreditCodeSnapshot: "91310000AFFILIATE"
        })
      },
      ...roleTables("finance_director"),
      projectUpstreamFundFact: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(fundFact({
          id: "owner-payment-1",
          factType: "owner_payment_to_affiliate",
          counterpartyName: "建设单位",
          status: "confirmed",
          upstreamSettlementId: "upstream-settlement-1"
        })),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockImplementation(async ({ data }) => {
          created = data;
          return fundFact({ ...data, id: "owner-payment-reversal-1" });
        })
      },
      projectUpstreamSettlement: {
        findFirst: jest.fn().mockResolvedValue({
          id: "upstream-settlement-1",
          approvingPartyName: "建设单位"
        })
      },
      auditLog: { create: jest.fn() },
      $queryRaw: jest.fn().mockResolvedValue([{ id: "owner-payment-1" }])
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
    };
    const service = new ProjectService(
      prisma as never,
      undefined,
      undefined,
      undefined,
      undefined,
      upstreamFundEntrySnapshotService() as never
    );

    await service.recordUpstreamFundFact("project-1", "finance-1", {
      factType: "owner_payment_to_affiliate",
      basisType: "oral",
      occurredAt: "2026-07-29T00:00:00.000Z",
      amountCents: "10000",
      counterpartyName: "建设单位",
      entryKind: "reversal",
      effectDirection: "decrease",
      adjustsFactId: "owner-payment-1",
      idempotencyKey: "owner-payment-reversal-idempotency"
    });

    expect(created).toEqual(expect.objectContaining({
      upstreamSettlementId: "upstream-settlement-1",
      counterpartyName: "建设单位",
      adjustsFactId: "owner-payment-1",
      entryKind: "reversal"
    }));

    const createCount = tx.projectUpstreamFundFact.create.mock.calls.length;
    await expect(service.recordUpstreamFundFact("project-1", "finance-1", {
      factType: "owner_payment_to_affiliate",
      basisType: "oral",
      occurredAt: "2026-07-29T00:00:00.000Z",
      amountCents: "10000",
      counterpartyName: "另一建设单位",
      entryKind: "correction",
      effectDirection: "decrease",
      adjustsFactId: "owner-payment-1",
      idempotencyKey: "owner-payment-different-counterparty-idempotency"
    })).rejects.toThrow("业主付款更正不得改变原交易对方");
    expect(tx.projectUpstreamFundFact.create).toHaveBeenCalledTimes(createCount);

    await expect(service.recordUpstreamFundFact("project-1", "finance-1", {
      factType: "owner_payment_to_affiliate",
      basisType: "oral",
      occurredAt: "2026-07-29T00:00:00.000Z",
      amountCents: "10000",
      counterpartyName: "建设单位",
      entryKind: "correction",
      effectDirection: "decrease",
      adjustsFactId: "owner-payment-1",
      upstreamSettlementId: "other-upstream-settlement-1",
      idempotencyKey: "owner-payment-different-lineage-idempotency"
    })).rejects.toThrow("业主付款更正不得改变原上游结算关联");
  });

  it("records an oral unresolved difference without inventing a file, cash, or cost fact", async () => {
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      projectAffiliateAssignment: {
        findMany: jest.fn().mockResolvedValue([{
          id: "assignment-1",
          businessPartyId: "party-1",
          businessPartyVersionId: "party-version-1",
          affiliateNameSnapshot: "挂靠建设集团",
          affiliateCreditCodeSnapshot: "91310000AFFILIATE",
          effectiveFrom: new Date("2026-07-01T00:00:00.000Z")
        }]),
        findFirst: jest.fn().mockResolvedValue({
          id: "assignment-1",
          businessPartyVersionId: "party-version-1",
          affiliateNameSnapshot: "挂靠建设集团",
          affiliateCreditCodeSnapshot: "91310000AFFILIATE"
        })
      },
      fileObject: { findUnique: jest.fn() },
      ...roleTables("finance_director"),
      projectUpstreamFundFact: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation(async ({ data }) =>
          fundFact({
            ...data,
            id: "difference-1",
            evidenceFileId: null,
            fileContentSha256Snapshot: null
          })
        )
      },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
    };
    const service = new ProjectService(
      prisma as never,
      undefined,
      undefined,
      undefined,
      undefined,
      upstreamFundEntrySnapshotService() as never
    );

    const result = await service.recordUpstreamFundFact("project-1", "finance-director-1", {
      factType: "unreconciled_receipt_difference",
      basisType: "oral",
      occurredAt: "2026-07-29T00:00:00.000Z",
      amountCents: "300",
      counterpartyName: "挂靠建设集团",
      idempotencyKey: "6f44fb40-431f-41c5-9687-4dc726c09337"
    });

    expect(result).toMatchObject({
      id: "difference-1",
      status: "pending_reconciliation",
      cashEffectCents: "0",
      evidenceFileId: null
    });
    expect(tx.fileObject.findUnique).not.toHaveBeenCalled();
    expect(tx.projectUpstreamFundFact.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        factType: "unreconciled_receipt_difference",
        status: "pending_reconciliation",
        evidenceFileId: undefined,
        fileContentSha256Snapshot: null
      })
    });
  });

  it("lets finance staff confirm a written fact with password and a frozen signature", async () => {
    const confirmed = fundFact({
      status: "confirmed",
      confirmedByUserId: "finance-1",
      confirmedAt,
      confirmationActionId: "341e08fc-a22d-4844-90f7-719bd838a645",
      confirmationSignatureVersionId: "signature-version-1",
      confirmationSignatureFileId: "signature-file-1",
      confirmationSignatureSha256: "c".repeat(64)
    });
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([{ id: "project-1" }])
        .mockResolvedValueOnce([{ id: "fund-fact-1" }])
        .mockResolvedValueOnce([{ id: "finance-1", isActive: true, name: "签批人甲" }])
        .mockResolvedValueOnce([{
          id: "signature-version-1",
          fileId: "signature-file-1",
          contentSha256: "c".repeat(64)
        }])
        .mockResolvedValueOnce([{
          id: "signature-file-1",
          contentSha256: "c".repeat(64),
          storageStatus: "active"
        }]),
      ...roleTables("finance_accountant"),
      projectUpstreamFundFact: {
        findUnique: jest.fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(confirmed),
        findFirst: jest.fn().mockResolvedValue(fundFact()),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
    };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const service = new ProjectService(prisma as never, undefined, auth as never);

    const result = await service.confirmUpstreamFundFact(
      "project-1",
      "fund-fact-1",
      "finance-1",
      {
        confirmationPassword: "current-password",
        confirmationActionId: "341e08fc-a22d-4844-90f7-719bd838a645"
      },
      confirmedAt
    );

    expect(result).toMatchObject({
      status: "confirmed",
      confirmedByUserId: "finance-1",
      confirmationSignatureVersionId: "signature-version-1",
      cashEffectCents: "0"
    });
    expect(auth.confirmPassword).toHaveBeenCalledWith("finance-1", "current-password");
    expect(tx.projectUpstreamFundFact.updateMany).toHaveBeenCalledWith({
      where: {
        id: "fund-fact-1",
        projectId: "project-1",
        status: "pending_confirm",
        confirmationActionId: null
      },
      data: {
        status: "confirmed",
        confirmedByUserId: "finance-1",
        confirmedAt,
        confirmationActionId: "341e08fc-a22d-4844-90f7-719bd838a645",
        confirmationSignatureVersionId: "signature-version-1",
        confirmationSignatureFileId: "signature-file-1",
        confirmationSignatureSha256: "c".repeat(64)
      }
    });
  });

  it("serializes a cash-decreasing confirmation with project lock and rolls back when own-cash net becomes negative", async () => {
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      project: {
        findUnique: jest.fn().mockResolvedValue({ id: "project-1", isActive: true })
      },
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([{ id: "project-1" }])
        .mockResolvedValueOnce([{ id: "fund-fact-1" }])
        .mockResolvedValueOnce([{ id: "settlement-fact-1" }])
        .mockResolvedValueOnce([{ id: "project-1" }])
        .mockResolvedValueOnce([{ id: "finance-1", isActive: true, name: "签批人甲" }])
        .mockResolvedValueOnce([{
          id: "signature-version-1",
          fileId: "signature-file-1",
          contentSha256: "c".repeat(64)
        }])
        .mockResolvedValueOnce([{
          id: "signature-file-1",
          contentSha256: "c".repeat(64),
          storageStatus: "active"
        }])
        .mockResolvedValueOnce([{ amount: 0n }]),
      ...roleTables("finance_director"),
      projectUpstreamFundFact: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(fundFact({
          factType: "affiliate_remittance_to_company",
          entryKind: "reversal",
          adjustsFactId: "fund-fact-original",
          effectDirection: "decrease",
          affiliateSettlementFactId: "settlement-fact-1"
        })),
        findMany: jest.fn().mockResolvedValue([
          { effectDirection: "increase", amountCents: 5000n },
          { effectDirection: "decrease", amountCents: 10000n }
        ]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      projectAffiliateSettlementFact: {
        findFirst: jest.fn().mockResolvedValue({ ledgerId: "settlement-ledger-1" }),
        findMany: jest.fn().mockImplementation(({ select }: { select?: { id?: boolean } }) =>
          select?.id
            ? [{ id: "settlement-fact-1" }]
            : [{ effectDirection: "increase", amountCents: 12000n }]
        )
      },
      projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
    };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const service = new ProjectService(
      prisma as never,
      undefined,
      auth as never
    );

    await expect(service.confirmUpstreamFundFact(
      "project-1",
      "fund-fact-1",
      "finance-1",
      {
        confirmationPassword: "current-password",
        confirmationActionId: "770930b1-b119-4687-b274-c6e3bd630658"
      },
      confirmedAt
    )).rejects.toThrow("项目自有资金到账净额不能为负，请先核对资金事实");

    expect(tx.project.findUnique).toHaveBeenCalledWith({
      where: { id: "project-1" },
      select: { id: true, isActive: true }
    });
    expect(tx.project.findUnique.mock.invocationCallOrder[0])
      .toBeLessThan(tx.projectUpstreamFundFact.updateMany.mock.invocationCallOrder[0]);
    expect(tx.projectUpstreamFundFact.updateMany.mock.invocationCallOrder[0])
      .toBeLessThan(
        tx.projectUpstreamFundFact.findMany.mock.invocationCallOrder.at(-1)!
      );
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it("allows a remittance to overpay its confirmed settlement and reports the excess (OPS-05)", async () => {
    const pendingRemittance = fundFact({
      factType: "affiliate_remittance_to_company",
      affiliateSettlementFactId: "settlement-fact-1",
      amountCents: 20000n
    });
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([{ id: "project-1" }])
        .mockResolvedValueOnce([{ id: "fund-fact-1" }])
        .mockResolvedValueOnce([{ id: "settlement-fact-1" }])
        .mockResolvedValueOnce([{ id: "finance-1", isActive: true, name: "签批人甲" }])
        .mockResolvedValueOnce([{
          id: "signature-version-1",
          fileId: "signature-file-1",
          contentSha256: "c".repeat(64)
        }])
        .mockResolvedValueOnce([{
          id: "signature-file-1",
          contentSha256: "c".repeat(64),
          storageStatus: "active"
        }]),
      ...roleTables("finance_director"),
      projectUpstreamFundFact: {
        findUnique: jest.fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(fundFact({
            ...pendingRemittance,
            status: "confirmed",
            confirmedByUserId: "finance-director-1",
            confirmedAt,
            confirmationActionId: "remittance-pending-settlement-mask-confirm",
            confirmationSignatureVersionId: "signature-version-1",
            confirmationSignatureFileId: "signature-file-1",
            confirmationSignatureSha256: "c".repeat(64)
          })),
        findFirst: jest.fn().mockResolvedValue(pendingRemittance),
        findMany: jest.fn().mockResolvedValue([
          { effectDirection: "increase", amountCents: 90000n },
          { effectDirection: "increase", amountCents: 20000n }
        ]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      projectAffiliateSettlementFact: {
        findFirst: jest.fn().mockResolvedValue({ ledgerId: "settlement-ledger-1" }),
        findMany: jest.fn().mockImplementation(
          async (args: { where?: { status?: unknown }; select?: { id?: boolean } }) => {
            if (args.select?.id) return [{ id: "settlement-fact-1" }];
            return args.where?.status === "confirmed"
              ? [{ effectDirection: "increase", amountCents: 100000n }]
              : [
                  { effectDirection: "increase", amountCents: 100000n },
                  { effectDirection: "increase", amountCents: 100000n }
                ];
          }
        )
      },
      projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
    };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const service = new ProjectService(prisma as never, undefined, auth as never);

    const result = await service.confirmUpstreamFundFact(
      "project-1",
      "fund-fact-1",
      "finance-1",
      {
        confirmationPassword: "current-password",
        confirmationActionId: "remittance-pending-settlement-mask-confirm"
      },
      confirmedAt
    );

    expect(result).toMatchObject({
      status: "confirmed",
      settlementCoverage: {
        overpaidCents: "10000",
        overpaid: true
      }
    });
    expect(tx.projectUpstreamFundFact.updateMany).toHaveBeenCalledTimes(1);
  });

  it("requires a finance director to confirm oral notification facts", async () => {
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      $queryRaw: jest.fn().mockResolvedValue([{ id: "fund-fact-1" }]),
      ...roleTables("finance_accountant"),
      projectUpstreamFundFact: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(fundFact({
          basisType: "oral",
          evidenceFileId: null,
          fileContentSha256Snapshot: null
        })),
        updateMany: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
    };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const service = new ProjectService(prisma as never, undefined, auth as never);

    await expect(
      service.confirmUpstreamFundFact("project-1", "fund-fact-1", "finance-1", {
        confirmationPassword: "current-password",
        confirmationActionId: "4321a39a-63cd-4285-b09f-506f0bb3ade2"
      })
    ).rejects.toThrow("口头通知必须由财务主管执行独立确认");
    expect(tx.projectUpstreamFundFact.updateMany).not.toHaveBeenCalled();
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(String((tx.$queryRaw.mock.calls[0]?.[0] as { sql?: string })?.sql ?? "")).toContain('FROM "Project"');
    expect(String((tx.$queryRaw.mock.calls[1]?.[0] as { sql?: string })?.sql ?? "")).toContain('FROM "ProjectUpstreamFundFact"');
  });

  it("lets a finance director perform the separate confirmation action for an oral fact they recorded", async () => {
    const confirmed = fundFact({
      basisType: "oral",
      evidenceFileId: null,
      fileContentSha256Snapshot: null,
      recordedByUserId: "finance-director-1",
      recordedByRoleKey: "finance_director",
      status: "confirmed",
      confirmedByUserId: "finance-director-1",
      confirmedAt,
      confirmationActionId: "65ab4af6-17be-4d2c-b29c-22ec7cedbdaf",
      confirmationSignatureVersionId: "signature-version-1",
      confirmationSignatureFileId: "signature-file-1",
      confirmationSignatureSha256: "c".repeat(64)
    });
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([{ id: "project-1" }])
        .mockResolvedValueOnce([{ id: "fund-fact-1" }])
        .mockResolvedValueOnce([{ id: "finance-director-1", isActive: true, name: "签批人甲" }])
        .mockResolvedValueOnce([{
          id: "signature-version-1",
          fileId: "signature-file-1",
          contentSha256: "c".repeat(64)
        }])
        .mockResolvedValueOnce([{
          id: "signature-file-1",
          contentSha256: "c".repeat(64),
          storageStatus: "active"
        }]),
      ...roleTables("finance_director"),
      projectUpstreamFundFact: {
        findUnique: jest.fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(confirmed),
        findFirst: jest.fn().mockResolvedValue(fundFact({
          basisType: "oral",
          evidenceFileId: null,
          fileContentSha256Snapshot: null,
          recordedByUserId: "finance-director-1",
          recordedByRoleKey: "finance_director"
        })),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
    };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const service = new ProjectService(prisma as never, undefined, auth as never);

    await expect(
      service.confirmUpstreamFundFact(
        "project-1",
        "fund-fact-1",
        "finance-director-1",
        {
          confirmationPassword: "current-password",
          confirmationActionId: "65ab4af6-17be-4d2c-b29c-22ec7cedbdaf"
        },
        confirmedAt
      )
    ).resolves.toMatchObject({
      status: "confirmed",
      recordedByUserId: "finance-director-1",
      confirmedByUserId: "finance-director-1"
    });
    expect(tx.projectUpstreamFundFact.updateMany).toHaveBeenCalledTimes(1);
  });

  it("allows registering a remittance that overpays its settlement and reports the excess (OPS-05)", async () => {
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      projectAffiliateAssignment: {
        findMany: jest.fn().mockResolvedValue([{
          id: "assignment-1",
          businessPartyId: "party-1",
          businessPartyVersionId: "party-version-1",
          affiliateNameSnapshot: "施工企业甲",
          affiliateCreditCodeSnapshot: "91310000AFFILIATE",
          effectiveFrom: new Date("2026-07-01T00:00:00.000Z")
        }]),
        findFirst: jest.fn().mockResolvedValue({
          id: "assignment-1",
          businessPartyVersionId: "party-version-1",
          affiliateNameSnapshot: "施工企业甲",
          affiliateCreditCodeSnapshot: "91310000AFFILIATE"
        })
      },
      ...roleTables("finance_staff"),
      registeredFundAccount: {
        update: jest.fn().mockResolvedValue({ id: "account-1", writeRevision: 2 }),
        findMany: jest.fn().mockResolvedValue([{
          id: "account-1",
          scopeKey: "company:company-1",
          companyEntityId: "company-1"
        }])
      },
      fundAccountBalanceRegistration: {
        findFirst: jest.fn()
          .mockResolvedValueOnce({
            id: "reg-opening-1",
            accountId: "account-1",
            version: 1,
            kind: "opening",
            status: "confirmed",
            asOfDate: "2026-07-01",
            balanceYuan: new Prisma.Decimal("500.0000"),
            coveredExecutionIds: [],
            sources: [{
              id: "batch-opening-1",
              lineNo: 1,
              amountYuan: new Prisma.Decimal("500.0000"),
              sourceStatus: "known",
              sourceName: "期初余额",
              projectStatus: "company_daily",
              projectId: null
            }]
          })
          .mockResolvedValueOnce(null),
        create: jest.fn().mockResolvedValue({ id: "reg-receipt-1" })
      },
      fundAccountSourceBatch: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockResolvedValue({ id: "batch-remittance-1" })
      },
      projectUpstreamFundFact: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([
          { effectDirection: "increase", amountCents: 90000n }
        ]),
        create: jest.fn().mockImplementation(async ({ data }) =>
          fundFact({ ...data, id: "remittance-pending-mask-1" })
        )
      },
      projectAffiliateCompanyContract: {
        findFirst: jest.fn().mockResolvedValue({
          companyEntityId: "company-1",
          companyEntityNameSnapshot: "我方公司",
          affiliateAssignmentId: "assignment-1",
          affiliateBusinessPartyVersionId: "party-version-1"
        })
      },
      projectAffiliateSettlementFact: {
        findFirst: jest.fn().mockResolvedValue({
          id: "settlement-fact-1",
          ledgerId: "settlement-ledger-1",
          counterpartyName: "我方公司",
          affiliateCompanyContractId: "company-contract-1",
          affiliateAssignmentId: "assignment-1",
          affiliateBusinessPartyVersionId: "party-version-1"
        }),
        findMany: jest.fn().mockImplementation(
          async (args: { where?: { status?: unknown }; select?: { id?: boolean } }) => {
            if (args.select?.id) return [{ id: "settlement-fact-1" }];
            return args.where?.status === "confirmed"
              ? [{ effectDirection: "increase", amountCents: 100000n }]
              : [
                  { effectDirection: "increase", amountCents: 100000n },
                  { effectDirection: "increase", amountCents: 100000n }
                ];
          }
        )
      },
      projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) },
      invoiceRecord: {
        findFirst: jest.fn().mockResolvedValue({
          sellerName: "我方公司",
          buyerName: "施工企业甲"
        })
      },
      projectParticipatingCompany: {
        findFirst: jest.fn().mockResolvedValue({ companyEntityId: "company-1" })
      },
      $queryRaw: jest.fn().mockImplementation(async (query: { sql?: string }) => {
        const sql = query.sql ?? "";
        if (sql.includes('FROM "User"')) return [{ id: "finance-1", isActive: true, name: "出纳样本" }];
        if (sql.includes('FROM "HandwrittenSignatureVersion"')) return [{ id: "signature-1", fileId: "signature-file", contentSha256: "b".repeat(64) }];
        if (sql.includes('FROM "FileObject"')) return [{ id: "signature-file", storageStatus: "active", contentSha256: "b".repeat(64) }];
        return [{ id: "settlement-fact-1", writeRevision: 1 }];
      }),
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
    };
    const sources = { appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue(undefined) };
    const service = new ProjectService(
      prisma as never,
      undefined,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
      sources as never,
      undefined,
      upstreamFundEntrySnapshotService() as never
    );

    const result = await service.recordUpstreamFundFact("project-1", "finance-1", {
      factType: "affiliate_remittance_to_company",
      basisType: "written",
      evidenceReference: "回单号 OPS05-20260729",
      confirmedReceipt: true,
      confirmationPassword: "isolated-password",
      occurredAt: "2026-07-29T00:00:00.000Z",
      amountCents: "20000",
      counterpartyName: "我方公司",
      companyEntityId: "company-1",
      affiliateCompanyContractId: "company-contract-1",
      affiliateSettlementFactId: "settlement-fact-1",
      invoiceRecordId: "invoice-1",
      idempotencyKey: "remittance-pending-settlement-mask-record"
    });

    expect(result).toMatchObject({
      settlementCoverage: {
        overpaidCents: "10000",
        overpaid: true
      }
    });
    expect(tx.projectUpstreamFundFact.create).toHaveBeenCalledTimes(1);
    expect(tx.projectParticipatingCompany.findFirst).toHaveBeenCalled();
    expect(tx.auditLog.create).toHaveBeenCalled();
  });

  it.each([false, true])("replays the same upstream registration and rejects changed amounts (with voluntary bank observation link: %s)", async withBankClaim => {
    jest.mocked(claimContractBankEvent).mockClear();
    jest.mocked(requireContractBankEvent).mockClear();
    let stored: ReturnType<typeof fundFact> | null = null;
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      projectAffiliateAssignment: {
        findMany: jest.fn().mockResolvedValue([{
          id: "assignment-1",
          businessPartyId: "party-1",
          businessPartyVersionId: "party-version-1",
          affiliateNameSnapshot: "挂靠建设集团",
          affiliateCreditCodeSnapshot: "91310000AFFILIATE",
          effectiveFrom: new Date("2026-07-01T00:00:00.000Z")
        }]),
        findFirst: jest.fn().mockResolvedValue({
          id: "assignment-1",
          businessPartyVersionId: "party-version-1",
          affiliateNameSnapshot: "挂靠建设集团",
          affiliateCreditCodeSnapshot: "91310000AFFILIATE"
        })
      },
      ...roleTables("finance_staff"),
      registeredFundAccount: {
        update: jest.fn().mockResolvedValue({ id: "account-1", writeRevision: 2 }),
        findMany: jest.fn().mockResolvedValue([{
          id: "account-1",
          scopeKey: "company:company-1",
          companyEntityId: "company-1"
        }])
      },
      fundAccountBalanceRegistration: {
        findFirst: jest.fn()
          .mockResolvedValueOnce({
            id: "reg-opening-1",
            accountId: "account-1",
            version: 1,
            kind: "opening",
            status: "confirmed",
            asOfDate: "2026-07-01",
            balanceYuan: new Prisma.Decimal("500.0000"),
            coveredExecutionIds: [],
            sources: [{
              id: "batch-opening-1",
              lineNo: 1,
              amountYuan: new Prisma.Decimal("500.0000"),
              sourceStatus: "known",
              sourceName: "期初余额",
              projectStatus: "company_daily",
              projectId: null
            }]
          })
          .mockResolvedValueOnce(null),
        create: jest.fn().mockResolvedValue({ id: "reg-receipt-1" })
      },
      fundAccountSourceBatch: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockResolvedValue({ id: "batch-remittance-1" })
      },
      projectUpstreamFundFact: {
        findUnique: jest.fn().mockImplementation(async () => stored),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockImplementation(async ({ data }) => {
          stored = fundFact({
            ...data,
            evidenceFileId: null,
            fileContentSha256Snapshot: null
          });
          return stored;
        })
      },
      projectAffiliateCompanyContract: {
        findFirst: jest.fn().mockResolvedValue({
          companyEntityId: "company-1",
          companyEntityNameSnapshot: "我方公司",
          affiliateAssignmentId: "assignment-1",
          affiliateBusinessPartyVersionId: "party-version-1"
        })
      },
      projectAffiliateSettlementFact: {
        findFirst: jest.fn().mockResolvedValue({
          id: "settlement-fact-1",
          ledgerId: "settlement-ledger-1",
          counterpartyName: "我方公司",
          affiliateCompanyContractId: "company-contract-1",
          affiliateAssignmentId: "assignment-1",
          affiliateBusinessPartyVersionId: "party-version-1"
        }),
        findMany: jest.fn().mockResolvedValue([
          { effectDirection: "increase", amountCents: 12000n }
        ])
      },
      projectAffiliatePaymentFact: {
        findMany: jest.fn().mockResolvedValue([])
      },
      invoiceRecord: {
        findFirst: jest.fn().mockResolvedValue({
          sellerName: "我方公司",
          buyerName: "挂靠建设集团"
        })
      },
      projectParticipatingCompany: {
        findFirst: jest.fn().mockResolvedValue({ companyEntityId: "company-1" })
      },
      fileObject: { findUnique: jest.fn().mockResolvedValue({
        uploadedByUserId: "finance-1", storageStatus: "active", contentSha256: "a".repeat(64)
      }) },
      $queryRaw: jest.fn().mockImplementation(async (query: { sql?: string }) => {
        const sql = query.sql ?? "";
        if (sql.includes('FROM "User"')) return [{ id: "finance-1", isActive: true, name: "财务样本" }];
        if (sql.includes('FROM "HandwrittenSignatureVersion"')) return [{ id: "signature-1", fileId: "signature-file", contentSha256: "b".repeat(64) }];
        if (sql.includes('FROM "FileObject"')) return [{ id: "signature-file", storageStatus: "active", contentSha256: "b".repeat(64) }];
        return [{ id: "project-1", writeRevision: 1 }];
      }),
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
    };
    const sources = { appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue(undefined) };
    const service = new ProjectService(
      prisma as never,
      undefined,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
      sources as never,
      undefined,
      upstreamFundEntrySnapshotService() as never
    );
    const input = {
      factType: "affiliate_remittance_to_company" as const,
      basisType: "written" as const,
      evidenceReference: "建行回单 BH-20260729",
      confirmedReceipt: true,
      confirmationPassword: "isolated-password",
      occurredAt: "2026-07-29T00:00:00.000Z",
      amountCents: "10000",
      counterpartyName: "我方公司",
      companyEntityId: "company-1",
      affiliateCompanyContractId: "company-contract-1",
      affiliateSettlementFactId: "settlement-fact-1",
      invoiceRecordId: "invoice-1",
      idempotencyKey: "5a516b76-2822-4f52-a4ca-963d48221637",
      ...(withBankClaim ? { bankObservationReference: "bank-observation" } : {})
    };

    const first = await service.recordUpstreamFundFact("project-1", "finance-1", input);
    const replay = await service.recordUpstreamFundFact("project-1", "finance-1", input);

    const { entrySnapshot: frozenOnCreate, ...createdFact } = first as typeof first & {
      entrySnapshot: { sceneKey: string; revision: number };
    };
    expect(frozenOnCreate).toMatchObject({
      sceneKey: "project_upstream_fund_fact",
      revision: 1
    });
    expect(replay).toEqual(createdFact);
    expect(tx.projectUpstreamFundFact.create).toHaveBeenCalledTimes(1);
    expect(tx.fundAccountBalanceRegistration.create).toHaveBeenCalledTimes(1);
    expect(tx.fundAccountSourceBatch.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sourceStatus: "known",
        sourceName: "施工企业工程款 · 挂靠建设集团",
        projectStatus: "project",
        projectId: "project-1"
      })
    });
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.projectUpstreamFundFact.findUnique.mock.invocationCallOrder[0]
    );
    expect(first).toMatchObject({
      status: "confirmed",
      cashEffectCents: "10000",
      fundOpeningTreatment: "post_opening_add",
      evidenceReference: "建行回单 BH-20260729"
    });
    expect(sources.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledTimes(1);
    if (withBankClaim) {
      expect(requireContractBankEvent).toHaveBeenCalledTimes(1);
      expect(requireContractBankEvent).toHaveBeenCalledWith(tx, expect.objectContaining({
        projectId: "project-1", companyId: "company-1", reference: "bank-observation", amountCents: 10000n, direction: "inflow"
      }));
      expect(claimContractBankEvent).toHaveBeenCalledTimes(1);
      expect(claimContractBankEvent).toHaveBeenCalledWith(tx, "verified-bank", "project_upstream_fund_fact", "fund-fact-1", "finance-1");
    } else {
      expect(requireContractBankEvent).not.toHaveBeenCalled();
      expect(claimContractBankEvent).not.toHaveBeenCalled();
    }
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.projectParticipatingCompany.findFirst.mock.invocationCallOrder[0]
    );
    await expect(
      service.recordUpstreamFundFact("project-1", "finance-1", {
        ...input,
        amountCents: "10001"
      })
    ).rejects.toThrow("上游资金登记幂等键已用于不同请求");
    expect(tx.projectUpstreamFundFact.create).toHaveBeenCalledTimes(1);

    tx.projectUpstreamFundFact.findUnique.mockResolvedValueOnce(null);
    tx.projectAffiliateSettlementFact.findFirst
      .mockResolvedValueOnce({ id: "settlement-fact-1", ledgerId: "settlement-ledger-1" })
      .mockResolvedValueOnce({
        id: "settlement-fact-1",
        ledgerId: "settlement-ledger-1",
        amountCents: 12000n,
        affiliateCompanyContractId: "another-company-contract",
        affiliateAssignmentId: "assignment-1",
        affiliateBusinessPartyVersionId: "party-version-1"
      });
    await expect(
      service.recordUpstreamFundFact("project-1", "finance-1", {
        ...input,
        idempotencyKey: "9f2bca11-3fa4-45a0-b176-4945bd9a8f4c"
      })
    ).rejects.toThrow("施工企业向我方公司拨款必须关联已确认且有效的施工企业结算");
    expect(tx.projectUpstreamFundFact.create).toHaveBeenCalledTimes(1);
  });

  it("locks the original difference and rejects cumulative reclassification above its amount", async () => {
    const tx = {
 contractProxyExecution:{findMany:jest.fn().mockResolvedValue([])},
 upwardReceiptMatch:{findMany:jest.fn().mockResolvedValue([])},
      $queryRaw: jest.fn().mockResolvedValue([{ id: "difference-1" }]),
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      projectAffiliateAssignment: {
        findMany: jest.fn().mockResolvedValue([{
          id: "assignment-1",
          businessPartyId: "party-1",
          businessPartyVersionId: "party-version-1",
          affiliateNameSnapshot: "挂靠建设集团",
          affiliateCreditCodeSnapshot: "91310000AFFILIATE",
          effectiveFrom: new Date("2026-07-01T00:00:00.000Z")
        }]),
        findFirst: jest.fn().mockResolvedValue({
          id: "assignment-1",
          businessPartyVersionId: "party-version-1",
          affiliateNameSnapshot: "挂靠建设集团",
          affiliateCreditCodeSnapshot: "91310000AFFILIATE"
        })
      },
      ...roleTables("finance_director"),
      projectUpstreamFundFact: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(fundFact({
          id: "difference-1",
          factType: "unreconciled_receipt_difference",
          status: "pending_reconciliation",
          amountCents: 1000n
        })),
        findMany: jest.fn().mockResolvedValue([{
          entryKind: "reclassification",
          effectDirection: "increase",
          amountCents: 700n
        }]),
        create: jest.fn()
      },
      fileObject: { findUnique: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
    };
    const service = new ProjectService(prisma as never);

    await expect(
      service.recordUpstreamFundFact("project-1", "finance-director-1", {
        factType: "affiliate_deduction",
        basisType: "oral",
        occurredAt: "2026-07-29T00:00:00.000Z",
        amountCents: "301",
        counterpartyName: "挂靠建设集团",
        deductionCategory: "management_fee",
        entryKind: "reclassification",
        adjustsFactId: "difference-1",
        idempotencyKey: "7c75cc73-1549-4fe5-9b25-6eaf70b951d7"
      })
    ).rejects.toThrow("重分类金额不能超过原待核对到账差额");
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(tx.projectUpstreamFundFact.create).not.toHaveBeenCalled();
  });

  it("lists historical takeover upward contracts, HT-OPEN & regular settlements, and signed settlements in reference options", async () => {
    const prisma = {
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      projectAffiliateCompanyContract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "company-contract-1",
            contractReference: "GL-2026-001",
            contractName: "补录对上协议",
            companyEntityId: "company-1",
            companyEntityNameSnapshot: "我方公司",
            signedAt: new Date("2026-07-05T00:00:00.000Z")
          }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-hist-upward-1",
            code: "HT-UP-001",
            temporaryCode: null,
            name: "砂石历史接管对上合同",
            counterparty: "挂靠建设集团",
            contractTypeKey: "material_purchase",
            voidedAt: null,
            createdAt: new Date("2026-07-10T00:00:00.000Z"),
            updatedAt: new Date("2026-07-10T00:00:00.000Z")
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "version-hist-1",
            contractId: "contract-hist-upward-1",
            versionNo: 1,
            status: "effective",
            effectiveAt: new Date("2026-07-12T00:00:00.000Z"),
            signingSubjectType: "our_company",
            draftData: {
              historicalTakeover: true,
              relationship: "upward",
              historicalUpwardAuthority: {
                companyEntityId: "company-1",
                companyEntityVersionId: "company-v1",
                companyName: "我方公司",
                affiliate: {
                  assignmentId: "assignment-1",
                  businessPartyVersionId: "party-version-1",
                  name: "挂靠建设集团"
                }
              }
            }
          }
        ])
      },
      projectAffiliateSettlementFact: {
        findMany: jest.fn().mockResolvedValue([])
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "set-open-1",
            contractId: "contract-hist-upward-1",
            code: "HT-OPEN-tk-1",
            periodLabel: "历史期初",
            status: "effective",
            amountCents: 100000n,
            paidAmountCents: 40000n,
            sourceType: "historical_takeover",
            periodEnd: null,
            createdAt: new Date("2026-07-12T00:00:00.000Z")
          },
          {
            id: "set-reg-2",
            contractId: "contract-hist-upward-1",
            code: "JS-2026-002",
            periodLabel: "2026年8月",
            status: "effective",
            amountCents: 50000n,
            paidAmountCents: 0n,
            sourceType: "system",
            periodEnd: new Date("2026-08-20T00:00:00.000Z"),
            createdAt: new Date("2026-08-21T00:00:00.000Z")
          }
        ])
      },
      signedContractSettlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "signed-1",
            contractId: "contract-hist-upward-1",
            contractKind: "upward",
            state: "confirmed",
            number: "YJ-2026-001",
            amountYuan: new Prisma.Decimal("300.0000"),
            reviewedAt: new Date("2026-09-01T00:00:00.000Z"),
            createdAt: new Date("2026-09-01T00:00:00.000Z")
          }
        ])
      },
      invoiceRecord: { findMany: jest.fn().mockResolvedValue([]) },
      projectUpstreamSettlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const service = new ProjectService(prisma as never);

    const options = await service.getUpstreamFundReferenceOptions("project-1");

    expect(options.affiliateCompanyContracts.map((c) => c.id)).toEqual([
      "contract-hist-upward-1",
      "company-contract-1"
    ]);
    expect(options.affiliateSettlements).toEqual([
      {
        id: "signed-1",
        ledgerId: "signed-1",
        affiliateCompanyContractId: "contract-hist-upward-1",
        periodLabel: "YJ-2026-001",
        counterpartyName: "我方公司",
        effectDirection: "increase",
        amountCents: "30000"
      },
      {
        id: "set-reg-2",
        ledgerId: "set-reg-2",
        affiliateCompanyContractId: "contract-hist-upward-1",
        periodLabel: "2026年8月",
        counterpartyName: "我方公司",
        effectDirection: "increase",
        amountCents: "50000"
      },
      {
        id: "set-open-1",
        ledgerId: "set-open-1",
        affiliateCompanyContractId: "contract-hist-upward-1",
        periodLabel: "历史期初",
        counterpartyName: "我方公司",
        effectDirection: "increase",
        amountCents: "100000"
      }
    ]);
  });

  it("records upward remittance against historical takeover upward Contract + HT-OPEN Settlement, accounts for historical paid base, and rejects wrong contract/settlement/invoice", async () => {
    const historicalDraft = {
      historicalTakeover: true,
      relationship: "upward",
      historicalUpwardAuthority: {
        companyEntityId: "company-1",
        companyEntityVersionId: "company-v1",
        companyName: "我方公司",
        affiliate: {
          assignmentId: "assignment-1",
          businessPartyVersionId: "party-version-1",
          name: "挂靠建设集团"
        }
      }
    };
    const makeTx = () => ({
      contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
      upwardReceiptMatch: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      projectAffiliateAssignment: {
        findMany: jest.fn().mockResolvedValue([{
          id: "assignment-1",
          businessPartyId: "party-1",
          businessPartyVersionId: "party-version-1",
          affiliateNameSnapshot: "挂靠建设集团",
          affiliateCreditCodeSnapshot: "91310000AFFILIATE",
          effectiveFrom: new Date("2026-07-01T00:00:00.000Z")
        }]),
        findFirst: jest.fn().mockResolvedValue({
          id: "assignment-1",
          businessPartyVersionId: "party-version-1",
          affiliateNameSnapshot: "挂靠建设集团",
          affiliateCreditCodeSnapshot: "91310000AFFILIATE"
        })
      },
      ...roleTables("finance_staff"),
      registeredFundAccount: {
        update: jest.fn().mockResolvedValue({ id: "account-1", writeRevision: 2 }),
        findMany: jest.fn().mockResolvedValue([{
          id: "account-1",
          scopeKey: "company:company-1",
          companyEntityId: "company-1"
        }])
      },
      fundAccountBalanceRegistration: {
        findFirst: jest.fn()
          .mockResolvedValueOnce({
            id: "reg-opening-1",
            accountId: "account-1",
            version: 1,
            kind: "opening",
            status: "confirmed",
            asOfDate: "2026-07-01",
            balanceYuan: new Prisma.Decimal("500.0000"),
            coveredExecutionIds: [],
            sources: [{
              id: "batch-opening-1",
              lineNo: 1,
              amountYuan: new Prisma.Decimal("500.0000"),
              sourceStatus: "known",
              sourceName: "期初余额",
              projectStatus: "company_daily",
              projectId: null
            }]
          })
          .mockResolvedValueOnce(null),
        create: jest.fn().mockResolvedValue({ id: "reg-receipt-1" })
      },
      fundAccountSourceBatch: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockResolvedValue({ id: "batch-remittance-1" })
      },
      projectUpstreamFundFact: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockImplementation(async ({ data }) =>
          fundFact({ ...data, id: "fund-fact-open-1", evidenceFileId: null, fileContentSha256Snapshot: null })
        )
      },
      projectAffiliateCompanyContract: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      projectAffiliateSettlementFact: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) },
      contract: {
        findFirst: jest.fn().mockResolvedValue({
          id: "contract-hist-upward-1",
          code: "HT-UP-001",
          temporaryCode: null,
          name: "历史接管对上合同",
          counterparty: "挂靠建设集团",
          contractTypeKey: "material_purchase",
          voidedAt: null
        })
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "version-hist-1",
            contractId: "contract-hist-upward-1",
            versionNo: 1,
            status: "effective",
            signingSubjectType: "our_company",
            draftData: historicalDraft
          }
        ])
      },
      settlement: {
        findFirst: jest.fn().mockResolvedValue({
          id: "set-open-1",
          contractId: "contract-hist-upward-1",
          status: "effective",
          amountCents: 100000n,
          paidAmountCents: 40000n,
          sourceType: "historical_takeover"
        })
      },
      signedContractSettlement: { findFirst: jest.fn().mockResolvedValue(null) },
      invoiceRecord: {
        findFirst: jest.fn().mockResolvedValue({
          sellerName: "我方公司",
          buyerName: "挂靠建设集团"
        })
      },
      projectParticipatingCompany: {
        findFirst: jest.fn().mockResolvedValue({ companyEntityId: "company-1" })
      },
      $queryRaw: jest.fn().mockImplementation(async (query: { sql?: string }) => {
        const sql = query.sql ?? "";
        if (sql.includes('FROM "User"')) return [{ id: "finance-1", isActive: true, name: "出纳样本" }];
        if (sql.includes('FROM "HandwrittenSignatureVersion"')) return [{ id: "signature-1", fileId: "signature-file", contentSha256: "b".repeat(64) }];
        if (sql.includes('FROM "FileObject"')) return [{ id: "signature-file", storageStatus: "active", contentSha256: "b".repeat(64) }];
        return [{ id: "set-open-1", writeRevision: 1 }];
      }),
      auditLog: { create: jest.fn() }
    });

    // 1. Happy path within remaining amount: effective=100000, historicalPaid=40000, new=50000 -> overpaid=0
    const tx1 = makeTx();
    const service1 = new ProjectService(
      { $transaction: jest.fn(async (cb: (client: typeof tx1) => unknown) => cb(tx1)) } as never,
      undefined,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
      { appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue(undefined) } as never,
      undefined,
      upstreamFundEntrySnapshotService() as never
    );
    const result1 = await service1.recordUpstreamFundFact("project-1", "finance-1", {
      factType: "affiliate_remittance_to_company",
      basisType: "written",
      evidenceReference: "回单 HT-OPEN-01",
      confirmedReceipt: true,
      confirmationPassword: "isolated-password",
      occurredAt: "2026-07-29T00:00:00.000Z",
      amountCents: "50000",
      counterpartyName: "我方公司",
      companyEntityId: "company-1",
      affiliateCompanyContractId: "contract-hist-upward-1",
      affiliateSettlementFactId: "set-open-1",
      invoiceRecordId: "invoice-1",
      idempotencyKey: "11111111-1111-4111-8111-111111111111"
    });
    expect(result1.settlementCoverage).toEqual({
      effectiveAmountCents: "100000",
      paidAmountCents: "40000",
      remittedAmountCents: "0",
      overpaidCents: "0",
      overpaid: false
    });
    expect(
      tx1.$queryRaw.mock.calls.some(([q]) => String((q as { sql?: string })?.sql ?? "").includes('FROM "Settlement"'))
    ).toBe(true);

    // 2. Rejects mismatched contract for settlement
    const tx2 = makeTx();
    tx2.settlement.findFirst.mockResolvedValue({
      id: "set-open-1",
      contractId: "other-upward-contract",
      status: "effective",
      amountCents: 100000n,
      paidAmountCents: 0n,
      sourceType: "historical_takeover"
    });
    const service2 = new ProjectService(
      { $transaction: jest.fn(async (cb: (client: typeof tx2) => unknown) => cb(tx2)) } as never,
      undefined,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
      { appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue(undefined) } as never,
      undefined,
      upstreamFundEntrySnapshotService() as never
    );
    await expect(
      service2.recordUpstreamFundFact("project-1", "finance-1", {
        factType: "affiliate_remittance_to_company",
        basisType: "written",
        evidenceReference: "回单 HT-OPEN-02",
        confirmedReceipt: true,
        confirmationPassword: "isolated-password",
        occurredAt: "2026-07-29T00:00:00.000Z",
        amountCents: "10000",
        counterpartyName: "我方公司",
        companyEntityId: "company-1",
        affiliateCompanyContractId: "contract-hist-upward-1",
        affiliateSettlementFactId: "set-open-1",
        invoiceRecordId: "invoice-1",
        idempotencyKey: "22222222-2222-4222-8222-222222222222"
      })
    ).rejects.toThrow("施工企业向我方公司拨款必须关联已确认且有效的施工企业结算");

    // 3. Rejects wrong invoice (wrong buyer)
    const tx3 = makeTx();
    tx3.invoiceRecord.findFirst.mockResolvedValue({
      sellerName: "我方公司",
      buyerName: "错误买方单位"
    });
    const service3 = new ProjectService(
      { $transaction: jest.fn(async (cb: (client: typeof tx3) => unknown) => cb(tx3)) } as never,
      undefined,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
      { appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue(undefined) } as never,
      undefined,
      upstreamFundEntrySnapshotService() as never
    );
    await expect(
      service3.recordUpstreamFundFact("project-1", "finance-1", {
        factType: "affiliate_remittance_to_company",
        basisType: "written",
        evidenceReference: "回单 HT-OPEN-03",
        confirmedReceipt: true,
        confirmationPassword: "isolated-password",
        occurredAt: "2026-07-29T00:00:00.000Z",
        amountCents: "10000",
        counterpartyName: "我方公司",
        companyEntityId: "company-1",
        affiliateCompanyContractId: "contract-hist-upward-1",
        affiliateSettlementFactId: "set-open-1",
        invoiceRecordId: "invoice-wrong",
        idempotencyKey: "33333333-3333-4333-8333-333333333333"
      })
    ).rejects.toThrow("施工企业向我方公司拨款必须关联我方开具给施工企业的有效发票");

    // 4. Rejects downstream contract/settlement (not upward)
    const tx4 = makeTx();
    tx4.contractVersion.findMany.mockResolvedValue([
      {
        id: "version-down-1",
        contractId: "contract-hist-upward-1",
        versionNo: 1,
        status: "effective",
        signingSubjectType: "our_company",
        draftData: {}
      }
    ]);
    const service4 = new ProjectService(
      { $transaction: jest.fn(async (cb: (client: typeof tx4) => unknown) => cb(tx4)) } as never,
      undefined,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
      { appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue(undefined) } as never,
      undefined,
      upstreamFundEntrySnapshotService() as never
    );
    await expect(
      service4.recordUpstreamFundFact("project-1", "finance-1", {
        factType: "affiliate_remittance_to_company",
        basisType: "written",
        evidenceReference: "回单 HT-OPEN-04",
        confirmedReceipt: true,
        confirmationPassword: "isolated-password",
        occurredAt: "2026-07-29T00:00:00.000Z",
        amountCents: "10000",
        counterpartyName: "我方公司",
        companyEntityId: "company-1",
        affiliateCompanyContractId: "contract-hist-upward-1",
        affiliateSettlementFactId: "set-open-1",
        invoiceRecordId: "invoice-1",
        idempotencyKey: "44444444-4444-4444-8444-444444444444"
      })
    ).rejects.toThrow("施工企业向我方公司拨款必须关联已确认且有效的施工企业结算");
  });

  it("confirms pending upward remittance linked to HT-OPEN Settlement and computes coverage with historical paid base", async () => {
    const pendingFact = fundFact({
      id: "fund-fact-pending-open",
      factType: "affiliate_remittance_to_company",
      status: "pending_confirm",
      amountCents: 70000n,
      counterpartyName: "我方公司",
      companyEntityId: "company-1",
      affiliateCompanyContractId: "contract-hist-upward-1",
      affiliateSettlementFactId: "set-open-1",
      invoiceRecordId: "invoice-1"
    });
    const tx = {
      contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
      upwardReceiptMatch: { findMany: jest.fn().mockResolvedValue([]) },
      projectUpstreamFundFact: {
        findUnique: jest.fn()
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce({ ...pendingFact, status: "confirmed", confirmedByUserId: "director-1", confirmedAt }),
        findFirst: jest.fn().mockResolvedValue(pendingFact),
        findMany: jest.fn().mockResolvedValue([
          { effectDirection: "increase", amountCents: 70000n }
        ]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      projectAffiliateCompanyContract: { findFirst: jest.fn().mockResolvedValue(null) },
      projectAffiliateSettlementFact: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) },
      contract: {
        findFirst: jest.fn().mockResolvedValue({
          id: "contract-hist-upward-1",
          code: "HT-UP-001",
          temporaryCode: null,
          name: "历史接管对上合同",
          counterparty: "挂靠建设集团",
          contractTypeKey: "material_purchase",
          voidedAt: null
        })
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "version-hist-1",
            contractId: "contract-hist-upward-1",
            versionNo: 1,
            status: "effective",
            signingSubjectType: "our_company",
            draftData: {
              historicalTakeover: true,
              relationship: "upward",
              historicalUpwardAuthority: {
                companyEntityId: "company-1",
                companyEntityVersionId: "company-v1",
                companyName: "我方公司",
                affiliate: {
                  assignmentId: "assignment-1",
                  businessPartyVersionId: "party-version-1",
                  name: "挂靠建设集团"
                }
              }
            }
          }
        ])
      },
      settlement: {
        findFirst: jest.fn().mockResolvedValue({
          id: "set-open-1",
          contractId: "contract-hist-upward-1",
          status: "effective",
          amountCents: 100000n,
          paidAmountCents: 40000n,
          sourceType: "historical_takeover"
        })
      },
      signedContractSettlement: { findFirst: jest.fn().mockResolvedValue(null) },
      ...roleTables("finance_director"),
      $queryRaw: jest.fn().mockImplementation(async (query: { sql?: string }) => {
        const sql = query.sql ?? "";
        if (sql.includes('FROM "User"')) return [{ id: "director-1", isActive: true, name: "财务主管" }];
        if (sql.includes('FROM "HandwrittenSignatureVersion"')) return [{ id: "signature-1", fileId: "signature-file", contentSha256: "b".repeat(64) }];
        if (sql.includes('FROM "FileObject"')) return [{ id: "signature-file", storageStatus: "active", contentSha256: "b".repeat(64) }];
        return [{ id: "set-open-1" }];
      }),
      auditLog: { create: jest.fn() }
    };
    const prisma = {
      $transaction: jest.fn(async (cb: (client: typeof tx) => unknown) => cb(tx))
    };
    const sources = { appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue(undefined) };
    const service = new ProjectService(
      prisma as never,
      undefined,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
      sources as never
    );

    const confirmed = await service.confirmUpstreamFundFact(
      "project-1",
      "fund-fact-pending-open",
      "director-1",
      {
        confirmationPassword: "isolated-password",
        confirmationActionId: "55555555-5555-4555-8555-555555555555"
      },
      confirmedAt
    );

    // effective=100000, historicalPaid=40000 + remitted=70000 = 110000 -> overpaid=10000
    expect(confirmed.settlementCoverage).toEqual({
      effectiveAmountCents: "100000",
      paidAmountCents: "40000",
      remittedAmountCents: "70000",
      overpaidCents: "10000",
      overpaid: true
    });
    expect(sources.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledTimes(1);
  });

  it("records upward remittance against regular Settlement and confirmed SignedContractSettlement", async () => {
    const historicalDraft = {
      historicalTakeover: true,
      relationship: "upward",
      historicalUpwardAuthority: {
        companyEntityId: "company-1",
        companyEntityVersionId: "company-v1",
        companyName: "我方公司",
        affiliate: {
          assignmentId: "assignment-1",
          businessPartyVersionId: "party-version-1",
          name: "挂靠建设集团"
        }
      }
    };
    const makeTx = () => ({
      contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
      upwardReceiptMatch: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      projectAffiliateAssignment: {
        findMany: jest.fn().mockResolvedValue([{
          id: "assignment-1",
          businessPartyId: "party-1",
          businessPartyVersionId: "party-version-1",
          affiliateNameSnapshot: "挂靠建设集团",
          affiliateCreditCodeSnapshot: "91310000AFFILIATE",
          effectiveFrom: new Date("2026-07-01T00:00:00.000Z")
        }]),
        findFirst: jest.fn().mockResolvedValue({
          id: "assignment-1",
          businessPartyVersionId: "party-version-1",
          affiliateNameSnapshot: "挂靠建设集团",
          affiliateCreditCodeSnapshot: "91310000AFFILIATE"
        })
      },
      ...roleTables("finance_staff"),
      registeredFundAccount: {
        update: jest.fn().mockResolvedValue({ id: "account-1", writeRevision: 2 }),
        findMany: jest.fn().mockResolvedValue([{
          id: "account-1",
          scopeKey: "company:company-1",
          companyEntityId: "company-1"
        }])
      },
      fundAccountBalanceRegistration: {
        findFirst: jest.fn()
          .mockResolvedValueOnce({
            id: "reg-opening-1",
            accountId: "account-1",
            version: 1,
            kind: "opening",
            status: "confirmed",
            asOfDate: "2026-07-01",
            balanceYuan: new Prisma.Decimal("500.0000"),
            coveredExecutionIds: [],
            sources: [{
              id: "batch-opening-1",
              lineNo: 1,
              amountYuan: new Prisma.Decimal("500.0000"),
              sourceStatus: "known",
              sourceName: "期初余额",
              projectStatus: "company_daily",
              projectId: null
            }]
          })
          .mockResolvedValueOnce(null),
        create: jest.fn().mockResolvedValue({ id: "reg-receipt-1" })
      },
      fundAccountSourceBatch: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockResolvedValue({ id: "batch-remittance-1" })
      },
      projectUpstreamFundFact: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockImplementation(async ({ data }) =>
          fundFact({ ...data, id: "fund-fact-extra-1", evidenceFileId: null, fileContentSha256Snapshot: null })
        )
      },
      projectAffiliateCompanyContract: { findFirst: jest.fn().mockResolvedValue(null) },
      projectAffiliateSettlementFact: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) },
      contract: {
        findFirst: jest.fn().mockResolvedValue({
          id: "contract-hist-upward-1",
          code: "HT-UP-001",
          temporaryCode: null,
          name: "历史接管对上合同",
          counterparty: "挂靠建设集团",
          contractTypeKey: "material_purchase",
          voidedAt: null
        })
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "version-hist-1",
            contractId: "contract-hist-upward-1",
            versionNo: 1,
            status: "effective",
            signingSubjectType: "our_company",
            draftData: historicalDraft
          }
        ])
      },
      settlement: {
        findFirst: jest.fn().mockResolvedValue({
          id: "set-reg-2",
          contractId: "contract-hist-upward-1",
          status: "effective",
          amountCents: 60000n,
          paidAmountCents: 0n,
          sourceType: "system"
        })
      },
      signedContractSettlement: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      invoiceRecord: {
        findFirst: jest.fn().mockResolvedValue({
          sellerName: "我方公司",
          buyerName: "挂靠建设集团"
        })
      },
      projectParticipatingCompany: {
        findFirst: jest.fn().mockResolvedValue({ companyEntityId: "company-1" })
      },
      $queryRaw: jest.fn().mockImplementation(async (query: { sql?: string }) => {
        const sql = query.sql ?? "";
        if (sql.includes('FROM "User"')) return [{ id: "finance-1", isActive: true, name: "出纳样本" }];
        if (sql.includes('FROM "HandwrittenSignatureVersion"')) return [{ id: "signature-1", fileId: "signature-file", contentSha256: "b".repeat(64) }];
        if (sql.includes('FROM "FileObject"')) return [{ id: "signature-file", storageStatus: "active", contentSha256: "b".repeat(64) }];
        return [{ id: "set-reg-2", writeRevision: 1 }];
      }),
      auditLog: { create: jest.fn() }
    });

    // Regular Settlement
    const txReg = makeTx();
    const svcReg = new ProjectService(
      { $transaction: jest.fn(async (cb: (client: typeof txReg) => unknown) => cb(txReg)) } as never,
      undefined,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
      { appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue(undefined) } as never,
      undefined,
      upstreamFundEntrySnapshotService() as never
    );
    const resReg = await svcReg.recordUpstreamFundFact("project-1", "finance-1", {
      factType: "affiliate_remittance_to_company",
      basisType: "written",
      evidenceReference: "回单 REG-01",
      confirmedReceipt: true,
      confirmationPassword: "isolated-password",
      occurredAt: "2026-08-25T00:00:00.000Z",
      amountCents: "40000",
      counterpartyName: "我方公司",
      companyEntityId: "company-1",
      affiliateCompanyContractId: "contract-hist-upward-1",
      affiliateSettlementFactId: "set-reg-2",
      invoiceRecordId: "invoice-1",
      idempotencyKey: "66666666-6666-4666-8666-666666666666"
    });
    expect(resReg.settlementCoverage).toEqual({
      effectiveAmountCents: "60000",
      paidAmountCents: "0",
      remittedAmountCents: "0",
      overpaidCents: "0",
      overpaid: false
    });

    // Confirmed SignedContractSettlement
    const txSigned = makeTx();
    txSigned.settlement.findFirst.mockResolvedValue(null);
    txSigned.signedContractSettlement.findFirst.mockResolvedValue({
      id: "signed-1",
      contractId: "contract-hist-upward-1",
      contractKind: "upward",
      state: "confirmed",
      number: "YJ-2026-009",
      amountYuan: new Prisma.Decimal("500.0000")
    });
    const svcSigned = new ProjectService(
      { $transaction: jest.fn(async (cb: (client: typeof txSigned) => unknown) => cb(txSigned)) } as never,
      undefined,
      { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
      { appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue(undefined) } as never,
      undefined,
      upstreamFundEntrySnapshotService() as never
    );
    const resSigned = await svcSigned.recordUpstreamFundFact("project-1", "finance-1", {
      factType: "affiliate_remittance_to_company",
      basisType: "written",
      evidenceReference: "回单 SIGNED-01",
      confirmedReceipt: true,
      confirmationPassword: "isolated-password",
      occurredAt: "2026-09-05T00:00:00.000Z",
      amountCents: "55000",
      counterpartyName: "我方公司",
      companyEntityId: "company-1",
      affiliateCompanyContractId: "contract-hist-upward-1",
      affiliateSettlementFactId: "signed-1",
      invoiceRecordId: "invoice-1",
      idempotencyKey: "77777777-7777-4777-8777-777777777777"
    });
    expect(resSigned.settlementCoverage).toEqual({
      effectiveAmountCents: "50000",
      paidAmountCents: "0",
      remittedAmountCents: "0",
      overpaidCents: "5000",
      overpaid: true
    });
    expect(
      txSigned.$queryRaw.mock.calls.some(([q]) =>
        String((q as { sql?: string })?.sql ?? "").includes('FROM "SignedContractSettlement"')
      )
    ).toBe(true);
  });

  it("allows affiliate_remittance_to_company without settlement or invoice, validates when provided, and confirms/reverses cleanly", async () => {
    const makeOptionalLineageTx = () => ({
      contractProxyExecution: { findMany: jest.fn().mockResolvedValue([]) },
      upwardReceiptMatch: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findFirst: jest.fn().mockResolvedValue({ id: "project-1" }) },
      projectAffiliateAssignment: {
        findMany: jest.fn().mockResolvedValue([{
          id: "assignment-1",
          businessPartyId: "party-1",
          businessPartyVersionId: "party-version-1",
          affiliateNameSnapshot: "挂靠建设集团",
          affiliateCreditCodeSnapshot: "91310000AFFILIATE",
          effectiveFrom: new Date("2026-07-01T00:00:00.000Z")
        }]),
        findFirst: jest.fn().mockResolvedValue({
          id: "assignment-1",
          businessPartyVersionId: "party-version-1",
          affiliateNameSnapshot: "挂靠建设集团",
          affiliateCreditCodeSnapshot: "91310000AFFILIATE"
        })
      },
      ...roleTables("finance_staff"),
      registeredFundAccount: {
        update: jest.fn().mockResolvedValue({ id: "account-1", writeRevision: 2 }),
        findMany: jest.fn().mockResolvedValue([{
          id: "account-1",
          scopeKey: "company:company-1",
          companyEntityId: "company-1"
        }])
      },
      fundAccountBalanceRegistration: {
        findFirst: jest.fn()
          .mockResolvedValueOnce({
            id: "reg-opening-1",
            accountId: "account-1",
            version: 1,
            kind: "opening",
            status: "confirmed",
            asOfDate: "2026-07-01",
            balanceYuan: new Prisma.Decimal("500.0000"),
            coveredExecutionIds: [],
            sources: [{
              id: "batch-opening-1",
              lineNo: 1,
              amountYuan: new Prisma.Decimal("500.0000"),
              sourceStatus: "known",
              sourceName: "期初余额",
              projectStatus: "company_daily",
              projectId: null
            }]
          })
          .mockResolvedValueOnce(null),
        create: jest.fn().mockResolvedValue({ id: "reg-receipt-1" })
      },
      fundAccountSourceBatch: {
        createMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockResolvedValue({ id: "batch-remittance-1" })
      },
      projectUpstreamFundFact: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockImplementation(async ({ data }) =>
          fundFact({
            ...data,
            id: "fund-fact-prepay-1",
            affiliateSettlementFactId: data.affiliateSettlementFactId ?? null,
            invoiceRecordId: data.invoiceRecordId ?? null,
            evidenceFileId: null,
            fileContentSha256Snapshot: null
          })
        )
      },
      projectAffiliateCompanyContract: {
        findFirst: jest.fn().mockResolvedValue({
          id: "company-contract-1",
          contractReference: "DS-2026-01",
          contractName: "对上总包合同",
          companyEntityId: "company-1",
          companyEntityNameSnapshot: "我方公司",
          affiliateAssignmentId: "assignment-1",
          affiliateBusinessPartyVersionId: "party-version-1",
          affiliateNameSnapshot: "挂靠建设集团",
          signedAt: new Date("2026-07-02T00:00:00.000Z")
        })
      },
      projectAffiliateSettlementFact: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      projectAffiliatePaymentFact: { findMany: jest.fn().mockResolvedValue([]) },
      invoiceRecord: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      projectParticipatingCompany: {
        findFirst: jest.fn().mockResolvedValue({ companyEntityId: "company-1" })
      },
      $queryRaw: jest.fn().mockImplementation(async (query: { sql?: string }) => {
        const sql = query.sql ?? "";
        if (sql.includes('FROM "User"')) return [{ id: "finance-1", isActive: true, name: "出纳样本" }];
        if (sql.includes('FROM "HandwrittenSignatureVersion"')) return [{ id: "signature-1", fileId: "signature-file", contentSha256: "b".repeat(64) }];
        if (sql.includes('FROM "FileObject"')) return [{ id: "signature-file", storageStatus: "active", contentSha256: "b".repeat(64) }];
        return [{ id: "row-1", writeRevision: 1 }];
      }),
      auditLog: { create: jest.fn() }
    });

    const makeService = (tx: ReturnType<typeof makeOptionalLineageTx>) =>
      new ProjectService(
        { $transaction: jest.fn(async (cb: (client: typeof tx) => unknown) => cb(tx)) } as never,
        undefined,
        { confirmPassword: jest.fn().mockResolvedValue(undefined) } as never,
        { appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue(undefined) } as never,
        undefined,
        upstreamFundEntrySnapshotService() as never
      );

    // 1. Neither settlement nor invoice provided -> succeeds with null lineage & null coverage
    const txNoLinks = makeOptionalLineageTx();
    const resNoLinks = await makeService(txNoLinks).recordUpstreamFundFact("project-1", "finance-1", {
      factType: "affiliate_remittance_to_company",
      basisType: "written",
      evidenceReference: "网银回单 PRE-001",
      confirmedReceipt: true,
      confirmationPassword: "isolated-password",
      occurredAt: "2026-07-29T00:00:00.000Z",
      amountCents: "30000",
      counterpartyName: "我方公司",
      companyEntityId: "company-1",
      affiliateCompanyContractId: "company-contract-1",
      idempotencyKey: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    });
    expect(resNoLinks).toMatchObject({
      status: "confirmed",
      companyEntityId: "company-1",
      affiliateCompanyContractId: "company-contract-1",
      affiliateSettlementFactId: null,
      invoiceRecordId: null,
      fundOpeningTreatment: "post_opening_add",
      settlementCoverage: null
    });
    expect(txNoLinks.invoiceRecord.findFirst).not.toHaveBeenCalled();
    expect(txNoLinks.projectAffiliateSettlementFact.findFirst).not.toHaveBeenCalled();

    // 2. Missing companyEntityId or affiliateCompanyContractId -> still strictly rejected
    await expect(
      makeService(makeOptionalLineageTx()).recordUpstreamFundFact("project-1", "finance-1", {
        factType: "affiliate_remittance_to_company",
        basisType: "written",
        evidenceReference: "网银回单 PRE-002",
        confirmedReceipt: true,
        confirmationPassword: "isolated-password",
        occurredAt: "2026-07-29T00:00:00.000Z",
        amountCents: "30000",
        counterpartyName: "我方公司",
        companyEntityId: "company-1",
        idempotencyKey: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
      })
    ).rejects.toThrow("施工企业向我方公司拨款必须指定收款我方公司和对应对上合同");

    // 3. Invalid invoice when provided without settlement -> still strictly rejected
    const txBadInvoice = makeOptionalLineageTx();
    txBadInvoice.invoiceRecord.findFirst.mockResolvedValueOnce({
      sellerName: "我方公司",
      buyerName: "非本项目买方"
    });
    await expect(
      makeService(txBadInvoice).recordUpstreamFundFact("project-1", "finance-1", {
        factType: "affiliate_remittance_to_company",
        basisType: "written",
        evidenceReference: "网银回单 PRE-003",
        confirmedReceipt: true,
        confirmationPassword: "isolated-password",
        occurredAt: "2026-07-29T00:00:00.000Z",
        amountCents: "30000",
        counterpartyName: "我方公司",
        companyEntityId: "company-1",
        affiliateCompanyContractId: "company-contract-1",
        invoiceRecordId: "bad-invoice-1",
        idempotencyKey: "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
      })
    ).rejects.toThrow("施工企业向我方公司拨款必须关联我方开具给施工企业的有效发票");

    // 4. Confirming a pending_confirm remittance with null settlement succeeds with null coverage
    const txConfirm = makeOptionalLineageTx();
    Object.assign(txConfirm, roleTables("finance_director"));
    const pendingNoSettlement = fundFact({
      id: "fund-fact-pending-no-settle",
      factType: "affiliate_remittance_to_company",
      status: "pending_confirm",
      amountCents: 30000n,
      counterpartyName: "我方公司",
      companyEntityId: "company-1",
      affiliateCompanyContractId: "company-contract-1",
      affiliateSettlementFactId: null,
      invoiceRecordId: null
    });
    txConfirm.projectUpstreamFundFact.findFirst.mockResolvedValueOnce(pendingNoSettlement);
    txConfirm.projectUpstreamFundFact.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        ...pendingNoSettlement,
        status: "confirmed",
        confirmedByUserId: "director-1",
        confirmedAt
      });
    const confirmedNoSettle = await makeService(txConfirm).confirmUpstreamFundFact(
      "project-1",
      "fund-fact-pending-no-settle",
      "director-1",
      {
        confirmationPassword: "isolated-password",
        confirmationActionId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
      },
      confirmedAt
    );
    expect(confirmedNoSettle).toMatchObject({
      status: "confirmed",
      affiliateSettlementFactId: null,
      invoiceRecordId: null,
      settlementCoverage: null
    });
    expect(txConfirm.projectAffiliateSettlementFact.findFirst).not.toHaveBeenCalled();
    const confirmSqls = txConfirm.$queryRaw.mock.calls.map(([q]) =>
      String((q as { sql?: string })?.sql ?? "")
    );
    const projectLockIdx = confirmSqls.findIndex((s) => s.includes('FROM "Project"'));
    const factLockIdx = confirmSqls.findIndex((s) => s.includes('FROM "ProjectUpstreamFundFact"'));
    expect(projectLockIdx).toBeGreaterThanOrEqual(0);
    expect(factLockIdx).toBeGreaterThan(projectLockIdx);
  });

});
