import { Prisma } from "@prisma/client";
import type { PrismaService } from "../database/prisma.service";
import { historyExpenseUnpostedFingerprint } from "../history-expense/history-expense.domain";
import { formatStayedDuration, independentPendingWorkItems } from "./independent-pending-work-items";

const NOW = new Date("2026-12-14T10:00:00Z");
const T1 = new Date("2026-12-14T08:00:00Z");
const PROJECT_NAMES = new Map([["p-1", "测试项目一"]]);

describe("independentPendingWorkItems", () => {
  it("defensively returns empty array when Prisma delegates are missing (partial mocks)", async () => {
    const result = await independentPendingWorkItems({
      prisma: {} as unknown as PrismaService,
      userId: "u-1",
      scopes: [{ projectId: "p-1", roleKeys: ["contract_director", "finance_director"] }],
      globalRoleKeys: ["contract_director", "finance_director", "comprehensive_director", "chairman"],
      projectNameById: PROJECT_NAMES,
      evaluatedAt: NOW,
      mode: "pending"
    });
    expect(result).toEqual([]);
  });

  it("collects all 8 high-frequency daily independent flows with actionGroup, canHandle, applicantName, and SoD", async () => {
    const prisma = {
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "u-staff", name: "经办小王" },
          { id: "u-old-custodian", name: "原保管人" }
        ])
      },
      signedContractSettlement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "scs-1",
            projectId: "p-1",
            contractId: "c-1",
            ownerUserId: "u-staff",
            number: "JS-2026-01",
            amountYuan: new Prisma.Decimal("12000.0000"),
            state: "pending_review",
            submittedAt: T1,
            updatedAt: T1
          }
        ])
      },
      contractSignedChange: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "csc-1",
            contractId: "c-1",
            sequenceNo: 1,
            status: "pending_review",
            summary: "补充协议1",
            amountDeltaYuan: new Prisma.Decimal("3000.0000"),
            submittedByUserId: "u-staff",
            createdAt: T1,
            contract: { id: "c-1", projectId: "p-1", code: "HT-001", temporaryCode: null, name: "钢筋合同", voidedAt: null }
          }
        ])
      },
      externalContractApplication: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ext-seal",
            projectId: "p-1",
            applicationCode: "EXT-01",
            applicationType: "upward",
            contractName: "对上合同A",
            amountCents: 500000n,
            status: "approved_pending_seal",
            applicantUserId: "u-staff",
            updatedAt: T1
          },
          {
            id: "ext-upload",
            projectId: "p-1",
            applicationCode: "EXT-02",
            applicationType: "outside",
            contractName: "表外合同B",
            amountCents: null,
            status: "seal_approved_pending_archive",
            applicantUserId: "u-staff",
            updatedAt: T1
          },
          {
            id: "ext-confirm",
            projectId: "p-1",
            applicationCode: "EXT-03",
            applicationType: "outside",
            contractName: "表外合同C",
            amountCents: 200000n,
            status: "pending_archive_confirm",
            applicantUserId: "u-staff",
            updatedAt: T1
          }
        ])
      },
      employeeRegistration: {
        findMany: jest.fn().mockResolvedValue([
          { id: "er-1", name: "新员工甲", phone: "13800000001", status: "pending", createdAt: T1, updatedAt: T1 },
          { id: "er-2", name: "新员工乙", phone: "13800000002", status: "chairman_review", createdAt: T1, updatedAt: T1 }
        ])
      },
      paymentExecutionCorrection: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pec-1",
            paymentRequestId: "pay-pec-1",
            projectId: "p-1",
            status: "pending_confirm",
            correctionReason: "金额录错",
            correctedAmountCents: 88000n,
            requestedByUserId: "u-staff",
            createdAt: T1,
            updatedAt: T1
          }
        ])
      },
      paymentRequest: {
        findMany: jest.fn().mockResolvedValue([{ id: "pay-pec-1", code: "FK-PEC-01" }])
      },
      publicCashHandover: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pch-1",
            status: "pending",
            fromCustodianId: "u-old-custodian",
            toCustodianId: "u-actor",
            startedByUserId: "u-old-custodian",
            deliveredYuan: new Prisma.Decimal("5000.0000"),
            evidenceReference: "交接单-01",
            createdAt: T1,
            receipt: null,
            account: { publicCashCustody: { currentCustodianId: "u-old-custodian" } }
          }
        ])
      },
      operatingCostAttributionConfirmation: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ocac-1",
            projectId: "p-1",
            companyNameSnapshot: "甲公司",
            attributedAmountCents: 40000n,
            reason: "公共现金归属",
            status: "pending_review",
            requestedByUserId: "u-staff",
            requestedAt: T1
          }
        ])
      },
      fundMovement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "fm-ok",
            kind: "project_advance",
            status: "submitted",
            sourceProjectId: "p-1",
            paymentAmountCents: 99000n,
            createdByUserId: "u-staff",
            submittedByUserId: "u-staff",
            submittedAt: T1,
            updatedAt: T1
          },
          {
            id: "fm-self-sod",
            kind: "project_advance",
            status: "submitted",
            sourceProjectId: "p-1",
            paymentAmountCents: 10000n,
            createdByUserId: "u-actor",
            submittedByUserId: "u-actor",
            submittedAt: T1,
            updatedAt: T1
          }
        ])
      }
    } as unknown as PrismaService;

    const items = await independentPendingWorkItems({
      prisma,
      userId: "u-actor",
      scopes: [
        {
          projectId: "p-1",
          roleKeys: ["contract_director", "finance_director", "comprehensive_director", "chairman"]
        }
      ],
      globalRoleKeys: ["contract_director", "finance_director", "comprehensive_director", "chairman"],
      projectNameById: PROJECT_NAMES,
      evaluatedAt: NOW,
      mode: "pending"
    });

    const byId = new Map(items.map((item) => [item.id, item]));
    expect(byId.get("signed-contract-settlement:scs-1")).toMatchObject({
      businessType: "signed_contract_settlement",
      actionGroup: "review",
      canHandle: true,
      applicantName: "经办小王",
      targetPath: "/结算工作台/已签登记?projectId=p-1&contractId=c-1&settlementId=scs-1"
    });
    expect(byId.get("contract-signed-change:csc-1")).toMatchObject({
      businessType: "contract_signed_change",
      actionGroup: "review",
      canHandle: true,
      applicantName: "经办小王"
    });
    expect(byId.get("external-contract-seal:ext-seal")).toMatchObject({
      businessType: "external_contract_application",
      actionGroup: "approval",
      canHandle: true,
      applicantName: "经办小王"
    });
    expect(byId.get("external-contract-archive-upload:ext-upload")).toMatchObject({
      businessType: "external_contract_application",
      actionGroup: "supplement",
      canHandle: true
    });
    expect(byId.get("external-contract-archive-confirm:ext-confirm")).toMatchObject({
      businessType: "external_contract_application",
      actionGroup: "review",
      canHandle: true
    });
    expect(byId.get("employee-registration:er-1")).toMatchObject({
      businessType: "employee_registration",
      actionGroup: "approval",
      applicantName: "新员工甲",
      targetPath: "/员工管理?view=people&applicationId=er-1",
      canHandle: true
    });
    expect(byId.get("employee-registration:er-2")).toMatchObject({
      businessType: "employee_registration",
      actionGroup: "approval",
      applicantName: "新员工乙",
      targetPath: "/员工管理?view=people&applicationId=er-2",
      canHandle: true
    });
    expect(byId.get("payment-execution-correction:pec-1")).toMatchObject({
      businessType: "payment_execution_correction",
      businessCode: "FK-PEC-01",
      actionGroup: "review",
      targetPath: "/付款管理/pay-pec-1?tab=execution&correctionId=pec-1",
      canHandle: true
    });
    expect(byId.get("public-cash-handover:pch-1")).toMatchObject({
      businessType: "public_cash_handover",
      actionGroup: "review",
      applicantName: "原保管人",
      targetPath: "/资金账户?tab=handover&handoverId=pch-1",
      canHandle: true
    });
    expect(byId.get("operating-cost-attribution:ocac-1")).toMatchObject({
      businessType: "operating_cost_attribution_confirmation",
      actionGroup: "review",
      targetPath: "/项目经营?projectId=p-1&tab=operations&focusSection=cost-attribution&recordId=ocac-1",
      canHandle: true
    });
    // Retired fund_movement read-only ledger must not project into pendingApproval
    expect(byId.has("fund-movement:fm-ok")).toBe(false);
    expect(byId.has("fund-movement:fm-self-sod")).toBe(false);
  });

  it("collects all project operating & governance flows, enforces oral-basis & correction finance_director gating, and supports started mode", async () => {
    const prisma = {
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "u-staff", name: "经办人甲" },
          { id: "u-pm", name: "项目经理乙" },
          { id: "u-actor", name: "当前用户" }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "c-1", code: "HT-100", temporaryCode: null, name: "主体合同" }
        ])
      },
      spotProcurement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "sp-1", projectId: "p-1", code: "LC-001", status: "approved_in_progress", currentVersionId: "spv-1" }
        ])
      },
      projectUpstreamFundFact: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "uff-written",
            projectId: "p-1",
            factType: "upstream_receipt",
            entryKind: "original",
            basisType: "written",
            counterpartyName: "甲方单位",
            amountCents: 100000n,
            recordedByUserId: "u-staff",
            status: "pending_confirm",
            createdAt: T1,
            updatedAt: T1
          },
          {
            id: "uff-oral",
            projectId: "p-1",
            factType: "upstream_receipt",
            entryKind: "original",
            basisType: "oral",
            counterpartyName: "口头甲方",
            amountCents: 200000n,
            recordedByUserId: "u-staff",
            status: "pending_confirm",
            createdAt: T1,
            updatedAt: T1
          },
          {
            id: "uff-corr",
            projectId: "p-1",
            factType: "affiliate_remittance_to_company",
            entryKind: "correction",
            basisType: "written",
            counterpartyName: "施工企业更正",
            amountCents: 300000n,
            recordedByUserId: "u-staff",
            status: "pending_confirm",
            createdAt: T1,
            updatedAt: T1
          },
          {
            id: "uff-rev",
            projectId: "p-1",
            factType: "affiliate_remittance_to_company",
            entryKind: "reversal",
            basisType: "written",
            counterpartyName: "施工企业冲回",
            amountCents: 300000n,
            recordedByUserId: "u-staff",
            status: "pending_confirm",
            createdAt: T1,
            updatedAt: T1
          }
        ])
      },
      projectAffiliateContractFact: {
        findMany: jest.fn().mockResolvedValue([
          { id: "acf-1", projectId: "p-1", externalContractReference: "BW-1", counterpartyName: "分包商A", amountCents: 50000n, recordedByUserId: "u-staff", status: "pending_confirm", createdAt: T1, updatedAt: T1 }
        ])
      },
      projectAffiliateSettlementFact: {
        findMany: jest.fn().mockResolvedValue([
          { id: "asf-1", projectId: "p-1", periodLabel: "2026-11", counterpartyName: "分包商A", amountCents: 25000n, recordedByUserId: "u-staff", status: "pending_confirm", createdAt: T1, updatedAt: T1 }
        ])
      },
      projectAffiliatePaymentFact: {
        findMany: jest.fn().mockResolvedValue([
          { id: "apf-1", projectId: "p-1", entryKind: "original", basisType: "oral", counterpartyName: "分包商A", externalPaymentReference: "PAY-1", amountCents: 15000n, recordedByUserId: "u-staff", status: "pending_confirm", createdAt: T1, updatedAt: T1 }
        ])
      },
      projectAffiliateCompanyContract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "acc-1", projectId: "p-1", contractReference: "GK-1", contractName: "挂靠协议", amountCents: 60000n, recordedByUserId: "u-staff", status: "pending_confirm", createdAt: T1, updatedAt: T1 }
        ])
      },
      projectUpstreamSettlement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "us-1", projectId: "p-1", periodLabel: "2026-10", approvingPartyName: "业主方", approvedAmountCents: 80000n, recordedByUserId: "u-staff", status: "pending_confirm", voidedAt: null, createdAt: T1, updatedAt: T1 }
        ])
      },
      projectOwnerContract: {
        findMany: jest.fn().mockResolvedValue([
          { id: "oc-1", projectId: "p-1", contractCode: "YZ-01", contractName: "业主主合同", amountCents: 900000n, recordedByUserId: "u-staff", status: "pending_confirm", voidedAt: null, createdAt: T1, updatedAt: T1 }
        ])
      },
      projectOwnerContractSupplement: {
        findMany: jest.fn().mockResolvedValue([
          { id: "ocs-1", projectId: "p-1", supplementCode: "YZ-BC-01", supplementName: "业主补充1", amountDeltaCents: 100000n, recordedByUserId: "u-staff", status: "pending_confirm", voidedAt: null, createdAt: T1, updatedAt: T1 }
        ])
      },
      projectNecessaryExpenseReserveEntry: {
        findMany: jest.fn().mockResolvedValue([
          { id: "ner-1", status: "submitted", amountCents: 12000n, reason: "人工准备", preparedByUserId: "u-staff", submittedByUserId: "u-staff", attestedByUserId: null, submittedAt: T1, attestedAt: null, updatedAt: T1, reserve: { id: "r-1", projectId: "p-1", businessCode: "BY-01", title: "必要费用1" } },
          { id: "ner-2", status: "attested", amountCents: 15000n, reason: "材料准备", preparedByUserId: "u-staff", submittedByUserId: "u-staff", attestedByUserId: "u-pm", submittedAt: T1, attestedAt: T1, updatedAt: T1, reserve: { id: "r-2", projectId: "p-1", businessCode: "BY-02", title: "必要费用2" } }
        ])
      },
      projectFundDisputeEntry: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pfd-1", status: "submitted", amountCents: 33000n, disputeSummary: "争议1", preparedByUserId: "u-staff", submittedByUserId: "u-staff", attestedByUserId: null, submittedAt: T1, attestedAt: null, updatedAt: T1, dispute: { id: "d-1", projectId: "p-1", businessCode: "ZY-01", counterpartyNameSnapshot: "争议对方" } }
        ])
      },
      clearingEvent: {
        findMany: jest.fn().mockResolvedValue([
          { id: "ce-1", clearingCaseId: "cc-1", kind: "withhold", workflowStatus: "submitted", currentVersionNo: 1, createdByUserId: "u-staff", updatedAt: T1, clearingCase: { projectId: "p-1", category: "wage" }, versions: [{ versionNo: 1, amountCents: 44000n, workflowStatus: "submitted", createdByUserId: "u-staff" }] }
        ])
      },
      affiliateClearingAuthorityVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "acav-1", projectId: "p-1", protocolNameSnapshot: "协议A", protocolReferenceSnapshot: "QW-01", versionNo: 1, status: "submitted", createdByUserId: "u-staff", submittedByUserId: "u-staff", submittedAt: T1, updatedAt: T1 }
        ])
      },
      contractTaxFactRevision: {
        findMany: jest.fn().mockResolvedValue([
          { id: "ctfr-1", projectId: "p-1", contractId: "c-1", revisionNo: 2, status: "pending_finance_review", createdByUserId: "u-staff", submittedByUserId: "u-staff", submittedAt: T1, updatedAt: T1 }
        ])
      },
      contractTakeoverBatch: {
        findMany: jest.fn().mockResolvedValue([
          { id: "ctb-1", projectId: "p-1", batchNo: "BATCH-01", status: "under_review", totalRows: 5, createdByUserId: "u-staff", updatedAt: T1 }
        ])
      },
      contractTakeover: {
        findMany: jest.fn().mockResolvedValue([
          { id: "ct-1", projectId: "p-1", contractId: "c-1", createdByUserId: "u-staff", updatedAt: T1 }
        ])
      },
      contractTakeoverContractFacts: {
        findMany: jest.fn().mockResolvedValue([
          { takeoverId: "ct-1", revision: 1, financeBasisRevision: 1, confirmedRevision: null, updatedByUserId: "u-staff", updatedAt: T1 }
        ])
      },
      contractTakeoverFinanceFacts: {
        findMany: jest.fn().mockResolvedValue([
          { takeoverId: "ct-1", revision: 1, basedOnFinanceBasisRevision: 1, confirmedRevision: null, updatedByUserId: "u-staff", updatedAt: T1 }
        ])
      },
      contractTakeoverCorrection: {
        findMany: jest.fn().mockResolvedValue([
          { id: "ctc-1", projectId: "p-1", takeoverId: "ct-1", correctionType: "company_entity", correctionScope: null, reason: "修正签约主体", status: "submitted", createdByUserId: "u-staff", submittedByUserId: "u-staff", submittedAt: T1, createdAt: T1 }
        ])
      },
      operatingTakeoverBatch: {
        findMany: jest.fn().mockResolvedValue([
          { id: "otb-1", projectId: "p-1", batchNo: "OP-01", sceneKeys: ["historical_expense"], status: "under_review", revision: 1, totalRows: 3, createdByUserId: "u-staff", updatedAt: T1, confirmations: [] }
        ])
      },
      companyHistoryExpenseBatch: {
        findMany: jest.fn().mockResolvedValue([
          { id: "cheb-1", batchNo: "HE-01", status: "under_review", revision: 1, confirmedRevision: null, activatedAt: null, createdByUserId: "u-staff", createdAt: T1, company: { name: "我方公司A" }, rows: [{ id: "r-1" }] }
        ])
      },
      spotProcurementReceipt: {
        findMany: jest.fn().mockResolvedValue([
          { id: "spr-1", projectId: "p-1", procurementId: "sp-1", procurementVersionId: "spv-1", actualCostCents: 18000n, status: "submitted", handlerUserId: "u-staff", submittedByUserId: "u-staff", submittedAt: T1, updatedAt: T1 }
        ])
      },
      spotProcurementAbnormalTermination: {
        findMany: jest.fn().mockResolvedValue([
          { id: "spat-1", procurementId: "sp-1", status: "requested", reason: "供应商违约", requestedByUserId: "u-staff", requestedAt: T1 }
        ])
      },
      noInvoiceConfirmation: {
        findMany: jest.fn().mockResolvedValue([
          { id: "nic-1", projectId: "p-1", procurementId: "sp-1", amountCents: 5000n, reason: "小额无票", status: "pending_review", submittedByUserId: "u-staff", submittedAt: T1 }
        ])
      },
      invoiceExceptionConfirmation: {
        findMany: jest.fn().mockResolvedValue([
          { id: "iec-1", projectId: "p-1", procurementId: "sp-1", amountCents: 6000n, reason: "税率差异", status: "pending_review", submittedByUserId: "u-staff", submittedAt: T1 }
        ])
      },
      contractBusinessTemplateVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "cbtv-1", templateId: "t-1", versionNo: 2, status: "submitted", submittedByUserId: "u-staff", updatedAt: T1 }
        ])
      },
      contractBusinessTemplate: {
        findMany: jest.fn().mockResolvedValue([{ id: "t-1", code: "TPL-1", name: "采购模板" }])
      },
      contractLayoutTemplateVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "cltv-1", layoutTemplateId: "lt-1", versionNo: 1, status: "submitted", submittedByUserId: "u-staff", updatedAt: T1 }
        ])
      },
      contractLayoutTemplate: {
        findMany: jest.fn().mockResolvedValue([{ id: "lt-1", name: "标准版式" }])
      },
      standardClauseVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "scv-1", clauseId: "sc-1", versionNo: 1, title: "违约条款", status: "submitted", submittedByUserId: "u-staff", updatedAt: T1 }
        ])
      },
      standardClause: {
        findMany: jest.fn().mockResolvedValue([{ id: "sc-1", code: "SC-1", name: "违约责任" }])
      },
      settlementTemplateVersion: {
        findMany: jest.fn().mockResolvedValue([
          { id: "stv-1", settlementTemplateId: "st-1", versionNo: 1, status: "submitted", submittedByUserId: "u-staff", updatedAt: T1 }
        ])
      },
      settlementTemplate: {
        findMany: jest.fn().mockResolvedValue([{ id: "st-1", code: "ST-1", name: "结算表模板" }])
      }
    } as unknown as PrismaService;

    // 1. Accountant is read-only and receives no pending write/confirm items; finance_director receives upstream fund fact pending items
    const accountantItems = await independentPendingWorkItems({
      prisma,
      userId: "u-actor",
      scopes: [{ projectId: "p-1", roleKeys: ["finance_accountant"] }],
      globalRoleKeys: [],
      projectNameById: PROJECT_NAMES,
      evaluatedAt: NOW,
      mode: "pending"
    });
    expect(accountantItems).toEqual([]);

    const financeDirectorItems = await independentPendingWorkItems({
      prisma,
      userId: "u-actor",
      scopes: [{ projectId: "p-1", roleKeys: ["finance_director"] }],
      globalRoleKeys: [],
      projectNameById: PROJECT_NAMES,
      evaluatedAt: NOW,
      mode: "pending"
    });
    expect(financeDirectorItems.map((i) => i.id)).toContain("project-upstream-fund-fact:uff-written");

    // 2. Super admin is completely excluded from all business & template reviews
    const superAdminItems = await independentPendingWorkItems({
      prisma,
      userId: "u-admin",
      scopes: [],
      globalRoleKeys: ["super_admin"],
      projectNameById: PROJECT_NAMES,
      evaluatedAt: NOW,
      mode: "pending"
    });
    expect(superAdminItems.map((i) => i.businessType)).toEqual([]);

    // 3. Full business roles see all 25+ items (and reversal row is skipped to avoid duplicates)
    const allRoles = [
      "finance_director",
      "contract_director",
      "budget_staff",
      "project_manager",
      "material_director",
      "chairman"
    ] as const;
    const allItems = await independentPendingWorkItems({
      prisma,
      userId: "u-actor",
      scopes: [{ projectId: "p-1", roleKeys: [...allRoles] }],
      globalRoleKeys: [...allRoles],
      projectNameById: PROJECT_NAMES,
      evaluatedAt: NOW,
      mode: "pending"
    });
    const businessTypes = new Set(allItems.map((i) => i.businessType));
    for (const expectedType of [
      "project_upstream_fund_fact",
      "project_construction_payment_correction",
      "project_affiliate_contract_fact",
      "project_affiliate_settlement_fact",
      "project_affiliate_payment_fact",
      "project_affiliate_company_contract",
      "project_upstream_settlement",
      "project_owner_contract",
      "project_owner_contract_supplement",
      "contract_tax_fact_revision",
      "contract_takeover_batch",
      "contract_takeover_contract_facts",
      "contract_takeover_finance_facts",
      "contract_takeover_correction",
      "operating_takeover_batch",
      "company_history_expense_batch",
      "spot_procurement_abnormal_termination",
      "contract_layout_template"
    ]) {
      expect(businessTypes.has(expectedType)).toBe(true);
    }
    for (const retiredType of [
      "clearing_event",
      "affiliate_clearing_authority",
      "fund_movement",
      "necessary_expense_reserve",
      "project_fund_dispute",
      "spot_procurement_receipt",
      "no_invoice_confirmation",
      "invoice_exception_confirmation",
      "contract_business_template",
      "standard_clause",
      "settlement_template"
    ]) {
      expect(businessTypes.has(retiredType)).toBe(false);
    }
    expect(allItems.find((i) => i.businessType === "contract_layout_template")?.targetPath).toBe(
      "/合同模板库?templateId=lt-1&versionId=cltv-1"
    );
    expect(allItems.find((i) => i.businessType === "company_history_expense_batch")?.targetPath).toBe(
      "/历史费用核实入账?recordId=cheb-1"
    );
    expect(allItems.find((i) => i.businessType === "contract_takeover_batch")?.targetPath).toBe(
      "/历史合同接管?projectId=p-1&batchId=ctb-1"
    );
    expect(allItems.find((i) => i.businessType === "contract_takeover_correction")?.targetPath).toBe(
      "/历史合同接管?takeoverId=ct-1&correctionId=ctc-1"
    );
    expect(allItems.find((i) => i.id === "project-upstream-fund-fact:uff-written")?.targetPath).toBe(
      "/项目经营?projectId=p-1&tab=operations&recordId=uff-written"
    );
    expect(allItems.find((i) => i.businessType === "project_upstream_settlement")?.targetPath).toBe(
      "/业主结算与收款?projectId=p-1&recordId=us-1"
    );
    expect(allItems.find((i) => i.businessType === "project_owner_contract")?.targetPath).toBe(
      "/项目经营?projectId=p-1&tab=contracts&recordId=oc-1"
    );
    expect(allItems.find((i) => i.businessType === "project_owner_contract_supplement")?.targetPath).toBe(
      "/项目经营?projectId=p-1&tab=contracts&recordId=ocs-1"
    );
    expect(allItems.every((i) => i.canHandle === true && Boolean(i.applicantName))).toBe(true);
    expect(allItems.some((i) => i.id.includes("uff-rev"))).toBe(false);
    expect(allItems.find((i) => i.businessType === "project_affiliate_contract_fact")?.targetPath).toBe(
      "/项目经营?projectId=p-1&tab=affiliate-business&subTab=contract&recordId=acf-1"
    );
    expect(allItems.find((i) => i.businessType === "project_affiliate_settlement_fact")?.targetPath).toBe(
      "/项目经营?projectId=p-1&tab=affiliate-business&subTab=settlement&recordId=asf-1"
    );
    expect(allItems.find((i) => i.businessType === "project_affiliate_payment_fact")?.targetPath).toBe(
      "/项目经营?projectId=p-1&tab=affiliate-business&subTab=payment&recordId=apf-1"
    );
    expect(allItems.find((i) => i.businessType === "project_affiliate_company_contract")?.targetPath).toBe(
      "/项目经营?projectId=p-1&tab=affiliate-business&recordId=acc-1"
    );
    expect(allItems.find((i) => i.businessType === "operating_takeover_batch")?.targetPath).toBe(
      "/历史费用核实入账?projectId=p-1&recordId=otb-1"
    );

    // 4. Started mode emits canHandle: false items for originator
    const startedItems = await independentPendingWorkItems({
      prisma,
      userId: "u-staff",
      scopes: [{ projectId: "p-1", roleKeys: ["employee"] }],
      globalRoleKeys: ["employee"],
      projectNameById: PROJECT_NAMES,
      evaluatedAt: NOW,
      mode: "started"
    });
    expect(startedItems.length).toBeGreaterThan(10);
    expect(startedItems.every((i) => i.canHandle === false && i.applicantName === "经办人甲")).toBe(true);
  });

  it("tracks active historical_expense operating_takeover_batch confirmations and skips retired multi-scene batches", async () => {
    const runWithBatch = async (
      batch: Record<string, unknown>,
      roleKeys: Array<"contract_director" | "finance_director">
    ) => {
      const prisma = {
        user: {
          findMany: jest.fn().mockResolvedValue([{ id: "u-creator", name: "财务部创建人" }])
        },
        operatingTakeoverBatch: {
          findMany: jest.fn().mockResolvedValue([batch])
        }
      } as unknown as PrismaService;
      return independentPendingWorkItems({
        prisma,
        userId: "u-actor",
        scopes: [{ projectId: "p-1", roleKeys }],
        globalRoleKeys: [],
        projectNameById: PROJECT_NAMES,
        evaluatedAt: NOW,
        mode: "pending"
      });
    };

    // Retired multi-scene batches do not emit pending todos.
    const legacyMultiScene = {
      id: "otb-dual",
      projectId: "p-1",
      batchNo: "OP-DUAL-01",
      sceneKeys: ["owner_settlement"],
      status: "under_review",
      revision: 2,
      totalRows: 1,
      createdByUserId: "u-creator",
      updatedAt: T1,
      rows: [{ id: "row-1", rowNo: 1, sceneKey: "owner_settlement", revision: 1, valuesSnapshot: { businessRef: "第1期", amountYuan: "5000.00" } }],
      confirmations: []
    };
    expect(await runWithBatch(legacyMultiScene, ["contract_director"])).toEqual([]);
    expect(await runWithBatch(legacyMultiScene, ["finance_director"])).toEqual([]);

    // Active project historical_expense batches route to /历史费用核实入账 and target finance_director.
    const expenseRow = {
      id: "row-exp",
      rowNo: 1,
      sceneKey: "historical_expense",
      revision: 1,
      reviewStatus: "verified",
      amountCents: 20000n,
      generatedFactId: null,
      valuesSnapshot: { businessRef: "费用-01", amountYuan: "200.00" }
    };
    const expSnap = historyExpenseUnpostedFingerprint([expenseRow]);
    const expenseUnconfirmed = {
      id: "otb-exp",
      projectId: "p-1",
      batchNo: "OP-EXP-01",
      sceneKeys: ["historical_expense"],
      status: "under_review",
      revision: 1,
      totalRows: 1,
      createdByUserId: "u-creator",
      updatedAt: T1,
      rows: [expenseRow],
      confirmations: []
    };
    expect(await runWithBatch(expenseUnconfirmed, ["contract_director"])).toEqual([]);
    expect(await runWithBatch(expenseUnconfirmed, ["finance_director"])).toMatchObject([
      {
        currentNode: "财务主管专业确认",
        targetPath: "/历史费用核实入账?projectId=p-1&recordId=otb-exp"
      }
    ]);

    const expenseConfirmed = {
      ...expenseUnconfirmed,
      revision: 2,
      confirmations: [
        { profession: "finance", revision: 1, snapshot: { fingerprint: expSnap, rowCount: 1 } }
      ]
    };
    expect(await runWithBatch(expenseConfirmed, ["finance_director"])).toMatchObject([
      {
        currentNode: "待激活项目历史费用批次",
        nextAction: "专业确认已完成，去激活入账",
        targetPath: "/历史费用核实入账?projectId=p-1&recordId=otb-exp"
      }
    ]);

    // Partially activated batches stay visible for finance_director and exclude already-posted rows from fingerprint.
    const postedRow = {
      id: "row-posted",
      rowNo: 1,
      sceneKey: "historical_expense",
      revision: 2,
      reviewStatus: "activated",
      amountCents: 50000n,
      generatedFactId: "fact-1",
      valuesSnapshot: { businessRef: "费用-00", amountYuan: "500.00" }
    };
    const partialBatch = {
      ...expenseUnconfirmed,
      id: "otb-partial",
      status: "partially_activated",
      revision: 3,
      totalRows: 2,
      rows: [postedRow, expenseRow],
      confirmations: [
        { profession: "finance", revision: 2, snapshot: { fingerprint: expSnap, rowCount: 1 } }
      ]
    };
    expect(await runWithBatch(partialBatch, ["finance_director"])).toMatchObject([
      {
        currentNode: "待激活项目历史费用批次",
        nextAction: "专业确认已完成，去激活入账",
        targetPath: "/历史费用核实入账?projectId=p-1&recordId=otb-partial"
      }
    ]);
  });

  it("excludes non-pending publicCashHandover and companyHistoryExpenseBatch using explicit status columns with empty AuditLog", async () => {
    const prisma = {
      publicCashHandover: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pch-withdrawn",
            status: "withdrawn",
            fromCustodianId: "u-old",
            toCustodianId: "u-reviewer",
            startedByUserId: "u-old",
            startedRevision: 3,
            deliveredYuan: "5000.0000",
            evidenceReference: "HO-W3-1",
            createdAt: T1,
            receipt: null,
            account: { writeRevision: 3, publicCashCustody: { currentCustodianId: "u-old" } }
          },
          {
            id: "pch-superseded",
            status: "superseded",
            fromCustodianId: "u-old",
            toCustodianId: "u-reviewer",
            startedByUserId: "u-old",
            startedRevision: 3,
            deliveredYuan: "5000.0000",
            evidenceReference: "HO-W3-2",
            createdAt: T1,
            receipt: null,
            account: { writeRevision: 4, publicCashCustody: { currentCustodianId: "u-old" } }
          },
          {
            id: "pch-confirmed",
            status: "confirmed",
            fromCustodianId: "u-old",
            toCustodianId: "u-reviewer",
            startedByUserId: "u-old",
            startedRevision: 3,
            deliveredYuan: "5000.0000",
            evidenceReference: "HO-W3-3",
            createdAt: T1,
            receipt: null,
            account: { writeRevision: 3, publicCashCustody: { currentCustodianId: "u-old" } }
          },
          {
            id: "pch-awaiting-recon",
            status: "awaiting_reconciliation",
            fromCustodianId: "u-old",
            toCustodianId: "u-reviewer",
            startedByUserId: "u-old",
            startedRevision: 3,
            deliveredYuan: "5000.0000",
            evidenceReference: "HO-W3-4",
            createdAt: T1,
            receipt: null,
            account: { writeRevision: 3, publicCashCustody: { currentCustodianId: "u-old" } }
          }
        ])
      },
      companyHistoryExpenseBatch: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "che-draft",
            batchNo: "HE-DRAFT-1",
            status: "draft",
            revision: 1,
            confirmedRevision: null,
            activatedAt: null,
            createdByUserId: "u-staff",
            createdAt: T1,
            company: { name: "甲公司" },
            rows: [{ id: "r-1" }]
          },
          {
            id: "che-abandoned",
            batchNo: "HE-ABANDON-1",
            status: "abandoned",
            revision: 1,
            confirmedRevision: null,
            activatedAt: null,
            createdByUserId: "u-staff",
            createdAt: T1,
            company: { name: "甲公司" },
            rows: [{ id: "r-2" }]
          },
          {
            id: "che-activated",
            batchNo: "HE-ACT-1",
            status: "activated",
            revision: 2,
            confirmedRevision: 1,
            activatedAt: T1,
            createdByUserId: "u-staff",
            createdAt: T1,
            company: { name: "甲公司" },
            rows: [{ id: "r-3" }]
          }
        ])
      },
      auditLog: {
        findMany: jest.fn().mockResolvedValue([])
      },
      user: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const items = await independentPendingWorkItems({
      prisma: prisma as never,
      userId: "u-reviewer",
      scopes: [{ projectId: "p-1", roleKeys: ["chairman", "finance_director"] }],
      globalRoleKeys: ["comprehensive_director", "finance_director", "chairman"],
      projectNameById: new Map([["p-1", "测试项目"]]),
      evaluatedAt: T1,
      mode: "pending"
    });
    expect(items).toEqual([]);
    expect(prisma.auditLog.findMany).not.toHaveBeenCalled();
    expect(prisma.publicCashHandover.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: "pending", receipt: null })
      })
    );
    expect(prisma.companyHistoryExpenseBatch.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: { in: ["under_review", "partially_activated"] } })
      })
    );
  });

  it("produces exact pending counts from explicit status columns when AuditLog is empty (including distribution submissions and partially_activated batches)", async () => {
    const sameMs = new Date("2026-12-23T12:00:00.555Z");
    const prisma = {
      publicCashHandover: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "pch-pending",
            status: "pending",
            fromCustodianId: "u-old",
            toCustodianId: "u-reviewer",
            startedByUserId: "u-old",
            startedRevision: 3,
            deliveredYuan: "5000.0000",
            evidenceReference: "HO-ACTIVE",
            createdAt: sameMs,
            receipt: null,
            account: { writeRevision: 3, publicCashCustody: { currentCustodianId: "u-old" } }
          },
          {
            id: "pch-withdrawn",
            status: "withdrawn",
            fromCustodianId: "u-old",
            toCustodianId: "u-reviewer",
            startedByUserId: "u-old",
            startedRevision: 3,
            deliveredYuan: "5000.0000",
            evidenceReference: "HO-WITHDRAWN",
            createdAt: sameMs,
            receipt: null,
            account: { writeRevision: 3, publicCashCustody: { currentCustodianId: "u-old" } }
          }
        ])
      },
      companyHistoryExpenseBatch: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "che-resubmitted",
            batchNo: "HE-RESUB-1",
            status: "under_review",
            revision: 3,
            confirmedRevision: null,
            activatedAt: null,
            createdByUserId: "u-staff",
            createdAt: sameMs,
            company: { name: "甲公司" },
            rows: [{ id: "r-1" }]
          },
          {
            id: "che-partial-pending-confirm",
            batchNo: "HE-PARTIAL-1",
            status: "partially_activated",
            revision: 4,
            confirmedRevision: 2,
            activatedAt: sameMs,
            createdByUserId: "u-staff",
            createdAt: sameMs,
            company: { name: "甲公司" },
            rows: [{ id: "r-2" }]
          },
          {
            id: "che-partial-no-verified",
            batchNo: "HE-PARTIAL-2",
            status: "partially_activated",
            revision: 3,
            confirmedRevision: 2,
            activatedAt: sameMs,
            createdByUserId: "u-staff",
            createdAt: sameMs,
            company: { name: "甲公司" },
            rows: []
          },
          {
            id: "che-abandoned",
            batchNo: "HE-ABANDON-2",
            status: "abandoned",
            revision: 3,
            confirmedRevision: null,
            activatedAt: null,
            createdByUserId: "u-staff",
            createdAt: sameMs,
            company: { name: "甲公司" },
            rows: [{ id: "r-3" }]
          }
        ])
      },
      auditLog: {
        findMany: jest.fn().mockResolvedValue([])
      },
      user: { findMany: jest.fn().mockResolvedValue([]) }
    };

    const items = await independentPendingWorkItems({
      prisma: prisma as never,
      userId: "u-reviewer",
      scopes: [{ projectId: "p-1", roleKeys: ["chairman", "finance_director"] }],
      globalRoleKeys: ["comprehensive_director", "finance_director", "chairman"],
      projectNameById: new Map([["p-1", "测试项目"]]),
      evaluatedAt: sameMs,
      mode: "pending"
    });

    expect(items.map((item) => item.businessId).sort()).toEqual([
      "che-partial-pending-confirm",
      "che-resubmitted",
      "pch-pending"
    ]);
    expect(prisma.auditLog.findMany).not.toHaveBeenCalled();
  });

  it("formats stayed duration accurately across seconds, minutes, hours, and days", () => {
    const now = new Date("2026-12-20T12:00:00.000Z");
    expect(formatStayedDuration(new Date("2026-12-20T12:00:30.000Z"), now)).toBe("刚刚");
    expect(formatStayedDuration(new Date("2026-12-20T11:59:15.000Z"), now)).toBe("刚刚");
    expect(formatStayedDuration(new Date("2026-12-20T11:59:00.000Z"), now)).toBe("已停留 1 分钟");
    expect(formatStayedDuration(new Date("2026-12-20T11:01:00.000Z"), now)).toBe("已停留 59 分钟");
    expect(formatStayedDuration(new Date("2026-12-20T11:00:00.000Z"), now)).toBe("已停留 1 小时");
    expect(formatStayedDuration(new Date("2026-12-19T13:00:00.000Z"), now)).toBe("已停留 23 小时");
    expect(formatStayedDuration(new Date("2026-12-19T12:00:00.000Z"), now)).toBe("已停留 1 天");
    expect(formatStayedDuration(new Date("2026-12-17T11:00:00.000Z"), now)).toBe("已停留 3 天");
  });

  it("R1 Audit Item 11: sets payerName=affiliateNameSnapshot and payeeName=counterpartyName for affiliate_deduction upstream fund facts", async () => {
    const prisma = {
      projectUpstreamFundFact: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "uf-ded-1",
            projectId: "p-1",
            factType: "affiliate_deduction",
            entryKind: "original",
            basisType: "written",
            affiliateNameSnapshot: "中建表外施工企业",
            counterpartyName: "税务代扣收款方",
            amountCents: 25_000n,
            recordedByUserId: "u-staff",
            status: "pending_confirm",
            createdAt: T1,
            updatedAt: T1
          }
        ])
      }
    };

    const items = await independentPendingWorkItems({
      prisma: prisma as never,
      userId: "u-fd",
      scopes: [{ projectId: "p-1", roleKeys: ["finance_director"] }],
      globalRoleKeys: [],
      projectNameById: PROJECT_NAMES,
      evaluatedAt: NOW,
      mode: "pending"
    });

    expect(items).toEqual([
      expect.objectContaining({
        businessId: "uf-ded-1",
        payerName: "中建表外施工企业",
        payeeName: "税务代扣收款方"
      })
    ]);
  });

  it("falls back to contract.id instead of temporaryCode for contract_signed_change and contract_tax_fact_revision targetPath", async () => {
    const prisma = {
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "u-staff", name: "经办人" }])
      },
      contractSignedChange: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "csc-nocode",
            contractId: "con-nocode-1",
            sequenceNo: 1,
            status: "pending_review",
            summary: "补充协议",
            amountDeltaYuan: { toFixed: () => "100.0000" },
            submittedByUserId: "u-staff",
            createdAt: T1,
            contract: {
              id: "con-nocode-1",
              projectId: "p-1",
              code: null,
              temporaryCode: "TMP-CSC-1",
              name: "未编号合同A",
              voidedAt: null
            }
          }
        ])
      },
      contractTaxFactRevision: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "ctfr-nocode",
            projectId: "p-1",
            contractId: "con-nocode-2",
            revisionNo: 1,
            status: "pending_finance_review",
            createdByUserId: "u-staff",
            submittedByUserId: "u-staff",
            submittedAt: T1,
            updatedAt: T1
          }
        ])
      },
      contract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "con-nocode-2",
            code: null,
            temporaryCode: "TMP-TAX-2",
            name: "未编号合同B"
          }
        ])
      }
    };

    const items = await independentPendingWorkItems({
      prisma: prisma as never,
      userId: "u-director",
      scopes: [{ projectId: "p-1", roleKeys: ["contract_director", "finance_director"] }],
      globalRoleKeys: [],
      projectNameById: PROJECT_NAMES,
      evaluatedAt: NOW,
      mode: "pending"
    });

    expect(items.find((i) => i.businessType === "contract_signed_change")).toMatchObject({
      businessCode: "TMP-CSC-1",
      targetPath: "/合同管理/con-nocode-1"
    });
    expect(items.find((i) => i.businessType === "contract_tax_fact_revision")).toMatchObject({
      businessCode: "TMP-TAX-2",
      targetPath: "/合同管理/con-nocode-2"
    });
  });

  it("B19: routes project_affiliate_settlement_fact work items to /结算工作台 with exact outside vs upward relationship for roles without /项目经营 access", async () => {
    const prisma = {
      user: {
        findMany: jest.fn().mockResolvedValue([{ id: "u-staff", name: "合同员甲" }])
      },
      projectAffiliateSettlementFact: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "asf-no-overview-outside",
            projectId: "p-1",
            affiliateCompanyContractId: null,
            periodLabel: "12月表外结算",
            affiliateNameSnapshot: "施工企业甲",
            counterpartyName: "班组乙",
            amountCents: 200_000n,
            recordedByUserId: "u-staff",
            status: "pending_confirm",
            createdAt: T1,
            updatedAt: T1
          },
          {
            id: "asf-no-overview-upward",
            projectId: "p-1",
            affiliateCompanyContractId: "acc-upward-1",
            periodLabel: "12月对上结算",
            affiliateNameSnapshot: "施工企业甲",
            counterpartyName: "我方公司",
            amountCents: 500_000n,
            recordedByUserId: "u-staff",
            status: "pending_confirm",
            createdAt: T1,
            updatedAt: T1
          }
        ])
      }
    };

    const staffItems = await independentPendingWorkItems({
      prisma: prisma as never,
      userId: "u-staff",
      scopes: [{ projectId: "p-1", roleKeys: ["contract_staff"] }],
      globalRoleKeys: [],
      projectNameById: PROJECT_NAMES,
      evaluatedAt: NOW,
      mode: "started"
    });
    expect(staffItems).toHaveLength(2);
    expect(staffItems.find((i) => i.businessId === "asf-no-overview-outside")?.targetPath).toBe(
      "/结算工作台?projectId=p-1&relationship=outside"
    );
    expect(staffItems.find((i) => i.businessId === "asf-no-overview-upward")?.targetPath).toBe(
      "/结算工作台?projectId=p-1&relationship=upward"
    );

    const directorItems = await independentPendingWorkItems({
      prisma: prisma as never,
      userId: "u-director",
      scopes: [{ projectId: "p-1", roleKeys: ["contract_director"] }],
      globalRoleKeys: [],
      projectNameById: PROJECT_NAMES,
      evaluatedAt: NOW,
      mode: "pending"
    });
    expect(directorItems).toHaveLength(2);
    expect(directorItems.find((i) => i.businessId === "asf-no-overview-outside")?.targetPath).toBe(
      "/项目经营?projectId=p-1&tab=affiliate-business&subTab=settlement&recordId=asf-no-overview-outside"
    );
    expect(directorItems.find((i) => i.businessId === "asf-no-overview-upward")?.targetPath).toBe(
      "/项目经营?projectId=p-1&tab=affiliate-business&subTab=settlement&recordId=asf-no-overview-upward"
    );
  });

  it("P1-6: avoids 403 /项目经营 targetPaths for contract_staff across affiliate contract/payment, upward contract, and owner contract/supplement started items", async () => {
    const prisma = {
      projectAffiliateContractFact: {
        findMany: jest.fn(async () => [
          { id: "acf-1", projectId: "p-1", externalContractReference: "BW-01", affiliateNameSnapshot: "施企", counterpartyName: "乙", amountCents: 1000n, recordedByUserId: "u-staff", status: "pending_confirm", createdAt: T1, updatedAt: T1 }
        ])
      },
      projectAffiliatePaymentFact: {
        findMany: jest.fn(async () => [
          { id: "apf-1", projectId: "p-1", entryKind: "original", basisType: "document", affiliateNameSnapshot: "施企", counterpartyName: "乙", externalPaymentReference: "FK-01", amountCents: 1000n, recordedByUserId: "u-staff", status: "pending_confirm", createdAt: T1, updatedAt: T1 }
        ])
      },
      projectAffiliateCompanyContract: {
        findMany: jest.fn(async () => [
          { id: "acc-1", projectId: "p-1", contractReference: "DS-01", contractName: "对上合同", affiliateNameSnapshot: "施企", companyEntityNameSnapshot: "我方", amountCents: 1000n, recordedByUserId: "u-staff", status: "pending_confirm", createdAt: T1, updatedAt: T1 }
        ])
      },
      projectOwnerContract: {
        findMany: jest.fn(async () => [
          { id: "oc-1", projectId: "p-1", contractCode: "YZ-01", contractName: "业主主合同", ownerName: "业主", generalContractorNameSnapshot: null, affiliateNameSnapshot: "施企", amountCents: 1000n, recordedByUserId: "u-staff", status: "pending_confirm", voidedAt: null, createdAt: T1, updatedAt: T1 }
        ])
      },
      projectOwnerContractSupplement: {
        findMany: jest.fn(async () => [
          { id: "ocs-1", projectId: "p-1", supplementCode: "YZ-SUP-01", supplementName: "业主补协", amountDeltaCents: 500n, recordedByUserId: "u-staff", status: "pending_confirm", voidedAt: null, createdAt: T1, updatedAt: T1 }
        ])
      }
    };

    const staffItems = await independentPendingWorkItems({
      prisma: prisma as never,
      userId: "u-staff",
      scopes: [{ projectId: "p-1", roleKeys: ["contract_staff"] }],
      globalRoleKeys: [],
      projectNameById: PROJECT_NAMES,
      evaluatedAt: NOW,
      mode: "started"
    });
    expect(staffItems.find((i) => i.businessId === "acf-1")?.targetPath).toBe("/合同工作台/已签补录?type=outside&projectId=p-1");
    expect(staffItems.find((i) => i.businessId === "apf-1")?.targetPath).toBe("/付款工作台?projectId=p-1");
    expect(staffItems.find((i) => i.businessId === "acc-1")?.targetPath).toBe("/合同工作台/已签补录?type=upward&projectId=p-1");
    expect(staffItems.find((i) => i.businessId === "oc-1")?.targetPath).toBe("/合同工作台/已签补录?type=owner&projectId=p-1");
    expect(staffItems.find((i) => i.businessId === "ocs-1")?.targetPath).toBe("/合同工作台/已签补录?type=owner&projectId=p-1");
  });

  it("P0-4: routes paired construction payment correction pending items to paired correction drawer entry instead of single-row confirmation views", async () => {
    const prisma = {
      projectUpstreamFundFact: {
        findMany: jest.fn(async () => [
          {
            id: "uff-remit-corr",
            projectId: "p-1",
            factType: "affiliate_remittance_to_company",
            entryKind: "correction",
            adjustsFactId: "uff-remit-orig",
            basisType: "written",
            affiliateNameSnapshot: "施企A",
            counterpartyName: "我方公司",
            amountCents: 30000n,
            recordedByUserId: "u-comp",
            status: "pending_confirm",
            createdAt: T1,
            updatedAt: T1
          },
          {
            id: "uff-remit-rev",
            projectId: "p-1",
            factType: "affiliate_remittance_to_company",
            entryKind: "reversal",
            adjustsFactId: "uff-remit-orig",
            basisType: "written",
            affiliateNameSnapshot: "施企A",
            counterpartyName: "我方公司",
            amountCents: 20000n,
            recordedByUserId: "u-comp",
            status: "pending_confirm",
            createdAt: T1,
            updatedAt: T1
          },
          {
            id: "uff-ded-corr",
            projectId: "p-1",
            factType: "affiliate_deduction",
            entryKind: "correction",
            adjustsFactId: "uff-ded-orig",
            basisType: "written",
            affiliateNameSnapshot: "施企A",
            counterpartyName: "施企A",
            amountCents: 8000n,
            recordedByUserId: "u-comp",
            status: "pending_confirm",
            createdAt: T1,
            updatedAt: T1
          },
          {
            id: "uff-orig-single",
            projectId: "p-1",
            factType: "affiliate_deduction",
            entryKind: "original",
            adjustsFactId: null,
            basisType: "written",
            affiliateNameSnapshot: "施企A",
            counterpartyName: "施企A",
            amountCents: 5000n,
            recordedByUserId: "u-comp",
            status: "pending_confirm",
            createdAt: T1,
            updatedAt: T1
          }
        ])
      },
      projectAffiliatePaymentFact: {
        findMany: jest.fn(async () => [
          {
            id: "apf-down-corr",
            projectId: "p-1",
            entryKind: "correction",
            adjustsFactId: "apf-down-orig",
            basisType: "written",
            affiliateNameSnapshot: "施企A",
            counterpartyName: "供应商B",
            externalPaymentReference: null,
            amountCents: 50000n,
            recordedByUserId: "u-comp",
            status: "pending_confirm",
            createdAt: T1,
            updatedAt: T1
          },
          {
            id: "apf-down-rev",
            projectId: "p-1",
            entryKind: "reversal",
            adjustsFactId: "apf-down-orig",
            basisType: "written",
            affiliateNameSnapshot: "施企A",
            counterpartyName: "供应商B",
            externalPaymentReference: null,
            amountCents: 40000n,
            recordedByUserId: "u-comp",
            status: "pending_confirm",
            createdAt: T1,
            updatedAt: T1
          }
        ])
      }
    };

    const items = await independentPendingWorkItems({
      prisma: prisma as never,
      userId: "u-fd",
      scopes: [{ projectId: "p-1", roleKeys: ["finance_director"] }],
      globalRoleKeys: ["finance_director"],
      projectNameById: PROJECT_NAMES,
      evaluatedAt: NOW,
      mode: "pending"
    });

    // Reversal rows are never surfaced as standalone pending items
    expect(items.some((i) => i.businessId === "uff-remit-rev" || i.businessId === "apf-down-rev")).toBe(false);

    // Paired remittance correction -> paired paid drawer
    expect(items.find((i) => i.businessId === "uff-remit-corr")?.targetPath).toBe(
      "/项目经营?projectId=p-1&tab=overview&correctionDrawer=paid&correctionSource=affiliate_remittance_to_company&originalFactId=uff-remit-orig&recordId=uff-remit-corr"
    );
    // Paired deduction correction -> paired deduction drawer
    expect(items.find((i) => i.businessId === "uff-ded-corr")?.targetPath).toBe(
      "/项目经营?projectId=p-1&tab=overview&correctionDrawer=deduction&correctionSource=affiliate_deduction&originalFactId=uff-ded-orig&recordId=uff-ded-corr"
    );
    // Paired downstream payment correction -> paired paid drawer (NOT tab=affiliate-business single confirmation)
    expect(items.find((i) => i.businessId === "apf-down-corr")?.targetPath).toBe(
      "/项目经营?projectId=p-1&tab=overview&correctionDrawer=paid&correctionSource=downstream_payment&originalFactId=apf-down-orig&recordId=apf-down-corr"
    );
    // Normal original fact -> unchanged single-row operations tab
    expect(items.find((i) => i.businessId === "uff-orig-single")?.targetPath).toBe(
      "/项目经营?projectId=p-1&tab=operations&recordId=uff-orig-single"
    );
  });

  it("P1-G: filters out pending ProjectOwnerContractSupplement whose parent ownerContract is voided", async () => {
    const findMany = jest.fn(async () => [
      {
        id: "supp-live",
        projectId: "p-1",
        supplementCode: "YZ-B1",
        supplementName: "有效主合同补协",
        amountDeltaCents: 10000n,
        recordedByUserId: "u-staff",
        status: "pending_confirm",
        voidedAt: null,
        createdAt: T1,
        updatedAt: T1,
        ownerContract: { status: "effective", voidedAt: null }
      },
      {
        id: "supp-orphan",
        projectId: "p-1",
        supplementCode: "YZ-B2",
        supplementName: "已作废主合同孤儿补协",
        amountDeltaCents: 20000n,
        recordedByUserId: "u-staff",
        status: "pending_confirm",
        voidedAt: null,
        createdAt: T1,
        updatedAt: T1,
        ownerContract: { status: "voided", voidedAt: T1 }
      }
    ]);
    const prisma = { projectOwnerContractSupplement: { findMany } };

    const items = await independentPendingWorkItems({
      prisma: prisma as never,
      userId: "u-cd",
      scopes: [{ projectId: "p-1", roleKeys: ["contract_director"] }],
      globalRoleKeys: ["contract_director"],
      projectNameById: PROJECT_NAMES,
      evaluatedAt: NOW,
      mode: "pending"
    });

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          ownerContract: { voidedAt: null, status: { in: ["effective", "confirmed"] } }
        })
      })
    );
    expect(items.map((item) => item.businessId)).toEqual(["supp-live"]);
  });
});
