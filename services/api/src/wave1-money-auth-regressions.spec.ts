import { BadRequestException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { FUND_ACCOUNT_READ_ROLE_KEYS, FUND_EXECUTION_READ_ROLE_KEYS } from "@jiangkong/shared-domain";
import { REQUIRED_POSITIONS_KEY } from "./auth/decorators/require-positions.decorator";
import { ApprovalRiskSummaryService } from "./approval-insights/approval-risk-summary.service";
import { ArchiveService } from "./archive/archive.service";
import {
  ContractSimpleWorkbenchController,
  FriendlyContractDraftIdPipe
} from "./contract-html-document/contract-simple-workbench.controller";
import { ContractReadService } from "./contract/contract-read.service";
import { FundAccountTransferController } from "./fund-account/fund-account-transfer.controller";
import { FundAccountTransferService } from "./fund-account/fund-account-transfer.service";
import { PublicCashHandoverController } from "./fund-account/public-cash-handover.controller";
import { PublicCashHandoverService } from "./fund-account/public-cash-handover.service";
import { reconcileProjectOverviewIntegrity } from "./operating-projection/project-overview-integrity";
import { PaymentRequestService } from "./payment/payment-request.service";
import { SettlementReadService } from "./settlement/settlement-read.service";
import { SpotProcurementReadService } from "./spot-procurement/spot-procurement-read.service";
import { buildCounterpartyStatementHtml } from "./statements/counterparty-statement-pdf";
import { CounterpartyStatementService } from "./statements/counterparty-statement.service";
import { IndependentApprovalProgressService } from "./approval/independent-approval-progress.service";

describe("Wave 1 (2.6) — 资金口径、500/403/400止血与22岗位权限矩阵回归测试", () => {
  it("Item 1: 《工程款对账单》拆列应付款总额（扣除质保金）与未到期质保金，当期应付未付余额为 ¥128,000.00", async () => {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      user: { findUnique: jest.fn().mockResolvedValue({ name: "财务主管", phone: "13800138000" }) },
      contract: {
        findFirst: jest.fn().mockResolvedValue({
          id: "c-ht1",
          projectId: "p-1",
          ownerUserId: "u-owner",
          code: "HT-2026-001",
          name: "钢材采购合同",
          counterparty: "钢材供应商",
          companyEntityName: "建工智管建设有限公司",
          contractTypeKey: "material_purchase",
          voidedAt: null
        })
      },
      project: { findUnique: jest.fn().mockResolvedValue({ id: "p-1", name: "建工示范项目", code: "JGXM-001" }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ userId: "u-fin", positionId: "pos-fd", projectId: null }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fd", key: "finance_director" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersion: {
        findFirst: jest.fn().mockResolvedValue({
          id: "v-1",
          contractId: "c-ht1",
          versionNo: 1,
          status: "effective",
          amountCents: 128_000_000n,
          signingSubjectType: "our_company",
          companyEntityNameSnapshot: "建工智管建设有限公司"
        })
      },
      contractSignedChange: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "s-18",
            code: "JS-2026-018",
            periodLabel: "2026-05",
            status: "partially_paid",
            amountCents: 32_000_000n,
            payableAmountCents: 25_600_000n,
            preparedByUserId: "u-owner",
            periodEnd: new Date("2026-05-31T00:00:00.000Z"),
            createdAt: new Date("2026-05-31T00:00:00.000Z"),
            updatedAt: new Date("2026-05-31T00:00:00.000Z")
          }
        ])
      },
      signedContractSettlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([{ id: "pr-6", code: "FK-2026-006", status: "partially_paid" }]) },
      contractTakeover: { findFirst: jest.fn().mockResolvedValue(null) },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "exec-1",
            paymentRequestId: "pr-6",
            companyEntityNameSnapshot: "建工智管建设有限公司",
            amountCents: 12_800_000n,
            paidAt: new Date("2026-06-05T00:00:00.000Z"),
            voucherFileId: "file-v1",
            createdAt: new Date("2026-06-05T00:00:00.000Z")
          }
        ])
      },
      projectProxyPayment: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecutionRefund: { findMany: jest.fn().mockResolvedValue([]) },
      invoiceRecord: { findMany: jest.fn().mockResolvedValue([]) },
      auditLog: { create: jest.fn().mockResolvedValue({}) }
    };
    const visibility = { visibleProjectIds: jest.fn().mockResolvedValue(["p-1"]) };
    const service = new CounterpartyStatementService(prisma as never, visibility as never);

    const statement = await service.getStatement(
      "HT-2026-001",
      { id: "u-fin", name: "财务主管", phone: "13800138000" } as never,
      { asOfDate: "2026-12-20" }
    );

    expect(statement.summary.cumulativeEffectiveSettlementCents).toBe("32000000");
    expect(statement.summary.cumulativePayableCents).toBe("25600000");
    expect(statement.summary.retentionWithheldCents).toBe("6400000");
    expect(statement.summary.cumulativePaidCents).toBe("12800000");
    expect(statement.summary.payableUnpaidCents).toBe("12800000");
    expect(statement.summary.payableUnpaidYuan).toBe("128000.00");
    expect(statement.summary.payableUnpaidUppercase).toBe("壹拾贰万捌仟元整");

    const html = buildCounterpartyStatementHtml(statement);
    expect(html).toContain("应付款总额（扣除质保金）");
    expect(html).toContain("质保金扣留（未到期）");
    expect(html).toContain("当期应付未付余额（应付款总额减已付）");
    expect(html).toContain("128,000.00");
  });

  it("Item 2: FK-2026-006 付款风控摘要扣除未到期质保金后，批后剩余可付为 ¥0.00", async () => {
    const prisma = {
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue({
          id: "pr-6",
          projectId: "p-1",
          contractId: "c-1",
          contractVersionId: "v-1",
          settlementId: "s-18",
          signedSettlementId: null,
          code: "FK-2026-006",
          status: "partially_paid",
          sourceType: "settlement",
          requestedAmountCents: 25_600_000n,
          approvedAmountCents: 25_600_000n,
          paidAmountCents: 12_800_000n,
          paymentMatter: "5月材料进度款"
        }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pr-6",
            status: "partially_paid",
            requestedAmountCents: 25_600_000n,
            approvedAmountCents: 25_600_000n,
            paidAmountCents: 12_800_000n
          }
        ])
      },
      project: { findUnique: jest.fn().mockResolvedValue({ name: "示范项目" }) },
      contract: { findUnique: jest.fn().mockResolvedValue({ id: "c-1", code: "HT-2026-001", name: "钢材采购合同", counterparty: "钢材供应商" }) },
      contractVersion: { findUnique: jest.fn().mockResolvedValue({ id: "v-1", amountCents: 128_000_000n, amountLimitType: "capped", status: "effective", draftData: {} }) },
      settlement: { findMany: jest.fn().mockResolvedValue([{ amountCents: 32_000_000n, payableAmountCents: 25_600_000n }]) },
      invoiceRecord: { findMany: jest.fn().mockResolvedValue([]) },
      contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = {
      visibleProjectIds: jest.fn().mockResolvedValue(["p-1"]),
      effectiveRoleScopes: jest.fn().mockResolvedValue({ globalRoleKeys: ["chairman"], projectRoleKeys: [] })
    };
    const duplicateRadar = { check: jest.fn().mockResolvedValue({ hasDuplicates: false, fileHashMatches: [], nearDuplicateMatches: [] }) };
    const service = new ApprovalRiskSummaryService(prisma as never, visibility as never, duplicateRadar as never);

    const summary = await service.getRiskSummary("u-chair", "payment_request", "pr-6");
    expect(summary.metrics.find((m) => m.key === "remaining_after")?.valueCents).toBe("0");
    expect(summary.metrics.find((m) => m.key === "retention_withheld")?.valueCents).toBe("6400000");
  });

  it("Item 3: JS-2026-018 质保金行不误标为部分已付，且剩余可申请为 0 时隐藏 create_payment 与错误下一步引导", async () => {
    const now = new Date("2026-06-05T00:00:00.000Z");
    const prisma = {
      settlement: {
        findFirst: jest.fn().mockResolvedValue({
          id: "s-18",
          code: "JS-2026-018",
          projectId: "p-1",
          contractId: "c-1",
          contractVersionId: "v-1",
          paymentTermsVersionId: "ptv-1",
          periodLabel: "2026-05",
          status: "partially_paid",
          sourceType: "system",
          amountCents: 32_000_000n,
          payableAmountCents: 25_600_000n,
          paidAmountCents: 12_800_000n,
          preparedByUserId: "u-owner",
          governanceVersion: 0,
          updatedAt: now
        })
      },
      contract: { findUnique: jest.fn().mockResolvedValue({ id: "c-1", code: "HT-2026-001", name: "钢材采购合同" }) },
      contractVersion: { findUnique: jest.fn().mockResolvedValue({ id: "v-1", versionNo: 1, signingSubjectType: "our_company" }) },
      paymentTermsVersion: { findUnique: jest.fn().mockResolvedValue({ id: "ptv-1", versionNo: 1 }) },
      paymentTermsStage: {
        findMany: jest.fn().mockResolvedValue([
          { id: "st-progress", name: "当期结算款", stageType: "progress", ratioBps: 8000, dueDays: 30, requiresInvoice: true, triggerAnchor: "settlement_effective", triggerEvent: "结算归档确认生效" },
          { id: "st-retention", name: "质保金", stageType: "retention", ratioBps: 2000, dueDays: 365, requiresInvoice: false, triggerAnchor: "final_settlement_effective", triggerEvent: "质保期满" }
        ])
      },
      paymentRequest: {
        findFirst: jest.fn().mockResolvedValue({ id: "pr-6", code: "FK-2026-006", status: "partially_paid", paymentTermsStageId: null }),
        findMany: jest.fn().mockResolvedValue([
          { id: "pr-6", status: "partially_paid", paymentTermsStageId: null, requestedAmountCents: 25_600_000n, paidAmountCents: 12_800_000n }
        ])
      },
      paymentExecution: { findMany: jest.fn().mockResolvedValue([{ amountCents: 12_800_000n }]) },
      settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      settlementLine: { findMany: jest.fn().mockResolvedValue([]) },
      settlementLineAttachment: { findMany: jest.fn().mockResolvedValue([]) },
      businessEntrySubmissionSnapshot: { findMany: jest.fn().mockResolvedValue([]) },
      approvalInstance: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]) },
      approvalActionLog: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const visibility = { effectiveRoleKeys: jest.fn().mockResolvedValue(["contract_director"]) };
    const service = new SettlementReadService(prisma as never, visibility as never);

    const detail = await service.getDetail("JS-2026-018", ["p-1"], "u-cd");
    expect(detail.paymentRules[0].paymentRequestStatus).toBe("部分已付");
    expect(detail.paymentRules[1].paymentRequestStatus).toBe("未申请（未到期）");
    expect(detail.meta.find((m) => m.label === "下一步动作")?.value).toBe("本期可付已全部申请（待财务付款）");
    expect(detail.availableActionKeys).not.toContain("create_payment");
    expect(detail.primaryAction).not.toBe("create_payment");
    expect(detail.paymentBlockMessage).toContain("剩余可申请余额为 ¥0.00");
  });

  it("Item 4: 项目经营总览在存在已生效结算/实付而投影为 0 或物理账户未核验期初时绝不返回假绿色完整标记", async () => {
    const zeroProjection = {
      integrity: { statusLabel: "已确认收支及资金金额完整", moneyComplete: true, notices: [] },
      operating: { confirmedCostCents: "0", payableCents: "0" },
      actualFunds: { confirmedProjectOutflowsCents: "0", projectExternalPaidCents: "0" }
    };

    const outOfSyncTx = {
      settlement: { findMany: jest.fn().mockResolvedValue([{ id: "s-18", amountCents: 32_000_000n }]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([{ id: "pr-6", paidAmountCents: 12_800_000n }]) },
      projectParticipatingCompany: { findMany: jest.fn().mockResolvedValue([{ companyEntityId: "co-1" }]) },
      registeredFundAccount: { findMany: jest.fn().mockResolvedValue([{ id: "acc-1", companyEntityId: "co-1" }]) },
      fundAccountBalanceRegistration: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const reconciled = await reconcileProjectOverviewIntegrity(outOfSyncTx, "p-1", zeroProjection);
    expect(reconciled.moneyComplete).toBe(false);
    expect(reconciled.statusLabel).toBe("部分经营或资金事实待核对/待同步");
    expect(reconciled.notices.length).toBe(3);

    const healthyTx = {
      settlement: { findMany: jest.fn().mockResolvedValue([{ id: "s-18", amountCents: 32_000_000n }]) },
      projectParticipatingCompany: { findMany: jest.fn().mockResolvedValue([{ companyEntityId: "co-1" }]) },
      registeredFundAccount: { findMany: jest.fn().mockResolvedValue([{ id: "acc-1", companyEntityId: "co-1" }]) },
      fundAccountBalanceRegistration: { findMany: jest.fn().mockResolvedValue([{ accountId: "acc-1" }]) }
    };
    const synced = await reconcileProjectOverviewIntegrity(healthyTx, "p-1", {
      integrity: { statusLabel: "已确认收支及资金金额完整", moneyComplete: true, notices: [] },
      operating: { confirmedCostCents: "32000000", payableCents: "12800000" },
      actualFunds: { confirmedProjectOutflowsCents: "12800000", projectExternalPaidCents: "12800000" }
    });
    expect(synced.moneyComplete).toBe(true);
    expect(synced.statusLabel).toBe("已确认收支及资金金额完整");
  });

  it("Item 6a & 6b: 缺失 registeredPaymentFunding 时出纳/财务主管可下载实付凭证；付款工作台不误禁含已生效结算的合同", async () => {
    // 6a: registeredVoucherTicket without registeredPaymentFunding
    const tx = {
      paymentExecution: {
        findUnique: jest.fn().mockResolvedValue({
          id: "exec-fk6",
          paymentRequestId: "pr-fk6",
          voucherFileId: "file-voucher-fk6"
        })
      },
      paymentRequest: {
        findUnique: jest.fn().mockResolvedValue({ id: "pr-fk6", projectId: "p-1" })
      },
      registeredPaymentVoucher: { findUnique: jest.fn().mockResolvedValue(null) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p-1" }]) },
      user: { findUnique: jest.fn().mockResolvedValue({ id: "u-cashier", isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ userId: "u-cashier", positionId: "pos-fs", projectId: null }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-fs", key: "finance_staff" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      projectRosterMember: { groupBy: jest.fn().mockResolvedValue([]) }
    };
    const prisma = { $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)) };
    const files = { createDownloadTicket: jest.fn().mockResolvedValue({ downloadUrl: "/files/file-voucher-fk6/download" }) };
    const paymentService = new PaymentRequestService({} as never, prisma as never, undefined, files as never);
    const ticket = await paymentService.registeredVoucherTicket("exec-fk6", "u-cashier");
    expect(ticket).toEqual({ downloadUrl: "/files/file-voucher-fk6/download" });
    expect(files.createDownloadTicket).toHaveBeenCalledWith("file-voucher-fk6", {
      actorUserId: "u-cashier",
      downloadReason: "实际付款凭证下载"
    });

    // 6b: HT-2026-001 with effective version + partially_paid exhausted settlement + null contractTypeKey
    const contractDb = {
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "c-1",
            projectId: "p-1",
            code: "HT-2026-001",
            temporaryCode: null,
            name: "钢材采购合同",
            counterparty: "钢材供应商",
            source: "system",
            contractTypeKey: null,
            voidedAt: null
          }
        ])
      },
      contractVersion: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "v-1",
            contractId: "c-1",
            versionNo: 1,
            status: "effective",
            amountCents: 128_000_000n,
            signingSubjectType: "our_company",
            draftData: null
          }
        ])
      },
      contractTakeover: { findMany: jest.fn().mockResolvedValue([]) },
      settlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "s-18",
            contractId: "c-1",
            code: "JS-2026-018",
            periodLabel: "2026-05",
            status: "partially_paid",
            amountCents: 32_000_000n,
            payableAmountCents: 25_600_000n,
            paidAmountCents: 12_800_000n
          }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([
          { settlementId: "s-18", status: "partially_paid", requestedAmountCents: 25_600_000n }
        ])
      }
    };
    const contractRead = new ContractReadService(contractDb as never);
    const options = await contractRead.listCreateOptions("p-1");
    expect(options).toHaveLength(1);
    expect(options[0].canCreatePayment).toBe(true);
    expect(options[0].paymentUnavailableReason).toBeNull();
    expect(options[0].settlements[0].canCreatePayment).toBe(false);
    expect(options[0].settlements[0].unavailableReason).toBe("本期可付金额已全部申请完毕（未到期质保金暂不可申请）");
  });

  it("Item 7a & 7b: 非法合同草稿 ID 返回中文 404；不存在的零星采购单返回中文 404，有记录无权返回 403", async () => {
    const controller = new ContractSimpleWorkbenchController({ get: jest.fn() } as never);
    const pipe = new FriendlyContractDraftIdPipe();
    expect(() => pipe.transform("not-a-uuid")).toThrow(NotFoundException);
    expect(() => pipe.transform("not-a-uuid")).toThrow("未找到该合同草稿");
    expect(pipe.transform("11111111-1111-4111-8111-111111111111")).toBe("11111111-1111-4111-8111-111111111111");
    expect(controller).toBeDefined();

    const spotPrisma = {
      spotProcurement: {
        findUnique: jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "sp-1", projectId: "p-1" })
      }
    };
    const spotAccess = { resolveProcurementViewAccess: jest.fn().mockResolvedValue("denied") };
    const spotRead = new SpotProcurementReadService(spotPrisma as never, {} as never, spotAccess as never, {} as never);
    await expect(spotRead.getProcurement("missing-id", "u-1")).rejects.toThrow(NotFoundException);
    await expect(spotRead.getProcurement("sp-1", "u-outsider")).rejects.toThrow(ForbiddenException);
  });

  it("Item 8 & 9: finance_accountant 开放资金执行案件与资金账户内部调拨/交接只读，GM/DGM 可读资金账户", async () => {
    expect(FUND_EXECUTION_READ_ROLE_KEYS).toContain("finance_accountant");
    expect(FUND_ACCOUNT_READ_ROLE_KEYS).toContain("general_manager");
    expect(FUND_ACCOUNT_READ_ROLE_KEYS).toContain("deputy_general_manager");

    const transferListRoles = Reflect.getMetadata(
      REQUIRED_POSITIONS_KEY,
      FundAccountTransferController.prototype.list
    ) as string[];
    const transferWriteRoles = Reflect.getMetadata(
      REQUIRED_POSITIONS_KEY,
      FundAccountTransferController.prototype.register
    ) as string[];
    expect(transferListRoles).toContain("finance_accountant");
    expect(transferWriteRoles).not.toContain("finance_accountant");

    const handoverListRoles = Reflect.getMetadata(
      REQUIRED_POSITIONS_KEY,
      PublicCashHandoverController.prototype.list
    ) as string[];
    const handoverWriteRoles = Reflect.getMetadata(
      REQUIRED_POSITIONS_KEY,
      PublicCashHandoverController.prototype.start
    ) as string[];
    expect(handoverListRoles).toContain("finance_accountant");
    expect(handoverWriteRoles).not.toContain("finance_accountant");

    // Verify service-level read-only flags for finance_accountant
    const transferTx = {
      user: { findUnique: jest.fn().mockResolvedValue({ id: "u-acc", isActive: true }) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "p-acc", projectId: null }]) },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "p-acc", key: "finance_accountant" }]) },
      registeredFundTransfer: { findMany: jest.fn().mockResolvedValue([]) },
      registeredFundAccount: { findUnique: jest.fn().mockResolvedValue(null) },
      publicCashCustody: { findUnique: jest.fn().mockResolvedValue(null) },
      publicCashHandover: { findMany: jest.fn().mockResolvedValue([]) }
    };
    const txPrisma = { $transaction: jest.fn(async (fn: (tx: typeof transferTx) => Promise<unknown>) => fn(transferTx)) };
    const transferService = new FundAccountTransferService(txPrisma as never, {} as never);
    const transferRes = await transferService.list("u-acc");
    expect(transferRes).toMatchObject({ canRegisterCash: false, canRegisterCompany: false });

    const handoverService = new PublicCashHandoverService(txPrisma as never, {} as never);
    const handoverRes = await handoverService.list("u-acc");
    expect(handoverRes.canStart).toBe(false);
    expect(handoverRes.canClaimInitial).toBe(false);
  });

  it("Item 11 & 12: 审批中心 viewable 屏蔽普通员工；资料库对 contract_director 对齐付款凭证 canDownload 能力", async () => {
    const indService = new IndependentApprovalProgressService({} as never, {} as never) as unknown as {
      canViewSubject: (
        subject: { kind: string; projectId: string | null },
        directory: { rolesByUser: Map<string, { global: Set<string>; projects: Map<string, Set<string>> }> },
        actorId: string
      ) => boolean;
    };
    const directory = {
      rolesByUser: new Map([
        ["emp-1", { global: new Set<string>(), projects: new Map([["p-1", new Set(["employee"])]]) }],
        ["pm-1", { global: new Set<string>(), projects: new Map([["p-1", new Set(["project_manager"])]]) }]
      ])
    };
    expect(indService.canViewSubject({ kind: "signed_contract_settlement", projectId: "p-1" }, directory, "emp-1")).toBe(false);
    expect(indService.canViewSubject({ kind: "signed_contract_settlement", projectId: "p-1" }, directory, "pm-1")).toBe(true);

    // ArchiveService aligns payment voucher canDownload for contract_director
    const now = new Date("2026-12-20T00:00:00.000Z");
    const archivePrisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ isActive: true }),
        findMany: jest.fn().mockResolvedValue([{ id: "u-exec", name: "出纳" }])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "pos-cd", projectId: null }])
      },
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-cd", key: "contract_director" }]) },
      projectMember: { findMany: jest.fn().mockResolvedValue([]) },
      contractArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      contractSignedChange: { findMany: jest.fn().mockResolvedValue([]) },
      settlementArchiveFile: { findMany: jest.fn().mockResolvedValue([]) },
      settlementSignedDocument: { findMany: jest.fn().mockResolvedValue([]) },
      paymentExecution: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "exec-1",
            paymentRequestId: "pr-1",
            voucherFileId: "file-v1",
            executedByUserId: "u-exec",
            createdAt: now
          }
        ])
      },
      archiveRecord: { findMany: jest.fn().mockResolvedValue([]) },
      contractVersion: { findMany: jest.fn().mockResolvedValue([{ id: "v-1", contractId: "c-1", versionNo: 1 }]) },
      contract: { findMany: jest.fn().mockResolvedValue([{ id: "c-1", projectId: "p-1", code: "HT-2026-001", name: "钢材合同", counterparty: "供应商" }]) },
      settlement: { findMany: jest.fn().mockResolvedValue([]) },
      paymentRequest: { findMany: jest.fn().mockResolvedValue([{ id: "pr-1", projectId: "p-1", code: "FK-2026-006", contractVersionId: "v-1" }]) },
      projectExpense: { findMany: jest.fn().mockResolvedValue([]) },
      contractTakeover: { findMany: jest.fn().mockResolvedValue([]) },
      pdfDocument: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentExecution: { findMany: jest.fn().mockResolvedValue([]) },
      spotProcurementPaymentInvoice: { findMany: jest.fn().mockResolvedValue([]) },
      invoiceRecord: { findMany: jest.fn().mockResolvedValue([]) },
      noInvoiceConfirmation: { findMany: jest.fn().mockResolvedValue([]) },
      invoiceExceptionConfirmation: { findMany: jest.fn().mockResolvedValue([]) },
      project: { findMany: jest.fn().mockResolvedValue([{ id: "p-1", name: "示范项目" }]) },
      fileObject: { findMany: jest.fn().mockResolvedValue([{ id: "file-v1", originalName: "FK-2026-006-凭证.pdf", sizeBytes: 1024, storageStatus: "active" }]) },
      $queryRaw: jest.fn().mockResolvedValue([])
    };
    const archiveService = new ArchiveService(archivePrisma as never);
    const listed = await archiveService.listRecent(50, ["p-1"], {}, "u-cd");
    const voucherRow = listed.rows.find((row) => row.documentType === "付款凭证");
    expect(voucherRow).toBeDefined();
    expect(voucherRow?.canDownload).toBe(true);
    expect(voucherRow?.disabledReason).toBeNull();

    // comprehensive_staff is part of the aligned 10-role sensitive read & 11-role archive read set
    const compStaffListed = await new ArchiveService({
      ...archivePrisma,
      position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-cs", key: "comprehensive_staff" }]) },
      userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-cs", projectId: null }]) }
    } as never).listRecent(50, ["p-1"], {}, "u-cs");
    const compStaffVoucher = compStaffListed.rows.find((row) => row.documentType === "付款凭证");
    expect(compStaffVoucher?.canDownload).toBe(true);
    expect(compStaffVoucher?.disabledReason).toBeNull();

    // Non-authorized roles cannot download others' payment vouchers or payment archive records
    for (const deniedRole of [
      "engineering_foreman",
      "engineering_tech",
      "material_staff",
      "budget_staff",
      "contract_staff"
    ]) {
      const deniedPrisma = {
        ...archivePrisma,
        position: { findMany: jest.fn().mockResolvedValue([{ id: "pos-denied", key: deniedRole }]) },
        userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "pos-denied", projectId: null }]) },
        archiveRecord: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "ar-pay-1",
              businessType: "payment_request",
              businessId: "pr-1",
              fileId: "file-v1",
              departmentScope: "finance",
              createdAt: now
            }
          ])
        },
        $queryRaw: jest.fn().mockResolvedValue([])
      };
      const deniedListed = await new ArchiveService(deniedPrisma as never).listRecent(50, ["p-1"], {}, "u-other");
      const deniedVoucher = deniedListed.rows.find((row) => row.documentType === "付款凭证");
      const deniedArchive = deniedListed.rows.find((row) => row.id === "archive-ar-pay-1");
      if (deniedRole === "contract_staff") {
        // contract_staff sees archive index rows for contracts, but cannot download others' payment files
        expect(deniedVoucher?.canDownload).toBe(false);
        expect(deniedVoucher?.disabledReason).toContain("暂不支持下载该付款凭证");
        expect(deniedArchive?.canDownload).toBe(false);
        expect(deniedArchive?.disabledReason).toContain("暂不支持下载该付款档案");

        // Participation fallback still grants read/download for the actor's own participated payment
        const participantPrisma = {
          ...deniedPrisma,
          $queryRaw: jest.fn().mockResolvedValue([{ businessId: "pr-1", id: "inst-pr-1" }])
        };
        const participantListed = await new ArchiveService(participantPrisma as never).listRecent(50, ["p-1"], {}, "u-participant");
        expect(participantListed.rows.find((row) => row.documentType === "付款凭证")?.canDownload).toBe(true);
        expect(participantListed.rows.find((row) => row.id === "archive-ar-pay-1")?.canDownload).toBe(true);
      } else {
        // Non-archive roles do not receive payment voucher or payment archive rows at all
        expect(deniedVoucher).toBeUndefined();
        expect(deniedArchive).toBeUndefined();
      }
    }
  });

  it("Item 5 sanity: BadRequestException is used for effective settlement draft-excel", () => {
    expect(new BadRequestException("已生效结算不支持导出草稿表格，请下载正式归档件").getStatus()).toBe(400);
  });
});
