import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { FundAccountLedgerEntry } from "../api/fund-account.api";
import { approvalStatusLabels } from "./approval-center/approval-center-view";
import { filterLedgerEntries } from "./funds/fund-account-ledger.helpers";
import { settlementStatusFilterOptions } from "./settlements/settlement-list.config";

const PAGES_ROOT = resolve(__dirname);

function readPage(relPath: string): string {
  return readFileSync(resolve(PAGES_ROOT, relPath), "utf8");
}

describe("Audit 3B (PR-3B): Frontend P2 polish, status dictionaries, footer guards & bank fee reversal hints", () => {
  it("CompaniesMatrixTab marks bank balance excluding public cash, unifies unverified account strategy, and lists all 4 inter-company items including 公司间垫资", () => {
    const source = readPage("finance-reports/components/CompaniesMatrixTab.vue");
    expect(source).toContain("银行实盘余额合计（不含公共现金）");
    expect(source).toContain("待核对（已核 ${balanceSummary.verifiedCount}/${balanceSummary.totalCount} 户）");
    expect(source).toContain("互转本金、跨公司代付、跨公司抵扣、公司间垫资四项构成");
    expect(source).toContain("互转、代付、抵扣、垫资四项来源");
    expect(source).not.toContain("三项构成");
    expect(source).not.toContain("三项来源");
  });

  it("FundsWorkbenchPage statusTone maps blocked/rejected to danger, returned to warning, and paid/settled/disbursed/offset/short-closed to success", () => {
    const source = readPage("funds/FundsWorkbenchPage.vue");
    for (const dangerLabel of ["付款受阻", "审批驳回", "已驳回"]) {
      expect(source).toContain(`"${dangerLabel}"`);
    }
    expect(source).toContain('"退回修改"');
    for (const successLabel of ["已完成", "已付款", "已结清", "已放款", "借款冲销完成", "已按实结清"]) {
      expect(source).toContain(`"${successLabel}"`);
    }
    expect(source).toContain('label.startsWith("已按实结清")');
  });

  it("HistoryExpensePage maps corrected reviewStatus to neutral default theme instead of warning", () => {
    const source = readPage("projects/HistoryExpensePage.vue");
    expect(source).toContain("row.reviewStatus === 'not_occurred' || row.reviewStatus === 'corrected' ? 'default'");
  });

  it("Payment/Settlement/Contract workbench footers exclude rejected/voided ended rows from effective sums and distinguish unpriced rows; SettlementListPage includes unclassified option & banner", () => {
    const paymentSource = readPage("payments/PaymentWorkbenchListPage.vue");
    const settlementSource = readPage("settlements/SettlementListPage.vue");
    const contractSource = readPage("contracts/ContractListPage.vue");

    for (const src of [paymentSource, settlementSource, contractSource]) {
      expect(src).toContain('const isEndedTab = activeTab.value === "ended"');
      expect(src).toContain("驳回/作废原始金额不计入有效合计");
      expect(src).toContain("unpricedCount");
    }

    expect(settlementSource).toContain('data-testid="settlement-workbench-unclassified-alert"');
    expect(settlementSource).toContain('data-testid="settlement-workbench-unclassified-btn"');
    expect(settlementSource).toContain('{ label: "待确认分类", value: "unclassified" }');
    expect(settlementSource).toContain("toggleUnclassifiedFilter");
  });

  it("GeneralProcurementWorkbenchPage restores V1 archive options, SpotProcurementPaymentTabPanel adds rejected/withdrawn, and SpotProcurementPaymentDetailPage mobile reads row.trigger", () => {
    const gpSource = readPage("general-procurement/GeneralProcurementWorkbenchPage.vue");
    expect(gpSource).toContain('{ label: "待归档（旧版）", value: "approved_pending_archive" }');
    expect(gpSource).toContain('{ label: "已归档（旧版）", value: "archived" }');

    const spotTabSource = readPage("spot-procurement/components/SpotProcurementPaymentTabPanel.vue");
    expect(spotTabSource).toContain('{ label: "已驳回", value: "rejected" }');
    expect(spotTabSource).toContain('{ label: "已撤回", value: "withdrawn" }');

    const spotDetailSource = readPage("spot-procurement/SpotProcurementPaymentDetailPage.vue");
    expect(spotDetailSource).toContain("formatArchiveTriggerLabel(row.trigger ?? row.archiveTrigger)");
    expect(spotDetailSource).not.toContain("formatArchiveTriggerLabel(row.archiveTrigger)");
  });

  it("OutboundLoanBackfillFormPage and OutboundLoanDisbursementPanel explicitly warn when manual allocation exceeds target amount instead of clamping to ¥0.00", () => {
    const backfillSource = readPage("loan-ledger/OutboundLoanBackfillFormPage.vue");
    const disburseSource = readPage("loan-ledger/components/OutboundLoanDisbursementPanel.vue");

    for (const src of [backfillSource, disburseSource]) {
      expect(src).toContain("allocationRemainingUnits < 0n");
      expect(src).toContain("已超额分摊");
      expect(src).not.toContain("allocationRemainingUnits < 0n ? 0n : allocationRemainingUnits");
    }
  });

  it("CompanyTransferPage and FundPrincipalReturns preserve non-auto-reversal bank fee policy with clear notices and direct bank fee links", () => {
    const transferSource = readPage("fund-movements/CompanyTransferPage.vue");
    const principalSource = readPage("funds/FundPrincipalReturns.vue");
    const accountsSource = readPage("funds/FundAccountsPage.vue");
    const ledgerPanelSource = readPage("funds/components/FundAccountLedgerPanel.vue");

    expect(transferSource).toContain('data-testid="transfer-reversal-bank-fee-alert"');
    expect(transferSource).toContain("冲销本笔转账不会自动冲销关联的随单银行手续费");
    expect(transferSource).toContain('businessKindGroup", "bank_fee"');
    expect(transferSource).toContain("/资金账户/银行扣费/");

    expect(principalSource).toContain('data-testid="principal-return-reversal-bank-fee-alert"');
    expect(principalSource).toContain("冲销本金归还实付不会自动冲销随单银行手续费");
    expect(principalSource).toContain('businessKindGroup", "bank_fee"');
    expect(principalSource).toContain('params.set("dateFrom", normalizedPaidOn)');
    expect(principalSource).toContain('params.set("dateTo", normalizedPaidOn)');
    expect(principalSource).toContain('params.set("q", "垫资本金归还")');
    expect(principalSource).toContain("/资金账户/银行扣费/");

    expect(accountsSource).toContain(":initial-business-kind-group=");
    expect(accountsSource).toContain(":initial-date-from=");
    expect(accountsSource).toContain(":initial-date-to=");
    expect(accountsSource).toContain(":initial-keyword=");
    expect(ledgerPanelSource).toContain("initialBusinessKindGroup?: LedgerBusinessKindFilter");
    expect(ledgerPanelSource).toContain("initialDateFrom?: string");
    expect(ledgerPanelSource).toContain("initialDateTo?: string");
    expect(ledgerPanelSource).toContain("initialKeyword?: string");

    // 实测 filterLedgerEntries：本金归还兜底链接参数 dateFrom/dateTo + businessKindGroup=bank_fee + q=垫资本金归还 能准确命中随单银行手续费流水
    const targetBankFeeEntry: FundAccountLedgerEntry = {
      id: "bf-reg-1",
      entrySource: "bank_fee",
      registrationId: "reg-bf-1",
      executionId: null,
      scopeKey: "company:co-1",
      accountName: "甲公司对公户",
      accountKind: "company",
      kind: "bank_fee",
      businessKind: "bank_fee",
      businessKindLabel: "银行手续费",
      status: "confirmed",
      statusLabel: "已确认",
      affectsBalance: true,
      includedInOpening: false,
      direction: "outflow",
      changeYuan: "-15.0000",
      originalAmountYuan: "15.0000",
      balanceAfterYuan: "99985.0000",
      occurredDate: "2026-12-30",
      recordedAt: "2026-12-30T10:00:00.000Z",
      sequenceOrder: 20,
      businessCode: "YHFY-20261230-0001",
      projectId: null,
      projectName: null,
      summary: "银行手续费（随单·垫资本金归还） · YHFY-20261230-0001",
      payerName: "甲公司对公户",
      payeeName: "银行扣费",
      reason: "随单转账手续费 · 垫资本金归还",
      evidenceReference: "随单转账手续费",
      reconciliationNote: null,
      actorName: "出纳",
      confirmedByName: "出纳",
      confirmedAt: "2026-12-30T10:00:00.000Z",
      reviewNote: null,
      closeReason: null,
      closedByName: null,
      detailPath: "/资金账户/银行扣费/bf-1",
      detailActionLabel: "查看银行扣费",
      sourceChanges: [],
      coveredPaymentCount: 0,
      approvalEvidence: [],
      canConfirm: false,
      canWithdraw: false,
      pendingConfiguration: false
    };
    const otherDayEntry: FundAccountLedgerEntry = {
      ...targetBankFeeEntry,
      id: "bf-reg-2",
      occurredDate: "2026-12-29",
      sequenceOrder: 10
    };
    const otherTypeSameDayEntry: FundAccountLedgerEntry = {
      ...targetBankFeeEntry,
      id: "bf-reg-3",
      sequenceOrder: 15,
      summary: "银行手续费（随单·公司间内部转账 CT-2026-001） · YHFY-20261230-0002",
      reason: "随单转账手续费 · 关联单据 CT-2026-001"
    };
    const matched = filterLedgerEntries(
      [targetBankFeeEntry, otherDayEntry, otherTypeSameDayEntry],
      {
        scopeKey: "company:co-1",
        dateFrom: "2026-12-30",
        dateTo: "2026-12-30",
        direction: "",
        businessKindGroup: "bank_fee",
        keyword: "垫资本金归还",
        includeNonEffective: false,
        includeOpeningIncluded: false
      }
    );
    expect(matched.map((item) => item.id)).toEqual(["bf-reg-1"]);
  });

  it("unifies cross-page status dictionaries for abandoned, approved_pending_archive, and terminal approval_rejected", () => {
    const projectContractsSource = readPage("projects/components/ProjectContractsTabPanel.vue");
    expect(projectContractsSource).toContain('abandoned: "已放弃"');
    expect(projectContractsSource).toContain('approved_pending_archive: "已批待归档"');
    expect(projectContractsSource).not.toContain('abandoned: "已作废"');

    expect(approvalStatusLabels.approval_rejected).toBe("审批驳回");
    expect(approvalStatusLabels.returned).toBe("已退回");
    expect(approvalStatusLabels.returned_to_applicant).toBe("已退回");

    const settlementOption = settlementStatusFilterOptions.find(
      (item) => item.value === "approval_rejected"
    );
    expect(settlementOption?.label).toBe("审批驳回");

    const contractWorkbenchSource = readPage("contracts/ContractWorkbenchPage.vue");
    expect(contractWorkbenchSource).toContain('approval_rejected: "审批驳回"');
    expect(contractWorkbenchSource).not.toContain('approval_rejected: "审批退回"');
  });
});
