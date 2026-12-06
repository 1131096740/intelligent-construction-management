import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { ApprovalSmsService } from "../approval/approval-sms.service";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { ContractNumberingService } from "../contract-workbench/contract-numbering.service";
import { PrismaService } from "../database/prisma.service";
import { FileService } from "../file/file.service";
import { OperatingSourceReplayService } from "../operating-ledger/operating-source-replay.service";
import { OperationalWriteFreezeService } from "../operational-write-freeze/operational-write-freeze.service";
import { ContractSimpleTakeoverService } from "./contract-simple-takeover.service";
import {
  normalizeNonNegativeYuan,
  normalizeSimpleTakeoverMetadata,
  toPersistedTakeoverContractTypeKey,
  toSimpleFormContractTypeKey
} from "./contract-simple-takeover.types";

describe("ContractSimpleTakeoverService unit tests", () => {
  it("normalizes non-negative yuan amounts and rejects negative or invalid input", () => {
    expect(normalizeNonNegativeYuan(undefined, "历史已结金额")).toBe(0);
    expect(normalizeNonNegativeYuan("", "历史已结金额")).toBe(0);
    expect(normalizeNonNegativeYuan("1234.567", "历史已结金额")).toBe(1234.57);
    expect(normalizeNonNegativeYuan(0, "历史已付金额")).toBe(0);
    expect(() => normalizeNonNegativeYuan(-1, "历史已付金额")).toThrow("历史已付金额必须为大于或等于 0 的数字");
    expect(() => normalizeNonNegativeYuan("abc", "历史已付金额")).toThrow("历史已付金额必须为大于或等于 0 的数字");
  });

  it("maps generic contract type key bidirectionally without losing compatibility", () => {
    expect(toPersistedTakeoverContractTypeKey("generic")).toBe("generic_contract");
    expect(toPersistedTakeoverContractTypeKey("material_purchase")).toBe("material_purchase");
    expect(toSimpleFormContractTypeKey("generic_contract")).toBe("generic");
    expect(toSimpleFormContractTypeKey("equipment_rental")).toBe("equipment_rental");
  });

  it("deduplicates and sanitizes simple takeover metadata", () => {
    expect(
      normalizeSimpleTakeoverMetadata({
        entry: "simple_takeover",
        signedScanIds: [" f1 ", "f1", "", "f2"],
        historicalSettledYuan: 1200.5,
        historicalPaidYuan: 600.25
      })
    ).toEqual({
      entry: "simple_takeover",
      signedScanIds: ["f1", "f2"],
      historicalSettledYuan: 1200.5,
      historicalPaidYuan: 600.25
    });
  });

  it("rejects empty reason when contract director rejects a review", async () => {
    const module = await Test.createTestingModule({
      providers: [
        ContractSimpleTakeoverService,
        { provide: PrismaService, useValue: {} },
        { provide: AuditService, useValue: { record: jest.fn() } },
        { provide: AuthService, useValue: { effectiveRoleKeys: jest.fn() } },
        {
          provide: ProjectVisibilityService,
          useValue: {
            visibleProjectIds: jest.fn(),
            effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_staff"])
          }
        },
        { provide: FileService, useValue: {} },
        { provide: ContractNumberingService, useValue: {} },
        { provide: ApprovalSmsService, useValue: { send: jest.fn() } },
        { provide: OperatingSourceReplayService, useValue: { append: jest.fn() } },
        { provide: OperationalWriteFreezeService, useValue: { assertCanWrite: jest.fn() } }
      ]
    }).compile();

    const service = module.get(ContractSimpleTakeoverService);
    await expect(service.rejectReview("takeover-1", "director-1", "   ")).rejects.toThrow(
      BadRequestException
    );
  });

  it("dispatches best-effort SMS to active finance reviewers upon submitReview", async () => {
    const sendSms = jest.fn().mockResolvedValue({ sent: true });
    const recordAudit = jest.fn().mockResolvedValue(undefined);
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "takeover-1" }]),
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue({
          id: "takeover-1",
          projectId: "proj-1",
          contractId: "contract-1",
          contractVersionId: "version-1",
          paymentTermsVersionId: "terms-1",
          createdByUserId: "staff-1",
          takeoverStatus: "draft",
          reviewComment: null,
          historicalSettledCents: 0n,
          historicalPaidCents: 0n,
          historicalInitialSettlementId: null,
          submittedAt: null,
          confirmedAt: null,
          createdAt: new Date("2026-06-01T00:00:00Z"),
          updatedAt: new Date("2026-06-01T00:00:00Z")
        }),
        update: jest.fn().mockResolvedValue({
          id: "takeover-1",
          projectId: "proj-1",
          contractId: "contract-1",
          contractVersionId: "version-1",
          paymentTermsVersionId: "terms-1",
          createdByUserId: "staff-1",
          takeoverStatus: "pending_finance",
          reviewComment: null,
          historicalSettledCents: 0n,
          historicalPaidCents: 0n,
          historicalBalanceConfirmedByUserId: null,
          historicalBalanceConfirmedAt: null,
          historicalInitialSettlementId: null,
          submittedAt: new Date("2026-06-01T01:00:00Z"),
          confirmedAt: null,
          createdAt: new Date("2026-06-01T00:00:00Z"),
          updatedAt: new Date("2026-06-01T01:00:00Z")
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "proj-1",
          code: "HT-HIST-001",
          temporaryCode: null,
          name: "历史钢材采购合同",
          contractTypeKey: "material_purchase",
          counterparty: "云南钢材供应有限公司",
          companyEntityName: "云南建工集团",
          source: "historical_takeover"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "version-1",
          versionNo: 1,
          status: "draft",
          draftRevision: 1,
          amountCents: 10_000_000n,
          amountYuan: null,
          effectiveAt: null,
          taxFactsFrozenAt: null,
          draftData: {
            simpleForm: {
              contractName: "历史钢材采购合同",
              contractNo: "HT-HIST-001",
              contractTypeKey: "material_purchase",
              contractRelationship: "in_ledger",
              partyA: { name: "云南建工集团" },
              partyB: { name: "云南钢材供应有限公司" },
              amountYuan: 100000,
              taxRatePercent: "13",
              invoiceType: "vat_special",
              pricingMode: "fixed_unit_price",
              signDate: "2026-01-15",
              startDate: "",
              endDate: "",
              deliveryLocation: "",
              qualityRequirement: "",
              settlementMethod: "",
              paymentTermsText: "按月结算",
              extraClausesText: ""
            },
            simpleTakeover: {
              workflowVersion: 2,
              signedScanIds: ["file-1"],
              historicalSettledYuan: 0,
              historicalPaidYuan: 0
            }
          }
        })
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "测试工程项目" })
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "file-1",
            originalName: "已签合同.pdf",
            mimeType: "application/pdf",
            sizeBytes: 1024,
            contentSha256: "abc123",
            createdAt: new Date("2026-06-01T00:00:00Z")
          }
        ])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "pos-finance-staff" }, { id: "pos-finance-director" }])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ userId: "finance-1" }])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "finance-1", name: "赵会计", phone: "13800001005" }])
      }
    };

    const prisma = {
      $transaction: jest.fn((cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
    };

    const module = await Test.createTestingModule({
      providers: [
        ContractSimpleTakeoverService,
        { provide: PrismaService, useValue: prisma },
        { provide: AuditService, useValue: { record: recordAudit } },
        { provide: AuthService, useValue: { effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_staff"]) } },
        {
          provide: ProjectVisibilityService,
          useValue: {
            visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
            effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_staff"])
          }
        },
        { provide: FileService, useValue: {} },
        { provide: ContractNumberingService, useValue: {} },
        { provide: ApprovalSmsService, useValue: { available: jest.fn().mockReturnValue(true), send: sendSms } },
        { provide: OperatingSourceReplayService, useValue: { append: jest.fn() } },
        { provide: OperationalWriteFreezeService, useValue: { assertCanWrite: jest.fn() } }
      ]
    }).compile();

    const service = module.get(ContractSimpleTakeoverService);
    const result = await service.submitReview("takeover-1", "staff-1");

    expect(result.takeover.takeoverStatus).toBe("pending_finance");
    expect(sendSms).toHaveBeenCalledTimes(1);
    expect(sendSms).toHaveBeenCalledWith("13800001005", "历史合同期初金额核对", "财务");
  });

  it("blocks non-contract-director users from approving a takeover review", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "takeover-1" }]),
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue({
          id: "takeover-1",
          projectId: "proj-1",
          contractId: "contract-1",
          contractVersionId: "version-1",
          takeoverStatus: "pending_review"
        })
      },
      contract: { findUnique: jest.fn().mockResolvedValue({ id: "contract-1" }) },
      contractVersion: { findUnique: jest.fn().mockResolvedValue({ id: "version-1" }) }
    };
    const prisma = {
      $transaction: jest.fn((cb: (client: typeof tx) => Promise<unknown>) => cb(tx))
    };

    const module = await Test.createTestingModule({
      providers: [
        ContractSimpleTakeoverService,
        { provide: PrismaService, useValue: prisma },
        { provide: AuditService, useValue: { record: jest.fn() } },
        { provide: AuthService, useValue: { effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_staff"]) } },
        {
          provide: ProjectVisibilityService,
          useValue: {
            visibleProjectIds: jest.fn(),
            effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_staff"])
          }
        },
        { provide: FileService, useValue: {} },
        { provide: ContractNumberingService, useValue: {} },
        { provide: ApprovalSmsService, useValue: { send: jest.fn() } },
        { provide: OperatingSourceReplayService, useValue: { append: jest.fn() } },
        { provide: OperationalWriteFreezeService, useValue: { assertCanWrite: jest.fn() } }
      ]
    }).compile();

    const service = module.get(ContractSimpleTakeoverService);
    await expect(service.approveReview("takeover-1", "staff-1")).rejects.toThrow(ForbiddenException);
  });
});
