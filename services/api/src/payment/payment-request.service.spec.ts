import * as signedSettlementPaymentCapacity from "./signed-settlement-payment-capacity";
import { Test } from "@nestjs/testing";
import { Prisma } from "@prisma/client";
import { PaymentController } from "./payment.controller";
import { PaymentReadService } from "./payment-read.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { FileService } from "../file/file.service";
import { attachApprovalSignatureFixture } from "../approval/approval-evidence-test-fixture";
jest.mock("../contract-ledger/contract-bank-event",()=>({requireContractBankEvent:jest.fn().mockResolvedValue({id:"verified-bank"}),claimContractBankEvent:jest.fn()}));
jest.mock("../contract-ledger/contract-proxy-capacity", () => ({ contractProxyPaid: jest.fn().mockResolvedValue(0n), contractProxyPaidForContract: jest.fn().mockResolvedValue(0n) }));
import { mockConfiguredApprovalAssignments } from "../../prisma/fixtures/project-approval-configuration";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException
} from "@nestjs/common";
import { validate } from "class-validator";
import { createBusinessEntryDefinitionRegistry } from "@jiangkong/shared-domain";
import { AuditService } from "../audit/audit.service";
import type { PrismaService } from "../database/prisma.service";
import { BusinessEntryTransactionService } from "../business-entry-definition/business-entry-transaction.service";
import { BUSINESS_ENTRY_TRANSACTION_REGISTRY } from "../business-entry-definition/business-entry-transaction-scene-registry";
import { PrismaBusinessEntrySnapshotStore } from "../business-entry-definition/business-entry-definition.snapshot-store";
import { PAYMENT_FINANCE_ENTRY_DEFINITION } from "./payment-business-entry-definition";
import { PaymentAmountService } from "./payment-amount.service";
import { RecordPaymentExecutionDto } from "./dto/record-payment-execution.dto";
import {
  assertDirectPaymentApplicationCapacity,
  assertGenericContractPaymentStage
} from "./payment-request-capacity";
import { ordinaryPaymentParallelNodes, ordinaryPaymentSerialNodes } from "./ordinary-payment-parallel";
import { isSerialApprovalRound } from "../approval/parallel-approval-protocol";
import { PaymentRequestService } from "./payment-request.service";

describe("PaymentRequestService", () => {
  const service = new PaymentRequestService(new PaymentAmountService());
  const auth = {
    confirmPassword: jest.fn()
  };
  const audit = {
    record: jest.fn()
  };
  const fileAccess = {
    assertCanDownloadFile: jest.fn(),
    assertFileHasNoBusinessBinding: jest.fn()
  };
  const projectFunding = {
    lockFundingContext: jest.fn(),
    allocateExecution: jest.fn()
  };
  const paymentApprovalNodes = [
    { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"] },
    { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
    { name: "财务", mode: "any", roleKeys: ["finance_director"] },
    { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] },
    { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
  ];
  const paymentReviewCoordinates = {
    expectedPaymentUpdatedAt: "2026-07-31T01:00:00.000Z",
    expectedApprovalInstanceId: "approval-instance-1",
    expectedNodeIndex: 0,
    expectedApprovalUpdatedAt: "2026-07-31T01:01:00.000Z"
  };
  const paymentExecutionCoordinates = {
    expectedPaymentUpdatedAt: "2026-07-31T02:00:00.000Z",
    idempotencyKey: "a1111111-1111-4111-8111-111111111111"
  };
  const paymentReviewPaymentVersion = {
    updatedAt: new Date(paymentReviewCoordinates.expectedPaymentUpdatedAt),
    paymentSubjectType: "our_company",
    signingSubjectType: "our_company",
    companyEntityIdSnapshot: "company-1",
    companyEntityNameSnapshot: "建工智管建设有限公司",
    companyEntityCreditCodeSnapshot: "91310000TEST000001"
  };
  const paymentReviewApprovalVersion = {
    updatedAt: new Date(paymentReviewCoordinates.expectedApprovalUpdatedAt)
  };

  beforeEach(() => {
    auth.confirmPassword.mockReset();
    auth.confirmPassword.mockResolvedValue({ ok: true });
    audit.record.mockReset();
    fileAccess.assertCanDownloadFile.mockReset();
    fileAccess.assertCanDownloadFile.mockResolvedValue({ id: "file-1" });
    fileAccess.assertFileHasNoBusinessBinding.mockReset();
    fileAccess.assertFileHasNoBusinessBinding.mockResolvedValue({
      id: "file-1",
      uploadedByUserId: "cashier-1",
      storageStatus: "active"
    });
    projectFunding.lockFundingContext.mockReset();
    projectFunding.lockFundingContext.mockResolvedValue(undefined);
    projectFunding.allocateExecution.mockReset();
    projectFunding.allocateExecution.mockResolvedValue({
      kind: "allocated",
      projectCashAmountCents: 30_000n,
      financingQuotaAmountCents: 0n,
      allocations: [
        {
          sourceType: "project_cash",
          sourceId: null,
          amountCents: 30_000n
        }
      ]
    });
  });

  it.each([
    ["number", 2_100_000_001],
    ["decimal", "1.5"],
    ["exponent", "1e3"],
    ["negative", "-1"],
    ["zero", "0"]
  ])(
    "rejects invalid %s payment amount as HTTP 400 before opening a transaction",
    async (_label, value) => {
      const prisma = { $transaction: jest.fn() };
      const paymentService = new PaymentRequestService(
        new PaymentAmountService(),
        prisma as never
      );

      const error = await paymentService
        .create({
          sourceType: "settlement",
          settlementId: "settlement-1",
          code: "FK-INVALID-AMOUNT",
          requestedAmountCents: value
        } as never)
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getStatus()).toBe(400);
      expect((error as Error).message).toBe("付款申请金额必须为大于 0 的整数分");
      expect(prisma.$transaction).not.toHaveBeenCalled();
    }
  );

  function pdfHexText(value: string) {
    const buffer = Buffer.from(value, "utf16le");
    for (let index = 0; index < buffer.length; index += 2) {
      const low = buffer[index];
      buffer[index] = buffer[index + 1];
      buffer[index + 1] = low;
    }
    return buffer.toString("hex").toUpperCase();
  }

  /** Stateful persistence facts for the five legacy final-approval cases.
   * Approval/signature/role services stay real; no production fallback is used. */
  async function attachPaymentNotificationPersistence(tx: {
    paymentRequest: {findFirst:jest.Mock;update:jest.Mock};
    approvalInstance: {findFirst:jest.Mock;update:jest.Mock};
    approvalActionLog: {create:jest.Mock};
    user: {findUnique:jest.Mock};
  }, knownUserIds: string[]) {
    const initialPayment=await tx.paymentRequest.findFirst({where:{id:"payment-1"}});
    const initialRound=await tx.approvalInstance.findFirst({where:{id:"approval-instance-1"}});
    if (!initialPayment || !initialRound || !(initialRound.updatedAt instanceof Date)) throw new Error("Legacy approval fixture must contain its real request, round and frozen CAS date");
    const payment:Record<string,unknown>={...initialPayment,contractId:"contract-1",contractVersionId:"contract-version-1",settlementId:"settlement-1",sourceType:"settlement",paidAmountCents:0n};
    const round:Record<string,unknown>={...initialRound,businessType:"payment_request",businessId:payment.id,flowType:"payment.approve",status:"in_progress",createdAt:new Date(initialRound.updatedAt.getTime())};
    tx.paymentRequest.update.mockImplementation(async ({where,data}:{where:{id:string};data:Record<string,unknown>})=>{
      if(where.id!==payment.id) throw new Error("Unexpected request in legacy approval fixture");
      Object.assign(payment,data);return {...payment};
    });
    Object.assign(tx.paymentRequest,{findUnique:jest.fn(async ({where}:{where:{id:string}})=>where.id===payment.id?{...payment}:null)});
    tx.approvalInstance.findFirst.mockImplementation(async ({where}:{where?:Record<string,unknown>})=>Object.entries(where??{}).every(([field,value])=>round[field]===value)?{...round}:null);
    Object.assign(tx.approvalInstance,{findMany:jest.fn(async({where={},orderBy,take}:{where?:Record<string,unknown>;orderBy?:Record<string,string>|Array<Record<string,string>>;take?:number}={})=>{
      const selected=Object.entries(where).every(([field,value])=>{
        if(value && typeof value==="object" && "in" in value && Array.isArray(value.in))return value.in.includes(round[field]);
        if(value instanceof Date){const actual=round[field];return actual instanceof Date && actual.getTime()===value.getTime();}
        return round[field]===value;
      })?[{...round}]:[];
      if(orderBy){
        const entries=(Array.isArray(orderBy)?orderBy:[orderBy]).flatMap(item=>Object.entries(item));
        for(const [field,direction] of entries)if(!["createdAt","updatedAt","id"].includes(field)||!["asc","desc"].includes(direction))throw new Error("Unexpected legacy approval round ordering");
        selected.sort((a,b)=>{
          for(const [field,direction] of entries){
            const left=a[field],right=b[field];
            const difference=left instanceof Date&&right instanceof Date?left.getTime()-right.getTime():typeof left==="string"&&typeof right==="string"?left.localeCompare(right):NaN;
            if(Number.isNaN(difference))throw new Error("Legacy round sort values must match real persistence types");
            if(difference)return difference*(direction==="desc"?-1:1);
          }
          return 0;
        });
      }
      return take===undefined?selected:selected.slice(0,take);
    })});
    tx.approvalInstance.update.mockImplementation(async ({where,data}:{where:{id:string};data:Record<string,unknown>})=>{
      if(where.id!==round.id) throw new Error("Unexpected round in legacy approval fixture");
      Object.assign(round,data);return {...round};
    });
    Object.assign(tx,{
      contractVersion:{findUnique:jest.fn(async ({where}:{where:{id:string}})=>where.id===payment.contractVersionId?{
        id:payment.contractVersionId,contractId:payment.contractId,status:"active",signingSubjectType:"our_company",
        companyEntityIdSnapshot:payment.companyEntityIdSnapshot,companyEntityNameSnapshot:payment.companyEntityNameSnapshot,companyEntityCreditCodeSnapshot:payment.companyEntityCreditCodeSnapshot
      }:null)},
      paymentExecution:{findMany:jest.fn(async ({where}:{where:{paymentRequestId:string}})=>{
        if(where.paymentRequestId!==payment.id) throw new Error("Unexpected execution relation in legacy approval fixture");
        return [];
      })}
    });
    const actions=new Map<string,Record<string,unknown>>();
    tx.approvalActionLog.create.mockImplementation(async ({data}:{data:Record<string,unknown>})=>{
      const action={id:"87ae6b8a-1bee-4459-a1c4-9ef5d82ac415",createdAt:new Date("2026-07-31T01:01:01Z"),...data};
      actions.set(action.id,{...action});return {...action};
    });
    Object.assign(tx.approvalActionLog,{
      findUnique:jest.fn(async ({where}:{where:{id:string}})=>actions.get(where.id)??null),
      createMany:jest.fn(async ({data,skipDuplicates}:{data:Array<Record<string,unknown>>;skipDuplicates?:boolean})=>{
        let count=0;
        for(const value of data){
          if(typeof value.id!=="string") throw new Error("Outbox fixture requires its stable primary key");
          if(actions.has(value.id)){if(skipDuplicates)continue;throw new Error("Duplicate outbox fixture primary key");}
          actions.set(value.id,{createdAt:new Date("2026-07-31T01:01:01Z"),...value});count++;
        }
        return {count};
      })
    });
    const users=await Promise.all(knownUserIds.map(id=>tx.user.findUnique({where:{id}})));
    Object.assign(tx.user,{findMany:jest.fn(async ()=>users.filter(user=>user?.isActive))});
  }

  function approvalRoleTables(roleKey: string) {
    return {
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ positionKey: roleKey }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
  }

  function projectCashPoolTables({
    receiptAmountCents = 200_000n,
    projectPayments = [],
    projectExpenses = [],
    spotProcurementPayments = [],
    financingQuotas = [],
    financingUsages = []
  }: {
    receiptAmountCents?: bigint;
    projectPayments?: Array<{
      status: string;
      requestedAmountCents: bigint;
      approvedAmountCents?: bigint | null;
      paidAmountCents: bigint;
    }>;
    projectExpenses?: Array<{
      status: string;
      requestedAmountCents: bigint;
      approvedAmountCents?: bigint | null;
      paidAmountCents: bigint;
    }>;
    spotProcurementPayments?: Array<{
      status: string;
      companyPaymentAmountCents: bigint;
      canceledCompanyPaymentAmountCents: bigint;
      paidAmountCents: bigint;
    }>;
    financingQuotas?: Array<{ id: string; amountCents: bigint }>;
    financingUsages?: Array<{ quotaId: string; amountCents: bigint }>;
  } = {}) {
    return {
      tables: {
        contract: {
          findUnique: jest.fn().mockResolvedValue({ contractTypeKey: "equipment_rental" })
        },
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({ signingSubjectType: "our_company" })
        },
        $queryRaw: jest.fn().mockResolvedValue([{ id: "project-1", isActive: true, name: "签批人甲" }]),
        projectReceipt: {
          findMany: jest.fn().mockResolvedValue(
            receiptAmountCents > 0n ? [{ amountCents: receiptAmountCents }] : []
          )
        },
        projectFinancingQuota: {
          findMany: jest.fn().mockResolvedValue(financingQuotas)
        },
        projectFinancingQuotaUsage: {
          findMany: jest.fn().mockResolvedValue(financingUsages),
          createMany: jest.fn(),
          updateMany: jest.fn().mockResolvedValue({ count: 0 })
        },
        projectExpenseRequest: {
          findMany: jest.fn().mockResolvedValue(projectExpenses)
        },
        spotProcurement: {
          findMany: jest.fn().mockResolvedValue([])
        },
        spotProcurementRefund: {
          findMany: jest.fn().mockResolvedValue([])
        },
        spotProcurementPayment: {
          findMany: jest.fn().mockResolvedValue(spotProcurementPayments)
        },
        projectExpenseFinancingQuotaUsage: {
          findMany: jest.fn().mockResolvedValue([])
        }
      },
      projectPayments
    };
  }

  function financingUsageUpdates(
    occupiedUsages: Array<{
      id: string;
      quotaId: string;
      projectId: string;
      amountCents: bigint;
      status?: string;
    }> = []
  ) {
    const rows = occupiedUsages.map((usage) => ({ status: "occupied", ...usage }));
    return {
      projectFinancingQuotaUsage: {
        findMany: jest.fn().mockResolvedValue(rows),
        update: jest.fn().mockResolvedValue({}),
        create: jest.fn().mockResolvedValue({})
      }
    };
  }

  function paymentExecutionRow(
    overrides: Partial<{
      id: string;
      code: string;
      projectId: string;
      contractId: string;
      contractTypeKey: string;
      contractVersionId: string;
      paymentTermsVersionId: string;
      paymentTermsStageId: string | null;
      contractDueBasis: string | null;
      settlementId: string | null;
      sourceType: string;
      updatedAt: Date;
      paymentSubjectType: string;
      signingSubjectType: string;
      companyEntityIdSnapshot: string | null;
      companyEntityNameSnapshot: string | null;
      companyEntityCreditCodeSnapshot: string | null;
      status: string;
      requestedAmountCents: bigint;
      approvedAmountCents: bigint | null;
      paidAmountCents: bigint;
    }> = {}
  ) {
    return {
      id: "payment-1",
      code: "FK-2026-012",
      projectId: "project-1",
      contractId: "contract-1",
      contractTypeKey: "labor_subcontract",
      contractVersionId: "contract-version-1",
      settlementId: "settlement-1",
      sourceType: "settlement",
      updatedAt: new Date(paymentExecutionCoordinates.expectedPaymentUpdatedAt),
      paymentSubjectType: "our_company",
      signingSubjectType: "our_company",
      companyEntityIdSnapshot: "company-1",
      companyEntityNameSnapshot: "建工智管建设有限公司",
      companyEntityCreditCodeSnapshot: "91310000TEST000001",
      status: "approved_pending_payment",
      requestedAmountCents: 50_000n,
      approvedAmountCents: 50_000n,
      paidAmountCents: 0n,
      ...overrides
    };
  }

  function paymentExecutionGuardTx<T extends object>(tx: T): T {
    const current = tx as T & {
      $executeRaw?: unknown;
      paymentRequest?: Record<string, unknown>;
      paymentExecution?: Record<string, unknown>;
      contractVersion?: Record<string, unknown>;
      user?: Record<string, unknown>;
      userPosition?: Record<string, unknown>;
      projectMember?: Record<string, unknown>;
      position?: Record<string, unknown>;
    };
    const existingPaymentFindFirst = current.paymentRequest?.findFirst as
      | ((args: unknown) => Promise<Record<string, unknown> | null | undefined>)
      | undefined;
    const stablePaymentIdentity = {
      id: "payment-1",
      projectId: "project-1",
      settlementId: "settlement-1",
      contractVersionId: "contract-version-1",
      paymentSubjectType: "our_company"
    };
    return Object.assign(tx, {
      $executeRaw:
        current.$executeRaw ?? jest.fn().mockResolvedValue(1),
      paymentRequest: {
        ...(current.paymentRequest ?? {}),
        findFirst: jest.fn(async (args: unknown) => {
          const existing = await existingPaymentFindFirst?.(args);
          if (existing === null) return null;
          if (existing === undefined) {
            return stablePaymentIdentity;
          }
          return {
            ...stablePaymentIdentity,
            ...existing,
            projectId: existing.projectId ?? "project-1"
          };
        })
      },
      paymentExecution: {
        ...(current.paymentExecution ?? {}),
        findUnique:
          current.paymentExecution?.findUnique ??
          current.paymentExecution?.findFirst ??
          jest.fn().mockResolvedValue(null)
      },
      contractVersion: {
        ...(current.contractVersion ?? {}),
        findUnique:
          current.contractVersion?.findUnique ??
          jest.fn().mockResolvedValue({
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: "company-1",
            companyEntityNameSnapshot: "建工智管建设有限公司",
            companyEntityCreditCodeSnapshot: "91310000TEST000001"
          }),
        findMany:
          current.contractVersion?.findMany ?? jest.fn().mockResolvedValue([])
      },
      user: {
        ...(current.user ?? {}),
        findUnique:
          current.user?.findUnique ??
          jest.fn().mockResolvedValue({ id: "cashier-1", isActive: true, name: "签批人甲" })
      },
      userPosition: {
        ...(current.userPosition ?? {}),
        findMany: current.userPosition?.findMany ?? jest.fn().mockResolvedValue([])
      },
      projectMember: {
        ...(current.projectMember ?? {}),
        findMany:
          current.projectMember?.findMany ??
          jest.fn().mockResolvedValue([{ positionKey: "finance_staff" }])
      },
      position: {
        ...(current.position ?? {}),
        findMany: current.position?.findMany ?? jest.fn().mockResolvedValue([])
      }
    });
  }

  function concurrentPaymentExecutionPrisma<T extends object>(
    error: string | Record<string, unknown>,
    tx: T
  ) {
    const guardedTx = paymentExecutionGuardTx(tx);
    const transaction = jest
      .fn()
      .mockRejectedValueOnce(
        typeof error === "string" ? { code: error } : error
      )
      .mockImplementationOnce(
        async (callback: (client: T) => Promise<unknown>) => callback(guardedTx)
      );
    return Object.assign(guardedTx, { $transaction: transaction });
  }

  function paymentExecutionService(
    ...args: ConstructorParameters<typeof PaymentRequestService>
  ): PaymentRequestService {
    const paymentService = new PaymentRequestService(...args);
    const dependencies = paymentService as unknown as {
      files?: typeof fileAccess;
      projectFunding?: typeof projectFunding;
    };
    dependencies.files ??= fileAccess;
    dependencies.projectFunding ??= projectFunding;
    return paymentService;
  }

  function hardenedPaymentExecutionFixture(
    paymentOverrides: Parameters<typeof paymentExecutionRow>[0] = {},
    existingExecution: Record<string, unknown> | null = null
  ) {
    const payment = paymentExecutionRow(paymentOverrides);
    const createdExecution = {
      id: "execution-hardened-1",
      idempotencyKey: paymentExecutionCoordinates.idempotencyKey,
      paymentRequestId: payment.id,
      settlementId: payment.settlementId,
      paymentSubjectType: "our_company",
      companyEntityIdSnapshot: payment.companyEntityIdSnapshot,
      companyEntityNameSnapshot: payment.companyEntityNameSnapshot,
      companyEntityCreditCodeSnapshot:
        payment.companyEntityCreditCodeSnapshot,
      amountCents: 30_000n,
      paidAt: new Date("2026-06-22T00:00:00.000Z"),
      executedByUserId: "cashier-1",
      voucherFileId: "file-1"
    };
    const tx = paymentExecutionGuardTx({
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([payment])
        .mockResolvedValueOnce([{ id: "settlement-1" }]),
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: payment.id,
          projectId: payment.projectId,
          settlementId: payment.settlementId,
          contractVersionId: payment.contractVersionId,
          paymentSubjectType: payment.paymentSubjectType
        }),
        update: jest.fn().mockResolvedValue({
          id: payment.id,
          status: "paid",
          paidAmountCents: 30_000n
        })
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          contractId: payment.contractId,
          contractVersionId: payment.contractVersionId,
          status: "effective",
          payableAmountCents: 100_000n,
          paidAmountCents: 0n
        }),
        update: jest.fn()
      },
      paymentExecution: {
        findUnique: jest.fn().mockResolvedValue(existingExecution),
        create: jest.fn().mockResolvedValue(createdExecution)
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({
name: "签批人甲",
          id: "cashier-1",
          isActive: true
        })
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([
          { positionKey: "finance_staff" }
        ])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      }
    });
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    return { payment, createdExecution, tx, prisma };
  }

  it.each([["2026-11-05", "2026-11-04T16:00:00.000Z"], ["2026-11-04T11:15:00-05:00", "2026-11-04T16:15:00.000Z"]])("persists HTTP payment date %s at its exact Beijing/offset instant through the existing synthetic transaction", async (paidAt, expected) => {
    jest.useFakeTimers({ now: new Date("2026-11-04T16:30:00Z"), doNotFake: ["nextTick", "queueMicrotask", "setImmediate", "clearImmediate", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "hrtime", "performance"] });
    const { tx, prisma, createdExecution } = hardenedPaymentExecutionFixture();
    tx.paymentExecution.create.mockImplementation(async ({ data }) => ({ ...createdExecution, ...data }));
    const actual = paymentExecutionService(new PaymentAmountService(), prisma as never, audit as never, fileAccess as never, auth as never, undefined, undefined, projectFunding as never);
    Reflect.set(actual, "operatingSources", { appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue(null) });
    const module = await Test.createTestingModule({ controllers: [PaymentController], providers: [{ provide: PaymentRequestService, useValue: actual }, { provide: PaymentReadService, useValue: {} }, { provide: ProjectVisibilityService, useValue: {} }, { provide: FileService, useValue: fileAccess }] }).compile();
    const app = module.createNestApplication({ logger: false }); app.use((request: { user?: unknown }, _response: unknown, next: () => void) => { request.user = { id: "cashier-1" }; next(); });
    try {
      await app.listen(0, "127.0.0.1"); const url = `${await app.getUrl()}/payments/FK-2026-012/executions`;
      const body = { ...paymentExecutionCoordinates, amountCents: "30000", paidAt, voucherFileId: "file-1", confirmationPassword: "synthetic-password" };
      const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      expect(response.status).toBe(201); expect((await response.json()).paidAt).toBe(expected);
      expect(tx.paymentExecution.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ paidAt: new Date(expected) }) }));
      tx.paymentExecution.create.mockClear(); prisma.$transaction.mockClear();
      const future = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, paidAt: "2026-11-05T00:31:00+08:00" }) });
      expect(future.status).toBe(400); expect(tx.paymentExecution.create).not.toHaveBeenCalled(); expect(prisma.$transaction).not.toHaveBeenCalled();
    } finally { await app.close(); jest.useRealTimers(); }
  });

  it("funds one approved text agreement installment and replays its original execution", async () => {
    const { tx, payment, prisma, createdExecution } = hardenedPaymentExecutionFixture({
      contractTypeKey: "other", settlementId: null, sourceType: "contract_due", paymentTermsVersionId: "terms",
      contractDueBasis: "text_agreement_v1", paymentTermsStageId: null,
      status: "partially_paid", requestedAmountCents: 65_000n, approvedAmountCents: 60_000n, paidAmountCents: 20_000n
    });
    const executeRaw = jest.fn();
    const approval = { businessType: "payment_request", businessId: payment.id, flowType: "payment.approve",
      status: "approved", createdAt: new Date("2026-06-06") };
    Object.assign(tx, {
      approvalInstance: { findMany: jest.fn().mockResolvedValue([approval]) },
      $executeRaw: executeRaw,
      contractVersion: { findUnique: jest.fn().mockResolvedValue({
        id: payment.contractVersionId, contractId: payment.contractId, effectiveAt: new Date("2026-06-01"),
        amountCents: 0n, amountLimitType: "unlimited", signingSubjectType: "our_company",
        companyEntityIdSnapshot: payment.companyEntityIdSnapshot, companyEntityNameSnapshot: payment.companyEntityNameSnapshot,
        companyEntityCreditCodeSnapshot: payment.companyEntityCreditCodeSnapshot
      }) }
    });
    tx.$queryRaw.mockReset().mockResolvedValue([payment]);
    tx.paymentRequest.update.mockResolvedValue({ id: payment.id, status: "partially_paid", paidAmountCents: 50_000n });
    const service = paymentExecutionService(new PaymentAmountService(), prisma as never, audit as never,
      fileAccess as never, auth as never, undefined, undefined, projectFunding as never);
    const append = jest.fn().mockResolvedValue(null);
    Reflect.set(service, "operatingSources", { appendConfirmedSourceIfEnabledInTransaction: append });
    const input = { ...paymentExecutionCoordinates, amountCents: "30000", paidAt: "2026-06-22T00:00:00.000Z",
      voucherFileId: "file-1", confirmationPassword: "current-password", bankReceiptReference: undefined };

    const result = await service.recordExecution(payment.id, "cashier-1", input);
    expect(result).toMatchObject({ id: createdExecution.id, amountCents: "30000" });
    expect(tx.paymentRequest.update).toHaveBeenCalledWith({ where: { id: payment.id }, data: {
      status: "partially_paid", paidAmountCents: 50_000n
    } });
    tx.paymentExecution.findUnique.mockResolvedValue(createdExecution);
    await expect(service.recordExecution(payment.id, "cashier-1", input)).resolves.toEqual(result);
    expect(projectFunding.allocateExecution).toHaveBeenCalledTimes(1);
    const appendAllocation = "SELECT public.jg_append_text_payment_allocation_v1(";
    expect(executeRaw.mock.calls.filter(([parts]) => parts[0] === appendAllocation)).toEqual([
      [[appendAllocation, "::text)"], createdExecution.id]
    ]);
    expect(append).toHaveBeenCalledTimes(1);
    expect(tx.settlement.update).not.toHaveBeenCalled();
  });

  it("requires payment execution CAS and UUID v4 idempotency coordinates", async () => {
    const dto = Object.assign(new RecordPaymentExecutionDto(), {
      amountCents: "10000",
      paidAt: "2026-07-31T01:00:00.000Z",
      voucherFileId: "voucher-1",
      confirmationPassword: "current-password"
    });

    const errors = await validate(dto);

    expect(errors.map((error) => error.property)).toEqual(
      expect.arrayContaining(["expectedPaymentUpdatedAt", "idempotencyKey"])
    );
  });

  it("rejects an incomplete wage-creditor matrix before opening the payment transaction", async () => {
    const prisma = { $transaction: jest.fn() };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    await expect(paymentService.recordExecution("payment-1", "cashier-1", {
      ...paymentExecutionCoordinates,
      amountCents: "30000",
      paidAt: "2026-06-22T00:00:00.000Z",
      voucherFileId: "file-1",
      confirmationPassword: "current-password",
      wagePayableBindings: [{
        payableRef: "00000000-0000-4000-8000-000000000031",
        amountCents: "29999"
      }]
    })).rejects.toThrow("工资债权关联金额必须完整等于本次实付金额");
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(auth.confirmPassword).not.toHaveBeenCalled();
  });

  it("fails closed before the transaction when a bank Claim lacks server-verifiable payer authority", async () => {
    const prisma = { $transaction: jest.fn() };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    await expect(
      paymentService.recordExecution("payment-1", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "30000",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: "current-password",
        observationSelectionRef: "server-signed-observation-selection",
        wagePayableBindings: [
          {
            payableRef: "00000000-0000-4000-8000-000000000031",
            amountCents: "30000"
          }
        ]
      })
    ).rejects.toThrow("认领银行流水的付款执行必须提交服务端付款账户核验引用");
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(auth.confirmPassword).not.toHaveBeenCalled();
  });

  it("fails closed before the transaction when the shared Claim allocator is unavailable", async () => {
    const prisma = { $transaction: jest.fn() };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    await expect(
      paymentService.recordExecution("payment-1", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "30000",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: "current-password",
        observationSelectionRef: "server-signed-observation-selection",
        payerAttestation: {
          bankAccountReference: "server-payer-verification-reference"
        },
        wagePayableBindings: [
          {
            payableRef: "00000000-0000-4000-8000-000000000031",
            amountCents: "30000"
          }
        ]
      })
    ).rejects.toThrow("付款执行共享分配服务暂不可用，请稍后重试");
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(auth.confirmPassword).not.toHaveBeenCalled();
  });

  it("returns 410 for new wage bindings before creating ordinary payment facts", async () => {
    const { tx, prisma, payment } = hardenedPaymentExecutionFixture();
    tx.$queryRaw.mockReset().mockResolvedValue([payment]);
    const paymentService = paymentExecutionService(
      new PaymentAmountService(), prisma as never, audit as never, fileAccess as never, auth as never,
      undefined, undefined, projectFunding as never
    );
    const module = await Test.createTestingModule({
      controllers: [PaymentController],
      providers: [
        { provide: PaymentRequestService, useValue: paymentService },
        { provide: PaymentReadService, useValue: {} },
        { provide: ProjectVisibilityService, useValue: {} },
        { provide: FileService, useValue: fileAccess }
      ]
    }).compile();
    const app = module.createNestApplication({ logger: false });
    app.use((request: { user?: unknown }, _response: unknown, next: () => void) => {
      request.user = { id: "cashier-1" };
      next();
    });
    try {
      await app.listen(0, "127.0.0.1");
      const body = {
        ...paymentExecutionCoordinates, amountCents: "30000", paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-1", confirmationPassword: "current-password",
        wagePayableBindings: [
          { payableRef: "00000000-0000-4000-8000-000000000032", amountCents: "20000" },
          { payableRef: "00000000-0000-4000-8000-000000000033", amountCents: "10000" }
        ]
      };
      const post = () => fetch(`${url}/payments/FK-2026-012/executions`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
      });
      const url = await app.getUrl();
      expect((await post()).status).toBe(410);
      tx.projectMember.findMany.mockResolvedValue([]);
      expect((await post()).status).toBe(403);
      expect(tx.paymentExecution.create).not.toHaveBeenCalled();
      expect(tx.paymentRequest.update).not.toHaveBeenCalled();
      expect(tx.settlement.update).not.toHaveBeenCalled();
      expect(projectFunding.allocateExecution).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it.each([
    { name: "原A停用实际B在用合法代付", directoryActive: false, fault: "active_proxy_", error: "" },
    { name: "原A停用实际B在用仍拒缺冻结版本", directoryActive: false, fault: "active_proxy_missing", error: "冻结主体" },
    { name: "原A停用实际B在用仍拒冻结冲突", directoryActive: false, fault: "active_proxy_mismatch", error: "冻结依据" },
    { name: "原A停用实际B在用仍拒草稿合同", directoryActive: false, fault: "active_proxy_draft_source", error: "合同未生效" },
    { name: "原A停用实际B在用仍拒作废合同", directoryActive: false, fault: "active_proxy_voided_source", error: "合同未生效" },
    { name: "原A停用实际B在用仍拒项目冲突", directoryActive: false, fault: "active_proxy_project_source", error: "项目来源不一致" },
    { name: "在用目录原路径", directoryActive: true, fault: "", error: "" },
    { name: "停用目录可靠冻结原单及有效账户HTTP", directoryActive: false, fault: "", error: "" },
    { name: "停用公司缺原版本", directoryActive: false, fault: "missing", error: "冻结主体" },
    { name: "停用公司冻结身份冲突", directoryActive: false, fault: "mismatch", error: "冻结依据" },
    { name: "旧单不得新选其它停用公司", directoryActive: false, fault: "foreign", error: "不能新选" },
    { name: "账户核验已撤销", directoryActive: false, fault: "revoked", error: "已失效" },
    { name: "失去本项目财务职责", directoryActive: false, fault: "scope", error: "当前项目财务" },
    { name: "原合同仍是草稿", directoryActive: false, fault: "draft_source", error: "合同未生效" },
    { name: "原合同项目冲突", directoryActive: false, fault: "project_source", error: "项目来源不一致" },
    { name: "无可选签注也不得绕过原账户依据", directoryActive: false, fault: "no_attestation", error: "当前银行账户依据" },
    { name: "原单尚未批准", directoryActive: false, fault: "request_pending", error: "审批" },
    { name: "曾生效合同已被补充版本替代的已批准旧付款", directoryActive: false, fault: "superseded_source", error: "" },
    { name: "作废版本不能充当曾生效来源", directoryActive: false, fault: "voided_source", error: "合同未生效" }
  ])("存量公司付款公开路径 $name", async ({ directoryActive, fault: scenario, error }) => {
    const activeProxy = scenario.startsWith("active_proxy_");
    const fault = activeProxy ? scenario.slice("active_proxy_".length) : scenario;
    const fixture = hardenedPaymentExecutionFixture();
    const tx = fixture.tx as typeof fixture.tx & {
      paymentExecutionPayerVerification: { findUnique: jest.Mock; findUniqueOrThrow: jest.Mock };
      companyEntity: { findUnique: jest.Mock };
      companyEntityVersion: { findUnique: jest.Mock };
      fileObject: { findUnique: jest.Mock };
      paymentExecutionPayerAttestation: { create: jest.Mock };
    };
    const verifiedAt = new Date("2026-06-20T00:00:00.000Z");
    const verification = {
        id: "payer-verification-1",
        reference: "server-payer-verification-reference",
        holderCompanyEntityId: activeProxy ? "company-active-proxy" : fault === "foreign" ? "company-new" : "company-1",
        holderNameSnapshot: "建工智管建设有限公司",
        holderCreditCodeSnapshot: "91310000TEST000001",
        verificationReference: "verification-record-1",
        verifiedByUserId: "finance-director-1",
        verifiedAt,
        verificationEvidenceFileId: "verification-evidence-1",
        verificationEvidenceContentSha256: "a".repeat(64),
        status: fault === "revoked" ? "revoked" : "verified",
        sourceType: "bank_account_legal_holder",
        sourceRecordId: "bank-source-record-1"
    };
    tx.paymentExecutionPayerVerification = {
      findUnique: jest.fn().mockResolvedValue(verification),
      findUniqueOrThrow: jest.fn().mockResolvedValue(verification)
    };
    tx.user.findUnique = jest.fn().mockResolvedValue({ id: "user", isActive: true, name: "签批人甲" });
    tx.userPosition.findMany = jest.fn(
      ({ where }: { where: { userId: string; projectId?: string | null } }) =>
        Promise.resolve(
          ["finance-director-1", "reauthorizer"].includes(where.userId) && where.projectId === null
            ? [{ positionId: "finance-director-position" }]
            : []
        )
    );
    tx.position.findMany = jest.fn().mockResolvedValue([
      { id: "finance-director-position", key: "finance_director" }
    ]);
    tx.companyEntity = {
      findUnique: jest.fn().mockResolvedValue({ id: activeProxy ? "company-active-proxy" : fault === "foreign" ? "company-new" : "company-1", isActive: activeProxy || directoryActive, name: "签批人甲" })
    };
    tx.companyEntityVersion = { findUnique: jest.fn().mockResolvedValue({ id: "company-version-1", companyEntityId: fault === "mismatch" ? "conflicting-company" : "company-1", name: "建工智管建设有限公司", unifiedSocialCreditCode: "91310000TEST000001", isActive: true }) };
    Object.assign(fixture.payment, { contractVersionStatus: fault === "draft_source" ? "draft" : fault === "superseded_source" ? "superseded" : fault === "voided_source" ? "voided" : "effective", contractProjectId: fault === "project_source" ? "other-project" : fixture.payment.projectId, companyDirectoryIsActive: directoryActive, companyEntityVersionId: fault === "missing" ? null : "company-version-1" });
    if (fault === "scope") tx.projectMember.findMany.mockResolvedValue([]);
    if (fault === "request_pending") fixture.payment.status = "approval_pending";
    tx.fileObject = {
      findUnique: jest.fn().mockResolvedValue({
        id: "verification-evidence-1",
        uploadedByUserId: "finance-director-1",
        storageStatus: "active",
        contentSha256: "a".repeat(64)
      })
    };
    tx.paymentExecutionPayerAttestation = {
      create: jest.fn().mockResolvedValue({})
    };
    if (activeProxy) {
      Object.assign(tx, {
        approvalActionLog: { findUnique: jest.fn().mockResolvedValue({ id: "reauth-action", approvalInstanceId: "reauth-round", action: "approve", actorUserId: "reauthorizer", approvedRoleKey: "finance_director", createdAt: new Date("2026-06-20T00:00:00Z"), metadata: { paymentRequestId: "payment-1", contractVersionId: "contract-version-1" } }) },
        approvalInstance: { findUnique: jest.fn().mockResolvedValue({ id: "reauth-round", businessType: "payment_request", businessId: "payment-1", status: "approved" }) }
      });
      tx.fileObject.findUnique.mockImplementation(({ where }: { where: { id: string } }) => Promise.resolve({ id: where.id, uploadedByUserId: where.id === "authorization-evidence" ? "reauthorizer" : "finance-director-1", storageStatus: "active", contentSha256: "a".repeat(64) }));
    }
    const operatingSources = {
      appendConfirmedSourceIfEnabledInTransaction: jest.fn()
    };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      fixture.prisma as never,
      audit as never,
      fileAccess as never,
      auth as never,
      undefined,
      undefined,
      projectFunding as never,
      undefined,
      operatingSources as never
    );

    const payload = {
      ...paymentExecutionCoordinates,
      amountCents: "30000",
      paidAt: "2026-06-22T00:00:00.000Z",
      voucherFileId: "file-1",
      confirmationPassword: "current-password",
      bankReceiptReference: "server-bank-reference",
      payerAttestation: fault === "no_attestation" ? undefined : {
        bankAccountReference: "server-payer-verification-reference",
        ...(activeProxy ? { authorization: { reason: "已有批准的跨主体代付", evidenceFileId: "authorization-evidence", reauthorizationReference: "reauth-action", reauthorizedByUserId: "reauthorizer", reauthorizedAt: "2026-06-20T00:00:00Z" } } : {})
      }
    };
    if (error) {
      await expect(paymentService.recordExecution("FK-2026-012", "cashier-1", payload)).rejects.toThrow(error);
      expect(tx.paymentRequest.update).not.toHaveBeenCalled();
      if (activeProxy) {
        expect(tx.paymentExecution.create).not.toHaveBeenCalled();
        expect(tx.paymentExecutionPayerAttestation.create).not.toHaveBeenCalled();
      }
      return;
    }
    if (!directoryActive) {
      const module = await Test.createTestingModule({ controllers: [PaymentController], providers: [{ provide: PaymentRequestService, useValue: paymentService }, { provide: PaymentReadService, useValue: {} }, { provide: ProjectVisibilityService, useValue: {} }, { provide: FileService, useValue: fileAccess }] }).compile();
      const app = module.createNestApplication({ logger: false });
      app.use((request: { user?: unknown }, _response: unknown, next: () => void) => { request.user = { id: "cashier-1" }; next(); });
      try {
        await app.listen(0,"127.0.0.1");
        const response = await fetch(`${await app.getUrl()}/payments/FK-2026-012/executions`, {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload)});
        expect(response.status).toBe(201);expect(await response.json()).toMatchObject({amountCents:"30000",paymentSubjectType:"our_company"});
      } finally { await app.close(); }
    } else await paymentService.recordExecution("FK-2026-012", "cashier-1", payload);

    expect(tx.paymentExecutionPayerAttestation.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        paymentExecutionId: "execution-hardened-1",
        payerVerificationId: "payer-verification-1",
        holderCompanyEntityId: activeProxy ? "company-active-proxy" : "company-1",
        verifiedByUserId: "finance-director-1",
        verificationEvidenceContentSha256: "a".repeat(64)
      })
    });
    expect(projectFunding.allocateExecution).toHaveBeenCalledWith(tx, expect.objectContaining({
      projectId: "project-1", executionId: "execution-hardened-1", amountCents: 30_000n
    }));
    expect(tx.paymentRequest.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: "partially_paid", paidAmountCents: 30_000n })
    }));
  });

  it("rejects payment request creation when the service is unavailable", async () => {
    await expect(
      service.create({
        settlementId: "settlement-1",
        code: "FK-2026-012",
        requestedAmountCents: "10000"
      })
    ).rejects.toThrow("付款申请创建服务暂不可用，请稍后重试或联系管理员");
  });

  it.each(["P2002", "P2034"])(
    "redacts a wage-bound idempotent replay after %s",
    async (code) => {
      const existingExecution = {
        id: "execution-wage-replay",
        idempotencyKey: paymentExecutionCoordinates.idempotencyKey,
        paymentRequestId: "payment-1",
        settlementId: "settlement-1",
        paymentSubjectType: "our_company",
        companyEntityIdSnapshot: "company-1",
        companyEntityNameSnapshot: "建工智管建设有限公司",
        companyEntityCreditCodeSnapshot: "91310000TEST000001",
        amountCents: 30_000n,
        paidAt: new Date("2026-06-22T00:00:00.000Z"),
        executedByUserId: "cashier-1",
        voucherFileId: "file-1"
      };
      const prisma = concurrentPaymentExecutionPrisma(code, {
        paymentExecution: {
          findUnique: jest.fn().mockResolvedValue(existingExecution)
        },
        paymentRequest: {
          findFirst: jest.fn().mockResolvedValue({
            id: "payment-1",
            settlementId: "settlement-1",
            contractVersionId: "contract-version-1",
            paymentSubjectType: "our_company"
          })
        },
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: "company-1",
            companyEntityNameSnapshot: "建工智管建设有限公司",
            companyEntityCreditCodeSnapshot: "91310000TEST000001"
          })
        },
        contractBankEventClaim: { findUnique: jest.fn().mockResolvedValue(null) },
        paymentExecutionWagePayableBinding: {
          findMany: jest.fn().mockResolvedValue([{
            wagePayableRefId: "00000000-0000-4000-8000-000000000031",
            amountCents: 30_000n
          }])
        }
      });
      const paymentService = paymentExecutionService(
        new PaymentAmountService(),
        prisma as never,
        audit as never,
        fileAccess as never,
        auth as never,
        undefined,
        undefined,
        projectFunding as never
      );

      await expect(
        paymentService.recordExecution("FK-2026-012", "cashier-1", {
          ...paymentExecutionCoordinates,
          amountCents: "30000",
          paidAt: "2026-06-22T00:00:00.000Z",
          voucherFileId: "file-1",
          confirmationPassword: "current-password",
          wagePayableBindings: [{
            payableRef: "00000000-0000-4000-8000-000000000031",
            amountCents: "30000"
          }]
        })
      ).resolves.toEqual({
        amountCents: "30000",
        paidAt: new Date("2026-06-22T00:00:00.000Z"),
        paymentSubjectType: "our_company"
      });
    }
  );

  it("replays only the frozen wage binding and bank reference for the original current project actor", async () => {
    const { tx, createdExecution, prisma } = hardenedPaymentExecutionFixture();
    tx.paymentExecution.findUnique.mockResolvedValue(createdExecution);
    const payableRef = "00000000-0000-4000-8000-000000000031";
    const bindings = [{ wagePayableRefId: payableRef, amountCents: 30_000n }];
    const contractClaim = { observationId: "bank-observation-1" };
    Object.assign(tx, {
      paymentExecutionWagePayableBinding: { findMany: jest.fn().mockResolvedValue(bindings) },
      contractBankEventClaim: { findUnique: jest.fn().mockResolvedValue(contractClaim) },
      verifiedBankTransactionObservation: { findUnique: jest.fn().mockResolvedValue({ reference: "original-bank" }) }
    });
    const actual = paymentExecutionService(
      new PaymentAmountService(), prisma as never, audit as never, fileAccess as never, auth as never,
      undefined, undefined, projectFunding as never
    );
    const input = {
      ...paymentExecutionCoordinates, amountCents: "30000", paidAt: "2026-06-22T00:00:00.000Z",
      voucherFileId: "file-1", confirmationPassword: "current-password", bankReceiptReference: "original-bank",
      wagePayableBindings: [{ payableRef, amountCents: "30000" }]
    };

    await expect(actual.recordExecution("FK-2026-012", "cashier-1", input)).resolves.toEqual({
      amountCents: "30000", paidAt: createdExecution.paidAt, paymentSubjectType: "our_company"
    });
    await expect(actual.recordExecution("FK-2026-012", "cashier-1", {
      ...input, wagePayableBindings: [{ payableRef: "00000000-0000-4000-8000-000000000032", amountCents: "30000" }]
    })).rejects.toMatchObject({ status: 409 });
    await expect(actual.recordExecution("FK-2026-012", "cashier-1", {
      ...input, bankReceiptReference: undefined
    })).rejects.toMatchObject({ status: 409 });

    tx.projectMember.findMany.mockResolvedValue([]);
    await expect(actual.recordExecution("FK-2026-012", "cashier-1", input)).rejects.toMatchObject({ status: 403 });
    expect(tx.paymentExecution.create).not.toHaveBeenCalled();
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("replays an ordinary payment with its original bank reference and rejects a changed reference", async () => {
    const { tx, createdExecution, prisma } = hardenedPaymentExecutionFixture();
    tx.paymentExecution.findUnique.mockResolvedValue(createdExecution);
    Object.assign(tx, {
      contractBankEventClaim: { findUnique: jest.fn().mockResolvedValue({ observationId: "bank-observation-1" }) },
      verifiedBankTransactionObservation: { findUnique: jest.fn().mockResolvedValue({ reference: "ordinary-bank-reference" }) }
    });
    const service = paymentExecutionService(
      new PaymentAmountService(), prisma as never, audit as never, fileAccess as never, auth as never,
      undefined, undefined, projectFunding as never
    );

    const input = {
      ...paymentExecutionCoordinates, amountCents: "30000", paidAt: "2026-06-22T00:00:00.000Z",
      voucherFileId: "file-1", confirmationPassword: "current-password", bankReceiptReference: "ordinary-bank-reference"
    };
    await expect(service.recordExecution("FK-2026-012", "cashier-1", input)).resolves.toMatchObject({
      id: createdExecution.id, amountCents: "30000", paidAt: createdExecution.paidAt, paymentSubjectType: "our_company"
    });
    await expect(service.recordExecution("FK-2026-012", "cashier-1", {
      ...input, bankReceiptReference: "changed-bank-reference"
    })).rejects.toMatchObject({ status: 409 });
    expect(tx.paymentExecution.create).not.toHaveBeenCalled();
  });

  it("maps explicit PostgreSQL 40001 but preserves 40P01 on payment execution", async () => {
    const serialization = {
      code: "P2010",
      meta: { code: "40001", message: "could not serialize access" }
    };
    const serializationPrisma = concurrentPaymentExecutionPrisma(serialization, {});
    const serializationService = paymentExecutionService(
      new PaymentAmountService(),
      serializationPrisma as never,
      audit as never,
      fileAccess as never,
      auth as never,
      undefined,
      undefined,
      projectFunding as never
    );
    await expect(
      serializationService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "30000",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("实际付款并发冲突，请刷新后重试");

    for (const deadlock of [
      {
        code: "P2010",
        meta: { code: "40P01", message: "deadlock detected" }
      },
      {
        code: "P2034",
        meta: { sqlstate: "40P01", message: "deadlock detected" }
      }
    ]) {
      const deadlockPrisma = concurrentPaymentExecutionPrisma(deadlock, {});
      const deadlockService = paymentExecutionService(
        new PaymentAmountService(),
        deadlockPrisma as never,
        audit as never,
        fileAccess as never,
        auth as never,
        undefined,
        undefined,
        projectFunding as never
      );
      await expect(
        deadlockService.recordExecution("FK-2026-012", "cashier-1", {
          ...paymentExecutionCoordinates,
          amountCents: "30000",
          paidAt: "2026-06-22T00:00:00.000Z",
          voucherFileId: "file-1",
          confirmationPassword: "current-password"
        })
      ).rejects.toBe(deadlock);
      expect(deadlockPrisma.$transaction).toHaveBeenCalledTimes(1);
    }
  });

  it("rejects payment request before settlement is effective", () => {
    expect(() =>
      service.assertRequestAllowed(
        "approved_pending_archive",
        {
          payableAmountCents: 100_000n,
          approvedPendingPaymentCents: 0n,
          paidAmountCents: 0n
        },
        10_000n
      )
    ).toThrow("当前结算尚未归档生效，不能发起付款申请");
  });

  it("allows partial payment request within settlement capacity", () => {
    expect(() =>
      service.assertRequestAllowed(
        "effective",
        {
          payableAmountCents: 100_000n,
          approvedPendingPaymentCents: 20_000n,
          paidAmountCents: 20_000n
        },
        60_000n
      )
    ).not.toThrow();
  });

  it("allows later payment requests after a settlement is partially paid", () => {
    expect(() =>
      service.assertRequestAllowed(
        "partially_paid",
        {
          payableAmountCents: 100_000n,
          approvedPendingPaymentCents: 0n,
          paidAmountCents: 50_000n
        },
        50_000n
      )
    ).not.toThrow();
  });

  it("creates payment request from an effective settlement within remaining capacity", async () => {
    const cashPool = projectCashPoolTables();
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          projectId: "project-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          status: "effective",
          payableAmountCents: 100_000n,
          paidAmountCents: 20_000n
        })
      },
      paymentRequest: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            {
              status: "approved_pending_payment",
              requestedAmountCents: 30_000n,
              approvedAmountCents: 30_000n,
              paidAmountCents: 10_000n
            }
          ])
          .mockResolvedValueOnce(cashPool.projectPayments),
        create: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          requestedAmountCents: 50_000n,
          approvedAmountCents: null,
          paidAmountCents: 0n
        })
      },
      ...cashPool.tables,
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ id: "contract-1" }])
        .mockResolvedValueOnce([{ id: "settlement-1" }])
        .mockResolvedValueOnce([{ id: "project-1", isActive: true, name: "签批人甲" }])
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    const created = await paymentService.create({
      settlementId: "settlement-1",
      code: "FK-2026-012",
      requestedAmountCents: "50000"
    });

    expect(created.code).toBe("FK-2026-012");
    expect(created).toMatchObject({
      requestedAmountCents: "50000",
      approvedAmountCents: null,
      paidAmountCents: "0"
    });
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.paymentRequest.findMany.mock.invocationCallOrder[0]
    );
    expect(tx.paymentRequest.create).toHaveBeenCalledWith({
      data: {
        projectId: "project-1",
        settlementId: "settlement-1",
        sourceType: "settlement",
        paymentSubjectType: "our_company",
        contractId: "contract-1",
        contractVersionId: "contract-version-1",
        paymentTermsVersionId: "terms-version-1",
        code: "FK-2026-012",
        status: "approval_pending",
        requestedAmountCents: 50_000n,
        approvedAmountCents: null,
        paidAmountCents: 0n
      }
    });
  });

  describe("signed settlement payment basis (SET-09/A12)", () => {
    const signedSettlementRow = (
      id: string,
      amountYuan: string,
      confirmationNo: bigint,
      reviewedAt = new Date("2026-11-10T00:00:00.000Z")
    ) => ({
      id,
      number: `JS-${id}`,
      amountYuan: new Prisma.Decimal(amountYuan),
      confirmationNo,
      reviewedAt
    });

    function signedSettlementCreateTx(options: {
      rows: ReturnType<typeof signedSettlementRow>[];
      selectedId: string;
      state?: string;
      contractKind?: string;
      occupied?: Array<{
        status: string;
        requestedAmountCents: bigint;
        approvedAmountCents: bigint | null;
        paidAmountCents: bigint;
      }>;
    }) {
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: "signed-settlement-advisory-lock" }]),
        signedContractSettlement: {
          findUnique: jest.fn().mockResolvedValue({
            id: options.selectedId,
            projectId: "project-1",
            contractKind: options.contractKind ?? "downstream",
            contractId: "contract-1",
            state: options.state ?? "confirmed"
          }),
          findMany: jest.fn().mockResolvedValue(options.rows)
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            projectId: "project-1",
            contractTypeKey: "labor_subcontract",
            voidedAt: null
          })
        },
        contractVersion: {
          findFirst: jest.fn().mockResolvedValue({
            id: "contract-version-1",
            signingSubjectType: "our_company"
          })
        },
        paymentTermsVersion: {
          findFirst: jest.fn().mockResolvedValue({ id: "terms-version-1" })
        },
        contractTakeover: {
          findUnique: jest.fn().mockResolvedValue(null),
          findFirst: jest.fn().mockResolvedValue(null)
        },
        settlement: { findMany: jest.fn().mockResolvedValue([]) },
        projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
        paymentRequest: {
          findMany: jest.fn().mockResolvedValue(options.occupied ?? []),
          create: jest.fn().mockImplementation(({ data }) =>
            Promise.resolve({
              id: "payment-1",
              code: data.code,
              projectId: data.projectId,
              settlementId: data.settlementId,
              signedSettlementId: data.signedSettlementId,
              sourceType: data.sourceType,
              contractId: data.contractId,
              contractVersionId: data.contractVersionId,
              paymentTermsVersionId: data.paymentTermsVersionId,
              status: data.status,
              paymentSubjectType: data.paymentSubjectType,
              requestedAmountCents: data.requestedAmountCents,
              approvedAmountCents: data.approvedAmountCents,
              paidAmountCents: data.paidAmountCents
            })
          )
        }
      };
      const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
      return { tx, prisma };
    }

    it("releases only the unpaid remainder and submits the reduced amount against the latest signed settlement", async () => {
      const rows = [
        signedSettlementRow("signed-original", "100.0000", 1n),
        signedSettlementRow("signed-reduction", "-30.0000", 2n)
      ];
      const { tx } = signedSettlementCreateTx({ rows, selectedId: "signed-reduction" });
      const origin = {
        id: "original-payment", code: "FK-ORIGIN", sourceType: "signed_settlement",
        projectId: "project-1", contractId: "contract-1", status: "partially_paid", paymentSubjectType: "our_company",
        requestedAmountCents: 10_000n, approvedAmountCents: 10_000n, paidAmountCents: 4_000n,
        remainingWithdrawnCents: null, updatedAt: new Date("2026-11-20T00:00:00.000Z")
      };
      const released = { ...origin, remainingWithdrawnCents: 6_000n };
      const duties = ["comprehensive_director", "project_manager", "contract_director", "finance_director", "deputy_general_manager", "general_manager"]
        .map(roleKey => ({ userId: roleKey, roleKey }));
      tx.$queryRaw.mockImplementation(query => Promise.resolve(
        (query.sql ?? "").includes('FROM "PaymentRequest"') || (query.sql ?? "").includes("FOR UPDATE OF payment")
          ? [origin]
          : duties
      ));
      tx.paymentRequest.findMany.mockResolvedValue([released]);
      const db = {
        ...tx,
        paymentRequest: { ...tx.paymentRequest, update: jest.fn().mockResolvedValue(released) },
        user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
        userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "keeper", projectId: null }]) },
        projectMember: { findMany: jest.fn().mockResolvedValue([]) },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "keeper", key: "comprehensive_director" }]) },
        approvalInstance: {
          findMany: jest.fn().mockResolvedValue([{
            id: "approved-round", businessType: "payment_request", businessId: origin.id, flowType: "payment.approve", status: "approved"
          }]),
          create: jest.fn().mockResolvedValue({ id: "new-round" })
        },
        auditLog: { create: jest.fn().mockResolvedValue({}) }
      };
      const prisma = { $transaction: jest.fn(async callback => callback(db)) };
      const service = new PaymentRequestService(new PaymentAmountService(), prisma as never);
      const result = await service.withdrawRemainder(origin.id, "keeper", {
        expectedUpdatedAt: origin.updatedAt.toISOString(), requestedAmountCents: "3000",
        code: "FK-ADJUSTED", reason: "负结算后回到可付余额"
      });
      expect(db.paymentRequest.update).toHaveBeenCalledWith({
        where: { id: origin.id }, data: { remainingWithdrawnCents: 6_000n }
      });
      expect(db.approvalInstance.create).toHaveBeenCalledWith({ data: expect.objectContaining({
        businessId: "payment-1", status: "in_progress", currentNodeIndex: 0,
        frozenNodes: expect.arrayContaining([
          expect.objectContaining({ roleKeys: expect.arrayContaining(["contract_director"]), protocolVersion: 1, executionMode: "serial" }),
          expect.objectContaining({ roleKeys: expect.arrayContaining(["finance_director"]), protocolVersion: 1, executionMode: "serial" })
        ])
      }) });
      expect(db.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
        action: "payment.request.withdraw_remainder", businessId: origin.id,
        metadata: expect.objectContaining({ previousApprovalInstanceId: "approved-round", withdrawnCents: "6000", revisedPaymentId: "payment-1" })
      }) });
      expect(result).toMatchObject({
        origin: { approvedAmountCents: "10000", paidAmountCents: "4000", remainingWithdrawnCents: "6000" },
        revised: { signedSettlementId: "signed-reduction", requestedAmountCents: "3000", status: "approval_pending" }
      });
    });

    it("uses the full contract cumulative, not the negative latest period, as the payment cap", async () => {
      const rows = [
        signedSettlementRow("signed-positive", "100.0000", 1n),
        signedSettlementRow("signed-negative", "-30.0000", 2n, new Date("2026-11-11T00:00:00.000Z"))
      ];
      const { tx, prisma } = signedSettlementCreateTx({
        rows,
        selectedId: "signed-negative",
        occupied: [
          {
            status: "paid",
            requestedAmountCents: 2_000n,
            approvedAmountCents: 2_000n,
            paidAmountCents: 2_000n
          }
        ]
      });
      const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

      const created = await paymentService.create({
        sourceType: "signed_settlement",
        signedSettlementId: "signed-negative",
        code: "FK-SIGNED-001",
        requestedAmountCents: "5000"
      });

      expect(created).toMatchObject({
        sourceType: "signed_settlement",
        code: "FK-SIGNED-001",
        requestedAmountCents: "5000"
      });
      expect(tx.paymentRequest.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          settlementId: null,
          signedSettlementId: "signed-negative",
          sourceType: "signed_settlement",
          signedSettlementConfirmationNo: 2n,
          signedSettlementOccupiedCents: 2_000n,
          requestedAmountCents: 5_000n
        })
      });
      const data = tx.paymentRequest.create.mock.calls[0]![0].data;
      // 累计 100 - 30 = 70 元；已付 20 元；本次 50 元刚好用满。
      expect(data.signedSettlementConfirmedYuan.toFixed(4)).toBe("-30.0000");
      expect(data.signedSettlementContractConfirmedYuan.toFixed(4)).toBe("70.0000");
    });

    it("persists amountCalculationExplanation alone on signed_settlement while still rejecting paymentMatter alone", async () => {
      const rows = [signedSettlementRow("signed-inv-1", "100.0000", 1n)];
      const { prisma, tx } = signedSettlementCreateTx({
        rows,
        selectedId: "signed-inv-1"
      });
      const paymentService = new PaymentRequestService(
        new PaymentAmountService(),
        prisma as never
      );

      await paymentService.create({
        sourceType: "signed_settlement",
        signedSettlementId: "signed-inv-1",
        code: "FK-SIGNED-INV-1",
        requestedAmountCents: "5000",
        amountCalculationExplanation: "票种：增值税专用发票；税率 9%"
      });
      expect(tx.paymentRequest.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          sourceType: "signed_settlement",
          amountCalculationExplanation: "票种：增值税专用发票；税率 9%"
        })
      });
      expect(tx.paymentRequest.create.mock.calls[0]![0].data).not.toHaveProperty(
        "paymentMatter"
      );

      await expect(
        paymentService.create({
          sourceType: "signed_settlement",
          signedSettlementId: "signed-inv-1",
          code: "FK-SIGNED-MATTER-ONLY",
          requestedAmountCents: "5000",
          paymentMatter: "只填事项不填计算说明"
        })
      ).rejects.toThrow("本次付款事项和金额计算说明必须同时填写或同时留空");
    });

    it("includes confirmed legacy settlements in the same contract capacity as signed settlements", async () => {
      const rows = [signedSettlementRow("signed-100", "100.0000", 1n)];
      const { tx, prisma } = signedSettlementCreateTx({ rows, selectedId: "signed-100" });
      tx.settlement.findMany = jest.fn().mockResolvedValue([
        { amountCents: 2_000n, sourceType: null, sourceTakeoverId: null }
      ]);
      const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

      // 已签 100 + 旧结算 20 = 120 元，两种依据同口径参与累计容量。
      await paymentService.create({
        sourceType: "signed_settlement",
        signedSettlementId: "signed-100",
        code: "FK-SIGNED-LEGACY-001",
        requestedAmountCents: "12000"
      });
      const data = tx.paymentRequest.create.mock.calls[0]![0].data;
      expect(data.signedSettlementContractConfirmedYuan.toFixed(4)).toBe("120.0000");

      await expect(
        paymentService.create({
          sourceType: "signed_settlement",
          signedSettlementId: "signed-100",
          code: "FK-SIGNED-LEGACY-002",
          requestedAmountCents: "12001"
        })
      ).rejects.toThrow("合同已签结算累计可付金额不足");
    });

    it("rejects a payment above the full contract cumulative remaining amount", async () => {
      const rows = [
        signedSettlementRow("signed-positive", "100.0000", 1n),
        signedSettlementRow("signed-negative", "-30.0000", 2n, new Date("2026-11-11T00:00:00.000Z"))
      ];
      const { tx, prisma } = signedSettlementCreateTx({
        rows,
        selectedId: "signed-negative",
        occupied: [
          {
            status: "paid",
            requestedAmountCents: 2_000n,
            approvedAmountCents: 2_000n,
            paidAmountCents: 2_000n
          }
        ]
      });
      const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

      await expect(
        paymentService.create({
          sourceType: "signed_settlement",
          signedSettlementId: "signed-negative",
          code: "FK-SIGNED-002",
          requestedAmountCents: "5001"
        })
      ).rejects.toThrow("合同已签结算累计可付金额不足");
      expect(tx.paymentRequest.create).not.toHaveBeenCalled();
      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        tx.paymentRequest.create.mock.invocationCallOrder[0] ?? Number.MAX_SAFE_INTEGER
      );
    });

    it("rejects a confirmed signed settlement that is not the latest confirmed period", async () => {
      const rows = [
        signedSettlementRow("signed-latest", "100.0000", 2n, new Date("2026-11-11T00:00:00.000Z")),
        signedSettlementRow("signed-old", "100.0000", 1n)
      ];
      const { tx, prisma } = signedSettlementCreateTx({ rows, selectedId: "signed-old" });
      const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

      await expect(
        paymentService.create({
          sourceType: "signed_settlement",
          signedSettlementId: "signed-old",
          code: "FK-SIGNED-003",
          requestedAmountCents: "100"
        })
      ).rejects.toThrow("付款只可选择最近确认的一期已签结算");
      expect(tx.paymentRequest.create).not.toHaveBeenCalled();
    });

    it("rejects a signed settlement that is not yet confirmed", async () => {
      const { tx, prisma } = signedSettlementCreateTx({
        rows: [],
        selectedId: "signed-pending",
        state: "pending_review"
      });
      const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

      await expect(
        paymentService.create({
          sourceType: "signed_settlement",
          signedSettlementId: "signed-pending",
          code: "FK-SIGNED-004",
          requestedAmountCents: "100"
        })
      ).rejects.toThrow("当前已签结算尚未复核确认");
      expect(tx.paymentRequest.create).not.toHaveBeenCalled();
    });

    it("rejects paying an upward signed settlement through our payment request", async () => {
      const { tx, prisma } = signedSettlementCreateTx({
        rows: [],
        selectedId: "signed-upward",
        contractKind: "upward"
      });
      const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

      await expect(
        paymentService.create({
          sourceType: "signed_settlement",
          signedSettlementId: "signed-upward",
          code: "FK-SIGNED-005",
          requestedAmountCents: "100"
        })
      ).rejects.toThrow("对上结算不产生对外付款申请，请从对上往来台账办理");
      expect(tx.paymentRequest.create).not.toHaveBeenCalled();
    });

    it("revalidates the contract cumulative inside the execution transaction and blocks overpay after a negative settlement", async () => {
      const fixture = hardenedPaymentExecutionFixture({
        sourceType: "signed_settlement",
        settlementId: null,
        requestedAmountCents: 5_000n,
        approvedAmountCents: 5_000n,
        paidAmountCents: 0n
      });
      (fixture.payment as unknown as { signedSettlementId: string | null }).signedSettlementId =
        "signed-negative";
      const tx = fixture.tx as unknown as Record<string, unknown> & {
        paymentRequest: { findMany: jest.Mock };
        paymentExecution: { create: jest.Mock };
      };
      tx.settlement = {
        findUnique: jest.fn().mockResolvedValue(null),
        update: jest.fn(),
        findMany: jest.fn().mockResolvedValue([])
      };
      tx.signedContractSettlement = {
        findUnique: jest.fn().mockResolvedValue({
          id: "signed-negative",
          contractKind: "downstream",
          contractId: "contract-1",
          state: "confirmed"
        }),
        findMany: jest.fn().mockResolvedValue([
          signedSettlementRow("signed-positive", "100.0000", 1n),
          signedSettlementRow("signed-negative", "-60.0000", 2n, new Date("2026-11-11T00:00:00.000Z"))
        ])
      };
      tx.contractTakeover = {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(null)
      };
      tx.projectProxyPayment = { findMany: jest.fn().mockResolvedValue([]) };
      tx.paymentRequest.findMany = jest.fn().mockResolvedValue([
        {
          status: "approved_pending_payment",
          requestedAmountCents: 5_000n,
          approvedAmountCents: 5_000n,
          paidAmountCents: 0n
        }
      ]);
      const paymentService = paymentExecutionService(
        new PaymentAmountService(),
        fixture.prisma as never,
        audit as never,
        fileAccess as never,
        auth as never,
        undefined,
        undefined,
        projectFunding as never
      );

      // 合同累计 100 - 60 = 40 元；申请批复 50 元；实付 45 元超过累计可付。
      await expect(
        paymentService.recordExecution("FK-2026-012", "cashier-1", {
          ...paymentExecutionCoordinates,
          amountCents: "4500",
          paidAt: "2026-06-22T00:00:00.000Z",
          voucherFileId: "file-1",
          confirmationPassword: "current-password"
        })
      ).rejects.toThrow("合同已签结算累计可付金额不足");
      expect(tx.paymentExecution.create).not.toHaveBeenCalled();
    });

    it("allows execution while the latest contract cumulative still covers the request", async () => {
      const fixture = hardenedPaymentExecutionFixture({
        sourceType: "signed_settlement",
        settlementId: null,
        requestedAmountCents: 5_000n,
        approvedAmountCents: 5_000n,
        paidAmountCents: 0n
      });
      (fixture.payment as unknown as { signedSettlementId: string | null }).signedSettlementId =
        "signed-latest";
      const tx = fixture.tx as unknown as Record<string, unknown> & {
        paymentRequest: { findMany: jest.Mock };
        paymentExecution: { create: jest.Mock };
      };
      tx.settlement = {
        findUnique: jest.fn().mockResolvedValue(null),
        update: jest.fn(),
        findMany: jest.fn().mockResolvedValue([])
      };
      tx.signedContractSettlement = {
        findUnique: jest.fn().mockResolvedValue({
          id: "signed-latest",
          contractKind: "downstream",
          contractId: "contract-1",
          state: "confirmed"
        }),
        findMany: jest.fn().mockResolvedValue([
          signedSettlementRow("signed-positive", "100.0000", 1n),
          signedSettlementRow("signed-latest", "-30.0000", 2n, new Date("2026-11-11T00:00:00.000Z"))
        ])
      };
      tx.contractTakeover = {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(null)
      };
      tx.projectProxyPayment = { findMany: jest.fn().mockResolvedValue([]) };
      tx.paymentRequest.findMany = jest.fn().mockResolvedValue([
        {
          status: "approved_pending_payment",
          requestedAmountCents: 5_000n,
          approvedAmountCents: 5_000n,
          paidAmountCents: 0n
        }
      ]);
      tx.paymentExecution.create = jest.fn().mockImplementation(({ data }) =>
        Promise.resolve({ ...fixture.createdExecution, amountCents: data.amountCents })
      );
      const paymentService = paymentExecutionService(
        new PaymentAmountService(),
        fixture.prisma as never,
        audit as never,
        fileAccess as never,
        auth as never,
        undefined,
        undefined,
        projectFunding as never
      );

      const execution = await paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "3000",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      });

      expect(execution.amountCents).toBe("3000");
      expect(tx.paymentExecution.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          paymentRequestId: "payment-1",
          settlementId: null,
          amountCents: 3_000n
        })
      });
      expect((tx.paymentRequest as unknown as { update: jest.Mock }).update).toHaveBeenCalledWith({
        where: { id: "payment-1" },
        data: { paidAmountCents: 3_000n, status: "partially_paid" }
      });
    });

    it("rejects final approval while a negative settlement leaves more unpaid applications than the contract balance", async () => {
      const frozenNodes = [
        { ...paymentApprovalNodes[0], approvedRoleKeys: ["comprehensive_director"] },
        { ...paymentApprovalNodes[1], approvedRoleKeys: ["project_manager"] },
        { ...paymentApprovalNodes[2], approvedRoleKeys: ["finance_director"] },
        { ...paymentApprovalNodes[3], approvedRoleKeys: ["contract_director"] },
        paymentApprovalNodes[4]
      ];
      const payment = {
        ...paymentReviewPaymentVersion,
        id: "payment-1",
        code: "FK-SIGNED-APPROVAL",
        projectId: "project-1",
        contractId: "contract-1",
        contractVersionId: "contract-version-1",
        paymentTermsVersionId: "terms-version-1",
        sourceType: "signed_settlement",
        signedSettlementId: "signed-negative",
        settlementId: null,
        status: "approval_pending",
        paymentSubjectType: "affiliate",
        signingSubjectType: "affiliate",
        requestedAmountCents: 5_000n,
        approvedAmountCents: null,
        paidAmountCents: 0n
      };
      const tx = {
        user: { findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
        paymentRequest: {
          findFirst: jest.fn().mockResolvedValue(payment),
          findMany: jest.fn().mockResolvedValue([
            {
              sourceType: "signed_settlement",
              status: "approval_pending",
              requestedAmountCents: 5_000n,
              approvedAmountCents: null,
              paidAmountCents: 0n
            },
            {
              sourceType: "signed_settlement",
              status: "approval_pending",
              requestedAmountCents: 5_000n,
              approvedAmountCents: null,
              paidAmountCents: 0n
            }
          ]),
          update: jest.fn()
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            ...paymentReviewApprovalVersion,
            id: "approval-instance-1",
            currentNodeIndex: 4,
            frozenNodes
          }),
          update: jest.fn()
        },
        approvalActionLog: { create: jest.fn() },
        auditLog: { create: jest.fn() },
        signedContractSettlement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "signed-negative",
            contractKind: "downstream",
            contractId: "contract-1",
            state: "confirmed"
          }),
          findMany: jest.fn().mockResolvedValue([
            signedSettlementRow("signed-positive", "100.0000", 1n),
            signedSettlementRow("signed-negative", "-60.0000", 2n)
          ])
        },
        settlement: { findMany: jest.fn().mockResolvedValue([]) },
        contractTakeover: { findFirst: jest.fn().mockResolvedValue(null) },
        projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
        ...financingUsageUpdates(),
        ...approvalRoleTables("chairman")
      };
      attachApprovalSignatureFixture(tx);
      const auditLog = { create: jest.fn().mockResolvedValue({ id: "audit-1" }) };
      const prisma = {
        auditLog,
        $transaction: jest.fn(async (callback) => callback(tx))
      };
      const paymentService = new PaymentRequestService(
        new PaymentAmountService(),
        prisma as never,
        new AuditService()
      );

      // 合同累计 100 - 60 = 40 元；两笔在途各 50 元，合计 100 元已超出余额。
      await expect(
        paymentService.reviewApproval("payment-1", "chairman-1", {
          ...paymentReviewCoordinates,
          expectedNodeIndex: 4,
          decision: "approve"
        })
      ).rejects.toThrow("合同已签结算累计可付金额不足");
      expect(tx.paymentRequest.update).not.toHaveBeenCalled();
      expect(auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: "payment.capacity.blocked",
          businessType: "payment_request",
          businessId: "payment-1"
        })
      });
    });
  });

  it("rejects a payment subject that differs from the contract signing subject at creation", async () => {
    const cashPool = projectCashPoolTables();
    const tx = {
      ...cashPool.tables,
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          projectId: "project-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          status: "effective",
          payableAmountCents: 100_000n,
          paidAmountCents: 0n
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({ contractTypeKey: "material_purchase" })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ signingSubjectType: "affiliate" })
      },
      paymentRequest: {
        findMany: jest.fn(),
        create: jest.fn()
      },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ id: "contract-1" }])
        .mockResolvedValueOnce([{ id: "settlement-1" }])
    };
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.create({
        settlementId: "settlement-1",
        paymentSubjectType: "our_company",
        code: "FK-SUBJECT-MISMATCH-001",
        requestedAmountCents: "50000"
      })
    ).rejects.toThrow("付款主体必须与合同签约主体一致");
    expect(tx.paymentRequest.create).not.toHaveBeenCalled();
  });

  it.each(["generic_contract", "machinery_rental", null, "unknown_contract_type"])(
    "rejects settlement payment for contract type %s after locking the settlement contract",
    async (contractTypeKey) => {
      const cashPool = projectCashPoolTables();
      const tx = {
        ...cashPool.tables,
        settlement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "settlement-1",
            projectId: "project-1",
            contractId: "contract-1",
            contractVersionId: "contract-version-1",
            paymentTermsVersionId: "terms-version-1",
            status: "effective",
            payableAmountCents: 100_000n,
            paidAmountCents: 0n
          })
        },
        paymentRequest: { findMany: jest.fn(), create: jest.fn() },
        ...cashPool.tables,
        contract: { findUnique: jest.fn().mockResolvedValue({ contractTypeKey }) },
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce([{ id: "contract-1" }])
          .mockResolvedValueOnce([{ id: "settlement-1" }])
      };
      const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
      const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

      await expect(paymentService.create({
        settlementId: "settlement-1",
        code: "FK-JS-TYPE-001",
        requestedAmountCents: "10000"
      })).rejects.toThrow("该合同类型应从合同已冻结的付款阶段发起付款");

      expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
      expect(tx.contract.findUnique).toHaveBeenCalledWith({
        where: { id: "contract-1" },
        select: { contractTypeKey: true }
      });
      expect(tx.paymentRequest.findMany).not.toHaveBeenCalled();
      expect(tx.paymentRequest.create).not.toHaveBeenCalled();
    }
  );

  it("rejects settlement payment when historical takeover is not confirmed", async () => {
    const cashPool = projectCashPoolTables();
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          projectId: "project-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          status: "effective",
          payableAmountCents: 100_000n,
          paidAmountCents: 0n
        })
      },
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue({
          id: "takeover-1",
          contractVersionId: "contract-version-1",
          takeoverStatus: "pending_review",
          historicalBalanceConfirmedAt: null
        })
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn()
      },
      paymentExecutionAllocation: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectProxyPayment: {
        findMany: jest.fn().mockResolvedValue([])
      },
      ...cashPool.tables,
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ id: "contract-1" }])
        .mockResolvedValueOnce([{ id: "settlement-1" }])
        .mockResolvedValueOnce([{ id: "project-1", isActive: true, name: "签批人甲" }])
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(
      new PaymentAmountService(),
      prisma as never,
      audit as never
    );

    await expect(
      paymentService.create(
        {
          settlementId: "settlement-1",
          code: "FK-2026-HIS-001",
          requestedAmountCents: "10000"
        },
        "applicant-1"
      )
    ).rejects.toThrow("历史合同接管尚未主管确认，不能发起付款申请");

    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "applicant-1",
      action: "payment.contract_takeover.blocked",
      businessType: "contract_takeover",
      businessId: "takeover-1",
      metadata: {
        contractId: "contract-1",
        contractVersionId: "contract-version-1",
        sourceType: "settlement",
        reason: "takeover_not_confirmed",
        takeoverStatus: "pending_review"
      }
    });
    expect(tx.paymentRequest.create).not.toHaveBeenCalled();
  });

  it("requires a handover before settlement payment on a C-level historical takeover", async () => {
    const cashPool = projectCashPoolTables();
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          projectId: "project-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          status: "effective",
          payableAmountCents: 100_000n,
          paidAmountCents: 0n
        })
      },
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue({
          id: "takeover-1",
          contractVersionId: "contract-version-1",
          takeoverStatus: "confirmed",
          takeoverLevel: "C",
          historicalBalanceConfirmedAt: new Date("2026-07-01T00:00:00.000Z")
        })
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn()
      },
      paymentExecutionAllocation: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectProxyPayment: {
        findMany: jest.fn().mockResolvedValue([])
      },
      ...cashPool.tables,
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ id: "contract-1" }])
        .mockResolvedValueOnce([{ id: "settlement-1" }])
        .mockResolvedValueOnce([{ id: "project-1", isActive: true, name: "签批人甲" }])
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(
      new PaymentAmountService(),
      prisma as never,
      audit as never
    );

    await expect(
      paymentService.create(
        {
          settlementId: "settlement-1",
          code: "FK-2026-HIS-C-001",
          requestedAmountCents: "10000"
        },
        "applicant-1"
      )
    ).rejects.toThrow("请先完成接管分工登记");

    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "applicant-1",
      action: "payment.contract_takeover.blocked",
      businessType: "contract_takeover",
      businessId: "takeover-1",
      metadata: {
        contractId: "contract-1",
        contractVersionId: "contract-version-1",
        sourceType: "settlement",
        reason: "handover_required",
        takeoverStatus: "confirmed"
      }
    });
    expect(tx.paymentRequest.create).not.toHaveBeenCalled();
  });

  it("blocks a new payment request while historical abnormal overpayment remains unresolved", async () => {
    const cashPool = projectCashPoolTables();
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          projectId: "project-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          status: "effective",
          payableAmountCents: 100_000n,
          paidAmountCents: 0n
        })
      },
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue({
          id: "takeover-1",
          takeoverStatus: "confirmed",
          takeoverLevel: "A",
          historicalBalanceConfirmedAt: new Date(
            "2026-07-01T00:00:00.000Z"
          )
        })
      },
      paymentRequest: {
        findMany: jest.fn(),
        create: jest.fn()
      },
      ...cashPool.tables,
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ id: "contract-1" }])
        .mockResolvedValueOnce([{ id: "settlement-1" }])
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const balances = {
      assertNoAbnormalOverpayForContract: jest
        .fn()
        .mockRejectedValue(
          new BadRequestException(
            "历史接管存在尚未解除的异常超付，不能发起付款申请"
          )
        )
    };
    const paymentService = new PaymentRequestService(
      new PaymentAmountService(),
      prisma as never,
      audit as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      balances as never
    );

    await expect(
      paymentService.create({
        settlementId: "settlement-1",
        code: "FK-ABNORMAL-BLOCK-1",
        requestedAmountCents: "10000"
      })
    ).rejects.toThrow(
      "历史接管存在尚未解除的异常超付，不能发起付款申请"
    );
    expect(
      balances.assertNoAbnormalOverpayForContract
    ).toHaveBeenCalledWith(
      tx,
      "contract-1",
      "发起付款申请"
    );
    expect(tx.paymentRequest.create).not.toHaveBeenCalled();
  });

  it("deducts contract-level allocations from settlement payment request capacity", async () => {
    const cashPool = projectCashPoolTables();
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          projectId: "project-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          status: "effective",
          payableAmountCents: 100_000n,
          paidAmountCents: 0n
        })
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValueOnce([]),
        create: jest.fn()
      },
      paymentExecutionAllocation: {
        findMany: jest.fn().mockResolvedValue([
          { amountCents: 80_000n }
        ])
      },
      ...cashPool.tables,
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ id: "contract-1" }])
        .mockResolvedValueOnce([{ id: "settlement-1" }])
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.create({
        settlementId: "settlement-1",
        code: "FK-2026-099",
        requestedAmountCents: "30000"
      })
    ).rejects.toThrow("付款申请金额超过当前可申请余额，当前最多可申请 200.00 元");

    expect(tx.paymentExecutionAllocation.findMany).toHaveBeenCalledWith({
      where: {
        settlementId: "settlement-1",
        allocationType: { in: ["contract_due_payment", "advance_deduction"] }
      },
      select: { amountCents: true }
    });
    expect(tx.paymentRequest.create).not.toHaveBeenCalled();
  });

  it.each(["our_company", "affiliate"] as const)("enforces the advance application rule for %s contracts", async (paymentSubjectType) => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-07-20T00:00:00.000Z"));

    try {
      const cashPool = projectCashPoolTables({ receiptAmountCents: 200_000n });
      const tx = {
        ...cashPool.tables,
        settlement: {
          findUnique: jest.fn()
        },
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-version-1",
            contractId: "contract-1",
            status: "effective",
            changeType: "historical_takeover",
            originalBaseAmountCents: null,
            amountCents: BigInt(1_000_000),
            signingSubjectType: paymentSubjectType,
            effectiveAt: new Date("2026-06-01T00:00:00.000Z")
          })
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-1",
            projectId: "project-1",
            contractTypeKey: "generic_contract"
          })
        },
        contractTakeover: {
          findUnique: jest.fn().mockResolvedValue({
            id: "takeover-1",
            contractVersionId: "contract-version-1",
            takeoverStatus: "confirmed",
            historicalBalanceConfirmedAt: new Date("2026-07-01T00:00:00.000Z")
          })
        },
        paymentTermsVersion: {
          findFirst: jest.fn().mockResolvedValue({
            id: "terms-version-1",
            contractId: "contract-1",
            contractVersionId: "contract-version-1",
            status: "effective"
          })
        },
        paymentTermsStage: {
          findUnique: jest.fn().mockResolvedValue({
            id: "stage-contract-due",
            paymentTermsVersionId: "terms-version-1",
            stageType: "progress",
            basis: "contract_amount",
            ratioBps: null,
            fixedAmountCents: 100_000n,
            triggerAnchor: "contract_effective",
            dueDays: 0,
            allowsEarlyPayment: false,
            allowsInstallments: true
          }),
          findMany: jest.fn().mockResolvedValue([
            {
              paymentTermsVersionId: "terms-version-1",
              stageType: "advance",
              basis: "contract_amount",
              ratioBps: 1000,
              fixedAmountCents: null,
              triggerAnchor: "contract_effective",
              dueDays: 30
            }
          ])
        },
        paymentRequest: {
          findMany: jest.fn((args: { where?: { contractId?: string; projectId?: string } }) => {
            if (args.where?.contractId === "contract-1") {
              return Promise.resolve([]);
            }

            if (args.where?.projectId === "project-1") {
              return Promise.resolve(cashPool.projectPayments);
            }

            return Promise.resolve([]);
          }),
          create: jest.fn().mockResolvedValue({
            id: "payment-advance-1",
            code: "FK-YF-2026-001"
          })
        }
      };
      const prisma = {
        $transaction: jest.fn(async (callback) => callback(tx))
      };
      const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

      const creation = paymentService.create({
        sourceType: "contract_advance",
        contractVersionId: "contract-version-1",
        code: "FK-YF-2026-001",
        requestedAmountCents: "100000"
      } as never);
      if (paymentSubjectType === "affiliate") {
        await expect(creation).rejects.toThrow("施工企业合同预付款已停止新增申请");
        expect(tx.paymentRequest.create).not.toHaveBeenCalled();
        return;
      }
      const created = await creation;

      expect(created.code).toBe("FK-YF-2026-001");
      expect(tx.settlement.findUnique).not.toHaveBeenCalled();
      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        tx.paymentRequest.findMany.mock.invocationCallOrder[0]
      );
      expect(tx.paymentRequest.create).toHaveBeenCalledWith({
        data: {
          projectId: "project-1",
          settlementId: null,
          sourceType: "contract_advance",
          paymentSubjectType: "our_company",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          code: "FK-YF-2026-001",
          status: "approval_pending",
          requestedAmountCents: 100_000n,
          approvedAmountCents: null,
          paidAmountCents: 0n
        }
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it("rejects non-positive contract advance payment amount with a Chinese business reason", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "effective",
          amountCents: BigInt(1_000_000),
          effectiveAt: new Date("2026-06-01T00:00:00.000Z")
        })
      },
      contractTakeover: { findUnique: jest.fn().mockResolvedValue(null) },
      contract: { findUnique: jest.fn().mockResolvedValue({ source: "system", projectId: "project-1" }) },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({ id: "terms-version-1", status: "effective" })
      },
      paymentTermsStage: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn()
      },
      $queryRaw: jest.fn().mockResolvedValue([{ id: "contract-1" }])
    };
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.create({
        sourceType: "contract_advance",
        contractVersionId: "contract-version-1",
        code: "FK-YF-2026-000",
        requestedAmountCents: 0n
      } as never)
    ).rejects.toThrow("付款申请金额必须为大于 0 的整数分");
    expect(tx.paymentRequest.create).not.toHaveBeenCalled();
  });

  it("rejects contract advance payment for historical contracts without takeover row", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "effective",
          amountCents: BigInt(1_000_000),
          effectiveAt: new Date("2026-06-01T00:00:00.000Z")
        })
      },
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          source: "historical_takeover"
        })
      },
      paymentRequest: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(
      new PaymentAmountService(),
      prisma as never,
      audit as never
    );

    await expect(
      paymentService.create(
        {
          sourceType: "contract_advance",
          contractVersionId: "contract-version-1",
          code: "FK-YF-HIS-001",
          requestedAmountCents: "10000"
        } as never,
        "applicant-1"
      )
    ).rejects.toThrow("历史合同接管尚未主管确认，不能发起付款申请");

    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "applicant-1",
      action: "payment.contract_takeover.blocked",
      businessType: "contract",
      businessId: "contract-1",
      metadata: {
        contractId: "contract-1",
        contractVersionId: "contract-version-1",
        sourceType: "contract_advance",
        reason: "takeover_missing",
        takeoverStatus: null
      }
    });
    expect(tx.paymentRequest.create).not.toHaveBeenCalled();
  });

  it("creates a contract due payment request for a confirmed direct-payment contract without selecting a settlement", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-07-20T00:00:00.000Z"));

    try {
      const cashPool = projectCashPoolTables({ receiptAmountCents: 200_000n });
      const tx = {
        ...cashPool.tables,
        settlement: {
          findUnique: jest.fn(),
          findMany: jest.fn().mockResolvedValue([
            {
              id: "settlement-1",
              status: "effective",
              amountCents: 100_000n,
              paidAmountCents: 0n,
              contractVersionId: "contract-version-1",
              isFinal: false,
              paymentTermsVersionId: "terms-version-1"
            }
          ])
        },
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-version-1",
            contractId: "contract-1",
            status: "effective",
            amountCents: BigInt(1_000_000),
            effectiveAt: new Date("2026-06-01T00:00:00.000Z"),
            settlementMode: "direct_payment",
            settlementModeConfirmedAt: new Date("2026-07-01T00:00:00.000Z")
          }),
          findMany: jest.fn().mockResolvedValue([
            {
              id: "contract-version-1",
              amountCents: BigInt(1_000_000)
            }
          ])
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-1",
            projectId: "project-1",
            contractTypeKey: "material_purchase"
          })
        },
        paymentTermsVersion: {
          findFirst: jest.fn().mockResolvedValue({
            id: "terms-version-1",
            contractId: "contract-1",
            contractVersionId: "contract-version-1",
            status: "effective"
          })
        },
        paymentTermsStage: {
          findUnique: jest.fn().mockResolvedValue({
            id: "stage-contract-due",
            paymentTermsVersionId: "terms-version-1",
            stageType: "progress",
            basis: "contract_amount",
            ratioBps: null,
            fixedAmountCents: 100_000n,
            triggerAnchor: "contract_effective",
            dueDays: 0
          }),
          findMany: jest.fn().mockResolvedValue([
            {
              paymentTermsVersionId: "terms-version-1",
              stageType: "progress",
              basis: "current_settlement",
              ratioBps: 8000,
              fixedAmountCents: null,
              triggerAnchor: "settlement_effective",
              dueDays: 0,
              advanceDeductionMode: "none",
              advanceDeductionRatioBps: null,
              advanceDeductionStartRatioBps: null
            }
          ])
        },
        settlementArchiveFile: {
          findMany: jest.fn().mockResolvedValue([
            {
              settlementId: "settlement-1",
              confirmedAt: new Date("2026-06-01T00:00:00.000Z")
            }
          ])
        },
        projectProxyPayment: {
          findMany: jest.fn().mockResolvedValue([])
        },
        paymentRequest: {
          findMany: jest.fn((args: { where?: { contractId?: string; projectId?: string; sourceType?: unknown } }) => {
            if (args.where?.contractId === "contract-1") {
              return Promise.resolve([]);
            }

            if (args.where?.projectId === "project-1") {
              return Promise.resolve(cashPool.projectPayments);
            }

            return Promise.resolve([]);
          }),
          create: jest.fn().mockResolvedValue({
            id: "payment-contract-due-1",
            code: "FK-HT-2026-001"
          })
        }
      };
      const prisma = {
        $transaction: jest.fn(async (callback) => callback(tx))
      };
      const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

      const created = await paymentService.create({
        sourceType: "contract_due",
        contractVersionId: "contract-version-1",
        paymentTermsStageId: "stage-contract-due",
        code: "FK-HT-2026-001",
        requestedAmountCents: "80000"
      } as never);

      expect(created.code).toBe("FK-HT-2026-001");
      expect(tx.settlement.findUnique).not.toHaveBeenCalled();
      expect(tx.paymentRequest.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            contractId: "contract-1"
          })
        })
      );
      expect(tx.paymentRequest.create).toHaveBeenCalledWith({
        data: {
          projectId: "project-1",
          settlementId: null,
          sourceType: "contract_due",
          paymentSubjectType: "our_company",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          paymentTermsStageId: "stage-contract-due",
          code: "FK-HT-2026-001",
          status: "approval_pending",
          requestedAmountCents: 80_000n,
          approvedAmountCents: null,
          paidAmountCents: 0n
        }
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it("rejects non-positive contract due payment amount with a Chinese business reason", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "effective"
        })
      },
      contractTakeover: { findUnique: jest.fn().mockResolvedValue(null) },
      contract: { findUnique: jest.fn().mockResolvedValue({ source: "system", projectId: "project-1" }) },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({ id: "terms-version-1", status: "effective" })
      },
      paymentRequest: { create: jest.fn() }
    };
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.create({
        sourceType: "contract_due",
        contractVersionId: "contract-version-1",
        code: "FK-HT-2026-000",
        requestedAmountCents: 0n
      } as never)
    ).rejects.toThrow("付款申请金额必须为大于 0 的整数分");
    expect(tx.paymentRequest.create).not.toHaveBeenCalled();
  });

  it.each([
    "material_purchase",
    "equipment_rental",
    "labor_subcontract",
    "professional_subcontract",
    null,
    "unknown_contract_type"
  ])("rejects contract due payment without settlement for %s", async (contractTypeKey) => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "effective",
          amountCents: 100_000n,
          effectiveAt: new Date("2026-06-01T00:00:00.000Z")
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          contractTypeKey
        })
      },
      paymentTermsVersion: { findFirst: jest.fn() },
      paymentTermsStage: { findUnique: jest.fn() },
      paymentRequest: { create: jest.fn() }
    };
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.create({
        sourceType: "contract_due",
        contractVersionId: "contract-version-1",
        paymentTermsStageId: "stage-1",
        code: "FK-HT-2026-NON-GENERIC",
        requestedAmountCents: "10000"
      } as never)
    ).rejects.toThrow("该合同类型应从生效结算发起付款");

    expect(tx.paymentTermsVersion.findFirst).not.toHaveBeenCalled();
    expect(tx.paymentTermsStage.findUnique).not.toHaveBeenCalled();
    expect(tx.paymentRequest.create).not.toHaveBeenCalled();
  });

  it("rejects a generic contract payment without a frozen stage", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "effective",
          amountCents: 100_000n,
          effectiveAt: new Date("2026-06-01T00:00:00.000Z")
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          contractTypeKey: "generic_contract"
        })
      },
      paymentRequest: { create: jest.fn() }
    };
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.create({
        sourceType: "contract_due",
        contractVersionId: "contract-version-1",
        code: "FK-HT-2026-NO-STAGE",
        requestedAmountCents: "10000"
      } as never)
    ).rejects.toThrow("请选择合同已冻结的付款阶段");
    expect(tx.paymentRequest.create).not.toHaveBeenCalled();
  });

  it("submits a text-only service payment on its actual agreement without creating a stage or settlement", async () => {
    const version = {
      id: "v2", contractId: "contract", status: "effective", numericProtocolVersion: 2,
      amountCents: 0n, amountLimitType: "unlimited", amountYuan: null, effectiveAt: new Date("2026-06-01"),
      settlementMode: "direct_payment", settlementModeConfirmedAt: new Date("2026-06-01"),
      settlementModeConfirmedByUserId: "director", signingSubjectType: "our_company"
    };
    const tx = {
      contractVersion: { findUnique: jest.fn().mockResolvedValue(version) },
      contract: { findUnique: jest.fn().mockResolvedValue({ projectId: "project", contractTypeKey: "other" }) },
      contractTakeover: { findUnique: jest.fn().mockResolvedValue(null), findFirst: jest.fn().mockResolvedValue(null) },
      paymentTermsVersion: { findFirst: jest.fn().mockResolvedValue({ id: "terms", originalText: "按实际服务付款" }) },
      paymentTermsStage: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentRequest: {
        create: jest.fn(({ data }) => ({ id: "payment", ...data })),
        findMany: jest.fn().mockResolvedValue([{ status: "paid", requestedAmountCents: 24_000n,
          approvedAmountCents: 24_000n, paidAmountCents: 24_000n }])
      },
      projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn((query: TemplateStringsArray) => Array.isArray(query) && query.join("").includes("jg_read_text_payment_agreement_v1")
        ? [{ agreementText: "按实际服务付款" }]
        : Array.isArray(query) && query.join("").includes("jg_read_effective_contract_change_amount_v1")
          ? [{ effectiveAmountYuan: new Prisma.Decimal("600.0040") }] : [{ id: "contract" }])
    };
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const service = new PaymentRequestService(new PaymentAmountService(), prisma as never);
    const input = { sourceType: "contract_due" as const, contractVersionId: "v2", paymentTermsVersionId: "terms",
      expectedAgreementFingerprint: "6aedb478397e188fe34bec6efde3e4e40e3922e4e3f369883fe4559ff327121a",
      code: "FK-TEXT-1", requestedAmountCents: "55000", paymentMatter: "巡检服务",
      amountCalculationExplanation: "服务工单共计550元" };
    await expect(service.create(input)).resolves.toMatchObject({
      sourceType: "contract_due", requestedAmountCents: "55000", paymentTermsVersionId: "terms", settlementId: null
    });
    expect(tx.paymentRequest.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      paymentTermsStageId: null, contractDueBasis: "text_agreement_v1"
    }) });
    await expect(service.create({ ...input, paymentTermsVersionId: "stale" })).rejects.toMatchObject({ status: 409 });
    await expect(service.create({ ...input, expectedAgreementFingerprint: "0".repeat(64) })).rejects.toMatchObject({ status: 409 });
    tx.contractVersion.findUnique.mockResolvedValue({ ...version, amountLimitType: "capped", amountYuan: new Prisma.Decimal("1000") });
    await expect(service.create(input)).rejects.toThrow("当前最多可申请 360.00 元");
    await expect(service.create({ ...input, requestedAmountCents: "36000" })).resolves.toMatchObject({ requestedAmountCents: "36000" });
    tx.paymentTermsStage.findFirst.mockResolvedValue({ id: "actual-stage" });
    await expect(service.create(input)).rejects.toThrow("请选择合同已冻结的付款阶段");
  });

  it("enforces approved ContractSignedChange effective cap on non-other direct-pay generic contracts while ignoring unverified changes and preserving unlimited contracts", async () => {
    const buildHarness = ({
      amountLimitType = "capped",
      amountCents = 100_000n,
      amountYuan = new Prisma.Decimal("1000.0000"),
      effectiveAmountRow
    }: {
      amountLimitType?: string;
      amountCents?: bigint;
      amountYuan?: Prisma.Decimal | null;
      effectiveAmountRow?: { effectiveAmountYuan: Prisma.Decimal | null } | null;
    }) => {
      const version = {
        id: "v-generic-1",
        contractId: "c-generic-1",
        status: "effective",
        numericProtocolVersion: 2,
        amountCents,
        amountYuan,
        amountLimitType,
        effectiveAt: new Date("2026-06-01T00:00:00.000Z"),
        settlementMode: "direct_payment",
        settlementModeConfirmedAt: new Date("2026-06-01T00:00:00.000Z"),
        settlementModeConfirmedByUserId: "director-1",
        signingSubjectType: "our_company"
      };
      const tx = {
        contractVersion: { findUnique: jest.fn().mockResolvedValue(version) },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            projectId: "project-1",
            contractTypeKey: "generic_contract",
            voidedAt: null
          })
        },
        contractTakeover: {
          findUnique: jest.fn().mockResolvedValue(null),
          findFirst: jest.fn().mockResolvedValue(null)
        },
        paymentTermsVersion: {
          findFirst: jest.fn().mockResolvedValue({
            id: "terms-generic-1",
            contractVersionId: "v-generic-1",
            status: "effective",
            originalText: "按阶段付款"
          })
        },
        paymentTermsStage: {
          findUnique: jest.fn().mockResolvedValue({
            id: "stage-generic-1",
            paymentTermsVersionId: "terms-generic-1",
            stageType: "progress",
            basis: "contract_amount",
            ratioBps: 10000,
            fixedAmountCents: null,
            triggerAnchor: "contract_effective",
            dueDays: 0,
            allowsEarlyPayment: true,
            allowsInstallments: true
          })
        },
        paymentRequest: {
          findMany: jest.fn().mockResolvedValue([]),
          create: jest.fn(({ data }) => ({ id: "pay-generic-1", ...data }))
        },
        projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
        $queryRaw: jest.fn(async (query: TemplateStringsArray) => {
          if (
            Array.isArray(query) &&
            query.join("").includes("jg_read_effective_contract_change_amount_v1")
          ) {
            return effectiveAmountRow ? [effectiveAmountRow] : [];
          }
          return [{ id: "c-generic-1" }];
        })
      };
      const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
      return {
        tx,
        service: new PaymentRequestService(new PaymentAmountService(), prisma as never)
      };
    };

    const baseInput = {
      sourceType: "contract_due" as const,
      contractVersionId: "v-generic-1",
      paymentTermsVersionId: "terms-generic-1",
      paymentTermsStageId: "stage-generic-1",
      code: "FK-GEN-SIGNED-CHANGE"
    };

    // Positive approved signed change: 1,000 -> 1,500 yuan allows 1,500 and blocks 1,500.01
    const increased = buildHarness({
      effectiveAmountRow: { effectiveAmountYuan: new Prisma.Decimal("1500.0000") }
    });
    await expect(
      increased.service.create({ ...baseInput, requestedAmountCents: "150000" })
    ).resolves.toMatchObject({ requestedAmountCents: "150000" });
    await expect(
      increased.service.create({ ...baseInput, requestedAmountCents: "150001" })
    ).rejects.toThrow("当前最多可申请 1,500.00 元");

    // Negative approved signed change: 1,000 -> 600 yuan blocks 700 and allows 600
    const decreased = buildHarness({
      effectiveAmountRow: { effectiveAmountYuan: new Prisma.Decimal("600.0000") }
    });
    await expect(
      decreased.service.create({ ...baseInput, requestedAmountCents: "70000" })
    ).rejects.toThrow("当前最多可申请 600.00 元");
    await expect(
      decreased.service.create({ ...baseInput, requestedAmountCents: "60000" })
    ).resolves.toMatchObject({ requestedAmountCents: "60000" });

    // Unverified/pending/rejected signed changes (reader returns empty): cap stays at 1,000 yuan
    const unverified = buildHarness({ effectiveAmountRow: null });
    await expect(
      unverified.service.create({ ...baseInput, requestedAmountCents: "100001" })
    ).rejects.toThrow("当前最多可申请 1,000.00 元");
    await expect(
      unverified.service.create({ ...baseInput, requestedAmountCents: "100000" })
    ).resolves.toMatchObject({ requestedAmountCents: "100000" });

    // Unlimited direct-pay contract preserves unlimited behavior (no cap enforced)
    const unlimited = buildHarness({
      amountLimitType: "unlimited",
      amountCents: 0n,
      amountYuan: null,
      effectiveAmountRow: null
    });
    await expect(
      unlimited.service.create({
        ...baseInput,
        requestedAmountCents: "99999900",
        paymentMatter: "按实计价服务费",
        amountCalculationExplanation: "按月度工单据实核算"
      })
    ).resolves.toMatchObject({ requestedAmountCents: "99999900" });

    // 42883 (undefined_function in db-push schema) degrades cleanly to contractSignedChange.findMany
    const missingFn = buildHarness({ effectiveAmountRow: null });
    (missingFn.tx as Record<string, unknown>).contractSignedChange = {
      findMany: jest.fn().mockResolvedValue([{ effectiveAmountYuan: new Prisma.Decimal("1250.0000") }])
    };
    missingFn.tx.$queryRaw.mockImplementation((query: TemplateStringsArray) => {
      if (Array.isArray(query) && query.join("").includes("jg_read_effective_contract_change_amount_v1")) {
        return Promise.reject(
          new Prisma.PrismaClientKnownRequestError("function does not exist", {
            code: "P2010",
            clientVersion: "5.22.0",
            meta: { code: "42883" }
          })
        );
      }
      return Promise.resolve([{ id: "c-generic-1" }]);
    });
    await expect(
      missingFn.service.create({ ...baseInput, requestedAmountCents: "125000" })
    ).resolves.toMatchObject({ requestedAmountCents: "125000" });
    await expect(
      missingFn.service.create({ ...baseInput, requestedAmountCents: "125001" })
    ).rejects.toThrow("当前最多可申请 1,250.00 元");

    // 42501 (permission denied) MUST fail closed and never swallow the error
    const denied = buildHarness({ effectiveAmountRow: null });
    denied.tx.$queryRaw.mockImplementation((query: TemplateStringsArray) => {
      if (Array.isArray(query) && query.join("").includes("jg_read_effective_contract_change_amount_v1")) {
        return Promise.reject(
          new Prisma.PrismaClientKnownRequestError("permission denied", {
            code: "P2010",
            clientVersion: "5.22.0",
            meta: { code: "42501" }
          })
        );
      }
      return Promise.resolve([{ id: "c-generic-1" }]);
    });
    await expect(
      denied.service.create({ ...baseInput, requestedAmountCents: "50000" })
    ).rejects.toThrow("permission denied");
  });

  it("requires payment matter and calculation explanation for an unlimited direct-payment contract", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-unlimited",
          contractId: "contract-unlimited",
          status: "effective",
          amountCents: 0n,
          pricingNature: "framework",
          amountLimitType: "unlimited",
          effectiveAt: new Date("2026-06-01T00:00:00.000Z"),
          settlementMode: "direct_payment",
          settlementModeConfirmedAt: new Date("2026-06-02T00:00:00.000Z")
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-unlimited",
          projectId: "project-1",
          contractTypeKey: "generic_contract",
          source: "system"
        })
      },
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(null)
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "terms-unlimited",
          contractVersionId: "contract-version-unlimited",
          status: "effective"
        })
      },
      paymentTermsStage: {
        findUnique: jest.fn().mockResolvedValue({
          id: "stage-unlimited",
          paymentTermsVersionId: "terms-unlimited",
          stageType: "progress",
          basis: "contract_amount",
          ratioBps: null,
          fixedAmountCents: 10_000n,
          triggerAnchor: "contract_effective",
          dueDays: 0,
          allowsEarlyPayment: true,
          allowsInstallments: true
        })
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn()
      },
      projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([{ id: "contract-unlimited" }])
    };
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const service = new PaymentRequestService(
      new PaymentAmountService(),
      prisma as never
    );

    await expect(
      service.create({
        sourceType: "contract_due",
        contractVersionId: "contract-version-unlimited",
        paymentTermsStageId: "stage-unlimited",
        code: "FK-WGDZJ-RED-1",
        requestedAmountCents: "50000"
      } as never)
    ).rejects.toThrow("无固定总价合同必须填写本次付款事项和金额计算说明");
    expect(tx.paymentRequest.create).not.toHaveBeenCalled();
  });

  it("allows repeated unlimited direct payments without treating estimates or prior occupancy as a legal cap", async () => {
    const create = jest.fn().mockResolvedValue({
      id: "payment-unlimited-2",
      code: "FK-WGDZJ-2"
    });
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-unlimited",
          contractId: "contract-unlimited",
          status: "effective",
          amountCents: 0n,
          estimatedAmountCents: 30_000n,
          pricingNature: "framework",
          amountLimitType: "unlimited",
          effectiveAt: new Date("2026-06-01T00:00:00.000Z"),
          settlementMode: "direct_payment",
          settlementModeConfirmedAt: new Date("2026-06-02T00:00:00.000Z")
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-unlimited",
          projectId: "project-1",
          contractTypeKey: "generic_contract",
          source: "system"
        })
      },
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue(null),
        findFirst: jest.fn().mockResolvedValue(null)
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "terms-unlimited",
          contractVersionId: "contract-version-unlimited",
          status: "effective"
        })
      },
      paymentTermsStage: {
        findUnique: jest.fn().mockResolvedValue({
          id: "stage-unlimited",
          paymentTermsVersionId: "terms-unlimited",
          stageType: "progress",
          basis: "contract_amount",
          ratioBps: null,
          fixedAmountCents: 10_000n,
          triggerAnchor: "contract_effective",
          dueDays: 0,
          allowsEarlyPayment: true,
          allowsInstallments: false
        })
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            paymentTermsStageId: "stage-unlimited",
            status: "paid",
            requestedAmountCents: 900_000n,
            approvedAmountCents: 900_000n,
            paidAmountCents: 900_000n
          }
        ]),
        create
      },
      projectProxyPayment: {
        findMany: jest.fn().mockResolvedValue([{ amountCents: 500_000n }])
      },
      $queryRaw: jest.fn().mockResolvedValue([{ id: "contract-unlimited" }])
    };
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const service = new PaymentRequestService(
      new PaymentAmountService(),
      prisma as never
    );

    await expect(
      service.create({
        sourceType: "contract_due",
        contractVersionId: "contract-version-unlimited",
        paymentTermsStageId: "stage-unlimited",
        code: "FK-WGDZJ-2",
        requestedAmountCents: "50000",
        paymentMatter: "六月驻场服务费",
        amountCalculationExplanation: "5 人 × 10 天 × 100 元/人天"
      } as never)
    ).resolves.toMatchObject({ code: "FK-WGDZJ-2" });

    expect(create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        requestedAmountCents: 50_000n,
        paymentMatter: "六月驻场服务费",
        amountCalculationExplanation: "5 人 × 10 天 × 100 元/人天"
      })
    });
  });

  it("caps a generic stage by every existing contract payment across contract versions", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "contract-1" }]),
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            paymentTermsStageId: null,
            status: "paid",
            requestedAmountCents: 20_000n,
            approvedAmountCents: 20_000n,
            paidAmountCents: 20_000n
          },
          {
            paymentTermsStageId: null,
            status: "approval_pending",
            requestedAmountCents: 30_000n,
            approvedAmountCents: null,
            paidAmountCents: 0n
          }
        ])
      }
    };
    await expect(assertDirectPaymentApplicationCapacity(
      tx as unknown as Prisma.TransactionClient,
      {
        amountLimitType: "capped",
        id: "contract-version-1",
        contractId: "contract-1",
        amountCents: 100_000n,
        effectiveAt: new Date("2026-06-01T00:00:00.000Z")
      },
      {
        id: "stage-1",
        paymentTermsVersionId: "terms-1",
        stageType: "progress",
        basis: "contract_amount",
        ratioBps: null,
        fixedAmountCents: 100_000n,
        triggerAnchor: "contract_effective",
        dueDays: 0,
        allowsEarlyPayment: false,
        allowsInstallments: true
      },
      90_000n,
      null
    )).rejects.toThrow("合同付款阶段当前可申请金额不足，当前最多可申请 500.00 元");
    expect(tx.paymentRequest.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          contractId: "contract-1"
        })
      })
    );
    expect(tx.paymentRequest.findMany.mock.calls[0]?.[0]?.where).not.toHaveProperty(
      "contractVersionId"
    );
    expect(tx.paymentRequest.findMany.mock.calls[0]?.[0]?.where).not.toHaveProperty(
      "sourceType"
    );
    expect(tx.paymentRequest.findMany.mock.calls[0]?.[0]?.where).not.toHaveProperty(
      "settlementId"
    );
  });

  it.each([null, "unknown_contract_type"])(
    "rejects contract advance payment when contract type is %s",
    async (contractTypeKey) => {
      const tx = {
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-version-1",
            contractId: "contract-1",
            status: "effective",
            amountCents: 100_000n,
            effectiveAt: new Date("2026-06-01T00:00:00.000Z")
          })
        },
        contractTakeover: { findUnique: jest.fn().mockResolvedValue(null) },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-1",
            projectId: "project-1",
            contractTypeKey
          })
        },
        paymentTermsVersion: { findFirst: jest.fn() },
        paymentRequest: { create: jest.fn() }
      };
      const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
      const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

      await expect(paymentService.create({
        sourceType: "contract_advance",
        contractVersionId: "contract-version-1",
        code: "FK-YF-2026-UNKNOWN-TYPE",
        requestedAmountCents: "10000"
      } as never)).rejects.toThrow("请先明确合同类型，再发起预付款申请");
      expect(tx.paymentTermsVersion.findFirst).not.toHaveBeenCalled();
      expect(tx.paymentRequest.create).not.toHaveBeenCalled();
    }
  );

  it.each([
    { ratioBps: 0, fixedAmountCents: null },
    { ratioBps: null, fixedAmountCents: 0n },
    { ratioBps: 5000, fixedAmountCents: 50_000n }
  ])("rejects an ambiguous or non-positive frozen generic stage %#", (stageAmount) => {
    expect(() => assertGenericContractPaymentStage({
      paymentTermsVersionId: "terms-1",
      stageType: "progress",
      basis: "contract_amount",
      triggerAnchor: "contract_effective",
      dueDays: 0,
      ...stageAmount
    }, "terms-1")).toThrow("请选择合同已冻结的付款阶段");
  });

  it("returns a stable business error when the selected frozen stage no longer exists", () => {
    expect(() => assertGenericContractPaymentStage(null, "terms-1"))
      .toThrow("请选择合同已冻结的付款阶段");
  });

  it("caps a changed contract by contract due payments from the previous version", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "contract-1" }]),
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            paymentTermsStageId: "stage-v1",
            status: "paid",
            requestedAmountCents: 80_000n,
            approvedAmountCents: 80_000n,
            paidAmountCents: 80_000n
          }
        ])
      }
    };
    await expect(assertDirectPaymentApplicationCapacity(
      tx as unknown as Prisma.TransactionClient,
      {
        amountLimitType: "capped",
        id: "contract-version-v2",
        contractId: "contract-1",
        amountCents: 120_000n,
        effectiveAt: new Date("2026-07-01T00:00:00.000Z")
      },
      {
        id: "stage-v2",
        paymentTermsVersionId: "terms-v2",
        stageType: "progress",
        basis: "contract_amount",
        ratioBps: null,
        fixedAmountCents: 120_000n,
        triggerAnchor: "contract_effective",
        dueDays: 0,
        allowsEarlyPayment: false,
        allowsInstallments: true
      },
      50_000n,
      null
    )).rejects.toThrow("合同付款阶段当前可申请金额不足，当前最多可申请 400.00 元");
  });

  it("allows an early generic stage only when the frozen stage permits early payment", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "contract-1" }]),
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) }
    };
    await expect(assertDirectPaymentApplicationCapacity(
      tx as unknown as Prisma.TransactionClient,
      {
        amountLimitType: "capped",
        id: "contract-version-1",
        contractId: "contract-1",
        amountCents: 100_000n,
        effectiveAt: new Date("2099-01-01T00:00:00.000Z")
      },
      {
        id: "stage-1",
        paymentTermsVersionId: "terms-1",
        stageType: "progress",
        basis: "contract_amount",
        ratioBps: null,
        fixedAmountCents: 100_000n,
        triggerAnchor: "contract_effective",
        dueDays: 30,
        allowsEarlyPayment: true,
        allowsInstallments: true
      },
      100_000n,
      null
    )).resolves.toBeUndefined();
  });

  it("requires the full remaining amount when a frozen stage disallows installments", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "contract-1" }]),
      paymentRequest: { findMany: jest.fn().mockResolvedValue([]) }
    };
    await expect(assertDirectPaymentApplicationCapacity(
      tx as unknown as Prisma.TransactionClient,
      {
        amountLimitType: "capped",
        id: "contract-version-1",
        contractId: "contract-1",
        amountCents: 100_000n,
        effectiveAt: new Date("2026-06-01T00:00:00.000Z")
      },
      {
        id: "stage-1",
        paymentTermsVersionId: "terms-1",
        stageType: "progress",
        basis: "contract_amount",
        ratioBps: null,
        fixedAmountCents: 100_000n,
        triggerAnchor: "contract_effective",
        dueDays: 0,
        allowsEarlyPayment: false,
        allowsInstallments: false
      },
      50_000n,
      null
    )).rejects.toThrow(
      "该付款阶段不允许分次申请，本次申请金额必须等于当前可申请金额 1,000.00 元"
    );
  });

  it("rejects contract due payment when historical balance is not confirmed", async () => {
    const cashPool = projectCashPoolTables({ receiptAmountCents: 200_000n });
    const tx = {
      ...cashPool.tables,
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-1",
            status: "effective",
            amountCents: 100_000n,
            paidAmountCents: 0n,
            contractVersionId: "contract-version-1",
            isFinal: false,
            paymentTermsVersionId: "terms-version-1"
          }
        ])
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "effective",
          amountCents: BigInt(1_000_000),
          effectiveAt: new Date("2026-06-01T00:00:00.000Z")
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-version-1",
            amountCents: BigInt(1_000_000)
          }
        ])
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          contractTypeKey: "generic_contract"
        })
      },
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue({
          id: "takeover-1",
          contractVersionId: "contract-version-1",
          takeoverStatus: "confirmed",
          historicalBalanceConfirmedAt: null
        })
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "terms-version-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          status: "effective"
        })
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([
          {
            paymentTermsVersionId: "terms-version-1",
            stageType: "progress",
            basis: "current_settlement",
            ratioBps: 8000,
            fixedAmountCents: null,
            triggerAnchor: "settlement_effective",
            dueDays: 0,
            advanceDeductionMode: "none",
            advanceDeductionRatioBps: null,
            advanceDeductionStartRatioBps: null
          }
        ])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([
          {
            settlementId: "settlement-1",
            confirmedAt: new Date("2026-06-01T00:00:00.000Z")
          }
        ])
      },
      projectProxyPayment: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentRequest: {
        findMany: jest.fn((args: { where?: { contractId?: string; projectId?: string } }) => {
          if (args.where?.contractId === "contract-1") {
            return Promise.resolve([]);
          }

          if (args.where?.projectId === "project-1") {
            return Promise.resolve(cashPool.projectPayments);
          }

          return Promise.resolve([]);
        }),
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(
      new PaymentAmountService(),
      prisma as never,
      audit as never
    );

    await expect(
      paymentService.create(
        {
          sourceType: "contract_due",
          contractVersionId: "contract-version-1",
          paymentTermsStageId: "stage-contract-due",
          code: "FK-HT-2026-HIS-002",
          requestedAmountCents: "80000"
        } as never,
        "applicant-1"
      )
    ).rejects.toThrow("历史余额尚未确认，不能发起付款申请");

    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "applicant-1",
      action: "payment.contract_takeover.blocked",
      businessType: "contract_takeover",
      businessId: "takeover-1",
      metadata: {
        contractId: "contract-1",
        contractVersionId: "contract-version-1",
        sourceType: "contract_due",
        reason: "historical_balance_not_confirmed",
        takeoverStatus: "confirmed"
      }
    });
    expect(tx.paymentRequest.create).not.toHaveBeenCalled();
  });

  it("rejects contract due payment when confirmed historical balances consume capacity", async () => {
    const cashPool = projectCashPoolTables({ receiptAmountCents: 200_000n });
    const confirmedAt = new Date("2026-07-01T00:00:00.000Z");
    const tx = {
      ...cashPool.tables,
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-1",
            status: "effective",
            amountCents: 100_000n,
            paidAmountCents: 0n,
            contractVersionId: "contract-version-1",
            isFinal: false,
            paymentTermsVersionId: "terms-version-1"
          }
        ])
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "effective",
          amountCents: BigInt(100_000),
          effectiveAt: new Date("2026-06-01T00:00:00.000Z")
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-version-1",
            amountCents: BigInt(1_000_000)
          }
        ])
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          contractTypeKey: "generic_contract"
        })
      },
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue({
          id: "takeover-1",
          contractVersionId: "contract-version-1",
          takeoverStatus: "confirmed",
          historicalBalanceConfirmedAt: confirmedAt
        }),
        findFirst: jest.fn().mockResolvedValue({
          id: "takeover-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          takeoverStatus: "confirmed",
          historicalBalanceConfirmedAt: confirmedAt,
          historicalSettledCents: BigInt(0),
          historicalApprovalPendingPaymentCents: BigInt(0),
          historicalApprovedPendingPaymentCents: BigInt(30_000),
          historicalPaidCents: BigInt(40_000),
          historicalProxyPaidCents: BigInt(10_000),
          historicalAdvancePaidCents: BigInt(0),
          historicalAdvanceDeductedCents: BigInt(0),
          otherConfirmedOccupancyCents: BigInt(0)
        })
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "terms-version-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          status: "effective"
        })
      },
      paymentTermsStage: {
        findUnique: jest.fn().mockResolvedValue({
          id: "stage-contract-due",
          paymentTermsVersionId: "terms-version-1",
          stageType: "progress",
          basis: "contract_amount",
          ratioBps: null,
          fixedAmountCents: 100_000n,
          triggerAnchor: "contract_effective",
          dueDays: 0
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            paymentTermsVersionId: "terms-version-1",
            stageType: "progress",
            basis: "current_settlement",
            ratioBps: 8000,
            fixedAmountCents: null,
            triggerAnchor: "settlement_effective",
            dueDays: 0,
            advanceDeductionMode: "none",
            advanceDeductionRatioBps: null,
            advanceDeductionStartRatioBps: null
          }
        ])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([
          {
            settlementId: "settlement-1",
            confirmedAt: new Date("2026-06-01T00:00:00.000Z")
          }
        ])
      },
      projectProxyPayment: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentRequest: {
        findMany: jest.fn((args: { where?: { contractId?: string; projectId?: string } }) => {
          if (args.where?.contractId === "contract-1") {
            return Promise.resolve([]);
          }

          if (args.where?.projectId === "project-1") {
            return Promise.resolve(cashPool.projectPayments);
          }

          return Promise.resolve([]);
        }),
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.create({
        sourceType: "contract_due",
        contractVersionId: "contract-version-1",
        paymentTermsStageId: "stage-contract-due",
        code: "FK-HT-HIS-CAP-001",
        requestedAmountCents: "30000"
      } as never)
    ).rejects.toThrow("合同付款阶段当前可申请金额不足，当前最多可申请 200.00 元");

    expect(tx.paymentRequest.create).not.toHaveBeenCalled();
  });

  it("allows contract due payment from a historical initial settlement without double counting historical paid", async () => {
    const cashPool = projectCashPoolTables({ receiptAmountCents: 200_000n });
    const confirmedAt = new Date("2026-07-01T00:00:00.000Z");
    const historicalSettlement = {
      id: "settlement-history",
      status: "effective",
      amountCents: 100_000n,
      paidAmountCents: 40_000n,
      contractVersionId: "contract-version-1",
      isFinal: false,
      paymentTermsVersionId: "terms-version-1",
      sourceType: "historical_takeover",
      sourceTakeoverId: "takeover-1"
    };
    const tx = {
      ...cashPool.tables,
      settlement: {
        findMany: jest.fn((args: { select?: Record<string, boolean> }) =>
          Promise.resolve([
            Object.fromEntries(
              Object.entries(historicalSettlement).filter(
                ([key]) => !args.select || args.select[key] === true
              )
            )
          ])
        )
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "effective",
          amountCents: BigInt(1_000_000),
          effectiveAt: new Date("2026-06-01T00:00:00.000Z")
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-version-1",
            amountCents: BigInt(1_000_000)
          }
        ])
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          contractTypeKey: "generic_contract"
        })
      },
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue({
          id: "takeover-1",
          contractVersionId: "contract-version-1",
          takeoverStatus: "confirmed",
          historicalBalanceConfirmedAt: confirmedAt
        }),
        findFirst: jest.fn().mockResolvedValue({
          id: "takeover-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          takeoverStatus: "confirmed",
          historicalBalanceConfirmedAt: confirmedAt,
          historicalSettledCents: BigInt(100_000),
          historicalApprovalPendingPaymentCents: BigInt(0),
          historicalApprovedPendingPaymentCents: BigInt(0),
          historicalPaidCents: BigInt(40_000),
          historicalProxyPaidCents: BigInt(0),
          historicalAdvancePaidCents: BigInt(0),
          historicalAdvanceDeductedCents: BigInt(0),
          otherConfirmedOccupancyCents: BigInt(0)
        })
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "terms-version-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          status: "effective"
        })
      },
      paymentTermsStage: {
        findUnique: jest.fn().mockResolvedValue({
          id: "stage-contract-due",
          paymentTermsVersionId: "terms-version-1",
          stageType: "progress",
          basis: "contract_amount",
          ratioBps: null,
          fixedAmountCents: 100_000n,
          triggerAnchor: "contract_effective",
          dueDays: 0
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            paymentTermsVersionId: "terms-version-1",
            stageType: "progress",
            basis: "current_settlement",
            ratioBps: 10000,
            fixedAmountCents: null,
            triggerAnchor: "settlement_effective",
            dueDays: 0,
            advanceDeductionMode: "none",
            advanceDeductionRatioBps: null,
            advanceDeductionStartRatioBps: null
          }
        ])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectProxyPayment: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentRequest: {
        findMany: jest.fn((args: { where?: { contractId?: string; projectId?: string } }) => {
          if (args.where?.contractId === "contract-1") {
            return Promise.resolve([]);
          }

          if (args.where?.projectId === "project-1") {
            return Promise.resolve(cashPool.projectPayments);
          }

          return Promise.resolve([]);
        }),
        create: jest.fn().mockResolvedValue({
          id: "payment-due-history",
          code: "FK-HT-HIS-CAP-002"
        })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await paymentService.create({
      sourceType: "contract_due",
      contractVersionId: "contract-version-1",
      paymentTermsStageId: "stage-contract-due",
      code: "FK-HT-HIS-CAP-002",
      requestedAmountCents: "60000"
    } as never);

    expect(tx.paymentRequest.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        settlementId: null,
        sourceType: "contract_due",
        requestedAmountCents: 60_000n
      })
    });
  });

  it("rejects contract due payment requests that still carry a settlement id", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.create({
        sourceType: "contract_due",
        settlementId: "settlement-in-other-project",
        contractVersionId: "contract-version-1",
        code: "FK-HT-2026-002",
        requestedAmountCents: "80000"
      } as never)
    ).rejects.toThrow("按合同应付款发起付款时不能选择结算，请从合同付款入口办理");
    expect(tx.contractVersion.findUnique).not.toHaveBeenCalled();
  });

  it.each([
    ["contract_due", "FK-HT-2026-MISS"],
    ["contract_advance", "FK-YF-2026-MISS"]
  ])("rejects %s payment request without selecting contract", async (sourceType, code) => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.create({
        sourceType,
        code,
        requestedAmountCents: "80000"
      } as never)
    ).rejects.toThrow("请选择已归档生效的合同后再发起付款申请");
    expect(tx.contractVersion.findUnique).not.toHaveBeenCalled();
  });

  it.each([
    ["contract_due", "FK-HT-2026-NOTFOUND"],
    ["contract_advance", "FK-YF-2026-NOTFOUND"]
  ])("rejects %s payment request when contract version cannot be found", async (sourceType, code) => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      paymentRequest: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.create({
        sourceType,
        contractVersionId: "contract-version-missing",
        code,
        requestedAmountCents: "80000"
      } as never)
    ).rejects.toThrow("未找到合同版本，请刷新合同台账后重试");
    expect(tx.paymentRequest.create).not.toHaveBeenCalled();
  });

  it.each([
    ["contract_due", "FK-HT-2026-DRAFT"],
    ["contract_advance", "FK-YF-2026-DRAFT"]
  ])("rejects %s payment request from a non-effective contract", async (sourceType, code) => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "draft",
          amountCents: BigInt(1_000_000),
          effectiveAt: new Date("2026-06-01T00:00:00.000Z")
        })
      },
      paymentRequest: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.create({
        sourceType,
        contractVersionId: "contract-version-1",
        code,
        requestedAmountCents: "80000"
      } as never)
    ).rejects.toThrow("当前合同尚未归档生效，不能发起付款申请");
    expect(tx.paymentRequest.create).not.toHaveBeenCalled();
  });

  it("rejects contract advance payment when contract effective date is missing", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "effective",
          amountCents: BigInt(1_000_000),
          effectiveAt: null
        })
      },
      paymentRequest: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.create({
        sourceType: "contract_advance",
        contractVersionId: "contract-version-1",
        code: "FK-YF-2026-NO-DATE",
        requestedAmountCents: "80000"
      } as never)
    ).rejects.toThrow("合同生效日期缺失，不能发起预付款申请");
    expect(tx.paymentRequest.create).not.toHaveBeenCalled();
  });

  it("rejects contract due payment when contract cannot be found", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "effective"
        })
      },
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      paymentRequest: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.create({
        sourceType: "contract_due",
        contractVersionId: "contract-version-1",
        code: "FK-HT-2026-NO-CONTRACT",
        requestedAmountCents: "80000"
      } as never)
    ).rejects.toThrow("未找到关联合同，请刷新合同台账后重试");
    expect(tx.paymentRequest.create).not.toHaveBeenCalled();
  });

  it("rejects contract advance payment when effective payment terms are missing", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "contract-1" }]),
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "effective",
          amountCents: BigInt(1_000_000),
          effectiveAt: new Date("2026-06-01T00:00:00.000Z")
        })
      },
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          contractTypeKey: "material_purchase"
        })
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      paymentRequest: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.create({
        sourceType: "contract_advance",
        contractVersionId: "contract-version-1",
        code: "FK-YF-2026-NO-TERMS",
        requestedAmountCents: "80000"
      } as never)
    ).rejects.toThrow("未找到已生效的付款条款，请先补齐合同付款条款");
    expect(tx.paymentRequest.create).not.toHaveBeenCalled();
  });

  it("rejects a contract advance payment request before the contract-effective due date", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-06-20T00:00:00.000Z"));

    try {
      const cashPool = projectCashPoolTables({ receiptAmountCents: 200_000n });
      const tx = {
        ...cashPool.tables,
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-version-1",
            contractId: "contract-1",
            status: "effective",
            amountCents: BigInt(1_000_000),
            effectiveAt: new Date("2026-06-01T00:00:00.000Z")
          })
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-1",
            projectId: "project-1",
            contractTypeKey: "material_purchase"
          })
        },
        paymentTermsVersion: {
          findFirst: jest.fn().mockResolvedValue({
            id: "terms-version-1",
            contractId: "contract-1",
            contractVersionId: "contract-version-1",
            status: "effective"
          })
        },
        paymentTermsStage: {
          findMany: jest.fn().mockResolvedValue([
            {
              paymentTermsVersionId: "terms-version-1",
              stageType: "advance",
              basis: "contract_amount",
              ratioBps: 1000,
              fixedAmountCents: null,
              triggerAnchor: "contract_effective",
              dueDays: 30
            }
          ])
        },
        paymentRequest: {
          findMany: jest.fn((args: { where?: { contractId?: string; projectId?: string } }) => {
            if (args.where?.contractId === "contract-1") {
              return Promise.resolve([]);
            }

            if (args.where?.projectId === "project-1") {
              return Promise.resolve(cashPool.projectPayments);
            }

            return Promise.resolve([]);
          }),
          create: jest.fn()
        }
      };
      const prisma = {
        $transaction: jest.fn(async (callback) => callback(tx))
      };
      const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

      await expect(
        paymentService.create({
          sourceType: "contract_advance",
          contractVersionId: "contract-version-1",
          code: "FK-YF-2026-002",
          requestedAmountCents: "100000"
        } as never)
      ).rejects.toThrow("合同预付款当前可申请金额不足，当前最多可申请 0.00 元");
      expect(tx.paymentRequest.create).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("rejects contract advance payment when confirmed historical advance already uses capacity", async () => {
    const confirmedAt = new Date("2026-07-01T00:00:00.000Z");
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "contract-1" }]),
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "effective",
          amountCents: BigInt(1_000_000),
          effectiveAt: new Date("2026-06-01T00:00:00.000Z")
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          contractTypeKey: "material_purchase"
        })
      },
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue({
          id: "takeover-1",
          contractVersionId: "contract-version-1",
          takeoverStatus: "confirmed",
          historicalBalanceConfirmedAt: confirmedAt
        }),
        findFirst: jest.fn().mockResolvedValue({
          id: "takeover-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          takeoverStatus: "confirmed",
          historicalBalanceConfirmedAt: confirmedAt,
          historicalSettledCents: BigInt(0),
          historicalApprovalPendingPaymentCents: BigInt(0),
          historicalApprovedPendingPaymentCents: BigInt(0),
          historicalPaidCents: BigInt(0),
          historicalProxyPaidCents: BigInt(0),
          historicalAdvancePaidCents: BigInt(100_000),
          historicalAdvanceDeductedCents: BigInt(0),
          otherConfirmedOccupancyCents: BigInt(0)
        })
      },
      paymentTermsVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "terms-version-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          status: "effective"
        })
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([
          {
            paymentTermsVersionId: "terms-version-1",
            stageType: "advance",
            basis: "contract_amount",
            ratioBps: 1000,
            fixedAmountCents: null,
            triggerAnchor: "contract_effective",
            dueDays: 0
          }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.create({
        sourceType: "contract_advance",
        contractVersionId: "contract-version-1",
        code: "FK-YF-HIS-CAP-001",
        requestedAmountCents: "1"
      } as never)
    ).rejects.toThrow("合同预付款当前可申请金额不足，当前最多可申请 0.00 元");

    expect(tx.paymentRequest.create).not.toHaveBeenCalled();
  });

  it("freezes payment approval route when payment request is created by an applicant", async () => {
    const cashPool = projectCashPoolTables();
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          projectId: "project-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          status: "effective",
          payableAmountCents: 100_000n,
          paidAmountCents: 0n
        })
      },
      paymentRequest: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce(cashPool.projectPayments),
        create: jest.fn().mockResolvedValue({
          id: "payment-1",
          projectId: "project-1",
          settlementId: "settlement-1",
          sourceType: "settlement",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          code: "FK-2026-012",
          requestedAmountCents: 50_000n,
          approvedAmountCents: null,
          paidAmountCents: 0n
        })
      },
      approvalInstance: {
        create: jest.fn()
      },
      auditLog: {
        create: jest.fn()
      },
      ...cashPool.tables,
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([{ id: "contract-1" }])
        .mockResolvedValueOnce([{ id: "settlement-1" }])
        .mockResolvedValueOnce([{ id: "project-1", isActive: true, name: "签批人甲" }])
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    mockConfiguredApprovalAssignments(tx);
    await paymentService.create(
      {
        settlementId: "settlement-1",
        code: "FK-2026-012",
        requestedAmountCents: "50000"
      },
      "contract-staff-1"
    );

    expect(tx.approvalInstance.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        flowType: "payment.approve",
        businessType: "payment_request",
        businessId: "payment-1",
        status: "in_progress",
        currentNodeIndex: 0,
        frozenNodes: ordinaryPaymentSerialNodes([
          { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
          { name: "物资部主管", mode: "any", roleKeys: ["material_director"] },
          { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] },
          { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
          { name: "副总经理", mode: "any", roleKeys: ["deputy_general_manager"] },
          { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
        ]),
        applicantUserId: "contract-staff-1"
      })
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: {
        actorUserId: "contract-staff-1",
        action: "payment.request.create",
        businessType: "payment_request",
        businessId: "payment-1",
        metadata: {
          projectId: "project-1",
          settlementId: "settlement-1",
          sourceType: "settlement",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          code: "FK-2026-012",
          requestedAmountCents: "50000"
        }
      }
    });
  });

  it("rejects create payment request from a non-effective settlement", async () => {
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          status: "approval_pending",
          payableAmountCents: 100_000n,
          paidAmountCents: 0n
        })
      },
      paymentRequest: {
        findMany: jest.fn(),
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.create({
        settlementId: "settlement-1",
        code: "FK-2026-012",
        requestedAmountCents: "50000"
      })
    ).rejects.toThrow("当前结算尚未归档生效，不能发起付款申请");
    expect(tx.paymentRequest.create).not.toHaveBeenCalled();
  });

  it("rejects settlement payment request with an unsupported source type", async () => {
    const prisma = {
      $transaction: jest.fn(async (callback) => callback({}))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.create({
        sourceType: "legacy_manual",
        settlementId: "settlement-1",
        code: "FK-2026-012",
        requestedAmountCents: "50000"
      } as never)
    ).rejects.toThrow("不支持的付款申请来源，请从结算或合同付款入口发起");
  });

  it("rejects settlement payment request without selecting settlement", async () => {
    const tx = {
      settlement: {
        findUnique: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.create({
        code: "FK-2026-012",
        requestedAmountCents: "50000"
      })
    ).rejects.toThrow("请选择已归档生效的结算后再发起付款申请");
    expect(tx.settlement.findUnique).not.toHaveBeenCalled();
  });

  it("rejects settlement payment request when settlement cannot be found", async () => {
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      paymentRequest: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.create({
        settlementId: "settlement-1",
        code: "FK-2026-012",
        requestedAmountCents: "50000"
      })
    ).rejects.toThrow("未找到结算记录，请刷新结算台账后重试");
    expect(tx.paymentRequest.create).not.toHaveBeenCalled();
  });

  it("rejects create payment request above remaining settlement capacity", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "settlement-1" }]),
      contract: {
        findUnique: jest.fn().mockResolvedValue({ contractTypeKey: "material_purchase" })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ signingSubjectType: "our_company" })
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          projectId: "project-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          status: "effective",
          payableAmountCents: 100_000n,
          paidAmountCents: 20_000n
        })
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            status: "approved_pending_payment",
            requestedAmountCents: 30_000n,
            approvedAmountCents: 30_000n,
            paidAmountCents: 0n
          }
        ]),
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.create({
        settlementId: "settlement-1",
        code: "FK-2026-012",
        requestedAmountCents: "51000"
      })
    ).rejects.toThrow("付款申请金额超过当前可申请余额，当前最多可申请 500.00 元");
    expect(tx.paymentRequest.create).not.toHaveBeenCalled();
  });

  it("blocks payment request creation above contract due payment capacity", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-07-20T00:00:00.000Z"));

    try {
      const cashPool = projectCashPoolTables({ receiptAmountCents: 200_000n });
      const tx = {
        settlement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "settlement-1",
            projectId: "project-1",
            contractId: "contract-1",
            contractVersionId: "contract-version-1",
            paymentTermsVersionId: "terms-version-1",
            status: "effective",
            amountCents: 100_000n,
            payableAmountCents: 100_000n,
            paidAmountCents: 0n
          }),
          findMany: jest.fn().mockResolvedValue([
            {
              id: "settlement-1",
              amountCents: 100_000n,
              paidAmountCents: 0n,
              paymentTermsVersionId: "terms-version-1",
              status: "effective"
            },
            {
              id: "settlement-2",
              amountCents: 100_000n,
              paidAmountCents: 0n,
              paymentTermsVersionId: "terms-version-1",
              status: "effective"
            }
          ])
        },
        paymentTermsStage: {
          findMany: jest.fn().mockResolvedValue([
            {
              paymentTermsVersionId: "terms-version-1",
              basis: "current_settlement",
              ratioBps: 8000,
              fixedAmountCents: null,
              dueDays: 30
            }
          ])
        },
        settlementArchiveFile: {
          findMany: jest.fn().mockResolvedValue([
            {
              settlementId: "settlement-1",
              confirmedAt: new Date("2026-01-01T00:00:00.000Z")
            },
            {
              settlementId: "settlement-2",
              confirmedAt: new Date()
            }
          ])
        },
        projectProxyPayment: {
          findMany: jest.fn().mockResolvedValue([])
        },
        paymentRequest: {
          findMany: jest.fn((args: { where?: { settlementId?: string; contractId?: string; projectId?: string } }) => {
            if (args.where?.contractId === "contract-1") {
              return Promise.resolve([
                {
                  settlementId: "settlement-2",
                  status: "approval_pending",
                  requestedAmountCents: 30_000n,
                  approvedAmountCents: null,
                  paidAmountCents: 0n
                }
              ]);
            }

            if (args.where?.projectId === "project-1") {
              return Promise.resolve(cashPool.projectPayments);
            }

            return Promise.resolve([]);
          }),
          create: jest.fn()
        },
        ...cashPool.tables
      };
      const prisma = {
        $transaction: jest.fn(async (callback) => callback(tx))
      };
      const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

      await expect(
        paymentService.create({
          settlementId: "settlement-1",
          code: "FK-2026-014",
          requestedAmountCents: "60000"
        })
      ).rejects.toThrow("合同应付款当前可申请金额不足，当前最多可申请 500.00 元");
      expect(tx.settlement.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            contractId: "contract-1",
            status: { in: ["effective", "partially_paid", "paid"] }
          },
          select: expect.objectContaining({
            isFinal: true
          })
        })
      );
      expect(tx.paymentTermsStage.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          select: expect.objectContaining({
            stageType: true,
            triggerAnchor: true
          })
        })
      );
      expect(tx.paymentRequest.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            contractId: "contract-1",
            sourceType: { in: ["settlement", "contract_due", "signed_settlement"] }
          })
        })
      );
      expect(tx.$queryRaw).toHaveBeenCalled();
      expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        tx.settlement.findMany.mock.invocationCallOrder[0]
      );
      expect(tx.paymentRequest.create).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("deducts paid contract advances from contract due payment capacity", async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-07-20T00:00:00.000Z"));

    try {
      const cashPool = projectCashPoolTables({ receiptAmountCents: 200_000n });
      const tx = {
        settlement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "settlement-1",
            projectId: "project-1",
            contractId: "contract-1",
            contractVersionId: "contract-version-1",
            paymentTermsVersionId: "terms-version-1",
            status: "effective",
            amountCents: 100_000n,
            payableAmountCents: 100_000n,
            paidAmountCents: 0n
          }),
          findMany: jest.fn().mockResolvedValue([
            {
              id: "settlement-1",
              amountCents: 100_000n,
              paidAmountCents: 0n,
              paymentTermsVersionId: "terms-version-1",
              status: "effective",
              isFinal: false
            }
          ])
        },
        paymentTermsStage: {
          findMany: jest.fn().mockResolvedValue([
            {
              paymentTermsVersionId: "terms-version-1",
              stageType: "progress",
              basis: "current_settlement",
              ratioBps: 8000,
              fixedAmountCents: null,
              triggerAnchor: "settlement_effective",
              dueDays: 0,
              advanceDeductionMode: null,
              advanceDeductionRatioBps: null,
              advanceDeductionStartRatioBps: null
            },
            {
              paymentTermsVersionId: "terms-version-1",
              stageType: "advance",
              basis: "contract_amount",
              ratioBps: 1000,
              fixedAmountCents: null,
              triggerAnchor: "contract_effective",
              dueDays: 0,
              advanceDeductionMode: "per_settlement_ratio",
              advanceDeductionRatioBps: 2000,
              advanceDeductionStartRatioBps: null
            }
          ])
        },
        settlementArchiveFile: {
          findMany: jest.fn().mockResolvedValue([
            {
              settlementId: "settlement-1",
              confirmedAt: new Date("2026-06-01T00:00:00.000Z")
            }
          ])
        },
        projectProxyPayment: {
          findMany: jest.fn().mockResolvedValue([])
        },
        paymentRequest: {
          findMany: jest.fn((args: { where?: { settlementId?: string; contractId?: string; projectId?: string; sourceType?: string } }) => {
            if (args.where?.contractId === "contract-1" && args.where?.sourceType === "contract_advance") {
              return Promise.resolve([
                {
                  paymentTermsVersionId: "terms-version-1",
                  status: "paid",
                  requestedAmountCents: 20_000n,
                  approvedAmountCents: 20_000n,
                  paidAmountCents: 20_000n
                }
              ]);
            }

            if (args.where?.projectId === "project-1") {
              return Promise.resolve(cashPool.projectPayments);
            }

            return Promise.resolve([]);
          }),
          create: jest.fn()
        },
        ...cashPool.tables,
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce([{ id: "contract-1" }])
          .mockResolvedValueOnce([{ id: "settlement-1" }])
          .mockResolvedValueOnce([{ id: "project-1", isActive: true, name: "签批人甲" }])
      };
      const prisma = {
        $transaction: jest.fn(async (callback) => callback(tx))
      };
      const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

      await expect(
        paymentService.create({
          settlementId: "settlement-1",
          code: "FK-2026-ADV-DED",
          requestedAmountCents: "61000"
        })
      ).rejects.toThrow("合同应付款当前可申请金额不足，当前最多可申请 600.00 元");
      expect(tx.paymentRequest.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            contractId: "contract-1",
            sourceType: "contract_advance",
            paymentTermsVersionId: { in: ["terms-version-1"] },
            paidAmountCents: { gt: 0 }
          }),
          select: expect.objectContaining({
            paidAmountCents: true
          })
        })
      );
      expect(tx.paymentRequest.create).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("does not occupy project financing quota when a payment request is submitted for approval", async () => {
    const cashPool = projectCashPoolTables({
      receiptAmountCents: 20_000n,
      financingQuotas: [{ id: "financing-quota-1", amountCents: BigInt(100_000) }]
    });
    const tx = {
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          projectId: "project-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          status: "effective",
          payableAmountCents: 200_000n,
          paidAmountCents: 0n
        })
      },
      paymentRequest: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce(cashPool.projectPayments),
        create: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-013",
          projectId: "project-1",
          settlementId: "settlement-1",
          sourceType: "settlement",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          requestedAmountCents: 50_000n
        })
      },
      approvalInstance: { create: jest.fn() },
      auditLog: { create: jest.fn() },
      ...cashPool.tables
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(
      new PaymentAmountService(),
      prisma as never,
      audit as never
    );

    mockConfiguredApprovalAssignments(tx);
    await paymentService.create(
      {
        settlementId: "settlement-1",
        code: "FK-2026-013",
        requestedAmountCents: "50000"
      },
      "contract-staff-1"
    );

    expect(tx.projectFinancingQuotaUsage.createMany).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "payment.financing_quota.occupy"
      })
    );
    expect(tx.approvalInstance.create).toHaveBeenCalled();
  });

  it("counts linked project proxy payments against remaining settlement capacity", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "settlement-1" }]),
      contract: {
        findUnique: jest.fn().mockResolvedValue({ contractTypeKey: "material_purchase" })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ signingSubjectType: "our_company" })
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          projectId: "project-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-version-1",
          status: "effective",
          payableAmountCents: 100_000n,
          paidAmountCents: 20_000n
        })
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          {
            status: "approved_pending_payment",
            requestedAmountCents: 30_000n,
            approvedAmountCents: 30_000n,
            paidAmountCents: 0n
          }
        ]),
        create: jest.fn()
      },
      projectProxyPayment: {
        findMany: jest.fn().mockResolvedValue([
          { amountCents: BigInt(25_000) }
        ])
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.create({
        settlementId: "settlement-1",
        code: "FK-2026-012",
        requestedAmountCents: "26000"
      })
    ).rejects.toThrow("付款申请金额超过当前可申请余额，当前最多可申请 250.00 元");
    expect(tx.projectProxyPayment.findMany).toHaveBeenCalledWith({
      where: { settlementId: "settlement-1", voidedAt: null },
      select: { amountCents: true }
    });
    expect(tx.paymentRequest.create).not.toHaveBeenCalled();
  });

  it("approves the first payment node, keeps payment pending, and advances the instance", async () => {
    const governedPaymentApprovalNodes = paymentApprovalNodes.map((node, index) => index === 0
      ? {
          ...node,
          candidateUserIdsByRole: { comprehensive_director: ["pm-1"] },
          candidateUserIds: ["pm-1"]
        }
      : node);
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewPaymentVersion,
          id: "payment-1",
          code: "FK-2026-012",
          projectId: "project-1",
          status: "approval_pending",
          requestedAmountCents: "50000"
        }),
        update: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          status: "approval_pending",
          approvedAmountCents: null
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewApprovalVersion,
          id: "approval-instance-1",
          currentNodeIndex: 0,
          frozenNodes: governedPaymentApprovalNodes
        }),
        update: jest.fn()
      },
      approvalActionLog: {
        create: jest.fn()
      },
      auditLog: {
        create: jest.fn()
      },
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: "pm-1", isActive: true, name: "签批人甲" }])
        .mockResolvedValueOnce([{ id: "sig-version-pm", fileId: "sig-pm", contentSha256: "c".repeat(64) }])
        .mockResolvedValueOnce([{ id: "sig-pm", contentSha256: "c".repeat(64), storageStatus: "active" }]),
      ...approvalRoleTables("comprehensive_director")
    };
    const nextRound = { id: "approval-instance-1", currentNodeIndex: 1 };
    const transition = { id: "signed-action", action: "approve", signatureSha256Snapshot: "c".repeat(64) };
    tx.approvalInstance.update.mockResolvedValue(nextRound);
    tx.approvalActionLog.create.mockResolvedValue(transition);
    let inTransaction = false;
    const prisma = {
      $transaction: jest.fn(async (callback) => {
        inTransaction = true;
        try { return await callback(tx); } finally { inTransaction = false; }
      })
    };
    const notices = {
      queue: jest.fn(async () => { expect(inTransaction).toBe(true); }),
      afterCommit: jest.fn(async () => { expect(inTransaction).toBe(false); })
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, notices as never);

    const approved = await paymentService.reviewApproval("FK-2026-012", "pm-1", {
      ...paymentReviewCoordinates,
      decision: "approve"
    });

    expect(approved.status).toBe("approval_pending");
    expect(notices.queue).toHaveBeenCalledWith(tx, approved, nextRound, transition);
    expect(notices.afterCommit).toHaveBeenCalledWith(approved.id);
    expect(tx.paymentRequest.update).toHaveBeenCalledWith({
      where: { id: "payment-1" },
      data: { status: "approval_pending" }
    });
    expect(tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: "approval-instance-1" },
      data: {
        currentNodeIndex: 1,
        frozenNodes: [
          {
            ...governedPaymentApprovalNodes[0],
            approvedRoleKeys: ["comprehensive_director"]
          },
          governedPaymentApprovalNodes[1],
          governedPaymentApprovalNodes[2],
          governedPaymentApprovalNodes[3],
          governedPaymentApprovalNodes[4]
        ],
        status: "in_progress"
      }
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: "pm-1",
        action: "payment.approval.approve",
        businessType: "payment_request",
        businessId: "payment-1"
      })
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: {
        approvalInstanceId: "approval-instance-1",
        action: "approve",
        actorUserId: "pm-1",
        comment: undefined,
        approvedRoleKey: "comprehensive_director",
        representedUserId: "pm-1",
        signatureFileIdSnapshot: "sig-pm",
        signatureSha256Snapshot: "c".repeat(64),
        signatureVersionIdSnapshot: "sig-version-pm",
        metadata: { approverName: "签批人甲" }
      }
    });
  });

  it("普通岗位申请人审批本人发起的业务需要二次确认：付款", async () => {
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          projectId: "project-1",
          status: "approval_pending",
          requestedAmountCents: 50_000n
        }),
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          currentNodeIndex: 0,
          frozenNodes: [
          ...paymentApprovalNodes.slice(0, 4),
          { name: "副总经理", mode: "any", roleKeys: ["deputy_general_manager"] },
          paymentApprovalNodes[4]
        ],
          applicantUserId: "comprehensive-director-1"
        }),
        update: jest.fn()
      },
      approvalActionLog: { create: jest.fn() },
      auditLog: { create: jest.fn() },
      ...approvalRoleTables("comprehensive_director")
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.reviewApproval("FK-2026-012", "comprehensive-director-1", {
        ...paymentReviewCoordinates,
        decision: "approve"
      })
    ).rejects.toThrow("自审原因");
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  function paymentLeaderSelfReviewFixture() {
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewPaymentVersion,
          id: "payment-1",
          code: "FK-2026-012",
          projectId: "project-1",
          status: "approval_pending",
          requestedAmountCents: 50_000n,
          approvedAmountCents: null
        }),
        update: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          status: "approved_pending_payment",
          approvedAmountCents: 50_000n
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewApprovalVersion,
          id: "approval-instance-1",
          currentNodeIndex: 0,
          frozenNodes: [
            { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
          ],
          applicantUserId: "leader-1"
        }),
        update: jest.fn()
      },
      approvalActionLog: { create: jest.fn() },
      projectFinancingQuotaUsage: { findMany: jest.fn().mockResolvedValue([]) },
      ...approvalRoleTables("chairman")
    };
    attachApprovalSignatureFixture(tx);
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const service = new PaymentRequestService(
      new PaymentAmountService(),
      prisma as never,
      audit as never,
      undefined,
      auth as never
    );
    return { service, tx };
  }

  it.each([
    [
      { decision: "approve", confirmationPassword: "top-secret" },
      "董事长或总经理审批自己发起的业务时，请填写自审原因"
    ],
    [
      { decision: "approve", selfReviewReason: "业务紧急" },
      "董事长或总经理自审前，请输入当前密码完成二次确认"
    ]
  ] as const)("付款领导自审缺少确认事实时零写入", async (input, message) => {
    const { service, tx } = paymentLeaderSelfReviewFixture();

    await expect(service.reviewApproval("payment-1", "leader-1", {
      ...paymentReviewCoordinates,
      ...input
    })).rejects.toThrow(message);
    expect(auth.confirmPassword).not.toHaveBeenCalled();
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("付款领导自审当前密码错误时零写入", async () => {
    auth.confirmPassword.mockRejectedValue(new Error("当前密码不正确，请重新输入"));
    const { service, tx } = paymentLeaderSelfReviewFixture();

    await expect(
      service.reviewApproval("payment-1", "leader-1", {
        ...paymentReviewCoordinates,
        decision: "approve",
        selfReviewReason: "业务紧急",
        confirmationPassword: "wrong-password"
      })
    ).rejects.toThrow("当前密码不正确，请重新输入");
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("付款领导自审成功后只记录修剪后的原因和自审标记", async () => {
    const { service, tx } = paymentLeaderSelfReviewFixture();
    await attachPaymentNotificationPersistence(tx,["leader-1"]);

    await service.reviewApproval("payment-1", "leader-1", {
      ...paymentReviewCoordinates,
      decision: "approve",
      selfReviewReason: "  业务紧急且由本人发起  ",
      confirmationPassword: "top-secret"
    });

    expect(auth.confirmPassword).toHaveBeenCalledWith("leader-1", "top-secret");
    const actionMetadata = tx.approvalActionLog.create.mock.calls[0]?.[0].data.metadata;
    const auditMetadata = audit.record.mock.calls[0]?.[1].metadata;
    expect(actionMetadata).toEqual({ approverName: "签批人甲", selfReview: true, selfReviewReason: "业务紧急且由本人发起" });
    expect(auditMetadata).toEqual(expect.objectContaining({
      selfReview: true,
      selfReviewReason: "业务紧急且由本人发起"
    }));
    expect(JSON.stringify(actionMetadata)).not.toContain("confirmationPassword");
    expect(JSON.stringify(actionMetadata)).not.toContain("top-secret");
    expect(JSON.stringify(auditMetadata)).not.toContain("confirmationPassword");
    expect(JSON.stringify(auditMetadata)).not.toContain("top-secret");
  });

  it("rejects setting approved amount before the final payment approval node", async () => {
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewPaymentVersion,
          id: "payment-1",
          code: "FK-2026-012",
          projectId: "project-1",
          status: "approval_pending",
          requestedAmountCents: 50_000n
        }),
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewApprovalVersion,
          id: "approval-instance-1",
          currentNodeIndex: 0,
          frozenNodes: paymentApprovalNodes
        }),
        update: jest.fn()
      },
      approvalActionLog: {
        create: jest.fn()
      },
      auditLog: {
        create: jest.fn()
      },
      ...approvalRoleTables("comprehensive_director")
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.reviewApproval("FK-2026-012", "pm-1", {
        ...paymentReviewCoordinates,
        decision: "approve",
        approvedAmountCents: "45000"
      })
    ).rejects.toThrow("只有最后一个付款审批节点才能调整批准金额");
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
  });

  it("付款审批服务不可用时给出中文业务提示", async () => {
    const paymentService = new PaymentRequestService(new PaymentAmountService());

    await expect(
      paymentService.reviewApproval("FK-2026-012", "pm-1", {
        ...paymentReviewCoordinates,
        decision: "approve"
      })
    ).rejects.toThrow("付款审批服务暂不可用，请稍后重试或联系管理员");
  });

  it("approves the final OR node into approved pending payment", async () => {
    const frozenNodes = [
      { ...paymentApprovalNodes[0], approvedRoleKeys: ["comprehensive_director"] },
      { ...paymentApprovalNodes[1], approvedRoleKeys: ["project_manager"] },
      { ...paymentApprovalNodes[2], approvedRoleKeys: ["finance_director"] },
      { ...paymentApprovalNodes[3], approvedRoleKeys: ["contract_director"] },
      paymentApprovalNodes[4]
    ];
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewPaymentVersion,
          id: "payment-1",
          code: "FK-2026-012",
          projectId: "project-1",
          status: "approval_pending",
          requestedAmountCents: 50_000n
        }),
        update: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          status: "approved_pending_payment",
          approvedAmountCents: 45_000n
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewApprovalVersion,
          id: "approval-instance-1",
          currentNodeIndex: 4,
          frozenNodes
        }),
        update: jest.fn()
      },
      approvalActionLog: {
        create: jest.fn()
      },
      auditLog: {
        create: jest.fn()
      },
      ...financingUsageUpdates(),
      ...approvalRoleTables("chairman")
    };
    attachApprovalSignatureFixture(tx);
    await attachPaymentNotificationPersistence(tx,["chairman-1"]);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    const approved = await paymentService.reviewApproval("FK-2026-012", "chairman-1", {
      ...paymentReviewCoordinates,
      expectedNodeIndex: 4,
      decision: "approve",
      approvedAmountCents: "45000"
    });

    expect(approved.status).toBe("approved_pending_payment");
    expect(tx.paymentRequest.update).toHaveBeenCalledWith({
      where: { id: "payment-1" },
      data: {
        status: "approved_pending_payment",
        approvedAmountCents: 45_000n
      }
    });
    expect(tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: "approval-instance-1" },
      data: {
        currentNodeIndex: 5,
        frozenNodes: [
          frozenNodes[0],
          frozenNodes[1],
          frozenNodes[2],
          frozenNodes[3],
          {
            ...paymentApprovalNodes[4],
            approvedRoleKeys: ["chairman"]
          }
        ],
        status: "approved"
      }
    });
  });

  it.each([
    ["zero", "0"],
    ["negative", "-1"],
    ["non-integer", "45000.5"],
    ["non-finite", Number.NaN as unknown as string]
  ])("rejects %s approved amount values", async (_label, approvedAmountCents) => {
    const frozenNodes = [
      { ...paymentApprovalNodes[0], approvedRoleKeys: ["comprehensive_director"] },
      { ...paymentApprovalNodes[1], approvedRoleKeys: ["project_manager"] },
      { ...paymentApprovalNodes[2], approvedRoleKeys: ["finance_director"] },
      { ...paymentApprovalNodes[3], approvedRoleKeys: ["contract_director"] },
      paymentApprovalNodes[4]
    ];
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewPaymentVersion,
          id: "payment-1",
          code: "FK-2026-012",
          projectId: "project-1",
          status: "approval_pending",
          requestedAmountCents: 50_000n
        }),
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewApprovalVersion,
          id: "approval-instance-1",
          currentNodeIndex: 4,
          frozenNodes
        }),
        update: jest.fn()
      },
      approvalActionLog: {
        create: jest.fn()
      },
      auditLog: {
        create: jest.fn()
      },
      ...approvalRoleTables("chairman")
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.reviewApproval("FK-2026-012", "chairman-1", {
        ...paymentReviewCoordinates,
        expectedNodeIndex: 4,
        decision: "approve",
        approvedAmountCents
      })
    ).rejects.toThrow("批准付款金额必须大于 0，请按元填写有效金额");
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
  });

  it("fails closed before final approval when the frozen payer snapshot is not our company", async () => {
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewPaymentVersion,
          id: "payment-1",
          code: "FK-2026-012",
          projectId: "project-1",
          status: "approval_pending",
          requestedAmountCents: 50_000n,
          signingSubjectType: "affiliate",
          companyEntityIdSnapshot: null,
          companyEntityNameSnapshot: null,
          companyEntityCreditCodeSnapshot: null
        }),
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewApprovalVersion,
          id: "approval-instance-1",
          currentNodeIndex: 0,
          frozenNodes: [
            {
              name: "董事长/总经理",
              mode: "any",
              roleKeys: ["chairman", "general_manager"]
            }
          ]
        }),
        update: jest.fn()
      },
      approvalActionLog: { create: jest.fn() },
      ...financingUsageUpdates(),
      ...approvalRoleTables("chairman")
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(
      new PaymentAmountService(),
      prisma as never,
      audit as never
    );

    await expect(
      paymentService.reviewApproval("FK-2026-012", "chairman-1", {
        ...paymentReviewCoordinates,
        decision: "approve"
      })
    ).rejects.toThrow(
      "付款合同不是完整的我方付款主体，不能完成付款审批"
    );
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("persists the approver's remark on the approval action log", async () => {
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewPaymentVersion,
          id: "payment-1",
          code: "FK-2026-012",
          projectId: "project-1",
          status: "approval_pending",
          requestedAmountCents: 50_000n
        }),
        update: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          status: "approved_pending_payment",
          approvedAmountCents: 50_000n
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewApprovalVersion,
          id: "approval-instance-1",
          currentNodeIndex: 0,
          frozenNodes: [
            { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
          ]
        }),
        update: jest.fn()
      },
      approvalActionLog: { create: jest.fn() },
      auditLog: { create: jest.fn() },
      ...financingUsageUpdates(),
      ...approvalRoleTables("chairman")
    };
    attachApprovalSignatureFixture(tx);
    await attachPaymentNotificationPersistence(tx,["chairman-1"]);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await paymentService.reviewApproval("FK-2026-012", "chairman-1", {
      ...paymentReviewCoordinates,
      decision: "approve",
      comment: "  同意付款  "
    });

    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: {
        approvalInstanceId: "approval-instance-1",
        action: "approve",
        actorUserId: "chairman-1",
        comment: "同意付款",
        approvedRoleKey: "chairman",
        representedUserId: "chairman-1",
        signatureFileIdSnapshot: "signature-file-1",
        signatureSha256Snapshot: "a".repeat(64),
        signatureVersionIdSnapshot: "signature-version-1",
        metadata: { approverName: "签批人甲" }
      }
    });
  });

  it("lets a standing delegate approve a payment node as the delegator's role", async () => {
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewPaymentVersion,
          id: "payment-1",
          code: "FK-2026-012",
          projectId: "project-1",
          status: "approval_pending",
          requestedAmountCents: 50_000n
        }),
        update: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          status: "approved_pending_payment",
          approvedAmountCents: 45_000n
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewApprovalVersion,
          id: "approval-instance-1",
          currentNodeIndex: 0,
          frozenNodes: [
            {
              name: "董事长/总经理",
              mode: "any",
              roleKeys: ["chairman", "general_manager"],
              candidateUserIdsByRole: {
                chairman: ["delegator-1"],
                general_manager: []
              },
              candidateUserIds: ["delegator-1"]
            }
          ]
        }),
        update: jest.fn()
      },
      approvalActionLog: {
        create: jest.fn()
      },
      auditLog: {
        create: jest.fn()
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectMember: {
        findMany: jest.fn(({ where }: { where: { userId: string } }) =>
          Promise.resolve(where.userId === "delegator-1" ? [{ positionKey: "chairman" }] : [])
        )
      },
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{
name: "签批人甲",
          id: "delegate-user-1",
          isActive: true,
          signatureFileId: "sig-delegate"
        }])
        .mockResolvedValueOnce([{ id: "sig-version-delegate", fileId: "sig-delegate", contentSha256: "9".repeat(64) }])
        .mockResolvedValueOnce([{
          id: "sig-delegate",
          contentSha256: "9".repeat(64),
          storageStatus: "active"
        }]),
      ...financingUsageUpdates()
    };
    await attachPaymentNotificationPersistence(tx,["delegate-user-1","delegator-1"]);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const delegations = {
      activeDelegatorIds: jest.fn().mockResolvedValue(["delegator-1"])
    };
    const paymentService = new PaymentRequestService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      undefined,
      delegations as never
    );

    const approved = await paymentService.reviewApproval("FK-2026-012", "delegate-user-1", {
      ...paymentReviewCoordinates,
      decision: "approve",
      approvedAmountCents: "45000"
    });

    expect(approved.status).toBe("approved_pending_payment");
    expect(delegations.activeDelegatorIds).toHaveBeenCalledWith(tx, "delegate-user-1");
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: "delegate-user-1",
        approvedRoleKey: "chairman",
        representedUserId: "delegator-1",
        signatureFileIdSnapshot: "sig-delegate",
        signatureSha256Snapshot: "9".repeat(64),
        signatureVersionIdSnapshot: "sig-version-delegate"
      })
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: "delegate-user-1",
        action: "payment.approval.approve"
      })
    });
  });

  it("rejects a pending payment request without making it payable", async () => {
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewPaymentVersion,
          id: "payment-1",
          code: "FK-2026-012",
          projectId: "project-1",
          status: "approval_pending",
          requestedAmountCents: 50_000n
        }),
        update: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          status: "approval_rejected",
          approvedAmountCents: null
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewApprovalVersion,
          id: "approval-instance-1",
          currentNodeIndex: 0,
          frozenNodes: [
            {
              name: "董事长/总经理",
              mode: "any",
              roleKeys: ["chairman", "general_manager"]
            }
          ]
        }),
        update: jest.fn()
      },
      approvalActionLog: {
        create: jest.fn()
      },
      auditLog: {
        create: jest.fn()
      },
      ...financingUsageUpdates(),
      ...approvalRoleTables("general_manager")
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    const rejected = await paymentService.reviewApproval("FK-2026-012", "general-manager-1", {
      ...paymentReviewCoordinates,
      decision: "reject",
      comment: "付款条件尚未满足"
    });

    expect(rejected.status).toBe("approval_rejected");
    expect(tx.paymentRequest.update).toHaveBeenCalledWith({
      where: { id: "payment-1" },
      data: {
        status: "approval_rejected",
        approvedAmountCents: null
      }
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: "general-manager-1",
        action: "payment.approval.reject",
        businessType: "payment_request",
        businessId: "payment-1"
      })
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: {
        approvalInstanceId: "approval-instance-1",
        action: "reject",
        actorUserId: "general-manager-1",
        comment: "付款条件尚未满足",
        approvedRoleKey: "general_manager",
        representedUserId: "general-manager-1"
      }
    });
  });

  it("付款最终驳回时为原申请人入队一条修改提醒，提交后才唤醒派发", async () => {
    const tx = {
      user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewPaymentVersion,
          id: "payment-1",
          code: "FK-2026-012",
          projectId: "project-1",
          status: "approval_pending",
          requestedAmountCents: 50_000n
        }),
        update: jest.fn().mockResolvedValue({
          id: "payment-1", code: "FK-2026-012", status: "approval_rejected", approvedAmountCents: null
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewApprovalVersion,
          id: "approval-instance-1",
          currentNodeIndex: 0,
          frozenNodes: [{ name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }]
        }),
        update: jest.fn()
      },
      approvalActionLog: { create: jest.fn().mockResolvedValue({ id: "reject-action", action: "reject",
        approvalInstanceId: "approval-instance-1" }) },
      auditLog: { create: jest.fn() },
      ...financingUsageUpdates(),
      ...approvalRoleTables("general_manager")
    };
    attachApprovalSignatureFixture(tx);
    let depth = 0;
    const prisma = { $transaction: jest.fn(async (callback) => { depth += 1; try { return await callback(tx); } finally { depth -= 1; } }) };
    const notifications = { queueCorrection: jest.fn(async () => { expect(depth).toBe(1); }),
      afterCommit: jest.fn(async () => { expect(depth).toBe(0); }) };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, notifications as never);

    const rejected = await paymentService.reviewApproval("FK-2026-012", "general-manager-1", {
      ...paymentReviewCoordinates, decision: "reject", comment: "付款条件尚未满足"
    });

    expect(notifications.queueCorrection).toHaveBeenCalledWith(tx, rejected,
      expect.objectContaining({ id: "approval-instance-1", status: "rejected" }), { id: "reject-action", action: "reject",
        approvalInstanceId: "approval-instance-1" });
    expect(notifications.afterCommit).toHaveBeenCalledWith("payment-1");
  });

  it("付款退回申请人时同样为原申请人入队修改提醒", async () => {
    const tx = {
      user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({ ...paymentReviewPaymentVersion, id: "payment-1", code: "FK-2026-012",
          projectId: "project-1", status: "approval_pending", requestedAmountCents: 50_000n }),
        update: jest.fn().mockResolvedValue({ id: "payment-1", code: "FK-2026-012", status: "draft" })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({ ...paymentReviewApprovalVersion, id: "approval-instance-1", currentNodeIndex: 0,
          frozenNodes: [{ name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }] }),
        update: jest.fn()
      },
      approvalActionLog: { create: jest.fn().mockResolvedValue({ id: "return-action", action: "return_to_applicant",
        approvalInstanceId: "approval-instance-1" }) },
      auditLog: { create: jest.fn() },
      ...financingUsageUpdates(),
      ...approvalRoleTables("general_manager")
    };
    attachApprovalSignatureFixture(tx);
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const notifications = { queueCorrection: jest.fn(), afterCommit: jest.fn() };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, notifications as never);

    await paymentService.reviewApproval("FK-2026-012", "general-manager-1", {
      ...paymentReviewCoordinates, decision: "return_to_applicant", comment: "请补充付款依据"
    });

    expect(notifications.queueCorrection).toHaveBeenCalledWith(tx, expect.objectContaining({ status: "draft" }),
      expect.objectContaining({ id: "approval-instance-1", status: "returned_to_applicant" }),
      expect.objectContaining({ id: "return-action", action: "return_to_applicant" }));
    expect(notifications.afterCommit).toHaveBeenCalledWith("payment-1");
  });

  it("rejects unsupported payment approval decisions before the transaction", async () => {
    const prisma = {
      $transaction: jest.fn()
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.reviewApproval("FK-2026-012", "chairman-1", {
        ...paymentReviewCoordinates,
        decision: "invalid"
      } as never)
    ).rejects.toThrow("不支持的付款审批处理方式");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("requires a comment when rejecting or returning payment approval", async () => {
    const prisma = {
      $transaction: jest.fn()
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.reviewApproval("FK-2026-012", "chairman-1", {
        ...paymentReviewCoordinates,
        decision: "reject_previous",
        comment: "   "
      })
    ).rejects.toThrow("请填写审批意见，说明驳回或退回原因");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects a payment approval to the previous node and keeps it pending", async () => {
    const frozenNodes = [
      {
        name: "预算部主管",
        mode: "any",
        roleKeys: ["budget_director"],
        approvedRoleKeys: ["budget_director"]
      },
      {
        name: "董事长/总经理",
        mode: "any",
        roleKeys: ["chairman", "general_manager"],
        approvedRoleKeys: ["chairman"]
      }
    ];
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewPaymentVersion,
          id: "payment-1",
          code: "FK-2026-012",
          projectId: "project-1",
          status: "approval_pending",
          requestedAmountCents: 50_000n
        }),
        update: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          status: "approval_pending"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewApprovalVersion,
          id: "approval-instance-1",
          currentNodeIndex: 1,
          frozenNodes
        }),
        update: jest.fn()
      },
      approvalActionLog: {
        create: jest.fn()
      },
      auditLog: {
        create: jest.fn()
      },
      ...approvalRoleTables("chairman")
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    const result = await paymentService.reviewApproval("FK-2026-012", "chairman-1", {
      ...paymentReviewCoordinates,
      expectedNodeIndex: 1,
      decision: "reject_previous",
      comment: "请上一节点复核付款金额"
    });

    expect(result.status).toBe("approval_pending");
    expect(tx.paymentRequest.update).toHaveBeenCalledWith({
      where: { id: "payment-1" },
      data: { status: "approval_pending" }
    });
    expect(tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: "approval-instance-1" },
      data: {
        currentNodeIndex: 0,
        frozenNodes: [
          {
            ...frozenNodes[0],
            approvedRoleKeys: []
          },
          {
            ...frozenNodes[1],
            approvedRoleKeys: []
          }
        ],
        status: "in_progress"
      }
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: {
        approvalInstanceId: "approval-instance-1",
        action: "reject_previous",
        actorUserId: "chairman-1",
        comment: "请上一节点复核付款金额",
        approvedRoleKey: "chairman",
        representedUserId: "chairman-1"
      }
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: "chairman-1",
        action: "payment.approval.reject_previous",
        businessType: "payment_request",
        businessId: "payment-1"
      })
    });
  });

  it("rejects returning to a previous node from the first payment approval node", async () => {
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewPaymentVersion,
          id: "payment-1",
          code: "FK-2026-012",
          projectId: "project-1",
          status: "approval_pending",
          requestedAmountCents: 50_000n
        }),
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewApprovalVersion,
          id: "approval-instance-1",
          currentNodeIndex: 0,
          frozenNodes: [
            {
              name: "董事长/总经理",
              mode: "any",
              roleKeys: ["chairman", "general_manager"]
            }
          ]
        }),
        update: jest.fn()
      },
      approvalActionLog: {
        create: jest.fn()
      },
      ...approvalRoleTables("chairman")
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.reviewApproval("FK-2026-012", "chairman-1", {
        ...paymentReviewCoordinates,
        decision: "reject_previous",
        comment: "无法退回上一节点"
      })
    ).rejects.toThrow("当前已经是第一个审批节点，不能退回上一节点");
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
  });

  it("returns a payment approval to the applicant as draft and closes the instance", async () => {
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewPaymentVersion,
          id: "payment-1",
          code: "FK-2026-012",
          projectId: "project-1",
          status: "approval_pending",
          requestedAmountCents: 50_000n
        }),
        update: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          status: "draft"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewApprovalVersion,
          id: "approval-instance-1",
          currentNodeIndex: 0,
          frozenNodes: [
            {
              name: "董事长/总经理",
              mode: "any",
              roleKeys: ["chairman", "general_manager"]
            }
          ]
        }),
        update: jest.fn()
      },
      approvalActionLog: {
        create: jest.fn()
      },
      auditLog: {
        create: jest.fn()
      },
      ...financingUsageUpdates(),
      ...approvalRoleTables("general_manager")
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    const result = await paymentService.reviewApproval("FK-2026-012", "general-manager-1", {
      ...paymentReviewCoordinates,
      decision: "return_to_applicant",
      comment: "退回申请人补充付款依据"
    });

    expect(result.status).toBe("draft");
    expect(tx.paymentRequest.update).toHaveBeenCalledWith({
      where: { id: "payment-1" },
      data: { status: "draft" }
    });
    expect(tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: "approval-instance-1" },
      data: { status: "returned_to_applicant" }
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: {
        approvalInstanceId: "approval-instance-1",
        action: "return_to_applicant",
        actorUserId: "general-manager-1",
        comment: "退回申请人补充付款依据",
        approvedRoleKey: "general_manager",
        representedUserId: "general-manager-1"
      }
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: "general-manager-1",
        action: "payment.approval.return_to_applicant",
        businessType: "payment_request",
        businessId: "payment-1"
      })
    });
  });

  it("transfers the current payment approval node", async () => {
    const frozenNodes = [
      {
        name: "董事长/总经理",
        mode: "any",
        roleKeys: ["chairman", "general_manager"]
      }
    ];
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          projectId: "project-1",
          status: "approval_pending"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          currentNodeIndex: 0,
          frozenNodes
        }),
        update: jest.fn().mockResolvedValue({ id: "approval-instance-1" })
      },
      approvalActionLog: {
        create: jest.fn()
      },
      auditLog: {
        create: jest.fn()
      },
      ...approvalRoleTables("chairman")
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await paymentService.transferApproval("FK-2026-012", "chairman-1", {
      toUserId: "transfer-user-1"
    });

    expect(tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: "approval-instance-1" },
      data: {
        frozenNodes: [
          {
            ...frozenNodes[0],
            assignments: [
              {
                kind: "transfer",
                fromUserId: "chairman-1",
                fromRoleKey: "chairman",
                toUserId: "transfer-user-1"
              }
            ]
          }
        ]
      }
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: {
        approvalInstanceId: "approval-instance-1",
        action: "transfer",
        actorUserId: "chairman-1",
        approvedRoleKey: "chairman",
        representedUserId: "chairman-1",
        metadata: {
          kind: "transfer",
          fromUserId: "chairman-1",
          toUserId: "transfer-user-1",
          fromRoleKey: "chairman"
        }
      }
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: "chairman-1",
        action: "payment.approval.transfer",
        businessType: "payment_request",
        businessId: "payment-1"
      })
    });
  });

  it("lets the transferred user approve a payment as the source role", async () => {
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewPaymentVersion,
          id: "payment-1",
          code: "FK-2026-012",
          projectId: "project-1",
          status: "approval_pending",
          requestedAmountCents: 50_000n
        }),
        update: jest.fn().mockResolvedValue({
          id: "payment-1",
          status: "approved_pending_payment"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewApprovalVersion,
          id: "approval-instance-1",
          currentNodeIndex: 0,
          frozenNodes: [
            {
              name: "董事长/总经理",
              mode: "any",
              roleKeys: ["chairman", "general_manager"],
              candidateUserIdsByRole: {
                chairman: ["chairman-1"],
                general_manager: []
              },
              candidateUserIds: ["chairman-1"],
              assignments: [
                {
                  kind: "transfer",
                  fromUserId: "chairman-1",
                  fromRoleKey: "chairman",
                  toUserId: "transfer-user-1"
                }
              ]
            }
          ]
        }),
        update: jest.fn()
      },
      approvalActionLog: {
        create: jest.fn()
      },
      auditLog: {
        create: jest.fn()
      },
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ id: "transfer-user-1", isActive: true, name: "签批人甲" }])
        .mockResolvedValueOnce([{ id: "sig-version-transfer", fileId: "sig-transfer", contentSha256: "f".repeat(64) }])
        .mockResolvedValueOnce([{ id: "sig-transfer", contentSha256: "f".repeat(64), storageStatus: "active" }]),
      ...financingUsageUpdates(),
      ...approvalRoleTables("employee")
    };
    await attachPaymentNotificationPersistence(tx,["transfer-user-1","chairman-1"]);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    const result = await paymentService.reviewApproval("FK-2026-012", "transfer-user-1", {
      ...paymentReviewCoordinates,
      decision: "approve"
    });

    expect(result.status).toBe("approved_pending_payment");
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: "transfer-user-1",
        action: "payment.approval.approve",
        businessType: "payment_request",
        businessId: "payment-1",
        metadata: expect.objectContaining({
          approvedRoleKey: "chairman"
        })
      })
    });
  });

  it("delegates the current payment approval node and records delegation ledger", async () => {
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          projectId: "project-1",
          status: "approval_pending"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          currentNodeIndex: 0,
          frozenNodes: [
            {
              name: "董事长/总经理",
              mode: "any",
              roleKeys: ["chairman", "general_manager"]
            }
          ]
        }),
        update: jest.fn().mockResolvedValue({ id: "approval-instance-1" })
      },
      approvalActionLog: {
        create: jest.fn()
      },
      approvalDelegation: {
        create: jest.fn()
      },
      auditLog: {
        create: jest.fn()
      },
      ...approvalRoleTables("general_manager")
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await paymentService.delegateApproval("FK-2026-012", "general-manager-1", {
      toUserId: "agent-user-1"
    });

    expect(tx.approvalDelegation.create).toHaveBeenCalledWith({
      data: {
        fromUserId: "general-manager-1",
        toUserId: "agent-user-1",
        startsAt: expect.any(Date),
        endsAt: expect.any(Date),
        actionKey: "payment.approve",
        resourceType: "payment_request",
        resourceId: "payment-1"
      }
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: {
        approvalInstanceId: "approval-instance-1",
        action: "delegate",
        actorUserId: "general-manager-1",
        approvedRoleKey: "general_manager",
        representedUserId: "general-manager-1",
        metadata: {
          kind: "delegate",
          fromUserId: "general-manager-1",
          toUserId: "agent-user-1",
          fromRoleKey: "general_manager"
        }
      }
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: "general-manager-1",
        action: "payment.approval.delegate",
        businessType: "payment_request",
        businessId: "payment-1"
      })
    });
  });

  it("rejects payment approval assignment when the target user is invalid", async () => {
    const prisma = {
      $transaction: jest.fn()
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.transferApproval("FK-2026-012", "chairman-1", {
        toUserId: "chairman-1"
      })
    ).rejects.toThrow("请选择有效的审批接收人，不能选择当前操作人");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("付款审批转交服务不可用时给出中文业务提示", async () => {
    const paymentService = new PaymentRequestService(new PaymentAmountService());

    await expect(
      paymentService.transferApproval("FK-2026-012", "chairman-1", {
        toUserId: "transfer-user-1"
      })
    ).rejects.toThrow("付款审批转交服务暂不可用，请稍后重试或联系管理员");
  });

  it("rejects payment approval assignment when payment request cannot be found", async () => {
    const tx = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      approvalInstance: {
        findFirst: jest.fn()
      }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.transferApproval("FK-2026-012", "chairman-1", {
        toUserId: "transfer-user-1"
      })
    ).rejects.toThrow("未找到付款申请，请刷新付款台账后重试");
    expect(tx.approvalInstance.findFirst).not.toHaveBeenCalled();
  });

  it("rejects payment approval assignment unless payment is pending approval", async () => {
    const tx = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          status: "approved_pending_payment"
        })
      },
      approvalInstance: {
        findFirst: jest.fn()
      }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.delegateApproval("FK-2026-012", "chairman-1", {
        toUserId: "agent-user-1"
      })
    ).rejects.toThrow("当前付款申请已离开审批中，不能转交或委托审批");
    expect(tx.approvalInstance.findFirst).not.toHaveBeenCalled();
  });

  it("rejects payment approval assignment when approval instance cannot be found", async () => {
    const tx = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          status: "approval_pending"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue(null)
      }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.transferApproval("FK-2026-012", "chairman-1", {
        toUserId: "transfer-user-1"
      })
    ).rejects.toThrow("未找到进行中的付款审批，请刷新后重试");
  });

  it("rejects payment approval assignment when the current node cannot be found", async () => {
    const tx = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          projectId: "project-1",
          status: "approval_pending"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          currentNodeIndex: 2,
          frozenNodes: [
            {
              name: "董事长/总经理",
              mode: "any",
              roleKeys: ["chairman", "general_manager"]
            }
          ]
        }),
        update: jest.fn()
      }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.delegateApproval("FK-2026-012", "chairman-1", {
        toUserId: "agent-user-1"
      })
    ).rejects.toThrow("当前付款审批节点异常，请刷新后重试");
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
  });

  it("rejects payment approval assignment when the actor cannot assign the node", async () => {
    const tx = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          projectId: "project-1",
          status: "approval_pending"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          currentNodeIndex: 0,
          frozenNodes: [
            {
              name: "董事长/总经理",
              mode: "any",
              roleKeys: ["chairman", "general_manager"]
            }
          ]
        }),
        update: jest.fn()
      },
      ...approvalRoleTables("employee")
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.transferApproval("FK-2026-012", "employee-1", {
        toUserId: "transfer-user-1"
      })
    ).rejects.toThrow("当前账号不能转交或委托“董事长/总经理”付款审批节点");
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
  });

  it("rejects approval review unless the payment request is pending approval", async () => {
    const tx = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          status: "approved_pending_payment",
          requestedAmountCents: 50_000n
        }),
        update: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    const error = await paymentService
      .reviewApproval("FK-2026-012", "chairman-1", {
        ...paymentReviewCoordinates,
        decision: "approve"
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getStatus()).toBe(409);
    expect((error as Error).message).toBe("当前付款申请已离开审批中，不能处理审批");
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
  });

  it("rejects approval review when payment request cannot be found", async () => {
    const tx = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue(null),
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn()
      }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.reviewApproval("FK-2026-012", "chairman-1", {
        ...paymentReviewCoordinates,
        decision: "approve"
      })
    ).rejects.toThrow("未找到付款申请，请刷新付款台账后重试");
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
    expect(tx.approvalInstance.findFirst).not.toHaveBeenCalled();
  });

  it("rejects approval review when approval instance cannot be found", async () => {
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          status: "approval_pending"
        }),
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue(null),
        update: jest.fn()
      },
      approvalActionLog: { create: jest.fn() },
      auditLog: { create: jest.fn() }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    const error = await paymentService
      .reviewApproval("FK-2026-012", "chairman-1", {
        ...paymentReviewCoordinates,
        decision: "approve"
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getStatus()).toBe(409);
    expect((error as Error).message).toBe("未找到进行中的付款审批，请刷新后重试");
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it("rejects approval review when the current approval node cannot be found", async () => {
    const tx = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          projectId: "project-1",
          status: "approval_pending"
        }),
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          currentNodeIndex: 3,
          frozenNodes: [
            {
              name: "董事长/总经理",
              mode: "any",
              roleKeys: ["chairman", "general_manager"]
            }
          ]
        })
      }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.reviewApproval("FK-2026-012", "chairman-1", {
        ...paymentReviewCoordinates,
        decision: "approve"
      })
    ).rejects.toThrow("当前付款审批节点异常，请刷新后重试");
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
  });

  it("rejects approval review when the actor cannot approve the current node", async () => {
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          projectId: "project-1",
          status: "approval_pending"
        }),
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          currentNodeIndex: 0,
          frozenNodes: [
            {
              name: "董事长/总经理",
              mode: "any",
              roleKeys: ["chairman", "general_manager"],
              candidateUserIdsByRole: {
                chairman: ["chairman-1"],
                general_manager: []
              },
              candidateUserIds: ["chairman-1"]
            }
          ]
        }),
        update: jest.fn()
      },
      approvalActionLog: { create: jest.fn() },
      auditLog: { create: jest.fn() },
      ...financingUsageUpdates(),
      ...approvalRoleTables("employee")
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    const error = await paymentService
      .reviewApproval("FK-2026-012", "employee-1", {
        ...paymentReviewCoordinates,
        expectedApprovalInstanceId: "forged-instance",
        expectedNodeIndex: 99,
        decision: "approve"
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getStatus()).toBe(403);
    expect((error as Error).message).toBe("当前账号不能处理“董事长/总经理”付款审批节点");
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
    expect(tx.projectFinancingQuotaUsage.update).not.toHaveBeenCalled();
  });

  it.each([
    ["payment version", { expectedPaymentUpdatedAt: "2026-07-31T01:00:01.000Z" }],
    ["approval instance", { expectedApprovalInstanceId: "approval-instance-stale" }],
    ["approval node", { expectedNodeIndex: 1 }],
    ["approval version", { expectedApprovalUpdatedAt: "2026-07-31T01:01:01.000Z" }]
  ] as const)("rejects a stale %s coordinate before approval writes", async (_label, override) => {
    const paymentUpdatedAt = new Date(paymentReviewCoordinates.expectedPaymentUpdatedAt);
    const approvalUpdatedAt = new Date(paymentReviewCoordinates.expectedApprovalUpdatedAt);
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          projectId: "project-1",
          status: "approval_pending",
          requestedAmountCents: 50_000n,
          approvedAmountCents: null,
          updatedAt: paymentUpdatedAt
        }),
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          currentNodeIndex: 0,
          frozenNodes: [
            { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
          ],
          applicantUserId: "applicant-1",
          updatedAt: approvalUpdatedAt
        }),
        findMany: jest.fn().mockResolvedValue([{
          id: "approval-instance-1",
          currentNodeIndex: 0,
          frozenNodes: [
            { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
          ],
          applicantUserId: "applicant-1",
          updatedAt: approvalUpdatedAt
        }]),
        update: jest.fn()
      },
      approvalActionLog: { create: jest.fn() },
      auditLog: { create: jest.fn() },
      ...approvalRoleTables("chairman"),
      ...financingUsageUpdates()
    };
    attachApprovalSignatureFixture(tx);
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    const error = await paymentService
      .reviewApproval("FK-2026-012", "chairman-1", {
        ...paymentReviewCoordinates,
        ...override,
        decision: "approve"
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getStatus()).toBe(409);
    expect((error as Error).message).toBe("付款审批坐标已变化，请刷新页面后重试");
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
    expect(tx.projectFinancingQuotaUsage.update).not.toHaveBeenCalled();
  });

  it("rejects duplicate in-progress payment approval instances before approval writes", async () => {
    const paymentUpdatedAt = new Date(paymentReviewCoordinates.expectedPaymentUpdatedAt);
    const approvalUpdatedAt = new Date(paymentReviewCoordinates.expectedApprovalUpdatedAt);
    const approval = {
      id: "approval-instance-1",
      currentNodeIndex: 0,
      frozenNodes: [
        { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
      ],
      applicantUserId: "applicant-1",
      updatedAt: approvalUpdatedAt
    };
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          projectId: "project-1",
          status: "approval_pending",
          requestedAmountCents: 50_000n,
          approvedAmountCents: null,
          updatedAt: paymentUpdatedAt
        }),
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue(approval),
        findMany: jest.fn().mockResolvedValue([
          approval,
          { ...approval, id: "approval-instance-2" }
        ]),
        update: jest.fn()
      },
      approvalActionLog: { create: jest.fn() },
      auditLog: { create: jest.fn() },
      ...approvalRoleTables("chairman"),
      ...financingUsageUpdates()
    };
    attachApprovalSignatureFixture(tx);
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    const error = await paymentService
      .reviewApproval("FK-2026-012", "chairman-1", {
        ...paymentReviewCoordinates,
        decision: "approve"
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getStatus()).toBe(409);
    expect((error as Error).message).toBe("付款审批实例异常，请刷新页面后重试");
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });

  it("returns 409 conflict (not 403) when a serial approver submits stale expectedNodeIndex after flow moved to next node (B-3)", async () => {
    const paymentUpdatedAt = new Date(paymentReviewCoordinates.expectedPaymentUpdatedAt);
    const approvalUpdatedAt = new Date(paymentReviewCoordinates.expectedApprovalUpdatedAt);
    const approval = {
      id: "approval-instance-1",
      currentNodeIndex: 1,
      frozenNodes: [
        { name: "项目经理", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: ["project_manager"] },
        { name: "财务主管", mode: "any", roleKeys: ["finance_director"], approvedRoleKeys: [] }
      ],
      applicantUserId: "applicant-1",
      updatedAt: approvalUpdatedAt
    };
    const tx = {
      user: { findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({ id: where.id, name: "项目经理甲", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          projectId: "project-1",
          status: "approval_pending",
          requestedAmountCents: 50_000n,
          approvedAmountCents: null,
          updatedAt: paymentUpdatedAt
        }),
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue(approval),
        findMany: jest.fn().mockResolvedValue([approval]),
        update: jest.fn()
      },
      approvalActionLog: { create: jest.fn() },
      auditLog: { create: jest.fn() },
      ...approvalRoleTables("project_manager"),
      ...financingUsageUpdates()
    };
    attachApprovalSignatureFixture(tx);
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    const error = await paymentService
      .reviewApproval("FK-2026-012", "pm-1", {
        ...paymentReviewCoordinates,
        expectedNodeIndex: 0,
        decision: "approve"
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getStatus()).toBe(409);
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
  });

  it("returns 409 conflict (not 403) when a parallel payment approver submits an already-completed duty (B-3)", async () => {
    const paymentUpdatedAt = new Date(paymentReviewCoordinates.expectedPaymentUpdatedAt);
    const approvalUpdatedAt = new Date(paymentReviewCoordinates.expectedApprovalUpdatedAt);
    const approval = {
      id: "approval-instance-1",
      currentNodeIndex: 0,
      frozenNodes: [
        { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"], approvedRoleKeys: [], ordinaryPaymentParallel: true, protocolVersion: 1, executionMode: "parallel" },
        { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"], approvedRoleKeys: ["chairman"], ordinaryPaymentParallel: true, protocolVersion: 1, executionMode: "parallel" }
      ],
      applicantUserId: "applicant-1",
      updatedAt: approvalUpdatedAt
    };
    const tx = {
      user: { findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({ id: where.id, name: "总经理甲", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          projectId: "project-1",
          status: "approval_pending",
          requestedAmountCents: 50_000n,
          approvedAmountCents: null,
          updatedAt: paymentUpdatedAt
        }),
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue(approval),
        findMany: jest.fn().mockResolvedValue([approval]),
        update: jest.fn()
      },
      approvalActionLog: { create: jest.fn() },
      auditLog: { create: jest.fn() },
      ...approvalRoleTables("general_manager"),
      ...financingUsageUpdates()
    };
    attachApprovalSignatureFixture(tx);
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    const error = await paymentService
      .reviewApproval("FK-2026-012", "gm-1", {
        ...paymentReviewCoordinates,
        expectedNodeIndex: 1,
        decision: "approve"
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).getStatus()).toBe(409);
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
  });

  it("rejects approved amount above requested amount", async () => {
    const tx = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewPaymentVersion,
          id: "payment-1",
          code: "FK-2026-012",
          projectId: "project-1",
          status: "approval_pending",
          requestedAmountCents: 50_000n
        }),
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          ...paymentReviewApprovalVersion,
          id: "approval-instance-1",
          currentNodeIndex: 0,
          frozenNodes: [
            {
              name: "董事长/总经理",
              mode: "any",
              roleKeys: ["chairman", "general_manager"]
            }
          ]
        })
      },
      ...approvalRoleTables("chairman")
    };
    attachApprovalSignatureFixture(tx);
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.reviewApproval("FK-2026-012", "chairman-1", {
        ...paymentReviewCoordinates,
        decision: "approve",
        approvedAmountCents: "50001"
      })
    ).rejects.toThrow("批准付款金额不能超过申请金额，当前最多可批准 500.00 元");
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
  });

  it("records actual payment execution and marks payment and settlement paid", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([
        paymentExecutionRow({
          paidAmountCents: 20_000n
        })
      ]),
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          settlementId: "settlement-1",
          status: "approved_pending_payment",
          approvedAmountCents: 50_000n,
          paidAmountCents: 20_000n
        }),
        update: jest.fn().mockResolvedValue({
          id: "payment-1",
          status: "paid",
          paidAmountCents: 50_000n
        }),
        findUnique: jest.fn().mockResolvedValue({
          requestedAmountCents: 50_000n,
          approvedAmountCents: 50_000n,
          paidAmountCents: 50_000n
        })
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          status: "partially_paid",
          payableAmountCents: 100_000n,
          paidAmountCents: 70_000n
        }),
        update: jest.fn()
      },
      paymentExecution: {
        create: jest.fn().mockResolvedValue({
          id: "execution-1",
          paymentRequestId: "payment-1",
          amountCents: 30_000n,
          voucherFileId: "file-1"
        })
      },
      auditLog: {
        create: jest.fn()
      },
      ...financingUsageUpdates()
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    const operatingSources = {
      appendConfirmedSourceIfEnabledInTransaction: jest.fn()
    };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never,
      undefined,
      undefined,
      undefined,
      undefined,
      operatingSources as never
    );

    const execution = await paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
      amountCents: "30000",
      paidAt: "2026-06-22T00:00:00.000Z",
      voucherFileId: "file-1",
      confirmationPassword: "current-password"
    });

    expect(execution.id).toBe("execution-1");
    expect(execution.amountCents).toBe("30000");
    expect(
      operatingSources.appendConfirmedSourceIfEnabledInTransaction
    ).toHaveBeenCalledWith(
      expect.anything(),
      {
        projectId: "project-1",
        sourceType: "payment_execution",
        sourceBusinessId: "execution-1"
      },
      "cashier-1"
    );
    expect(auth.confirmPassword).toHaveBeenCalledWith("cashier-1", "current-password");
    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(tx.$queryRaw.mock.invocationCallOrder[1]).toBeLessThan(
      tx.settlement.findUnique.mock.invocationCallOrder[0]
    );
    expect(tx.paymentExecution.create).toHaveBeenCalledWith({
      data: {
        idempotencyKey: paymentExecutionCoordinates.idempotencyKey,
        paymentRequestId: "payment-1",
        settlementId: "settlement-1",
        paymentSubjectType: "our_company",
        companyEntityIdSnapshot: "company-1",
        companyEntityNameSnapshot: "建工智管建设有限公司",
        companyEntityCreditCodeSnapshot: "91310000TEST000001",
        amountCents: 30_000n,
        paidAt: new Date("2026-06-22T00:00:00.000Z"),
        executedByUserId: "cashier-1",
        voucherFileId: "file-1"
      }
    });
    expect(tx.paymentRequest.update).toHaveBeenCalledWith({
      where: { id: "payment-1" },
      data: {
        paidAmountCents: 50_000n,
        status: "paid"
      }
    });
    expect(tx.settlement.update).toHaveBeenCalledWith({
      where: { id: "settlement-1" },
      data: {
        paidAmountCents: 100_000n,
        status: "paid"
      }
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: "cashier-1",
        action: "payment.execution.record",
        businessType: "payment_request",
        businessId: "payment-1"
      })
    });
  });

  it("allocates shared project funding only after the voucher-backed payment execution exists", async () => {
    const payment = paymentExecutionRow({
      paidAmountCents: 20_000n
    });
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([payment])
        .mockResolvedValueOnce([{ id: "settlement-1" }]),
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue(payment),
        update: jest.fn().mockResolvedValue({
          id: "payment-1",
          status: "paid",
          paidAmountCents: 50_000n
        }),
        findUnique: jest.fn().mockResolvedValue({
          requestedAmountCents: 50_000n,
          approvedAmountCents: 50_000n,
          paidAmountCents: 50_000n
        })
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          status: "partially_paid",
          payableAmountCents: 100_000n,
          paidAmountCents: 70_000n
        }),
        update: jest.fn()
      },
      paymentExecution: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: "execution-1",
          paymentRequestId: "payment-1",
          amountCents: 30_000n,
          paidAt: new Date("2026-06-22T00:00:00.000Z"),
          executedByUserId: "cashier-1",
          voucherFileId: "file-1"
        })
      },
      projectFinancingQuotaUsage: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      audit as never,
      fileAccess as never,
      auth as never,
      undefined,
      undefined,
      projectFunding as never
    );

    await paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
      amountCents: "30000",
      paidAt: "2026-06-22T00:00:00.000Z",
      voucherFileId: "file-1",
      confirmationPassword: "current-password"
    });

    expect(projectFunding.lockFundingContext).toHaveBeenCalledWith(tx, "project-1");
    expect(projectFunding.allocateExecution).toHaveBeenCalledWith(tx, {
      projectId: "project-1",
      executionType: "payment_execution",
      executionId: "execution-1",
      businessType: "payment_request",
      businessId: "payment-1",
      amountCents: 30_000n,
      occurredAt: new Date("2026-06-22T00:00:00.000Z"),
      actorUserId: "cashier-1"
    });
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        actorUserId: "cashier-1",
        action: "payment.execution.record",
        businessType: "payment_request",
        businessId: "payment-1",
        metadata: expect.objectContaining({
          projectId: "project-1",
          paidAt: "2026-06-22T00:00:00.000Z",
          idempotencyKey: paymentExecutionCoordinates.idempotencyKey,
          payer: {
            paymentSubjectType: "our_company",
            companyEntityIdSnapshot: "company-1",
            companyEntityNameSnapshot: "建工智管建设有限公司",
            companyEntityCreditCodeSnapshot: "91310000TEST000001"
          },
          funding: expect.objectContaining({
            kind: "allocated",
            projectCashAmountCents: "30000",
            financingQuotaAmountCents: "0"
          })
        })
      })
    );
    expect(tx.paymentExecution.create.mock.invocationCallOrder[0]).toBeLessThan(
      projectFunding.allocateExecution.mock.invocationCallOrder[0]
    );
    expect(tx.settlement.findUnique.mock.invocationCallOrder[0]).toBeLessThan(
      fileAccess.assertFileHasNoBusinessBinding.mock.invocationCallOrder[0]
    );
    expect(
      fileAccess.assertFileHasNoBusinessBinding.mock.invocationCallOrder[0]
    ).toBeLessThan(
      tx.paymentExecution.create.mock.invocationCallOrder[0]
    );
    expect(projectFunding.allocateExecution.mock.invocationCallOrder[0]).toBeLessThan(
      audit.record.mock.invocationCallOrder[0]
    );
  });

  it("does not update payment, settlement, or audit when shared project funding is insufficient", async () => {
    projectFunding.allocateExecution.mockRejectedValue(
      new BadRequestException("项目可用资金不足，当前最多可实际支付 20000 分")
    );
    const payment = paymentExecutionRow();
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([payment])
        .mockResolvedValueOnce([{ id: "settlement-1" }]),
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue(payment),
        update: jest.fn()
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          status: "effective",
          payableAmountCents: 100_000n,
          paidAmountCents: 0n
        }),
        update: jest.fn()
      },
      paymentExecution: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: "execution-1",
          paymentRequestId: "payment-1",
          amountCents: 30_000n,
          paidAt: new Date("2026-06-22T00:00:00.000Z"),
          executedByUserId: "cashier-1",
          voucherFileId: "file-1"
        })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      audit as never,
      fileAccess as never,
      auth as never,
      undefined,
      undefined,
      projectFunding as never
    );

    await expect(
      paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "30000",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("项目可用资金不足，当前最多可实际支付 20000 分");

    expect(tx.paymentExecution.create).toHaveBeenCalledTimes(1);
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
    expect(tx.settlement.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("returns an exact payment execution receipt before password confirmation or project funding locks", async () => {
    projectFunding.allocateExecution.mockResolvedValue({
      kind: "replayed",
      projectCashAmountCents: 30_000n,
      financingQuotaAmountCents: 0n,
      allocations: [
        {
          sourceType: "project_cash",
          sourceId: null,
          amountCents: 30_000n
        }
      ]
    });
    const payment = paymentExecutionRow({
      status: "paid",
      paidAmountCents: 50_000n,
      updatedAt: new Date("2026-07-31T02:00:01.000Z")
    });
    const existingExecution = {
      id: "execution-1",
      idempotencyKey: paymentExecutionCoordinates.idempotencyKey,
      paymentRequestId: "payment-1",
      settlementId: "settlement-1",
      paymentSubjectType: "our_company",
      companyEntityIdSnapshot: "company-1",
      companyEntityNameSnapshot: "建工智管建设有限公司",
      companyEntityCreditCodeSnapshot: "91310000TEST000001",
      amountCents: 30_000n,
      paidAt: new Date("2026-06-22T00:00:00.000Z"),
      executedByUserId: "cashier-1",
      voucherFileId: "file-1"
    };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValueOnce([payment]),
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue(payment),
        update: jest.fn()
      },
      settlement: {
        findUnique: jest.fn(),
        update: jest.fn()
      },
      paymentExecution: {
        findFirst: jest.fn().mockResolvedValue(existingExecution),
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      audit as never,
      fileAccess as never,
      auth as never,
      undefined,
      undefined,
      projectFunding as never
    );

    await expect(
      paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "30000",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      })
    ).resolves.toEqual({
      ...existingExecution,
      amountCents: "30000"
    });

    expect(auth.confirmPassword).not.toHaveBeenCalled();
    expect(projectFunding.lockFundingContext).not.toHaveBeenCalled();
    expect(tx.paymentExecution.create).not.toHaveBeenCalled();
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
    expect(tx.settlement.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("normalizes an uppercase UUID to the canonical lowercase execution key", async () => {
    const { tx, prisma } = hardenedPaymentExecutionFixture();
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      audit as never,
      fileAccess as never,
      auth as never,
      undefined,
      undefined,
      projectFunding as never
    );

    await paymentService.recordExecution("FK-2026-012", "cashier-1", {
      ...paymentExecutionCoordinates,
      idempotencyKey:
        paymentExecutionCoordinates.idempotencyKey.toUpperCase(),
      amountCents: "30000",
      paidAt: "2026-06-22T00:00:00.000Z",
      voucherFileId: "file-1",
      confirmationPassword: "current-password"
    });

    expect(tx.paymentExecution.findUnique).toHaveBeenCalledWith({
      where: {
        idempotencyKey: paymentExecutionCoordinates.idempotencyKey
      }
    });
    expect(tx.paymentExecution.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        idempotencyKey: paymentExecutionCoordinates.idempotencyKey
      })
    });
  });

  it("rejects a reused payment execution idempotency key with different persisted facts before CAS", async () => {
    const existingExecution = {
      id: "execution-existing-1",
      idempotencyKey: paymentExecutionCoordinates.idempotencyKey,
      paymentRequestId: "payment-1",
      settlementId: "settlement-1",
      paymentSubjectType: "our_company",
      companyEntityIdSnapshot: "company-1",
      companyEntityNameSnapshot: "建工智管建设有限公司",
      companyEntityCreditCodeSnapshot: "91310000TEST000001",
      amountCents: 29_999n,
      paidAt: new Date("2026-06-22T00:00:00.000Z"),
      executedByUserId: "cashier-1",
      voucherFileId: "file-1"
    };
    const { tx, prisma } = hardenedPaymentExecutionFixture(
      { updatedAt: new Date("2026-07-31T02:00:01.000Z") },
      existingExecution
    );
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      audit as never,
      fileAccess as never,
      auth as never,
      undefined,
      undefined,
      projectFunding as never
    );

    await expect(
      paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "30000",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("该付款实付登记幂等键已绑定不同的持久事实");
    expect(tx.paymentExecution.create).not.toHaveBeenCalled();
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
    expect(fileAccess.assertFileHasNoBusinessBinding).not.toHaveBeenCalled();
  });

  it("rejects a stale payment execution CAS before binding the voucher or writing money", async () => {
    const { tx, prisma } = hardenedPaymentExecutionFixture({
      updatedAt: new Date("2026-07-31T02:00:01.000Z")
    });
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      audit as never,
      fileAccess as never,
      auth as never,
      undefined,
      undefined,
      projectFunding as never
    );

    await expect(
      paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "30000",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("付款申请已变化，请刷新后重试");
    expect(fileAccess.assertFileHasNoBusinessBinding).not.toHaveBeenCalled();
    expect(tx.paymentExecution.create).not.toHaveBeenCalled();
    expect(projectFunding.allocateExecution).not.toHaveBeenCalled();
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
    expect(tx.settlement.update).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it.each([
    ["inactive actor", false, ["finance_staff"], "当前付款登记账号不存在或已停用"],
    ["non-project finance actor", true, [], "只有当前项目财务人员可以登记实际付款"]
  ])(
    "fails closed for %s",
    async (_label, isActive, projectRoles, expectedMessage) => {
      const { tx, prisma } = hardenedPaymentExecutionFixture();
      tx.user.findUnique.mockResolvedValue({ id: "cashier-1", isActive });
      tx.projectMember.findMany.mockResolvedValue(
        projectRoles.map((positionKey) => ({ positionKey }))
      );
      const paymentService = paymentExecutionService(
        new PaymentAmountService(),
        prisma as never,
        audit as never,
        fileAccess as never,
        auth as never,
        undefined,
        undefined,
        projectFunding as never
      );

      await expect(
        paymentService.recordExecution("FK-2026-012", "cashier-1", {
          ...paymentExecutionCoordinates,
          amountCents: "30000",
          paidAt: "2026-06-22T00:00:00.000Z",
          voucherFileId: "file-1",
          confirmationPassword: "current-password"
        })
      ).rejects.toThrow(expectedMessage);
      expect(tx.paymentExecution.create).not.toHaveBeenCalled();
      expect(projectFunding.allocateExecution).not.toHaveBeenCalled();
      expect(audit.record).not.toHaveBeenCalled();
    }
  );

  it.each([
    [
      "non-company payment request",
      { paymentSubjectType: "affiliate" },
      "施工企业付款申请不得登记我方实际付款，请登记施工企业外部付款事实"
    ],
    [
      "incomplete company snapshot",
      { companyEntityCreditCodeSnapshot: null },
      "付款合同缺少完整的我方付款主体快照，请先补齐合同主体后重试"
    ]
  ])("rejects %s before execution writes", async (_label, overrides, message) => {
    const { tx, prisma } = hardenedPaymentExecutionFixture(overrides);
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      audit as never,
      fileAccess as never,
      auth as never,
      undefined,
      undefined,
      projectFunding as never
    );

    await expect(
      paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "30000",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow(message);
    expect(tx.paymentExecution.create).not.toHaveBeenCalled();
    expect(projectFunding.allocateExecution).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });

  it("rejects a voucher uploaded by a different actor after taking the unbound-file lock", async () => {
    const { tx, prisma } = hardenedPaymentExecutionFixture();
    fileAccess.assertFileHasNoBusinessBinding.mockResolvedValueOnce({
      id: "file-1",
      uploadedByUserId: "other-user",
      storageStatus: "active"
    });
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      audit as never,
      fileAccess as never,
      auth as never,
      undefined,
      undefined,
      projectFunding as never
    );

    await expect(
      paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "30000",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("付款凭证必须由当前登记人上传");
    expect(fileAccess.assertFileHasNoBusinessBinding).toHaveBeenCalledWith(
      tx,
      "file-1"
    );
    expect(tx.paymentExecution.create).not.toHaveBeenCalled();
  });

  it.each([
    ["file binding", undefined, projectFunding],
    ["project funding", fileAccess, undefined]
  ])("fails closed when the %s dependency is unavailable", async (_label, files, funding) => {
    const prisma = { $transaction: jest.fn() };
    const paymentService = new PaymentRequestService(
      new PaymentAmountService(),
      prisma as never,
      audit as never,
      files as never,
      auth as never,
      undefined,
      undefined,
      funding as never
    );

    await expect(
      paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "30000",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("付款实付登记依赖服务暂不可用，请稍后重试或联系管理员");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it.each(["P2002", "P2034"])(
    "returns only the exact committed winner after %s",
    async (code) => {
      const existingExecution = {
        id: "execution-winner-1",
        idempotencyKey: paymentExecutionCoordinates.idempotencyKey,
        paymentRequestId: "payment-1",
        settlementId: "settlement-1",
        paymentSubjectType: "our_company",
        companyEntityIdSnapshot: "company-1",
        companyEntityNameSnapshot: "建工智管建设有限公司",
        companyEntityCreditCodeSnapshot: "91310000TEST000001",
        amountCents: 30_000n,
        paidAt: new Date("2026-06-22T00:00:00.000Z"),
        executedByUserId: "cashier-1",
        voucherFileId: "file-1"
      };
      const prisma = concurrentPaymentExecutionPrisma(code, {
        paymentExecution: {
          findUnique: jest.fn().mockResolvedValue(existingExecution)
        },
        paymentRequest: {
          findFirst: jest.fn().mockResolvedValue({
            id: "payment-1",
            settlementId: "settlement-1",
            contractVersionId: "contract-version-1",
            paymentSubjectType: "our_company"
          })
        },
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: "company-1",
            companyEntityNameSnapshot: "建工智管建设有限公司",
            companyEntityCreditCodeSnapshot: "91310000TEST000001"
          })
        }
      });
      const paymentService = paymentExecutionService(
        new PaymentAmountService(),
        prisma as never,
        audit as never,
        fileAccess as never,
        auth as never,
        undefined,
        undefined,
        projectFunding as never
      );

      await expect(
        paymentService.recordExecution("FK-2026-012", "cashier-1", {
          ...paymentExecutionCoordinates,
          amountCents: "30000",
          paidAt: "2026-06-22T00:00:00.000Z",
          voucherFileId: "file-1",
          confirmationPassword: "current-password"
        })
      ).resolves.toEqual({
        ...existingExecution,
        amountCents: "30000"
      });
    }
  );

  it.each(["P2002", "P2034"])(
    "rejects a non-exact concurrent winner after %s",
    async (code) => {
      const prisma = concurrentPaymentExecutionPrisma(code, {
        paymentExecution: {
          findUnique: jest.fn().mockResolvedValue({
            id: "execution-winner-1",
            idempotencyKey: paymentExecutionCoordinates.idempotencyKey,
            paymentRequestId: "payment-1",
            settlementId: "settlement-1",
            paymentSubjectType: "our_company",
            companyEntityIdSnapshot: "company-1",
            companyEntityNameSnapshot: "建工智管建设有限公司",
            companyEntityCreditCodeSnapshot: "91310000TEST000001",
            amountCents: 30_001n,
            paidAt: new Date("2026-06-22T00:00:00.000Z"),
            executedByUserId: "cashier-1",
            voucherFileId: "file-1"
          })
        },
        paymentRequest: {
          findFirst: jest.fn().mockResolvedValue({
            id: "payment-1",
            settlementId: "settlement-1",
            contractVersionId: "contract-version-1",
            paymentSubjectType: "our_company"
          })
        },
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: "company-1",
            companyEntityNameSnapshot: "建工智管建设有限公司",
            companyEntityCreditCodeSnapshot: "91310000TEST000001"
          })
        }
      });
      const paymentService = paymentExecutionService(
        new PaymentAmountService(),
        prisma as never,
        audit as never,
        fileAccess as never,
        auth as never,
        undefined,
        undefined,
        projectFunding as never
      );

      await expect(
        paymentService.recordExecution("FK-2026-012", "cashier-1", {
          ...paymentExecutionCoordinates,
          amountCents: "30000",
          paidAt: "2026-06-22T00:00:00.000Z",
          voucherFileId: "file-1",
          confirmationPassword: "current-password"
        })
      ).rejects.toBeInstanceOf(ConflictException);
    }
  );

  it("rejects payment execution when the voucher cannot be bound", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([
        paymentExecutionRow({ paidAmountCents: 20_000n })
      ]),
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          status: "effective",
          payableAmountCents: 100_000n,
          paidAmountCents: 70_000n
        }),
        update: jest.fn()
      },
      paymentExecution: {
        create: jest.fn()
      },
      ...financingUsageUpdates()
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    fileAccess.assertFileHasNoBusinessBinding.mockRejectedValueOnce(
      new Error("Voucher already has a business binding")
    );
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      fileAccess as never,
      auth as never
    );

    await expect(
      paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "30000",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-other",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("Voucher already has a business binding");
    expect(fileAccess.assertFileHasNoBusinessBinding).toHaveBeenCalledWith(
      tx,
      "file-other"
    );
    expect(tx.paymentExecution.create).not.toHaveBeenCalled();
  });

  it("rejects settlement execution when contract-level allocations consumed the settlement capacity", async () => {
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          paymentExecutionRow({
            paidAmountCents: 0n
          })
        ])
        .mockResolvedValueOnce([{ id: "settlement-1" }]),
      paymentRequest: {
        findFirst: jest.fn(),
        update: jest.fn(),
        findUnique: jest.fn()
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          status: "effective",
          payableAmountCents: 100_000n,
          paidAmountCents: 40_000n
        }),
        update: jest.fn()
      },
      paymentExecutionAllocation: {
        findMany: jest.fn().mockResolvedValue([
          { amountCents: 40_000n }
        ])
      },
      paymentExecution: {
        create: jest.fn()
      },
      ...financingUsageUpdates()
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    await expect(
      paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "30000",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("实付金额超过结算剩余可付金额，当前最多可实付 200.00 元");

    expect(tx.paymentExecutionAllocation.findMany).toHaveBeenCalledWith({
      where: {
        settlementId: "settlement-1",
        allocationType: { in: ["contract_due_payment", "advance_deduction"] }
      },
      select: { amountCents: true }
    });
    expect(tx.paymentExecution.create).not.toHaveBeenCalled();
    expect(tx.settlement.update).not.toHaveBeenCalled();
  });

  it("rejects historical takeover settlement execution when takeover is no longer confirmed", async () => {
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          paymentExecutionRow({
            requestedAmountCents: 80_000n,
            approvedAmountCents: 80_000n,
            paidAmountCents: 0n
          })
        ])
        .mockResolvedValueOnce([{ id: "settlement-1" }]),
      paymentRequest: {
        findFirst: jest.fn(),
        update: jest.fn()
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          projectId: "project-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          status: "effective",
          payableAmountCents: 100_000n,
          paidAmountCents: 0n,
          sourceType: "historical_takeover",
          sourceTakeoverId: "takeover-1"
        }),
        update: jest.fn()
      },
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue({
          id: "takeover-1",
          takeoverStatus: "reviewing",
          historicalBalanceConfirmedAt: new Date("2026-07-01T00:00:00.000Z")
        })
      },
      paymentExecution: {
        create: jest.fn()
      },
      auditLog: {
        create: jest.fn()
      },
      ...financingUsageUpdates()
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    await expect(
      paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "80000",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("历史合同接管尚未主管确认，不能登记实付");

    expect(tx.contractTakeover.findUnique).toHaveBeenCalledWith({
      where: { contractVersionId: "contract-version-1" },
      select: {
        id: true,
        takeoverStatus: true,
        takeoverLevel: true,
        historicalBalanceConfirmedAt: true
      }
    });
    expect(tx.paymentExecution.create).not.toHaveBeenCalled();
    expect(tx.settlement.update).not.toHaveBeenCalled();
  });

  it("rejects payment execution when linked settlement is no longer payable", async () => {
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          paymentExecutionRow({
            requestedAmountCents: 80_000n,
            approvedAmountCents: 80_000n,
            paidAmountCents: 0n
          })
        ])
        .mockResolvedValueOnce([{ id: "settlement-1" }]),
      paymentRequest: {
        findFirst: jest.fn(),
        update: jest.fn()
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          status: "draft",
          payableAmountCents: 100_000n,
          paidAmountCents: 0n
        }),
        update: jest.fn()
      },
      paymentExecution: {
        create: jest.fn()
      },
      ...financingUsageUpdates()
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    await expect(
      paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "80000",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow(
      "当前结算不是已归档可付款状态，不能登记实付；请先核对结算归档或更正记录"
    );

    expect(tx.paymentExecution.create).not.toHaveBeenCalled();
    expect(tx.settlement.update).not.toHaveBeenCalled();
  });

  it("requires a handover before historical takeover settlement execution on a C-level takeover", async () => {
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          paymentExecutionRow({
            requestedAmountCents: 80_000n,
            approvedAmountCents: 80_000n,
            paidAmountCents: 0n
          })
        ])
        .mockResolvedValueOnce([{ id: "settlement-1" }]),
      paymentRequest: {
        findFirst: jest.fn(),
        update: jest.fn()
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          status: "effective",
          payableAmountCents: 100_000n,
          paidAmountCents: 0n
        }),
        update: jest.fn()
      },
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue({
          id: "takeover-1",
          takeoverStatus: "confirmed",
          takeoverLevel: "C",
          historicalBalanceConfirmedAt: new Date("2026-07-01T00:00:00.000Z")
        })
      },
      paymentExecution: {
        create: jest.fn()
      },
      auditLog: {
        create: jest.fn()
      },
      ...financingUsageUpdates()
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    await expect(
      paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "80000",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("请先完成接管分工登记");

    expect(tx.paymentExecution.create).not.toHaveBeenCalled();
    expect(tx.settlement.update).not.toHaveBeenCalled();
  });

  it("rechecks abnormal overpayment inside the execution lock path", async () => {
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          paymentExecutionRow({
            requestedAmountCents: 80_000n,
            approvedAmountCents: 80_000n,
            paidAmountCents: 0n
          })
        ])
        .mockResolvedValueOnce([{ id: "settlement-1" }]),
      paymentRequest: {
        findFirst: jest.fn(),
        update: jest.fn()
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          status: "effective",
          payableAmountCents: 100_000n,
          paidAmountCents: 0n
        }),
        update: jest.fn()
      },
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue({
          id: "takeover-1",
          takeoverStatus: "confirmed",
          takeoverLevel: "A",
          historicalBalanceConfirmedAt: new Date(
            "2026-07-01T00:00:00.000Z"
          )
        })
      },
      paymentExecution: {
        create: jest.fn()
      },
      ...financingUsageUpdates()
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    const balances = {
      assertNoAbnormalOverpayForContract: jest
        .fn()
        .mockRejectedValue(
          new BadRequestException(
            "历史接管存在尚未解除的异常超付，不能登记实付"
          )
        )
    };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      audit as never,
      undefined,
      auth as never,
      undefined,
      undefined,
      undefined,
      balances as never
    );

    await expect(
      paymentService.recordExecution(
        "FK-2026-012",
        "cashier-1",
        {
        ...paymentExecutionCoordinates,
          amountCents: "80000",
          paidAt: "2026-06-22T00:00:00.000Z",
          voucherFileId: "file-1",
          confirmationPassword: "current-password"
        }
      )
    ).rejects.toThrow(
      "历史接管存在尚未解除的异常超付，不能登记实付"
    );
    expect(
      balances.assertNoAbnormalOverpayForContract
    ).toHaveBeenCalledWith(tx, "contract-1", "登记实付");
    expect(tx.paymentExecution.create).not.toHaveBeenCalled();
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
  });

  it("records contract advance execution without touching settlement ledger", async () => {
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          paymentExecutionRow({
            id: "payment-advance-1",
            code: "FK-YF-2026-001",
            settlementId: null,
            sourceType: "contract_advance",
            requestedAmountCents: 100_000n,
            approvedAmountCents: 100_000n,
            paidAmountCents: 0n
          })
        ])
        .mockResolvedValueOnce([{ id: "contract-1" }]),
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-advance-1",
          code: "FK-YF-2026-001",
          settlementId: null,
          status: "approved_pending_payment",
          requestedAmountCents: 100_000n,
          approvedAmountCents: 100_000n,
          paidAmountCents: 0n
        }),
        update: jest.fn().mockResolvedValue({
          id: "payment-advance-1",
          status: "paid",
          paidAmountCents: 100_000n
        }),
        findUnique: jest.fn().mockResolvedValue({
          requestedAmountCents: 100_000n,
          approvedAmountCents: 100_000n,
          paidAmountCents: 100_000n
        })
      },
      settlement: {
        findUnique: jest.fn(),
        update: jest.fn()
      },
      paymentExecution: {
        create: jest.fn().mockResolvedValue({
          id: "execution-advance-1",
          paymentRequestId: "payment-advance-1",
          amountCents: 100_000n,
          voucherFileId: "file-1"
        })
      },
      auditLog: {
        create: jest.fn()
      },
      ...financingUsageUpdates()
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    const execution = await paymentService.recordExecution("FK-YF-2026-001", "cashier-1", {
        ...paymentExecutionCoordinates,
      amountCents: "100000",
      paidAt: "2026-07-03T00:00:00.000Z",
      voucherFileId: "file-1",
      confirmationPassword: "current-password"
    });

    expect(execution.id).toBe("execution-advance-1");
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(tx.$queryRaw.mock.invocationCallOrder[1]).toBeLessThan(
      tx.paymentRequest.update.mock.invocationCallOrder[0]
    );
    expect(tx.settlement.findUnique).not.toHaveBeenCalled();
    expect(tx.settlement.update).not.toHaveBeenCalled();
    expect(tx.paymentExecution.create).toHaveBeenCalledWith({
      data: {
        idempotencyKey: paymentExecutionCoordinates.idempotencyKey,
        paymentRequestId: "payment-advance-1",
        settlementId: null,
        paymentSubjectType: "our_company",
        companyEntityIdSnapshot: "company-1",
        companyEntityNameSnapshot: "建工智管建设有限公司",
        companyEntityCreditCodeSnapshot: "91310000TEST000001",
        amountCents: 100_000n,
        paidAt: new Date("2026-07-03T00:00:00.000Z"),
        executedByUserId: "cashier-1",
        voucherFileId: "file-1"
      }
    });
    expect(tx.paymentRequest.update).toHaveBeenCalledWith({
      where: { id: "payment-advance-1" },
      data: {
        paidAmountCents: 100_000n,
        status: "paid"
      }
    });
  });

  it("records allocation ledger rows for contract-level due payment executions", async () => {
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          paymentExecutionRow({
            id: "payment-due-1",
            code: "FK-HT-2026-001",
            settlementId: null,
            sourceType: "contract_due",
            requestedAmountCents: 70_000n,
            approvedAmountCents: 70_000n,
            paidAmountCents: 0n
          })
        ])
        .mockResolvedValueOnce([{ id: "contract-1" }])
        .mockResolvedValueOnce([{ id: "settlement-1" }, { id: "settlement-2" }]),
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-due-1",
          code: "FK-HT-2026-001",
          settlementId: null,
          sourceType: "contract_due",
          status: "approved_pending_payment",
          requestedAmountCents: 70_000n,
          approvedAmountCents: 70_000n,
          paidAmountCents: 0n
        }),
        update: jest.fn().mockResolvedValue({
          id: "payment-due-1",
          status: "paid",
          paidAmountCents: 50_000n
        }),
        findMany: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([]),
        findUnique: jest.fn().mockResolvedValue({
          requestedAmountCents: 70_000n,
          approvedAmountCents: 70_000n,
          paidAmountCents: 50_000n
        })
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-1",
            status: "effective",
            amountCents: 100_000n,
            paidAmountCents: 0n,
            contractVersionId: "contract-version-1",
            paymentTermsVersionId: "terms-v1",
            isFinal: false
          },
          {
            id: "settlement-2",
            status: "effective",
            amountCents: 80_000n,
            paidAmountCents: 0n,
            contractVersionId: "contract-version-1",
            paymentTermsVersionId: "terms-v1",
            isFinal: false
          }
        ]),
        findUnique: jest.fn(),
        update: jest.fn()
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "stage-progress",
            name: "进度款",
            paymentTermsVersionId: "terms-v1",
            stageType: "progress",
            basis: "current_settlement",
            ratioBps: 5000,
            fixedAmountCents: null,
            triggerAnchor: "settlement_effective",
            dueDays: 0,
            advanceDeductionMode: null,
            advanceDeductionRatioBps: null,
            advanceDeductionStartRatioBps: null
          }
        ])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([
          { settlementId: "settlement-1", confirmedAt: new Date("2026-07-01T00:00:00.000Z") },
          { settlementId: "settlement-2", confirmedAt: new Date("2026-07-02T00:00:00.000Z") }
        ])
      },
      paymentExecutionAllocation: {
        findMany: jest.fn().mockResolvedValue([
          { sourceRowId: "settlement-1:progress:0", amountCents: 30_000n }
        ]),
        createMany: jest.fn()
      },
      paymentExecution: {
        create: jest.fn().mockResolvedValue({
          id: "execution-due-1",
          paymentRequestId: "payment-due-1",
          amountCents: 50_000n,
          voucherFileId: "file-1"
        })
      },
      auditLog: {
        create: jest.fn()
      },
      ...financingUsageUpdates()
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    const execution = await paymentService.recordExecution("FK-HT-2026-001", "cashier-1", {
        ...paymentExecutionCoordinates,
      amountCents: "50000",
      paidAt: "2026-07-03T00:00:00.000Z",
      voucherFileId: "file-1",
      confirmationPassword: "current-password"
    });

    expect(execution.id).toBe("execution-due-1");
    expect(tx.settlement.findUnique).not.toHaveBeenCalled();
    expect(tx.settlement.update).not.toHaveBeenCalled();
    expect(tx.paymentExecutionAllocation.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          paymentExecutionId: "execution-due-1",
          paymentRequestId: "payment-due-1",
          projectId: "project-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          settlementId: "settlement-1",
          sourceType: "contract_due",
          allocationType: "contract_due_payment",
          sourceRowId: "settlement-1:progress:0",
          paymentTermsVersionId: "terms-v1",
          stageType: "progress",
          stageId: "stage-progress",
          stageName: "进度款",
          triggerAnchor: "settlement_effective",
          dueDays: 0,
          ratioBps: 5000,
          fixedAmountCents: null,
          sourceEffectiveAt: new Date("2026-07-01T00:00:00.000Z"),
          expectedPayableAt: new Date("2026-07-01T00:00:00.000Z"),
          sourcePayableAmountCents: 50_000n,
          allocationOrder: 0,
          createdByUserId: "cashier-1",
          amountCents: 20_000n
        }),
        expect.objectContaining({
          paymentExecutionId: "execution-due-1",
          paymentRequestId: "payment-due-1",
          projectId: "project-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          settlementId: "settlement-2",
          sourceType: "contract_due",
          allocationType: "contract_due_payment",
          sourceRowId: "settlement-2:progress:0",
          paymentTermsVersionId: "terms-v1",
          stageType: "progress",
          stageId: "stage-progress",
          stageName: "进度款",
          sourcePayableAmountCents: 40_000n,
          allocationOrder: 1,
          createdByUserId: "cashier-1",
          amountCents: 30_000n
        })
      ]
    });
  });

  it("inherits the frozen generic contract stage into the execution allocation", async () => {
    const effectiveAt = new Date("2026-06-01T00:00:00.000Z");
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          paymentExecutionRow({
            id: "payment-generic-1",
            code: "FK-TY-2026-001",
            settlementId: null,
            sourceType: "contract_due",
            paymentTermsVersionId: "terms-generic-1",
            paymentTermsStageId: "stage-generic-1",
            requestedAmountCents: 50_000n,
            approvedAmountCents: 50_000n,
            paidAmountCents: 0n
          })
        ])
        .mockResolvedValueOnce([{ id: "contract-1" }])
        .mockResolvedValueOnce([]),
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          amountCents: 200_000n,
          effectiveAt
        })
      },
      paymentTermsStage: {
        findUnique: jest.fn().mockResolvedValue({
          id: "stage-generic-1",
          paymentTermsVersionId: "terms-generic-1",
          name: "合同生效后付款",
          stageType: "progress",
          basis: "contract_amount",
          ratioBps: 5000,
          fixedAmountCents: null,
          triggerAnchor: "contract_effective",
          dueDays: 10
        })
      },
      settlement: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn()
      },
      paymentExecution: {
        create: jest.fn().mockResolvedValue({ id: "execution-generic-1" })
      },
      paymentExecutionAllocation: {
        createMany: jest.fn()
      },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-generic-1",
          projectId: "project-1"
        }),
        update: jest.fn().mockResolvedValue({
          id: "payment-generic-1",
          status: "paid",
          paidAmountCents: 50_000n
        }),
        findUnique: jest.fn().mockResolvedValue({
          requestedAmountCents: 50_000n,
          approvedAmountCents: 50_000n,
          paidAmountCents: 50_000n
        })
      },
      auditLog: { create: jest.fn() },
      ...financingUsageUpdates()
    };
    const prisma = { $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx))) };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    await paymentService.recordExecution("FK-TY-2026-001", "cashier-1", {
        ...paymentExecutionCoordinates,
      amountCents: "50000",
      paidAt: "2026-07-03T00:00:00.000Z",
      voucherFileId: "file-1",
      confirmationPassword: "current-password"
    });

    expect(tx.settlement.findMany).not.toHaveBeenCalled();
    expect(tx.paymentExecutionAllocation.createMany).toHaveBeenCalledWith({
      data: [{
        paymentExecutionId: "execution-generic-1",
        paymentRequestId: "payment-generic-1",
        projectId: "project-1",
        contractId: "contract-1",
        contractVersionId: "contract-version-1",
        settlementId: null,
        sourceType: "contract_due",
        allocationType: "contract_due_payment",
        sourceRowId: "contract:terms-generic-1:stage-generic-1",
        paymentTermsVersionId: "terms-generic-1",
        stageType: "progress",
        stageId: "stage-generic-1",
        stageName: "合同生效后付款",
        triggerAnchor: "contract_effective",
        dueDays: 10,
        ratioBps: 5000,
        fixedAmountCents: null,
        sourceEffectiveAt: effectiveAt,
        expectedPayableAt: new Date("2026-06-11T00:00:00.000Z"),
        sourcePayableAmountCents: 100_000n,
        amountCents: 50_000n,
        allocationOrder: 0,
        createdByUserId: "cashier-1"
      }]
    });
  });

  it("登记合同应付款实付时没有可分摊有效结算来源则拒绝", async () => {
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          paymentExecutionRow({
            id: "payment-due-1",
            code: "FK-HT-2026-NO-SOURCE",
            settlementId: null,
            sourceType: "contract_due",
            requestedAmountCents: 50_000n,
            approvedAmountCents: 50_000n,
            paidAmountCents: 0n
          })
        ])
        .mockResolvedValueOnce([{ id: "contract-1" }]),
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-due-1",
          code: "FK-HT-2026-NO-SOURCE",
          settlementId: null,
          sourceType: "contract_due",
          status: "approved_pending_payment",
          requestedAmountCents: 50_000n,
          approvedAmountCents: 50_000n,
          paidAmountCents: 0n
        }),
        update: jest.fn(),
        findUnique: jest.fn()
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(),
        update: jest.fn()
      },
      paymentExecution: {
        create: jest.fn().mockResolvedValue({
          id: "execution-due-1",
          paymentRequestId: "payment-due-1",
          amountCents: 50_000n,
          voucherFileId: "file-1"
        })
      },
      paymentExecutionAllocation: {
        createMany: jest.fn()
      },
      projectFinancingQuotaUsage: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    const result = paymentService.recordExecution(
      "FK-HT-2026-NO-SOURCE",
      "cashier-1",
      {
        ...paymentExecutionCoordinates,
        amountCents: "50000",
        paidAt: "2026-07-03T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      }
    );

    await expect(result).rejects.toBeInstanceOf(BadRequestException);
    await expect(result).rejects.toThrow(
      "未找到可分摊的有效结算来源，请先核对合同结算和历史期初结算"
    );
    expect(tx.paymentExecutionAllocation.createMany).not.toHaveBeenCalled();
  });

  it("allocates contract-level due execution to a historical initial settlement", async () => {
    const confirmedAt = new Date("2026-07-01T00:00:00.000Z");
    const historicalSettlement = {
      id: "settlement-history",
      status: "effective",
      amountCents: 100_000n,
      paidAmountCents: 40_000n,
      contractVersionId: "contract-version-1",
      paymentTermsVersionId: "terms-v1",
      isFinal: false,
      sourceType: "historical_takeover",
      sourceTakeoverId: "takeover-1"
    };
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          paymentExecutionRow({
            id: "payment-due-history",
            code: "FK-HT-HIS-ALLOC-001",
            settlementId: null,
            sourceType: "contract_due",
            requestedAmountCents: 50_000n,
            approvedAmountCents: 50_000n,
            paidAmountCents: 0n
          })
        ])
        .mockResolvedValueOnce([{ id: "contract-1" }])
        .mockResolvedValueOnce([{ id: "settlement-history" }]),
      contractTakeover: {
        findFirst: jest.fn().mockResolvedValue({
          id: "takeover-1",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          paymentTermsVersionId: "terms-v1",
          takeoverStatus: "confirmed",
          historicalBalanceConfirmedAt: confirmedAt,
          historicalSettledCents: BigInt(100_000),
          historicalApprovalPendingPaymentCents: BigInt(0),
          historicalApprovedPendingPaymentCents: BigInt(0),
          historicalPaidCents: BigInt(40_000),
          historicalProxyPaidCents: BigInt(0),
          historicalAdvancePaidCents: BigInt(0),
          historicalAdvanceDeductedCents: BigInt(0),
          otherConfirmedOccupancyCents: BigInt(0)
        })
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-version-1",
            amountCents: BigInt(1_000_000)
          }
        ])
      },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-due-history",
          code: "FK-HT-HIS-ALLOC-001",
          settlementId: null,
          sourceType: "contract_due",
          status: "approved_pending_payment",
          requestedAmountCents: 50_000n,
          approvedAmountCents: 50_000n,
          paidAmountCents: 0n
        }),
        update: jest.fn().mockResolvedValue({
          id: "payment-due-history",
          status: "paid",
          paidAmountCents: 50_000n
        }),
        findMany: jest
          .fn()
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([]),
        findUnique: jest.fn().mockResolvedValue({
          requestedAmountCents: 50_000n,
          approvedAmountCents: 50_000n,
          paidAmountCents: 50_000n
        })
      },
      settlement: {
        findMany: jest.fn((args: { select?: Record<string, boolean> }) =>
          Promise.resolve([
            Object.fromEntries(
              Object.entries(historicalSettlement).filter(
                ([key]) => !args.select || args.select[key] === true
              )
            )
          ])
        ),
        findUnique: jest.fn(),
        update: jest.fn()
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "stage-progress",
            name: "历史结算款",
            paymentTermsVersionId: "terms-v1",
            stageType: "progress",
            basis: "current_settlement",
            ratioBps: 10000,
            fixedAmountCents: null,
            triggerAnchor: "settlement_effective",
            dueDays: 0,
            advanceDeductionMode: null,
            advanceDeductionRatioBps: null,
            advanceDeductionStartRatioBps: null
          }
        ])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([])
      },
      paymentExecutionAllocation: {
        findMany: jest.fn().mockResolvedValue([]),
        createMany: jest.fn()
      },
      paymentExecution: {
        create: jest.fn().mockResolvedValue({
          id: "execution-history",
          paymentRequestId: "payment-due-history",
          amountCents: 50_000n,
          voucherFileId: "file-1"
        })
      },
      auditLog: {
        create: jest.fn()
      },
      projectProxyPayment: {
        findMany: jest.fn().mockResolvedValue([])
      },
      ...financingUsageUpdates()
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    const execution = await paymentService.recordExecution("FK-HT-HIS-ALLOC-001", "cashier-1", {
        ...paymentExecutionCoordinates,
      amountCents: "50000",
      paidAt: "2026-07-03T00:00:00.000Z",
      voucherFileId: "file-1",
      confirmationPassword: "current-password"
    });

    expect(execution.id).toBe("execution-history");
    expect(tx.paymentExecutionAllocation.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          paymentExecutionId: "execution-history",
          paymentRequestId: "payment-due-history",
          contractId: "contract-1",
          contractVersionId: "contract-version-1",
          settlementId: "settlement-history",
          allocationType: "contract_due_payment",
          sourceRowId: "settlement-history:progress:0",
          paymentTermsVersionId: "terms-v1",
          stageName: "历史结算款",
          sourceEffectiveAt: confirmedAt,
          expectedPayableAt: confirmedAt,
          sourcePayableAmountCents: 100_000n,
          amountCents: 50_000n
        })
      ]
    });
  });

  it("keeps contract-level execution allocations away from active settlement payment reservations", async () => {
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          paymentExecutionRow({
            id: "payment-due-2",
            code: "FK-HT-2026-002",
            settlementId: null,
            sourceType: "contract_due",
            requestedAmountCents: 30_000n,
            approvedAmountCents: 30_000n,
            paidAmountCents: 0n
          })
        ])
        .mockResolvedValueOnce([{ id: "contract-1" }])
        .mockResolvedValueOnce([{ id: "settlement-1" }, { id: "settlement-2" }]),
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-due-2",
          projectId: "project-1"
        }),
        update: jest.fn().mockResolvedValue({
          id: "payment-due-2",
          status: "paid",
          paidAmountCents: 30_000n
        }),
        findMany: jest.fn((args: { where?: { sourceType?: string } }) => {
          if (args.where?.sourceType === "settlement") {
            return Promise.resolve([
              {
                settlementId: "settlement-1",
                status: "approved_pending_payment",
                requestedAmountCents: 50_000n,
                approvedAmountCents: 50_000n,
                paidAmountCents: 0n
              }
            ]);
          }

          return Promise.resolve([]);
        }),
        findUnique: jest.fn().mockResolvedValue({
          requestedAmountCents: 30_000n,
          approvedAmountCents: 30_000n,
          paidAmountCents: 30_000n
        })
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-1",
            status: "effective",
            amountCents: 100_000n,
            paidAmountCents: 0n,
            contractVersionId: "contract-version-1",
            paymentTermsVersionId: "terms-v1",
            isFinal: false
          },
          {
            id: "settlement-2",
            status: "effective",
            amountCents: 80_000n,
            paidAmountCents: 0n,
            contractVersionId: "contract-version-1",
            paymentTermsVersionId: "terms-v1",
            isFinal: false
          }
        ]),
        findUnique: jest.fn(),
        update: jest.fn()
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "stage-progress",
            name: "进度款",
            paymentTermsVersionId: "terms-v1",
            stageType: "progress",
            basis: "current_settlement",
            ratioBps: 5000,
            fixedAmountCents: null,
            triggerAnchor: "settlement_effective",
            dueDays: 0,
            advanceDeductionMode: null,
            advanceDeductionRatioBps: null,
            advanceDeductionStartRatioBps: null
          }
        ])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([
          { settlementId: "settlement-1", confirmedAt: new Date("2026-07-01T00:00:00.000Z") },
          { settlementId: "settlement-2", confirmedAt: new Date("2026-07-02T00:00:00.000Z") }
        ])
      },
      paymentExecutionAllocation: {
        findMany: jest.fn().mockResolvedValue([]),
        createMany: jest.fn()
      },
      paymentExecution: {
        create: jest.fn().mockResolvedValue({
          id: "execution-due-2",
          paymentRequestId: "payment-due-2",
          amountCents: 30_000n,
          voucherFileId: "file-1"
        })
      },
      auditLog: {
        create: jest.fn()
      },
      ...financingUsageUpdates()
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    await paymentService.recordExecution("FK-HT-2026-002", "cashier-1", {
        ...paymentExecutionCoordinates,
      amountCents: "30000",
      paidAt: "2026-07-03T00:00:00.000Z",
      voucherFileId: "file-1",
      confirmationPassword: "current-password"
    });

    expect(tx.paymentExecutionAllocation.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          settlementId: "settlement-2",
          sourceRowId: "settlement-2:progress:0",
          allocationType: "contract_due_payment",
          amountCents: 30_000n
        })
      ]
    });
  });

  it("persists advance deduction ledger rows before contract-level execution allocations", async () => {
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([
          paymentExecutionRow({
            id: "payment-due-3",
            code: "FK-HT-2026-003",
            settlementId: null,
            sourceType: "contract_due",
            requestedAmountCents: 30_000n,
            approvedAmountCents: 30_000n,
            paidAmountCents: 0n
          })
        ])
        .mockResolvedValueOnce([{ id: "contract-1" }])
        .mockResolvedValueOnce([{ id: "settlement-1" }]),
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-due-3",
          projectId: "project-1"
        }),
        update: jest.fn().mockResolvedValue({
          id: "payment-due-3",
          status: "paid",
          paidAmountCents: 30_000n
        }),
        findMany: jest.fn((args: { where?: { sourceType?: string } }) => {
          if (args.where?.sourceType === "contract_advance") {
            return Promise.resolve([
              {
                paymentTermsVersionId: "terms-v1",
                status: "paid",
                requestedAmountCents: 50_000n,
                approvedAmountCents: 50_000n,
                paidAmountCents: 50_000n
              }
            ]);
          }

          return Promise.resolve([]);
        }),
        findUnique: jest.fn().mockResolvedValue({
          requestedAmountCents: 30_000n,
          approvedAmountCents: 30_000n,
          paidAmountCents: 30_000n
        })
      },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "settlement-1",
            status: "effective",
            amountCents: 100_000n,
            paidAmountCents: 0n,
            contractVersionId: "contract-version-1",
            paymentTermsVersionId: "terms-v1",
            isFinal: false
          }
        ]),
        findUnique: jest.fn(),
        update: jest.fn()
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "contract-version-1",
            amountCents: 1_000_000n
          }
        ])
      },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "stage-progress",
            name: "进度款",
            paymentTermsVersionId: "terms-v1",
            stageType: "progress",
            basis: "current_settlement",
            ratioBps: 8000,
            fixedAmountCents: null,
            triggerAnchor: "settlement_effective",
            dueDays: 0,
            advanceDeductionMode: null,
            advanceDeductionRatioBps: null,
            advanceDeductionStartRatioBps: null
          },
          {
            id: "stage-advance",
            name: "预付款",
            paymentTermsVersionId: "terms-v1",
            stageType: "advance",
            basis: "contract_amount",
            ratioBps: 1000,
            fixedAmountCents: null,
            triggerAnchor: "contract_effective",
            dueDays: 0,
            advanceDeductionMode: "per_settlement_ratio",
            advanceDeductionRatioBps: 2000,
            advanceDeductionStartRatioBps: null
          }
        ])
      },
      settlementArchiveFile: {
        findMany: jest.fn().mockResolvedValue([
          { settlementId: "settlement-1", confirmedAt: new Date("2026-07-01T00:00:00.000Z") }
        ])
      },
      paymentExecutionAllocation: {
        findMany: jest.fn().mockResolvedValue([]),
        createMany: jest.fn()
      },
      paymentExecution: {
        create: jest.fn().mockResolvedValue({
          id: "execution-due-3",
          paymentRequestId: "payment-due-3",
          amountCents: 30_000n,
          voucherFileId: "file-1"
        })
      },
      auditLog: {
        create: jest.fn()
      },
      ...financingUsageUpdates()
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    await paymentService.recordExecution("FK-HT-2026-003", "cashier-1", {
        ...paymentExecutionCoordinates,
      amountCents: "30000",
      paidAt: "2026-07-03T00:00:00.000Z",
      voucherFileId: "file-1",
      confirmationPassword: "current-password"
    });

    expect(tx.paymentExecutionAllocation.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          allocationType: "advance_deduction",
          sourceRowId: "settlement-1:progress:0",
          amountCents: 20_000n,
          allocationOrder: 0
        }),
        expect.objectContaining({
          allocationType: "contract_due_payment",
          sourceRowId: "settlement-1:progress:0",
          amountCents: 30_000n,
          allocationOrder: 1
        })
      ]
    });
  });

  it("records partial actual payment execution without completing payment", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([
        paymentExecutionRow({
          paidAmountCents: 10_000n
        })
      ]),
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          settlementId: "settlement-1",
          status: "approved_pending_payment",
          approvedAmountCents: 50_000n,
          paidAmountCents: 10_000n
        }),
        update: jest.fn().mockResolvedValue({
          id: "payment-1",
          status: "partially_paid",
          paidAmountCents: 30_000n
        }),
        findUnique: jest.fn().mockResolvedValue({
          requestedAmountCents: 50_000n,
          approvedAmountCents: 50_000n,
          paidAmountCents: 30_000n
        })
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          status: "effective",
          payableAmountCents: 100_000n,
          paidAmountCents: 10_000n
        }),
        update: jest.fn()
      },
      paymentExecution: {
        create: jest.fn().mockResolvedValue({ id: "execution-1" })
      },
      auditLog: {
        create: jest.fn()
      },
      ...financingUsageUpdates()
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    await paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
      amountCents: "20000",
      paidAt: "2026-06-22T00:00:00.000Z",
      voucherFileId: "file-1",
      confirmationPassword: "current-password"
    });

    expect(tx.paymentRequest.update).toHaveBeenCalledWith({
      where: { id: "payment-1" },
      data: {
        paidAmountCents: 30_000n,
        status: "partially_paid"
      }
    });
    expect(tx.settlement.update).toHaveBeenCalledWith({
      where: { id: "settlement-1" },
      data: {
        paidAmountCents: 30_000n,
        status: "partially_paid"
      }
    });
  });

  it("rejects actual payment execution before payment approval passes", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([
        paymentExecutionRow({
          status: "approval_pending",
          approvedAmountCents: null,
          paidAmountCents: 0n
        })
      ]),
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          settlementId: "settlement-1",
          status: "approval_pending",
          approvedAmountCents: null,
          paidAmountCents: 0n
        }),
        update: jest.fn()
      },
      settlement: {
        findUnique: jest.fn()
      },
      paymentExecution: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    await expect(
      paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "20000",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("当前付款申请还未批准，不能登记实付；请先完成付款审批");
    expect(tx.paymentExecution.create).not.toHaveBeenCalled();
  });

  it("rejects actual payment execution when payment request cannot be found", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      paymentExecution: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    await expect(
      paymentService.recordExecution("FK-2026-MISSING", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "20000",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("未找到付款申请，请刷新付款台账后重试");
    expect(tx.paymentExecution.create).not.toHaveBeenCalled();
  });

  it("rejects actual payment execution with a future paid date", async () => {
    const prisma = {
      $transaction: jest.fn()
    };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    await expect(
      paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "20000",
        paidAt: "2999-07-04T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("实付日期不能晚于当前时间");

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects actual payment execution with an invalid paid date", async () => {
    const prisma = {
      $transaction: jest.fn()
    };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    await expect(
      paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "20000",
        paidAt: "not-a-date",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("实付日期格式不正确，请重新选择实付日期");

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects actual payment execution above approved remaining amount", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([
        paymentExecutionRow({
          approvedAmountCents: 50_000n,
          paidAmountCents: 20_000n
        })
      ]),
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          settlementId: "settlement-1",
          status: "approved_pending_payment",
          approvedAmountCents: 50_000n,
          paidAmountCents: 20_000n
        }),
        update: jest.fn()
      },
      settlement: {
        findUnique: jest.fn()
      },
      paymentExecution: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    await expect(
      paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "30001",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("实付金额超过付款申请剩余可实付金额，当前最多可实付 300.00 元");
    expect(tx.paymentExecution.create).not.toHaveBeenCalled();
  });

  it("rejects actual payment execution when proxy payments consumed settlement capacity after approval", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([
        paymentExecutionRow({
          requestedAmountCents: 80_000n,
          approvedAmountCents: 80_000n,
          paidAmountCents: 0n
        })
      ]),
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          settlementId: "settlement-1",
          status: "approved_pending_payment",
          approvedAmountCents: 80_000n,
          requestedAmountCents: 80_000n,
          paidAmountCents: 0n
        }),
        update: jest.fn()
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue({
          id: "settlement-1",
          status: "effective",
          payableAmountCents: 100_000n,
          paidAmountCents: 0n
        })
      },
      projectProxyPayment: {
        findMany: jest.fn().mockResolvedValue([{ amountCents: BigInt(80_000) }])
      },
      paymentExecution: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    await expect(
      paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "80000",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("实付金额超过结算剩余可付金额，当前最多可实付 200.00 元");
    expect(tx.paymentExecution.create).not.toHaveBeenCalled();
  });

  it("rejects actual payment execution when linked settlement cannot be found", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([
        paymentExecutionRow({
          requestedAmountCents: 80_000n,
          approvedAmountCents: 80_000n,
          paidAmountCents: 0n
        })
      ]),
      paymentRequest: {
        update: jest.fn()
      },
      settlement: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      paymentExecution: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    await expect(
      paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "80000",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("未找到关联结算，请先核对结算归档记录");
    expect(tx.paymentExecution.create).not.toHaveBeenCalled();
  });

  it("rejects actual payment execution without positive amount and voucher file", async () => {
    const tx = {
      paymentRequest: {
        findFirst: jest.fn(),
        update: jest.fn()
      },
      settlement: {
        findUnique: jest.fn()
      },
      paymentExecution: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    const paymentService = paymentExecutionService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "0",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "",
        confirmationPassword: ""
      })
    ).rejects.toThrow("实付金额必须大于 0");
    expect(tx.paymentRequest.findFirst).not.toHaveBeenCalled();
  });

  it("rejects actual payment execution when payment record service is unavailable", async () => {
    const paymentService = paymentExecutionService(new PaymentAmountService());

    await expect(
      paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "10000",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("付款实付登记服务暂不可用，请稍后重试或联系管理员");
    expect(auth.confirmPassword).not.toHaveBeenCalled();
  });

  it("rejects actual payment execution without voucher file", async () => {
    const tx = {
      paymentRequest: {
        findFirst: jest.fn(),
        update: jest.fn()
      },
      settlement: {
        findUnique: jest.fn()
      },
      paymentExecution: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    const paymentService = paymentExecutionService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "10000",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("登记实付必须上传付款凭证");
    expect(tx.paymentRequest.findFirst).not.toHaveBeenCalled();
  });

  it("rejects actual payment execution with missing runtime fields", async () => {
    const tx = {
      paymentRequest: {
        findFirst: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    const paymentService = paymentExecutionService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: undefined as never,
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("实付金额必须大于 0");
    await expect(
      paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "10000",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: undefined as never,
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("登记实付必须上传付款凭证");
    expect(tx.paymentRequest.findFirst).not.toHaveBeenCalled();
  });

  it("rejects actual payment execution without second confirmation password", async () => {
    const tx = {
      paymentRequest: {
        findFirst: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    const paymentService = paymentExecutionService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "10000",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: ""
      })
    ).rejects.toThrow("登记实付需要当前登录密码确认");
    expect(tx.paymentRequest.findFirst).not.toHaveBeenCalled();
  });

  it("rejects actual payment execution when confirmation service is unavailable", async () => {
    const tx = {
      paymentRequest: {
        findFirst: jest.fn()
      },
      paymentExecution: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    const paymentService = paymentExecutionService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "10000",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: "current-password"
      })
    ).rejects.toThrow("登记实付确认服务暂不可用，请稍后重试或联系管理员");
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.paymentExecution.create).not.toHaveBeenCalled();
  });

  it("rejects actual payment execution when second confirmation fails", async () => {
    const tx = {
      paymentRequest: {
        findFirst: jest.fn()
      },
      paymentExecution: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(paymentExecutionGuardTx(tx)))
    };
    auth.confirmPassword.mockRejectedValue(new Error("当前密码不正确，请重新输入"));
    const paymentService = paymentExecutionService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    await expect(
      paymentService.recordExecution("FK-2026-012", "cashier-1", {
        ...paymentExecutionCoordinates,
        amountCents: "10000",
        paidAt: "2026-06-22T00:00:00.000Z",
        voucherFileId: "file-1",
        confirmationPassword: "wrong-password"
      })
    ).rejects.toThrow("当前密码不正确，请重新输入");
    expect(tx.paymentRequest.findFirst).not.toHaveBeenCalled();
    expect(tx.paymentExecution.create).not.toHaveBeenCalled();
  });

  it("records finance outflow after actual payment execution", async () => {
    const createdRecord = {
      id: "finance-record-1", projectId: "project-1", createdByUserId: "finance-1",
      direction: "outflow", amountCents: 30_000n, occurredAt: new Date("2026-06-22T00:00:00.000Z")
    };
    const tx = {
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "finance-position", projectId: "project-1" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "finance-position", key: "finance_accountant" }]) },
      businessEntrySubmissionSnapshot: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "snapshot-1", ...data }))
      },
      $queryRaw: jest.fn().mockResolvedValue([
        {
          id: "payment-1",
          projectId: "project-1",
          settlementId: "settlement-1",
          status: "paid",
          paidAmountCents: 50_000n
        }
      ]),
      financeRecord: {
        findMany: jest.fn().mockResolvedValue([
          { amountCents: 20_000n, projectId: "project-1" }
        ]),
        findUnique: jest.fn().mockResolvedValue(createdRecord),
        create: jest.fn().mockResolvedValue(createdRecord)
      },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    Reflect.set(paymentService, "businessEntry", new BusinessEntryTransactionService(
      createBusinessEntryDefinitionRegistry([PAYMENT_FINANCE_ENTRY_DEFINITION]),
      BUSINESS_ENTRY_TRANSACTION_REGISTRY,
      new PrismaBusinessEntrySnapshotStore({} as PrismaService, new AuditService())
    ));
    const record = await paymentService.recordFinance("FK-2026-012", "finance-1", {
      amountCents: "30000",
      occurredAt: "2026-06-22T00:00:00.000Z",
      confirmationPassword: "Current@123"
    });

    expect(record.id).toBe("finance-record-1");
    expect(record.amountCents).toBe("30000");
    expect(auth.confirmPassword).toHaveBeenCalledWith("finance-1", "Current@123");
    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(tx.financeRecord.create).toHaveBeenCalledWith({
      data: {
        projectId: "project-1",
        paymentRequestId: "payment-1",
        settlementId: "settlement-1",
        direction: "outflow",
        amountCents: 30_000n,
        occurredAt: new Date("2026-06-22T00:00:00.000Z"),
        createdByUserId: "finance-1"
      }
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: "finance-1",
        action: "payment.finance.record",
        businessType: "payment_request",
        businessId: "payment-1"
      })
    });
  });

  it("rejects finance record without current password confirmation", async () => {
    const tx = {
      $queryRaw: jest.fn(),
      financeRecord: {
        findMany: jest.fn(),
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    await expect(
      paymentService.recordFinance("FK-2026-012", "finance-1", {
        amountCents: "10000",
        occurredAt: "2026-06-22T00:00:00.000Z"
      } as never)
    ).rejects.toThrow("财务入账需要当前登录密码确认");
    expect(auth.confirmPassword).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.financeRecord.create).not.toHaveBeenCalled();
  });

  it("rejects finance record when finance record service is unavailable", async () => {
    const paymentService = new PaymentRequestService(
      new PaymentAmountService(),
      undefined,
      undefined,
      undefined,
      auth as never
    );

    await expect(
      paymentService.recordFinance("FK-2026-012", "finance-1", {
        amountCents: "10000",
        occurredAt: "2026-06-22T00:00:00.000Z",
        confirmationPassword: "Current@123"
      })
    ).rejects.toThrow("财务入账记录服务暂不可用，请稍后重试或联系管理员");
    expect(auth.confirmPassword).not.toHaveBeenCalled();
  });

  it("rejects finance record when confirmation service is unavailable", async () => {
    const tx = {
      $queryRaw: jest.fn(),
      financeRecord: {
        findMany: jest.fn(),
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.recordFinance("FK-2026-012", "finance-1", {
        amountCents: "10000",
        occurredAt: "2026-06-22T00:00:00.000Z",
        confirmationPassword: "Current@123"
      })
    ).rejects.toThrow("财务入账确认服务暂不可用，请稍后重试或联系管理员");
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.financeRecord.create).not.toHaveBeenCalled();
  });

  it("rejects finance record without positive amount", async () => {
    const prisma = {
      $transaction: jest.fn()
    };
    const paymentService = new PaymentRequestService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    await expect(
      paymentService.recordFinance("FK-2026-012", "finance-1", {
        amountCents: "0",
        occurredAt: "2026-06-22T00:00:00.000Z",
        confirmationPassword: "Current@123"
      })
    ).rejects.toThrow("财务入账金额必须大于 0");
    expect(auth.confirmPassword).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects finance record when payment request cannot be found", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      financeRecord: {
        findMany: jest.fn(),
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    await expect(
      paymentService.recordFinance("FK-2026-012", "finance-1", {
        amountCents: "10000",
        occurredAt: "2026-06-22T00:00:00.000Z",
        confirmationPassword: "Current@123"
      })
    ).rejects.toThrow("未找到付款申请，请刷新付款台账后重试");
    expect(tx.financeRecord.create).not.toHaveBeenCalled();
  });

  it("rejects finance record before actual payment execution", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([
        {
          id: "payment-1",
          status: "approved_pending_payment",
          paidAmountCents: 0n
        }
      ]),
      financeRecord: {
        findMany: jest.fn(),
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    await expect(
      paymentService.recordFinance("FK-2026-012", "finance-1", {
        amountCents: "10000",
        occurredAt: "2026-06-22T00:00:00.000Z",
        confirmationPassword: "Current@123"
      })
    ).rejects.toThrow("付款尚未登记实付，不能做财务入账");
    expect(tx.financeRecord.create).not.toHaveBeenCalled();
  });

  it("rejects finance record above unrecorded paid amount", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([
        {
          id: "payment-1",
          projectId: "project-1",
          settlementId: "settlement-1",
          status: "partially_paid",
          paidAmountCents: 50_000n
        }
      ]),
      financeRecord: {
        findMany: jest.fn().mockResolvedValue([
          { amountCents: 40_000n }
        ]),
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      undefined,
      auth as never
    );

    await expect(
      paymentService.recordFinance("FK-2026-012", "finance-1", {
        amountCents: "10001",
        occurredAt: "2026-06-22T00:00:00.000Z",
        confirmationPassword: "Current@123"
      })
    ).rejects.toThrow("财务入账金额超过未入账实付金额，当前最多可入账 100.00 元");
    expect(tx.financeRecord.create).not.toHaveBeenCalled();
  });

  it("records payment pdf document and archive after finance entry is complete", async () => {
    const tx = {
      $queryRaw: jest.fn(async (query: { strings?: readonly string[] }) => {
        const sql = query.strings?.join("?") ?? "";
        if (sql.includes("registered_payment_voucher_catalog")) return [{ state: "absent" }];
        if (sql.includes("receipt_non_receipt_file_binding")) return [];
        return [{ id: "file-1" }];
      }),
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          paidAmountCents: 50_000n
        })
      },
      financeRecord: {
        findMany: jest.fn().mockResolvedValue([
          { amountCents: 50_000n }
        ])
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          storageStatus: "active",
          uploadedByUserId: "finance-1",
          contentSha256: "a".repeat(64)
        })
      },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: "pdf-1",
          fileId: "file-1"
        })
      },
      archiveRecord: {
        create: jest.fn().mockResolvedValue({
          id: "archive-1",
          fileId: "file-1"
        })
      },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    const result = await paymentService.recordPdfArchive("FK-2026-012", "finance-1", {
      fileId: "file-1"
    });

    expect(result.pdfDocument.id).toBe("pdf-1");
    expect(result.archiveRecord.id).toBe("archive-1");
    expect(tx.pdfDocument.create).toHaveBeenCalledWith({
      data: {
        businessType: "payment_request",
        businessId: "payment-1",
        fileId: "file-1",
        templateKey: "payment_finance_archive"
      }
    });
    expect(tx.archiveRecord.create).toHaveBeenCalledWith({
      data: {
        businessType: "payment_request",
        businessId: "payment-1",
        fileId: "file-1",
        departmentScope: "finance"
      }
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: "finance-1",
        action: "payment.pdf_archive.record",
        businessType: "payment_request",
        businessId: "payment-1"
      })
    });
  });

  it("rejects payment pdf archive when archive service is unavailable", async () => {
    const paymentService = new PaymentRequestService(new PaymentAmountService());

    await expect(
      paymentService.recordPdfArchive("FK-2026-012", "finance-1", {
        fileId: "file-1"
      })
    ).rejects.toThrow("付款入账凭证 PDF 服务暂不可用，请稍后重试或联系管理员");
  });

  it("generates a payment PDF file and records its archive", async () => {
    const tx = {
      $queryRaw: jest.fn(async (query: { strings?: readonly string[] }) => {
        const sql = query.strings?.join("?") ?? "";
        if (sql.includes("registered_payment_voucher_catalog")) return [{ state: "absent" }];
        if (sql.includes("receipt_non_receipt_file_binding")) return [];
        return [{ id: "file-generated" }];
      }),
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          requestedAmountCents: 60_000n,
          approvedAmountCents: 50_000n,
          paidAmountCents: 50_000n
        })
      },
      financeRecord: {
        findMany: jest.fn().mockResolvedValue([{ amountCents: 50_000n }])
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-generated",
          storageStatus: "active",
          uploadedByUserId: "finance-1",
          contentSha256: "a".repeat(64)
        })
      },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({
          id: "pdf-1",
          fileId: "file-generated"
        })
      },
      archiveRecord: {
        create: jest.fn().mockResolvedValue({
          id: "archive-1",
          fileId: "file-generated"
        })
      },
      auditLog: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const files = {
      uploadPrivateFile: jest.fn().mockResolvedValue({ id: "file-generated" })
    };
    const paymentService = new PaymentRequestService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      files as never
    );

    const result = await paymentService.generatePdfArchive("FK-2026-012", "finance-1");

    expect(result.pdfDocument.id).toBe("pdf-1");
    expect(files.uploadPrivateFile).toHaveBeenCalledWith({
      originalName: "FK-2026-012-payment_finance_archive.pdf",
      mimeType: "application/pdf",
      sizeBytes: expect.any(Number),
      uploadedByUserId: "finance-1",
      buffer: expect.any(Buffer)
    });
    const uploadedBuffer = files.uploadPrivateFile.mock.calls[0][0].buffer as Buffer;
    const pdfText = uploadedBuffer.toString("ascii");
    expect(pdfText.slice(0, 8)).toBe("%PDF-1.4");
    expect(pdfText).toContain(pdfHexText("财务入账凭证单"));
    expect(pdfText).toContain(pdfHexText("凭证类型：财务入账凭证"));
    expect(pdfText).not.toContain(pdfHexText("payment_finance_archive"));
    expect(pdfText).toContain(pdfHexText("财务入账金额：500.00 元"));
    expect(pdfText).not.toContain("Payment Finance Archive");
    expect(pdfText).not.toContain("Finance Recorded Amount");
    expect(tx.pdfDocument.create).toHaveBeenCalledWith({
      data: {
        businessType: "payment_request",
        businessId: "payment-1",
        fileId: "file-generated",
        templateKey: "payment_finance_archive"
      }
    });
  });

  it("rejects payment PDF generation when file service is unavailable", async () => {
    const prisma = {
      $transaction: jest.fn()
    };
    const paymentService = new PaymentRequestService(
      new PaymentAmountService(),
      prisma as never
    );

    await expect(
      paymentService.generatePdfArchive("FK-2026-012", "finance-1")
    ).rejects.toThrow("付款入账凭证文件服务暂不可用，请稍后重试或联系管理员");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("rejects payment PDF generation when archive generation service is unavailable", async () => {
    const paymentService = new PaymentRequestService(new PaymentAmountService());

    await expect(
      paymentService.generatePdfArchive("FK-2026-012", "finance-1")
    ).rejects.toThrow("付款 PDF 生成服务暂不可用，请稍后重试或联系管理员");
  });

  it("rejects payment PDF generation when the PDF archive already exists", async () => {
    const tx = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          requestedAmountCents: 60_000n,
          approvedAmountCents: 50_000n,
          paidAmountCents: 50_000n
        })
      },
      financeRecord: {
        findMany: jest.fn().mockResolvedValue([{ amountCents: 50_000n }])
      },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue({ id: "pdf-existing" })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const files = {
      uploadPrivateFile: jest.fn()
    };
    const paymentService = new PaymentRequestService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      files as never
    );

    await expect(
      paymentService.generatePdfArchive("FK-2026-012", "finance-1")
    ).rejects.toThrow("财务入账凭证 PDF 已留存，不能重复生成");
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
  });

  it("rejects payment PDF generation when payment request cannot be found", async () => {
    const tx = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue(null)
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const files = {
      uploadPrivateFile: jest.fn()
    };
    const paymentService = new PaymentRequestService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      files as never
    );

    await expect(
      paymentService.generatePdfArchive("FK-2026-012", "finance-1")
    ).rejects.toThrow("未找到付款申请，请刷新付款台账后重试");
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
  });

  it("rejects payment PDF generation before finance entry covers paid amount", async () => {
    const tx = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          paidAmountCents: 50_000n
        })
      },
      financeRecord: {
        findMany: jest.fn().mockResolvedValue([{ amountCents: 20_000n }])
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const files = {
      uploadPrivateFile: jest.fn()
    };
    const paymentService = new PaymentRequestService(
      new PaymentAmountService(),
      prisma as never,
      undefined,
      files as never
    );

    await expect(
      paymentService.generatePdfArchive("FK-2026-012", "finance-1")
    ).rejects.toThrow("财务入账尚未覆盖全部实付金额，不能生成付款 PDF");
    expect(files.uploadPrivateFile).not.toHaveBeenCalled();
  });

  it("rejects payment pdf archive before finance entry covers paid amount", async () => {
    const tx = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          paidAmountCents: 50_000n
        })
      },
      financeRecord: {
        findMany: jest.fn().mockResolvedValue([
          { amountCents: 20_000n }
        ])
      },
      fileObject: {
        findUnique: jest.fn()
      },
      pdfDocument: {
        create: jest.fn()
      },
      archiveRecord: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.recordPdfArchive("FK-2026-012", "finance-1", {
        fileId: "file-1"
      })
    ).rejects.toThrow("财务入账尚未覆盖全部实付金额，不能登记入账凭证 PDF");
    expect(tx.pdfDocument.create).not.toHaveBeenCalled();
    expect(tx.archiveRecord.create).not.toHaveBeenCalled();
  });

  it("rejects payment pdf archive when payment request cannot be found", async () => {
    const tx = {
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      pdfDocument: {
        create: jest.fn()
      },
      archiveRecord: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.recordPdfArchive("FK-2026-012", "finance-1", {
        fileId: "file-1"
      })
    ).rejects.toThrow("未找到付款申请，请刷新付款台账后重试");
    expect(tx.pdfDocument.create).not.toHaveBeenCalled();
    expect(tx.archiveRecord.create).not.toHaveBeenCalled();
  });

  it("rejects payment pdf archive when archive file is missing", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          paidAmountCents: 50_000n
        })
      },
      financeRecord: {
        findMany: jest.fn().mockResolvedValue([
          { amountCents: 50_000n }
        ])
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue(null)
      },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn()
      },
      archiveRecord: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.recordPdfArchive("FK-2026-012", "finance-1", {
        fileId: "missing-file"
      })
    ).rejects.toThrow("未找到付款入账凭证文件，请重新上传后再登记");
    expect(tx.pdfDocument.create).not.toHaveBeenCalled();
    expect(tx.archiveRecord.create).not.toHaveBeenCalled();
  });

  it("rejects duplicate payment pdf archive for the same template", async () => {
    const tx = {
      $queryRaw: jest.fn(async (query: { strings?: readonly string[] }) => {
        const sql = query.strings?.join("?") ?? "";
        if (sql.includes("registered_payment_voucher_catalog")) return [{ state: "absent" }];
        if (sql.includes("receipt_non_receipt_file_binding")) return [];
        return [{ id: "file-1" }];
      }),
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          paidAmountCents: 50_000n
        })
      },
      financeRecord: {
        findMany: jest.fn().mockResolvedValue([
          { amountCents: 50_000n }
        ])
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          storageStatus: "active",
          uploadedByUserId: "finance-1",
          contentSha256: "a".repeat(64)
        })
      },
      pdfDocument: {
        findFirst: jest.fn().mockResolvedValue({
          id: "pdf-existing"
        }),
        create: jest.fn()
      },
      archiveRecord: {
        create: jest.fn()
      }
    };
    const prisma = {
      $transaction: jest.fn(async (callback) => callback(tx))
    };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.recordPdfArchive("FK-2026-012", "finance-1", {
        fileId: "file-1"
      })
    ).rejects.toThrow("财务入账凭证 PDF 已留存，不能重复登记");
    expect(tx.pdfDocument.create).not.toHaveBeenCalled();
    expect(tx.archiveRecord.create).not.toHaveBeenCalled();
  });

  it("lets the applicant remind an overdue in-progress payment approval", async () => {
    const lastActivityAt = new Date("2026-06-23T00:00:00.000Z");
    const now = new Date("2026-06-25T00:00:00.000Z"); // +48h, hits the default SLA
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          status: "approval_pending"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          applicantUserId: "applicant-1",
          status: "in_progress",
          currentNodeIndex: 0,
          updatedAt: lastActivityAt,
          frozenNodes: [
            { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
          ]
        })
      },
      approvalActionLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: "action-log-1", action: "remind" })
      },
      auditLog: {
        create: jest.fn()
      }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    const result = await paymentService.remindApproval("FK-2026-012", "applicant-1", now);

    expect(result.action).toBe("remind");
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: {
        approvalInstanceId: "approval-instance-1",
        action: "remind",
        actorUserId: "applicant-1"
      }
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: "applicant-1",
        action: "payment.approval.remind",
        businessType: "payment_request",
        businessId: "payment-1"
      })
    });
  });

  it("付款审批催办服务不可用时给出中文业务提示", async () => {
    const paymentService = new PaymentRequestService(new PaymentAmountService());

    await expect(
      paymentService.remindApproval("FK-2026-012", "applicant-1", new Date("2026-06-25T01:00:00.000Z"))
    ).rejects.toThrow("付款审批催办服务暂不可用，请稍后重试或联系管理员");
  });

  it("rejects a payment approval reminder before the SLA has elapsed", async () => {
    const lastActivityAt = new Date("2026-06-23T00:00:00.000Z");
    const now = new Date("2026-06-24T00:00:00.000Z"); // +24h, under the default 48h SLA
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          status: "approval_pending"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          applicantUserId: "applicant-1",
          status: "in_progress",
          currentNodeIndex: 0,
          updatedAt: lastActivityAt,
          frozenNodes: [
            { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
          ]
        })
      },
      approvalActionLog: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn()
      },
      auditLog: { create: jest.fn() }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.remindApproval("FK-2026-012", "applicant-1", now)
    ).rejects.toThrow("当前付款审批还未达到催办时间，请稍后再试");
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
  });

  it("rejects a payment approval reminder from a non-applicant", async () => {
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          status: "approval_pending"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          applicantUserId: "applicant-1",
          status: "in_progress",
          currentNodeIndex: 0,
          updatedAt: new Date("2026-06-23T00:00:00.000Z"),
          frozenNodes: [
            { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
          ]
        })
      },
      approvalActionLog: {
        findFirst: jest.fn(),
        create: jest.fn()
      },
      auditLog: { create: jest.fn() }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.remindApproval(
        "FK-2026-012",
        "intruder-1",
        new Date("2026-06-25T00:00:00.000Z")
      )
    ).rejects.toThrow("只有付款申请人可以催办审批");
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
  });

  it("rejects a payment approval reminder when payment request cannot be found", async () => {
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      approvalActionLog: {
        create: jest.fn()
      }
    };
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.remindApproval(
        "FK-2026-012",
        "applicant-1",
        new Date("2026-06-25T00:00:00.000Z")
      )
    ).rejects.toThrow("未找到付款申请，请刷新付款台账后重试");
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
  });

  it("rejects a payment approval reminder after payment leaves approval", async () => {
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          status: "approved_pending_payment"
        })
      },
      approvalInstance: {
        findFirst: jest.fn()
      },
      approvalActionLog: {
        create: jest.fn()
      }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.remindApproval(
        "FK-2026-012",
        "applicant-1",
        new Date("2026-06-25T00:00:00.000Z")
      )
    ).rejects.toThrow("当前付款申请已离开审批中，不能催办");
    expect(tx.approvalInstance.findFirst).not.toHaveBeenCalled();
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
  });

  it("rejects a payment approval reminder when approval instance cannot be found", async () => {
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          status: "approval_pending"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      approvalActionLog: {
        create: jest.fn()
      }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.remindApproval(
        "FK-2026-012",
        "applicant-1",
        new Date("2026-06-25T00:00:00.000Z")
      )
    ).rejects.toThrow("未找到进行中的付款审批，请刷新后重试");
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
  });

  it("lets the payment approval applicant withdraw before approval completes", async () => {
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      $queryRaw: jest.fn().mockResolvedValue([
        {
          id: "payment-1",
          code: "FK-2026-012",
          status: "approval_pending"
        }
      ]),
      paymentRequest: {
        update: jest.fn().mockResolvedValue({
          id: "payment-1",
          code: "FK-2026-012",
          status: "withdrawn"
        })
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          applicantUserId: "applicant-1",
          status: "in_progress"
        }),
        update: jest.fn()
      },
      approvalActionLog: {
        create: jest.fn()
      },
      auditLog: {
        create: jest.fn()
      },
      ...financingUsageUpdates()
    };
    attachApprovalSignatureFixture(tx);
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    const result = await paymentService.withdrawApproval("FK-2026-012", "applicant-1");

    expect(result.status).toBe("withdrawn");
    expect(tx.paymentRequest.update).toHaveBeenCalledWith({
      where: { id: "payment-1" },
      data: { status: "withdrawn" }
    });
    expect(tx.approvalInstance.update).toHaveBeenCalledWith({
      where: { id: "approval-instance-1" },
      data: { status: "withdrawn" }
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: {
        approvalInstanceId: "approval-instance-1",
        action: "withdraw",
        actorUserId: "applicant-1"
      }
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: "applicant-1",
        action: "payment.approval.withdraw",
        businessType: "payment_request",
        businessId: "payment-1"
      })
    });
  });

  it("付款审批撤回服务不可用时给出中文业务提示", async () => {
    const paymentService = new PaymentRequestService(new PaymentAmountService());

    await expect(
      paymentService.withdrawApproval("FK-2026-012", "applicant-1")
    ).rejects.toThrow("付款审批撤回服务暂不可用，请稍后重试或联系管理员");
  });

  it("rejects payment approval withdrawal from a non-applicant", async () => {
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      $queryRaw: jest.fn().mockResolvedValue([
        {
          id: "payment-1",
          code: "FK-2026-012",
          status: "approval_pending"
        }
      ]),
      paymentRequest: {
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue({
          id: "approval-instance-1",
          applicantUserId: "applicant-1",
          status: "in_progress"
        }),
        update: jest.fn()
      },
      approvalActionLog: { create: jest.fn() },
      auditLog: { create: jest.fn() }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.withdrawApproval("FK-2026-012", "other-user")
    ).rejects.toThrow("只有付款申请人可以撤回审批");
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
  });

  it("rejects payment approval withdrawal when payment request cannot be found", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      paymentRequest: {
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn(),
        update: jest.fn()
      }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.withdrawApproval("FK-2026-012", "applicant-1")
    ).rejects.toThrow("未找到付款申请，请刷新付款台账后重试");
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
    expect(tx.approvalInstance.findFirst).not.toHaveBeenCalled();
  });

  it("rejects payment approval withdrawal when approval instance cannot be found", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([
        {
          id: "payment-1",
          code: "FK-2026-012",
          status: "approval_pending"
        }
      ]),
      paymentRequest: {
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn().mockResolvedValue(null),
        update: jest.fn()
      }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.withdrawApproval("FK-2026-012", "applicant-1")
    ).rejects.toThrow("未找到进行中的付款审批，请刷新后重试");
    expect(tx.paymentRequest.update).not.toHaveBeenCalled();
    expect(tx.approvalInstance.update).not.toHaveBeenCalled();
  });

  it("rejects payment approval withdrawal once it has left approval_pending", async () => {
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      $queryRaw: jest.fn().mockResolvedValue([
        {
          id: "payment-1",
          code: "FK-2026-012",
          status: "approved_pending_payment"
        }
      ]),
      paymentRequest: {
        update: jest.fn()
      },
      approvalInstance: {
        findFirst: jest.fn(),
        update: jest.fn()
      },
      approvalActionLog: { create: jest.fn() },
      auditLog: { create: jest.fn() }
    };
    attachApprovalSignatureFixture(tx);
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(
      paymentService.withdrawApproval("FK-2026-012", "applicant-1")
    ).rejects.toThrow("当前付款申请已离开审批中，不能撤回");
    expect(tx.approvalInstance.findFirst).not.toHaveBeenCalled();
  });

  function returnedPaymentAbandonmentFixture(overrides: {
    paymentStatus?: string;
    actorUserId?: string;
    latestApprovalStatus?: string;
    returnAction?: object | null;
    executionCount?: number;
    allocationCount?: number;
    financeRecordCount?: number;
    pdfArchiveCount?: number;
    archiveCount?: number;
    usages?: Array<{ id: string; quotaId: string; projectId: string; amountCents: bigint; status: string }>;
    updateCount?: number;
  } = {}) {
    const updatedAt = new Date("2026-07-19T10:00:00.000Z");
    const payment = {
      ...paymentExecutionRow({ status: overrides.paymentStatus ?? "draft" }),
      updatedAt,
      abandonedAt: overrides.paymentStatus === "abandoned" ? updatedAt : null,
      abandonedByUserId: overrides.paymentStatus === "abandoned" ? "applicant-1" : null,
      abandonReason: overrides.paymentStatus === "abandoned" ? "已放弃" : null
    };
    const usages = overrides.usages ?? [];
    const tx = {
user: { findUnique: jest.fn(async ({where}: {where: {id: string}}) => ({ id: where.id, name: "原审批人乙", isActive: true })) },
      $queryRaw: jest
        .fn()
        .mockResolvedValueOnce([payment])
        .mockResolvedValueOnce([{
          id: "approval-instance-1",
          status: overrides.latestApprovalStatus ?? "returned_to_applicant",
          applicantUserId: overrides.actorUserId ?? "applicant-1"
        }])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]),
      paymentRequest: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce(payment)
          .mockResolvedValueOnce({ ...payment, status: "abandoned", abandonReason: "资料无法补齐" }),
        updateMany: jest.fn().mockResolvedValue({ count: overrides.updateCount ?? 1 })
      },
      approvalActionLog: {
        findFirst: jest.fn().mockResolvedValue(
          overrides.returnAction === undefined ? { id: "return-action-1" } : overrides.returnAction
        ),
        create: jest.fn()
      },
      paymentExecution: { count: jest.fn().mockResolvedValue(overrides.executionCount ?? 0) },
      paymentExecutionAllocation: { count: jest.fn().mockResolvedValue(overrides.allocationCount ?? 0) },
      financeRecord: { count: jest.fn().mockResolvedValue(overrides.financeRecordCount ?? 0) },
      pdfDocument: { count: jest.fn().mockResolvedValue(overrides.pdfArchiveCount ?? 0) },
      archiveRecord: { count: jest.fn().mockResolvedValue(overrides.archiveCount ?? 0) },
      projectFinancingQuotaUsage: {
        findMany: jest.fn().mockResolvedValue(usages),
        update: jest.fn().mockResolvedValue({}),
        create: jest.fn().mockResolvedValue({})
      },
      auditLog: { create: jest.fn() }
    };
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    return {
      tx,
      service: new PaymentRequestService(new PaymentAmountService(), prisma as never),
      input: { expectedUpdatedAt: updatedAt.toISOString(), reason: "资料无法补齐" }
    };
  }

  it("abandons only the latest returned payment approval and keeps the approval instance history", async () => {
    const { tx, service: paymentService, input } = returnedPaymentAbandonmentFixture();

    const result = await paymentService.abandonReturnedRequest("payment-1", "applicant-1", input);

    expect(result).toMatchObject({ status: "abandoned", abandonReason: "资料无法补齐" });
    expect(tx.paymentRequest.updateMany).toHaveBeenCalledWith({
      where: {
        id: "payment-1",
        status: "draft",
        updatedAt: new Date(input.expectedUpdatedAt),
        abandonedAt: null
      },
      data: expect.objectContaining({
        status: "abandoned",
        abandonedByUserId: "applicant-1",
        abandonReason: "资料无法补齐"
      })
    });
    expect(tx.approvalActionLog.create).toHaveBeenCalledWith({
      data: {
        approvalInstanceId: "approval-instance-1",
        action: "abandon_application",
        actorUserId: "applicant-1",
        comment: "资料无法补齐"
      }
    });
    expect(tx.projectFinancingQuotaUsage.update).not.toHaveBeenCalled();
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: "payment.request.abandon" })
    });
  });

  it("releases an abnormal residual occupied financing usage exactly once", async () => {
    const usage = {
      id: "usage-1",
      quotaId: "quota-1",
      projectId: "project-1",
      amountCents: 12_000n,
      status: "occupied"
    };
    const { tx, service: paymentService, input } = returnedPaymentAbandonmentFixture({ usages: [usage] });

    await paymentService.abandonReturnedRequest("payment-1", "applicant-1", input);

    expect(tx.projectFinancingQuotaUsage.update).toHaveBeenCalledTimes(1);
    expect(tx.projectFinancingQuotaUsage.update).toHaveBeenCalledWith({
      where: { id: "usage-1" },
      data: { status: "released" }
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: "payment.financing_quota.release.abandonment" })
    });
  });

  it("is idempotent after payment abandonment without releasing quota or writing history again", async () => {
    const { tx, service: paymentService, input } = returnedPaymentAbandonmentFixture({
      paymentStatus: "abandoned"
    });

    const result = await paymentService.abandonReturnedRequest("payment-1", "applicant-1", input);

    expect(result.status).toBe("abandoned");
    expect(tx.paymentRequest.updateMany).not.toHaveBeenCalled();
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
    expect(tx.projectFinancingQuotaUsage.findMany).not.toHaveBeenCalled();
  });

  it("does not expose an idempotent abandonment result to another user", async () => {
    const { tx, service: paymentService, input } = returnedPaymentAbandonmentFixture({
      paymentStatus: "abandoned"
    });

    await expect(
      paymentService.abandonReturnedRequest("payment-1", "other-user", input)
    ).rejects.toThrow("只有当前付款申请人可以查看放弃结果");
    expect(tx.paymentRequest.updateMany).not.toHaveBeenCalled();
    expect(tx.approvalActionLog.create).not.toHaveBeenCalled();
  });

  it.each([
    "approved_pending_payment",
    "partially_paid",
    "paid",
    "approval_rejected",
    "rejected",
    "withdrawn"
  ])(
    "rejects abandonment from terminal or formal payment status %s",
    async (paymentStatus) => {
      const { tx, service: paymentService, input } = returnedPaymentAbandonmentFixture({ paymentStatus });

      await expect(
        paymentService.abandonReturnedRequest("payment-1", "applicant-1", input)
      ).rejects.toThrow("当前付款申请不是退回待修改状态，不能放弃申请");
      expect(tx.paymentRequest.updateMany).not.toHaveBeenCalled();
    }
  );

  it("rejects payment abandonment by anyone except the latest approval applicant", async () => {
    const { tx, service: paymentService, input } = returnedPaymentAbandonmentFixture({
      actorUserId: "applicant-1"
    });

    await expect(
      paymentService.abandonReturnedRequest("payment-1", "other-user", input)
    ).rejects.toThrow("只有当前付款申请人可以放弃申请");
    expect(tx.paymentRequest.updateMany).not.toHaveBeenCalled();
  });

  it.each([
    ["实际付款或付款凭证", { executionCount: 1 }],
    ["实付分摊记录", { allocationCount: 1 }],
    ["财务入账记录", { financeRecordCount: 1 }],
    ["PDF 归档", { pdfArchiveCount: 1 }],
    ["业务归档记录", { archiveCount: 1 }]
  ] as const)("blocks abandonment when the payment has %s", async (message, blocker) => {
    const { tx, service: paymentService, input } = returnedPaymentAbandonmentFixture(blocker);

    await expect(
      paymentService.abandonReturnedRequest("payment-1", "applicant-1", input)
    ).rejects.toThrow(message);
    expect(tx.paymentRequest.updateMany).not.toHaveBeenCalled();
  });

  it("blocks abandonment when financing quota has already become used", async () => {
    const { tx, service: paymentService, input } = returnedPaymentAbandonmentFixture({
      usages: [{
        id: "usage-used",
        quotaId: "quota-1",
        projectId: "project-1",
        amountCents: 1_000n,
        status: "used"
      }]
    });

    await expect(
      paymentService.abandonReturnedRequest("payment-1", "applicant-1", input)
    ).rejects.toThrow("付款申请已有融资额度转为实付使用，不能放弃申请");
    expect(tx.paymentRequest.updateMany).not.toHaveBeenCalled();
  });

  it("uses expectedUpdatedAt as a CAS guard", async () => {
    const { tx, service: paymentService, input } = returnedPaymentAbandonmentFixture();

    await expect(
      paymentService.abandonReturnedRequest("payment-1", "applicant-1", {
        ...input,
        expectedUpdatedAt: "2026-07-19T10:00:01.000Z"
      })
    ).rejects.toThrow("付款申请已被更新，请刷新后重试");
    expect(tx.paymentRequest.updateMany).not.toHaveBeenCalled();
  });

  it("blocks ordinary contract-due payment until the settlement mode is confirmed", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "effective",
          amountCents: 100_000n,
          effectiveAt: new Date("2026-07-01T00:00:00.000Z"),
          settlementMode: null,
          settlementModeConfirmedAt: null
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          contractTypeKey: "generic_contract"
        })
      },
      paymentTermsVersion: { findFirst: jest.fn() },
      paymentTermsStage: { findUnique: jest.fn() },
      paymentRequest: { create: jest.fn() }
    };
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(paymentService.create({
      sourceType: "contract_due",
      contractVersionId: "contract-version-1",
      paymentTermsStageId: "stage-1",
      code: "FK-HT-MODE-001",
      requestedAmountCents: "10000"
    } as never)).rejects.toThrow("合同结算方式尚未由合同部主管确认");

    expect(tx.paymentTermsVersion.findFirst).not.toHaveBeenCalled();
    expect(tx.paymentRequest.create).not.toHaveBeenCalled();
  });

  it("rejects contract-due payment for a confirmed settlement-required contract", async () => {
    const tx = {
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-version-1",
          contractId: "contract-1",
          status: "effective",
          amountCents: 100_000n,
          effectiveAt: new Date("2026-07-01T00:00:00.000Z"),
          settlementMode: "settlement_required",
          settlementModeConfirmedAt: new Date("2026-07-27T00:00:00.000Z")
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "project-1",
          contractTypeKey: "generic_contract"
        })
      },
      paymentTermsVersion: { findFirst: jest.fn() },
      paymentTermsStage: { findUnique: jest.fn() },
      paymentRequest: { create: jest.fn() }
    };
    const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
    const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

    await expect(paymentService.create({
      sourceType: "contract_due",
      contractVersionId: "contract-version-1",
      paymentTermsStageId: "stage-1",
      code: "FK-HT-MODE-002",
      requestedAmountCents: "10000"
    } as never)).rejects.toThrow("该合同已确认需要结算");

    expect(tx.paymentTermsVersion.findFirst).not.toHaveBeenCalled();
    expect(tx.paymentRequest.create).not.toHaveBeenCalled();
  });

  it("requires the latest returned/rejected/withdrawn approval instance and its matching action", async () => {
    const noReturned = returnedPaymentAbandonmentFixture({ latestApprovalStatus: "in_progress" });
    await expect(
      noReturned.service.abandonReturnedRequest("payment-1", "applicant-1", noReturned.input)
    ).rejects.toThrow("付款申请没有有效的退回待修改审批记录，不能放弃申请");

    const noAction = returnedPaymentAbandonmentFixture({ returnAction: null });
    await expect(
      noAction.service.abandonReturnedRequest("payment-1", "applicant-1", noAction.input)
    ).rejects.toThrow("付款申请缺少退回审批动作记录，不能放弃申请");
  });

  describe("lightweight contract_advance without PaymentTermsStage (#559)", () => {
    function buildStageLessAdvanceTx(overrides: {
      contractTypeKey?: string;
      settlementMode?: string | null;
      amountCents?: bigint;
      amountYuan?: Prisma.Decimal | null;
      amountLimitType?: string;
      numericProtocolVersion?: number;
      draftData?: unknown;
      existingPayments?: Array<{
        id: string;
        sourceType: string;
        status: string;
        requestedAmountCents: bigint;
        approvedAmountCents: bigint | null;
        paidAmountCents: bigint;
        remainingWithdrawnCents?: bigint | null;
      }>;
      effectiveSignedChangeYuan?: string | null;
    } = {}) {
      const existingPayments = overrides.existingPayments ?? [];
      const tx = {
        $queryRaw: jest.fn((query: TemplateStringsArray | { strings?: readonly string[] }) => {
          const sql = Array.isArray(query)
            ? query.join(" ")
            : "strings" in query
              ? (query.strings ?? []).join(" ")
              : "";
          if (sql.includes("jg_read_effective_contract_change_amount_v1")) {
            return Promise.resolve(
              overrides.effectiveSignedChangeYuan !== undefined
                ? [{ effectiveAmountYuan: overrides.effectiveSignedChangeYuan }]
                : []
            );
          }
          return Promise.resolve([{ id: "contract-1" }]);
        }),
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-version-v2",
            contractId: "contract-1",
            status: "effective",
            amountCents: overrides.amountCents ?? 100_000_000n,
            amountYuan:
              overrides.amountYuan === undefined
                ? new Prisma.Decimal("1000000.0000")
                : overrides.amountYuan,
            amountLimitType: overrides.amountLimitType ?? "capped",
            numericProtocolVersion: overrides.numericProtocolVersion ?? 2,
            draftData: overrides.draftData ?? null,
            effectiveAt: new Date("2026-12-01T00:00:00.000Z"),
            settlementMode: overrides.settlementMode ?? "settlement_required",
            signingSubjectType: "our_company"
          })
        },
        contractTakeover: {
          findUnique: jest.fn().mockResolvedValue(null),
          findFirst: jest.fn().mockResolvedValue(null)
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-1",
            projectId: "project-1",
            contractTypeKey: overrides.contractTypeKey ?? "material_purchase",
            voidedAt: null
          })
        },
        paymentTermsVersion: {
          findFirst: jest.fn().mockResolvedValue({
            id: "terms-v2",
            contractId: "contract-1",
            contractVersionId: "contract-version-v2",
            status: "effective",
            originalText: "签合同后 5 日内付 20% 备料预付款，后续结算扣回"
          })
        },
        paymentTermsStage: {
          findMany: jest.fn().mockResolvedValue([])
        },
        paymentRequest: {
          findMany: jest.fn().mockResolvedValue(existingPayments),
          create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
            id: "payment-advance-v2",
            ...data
          }))
        }
      };
      return tx;
    }

    it("creates a stage-less contract_advance with required matter/explanation and allows >30% while staying within contract total", async () => {
      const tx = buildStageLessAdvanceTx();
      const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
      const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

      const created = await paymentService.create({
        sourceType: "contract_advance",
        contractVersionId: "contract-version-v2",
        code: "FK-YF-V2-001",
        requestedAmountCents: "35000000", // 35% of ¥1,000,000 -> allowed (soft red warning, not blocked)
        paymentMatter: "首批钢材备料预付款",
        amountCalculationExplanation: "按双方约定先付 35% 备料款，后续结算抵扣"
      } as never);

      expect(created.code).toBe("FK-YF-V2-001");
      expect(tx.paymentRequest.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          sourceType: "contract_advance",
          requestedAmountCents: 35_000_000n,
          paymentMatter: "首批钢材备料预付款",
          amountCalculationExplanation: "按双方约定先付 35% 备料款，后续结算抵扣"
        })
      });
    });

    it("requires paymentMatter and amountCalculationExplanation for stage-less contract_advance", async () => {
      const tx = buildStageLessAdvanceTx();
      const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
      const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

      await expect(
        paymentService.create({
          sourceType: "contract_advance",
          contractVersionId: "contract-version-v2",
          code: "FK-YF-V2-002",
          requestedAmountCents: "10000000"
        } as never)
      ).rejects.toThrow("合同预付款须填写本次付款事项和金额计算说明");
      expect(tx.paymentRequest.create).not.toHaveBeenCalled();
    });

    it("rejects stage-less contract_advance on direct_payment contracts", async () => {
      const tx = buildStageLessAdvanceTx({
        contractTypeKey: "generic_contract",
        settlementMode: "direct_payment"
      });
      const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
      const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

      await expect(
        paymentService.create({
          sourceType: "contract_advance",
          contractVersionId: "contract-version-v2",
          code: "FK-YF-V2-003",
          requestedAmountCents: "10000000",
          paymentMatter: "预付",
          amountCalculationExplanation: "说明"
        } as never)
      ).rejects.toThrow("按合同直接付款的合同请从「按合同付款约定直接付款」发起");
      expect(tx.paymentRequest.create).not.toHaveBeenCalled();
    });

    it("enforces effective contract total (including negative signed changes) on stage-less contract_advance", async () => {
      const tx = buildStageLessAdvanceTx({
        effectiveSignedChangeYuan: "500000.0000", // shrank from 1M to 500k
        existingPayments: [
          {
            id: "pay-old",
            sourceType: "contract_advance",
            status: "paid",
            requestedAmountCents: 30_000_000n,
            approvedAmountCents: 30_000_000n,
            paidAmountCents: 30_000_000n
          }
        ]
      });
      const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
      const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

      await expect(
        paymentService.create({
          sourceType: "contract_advance",
          contractVersionId: "contract-version-v2",
          code: "FK-YF-V2-004",
          requestedAmountCents: "20000001", // 200,000.01 > remaining 200,000.00
          paymentMatter: "第二笔预付",
          amountCalculationExplanation: "超有效合同总额测试"
        } as never)
      ).rejects.toThrow("合同预付款超过有效合同可申请总额，当前最多可申请 200,000.00 元");
      expect(tx.paymentRequest.create).not.toHaveBeenCalled();
    });

    it("blocks open-ended V2 contract (null amountYuan) without fixed advanceLimitYuan and allows within fixed cap (#627)", async () => {
      const txNoCap = buildStageLessAdvanceTx({
        amountCents: 0n,
        amountYuan: null,
        amountLimitType: "unlimited"
      });
      const prismaNoCap = { $transaction: jest.fn(async (callback) => callback(txNoCap)) };
      const serviceNoCap = new PaymentRequestService(new PaymentAmountService(), prismaNoCap as never);

      await expect(
        serviceNoCap.create({
          sourceType: "contract_advance",
          contractVersionId: "contract-version-v2",
          code: "FK-YF-V2-OPEN-BLK",
          requestedAmountCents: "80000000",
          paymentMatter: "敞口框架合同备料预付款",
          amountCalculationExplanation: "未约定固定预付款上限拦截验证"
        } as never)
      ).rejects.toThrow("无固定总价合同未约定固定预付款上限，禁止发起合同预付款申请");
      expect(txNoCap.paymentRequest.create).not.toHaveBeenCalled();

      const txWithCap = buildStageLessAdvanceTx({
        amountCents: 0n,
        amountYuan: null,
        amountLimitType: "unlimited",
        draftData: { simpleForm: { amountNature: "uncapped", amountYuan: null, advanceLimitYuan: 1000000 } }
      });
      const prismaWithCap = { $transaction: jest.fn(async (callback) => callback(txWithCap)) };
      const serviceWithCap = new PaymentRequestService(new PaymentAmountService(), prismaWithCap as never);

      const created = await serviceWithCap.create({
        sourceType: "contract_advance",
        contractVersionId: "contract-version-v2",
        code: "FK-YF-V2-OPEN",
        requestedAmountCents: "80000000",
        paymentMatter: "敞口框架合同备料预付款",
        amountCalculationExplanation: "约定固定预付款上限 100 万元内预付 80 万元"
      } as never);

      expect(created.code).toBe("FK-YF-V2-OPEN");
      expect(txWithCap.paymentRequest.create).toHaveBeenCalledTimes(1);
    });
  });

  describe("ordinary payment parallel approval by default", () => {
    const buildSettlementCreateTx = (contractTypeKey: string) => {
      const cashPool = projectCashPoolTables();
      const tx = {
        ...cashPool.tables,
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            id: "contract-1",
            projectId: "project-1",
            contractTypeKey
          })
        },
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            signingSubjectType: "our_company"
          })
        },
        settlement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "settlement-1",
            projectId: "project-1",
            contractId: "contract-1",
            contractVersionId: "contract-version-1",
            paymentTermsVersionId: "terms-version-1",
            status: "effective",
            payableAmountCents: 100_000n,
            paidAmountCents: 0n
          })
        },
        paymentRequest: {
          findMany: jest
            .fn()
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce(cashPool.projectPayments),
          create: jest.fn().mockResolvedValue({
            id: "payment-par-1",
            projectId: "project-1",
            settlementId: "settlement-1",
            sourceType: "settlement",
            contractId: "contract-1",
            contractVersionId: "contract-version-1",
            paymentTermsVersionId: "terms-version-1",
            code: "FK-PAR-001",
            requestedAmountCents: 10_000n,
            approvedAmountCents: null,
            paidAmountCents: 0n
          })
        },
        approvalInstance: {
          create: jest.fn().mockResolvedValue({ id: "round-parallel-1" })
        },
        auditLog: {
          create: jest.fn().mockResolvedValue({})
        },
        $queryRaw: jest
          .fn()
          .mockResolvedValueOnce([{ id: "contract-1" }])
          .mockResolvedValueOnce([{ id: "settlement-1" }])
          .mockResolvedValueOnce([{ id: "project-1", isActive: true, name: "签批人甲" }])
      };
      attachApprovalSignatureFixture(tx);
      return tx;
    };

    it("freezes 6 parallel approval nodes for newly created general-contract payment requests", async () => {
      const tx = buildSettlementCreateTx("labor_subcontract");
      mockConfiguredApprovalAssignments(tx);
      const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
      const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

      await paymentService.create(
        {
          settlementId: "settlement-1",
          code: "FK-PAR-001",
          requestedAmountCents: "10000"
        },
        "applicant-1"
      );

      const createdRound = tx.approvalInstance.create.mock.calls[0][0].data;
      expect(isSerialApprovalRound(createdRound.frozenNodes)).toBe(true);
      expect(createdRound.frozenNodes).toEqual(
        ordinaryPaymentSerialNodes([
          { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
          { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"] },
          { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] },
          { name: "财务主管", mode: "any", roleKeys: ["finance_director"] },
          { name: "副总经理", mode: "any", roleKeys: ["deputy_general_manager"] },
          { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
        ])
      );
    });

    it("upgrades a returned legacy serial draft to a fresh parallel round on reviseAndSubmit", async () => {
      const updatedAt = new Date("2026-07-31T01:00:00.000Z");
      const draft = {
        id: "payment-legacy-rev",
        code: "FK-LEGACY-REV",
        projectId: "project-1",
        contractId: "contract-1",
        contractVersionId: "contract-version-1",
        paymentTermsVersionId: "terms-version-1",
        paymentTermsStageId: null,
        settlementId: "settlement-1",
        signedSettlementId: null,
        affiliateContractFactId: null,
        affiliateContractLedgerId: null,
        affiliateSettlementFactId: null,
        sourceType: "settlement",
        contractDueBasis: null,
        paymentSubjectType: "our_company",
        status: "draft",
        requestedAmountCents: 10_000n,
        approvedAmountCents: null,
        paidAmountCents: 0n,
        paymentMatter: "原付款事由",
        amountCalculationExplanation: "原计算说明",
        updatedAt
      };
      const base = buildSettlementCreateTx("labor_subcontract");
      const legacySerialNodes = [
        { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"] },
        { name: "项目经理", mode: "any", roleKeys: ["project_manager"] }
      ];
      const tx = {
        ...base,
        $queryRaw: jest.fn((query: Prisma.Sql | TemplateStringsArray) => {
          const sql = "sql" in query ? query.sql : query.join("");
          if (sql.includes("WITH members AS MATERIALIZED")) {
            return Promise.resolve([
              { projectId: "project-1", userId: "manager-1", roleKey: "project_manager", userIsActive: true }
            ]);
          }
          if (sql.includes('SELECT up."userId", p."key" AS "roleKey" FROM "UserPosition" up')) {
            return Promise.resolve([
              { userId: "comp-1", roleKey: "comprehensive_director" },
              { userId: "mat-1", roleKey: "material_director" },
              { userId: "fin-1", roleKey: "finance_director" },
              { userId: "con-1", roleKey: "contract_director" },
              { userId: "dgm-1", roleKey: "deputy_general_manager" },
              { userId: "chair-1", roleKey: "chairman" }
            ]);
          }
          if (sql.includes('FROM "PaymentRequest"')) return Promise.resolve([{ id: draft.id }]);
          if (sql.includes('FROM "ApprovalInstance"')) return Promise.resolve([{ id: "legacy-round-1" }]);
          return Promise.resolve([{ id: "project-1", isActive: true, name: "签批人甲" }]);
        }),
        paymentRequest: {
          ...base.paymentRequest,
          findUnique: jest.fn().mockResolvedValue(draft),
          update: jest.fn().mockResolvedValue({ ...draft, status: "approval_pending", requestedAmountCents: 8_000n })
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "legacy-round-1",
            status: "returned_to_applicant",
            applicantUserId: "applicant-1",
            frozenNodes: legacySerialNodes
          }),
          count: jest.fn().mockResolvedValue(0),
          create: jest.fn().mockResolvedValue({ id: "parallel-round-2" })
        },
        approvalActionLog: {
          findFirst: jest.fn().mockResolvedValue({ id: "return-action-1" })
        },
        paymentExecution: {
          findFirst: jest.fn().mockResolvedValue(null)
        },
        projectFinancingQuotaUsage: {
          findMany: jest.fn().mockResolvedValue([])
        },
        auditLog: { create: jest.fn().mockResolvedValue({}) }
      };
      const prisma = { $transaction: jest.fn(async (callback) => callback(tx)) };
      const paymentService = new PaymentRequestService(new PaymentAmountService(), prisma as never);

      await paymentService.reviseAndSubmit(draft.id, "applicant-1", {
        expectedUpdatedAt: updatedAt.toISOString(),
        requestedAmountCents: "8000",
        paymentMatter: "修改后付款事由"
      });

      expect(tx.approvalInstance.create).toHaveBeenCalledTimes(1);
      const frozen = tx.approvalInstance.create.mock.calls[0][0].data.frozenNodes;
      expect(isSerialApprovalRound(frozen)).toBe(true);
      expect(frozen).toHaveLength(6);
    });

    it("supports out-of-order parallel approval and completes when the last remaining duty approves", async () => {
      const parallelNodes = ordinaryPaymentParallelNodes([
        { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"] },
        { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
        { name: "财务", mode: "any", roleKeys: ["finance_director"] },
        { name: "合同部主管", mode: "any", roleKeys: ["contract_director"] },
        { name: "副总经理", mode: "any", roleKeys: ["deputy_general_manager"] },
        { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
      ]);
      const basePayment = {
        ...paymentReviewPaymentVersion,
        id: "payment-par-1",
        code: "FK-PAR-002",
        projectId: "project-1",
        sourceType: "settlement",
        status: "approval_pending",
        requestedAmountCents: 50_000n,
        paymentSubjectType: "our_company",
        signingSubjectType: "our_company",
        companyEntityIdSnapshot: "company-1",
        companyEntityNameSnapshot: "建工总公司",
        companyEntityCreditCodeSnapshot: "91310000TEST000001"
      };
      const buildTx = (frozenNodes: unknown[], currentNodeIndex: number, roleKey: string, isGlobal: boolean) => {
        const tx = {
          user: {
            findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({
              id: where.id,
              name: "审批人",
              isActive: true
            }))
          },
          paymentRequest: {
            findFirst: jest.fn().mockResolvedValue(basePayment),
            findUnique: jest.fn().mockResolvedValue({ ...basePayment, contractVersionId: null }),
            update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
              ...basePayment,
              ...data
            }))
          },
          approvalInstance: {
            findMany: jest.fn().mockResolvedValue([{
              ...paymentReviewApprovalVersion,
              id: "approval-instance-1",
              applicantUserId: "applicant-1",
              currentNodeIndex,
              frozenNodes
            }]),
            update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
              ...paymentReviewApprovalVersion,
              id: "approval-instance-1",
              applicantUserId: "applicant-1",
              ...data
            }))
          },
          approvalActionLog: {
            create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
              id: "action-1",
              createdAt: new Date("2026-07-31T01:02:00.000Z"),
              ...data
            }))
          },
          auditLog: { create: jest.fn().mockResolvedValue({}) },
          userPosition: {
            findMany: jest.fn().mockResolvedValue(
              isGlobal ? [{ positionId: `pos-${roleKey}`, projectId: null }] : []
            )
          },
          projectMember: {
            findMany: jest.fn().mockResolvedValue(isGlobal ? [] : [{ positionKey: roleKey }])
          },
          position: {
            findMany: jest.fn().mockResolvedValue(isGlobal ? [{ id: `pos-${roleKey}`, key: roleKey }] : [])
          },
          ...financingUsageUpdates()
        };
        attachApprovalSignatureFixture(tx);
        return tx;
      };

      // Step 1: chairman (duty index 5) approves BEFORE index 0
      const txFirst = buildTx(parallelNodes, 0, "chairman", true);
      const serviceFirst = new PaymentRequestService(
        new PaymentAmountService(),
        { $transaction: jest.fn(async (cb) => cb(txFirst)) } as never
      );
      const firstResult = await serviceFirst.reviewApproval("FK-PAR-002", "chairman-1", {
        ...paymentReviewCoordinates,
        expectedNodeIndex: 5,
        decision: "approve"
      });
      expect(firstResult.status).toBe("approval_pending");
      expect(txFirst.approvalInstance.update).toHaveBeenCalledWith({
        where: { id: "approval-instance-1" },
        data: expect.objectContaining({
          currentNodeIndex: 0,
          status: "in_progress"
        })
      });
      expect(txFirst.approvalActionLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: "approve",
          approvedRoleKey: "chairman",
          metadata: expect.objectContaining({ ordinaryPaymentDutyIndex: 5 })
        })
      });

      // Step 2: only duty index 0 remains; comprehensive_director approves last and completes the flow
      const almostDoneNodes = parallelNodes.map((node, idx) =>
        idx === 0 ? node : { ...node, approvedRoleKeys: [node.roleKeys[0]] }
      );
      const txLast = buildTx(almostDoneNodes, 0, "comprehensive_director", true);
      const serviceLast = new PaymentRequestService(
        new PaymentAmountService(),
        { $transaction: jest.fn(async (cb) => cb(txLast)) } as never
      );
      const lastResult = await serviceLast.reviewApproval("FK-PAR-002", "comp-1", {
        ...paymentReviewCoordinates,
        expectedNodeIndex: 0,
        decision: "approve"
      });
      expect(lastResult.status).toBe("approved_pending_payment");
      expect(txLast.paymentRequest.update).toHaveBeenCalledWith({
        where: { id: "payment-par-1" },
        data: { status: "approved_pending_payment", approvedAmountCents: 50_000n }
      });
      expect(txLast.approvalInstance.update).toHaveBeenCalledWith({
        where: { id: "approval-instance-1" },
        data: expect.objectContaining({
          currentNodeIndex: 6,
          status: "approved"
        })
      });

      // Parallel guardrails: reject_previous & approvedAmountCents adjustment & transferApproval are blocked; reject converts to return_to_applicant draft
      const txGuard = buildTx(parallelNodes, 0, "chairman", true);
      const serviceGuard = new PaymentRequestService(
        new PaymentAmountService(),
        { $transaction: jest.fn(async (cb) => cb(txGuard)) } as never
      );
      await expect(
        serviceGuard.reviewApproval("FK-PAR-002", "chairman-1", {
          ...paymentReviewCoordinates,
          expectedNodeIndex: 5,
          decision: "reject_previous",
          comment: "尝试退回上一节点"
        })
      ).rejects.toThrow("并联审批只能退回原申请人修改");
      await expect(
        serviceGuard.reviewApproval("FK-PAR-002", "chairman-1", {
          ...paymentReviewCoordinates,
          expectedNodeIndex: 5,
          decision: "approve",
          approvedAmountCents: "40000"
        })
      ).rejects.toThrow("付款审批中不能修改金额，请退回原申请人修改后重提");
      const rejectedToDraft = await serviceGuard.reviewApproval("FK-PAR-002", "chairman-1", {
        ...paymentReviewCoordinates,
        expectedNodeIndex: 5,
        decision: "reject",
        comment: "请核对付款明细"
      });
      expect(rejectedToDraft.status).toBe("draft");
      expect(txGuard.approvalInstance.update).toHaveBeenCalledWith({
        where: { id: "approval-instance-1" },
        data: { status: "returned_to_applicant" }
      });

      const txTransfer = {
        ...buildTx(parallelNodes, 0, "chairman", true),
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            ...paymentReviewApprovalVersion,
            id: "approval-instance-1",
            applicantUserId: "applicant-1",
            currentNodeIndex: 0,
            frozenNodes: parallelNodes
          })
        }
      };
      const serviceTransfer = new PaymentRequestService(
        new PaymentAmountService(),
        { $transaction: jest.fn(async (cb) => cb(txTransfer)) } as never
      );
      await expect(
        serviceTransfer.transferApproval("FK-PAR-002", "chairman-1", { toUserId: "other-user" })
      ).rejects.toThrow("并联付款审批需按当前职责办理，原转审入口不支持该轮审批");
    });

    it("requires expectedApprovalInstanceId when withdrawing a parallel payment round and moves payment to draft", async () => {
      const parallelNodes = ordinaryPaymentParallelNodes([
        { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"] },
        { name: "项目经理", mode: "any", roleKeys: ["project_manager"] }
      ]);
      const buildWithdrawTx = () => ({
        user: { findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({ id: where.id, name: "申请人", isActive: true })) },
        $queryRaw: jest.fn().mockResolvedValue([{ id: "payment-par-w", code: "FK-PAR-W", status: "approval_pending" }]),
        paymentRequest: {
          update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
            id: "payment-par-w",
            code: "FK-PAR-W",
            ...data
          }))
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: "parallel-round-w",
            applicantUserId: "applicant-1",
            status: "in_progress",
            frozenNodes: parallelNodes
          }),
          update: jest.fn().mockResolvedValue({})
        },
        approvalActionLog: { create: jest.fn().mockResolvedValue({}) },
        auditLog: { create: jest.fn().mockResolvedValue({}) },
        ...financingUsageUpdates()
      });

      const txMissing = buildWithdrawTx();
      const serviceMissing = new PaymentRequestService(
        new PaymentAmountService(),
        { $transaction: jest.fn(async (cb) => cb(txMissing)) } as never
      );
      await expect(
        serviceMissing.withdrawApproval("FK-PAR-W", "applicant-1")
      ).rejects.toThrow("付款审批轮次已变化，请刷新详情后重新确认撤回");

      const txOk = buildWithdrawTx();
      const serviceOk = new PaymentRequestService(
        new PaymentAmountService(),
        { $transaction: jest.fn(async (cb) => cb(txOk)) } as never
      );
      const withdrawn = await serviceOk.withdrawApproval("FK-PAR-W", "applicant-1", "parallel-round-w");
      expect(withdrawn.status).toBe("draft");
      expect(txOk.paymentRequest.update).toHaveBeenCalledWith({
        where: { id: "payment-par-w" },
        data: { status: "draft" }
      });
      expect(txOk.approvalInstance.update).toHaveBeenCalledWith({
        where: { id: "parallel-round-w" },
        data: { status: "withdrawn" }
      });
    });

    it("enforces expectedApprovalInstanceId, optional reason, and before-first-approval guard on serialV1 payment withdrawal and re-allows on a fresh resubmitted round", async () => {
      const freshSerialNodes = [
        { name: "综合部主管", mode: "any", roleKeys: ["comprehensive_director"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" },
        { name: "项目经理", mode: "any", roleKeys: ["project_manager"], approvedRoleKeys: [], protocolVersion: 1, executionMode: "serial" }
      ];
      const buildSerialWithdrawTx = (overrides: {
        instanceId?: string;
        currentNodeIndex?: number;
        frozenNodes?: unknown;
        approveLog?: { id: string; action: string } | null;
      } = {}) => ({
        user: { findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({ id: where.id, name: "申请人", isActive: true })) },
        $queryRaw: jest.fn().mockResolvedValue([{ id: "payment-serial-w", code: "FK-SER-W", status: "approval_pending" }]),
        paymentRequest: {
          findUnique: jest.fn().mockResolvedValue({ paymentPlanId: null }),
          update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => ({
            id: "payment-serial-w",
            code: "FK-SER-W",
            ...data
          }))
        },
        approvalInstance: {
          findFirst: jest.fn().mockResolvedValue({
            id: overrides.instanceId ?? "serial-round-1",
            applicantUserId: "applicant-1",
            status: "in_progress",
            currentNodeIndex: overrides.currentNodeIndex ?? 0,
            frozenNodes: overrides.frozenNodes ?? freshSerialNodes
          }),
          update: jest.fn().mockResolvedValue({})
        },
        approvalActionLog: {
          findFirst: jest.fn().mockResolvedValue(overrides.approveLog ?? null),
          create: jest.fn().mockResolvedValue({})
        },
        auditLog: { create: jest.fn().mockResolvedValue({}) },
        ...financingUsageUpdates()
      });

      // Missing expectedApprovalInstanceId on serialV1 -> 409
      const txMissingId = buildSerialWithdrawTx();
      const svcMissingId = new PaymentRequestService(
        new PaymentAmountService(),
        { $transaction: jest.fn(async (cb) => cb(txMissingId)) } as never
      );
      await expect(
        svcMissingId.withdrawApproval("FK-SER-W", "applicant-1")
      ).rejects.toThrow("付款审批轮次已变化，请刷新详情后重新确认撤回");

      // After first approver approved -> 409 blocked
      const txApproved = buildSerialWithdrawTx({
        currentNodeIndex: 1,
        frozenNodes: [
          { ...freshSerialNodes[0], approvedRoleKeys: ["comprehensive_director"] },
          freshSerialNodes[1]
        ],
        approveLog: { id: "log-app-1", action: "approve" }
      });
      const svcApproved = new PaymentRequestService(
        new PaymentAmountService(),
        { $transaction: jest.fn(async (cb) => cb(txApproved)) } as never
      );
      await expect(
        svcApproved.withdrawApproval("FK-SER-W", "applicant-1", "serial-round-1")
      ).rejects.toThrow("已有审批人同意，当前不可自行撤回，请联系后续审批人退回");
      expect(txApproved.paymentRequest.update).not.toHaveBeenCalled();

      // Before first approval (fresh round / or new resubmitted round serial-round-2) -> succeeds without reason
      const txFreshRound2 = buildSerialWithdrawTx({ instanceId: "serial-round-2" });
      const svcFreshRound2 = new PaymentRequestService(
        new PaymentAmountService(),
        { $transaction: jest.fn(async (cb) => cb(txFreshRound2)) } as never
      );
      const withdrawn = await svcFreshRound2.withdrawApproval("FK-SER-W", "applicant-1", "serial-round-2");
      expect(withdrawn.status).toBe("draft");
      expect(txFreshRound2.approvalInstance.update).toHaveBeenCalledWith({
        where: { id: "serial-round-2" },
        data: { status: "withdrawn" }
      });
    });

    it("returns HTTP 400/409 exceptions instead of raw 500 for draft settlement, half-filled paymentMatter, and missing paymentTermsVersionId (P0-13)", async () => {
      const amount = new PaymentAmountService();
      const service = new PaymentRequestService(amount);
      expect(() => service.assertSettlementEffective("draft" as never)).toThrow(
        expect.objectContaining({ status: 409 })
      );

      const signedTx = {
        signedContractSettlement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "ss-1",
            projectId: "proj-1",
            contractId: "c-1",
            contractKind: "inside",
            state: "draft"
          })
        }
      };
      const signedService = new PaymentRequestService(amount, {
        $transaction: jest.fn(async (cb) => cb(signedTx))
      } as never);
      await expect(
        signedService.create({
          sourceType: "signed_settlement",
          signedSettlementId: "ss-1",
          code: "FK-DRAFT-SS",
          requestedAmountCents: "10000"
        })
      ).rejects.toMatchObject({ status: 409 });

      const halfMatterTx = {
        signedContractSettlement: {
          findUnique: jest.fn().mockResolvedValue({
            id: "ss-2",
            projectId: "proj-1",
            contractId: "c-1",
            contractKind: "inside",
            state: "confirmed"
          })
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            projectId: "proj-1",
            contractTypeKey: "material_purchase",
            voidedAt: null
          })
        },
        contractVersion: {
          findFirst: jest.fn().mockResolvedValue({
            id: "cv-1",
            signingSubjectType: "our_company",
            draftData: {}
          })
        },
        paymentTermsVersion: {
          findFirst: jest.fn().mockResolvedValue({ id: "ptv-1" })
        },
        contractTakeover: { findFirst: jest.fn().mockResolvedValue(null) },
        $queryRaw: jest.fn().mockResolvedValue([])
      };
      jest.spyOn(
        signedSettlementPaymentCapacity,
        "loadSignedSettlementPaymentBasis"
      ).mockResolvedValueOnce({
        latestConfirmed: { id: "ss-2", confirmationNo: 1n, amountYuan: new Prisma.Decimal("1000.0000") },
        confirmedContractYuan: new Prisma.Decimal("1000.0000"),
        occupiedCents: 0n,
        remainingCents: 100000n
      } as never);
      const halfMatterService = new PaymentRequestService(amount, {
        $transaction: jest.fn(async (cb) => cb(halfMatterTx))
      } as never);
      await expect(
        halfMatterService.create({
          sourceType: "signed_settlement",
          signedSettlementId: "ss-2",
          code: "FK-HALF-MATTER",
          requestedAmountCents: "10000",
          paymentMatter: "只填事项不填计算说明"
        })
      ).rejects.toMatchObject({ status: 400 });

      const missingTermsTx = {
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "cv-direct",
            contractId: "c-direct",
            status: "effective",
            amountCents: 100000n,
            amountYuan: "1000.0000",
            amountLimitType: "capped",
            effectiveAt: new Date("2026-12-01T00:00:00.000Z"),
            settlementMode: "direct_payment",
            settlementModeConfirmedAt: new Date("2026-12-01T00:00:00.000Z"),
            settlementModeConfirmedByUserId: "director-1",
            numericProtocolVersion: 2,
            signingSubjectType: "our_company",
            draftData: {}
          })
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            projectId: "proj-1",
            contractTypeKey: "other",
            voidedAt: null
          })
        },
        paymentTermsVersion: {
          findFirst: jest.fn().mockResolvedValue({ id: "ptv-live", originalText: "按约定付款" })
        },
        contractTakeover: { findFirst: jest.fn().mockResolvedValue(null) },
        $queryRaw: jest.fn().mockResolvedValue([])
      };
      const missingTermsService = new PaymentRequestService(amount, {
        $transaction: jest.fn(async (cb) => cb(missingTermsTx))
      } as never);
      await expect(
        missingTermsService.create({
          sourceType: "contract_due",
          contractVersionId: "cv-direct",
          code: "FK-NO-TERMS",
          requestedAmountCents: "10000",
          paymentMatter: "付款事项",
          amountCalculationExplanation: "计算说明"
        })
      ).rejects.toMatchObject({ status: 400 });
    });

    it("deducts legacy settlement-only projectProxyPayment in assertDirectPaymentApplicationCapacity and enforces total capacity on structured-stage contract_advance", async () => {
      const { assertDirectPaymentApplicationCapacity } = await import("./payment-request-capacity");
      const directTx = {
        settlement: {
          findMany: jest.fn().mockResolvedValue([{ id: "legacy-s-1" }])
        },
        paymentRequest: {
          findMany: jest.fn().mockResolvedValue([])
        },
        projectProxyPayment: {
          findMany: jest.fn().mockResolvedValue([{ amountCents: 80_000n }])
        },
        contractProxyExecution: {
          findMany: jest.fn().mockResolvedValue([])
        },
        temporaryContractAdvanceContractConversion: {
          findMany: jest.fn().mockResolvedValue([])
        },
        contractTakeover: {
          findFirst: jest.fn().mockResolvedValue(null)
        },
        $queryRaw: jest.fn().mockResolvedValue([])
      };

      await expect(
        assertDirectPaymentApplicationCapacity(
          directTx as never,
          {
            id: "cv-1",
            contractId: "c-1",
            amountCents: 100_000n,
            amountLimitType: "capped",
            effectiveAt: new Date("2026-01-01T00:00:00.000Z")
          },
          null,
          30_000n,
          100_000n
        )
      ).rejects.toThrow("当前最多可申请 200.00 元");

      expect(directTx.projectProxyPayment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            OR: expect.arrayContaining([
              { contractId: "c-1" },
              { settlementId: { in: ["legacy-s-1"] } }
            ])
          })
        })
      );

      // Structured-stage contract_advance must ALSO enforce total contract capacity (including converted temporary advances)
      const stageAdvanceTx = {
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "cv-adv-1",
            contractId: "c-adv-1",
            status: "effective",
            amountCents: 100_000n,
            amountYuan: new Prisma.Decimal("1000.00"),
            amountLimitType: "capped",
            effectiveAt: new Date("2026-01-01T00:00:00.000Z"),
            settlementMode: "settlement_required",
            numericProtocolVersion: 2,
            signingSubjectType: "our_company",
            draftData: {}
          })
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            id: "c-adv-1",
            projectId: "proj-1",
            contractTypeKey: "material_purchase",
            voidedAt: null
          })
        },
        contractTakeover: {
          findUnique: jest.fn().mockResolvedValue(null),
          findFirst: jest.fn().mockResolvedValue(null)
        },
        paymentTermsVersion: {
          findFirst: jest.fn().mockResolvedValue({ id: "ptv-adv-1", status: "effective" })
        },
        paymentTermsStage: {
          findMany: jest.fn().mockResolvedValue([
            {
              paymentTermsVersionId: "ptv-adv-1",
              stageType: "advance",
              basis: "contract_amount",
              ratioBps: 5000,
              fixedAmountCents: null,
              triggerAnchor: "contract_effective",
              dueDays: 0
            }
          ])
        },
        paymentRequest: {
          findMany: jest.fn().mockResolvedValue([])
        },
        projectProxyPayment: {
          findMany: jest.fn().mockResolvedValue([])
        },
        settlement: {
          findMany: jest.fn().mockResolvedValue([])
        },
        contractProxyExecution: {
          findMany: jest.fn().mockResolvedValue([])
        },
        temporaryContractAdvanceContractConversion: {
          findMany: jest.fn().mockResolvedValue([{ amountCents: 90_000n }])
        },
        contractSignedChange: {
          findMany: jest.fn().mockResolvedValue([])
        },
        $queryRaw: jest.fn().mockResolvedValue([])
      };

      const stageAdvService = new PaymentRequestService(new PaymentAmountService(), {
        $transaction: jest.fn(async (cb) => cb(stageAdvanceTx))
      } as never);
      await expect(
        stageAdvService.create({
          sourceType: "contract_advance",
          contractVersionId: "cv-adv-1",
          code: "FK-ADV-STAGE-CAP",
          requestedAmountCents: "20000"
        })
      ).rejects.toThrow("合同预付款超过有效合同可申请总额，当前最多可申请 100.00 元");
    });
  });
});
