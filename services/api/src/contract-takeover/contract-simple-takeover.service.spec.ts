import { BadRequestException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Prisma } from "@prisma/client";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { pdfPublicTextItems } from "../approval/approval-pdf-text.test-support";
import { sharedChromiumPool } from "../pdf/shared-chromium.service";
import { ApprovalSmsService } from "../approval/approval-sms.service";
import { IndependentRejectionNotificationService } from "../approval/independent-rejection-notification.service";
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

  it("maps contract type keys bidirectionally, converges generic/general_settlement to other, supports general_direct_payment, keeps legacy settlementMode readable, and rejects change_supplement/upward direct-payment", () => {
    expect(toPersistedTakeoverContractTypeKey("generic")).toBe("other");
    expect(toPersistedTakeoverContractTypeKey("generic_contract")).toBe("other");
    expect(toPersistedTakeoverContractTypeKey("general_settlement")).toBe("other");
    expect(toPersistedTakeoverContractTypeKey("other")).toBe("other");
    expect(toPersistedTakeoverContractTypeKey("general_direct_payment")).toBe("general_direct_payment");
    expect(toPersistedTakeoverContractTypeKey("material_purchase")).toBe("material_purchase");
    expect(toPersistedTakeoverContractTypeKey("professional_subcontract")).toBe("professional_subcontract");
    expect(() => toPersistedTakeoverContractTypeKey("change_supplement")).toThrow("变更补充协议");
    expect(() => toPersistedTakeoverContractTypeKey("general_direct_payment", "upward")).toThrow("对上历史合同不支持直接付款合同类型");
    expect(toSimpleFormContractTypeKey("generic_contract")).toBe("other");
    expect(toSimpleFormContractTypeKey("other")).toBe("other");
    expect(toSimpleFormContractTypeKey("other", "direct_payment")).toBe("general_direct_payment");
    expect(toSimpleFormContractTypeKey("other", "direct_payment", "upward")).toBe("other");
    expect(toSimpleFormContractTypeKey("general_direct_payment")).toBe("general_direct_payment");
    expect(toSimpleFormContractTypeKey("equipment_rental")).toBe("equipment_rental");
    expect(toSimpleFormContractTypeKey("professional_subcontract")).toBe("professional_subcontract");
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
              entry: "simple_takeover",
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

    const queueDuty = jest.fn().mockResolvedValue(true);
    const afterCommit = jest.fn().mockResolvedValue(undefined);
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
        { provide: IndependentRejectionNotificationService, useValue: { queueDuty, afterCommit } },
        { provide: OperatingSourceReplayService, useValue: { append: jest.fn() } },
        { provide: OperationalWriteFreezeService, useValue: { assertCanWrite: jest.fn() } }
      ]
    }).compile();

    const service = module.get(ContractSimpleTakeoverService);
    const result = await service.submitReview("takeover-1", "staff-1");

    expect(result.takeover.takeoverStatus).toBe("pending_cashier");
    expect(sendSms).not.toHaveBeenCalled();
    expect(queueDuty).toHaveBeenCalledTimes(1);
    expect(queueDuty).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        domain: "fund_ledger",
        reviewKind: "contract_simple_takeover_cashier",
        businessId: "takeover-1",
        recipientUserIds: ["finance-1"],
        actorUserId: "staff-1",
        stage: "cashier"
      })
    );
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
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "version-1",
          draftData: { simpleTakeover: { entry: "simple_takeover" } }
        })
      }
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

  function buildService(
    tx: Record<string, unknown>,
    overrides: {
      roles?: string[];
      prismaExtra?: Record<string, unknown>;
      files?: Record<string, unknown>;
      operatingSources?: Record<string, unknown>;
      auth?: Record<string, unknown>;
    } = {}
  ) {
    const prisma = {
      $transaction: jest.fn((cb: (client: typeof tx) => Promise<unknown>) => cb(tx)),
      ...(overrides.prismaExtra ?? {})
    };
    const files = {
      discardUnlinkedGeneratedFiles: jest.fn().mockResolvedValue(undefined),
      uploadPrivateFile: jest.fn().mockResolvedValue({ id: "evidence-file-1" }),
      ...(overrides.files ?? {})
    };
    const operatingSources = {
      appendConfirmedSourceIfEnabledInTransaction: jest.fn().mockResolvedValue(undefined),
      ...(overrides.operatingSources ?? {})
    };
    const auth = {
      confirmPassword: jest.fn().mockResolvedValue(undefined),
      ...(overrides.auth ?? {})
    };
    return Test.createTestingModule({
      providers: [
        ContractSimpleTakeoverService,
        { provide: PrismaService, useValue: prisma },
        { provide: AuditService, useValue: { record: jest.fn().mockResolvedValue(undefined) } },
        { provide: AuthService, useValue: auth },
        {
          provide: ProjectVisibilityService,
          useValue: {
            visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"]),
            effectiveRoleKeys: jest.fn().mockResolvedValue(overrides.roles ?? ["contract_staff", "contract_director"])
          }
        },
        { provide: FileService, useValue: files },
        { provide: ApprovalSmsService, useValue: { available: jest.fn().mockReturnValue(false), send: jest.fn() } },
        { provide: OperatingSourceReplayService, useValue: operatingSources },
        { provide: OperationalWriteFreezeService, useValue: { assertCanWrite: jest.fn() } }
      ]
    })
      .compile()
      .then(module => ({
        service: module.get(ContractSimpleTakeoverService),
        files,
        operatingSources,
        auth
      }));
  }

  function makeApproveTx(options: {
    contractNo?: string;
    contractTypeKey?: string;
    contractRelationship?: "in_ledger" | "affiliate" | "upward";
    invoiceType?: string;
    taxRatePercent?: string;
    amountYuan?: number;
    historicalSettledYuan?: number;
    historicalPaidYuan?: number;
    operatingLedgerEffectiveDate?: Date | null;
    hasConstructionEnterprise?: boolean;
    hasParticipatingCompany?: boolean;
    hasControlledPartyB?: boolean;
    notionBill?: unknown;
  } = {}) {
    const contractNo = options.contractNo ?? "HT-HIST-001";
    const contractTypeKey = options.contractTypeKey ?? "material_purchase";
    const contractRelationship = options.contractRelationship ?? "in_ledger";
    const invoiceType = options.invoiceType ?? "vat_special";
    const taxRatePercent = options.taxRatePercent ?? "13";
    const amountYuan = options.amountYuan ?? 100000;
    const settledYuan = options.historicalSettledYuan ?? 0;
    const paidYuan = options.historicalPaidYuan ?? 0;
    const baseTakeover = {
      id: "takeover-1",
      projectId: "proj-1",
      contractId: "contract-1",
      contractVersionId: "version-1",
      paymentTermsVersionId: "terms-1",
      createdByUserId: "staff-1",
      takeoverStatus: "pending_review",
      reviewComment: null,
      historicalSettledCents: BigInt(Math.round(settledYuan * 100)),
      historicalPaidCents: BigInt(Math.round(paidYuan * 100)),
      historicalAdvancePaidCents: 0n,
      historicalBalanceConfirmedByUserId: "finance-1",
      historicalBalanceConfirmedAt: new Date("2026-06-01T00:00:00Z"),
      historicalInitialSettlementId: null,
      submittedAt: new Date("2026-06-01T00:00:00Z"),
      confirmedAt: null,
      createdAt: new Date("2026-06-01T00:00:00Z"),
      updatedAt: new Date("2026-06-01T00:00:00Z")
    };
    const baseContract = {
      id: "contract-1",
      projectId: "proj-1",
      code: null,
      temporaryCode: contractNo,
      name: "测试历史合同",
      contractTypeKey,
      counterparty: "云南受控供应商",
      companyEntityName: "云南参与公司A",
      source: "historical_takeover"
    };
    const baseVersion = {
      id: "version-1",
      versionNo: 1,
      status: "draft",
      draftRevision: 1,
      amountCents: BigInt(Math.round(amountYuan * 100)),
      amountYuan: new Prisma.Decimal(amountYuan),
      effectiveAt: null,
      taxFactsFrozenAt: null,
      invoiceType,
      defaultTaxRatePercent: taxRatePercent ? new Prisma.Decimal(taxRatePercent) : null,
      draftData: {
        simpleForm: {
          contractName: "测试历史合同",
          contractNo,
          contractTypeKey: contractTypeKey === "generic_contract" ? "generic" : contractTypeKey,
          contractRelationship,
          partyA: { companyId: contractRelationship === "in_ledger" ? "comp-1" : null, name: "云南参与公司A" },
          partyB: { companyId: "bp-b", name: "云南受控供应商" },
          amountYuan,
          taxRatePercent,
          invoiceType,
          pricingMode: "fixed_unit_price",
          signDate: "2026-01-15",
          paymentTermsText: "按合同约定付款"
        },
        simpleTakeover: {
          entry: "simple_takeover",
          signedScanIds: ["scan-1"],
          historicalSettledYuan: settledYuan,
          historicalPaidYuan: paidYuan,
          originalContractTypeKey: contractTypeKey
        },
        ...(options.notionBill ? { notionBill: options.notionBill } : {})
      }
    };

    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "takeover-1" }]),
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue(baseTakeover),
        update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
          ...baseTakeover,
          ...data
        }))
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue(baseContract),
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
        update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
          ...baseContract,
          ...data
        }))
      },
      contractNumberTombstone: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([])
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue(baseVersion),
        update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
          ...baseVersion,
          ...data
        }))
      },
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "proj-1",
          name: "测试项目",
          isActive: true,
          operatingLedgerEffectiveDate: options.operatingLedgerEffectiveDate ?? null
        })
      },
      projectAffiliateAssignment: {
        findFirst: jest.fn().mockResolvedValue(
          options.hasConstructionEnterprise === false
            ? null
            : {
                id: "aff-assign-1",
                projectId: "proj-1",
                businessPartyId: "bp-ce",
                businessPartyVersionId: "bpv-ce-1",
                affiliateNameSnapshot: "云南唯一施工企业",
                affiliateCreditCodeSnapshot: "91530100CE000001"
              }
        )
      },
      projectParticipatingCompany: {
        findFirst: jest.fn().mockResolvedValue(
          options.hasParticipatingCompany === false
            ? null
            : {
                id: "part-1",
                projectId: "proj-1",
                companyEntityId: "comp-1",
                companyNameSnapshot: "云南参与公司A"
              }
        ),
        count: jest.fn().mockResolvedValue(options.hasParticipatingCompany === false ? 1 : 1)
      },
      companyEntity: {
        findUnique: jest.fn().mockResolvedValue({
          id: "comp-1",
          name: "云南参与公司A",
          isActive: true,
          currentVersionNo: 1
        })
      },
      companyEntityVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "comp-ver-1",
          companyEntityId: "comp-1",
          versionNo: 1,
          name: "云南参与公司A",
          unifiedSocialCreditCode: "91530100COMP0001",
          registeredAddress: "昆明市"
        })
      },
      businessParty: {
        findFirst: jest.fn().mockResolvedValue(
          options.hasControlledPartyB === false ? null : { id: "bp-b", name: "云南受控供应商" }
        ),
        create: jest.fn().mockResolvedValue({ id: "bp-auto" })
      },
      businessPartyVersion: {
        findFirst: jest.fn().mockResolvedValue(
          options.hasControlledPartyB === false ? null : { id: "bpv-b-1" }
        ),
        create: jest.fn().mockResolvedValue({ id: "bpv-auto" })
      },
      contractPartySnapshot: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockResolvedValue({})
      },
      contractBill: {
        findMany: jest.fn().mockResolvedValue([]),
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        create: jest.fn().mockResolvedValue({ id: "bill-1" })
      },
      contractBillRow: {
        deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
        createMany: jest.fn().mockResolvedValue({ count: 1 })
      },
      paymentTermsVersion: {
        update: jest.fn().mockResolvedValue({})
      },
      paymentTermsStage: {
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn().mockResolvedValue({})
      },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "scan-1",
            originalName: "已签合同.pdf",
            mimeType: "application/pdf",
            sizeBytes: 1024,
            createdAt: new Date("2026-06-01T00:00:00Z")
          }
        ])
      },
      contractArchiveFile: {
        create: jest.fn().mockResolvedValue({})
      },
      settlement: {
        create: jest.fn().mockResolvedValue({ id: "settlement-open-1" })
      },
      contractTakeoverSettlementEvidence: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: "ev-1" })
      },
      contractTakeoverBalanceAccount: {
        create: jest.fn().mockResolvedValue({ id: "bal-acc-1" })
      },
      contractTakeoverBalanceEntry: {
        create: jest.fn().mockResolvedValue({ id: "bal-entry-1" })
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ name: "赵会计" })
      }
    };
    return tx;
  }

  it("P0-3 & P1-15: rejects change_supplement in create while allowing upward historical takeover (#626)", async () => {
    const tx = {
      project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "测试项目", isActive: true }) }
    };
    const { service } = await buildService(tx);
    await expect(
      service.create("staff-1", {
        projectId: "proj-1",
        form: { contractName: "补充协议", contractRelationship: "in_ledger", contractTypeKey: "change_supplement" }
      })
    ).rejects.toThrow("历史合同接管暂不支持直接录入变更补充协议");
  });

  it("#626: approves upward simple takeover with DS code, frozen upward authority, no downstream business party ingest, and no downstream advance account", async () => {
    const tx = makeApproveTx({
      contractNo: "",
      contractRelationship: "upward",
      contractTypeKey: "professional_subcontract",
      amountYuan: 500_000,
      historicalSettledYuan: 120_000,
      historicalPaidYuan: 150_000,
      operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00Z"),
      hasControlledPartyB: false
    });
    const { service, operatingSources } = await buildService(tx);

    await service.approveReview("takeover-1", "director-1", { confirmationPassword: "pw" });

    const contractUpdate = (tx.contract.update as jest.Mock).mock.calls[0][0].data;
    expect(contractUpdate.code).toMatch(/^DS-\d{4}-001$/);
    expect(contractUpdate.companyEntityId).toBe("comp-1");
    expect(contractUpdate.companyEntityName).toBe("云南参与公司A");
    expect(contractUpdate.counterparty).toBe("云南参与公司A");

    const versionUpdate = (tx.contractVersion.update as jest.Mock).mock.calls[0][0].data;
    expect(versionUpdate.signingSubjectType).toBe("our_company");
    expect(versionUpdate.affiliateAssignmentId).toBeNull();
    expect(versionUpdate.affiliateBusinessPartyVersionId).toBeNull();
    expect(versionUpdate.affiliateNameSnapshot).toBeNull();
    expect(versionUpdate.affiliateCreditCodeSnapshot).toBeNull();
    expect(versionUpdate.companyEntityIdSnapshot).toBe("comp-1");
    expect(versionUpdate.companyEntityVersionId).toBe("comp-ver-1");
    expect(versionUpdate.draftData.historicalTakeover).toBe(true);
    expect(versionUpdate.draftData.relationship).toBe("upward");
    expect(versionUpdate.draftData.historicalUpwardAuthority).toEqual({
      affiliate: {
        assignmentId: "aff-assign-1",
        businessPartyVersionId: "bpv-ce-1",
        name: "云南唯一施工企业",
        creditCode: "91530100CE000001"
      },
      companyEntityId: "comp-1",
      companyEntityVersionId: "comp-ver-1",
      companyName: "云南参与公司A"
    });

    // Redline: upward contracts must NEVER auto-ingest into downstream BusinessParty or create downstream advance balance accounts
    expect(tx.businessParty.create).not.toHaveBeenCalled();
    expect(tx.contractTakeoverBalanceAccount.create).not.toHaveBeenCalled();

    const takeoverUpdate = (tx.contractTakeover.update as jest.Mock).mock.calls[0][0].data;
    expect(takeoverUpdate.historicalSettledCents).toBe(12_000_000n);
    expect(takeoverUpdate.historicalPaidCents).toBe(12_000_000n);
    expect(takeoverUpdate.historicalAdvancePaidCents).toBe(3_000_000n);

    expect(operatingSources.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledTimes(3);
    expect(operatingSources.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenNthCalledWith(
      3,
      tx,
      {
        projectId: "proj-1",
        sourceType: "contract_takeover_historical_payment",
        sourceBusinessId: "simple-opening-paid:takeover-1"
      },
      "director-1"
    );
  });

  it("#626: rejects upward takeover approval when partyB is not an active project participating company", async () => {
    const tx = makeApproveTx({
      contractRelationship: "upward",
      hasParticipatingCompany: false
    });
    const { service } = await buildService(tx);
    await expect(service.approveReview("takeover-1", "director-1", { confirmationPassword: "pw" })).rejects.toThrow(
      "对上合同乙方必须为本项目有效参与公司"
    );
  });

  it("#626: validates upward opening received cap with upward wording and allows contract_staff to read project parties", async () => {
    const tx = makeApproveTx({
      contractRelationship: "upward",
      amountYuan: 100_000,
      historicalSettledYuan: 50_000,
      historicalPaidYuan: 120_000
    });
    const { service } = await buildService(tx);
    await expect(service.approveReview("takeover-1", "director-1", { confirmationPassword: "pw" })).rejects.toThrow(
      "接管前历史已收金额不能超过合同总金额"
    );

    const { service: staffService } = await buildService(
      {},
      {
        roles: ["contract_staff"],
        prismaExtra: {
          projectAffiliateAssignment: {
            findFirst: jest.fn().mockResolvedValue({
              businessPartyId: "bp-ce",
              affiliateNameSnapshot: "云南唯一施工企业",
              affiliateCreditCodeSnapshot: "91530100CE000001"
            })
          },
          projectParticipatingCompany: {
            findMany: jest.fn().mockResolvedValue([
              {
                companyEntityId: "comp-1",
                companyNameSnapshot: "云南参与公司A",
                companyCreditCodeSnapshot: "91530100COMP0001",
                effectiveFrom: new Date("2026-01-01T00:00:00Z"),
                endedAt: null
              }
            ])
          },
          userPosition: { findMany: jest.fn().mockResolvedValue([]) }
        }
      }
    );
    const parties = await staffService.getProjectParties("staff-1", "proj-1");
    expect(parties.constructionEnterprise?.name).toBe("云南唯一施工企业");
    expect(parties.participatingCompanies).toHaveLength(1);
    expect(parties.participatingCompanies[0].companyName).toBe("云南参与公司A");
  });

  it("P0-9: rejects out-of-range tax rates (> 100 or < 0) in form and bill rows", async () => {
    const tx = {
      project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "测试项目", isActive: true }) },
      projectParticipatingCompany: { findFirst: jest.fn().mockResolvedValue(null) }
    };
    const { service } = await buildService(tx);
    await expect(
      service.create("staff-1", {
        projectId: "proj-1",
        form: { contractName: "超界税率合同", taxRatePercent: "120" }
      })
    ).rejects.toThrow("合同税率必须在 0% 到 100% 之间");

    await expect(
      service.create("staff-1", {
        projectId: "proj-1",
        form: { contractName: "清单超界税率合同", taxRatePercent: "13" },
        notionBill: {
          columns: [{ id: "taxRate", name: "税率(%)", type: "number", systemKey: "taxRate" }],
          rows: [{ id: "r1", cells: { name: "钢筋", taxRate: 150 } }]
        }
      })
    ).rejects.toThrow("清单行税率必须在 0% 到 100% 之间");
  });

  it("P0-10: converts Prisma P2002 on Contract_temporaryCode_key to 400 and checks temporaryCode", async () => {
    const tx = {
      project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "测试项目", isActive: true }) },
      projectParticipatingCompany: { findFirst: jest.fn().mockResolvedValue(null) },
      contract: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockRejectedValue(
          new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
            code: "P2002",
            clientVersion: "test",
            meta: { target: "Contract_temporaryCode_key" }
          })
        )
      },
      contractNumberTombstone: { findUnique: jest.fn().mockResolvedValue(null) }
    };
    const { service } = await buildService(tx);
    await expect(
      service.create("staff-1", {
        projectId: "proj-1",
        form: { contractName: "重复编号合同", contractNo: "HT-DUP-001", partyA: { name: "甲方" } }
      })
    ).rejects.toThrow("该合同编号已被使用，请更换后重试");
    expect(tx.contract.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [{ code: "HT-DUP-001" }, { temporaryCode: "HT-DUP-001" }]
        })
      })
    );
  });

  it("P0-1 & P1-13: supports invoiceType='none' + 0% tax rate and freezes v2 ContractBillRow with 4-decimal precision", async () => {
    const tx = makeApproveTx({
      invoiceType: "none",
      taxRatePercent: "0",
      amountYuan: 123.46,
      notionBill: {
        columns: [
          { id: "name", name: "名称", type: "text", systemKey: "name" },
          { id: "unit", name: "单位", type: "text", systemKey: "unit" },
          { id: "quantity", name: "数量", type: "number", systemKey: "quantity" },
          { id: "taxRate", name: "税率(%)", type: "number", systemKey: "taxRate" },
          { id: "unitPriceInclTax", name: "含税单价(元)", type: "number", systemKey: "unitPriceInclTax" },
          { id: "amountInclTax", name: "含税合价(元)", type: "number", systemKey: "amountInclTax" }
        ],
        rows: [
          {
            id: "row-1",
            cells: { name: "零星垫料", unit: "吨", quantity: 10, taxRate: 0, unitPriceInclTax: 12.3456, amountInclTax: 123.46 }
          }
        ]
      }
    });
    const { service } = await buildService(tx);
    await service.approveReview("takeover-1", "director-1", { confirmationPassword: "pw" });

    expect(tx.contractVersion.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          invoiceType: "none",
          defaultTaxRatePercent: new Prisma.Decimal(0)
        })
      })
    );
    expect(tx.paymentTermsVersion.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "effective" })
      })
    );
    // Stage 1 (#458): settlement contracts do not synthesize a dummy 100% current_settlement PaymentTermsStage.
    expect(tx.paymentTermsStage.create).not.toHaveBeenCalled();
    expect(tx.contractBill.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          numericProtocolVersion: 2,
          quantityScale: 4,
          unitPriceScale: 4
        })
      })
    );
    const createdRows = tx.contractBillRow.createMany.mock.calls[0][0].data;
    expect(createdRows[0]).toMatchObject({
      numericProtocolVersion: 2,
      numericSource: "decimal_input",
      numericReviewStatus: "verified",
      precisionPolicy: "four_decimal",
      pricingFactStatus: "confirmed"
    });
    expect(createdRows[0].taxRate.toString()).toBe("0");
    expect(createdRows[0].unitPrice.toString()).toBe("12.3456");
    expect(createdRows[0].taxInclusiveAmountYuan.toFixed(4)).toBe("123.4560");
    expect(createdRows[0].taxExclusiveAmountYuan.toFixed(4)).toBe("123.4560");
    expect(createdRows[0].taxAmountYuan.toFixed(4)).toBe("0.0000");
  });

  it("P0-6: writes general_direct_payment paid amount only to historicalPaidCents (no advance/balance account), rejects non-zero settled, and allows 'other' opening settlement", async () => {
    const txDirectOk = makeApproveTx({
      contractTypeKey: "general_direct_payment",
      amountYuan: 100000,
      historicalSettledYuan: 0,
      historicalPaidYuan: 50000
    });
    const { service: svcOk } = await buildService(txDirectOk);
    const snap = await svcOk.approveReview("takeover-1", "director-1", { confirmationPassword: "pw" });

    expect(txDirectOk.settlement.create).not.toHaveBeenCalled();
    expect(txDirectOk.contractTakeoverBalanceAccount.create).not.toHaveBeenCalled();
    expect(txDirectOk.contract.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ contractTypeKey: "general_direct_payment" })
      })
    );
    expect(txDirectOk.contractVersion.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          numericProtocolVersion: 2,
          settlementMode: "direct_payment"
        })
      })
    );
    expect(txDirectOk.paymentTermsVersion.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "effective" })
      })
    );
    expect(txDirectOk.paymentTermsStage.create).not.toHaveBeenCalled();
    expect(txDirectOk.contractTakeover.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          takeoverLevel: "A",
          historicalSettledCents: 0n,
          historicalPaidCents: 5_000_000n,
          historicalAdvancePaidCents: 0n
        })
      })
    );
    expect(snap.takeover.historicalPaidYuan).toBe(50000);

    const txDirectBad = makeApproveTx({
      contractTypeKey: "general_direct_payment",
      amountYuan: 100000,
      historicalSettledYuan: 10000,
      historicalPaidYuan: 0
    });
    const { service: svcBad } = await buildService(txDirectBad);
    await expect(svcBad.approveReview("takeover-1", "director-1", { confirmationPassword: "pw" })).rejects.toThrow("直接付款合同不支持填写接管前历史已结算金额");

    // "other" (其他合同) is settlement-required and creates opening settlement just like material/labor contracts
    const txOtherOk = makeApproveTx({
      contractTypeKey: "other",
      amountYuan: 100000,
      historicalSettledYuan: 20000,
      historicalPaidYuan: 15000
    });
    const { service: svcOther } = await buildService(txOtherOk);
    await svcOther.approveReview("takeover-1", "director-1", { confirmationPassword: "pw" });
    expect(txOtherOk.contractVersion.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ settlementMode: "settlement_required" })
      })
    );
    expect(txOtherOk.settlement.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "partially_paid",
          amountCents: 2_000_000n,
          payableAmountCents: 2_000_000n,
          paidAmountCents: 1_500_000n
        })
      })
    );

    // P1-B: 0-paid opening settlement stays "effective"
    const txZeroPaid = makeApproveTx({
      contractTypeKey: "material_purchase",
      amountYuan: 100000,
      historicalSettledYuan: 20000,
      historicalPaidYuan: 0
    });
    const { service: svcZeroPaid } = await buildService(txZeroPaid);
    await svcZeroPaid.approveReview("takeover-1", "director-1", { confirmationPassword: "pw" });
    expect(txZeroPaid.settlement.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "effective",
          payableAmountCents: 2_000_000n,
          paidAmountCents: 0n
        })
      })
    );
  });

  it("P0-6: splits settlement contract paid > settled into normal historicalPaidCents + excess historicalAdvancePaidCents", async () => {
    const tx = makeApproveTx({
      contractTypeKey: "material_purchase",
      amountYuan: 100000,
      historicalSettledYuan: 20000,
      historicalPaidYuan: 50000
    });
    const { service } = await buildService(tx);
    const snap = await service.approveReview("takeover-1", "director-1", { confirmationPassword: "pw" });

    expect(tx.settlement.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "paid",
          amountCents: 2_000_000n,
          payableAmountCents: 2_000_000n,
          paidAmountCents: 2_000_000n
        })
      })
    );
    expect(tx.paymentTermsStage.create).not.toHaveBeenCalled();
    expect(tx.contractTakeoverBalanceAccount.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          balanceType: "historical_advance",
          openingCents: 3_000_000n,
          balanceCents: 3_000_000n
        })
      })
    );
    expect(tx.contractTakeover.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          takeoverLevel: "A",
          historicalSettledCents: 2_000_000n,
          historicalPaidCents: 2_000_000n,
          historicalAdvancePaidCents: 3_000_000n
        })
      })
    );
    expect(snap.takeover.historicalSettledYuan).toBe(20000);
    expect(snap.takeover.historicalPaidYuan).toBe(50000);
  });

  it("T-02: appends simple-opening-paid operating fact even when settled is 0 and pure advance paid > 0", async () => {
    const tx = makeApproveTx({
      contractTypeKey: "material_purchase",
      amountYuan: 100000,
      historicalSettledYuan: 0,
      historicalPaidYuan: 30000,
      operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00Z")
    });
    const { service, operatingSources } = await buildService(tx);
    await service.approveReview("takeover-1", "director-1", { confirmationPassword: "pw" });

    expect(tx.settlement.create).not.toHaveBeenCalled();
    expect(tx.contractTakeover.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          historicalSettledCents: 0n,
          historicalPaidCents: 0n,
          historicalAdvancePaidCents: 3_000_000n,
          historicalInitialSettlementId: null
        })
      })
    );
    expect(operatingSources.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledWith(
      tx,
      {
        projectId: "proj-1",
        sourceType: "contract_takeover_historical_payment",
        sourceBusinessId: "simple-opening-paid:takeover-1"
      },
      "director-1"
    );
  });

  it.each([
    "material_purchase",
    "equipment_rental",
    "labor_subcontract",
    "professional_subcontract"
  ] as const)("Stage 1 (#458): %s simple takeover freezes PaymentTermsVersion without creating dummy PaymentTermsStage", async (contractTypeKey) => {
    const tx = makeApproveTx({
      contractTypeKey,
      amountYuan: 100000,
      historicalSettledYuan: 0,
      historicalPaidYuan: 0
    });
    const { service } = await buildService(tx);
    await service.approveReview("takeover-1", "director-1", { confirmationPassword: "pw" });

    expect(tx.paymentTermsVersion.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "effective" })
      })
    );
    expect(tx.paymentTermsStage.create).not.toHaveBeenCalled();
  });

  it("P0-8: binds controlled businessPartyVersionId and exclusive ContractTakeoverSettlementEvidence on operating-ledger projects", async () => {
    const tx = makeApproveTx({
      contractTypeKey: "material_purchase",
      amountYuan: 100000,
      historicalSettledYuan: 20000,
      historicalPaidYuan: 10000,
      operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00Z"),
      hasControlledPartyB: true
    });
    const { service, files, operatingSources } = await buildService(tx, {
      prismaExtra: {
        contractTakeover: {
          findUnique: jest.fn().mockResolvedValue({
            id: "takeover-1",
            projectId: "proj-1",
            contractId: "contract-1",
            takeoverStatus: "pending_review",
            createdByUserId: "staff-1",
            historicalSettledCents: 2_000_000n,
            historicalPaidCents: 1_000_000n
          })
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            contractTypeKey: "material_purchase",
            code: null,
            temporaryCode: "HT-HIST-001"
          })
        },
        contractTakeoverSettlementEvidence: {
          findFirst: jest.fn().mockResolvedValue(null)
        }
      }
    });

    await service.approveReview("takeover-1", "director-1", { confirmationPassword: "pw" });

    expect(tx.contractPartySnapshot.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { contractVersionId_roleKey_displayOrder: { contractVersionId: "version-1", roleKey: "party_b", displayOrder: 0 } },
        create: expect.objectContaining({ businessPartyVersionId: "bpv-b-1" })
      })
    );
    expect(files.uploadPrivateFile).toHaveBeenCalledTimes(1);
    expect(tx.contractTakeoverSettlementEvidence.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          takeoverId: "takeover-1",
          fileId: "evidence-file-1",
          displayOrder: 0
        })
      })
    );
    expect(operatingSources.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenCalledTimes(3);
    expect(operatingSources.appendConfirmedSourceIfEnabledInTransaction).toHaveBeenNthCalledWith(
      3,
      tx,
      {
        projectId: "proj-1",
        sourceType: "contract_takeover_historical_payment",
        sourceBusinessId: "simple-opening-paid:takeover-1"
      },
      "director-1"
    );
    expect(files.discardUnlinkedGeneratedFiles).not.toHaveBeenCalled();

    // Missing controlled counterparty on operating-ledger project returns clear 400 and cleans up uploaded evidence file
    const txNoPartyB = makeApproveTx({
      operatingLedgerEffectiveDate: new Date("2026-01-01T00:00:00Z"),
      hasControlledPartyB: false,
      historicalSettledYuan: 10000
    });
    const { service: svcNoPartyB, files: filesNoPartyB } = await buildService(txNoPartyB, {
      prismaExtra: {
        contractTakeover: {
          findUnique: jest.fn().mockResolvedValue({
            id: "takeover-1",
            projectId: "proj-1",
            contractId: "contract-1",
            takeoverStatus: "pending_review",
            createdByUserId: "staff-1",
            historicalSettledCents: 1_000_000n,
            historicalPaidCents: 0n
          })
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({ contractTypeKey: "material_purchase", code: null, temporaryCode: "HT-1" })
        },
        contractTakeoverSettlementEvidence: { findFirst: jest.fn().mockResolvedValue(null) }
      }
    });
    await expect(svcNoPartyB.approveReview("takeover-1", "director-1", { confirmationPassword: "pw" })).rejects.toThrow("乙方单位必须关联已登记的受控往来单位主数据");
    expect(filesNoPartyB.discardUnlinkedGeneratedFiles).toHaveBeenCalledWith(["evidence-file-1"], "director-1");
  });

  it("P1-14: validates active construction enterprise, in_ledger participating company, affiliate partyA sync, and opening amount caps", async () => {
    const txNoCe = makeApproveTx({ hasConstructionEnterprise: false });
    const { service: svcNoCe } = await buildService(txNoCe);
    await expect(svcNoCe.approveReview("takeover-1", "director-1", { confirmationPassword: "pw" })).rejects.toThrow("尚未配置有效的唯一施工企业");

    const txNoPart = makeApproveTx({ hasParticipatingCompany: false });
    const { service: svcNoPart } = await buildService(txNoPart);
    await expect(svcNoPart.approveReview("takeover-1", "director-1", { confirmationPassword: "pw" })).rejects.toThrow("表内合同甲方必须为本项目有效参与公司");

    const txAff = makeApproveTx({ contractRelationship: "affiliate" });
    const { service: svcAff } = await buildService(txAff);
    await svcAff.approveReview("takeover-1", "director-1", { confirmationPassword: "pw" });
    expect(txAff.contract.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          companyEntityId: null,
          companyEntityName: "云南唯一施工企业"
        })
      })
    );

    const txExceed = makeApproveTx({ amountYuan: 50000, historicalPaidYuan: 60000 });
    const { service: svcExceed } = await buildService(txExceed);
    await expect(svcExceed.approveReview("takeover-1", "director-1", { confirmationPassword: "pw" })).rejects.toThrow("接管前历史已付金额不能超过合同总金额");
  });

  it("P1-15: blocks legacy non-simple takeover records in loadScope", async () => {
    const tx = {
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue({
          id: "legacy-1",
          projectId: "proj-1",
          contractId: "c-1",
          contractVersionId: "v-1"
        })
      },
      contract: { findUnique: jest.fn().mockResolvedValue({ id: "c-1" }) },
      contractVersion: { findUnique: jest.fn().mockResolvedValue({ id: "v-1", draftData: {} }) }
    };
    const { service } = await buildService(tx);
    await expect(service.get("legacy-1", "staff-1")).rejects.toThrow(NotFoundException);
  });

  it("P2-3: discards orphan FileObject when removing a signed scan", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "takeover-1" }]),
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue({
          id: "takeover-1",
          projectId: "proj-1",
          contractId: "c-1",
          contractVersionId: "v-1",
          createdByUserId: "staff-1",
          takeoverStatus: "draft",
          reviewComment: null,
          historicalSettledCents: 0n,
          historicalPaidCents: 0n,
          historicalAdvancePaidCents: 0n,
          historicalBalanceConfirmedByUserId: null,
          historicalBalanceConfirmedAt: null,
          historicalInitialSettlementId: null,
          submittedAt: null,
          confirmedAt: null,
          createdAt: new Date("2026-06-01T00:00:00Z"),
          updatedAt: new Date("2026-06-01T00:00:00Z")
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "c-1",
          projectId: "proj-1",
          code: null,
          temporaryCode: "HT-1",
          name: "测试合同",
          contractTypeKey: "material_purchase",
          counterparty: "乙方",
          companyEntityName: "甲方",
          source: "historical_takeover"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "v-1",
          versionNo: 1,
          status: "draft",
          draftRevision: 1,
          amountCents: 10000n,
          amountYuan: null,
          effectiveAt: null,
          taxFactsFrozenAt: null,
          draftData: {
            simpleTakeover: {
              entry: "simple_takeover",
              signedScanIds: ["scan-to-remove"],
              historicalSettledYuan: 0,
              historicalPaidYuan: 0
            }
          }
        }),
        update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
          id: "v-1",
          versionNo: 1,
          status: "draft",
          draftRevision: 2,
          amountCents: 10000n,
          amountYuan: null,
          effectiveAt: null,
          taxFactsFrozenAt: null,
          draftData: data.draftData
        }))
      },
      project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "测试项目" }) },
      fileObject: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const { service, files } = await buildService(tx);
    await service.removeSignedScan("takeover-1", "staff-1", "scan-to-remove");
    expect(files.discardUnlinkedGeneratedFiles).toHaveBeenCalledWith(["scan-to-remove"], "staff-1");
  });

  it("renders opening settlement evidence PDF for Chinese contract codes with CJK and full-width punctuation", async () => {
    const chineseCode = "YNTT1（新运粮河分洪）-2025(分)-001";
    const tx = makeApproveTx({
      contractNo: chineseCode,
      contractTypeKey: "professional_subcontract",
      amountYuan: 2_000_000,
      historicalSettledYuan: 1_410_175.88,
      historicalPaidYuan: 1_180_000
    });
    const { service, files } = await buildService(tx, {
      prismaExtra: {
        contractTakeover: {
          findUnique: jest.fn().mockResolvedValue({
            id: "takeover-1",
            projectId: "proj-1",
            contractId: "contract-1",
            takeoverStatus: "pending_review",
            createdByUserId: "staff-1",
            historicalSettledCents: 141_017_588n,
            historicalPaidCents: 118_000_000n,
            historicalAdvancePaidCents: 0n
          })
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            contractTypeKey: "professional_subcontract",
            code: null,
            temporaryCode: chineseCode
          })
        },
        contractTakeoverSettlementEvidence: {
          findFirst: jest.fn().mockResolvedValue(null)
        }
      }
    });

    const snap = await service.approveReview("takeover-1", "director-1", { confirmationPassword: "pw" });

    expect(snap.takeover.takeoverStatus).toBe("confirmed");
    expect(snap.contract.code).toBe(chineseCode);
    expect(files.uploadPrivateFile).toHaveBeenCalledTimes(1);
    const uploadedArg = files.uploadPrivateFile.mock.calls[0][0] as {
      originalName: string;
      mimeType: string;
      sizeBytes: number;
      buffer: Buffer;
    };
    expect(uploadedArg.mimeType).toBe("application/pdf");
    expect(uploadedArg.buffer.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    expect(uploadedArg.sizeBytes).toBe(uploadedArg.buffer.length);
    const parsedPdf = await PDFDocument.load(uploadedArg.buffer);
    expect(parsedPdf.getPageCount()).toBe(1);
    const pageSize = parsedPdf.getPage(0).getSize();
    expect(Math.round(pageSize.width)).toBe(595);
    expect(Math.round(pageSize.height)).toBe(420);
    const extracted = pdfPublicTextItems(uploadedArg.buffer).map((item) => item.text).join("\n");
    expect(extracted).toContain("历史合同接管 · 期初结算确认依据");
    expect(extracted).toContain(chineseCode);
    expect(extracted).toContain("1410175.88 元");
    expect(extracted).toContain("1180000.00 元");
    await sharedChromiumPool.close();
    expect(tx.contractTakeoverSettlementEvidence.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          takeoverId: "takeover-1",
          fileId: "evidence-file-1",
          displayOrder: 0
        })
      })
    );
  });

  it("approves an uncapped historical contract takeover with amountLimitType=unlimited and null amountYuan (#627)", async () => {
    const tx = makeApproveTx({
      contractNo: "HT-OPEN-2026-001",
      amountYuan: 0,
      historicalSettledYuan: 0,
      historicalPaidYuan: 0
    });
    const baseVersion = await tx.contractVersion.findUnique();
    tx.contractVersion.findUnique = jest.fn().mockResolvedValue({
      ...baseVersion,
      amountCents: 0n,
      amountYuan: null,
      amountLimitType: "unlimited",
      pricingNature: "framework",
      draftData: {
        ...baseVersion.draftData,
        simpleForm: {
          ...baseVersion.draftData.simpleForm,
          amountNature: "uncapped",
          amountYuan: null
        }
      }
    });
    const { service } = await buildService(tx);
    const snap = await service.approveReview("takeover-1", "director-1", { confirmationPassword: "pw" });

    expect(snap.takeover.takeoverStatus).toBe("confirmed");
    expect(snap.form.amountNature).toBe("uncapped");
    expect(snap.form.amountYuan).toBeNull();
    expect(snap.version.amountYuan).toBeNull();
  });

  it("allows finance_staff (cashier) to see canFinanceReview=true, confirm/reject opening amounts, and receive submitReview SMS alongside finance_accountant", async () => {
    const recordAudit = jest.fn().mockResolvedValue(undefined);
    const sendSms = jest.fn().mockResolvedValue({ sent: true });
    const baseTakeover = {
      id: "takeover-cashier-1",
      projectId: "proj-1",
      contractId: "contract-1",
      contractVersionId: "version-1",
      paymentTermsVersionId: "terms-1",
      takeoverStatus: "pending_finance",
      signedAt: new Date("2025-05-01T00:00:00Z"),
      historicalSettledCents: 0n,
      historicalPaidCents: 0n,
      historicalAdvancePaidCents: 0n,
      historicalBalanceConfirmedByUserId: null,
      historicalBalanceConfirmedAt: null,
      createdByUserId: "staff-1",
      submittedAt: new Date("2026-12-09T01:00:00Z"),
      confirmedAt: null,
      activatedAt: null,
      reviewComment: null,
      createdAt: new Date("2026-12-09T01:00:00Z"),
      updatedAt: new Date("2026-12-09T01:00:00Z")
    };
    const baseContract = {
      id: "contract-1",
      projectId: "proj-1",
      code: null,
      temporaryCode: "HT-TK-CASHIER",
      name: "出纳期初核对合同",
      contractTypeKey: "material_purchase",
      counterparty: "测试供应商",
      companyEntityId: "comp-1",
      companyEntityName: "我方公司",
      updatedAt: new Date("2026-12-09T01:00:00Z")
    };
    const baseVersion = {
      id: "version-1",
      contractId: "contract-1",
      status: "draft",
      amountCents: 10_000_000n,
      amountYuan: new Prisma.Decimal("100000.00"),
      amountLimitType: "capped",
      signingSubjectType: "our_company",
      defaultTaxRatePercent: new Prisma.Decimal("13"),
      invoiceType: "vat_special",
      paymentAgreementText: "按期初确认付款",
      draftRevision: 2,
      draftData: {
        simpleForm: {
          contractName: "出纳期初核对合同",
          contractNo: "",
          contractTypeKey: "material_purchase",
          contractRelationship: "in_ledger",
          amountNature: "fixed",
          amountYuan: 100_000,
          taxRatePercent: "13",
          invoiceType: "vat_special",
          pricingMode: "fixed_total_price",
          signDate: "2025-05-01",
          partyA: { companyId: "comp-1", name: "我方公司" },
          partyB: { name: "测试供应商" },
          paymentTermsText: "按期初确认付款"
        },
        simpleTakeover: {
          entry: "simple_takeover",
          historicalSettledYuan: 0,
          historicalPaidYuan: 0,
          signedScanIds: ["scan-1"],
          originalContractTypeKey: "material_purchase"
        }
      },
      updatedAt: new Date("2026-12-09T01:00:00Z")
    };
    const makeCashierTx = () => ({
      $queryRaw: jest.fn().mockResolvedValue([{ id: "takeover-cashier-1" }]),
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue({ ...baseTakeover }),
        update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
          ...baseTakeover,
          ...data
        }))
      },
      contract: { findUnique: jest.fn().mockResolvedValue({ ...baseContract }) },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({ ...baseVersion }),
        update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
          ...baseVersion,
          ...data
        }))
      },
      project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", code: "JGXM-001", name: "测试项目" }) },
      fileObject: {
        findMany: jest.fn().mockResolvedValue([
          { id: "scan-1", originalName: "已签合同.pdf", mimeType: "application/pdf", sizeBytes: 1024, createdAt: new Date("2026-06-01T00:00:00Z") }
        ])
      },
      position: {
        findUnique: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([{ id: "pos-accountant" }, { id: "pos-cashier" }])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ userId: "accountant-1" }, { userId: "cashier-1" }])
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([{ userId: "cashier-1" }])
      },
      user: {
        findUnique: jest.fn().mockResolvedValue({ name: "梁昆艳" }),
        findMany: jest.fn().mockResolvedValue([
          { id: "accountant-1", name: "曾颖", phone: "13800001005" },
          { id: "cashier-1", name: "梁昆艳", phone: "13800001006" }
        ])
      }
    });

    // 1. finance_staff sees canCashierFill=true (and canFinanceReview=false) on pending_cashier, submits opening paid (locks settled), and notifies finance_director
    const confirmTx = makeCashierTx();
    confirmTx.contractTakeover.findUnique.mockResolvedValue({
      ...baseTakeover,
      takeoverStatus: "pending_cashier",
      historicalSettledCents: 6_000_000n,
      historicalPaidCents: 0n
    });
    const { service: cashierService } = await buildService(confirmTx, { roles: ["finance_staff"] });
    const beforeSnap = await cashierService.get("takeover-cashier-1", "cashier-1");
    expect(beforeSnap.canCashierFill).toBe(true);
    expect(beforeSnap.canFinanceReview).toBe(false);

    const submitted = await cashierService.cashierSubmit("takeover-cashier-1", "cashier-1", {
      historicalPaidYuan: 40_000,
      note: "已核对银行流水",
      password: "pw"
    });
    expect(submitted.takeover.takeoverStatus).toBe("pending_finance_review");
    expect(confirmTx.contractTakeover.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          takeoverStatus: "pending_finance_review",
          historicalPaidCents: 4_000_000n,
          cashierFilledByUserId: "cashier-1",
          cashierNote: "已核对银行流水"
        })
      })
    );

    const rejectTx = makeCashierTx();
    rejectTx.contractTakeover.findUnique.mockResolvedValue({
      ...baseTakeover,
      takeoverStatus: "pending_cashier"
    });
    const { service: cashierRejectService } = await buildService(rejectTx, { roles: ["finance_staff"] });
    const rejected = await cashierRejectService.cashierReject("takeover-cashier-1", "cashier-1", "期初金额凭证不完整");
    expect(rejected.takeover.takeoverStatus).toBe("returned");
    expect(rejectTx.contractTakeover.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ takeoverStatus: "needs_supplement", reviewComment: "期初金额凭证不完整" })
      })
    );

    // 2. submitReview notifies ONLY finance_staff (cashier), never finance_accountant
    const submitTx = makeCashierTx();
    submitTx.contractTakeover.findUnique.mockResolvedValue({
      ...baseTakeover,
      takeoverStatus: "draft"
    });
    submitTx.userPosition.findMany.mockResolvedValue([{ userId: "cashier-1" }]);
    submitTx.user.findMany.mockResolvedValue([
      { id: "cashier-1", name: "梁昆艳", phone: "13800001006" }
    ]);
    const queueDuty = jest.fn().mockResolvedValue(true);
    const afterCommit = jest.fn().mockResolvedValue(undefined);
    const submitModule = await Test.createTestingModule({
      providers: [
        ContractSimpleTakeoverService,
        { provide: PrismaService, useValue: { $transaction: jest.fn((cb: (c: typeof submitTx) => Promise<unknown>) => cb(submitTx)) } },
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
        { provide: IndependentRejectionNotificationService, useValue: { queueDuty, afterCommit } },
        { provide: OperatingSourceReplayService, useValue: { append: jest.fn() } },
        { provide: OperationalWriteFreezeService, useValue: { assertCanWrite: jest.fn() } }
      ]
    }).compile();

    const submitService = submitModule.get(ContractSimpleTakeoverService);
    await submitService.submitReview("takeover-cashier-1", "staff-1");

    expect(submitTx.position.findMany).toHaveBeenCalledWith({
      where: { key: { in: ["finance_staff"] } },
      select: { id: true }
    });
    expect(submitTx.user.findMany).toHaveBeenCalledWith({
      where: { id: { in: ["cashier-1"] }, isActive: true },
      select: { id: true, name: true, phone: true }
    });
    expect(sendSms).not.toHaveBeenCalled();
    expect(queueDuty).toHaveBeenCalledTimes(1);
    expect(queueDuty).toHaveBeenCalledWith(
      submitTx,
      expect.objectContaining({
        domain: "fund_ledger",
        reviewKind: "contract_simple_takeover_cashier",
        businessId: "takeover-cashier-1",
        recipientUserIds: ["cashier-1"],
        actorUserId: "staff-1",
        stage: "cashier"
      })
    );
  });

  it("S1-1 (#758): blocks super_admin dual-role bypass across create, edit, financeConfirm, approveReview, and delete_pristine_draft", async () => {
    const adminTx = {
      ...makeApproveTx({}),
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-sa" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-sa", key: "super_admin" }]) }
    };
    const { service: dualAdminService, auth } = await buildService(adminTx, {
      roles: ["contract_staff", "contract_director", "finance_director"]
    });
    await expect(
      dualAdminService.create("admin-dual", { projectId: "proj-1", form: { contractName: "越权创建" } })
    ).rejects.toThrow(ForbiddenException);
    await expect(
      dualAdminService.save("takeover-1", "admin-dual", { form: { contractName: "修改" } })
    ).rejects.toThrow(ForbiddenException);
    await expect(
      dualAdminService.financeConfirm("takeover-1", "admin-dual", { historicalSettledYuan: 0, historicalPaidYuan: 0, confirmationPassword: "pw" })
    ).rejects.toThrow(ForbiddenException);
    await expect(
      dualAdminService.approveReview("takeover-1", "admin-dual", { confirmationPassword: "pw" })
    ).rejects.toThrow(ForbiddenException);
    expect(auth.confirmPassword).not.toHaveBeenCalled();

    const abandonTx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "takeover-1" }]),
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue({
          id: "takeover-1", projectId: "proj-1", contractId: "contract-1", contractVersionId: "version-1",
          paymentTermsVersionId: "terms-1", takeoverStatus: "draft", createdByUserId: "admin-dual",
          submittedAt: null, confirmedAt: null, activatedAt: null, abandonedAt: null,
          historicalSettledCents: 0n, historicalPaidCents: 0n, historicalAdvancePaidCents: 0n,
          updatedAt: new Date("2026-06-01T00:00:00Z")
        })
      },
      contract: { findUnique: jest.fn().mockResolvedValue({ id: "contract-1" }) },
      contractVersion: { findUnique: jest.fn().mockResolvedValue({ id: "version-1", draftData: { simpleTakeover: { entry: "simple_takeover" } } }) },
      settlement: { count: jest.fn().mockResolvedValue(0) },
      paymentRequest: { count: jest.fn().mockResolvedValue(0) },
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-sa" }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-sa", key: "super_admin" }]) }
    };
    const { service: dualAbandon } = await buildService(abandonTx, { roles: ["contract_staff"] });
    await expect(
      dualAbandon.abandon("takeover-1", "admin-dual", { action: "delete_pristine_draft" })
    ).rejects.toThrow("放弃申请");
  });

  it("S1-1 (#758): rejects invalid, pre-1900, and future signDate on create and save", async () => {
    const baseTx = {
      ...makeApproveTx({}),
      project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", name: "测试项目", isActive: true }) }
    };
    const { service } = await buildService(baseTx, { roles: ["contract_staff"] });
    for (const badSignDate of ["2099-01-01", "2026-02-31", "1899-12-31", "bad-date"]) {
      await expect(
        service.create("staff-1", {
          projectId: "proj-1",
          form: { contractName: "未来日期合同", signDate: badSignDate, amountYuan: 1000 }
        })
      ).rejects.toThrow(BadRequestException);
    }
  });

  it("S1-1 (#758): checks auth & status before confirmPassword and routes self-review through confirmApprovalSelfReview", async () => {
    const wrongStatusTx = makeApproveTx({});
    wrongStatusTx.contractTakeover.findUnique.mockResolvedValue({
      ...(await wrongStatusTx.contractTakeover.findUnique()),
      takeoverStatus: "draft"
    });
    const { service: wrongStatusSvc, auth: wrongStatusAuth } = await buildService(wrongStatusTx, {
      roles: ["contract_director", "finance_director"]
    });
    await expect(
      wrongStatusSvc.approveReview("takeover-1", "director-1", { confirmationPassword: "pw" })
    ).rejects.toThrow("不在待复核状态");
    await expect(
      wrongStatusSvc.financeConfirm("takeover-1", "director-1", { confirmationPassword: "pw" })
    ).rejects.toThrow("不在待财务主管复核状态");
    expect(wrongStatusAuth.confirmPassword).not.toHaveBeenCalled();

    const approveTx = makeApproveTx({});
    const { service: noPwSvc, auth: noPwAuth } = await buildService(approveTx);
    await expect(noPwSvc.approveReview("takeover-1", "director-1", {})).rejects.toThrow("二次确认");
    expect(noPwAuth.confirmPassword).not.toHaveBeenCalled();

    const selfTx = makeApproveTx({});
    const origTakeover = await selfTx.contractTakeover.findUnique();
    selfTx.contractTakeover.findUnique.mockResolvedValue({ ...origTakeover, createdByUserId: "director-1" });
    const { service: selfSvc, auth: selfAuth } = await buildService(selfTx, { roles: ["contract_director"] });
    await expect(
      selfSvc.approveReview("takeover-1", "director-1", { confirmationPassword: "pw" })
    ).rejects.toThrow("自审原因");
    expect(selfAuth.confirmPassword).not.toHaveBeenCalled();

    await expect(
      selfSvc.approveReview("takeover-1", "director-1", { confirmationPassword: "pw", selfReviewReason: "主管本人代录并复核" })
    ).resolves.toMatchObject({ takeover: { takeoverStatus: "confirmed" } });
    expect(selfAuth.confirmPassword).toHaveBeenCalledTimes(1);
  });

  it("records contract_takeover.simple.file.read audit and notifies DownloadAnomalyMonitorService on readSignedScan, and supports temp-file uploadSignedScan", async () => {
    const pdfBytes = Buffer.from("%PDF-1.4\nscan-payload");
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: "takeover-read-1" }]),
      contractTakeover: {
        findUnique: jest.fn().mockResolvedValue({
          id: "takeover-read-1",
          projectId: "proj-1",
          contractId: "contract-1",
          contractVersionId: "version-1",
          paymentTermsVersionId: "terms-1",
          takeoverStatus: "draft",
          createdByUserId: "staff-1",
          historicalSettledCents: 0n,
          historicalPaidCents: 0n,
          historicalAdvancePaidCents: 0n,
          createdAt: new Date("2026-12-09T01:00:00Z"),
          updatedAt: new Date("2026-12-09T01:00:00Z")
        })
      },
      contract: {
        findUnique: jest.fn().mockResolvedValue({
          id: "contract-1",
          projectId: "proj-1",
          name: "历史采购合同",
          counterparty: "供应商甲",
          contractTypeKey: "material_purchase"
        })
      },
      contractVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "version-1",
          contractId: "contract-1",
          draftData: {
            simpleTakeover: {
              entry: "simple_takeover",
              signedScanIds: ["scan-1"]
            }
          }
        }),
        update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
          id: "version-1",
          contractId: "contract-1",
          amountCents: 100_00n,
          amountYuan: null,
          amountLimitType: "fixed",
          taxRate: 13,
          draftData: data.draftData
        }))
      },
      project: { findUnique: jest.fn().mockResolvedValue({ id: "proj-1", code: "JG-01", name: "测试项目" }) },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "scan-1",
          originalName: "历史合同盖章件.pdf",
          mimeType: "application/pdf",
          sizeBytes: pdfBytes.length
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "scan-2",
            originalName: "大体积扫描件.pdf",
            mimeType: "application/pdf",
            sizeBytes: pdfBytes.length,
            createdAt: new Date("2026-12-09T01:00:00Z")
          }
        ])
      },
      user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([]) },
      position: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const prisma = {
      $transaction: jest.fn(async (run: (client: typeof tx) => Promise<unknown>) => run(tx))
    };
    const visibility = {
      effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_staff"]),
      visibleProjectIds: jest.fn().mockResolvedValue(["proj-1"])
    };
    const files = {
      getFileBuffer: jest.fn().mockResolvedValue({ buffer: pdfBytes }),
      uploadPrivateFileFromTempFile: jest.fn().mockResolvedValue({ id: "scan-2" }),
      discardUnlinkedGeneratedFiles: jest.fn().mockResolvedValue(undefined)
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const downloadAnomalyMonitor = {
      recordDownloadAndInspect: jest.fn().mockResolvedValue({
        alerted: false,
        suppressedByCooldown: false,
        windowFileCount: 1,
        windowTotalBytes: pdfBytes.length,
        channelsNotified: []
      })
    };

    const service = new ContractSimpleTakeoverService(
      prisma as never,
      visibility as never,
      files as never,
      audit as never,
      { assertCanWrite: jest.fn() } as never,
      undefined,
      undefined,
      undefined,
      undefined,
      downloadAnomalyMonitor as never
    );

    const readResult = await service.readSignedScan("takeover-read-1", "staff-1", "scan-1");
    expect(readResult).toEqual({
      buffer: pdfBytes,
      fileName: "历史合同盖章件.pdf",
      mimeType: "application/pdf"
    });
    expect(audit.record).toHaveBeenCalledWith(tx, {
      actorUserId: "staff-1",
      action: "contract_takeover.simple.file.read",
      businessType: "contract_takeover",
      businessId: "takeover-read-1",
      metadata: {
        fileId: "scan-1",
        originalName: "历史合同盖章件.pdf",
        sizeBytes: pdfBytes.length
      }
    });
    expect(downloadAnomalyMonitor.recordDownloadAndInspect).toHaveBeenCalledWith({
      actorUserId: "staff-1",
      fileCount: 1,
      totalBytes: pdfBytes.length,
      source: "file_download",
      targetLabel: "历史合同盖章件.pdf"
    });

    const tempDir = await mkdtemp(join(tmpdir(), "jg-takeover-scan-"));
    try {
      const tempPath = join(tempDir, "big-scan.tmp");
      await writeFile(tempPath, pdfBytes);
      const uploaded = await service.uploadSignedScan("takeover-read-1", "staff-1", {
        originalname: "大体积扫描件.pdf",
        mimetype: "application/pdf",
        size: pdfBytes.length,
        path: tempPath
      });
      expect(uploaded.file.id).toBe("scan-2");
      expect(files.uploadPrivateFileFromTempFile).toHaveBeenCalledWith({
        originalName: "大体积扫描件.pdf",
        mimeType: "application/pdf",
        sizeBytes: pdfBytes.length,
        uploadedByUserId: "staff-1",
        tempFilePath: tempPath
      });
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("isolates external_affiliate in getProjectParties and hard-blocks affiliate/upward takeover creation on self_operated projects", async () => {
    const tx = {
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "proj-1",
          name: "自营项目",
          isActive: true,
          contractingMode: "self_operated"
        })
      },
      projectAffiliateAssignment: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      projectParticipatingCompany: {
        findMany: jest.fn().mockResolvedValue([
          {
            companyEntityId: "company-gc-1",
            companyNameSnapshot: "我方总包公司",
            companyCreditCodeSnapshot: "91310000GC",
            effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
            endedAt: null
          }
        ])
      }
    };
    const { service } = await buildService(tx);
    const servicePrisma = (service as unknown as { prisma: Record<string, unknown> }).prisma;
    servicePrisma.projectAffiliateAssignment = tx.projectAffiliateAssignment;
    servicePrisma.projectParticipatingCompany = tx.projectParticipatingCompany;
    const parties = await service.getProjectParties("staff-1", "proj-1");
    expect(parties.constructionEnterprise).toBeNull();
    expect(tx.projectAffiliateAssignment.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          projectId: "proj-1",
          assignmentKind: "external_affiliate"
        })
      })
    );

    await expect(
      service.create("staff-1", {
        projectId: "proj-1",
        form: {
          contractName: "表外历史合同",
          contractRelationship: "affiliate"
        }
      })
    ).rejects.toThrow("自营总包项目无外部施工企业，不支持表外或对上合同接管");

    await expect(
      service.create("staff-1", {
        projectId: "proj-1",
        form: {
          contractName: "对上历史合同",
          contractRelationship: "upward"
        }
      })
    ).rejects.toThrow("自营总包项目无外部施工企业，不支持表外或对上合同接管");
  });

  describe("4-step serial cashier/finance-director split (#416)", () => {
    function makeSerialTx(overrides: Record<string, unknown> = {}) {
      const takeover = {
        id: "tk-serial-1",
        projectId: "proj-1",
        contractId: "contract-serial-1",
        contractVersionId: "version-serial-1",
        paymentTermsVersionId: "terms-serial-1",
        takeoverStatus: "pending_cashier",
        createdByUserId: "staff-1",
        submittedByUserId: "staff-1",
        submittedAt: new Date("2026-12-23T01:00:00Z"),
        signedAt: new Date("2026-06-01T00:00:00Z"),
        historicalSettledCents: 5_000_000n,
        historicalPaidCents: 0n,
        historicalAdvancePaidCents: 0n,
        cashierFilledByUserId: null as string | null,
        cashierFilledAt: null as Date | null,
        cashierNote: null as string | null,
        historicalBalanceConfirmedByUserId: null as string | null,
        historicalBalanceConfirmedAt: null as Date | null,
        financeReviewNote: null as string | null,
        historicalInitialSettlementId: null,
        reviewComment: null as string | null,
        confirmedAt: null,
        activatedAt: null,
        abandonedAt: null,
        abandonReason: null,
        createdAt: new Date("2026-12-23T00:00:00Z"),
        updatedAt: new Date("2026-12-23T01:00:00Z"),
        ...overrides
      };
      const contract = {
        id: "contract-serial-1",
        projectId: "proj-1",
        code: null,
        temporaryCode: "HT-TK-SERIAL",
        name: "历史分包合同",
        contractTypeKey: "labor_subcontract",
        counterparty: "劳务公司乙",
        companyEntityName: "我方公司甲",
        source: "historical_takeover"
      };
      const version = {
        id: "version-serial-1",
        contractId: "contract-serial-1",
        versionNo: 1,
        status: "draft",
        draftRevision: 1,
        amountCents: 10_000_000n,
        amountYuan: new Prisma.Decimal("100000"),
        amountLimitType: "capped",
        signingSubjectType: "our_company",
        settlementMode: "settlement_required",
        draftData: {
          simpleForm: {
            contractName: "历史分包合同",
            contractTypeKey: "labor_subcontract",
            contractRelationship: "in_ledger",
            partyA: { name: "我方公司甲" },
            partyB: { name: "劳务公司乙" },
            amountYuan: 100_000,
            signDate: "2026-06-01"
          },
          simpleTakeover: {
            entry: "simple_takeover",
            historicalSettledYuan: 50_000,
            historicalPaidYuan: 0,
            signedScanIds: ["scan-1"],
            originalContractTypeKey: "labor_subcontract"
          }
        }
      };
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: takeover.id }]),
        contractTakeover: {
          findUnique: jest.fn().mockImplementation(async () => ({ ...takeover })),
          update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
            Object.assign(takeover, data);
            return { ...takeover };
          })
        },
        contract: { findUnique: jest.fn().mockResolvedValue({ ...contract }) },
        contractVersion: {
          findUnique: jest.fn().mockImplementation(async () => ({ ...version })),
          update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
            Object.assign(version, data);
            return { ...version };
          })
        },
        project: {
          findUnique: jest.fn().mockResolvedValue({
            id: "proj-1",
            name: "测试项目",
            isActive: true,
            contractingMode: "external_construction_enterprise"
          })
        },
        fileObject: {
          findMany: jest.fn().mockResolvedValue([
            { id: "scan-1", originalName: "扫描件.pdf", mimeType: "application/pdf", sizeBytes: 1024, createdAt: new Date("2026-12-23T00:00:00Z") }
          ])
        },
        position: {
          findUnique: jest.fn().mockResolvedValue({ id: "pos-contract-dir" }),
          findMany: jest.fn().mockResolvedValue([{ id: "pos-role" }])
        },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([{ userId: "target-user-1" }])
        },
        projectMember: {
          findMany: jest.fn().mockResolvedValue([])
        },
        user: {
          findUnique: jest.fn().mockImplementation(async ({ where }: { where: { id: string } }) => ({
            name: where.id === "cashier-1" ? "出纳张" : where.id === "fin-dir-1" ? "财务主管李" : "用户"
          })),
          findMany: jest.fn().mockResolvedValue([{ id: "target-user-1", name: "办理人", phone: "13800001001" }])
        }
      };
      return { tx, takeover, version };
    }

    it("rejects non-zero historicalPaidYuan from contract_staff on create and save", async () => {
      const { tx } = makeSerialTx({ takeoverStatus: "draft" });
      const { service } = await buildService(tx, { roles: ["contract_staff"] });

      await expect(
        service.create("staff-1", {
          projectId: "proj-1",
          form: { contractName: "历史分包合同", amountYuan: 100_000 },
          historicalSettledYuan: 50_000,
          historicalPaidYuan: 10_000
        })
      ).rejects.toThrow("合同经办人不可填写期初已付/已收金额");

      await expect(
        service.save("tk-serial-1", "staff-1", {
          form: { contractName: "历史分包合同", amountYuan: 100_000 },
          historicalSettledYuan: 50_000,
          historicalPaidYuan: 1
        })
      ).rejects.toThrow("合同经办人不可填写期初已付/已收金额");
    });

    it("allows cashier explicit 0 yuan confirmation, blocks settled tampering, blocks finance_director/accountant from cashierSubmit, and requires cashierFilledAt for financeConfirm", async () => {
      const { tx } = makeSerialTx({ takeoverStatus: "pending_cashier" });

      // finance_director and finance_accountant cannot call cashierSubmit
      const { service: finDirSvc } = await buildService(tx, { roles: ["finance_director"] });
      await expect(
        finDirSvc.cashierSubmit("tk-serial-1", "fin-dir-1", { historicalPaidYuan: 0, password: "pw" })
      ).rejects.toThrow(ForbiddenException);

      const { service: acctSvc } = await buildService(tx, { roles: ["finance_accountant"] });
      await expect(
        acctSvc.cashierSubmit("tk-serial-1", "acct-1", { historicalPaidYuan: 0, password: "pw" })
      ).rejects.toThrow(ForbiddenException);

      // cashier cannot tamper with historicalSettledYuan
      const { service: cashierSvc } = await buildService(tx, { roles: ["finance_staff"] });
      await expect(
        cashierSvc.cashierSubmit("tk-serial-1", "cashier-1", {
          historicalSettledYuan: 99_999,
          historicalPaidYuan: 0,
          password: "pw"
        })
      ).rejects.toThrow("不可修改历史已结算金额");

      // cashier explicitly submits 0 yuan -> sets cashierFilledAt and advances to pending_finance_review
      const afterCashier = await cashierSvc.cashierSubmit("tk-serial-1", "cashier-1", {
        historicalPaidYuan: 0,
        note: "核查流水确认接管前未付款",
        password: "pw"
      });
      expect(afterCashier.takeover.takeoverStatus).toBe("pending_finance_review");
      expect(afterCashier.takeover.historicalPaidYuan).toBe(0);
      expect(afterCashier.takeover.cashierFilledByName).toBe("出纳张");
      expect(afterCashier.takeover.cashierFilledAt).not.toBeNull();
      expect(afterCashier.takeover.cashierNote).toBe("核查流水确认接管前未付款");
      expect(afterCashier.canCashierFill).toBe(false);

      // finance_staff and finance_accountant cannot call financeConfirm
      await expect(
        cashierSvc.financeConfirm("tk-serial-1", "cashier-1", { password: "pw" })
      ).rejects.toThrow(ForbiddenException);
      await expect(
        acctSvc.financeConfirm("tk-serial-1", "acct-1", { password: "pw" })
      ).rejects.toThrow(ForbiddenException);

      // finance_director cannot tamper with amounts in financeConfirm
      await expect(
        finDirSvc.financeConfirm("tk-serial-1", "fin-dir-1", { historicalPaidYuan: 100, password: "pw" })
      ).rejects.toThrow("不可修改历史结算金额或期初已付/已收金额");

      // finance_director sees canFinanceReview=true and approves -> pending_review
      const finSnap = await finDirSvc.get("tk-serial-1", "fin-dir-1");
      expect(finSnap.canFinanceReview).toBe(true);
      expect(finSnap.canContractReview).toBe(false);

      const afterFinance = await finDirSvc.financeConfirm("tk-serial-1", "fin-dir-1", {
        note: "期初已付 0 元核对无误",
        historicalInvoicedYuan: "12345.67",
        password: "pw"
      });
      expect(afterFinance.takeover.takeoverStatus).toBe("pending_review");
      expect(afterFinance.takeover.financeReviewedByName).toBe("财务主管李");
      expect(afterFinance.takeover.financeReviewedAt).not.toBeNull();
      expect(afterFinance.takeover.financeReviewNote).toBe("期初已付 0 元核对无误");
      expect(afterFinance.takeover.historicalInvoicedCents).toBe("1234567");
      expect(afterFinance.takeover.historicalInvoicedYuan).toBe(12345.67);

      // financeConfirm fails if cashierFilledAt is missing (corrupted state guard)
      const { tx: noCashierTx } = makeSerialTx({
        takeoverStatus: "pending_finance_review",
        cashierFilledAt: null
      });
      const { service: guardSvc } = await buildService(noCashierTx, { roles: ["finance_director"] });
      await expect(
        guardSvc.financeConfirm("tk-serial-1", "fin-dir-1", { password: "pw" })
      ).rejects.toThrow("出纳尚未填写期初已付/已收金额");
    });

    it("supports targeted returns from finance_director (cashier vs applicant) and contract_director (applicant vs cashier)", async () => {
      // 1. financeReject default returnTarget="cashier" -> pending_cashier, clears cashierFilledAt
      const { tx: tx1, takeover: tk1 } = makeSerialTx({
        takeoverStatus: "pending_finance_review",
        historicalPaidCents: 3_000_000n,
        cashierFilledByUserId: "cashier-1",
        cashierFilledAt: new Date("2026-12-23T02:00:00Z")
      });
      const { service: finSvc1 } = await buildService(tx1, { roles: ["finance_director"] });
      const res1 = await finSvc1.financeReject("tk-serial-1", "fin-dir-1", {
        reason: "漏计一笔银行承兑付款",
        returnTarget: "cashier"
      });
      expect(res1.takeover.takeoverStatus).toBe("pending_cashier");
      expect(tk1.cashierFilledAt).toBeNull();
      expect(tk1.reviewComment).toBe("漏计一笔银行承兑付款");

      // 2. financeReject returnTarget="applicant" -> returned (needs_supplement), resets paid & cashier trace
      const { tx: tx2, takeover: tk2 } = makeSerialTx({
        takeoverStatus: "pending_finance_review",
        historicalPaidCents: 3_000_000n,
        cashierFilledByUserId: "cashier-1",
        cashierFilledAt: new Date("2026-12-23T02:00:00Z")
      });
      const { service: finSvc2 } = await buildService(tx2, { roles: ["finance_director"] });
      const res2 = await finSvc2.financeReject("tk-serial-1", "fin-dir-1", {
        reason: "合同金额录入有误",
        returnTarget: "applicant"
      });
      expect(res2.takeover.takeoverStatus).toBe("returned");
      expect(tk2.historicalPaidCents).toBe(0n);
      expect(tk2.cashierFilledByUserId).toBeNull();
      expect(tk2.cashierFilledAt).toBeNull();

      // 3. contract_director rejectReview returnTarget="cashier" -> pending_cashier, clears finance review & cashierFilledAt
      const { tx: tx3, takeover: tk3 } = makeSerialTx({
        takeoverStatus: "pending_review",
        historicalPaidCents: 3_000_000n,
        cashierFilledByUserId: "cashier-1",
        cashierFilledAt: new Date("2026-12-23T02:00:00Z"),
        historicalBalanceConfirmedByUserId: "fin-dir-1",
        historicalBalanceConfirmedAt: new Date("2026-12-23T03:00:00Z")
      });
      const { service: dirSvc3 } = await buildService(tx3, { roles: ["contract_director"] });
      const res3 = await dirSvc3.rejectReview("tk-serial-1", "dir-1", {
        reason: "请出纳重核已付台账",
        returnTarget: "cashier"
      });
      expect(res3.takeover.takeoverStatus).toBe("pending_cashier");
      expect(tk3.cashierFilledAt).toBeNull();
      expect(tk3.historicalBalanceConfirmedAt).toBeNull();

      // 4. contract_director rejectReview default returnTarget="applicant" -> returned
      const { tx: tx4, takeover: tk4 } = makeSerialTx({
        takeoverStatus: "pending_review",
        historicalPaidCents: 3_000_000n,
        cashierFilledByUserId: "cashier-1",
        cashierFilledAt: new Date("2026-12-23T02:00:00Z"),
        historicalBalanceConfirmedByUserId: "fin-dir-1",
        historicalBalanceConfirmedAt: new Date("2026-12-23T03:00:00Z")
      });
      const { service: dirSvc4 } = await buildService(tx4, { roles: ["contract_director"] });
      const res4 = await dirSvc4.rejectReview("tk-serial-1", "dir-1", {
        reason: "扫描件缺少盖章页"
      });
      expect(res4.takeover.takeoverStatus).toBe("returned");
      expect(tk4.historicalPaidCents).toBe(0n);
      expect(tk4.cashierFilledAt).toBeNull();
      expect(tk4.historicalBalanceConfirmedAt).toBeNull();
    });

    it("Wave 2: allows switching projectId on draft takeover in strict order (Contract -> ContractTakeover -> ContractVersion) and blocks self_operated affiliate switch", async () => {
      const opOrder: string[] = [];
      const takeoverRow = {
        id: "tk-switch-1",
        projectId: "proj-1",
        contractId: "c-tk-1",
        contractVersionId: "cv-tk-1",
        paymentTermsVersionId: "ptv-tk-1",
        takeoverStatus: "draft",
        lifecycleStatus: "in_progress",
        signedAt: new Date("2026-06-01T00:00:00Z"),
        historicalSettledCents: 0n,
        historicalPaidCents: 0n,
        historicalAdvancePaidCents: 0n,
        createdByUserId: "staff-1",
        submittedByUserId: null,
        submittedAt: null,
        cashierFilledByUserId: null,
        cashierFilledAt: null,
        cashierNote: null,
        historicalBalanceConfirmedByUserId: null,
        historicalBalanceConfirmedAt: null,
        financeReviewNote: null,
        confirmedByUserId: null,
        confirmedAt: null,
        activatedAt: null,
        reviewComment: null,
        abandonReason: null,
        abandonedAt: null,
        createdAt: new Date("2026-12-01T00:00:00Z"),
        updatedAt: new Date("2026-12-01T00:00:00Z")
      };
      const contractRow = {
        id: "c-tk-1",
        projectId: "proj-1",
        code: null,
        temporaryCode: "HT-TK-001",
        name: "历史钢材合同",
        contractTypeKey: "material_purchase",
        counterparty: "钢材供应商",
        companyEntityId: "co-1",
        companyEntityName: "一公司",
        ownerUserId: "staff-1"
      };
      const versionRow = {
        id: "cv-tk-1",
        contractId: "c-tk-1",
        versionNo: 1,
        changeType: "original",
        status: "draft",
        draftRevision: 1,
        amountCents: 1000000n,
        amountYuan: new Prisma.Decimal("10000.0000"),
        amountLimitType: "capped",
        defaultTaxRatePercent: new Prisma.Decimal("13"),
        invoiceType: "vat_special",
        paymentAgreementText: "按月付款",
        companyEntityIdSnapshot: "co-1",
        companyEntityNameSnapshot: "一公司",
        affiliateNameSnapshot: null,
        draftData: {
          simpleTakeover: {
            entry: "simple_takeover",
            historicalSettledYuan: 0,
            historicalPaidYuan: 0,
            signedScanIds: [],
            originalContractTypeKey: "material_purchase"
          },
          simpleForm: {
            contractName: "历史钢材合同",
            contractNo: "",
            contractTypeKey: "material_purchase",
            contractRelationship: "in_ledger",
            partyA: { name: "一公司", companyId: "co-1" },
            partyB: { name: "钢材供应商" },
            amountYuan: 10000,
            taxRatePercent: "13",
            invoiceType: "vat_special",
            signDate: "2026-06-01"
          }
        },
        createdAt: new Date("2026-12-01T00:00:00Z"),
        updatedAt: new Date("2026-12-01T00:00:00Z")
      };
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([{ id: takeoverRow.id }]),
        contractTakeover: {
          findUnique: jest.fn().mockResolvedValue(takeoverRow),
          update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
            opOrder.push("contractTakeover.update");
            Object.assign(takeoverRow, data);
            return { ...takeoverRow };
          })
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue(contractRow),
          findFirst: jest.fn().mockResolvedValue(null),
          update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
            opOrder.push("contract.update");
            Object.assign(contractRow, data);
            return { ...contractRow };
          })
        },
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue(versionRow),
          update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
            opOrder.push("contractVersion.update");
            Object.assign(versionRow, data);
            return { ...versionRow };
          })
        },
        paymentTermsVersion: { update: jest.fn().mockResolvedValue({}) },
        contractPartySnapshot: {
          findUnique: jest.fn().mockResolvedValue(null),
          upsert: jest.fn().mockResolvedValue({})
        },
        project: {
          findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
            where.id === "proj-self"
              ? { id: "proj-self", name: "自营项目", isActive: true, contractingMode: "self_operated" }
              : { id: where.id, name: "目标项目二", isActive: true, contractingMode: "affiliated" }
          )
        },
        projectParticipatingCompany: {
          findFirst: jest.fn(async ({ where }: { where: { projectId: string } }) =>
            where.projectId === "proj-2"
              ? { companyEntityId: "co-2", companyNameSnapshot: "二公司" }
              : null
          )
        },
        companyEntity: {
          findUnique: jest.fn().mockResolvedValue({ id: "co-2", isActive: true, currentVersionNo: 1 })
        },
        companyEntityVersion: {
          findUnique: jest.fn().mockResolvedValue({
            id: "co-v2",
            companyEntityId: "co-2",
            versionNo: 1,
            name: "二公司",
            unifiedSocialCreditCode: "91530000CO2",
            registeredAddress: "昆明市二址"
          })
        },
        projectAffiliateAssignment: { findFirst: jest.fn().mockResolvedValue(null) },
        fileObject: { findMany: jest.fn().mockResolvedValue([]) },
        user: { findUnique: jest.fn().mockResolvedValue({ id: "staff-1", name: "合同员", isActive: true }) },
        userPosition: { findMany: jest.fn().mockResolvedValue([]) },
        position: { findMany: jest.fn().mockResolvedValue([]) }
      };
      const service = new ContractSimpleTakeoverService(
        { $transaction: jest.fn(async (cb: (client: unknown) => Promise<unknown>) => cb(tx)) } as never,
        {
          effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_staff"]),
          visibleProjectIds: jest.fn().mockResolvedValue(["proj-1", "proj-2", "proj-self"])
        } as never,
        {} as never,
        { record: jest.fn().mockResolvedValue(undefined) } as never,
        { assertCanWrite: jest.fn() } as never
      );

      // Block switching an affiliate takeover onto a self_operated project
      await expect(
        service.save("tk-switch-1", "staff-1", {
          projectId: "proj-self",
          form: { contractName: "表外迁自营", contractRelationship: "affiliate" }
        })
      ).rejects.toThrow("自营总包项目");

      // Valid switch updates Contract -> ContractTakeover -> ContractVersion in strict order
      const saved = await service.save("tk-switch-1", "staff-1", {
        projectId: "proj-2",
        form: {
          contractName: "历史钢材合同",
          contractRelationship: "in_ledger",
          partyA: { name: "二公司", companyId: "co-2" }
        }
      });

      expect(saved.takeover.projectId).toBe("proj-2");
      expect(contractRow.projectId).toBe("proj-2");
      expect(opOrder).toEqual([
        "contract.update",
        "contractTakeover.update",
        "contractVersion.update"
      ]);
      expect(tx.contractVersion.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            companyEntityIdSnapshot: "co-2",
            companyEntityVersionId: "co-v2",
            companyEntityNameSnapshot: "二公司"
          })
        })
      );
    });
  });

  describe("listTaxFactRevisions", () => {
    it("enforces read permission and delegates to ContractTaxFactsService.list", async () => {
      const takeover = {
        id: "tk-tax-1",
        projectId: "proj-1",
        takeoverStatus: "confirmed",
        createdByUserId: "staff-1",
        submittedByUserId: "staff-1",
        cashierFilledByUserId: "cashier-1",
        historicalBalanceConfirmedByUserId: "finance-1",
        confirmedByUserId: "director-1"
      };
      const expectedPayload = {
        contractId: "c-1",
        current: { invoiceType: "vat_special", taxMode: "single_rate", defaultTaxRatePercent: "13", status: "confirmed", source: null, revision: 1 },
        rows: [],
        revisions: []
      };
      const taxFacts = { list: jest.fn().mockResolvedValue(expectedPayload) };
      const prisma = {
        contractTakeover: { findUnique: jest.fn().mockResolvedValue(takeover) },
        userPosition: { findFirst: jest.fn().mockResolvedValue(null) }
      };
      const visibility = {
        effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_staff"])
      };
      const service = new ContractSimpleTakeoverService(
        prisma as never,
        visibility as never,
        {} as never,
        { record: jest.fn() } as never,
        { assertCanWrite: jest.fn() } as never,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        taxFacts as never
      );

      await expect(service.listTaxFactRevisions("tk-tax-1", "viewer-1")).resolves.toEqual(expectedPayload);
      expect(taxFacts.list).toHaveBeenCalledWith("proj-1", "tk-tax-1", "viewer-1");

      visibility.effectiveRoleKeys.mockResolvedValueOnce([]);
      await expect(service.listTaxFactRevisions("tk-tax-1", "outsider-1")).rejects.toThrow(ForbiddenException);

      prisma.contractTakeover.findUnique.mockResolvedValueOnce(null);
      await expect(service.listTaxFactRevisions("tk-missing", "viewer-1")).rejects.toThrow(NotFoundException);
    });
  });
});
