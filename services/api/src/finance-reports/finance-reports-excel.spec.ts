import * as ExcelJS from "exceljs";
import { FUND_ACCOUNT_LEDGER_MONEY_FORMAT } from "../fund-account/fund-account-ledger-excel";
import {
  buildCompaniesMatrixWorkbookBuffer,
  buildCompanyOverheadWorkbookBuffer,
  buildCounterpartiesWorkbookBuffer,
  buildProjectsOverviewWorkbookBuffer,
  COMPANIES_MATRIX_SHEET_NAME,
  COMPANIES_SUBLEDGER_SHEET_NAME,
  COMPANY_OVERHEAD_ITEMS_SHEET_NAME,
  COMPANY_OVERHEAD_MONTHLY_SHEET_NAME,
  COUNTERPARTIES_SHEET_NAME,
  PROJECTS_OVERVIEW_SHEET_NAME
} from "./finance-reports-excel";
import type {
  CompaniesMatrixReportResponse,
  CompanyOverheadReportResponse,
  CounterpartiesReportResponse,
  ProjectsOverviewReportResponse
} from "./finance-reports.service";

async function loadWorkbook(buffer: Buffer): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  return wb;
}

describe("finance-reports-excel", () => {
  const fixedNow = new Date("2026-12-18T02:00:00.000Z");

  it("builds counterparties workbook with frozen header, #,##0.00 money cells, and OWASP formula escaping", async () => {
    const report: CounterpartiesReportResponse = {
      generatedAt: fixedNow.toISOString(),
      summary: {
        counterpartyCount: 1,
        totalProjectCount: 2,
        totalContractAmountYuan: "120000.00",
        totalSettledYuan: "80000.50",
        totalRetentionWithheldYuan: "4000.00",
        totalPayableYuan: "76000.50",
        totalPaidCashYuan: "40000.25",
        totalPaidLoanOffsetYuan: "10000.00",
        totalPaidYuan: "50000.25",
        totalUnpaidPayableYuan: "26000.25",
        totalTempAdvanceOpenYuan: "3000.00",
        totalProcurementUnpaidYuan: "4500.00",
        totalLegacyDebtOffsetYuan: "5000.00",
        totalSpotBalanceYuan: "1200.00",
        totalOutboundLoanReceivableYuan: "10000.00",
        totalInboundAdvancePayableYuan: "0.00",
        totalInvoicedYuan: "30000.00",
        totalUninvoicedYuan: "20000.25"
      },
      rows: [
        {
          counterpartyKey: "party:bp-1",
          counterpartyName: "=HYPERLINK(\"http://evil\",\"华新水泥\")",
          projectCount: 2,
          contractCount: 3,
          contractAmountYuan: "120000.00",
          settledYuan: "80000.50",
          retentionWithheldYuan: "4000.00",
          payableYuan: "76000.50",
          paidCashYuan: "40000.25",
          paidLoanOffsetYuan: "10000.00",
          paidTotalYuan: "50000.25",
          unpaidPayableYuan: "26000.25",
          tempAdvanceOpenYuan: "3000.00",
          procurementUnpaidYuan: "4500.00",
          legacyDebtOffsetYuan: "5000.00",
          spotSupplierBalanceYuan: "1200.00",
          outboundLoanReceivableYuan: "10000.00",
          inboundAdvancePayableYuan: "0.00",
          invoicedYuan: "30000.00",
          uninvoicedYuan: "20000.25",
          hasBilateralActivity: true
        }
      ]
    };

    const built = await buildCounterpartiesWorkbookBuffer(report, fixedNow);
    expect(built.fileName).toBe("供应商往来全局对账总账-2026-12-18.xlsx");
    expect(built.exportedRows).toBe(1);

    const wb = await loadWorkbook(built.buffer);
    const sheet = wb.getWorksheet(COUNTERPARTIES_SHEET_NAME);
    expect(sheet).toBeDefined();
    expect(sheet!.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });

    // OWASP formula injection escaped with leading apostrophe
    const nameCell = sheet!.getRow(2).getCell(1);
    expect(nameCell.value).toBe("'=HYPERLINK(\"http://evil\",\"华新水泥\")");

    // Headers align with web columns and keep retention/payable reconciliation intact
    expect(sheet!.getRow(1).getCell(5).value).toBe("累计已结算（元）");
    expect(sheet!.getRow(1).getCell(6).value).toBe("质保金扣留（元）");
    expect(sheet!.getRow(1).getCell(7).value).toBe("应付款总额（元）");
    expect(sheet!.getRow(1).getCell(10).value).toBe("累计已付合计（元）");
    expect(sheet!.getRow(1).getCell(11).value).toBe("应付未付（元）");
    expect(sheet!.getRow(1).getCell(12).value).toBe("待补合同暂付款（元）");
    expect(sheet!.getRow(1).getCell(13).value).toBe("采购应付未付（元）");
    expect(sheet!.getRow(1).getCell(15).value).toBe("供应商多付预存余额（元）");

    // Money cells stored as real numeric with #,##0.00
    const settledCell = sheet!.getRow(2).getCell(5);
    expect(settledCell.value).toBe(80000.5);
    expect(settledCell.numFmt).toBe(FUND_ACCOUNT_LEDGER_MONEY_FORMAT);
    expect(sheet!.getRow(2).getCell(6).value).toBe(4000);
    expect(sheet!.getRow(2).getCell(7).value).toBe(76000.5);
    expect(sheet!.getRow(2).getCell(10).value).toBe(50000.25);
    expect(sheet!.getRow(2).getCell(11).value).toBe(26000.25);
    expect(sheet!.getRow(2).getCell(12).value).toBe(3000);
    expect(sheet!.getRow(2).getCell(13).value).toBe(4500);

    // Summary row fills ALL previously blank columns (projectCount, paidCash, paidLoanOffset, invoiced) + new columns
    const totalRow = sheet!.getRow(3);
    expect(totalRow.getCell(1).value).toBe("合计（共 1 家单位）");
    expect(totalRow.getCell(2).value).toBe(2);
    expect(totalRow.getCell(5).value).toBe(80000.5);
    expect(totalRow.getCell(6).value).toBe(4000);
    expect(totalRow.getCell(7).value).toBe(76000.5);
    expect(totalRow.getCell(8).value).toBe(40000.25);
    expect(totalRow.getCell(9).value).toBe(10000);
    expect(totalRow.getCell(10).value).toBe(50000.25);
    expect(totalRow.getCell(11).value).toBe(26000.25);
    expect(totalRow.getCell(12).value).toBe(3000);
    expect(totalRow.getCell(13).value).toBe(4500);
    expect(totalRow.getCell(18).value).toBe(30000);
  });

  it("derives retention and payable columns accurately when optional fields are omitted", async () => {
    const report: CounterpartiesReportResponse = {
      generatedAt: fixedNow.toISOString(),
      summary: {
        counterpartyCount: 2,
        totalContractAmountYuan: "200000.00",
        totalSettledYuan: "150000.00",
        totalPaidYuan: "100000.00",
        totalUnpaidPayableYuan: "42000.00",
        totalTempAdvanceOpenYuan: "0.00",
        totalProcurementUnpaidYuan: "0.00",
        totalLegacyDebtOffsetYuan: "0.00",
        totalSpotBalanceYuan: "0.00",
        totalOutboundLoanReceivableYuan: "0.00",
        totalInboundAdvancePayableYuan: "0.00",
        totalInvoicedYuan: "100000.00",
        totalUninvoicedYuan: "0.00"
      },
      rows: [
        {
          counterpartyKey: "party:bp-a",
          counterpartyName: "甲公司",
          projectCount: 1,
          contractCount: 1,
          contractAmountYuan: "100000.00",
          settledYuan: "100000.00",
          payableYuan: "92000.00",
          paidCashYuan: "60000.00",
          paidLoanOffsetYuan: "0.00",
          paidTotalYuan: "60000.00",
          unpaidPayableYuan: "32000.00",
          tempAdvanceOpenYuan: "0.00",
          procurementUnpaidYuan: "0.00",
          legacyDebtOffsetYuan: "0.00",
          spotSupplierBalanceYuan: "0.00",
          outboundLoanReceivableYuan: "0.00",
          inboundAdvancePayableYuan: "0.00",
          invoicedYuan: "60000.00",
          uninvoicedYuan: "0.00",
          hasBilateralActivity: false
        },
        {
          counterpartyKey: "party:bp-b",
          counterpartyName: "乙公司",
          projectCount: 1,
          contractCount: 1,
          contractAmountYuan: "100000.00",
          settledYuan: "50000.00",
          paidCashYuan: "40000.00",
          paidLoanOffsetYuan: "0.00",
          paidTotalYuan: "40000.00",
          unpaidPayableYuan: "10000.00",
          tempAdvanceOpenYuan: "0.00",
          procurementUnpaidYuan: "0.00",
          legacyDebtOffsetYuan: "0.00",
          spotSupplierBalanceYuan: "0.00",
          outboundLoanReceivableYuan: "0.00",
          inboundAdvancePayableYuan: "0.00",
          invoicedYuan: "40000.00",
          uninvoicedYuan: "0.00",
          hasBilateralActivity: false
        }
      ]
    };

    const built = await buildCounterpartiesWorkbookBuffer(report, fixedNow);
    const wb = await loadWorkbook(built.buffer);
    const sheet = wb.getWorksheet(COUNTERPARTIES_SHEET_NAME)!;

    expect(sheet.getRow(2).getCell(6).value).toBe(8000);
    expect(sheet.getRow(2).getCell(7).value).toBe(92000);
    expect(sheet.getRow(3).getCell(6).value).toBe(0);
    expect(sheet.getRow(3).getCell(7).value).toBe(50000);
    expect(sheet.getRow(4).getCell(6).value).toBe(8000);
    expect(sheet.getRow(4).getCell(7).value).toBe(142000);
  });

  it("builds projects-overview workbook with frozen header, numeric amounts, and complete totals row", async () => {
    const report: ProjectsOverviewReportResponse = {
      generatedAt: fixedNow.toISOString(),
      summary: {
        projectCount: 1,
        incompleteProjectCount: 0,
        costIncompleteCount: 0,
        profitIncompleteCount: 0,
        payableIncompleteCount: 0,
        totalOwnerContractAmountYuan: "1000000.00",
        totalOwnerIncomeYuan: "500000.00",
        totalNonOperatingIncomeYuan: "3000.00",
        totalConfirmedCostYuan: "410000.00",
        totalLegacyDebtOffsetYuan: "12000.00",
        totalOperatingProfitYuan: "93000.00",
        totalOwnerReceivedYuan: "450000.00",
        totalAffiliateRetainedYuan: "20000.00",
        totalExternalPaidYuan: "380000.00",
        totalUnpaidPayableYuan: "30000.00",
        totalInternalBankOpeningAttributedYuan: "0.00",
        totalInternalBankInflowYuan: "430000.00",
        totalInternalBankOutflowYuan: "380000.00",
        totalInternalBankNetPositionYuan: "50000.00",
        totalNecessaryExpenseReserveYuan: "5000.00",
        totalProjectDisputedFundsYuan: "0.00",
        totalConstructionEnterpriseFrozenYuan: "0.00",
        totalLockedFundsYuan: "5000.00"
      },
      rows: [
        {
          projectId: "proj-1",
          projectCode: "+CMD|PROJ1",
          projectName: "市政道路一标",
          executionMode: "external_construction_enterprise",
          executionModeLabel: "外部施工企业总包",
          ownerContractAmountYuan: "1000000.00",
          ownerSettledIncomeYuan: "500000.00",
          nonOperatingIncomeYuan: "3000.00",
          confirmedCostYuan: "410000.00",
          legacyDebtOffsetYuan: "12000.00",
          operatingProfitYuan: "93000.00",
          grossMarginPercent: "18.00%",
          ownerReceivedYuan: "450000.00",
          affiliateRetainedYuan: "20000.00",
          externalPaidYuan: "380000.00",
          unpaidPayableYuan: "30000.00",
          internalBankOpeningAttributedYuan: "0.00",
          internalBankInflowYuan: "430000.00",
          internalBankOutflowYuan: "380000.00",
          internalBankNetPositionYuan: "50000.00",
          necessaryExpenseReserveYuan: "5000.00",
          projectDisputedFundsYuan: "0.00",
          constructionEnterpriseFrozenYuan: "0.00",
          totalLockedFundsYuan: "5000.00",
          dataIncomplete: false
        }
      ]
    };

    const built = await buildProjectsOverviewWorkbookBuffer(report, fixedNow);
    expect(built.exportedRows).toBe(1);

    const wb = await loadWorkbook(built.buffer);
    const sheet = wb.getWorksheet(PROJECTS_OVERVIEW_SHEET_NAME);
    expect(sheet).toBeDefined();
    expect(sheet!.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
    expect(sheet!.getRow(2).getCell(1).value).toBe("'+CMD|PROJ1");
    expect(sheet!.getRow(2).getCell(9).value).toBe(93000);
    expect(sheet!.getRow(2).getCell(9).numFmt).toBe(FUND_ACCOUNT_LEDGER_MONEY_FORMAT);
    // Totals row fills previously blank columns (ownerContract, legacyDebtOffset, lockedFunds, opening, inflow, outflow)
    const totalRow = sheet!.getRow(3);
    expect(totalRow.getCell(4).value).toBe(1000000);
    expect(totalRow.getCell(8).value).toBe(12000);
    expect(totalRow.getCell(9).value).toBe(93000);
    expect(totalRow.getCell(15).value).toBe(5000);
    expect(totalRow.getCell(16).value).toBe(0);
    expect(totalRow.getCell(17).value).toBe(430000);
    expect(totalRow.getCell(18).value).toBe(380000);
    expect(totalRow.getCell(19).value).toBe(50000);
  });

  it("leaves projects-overview summary cost and profit blank when any project is pending cost confirmation", async () => {
    const report: ProjectsOverviewReportResponse = {
      generatedAt: fixedNow.toISOString(),
      summary: {
        projectCount: 2,
        incompleteProjectCount: 1,
        costIncompleteCount: 1,
        profitIncompleteCount: 1,
        payableIncompleteCount: 0,
        confirmedPnlProjectCount: 1,
        totalOwnerContractAmountYuan: "1000000.00",
        totalOwnerIncomeYuan: "800000.00",
        totalNonOperatingIncomeYuan: "0.00",
        totalConfirmedCostYuan: null,
        totalLegacyDebtOffsetYuan: "0.00",
        totalOperatingProfitYuan: null,
        confirmedProjectsOwnerIncomeYuan: "500000.00",
        confirmedProjectsNonOperatingIncomeYuan: "0.00",
        confirmedProjectsCostYuan: "400000.00",
        confirmedProjectsOperatingProfitYuan: "100000.00",
        totalOwnerReceivedYuan: "600000.00",
        totalAffiliateRetainedYuan: "0.00",
        totalExternalPaidYuan: "350000.00",
        totalUnpaidPayableYuan: "50000.00",
        totalInternalBankOpeningAttributedYuan: "0.00",
        totalInternalBankInflowYuan: "600000.00",
        totalInternalBankOutflowYuan: "350000.00",
        totalInternalBankNetPositionYuan: "250000.00",
        totalNecessaryExpenseReserveYuan: "0.00",
        totalProjectDisputedFundsYuan: "0.00",
        totalConstructionEnterpriseFrozenYuan: "0.00",
        totalLockedFundsYuan: "0.00"
      },
      rows: [
        {
          projectId: "proj-1",
          projectCode: "XM-01",
          projectName: "已核定项目",
          executionMode: "self_operated_general_contractor",
          executionModeLabel: "我方公司自营总包",
          ownerContractAmountYuan: "1000000.00",
          ownerSettledIncomeYuan: "500000.00",
          nonOperatingIncomeYuan: "0.00",
          confirmedCostYuan: "400000.00",
          legacyDebtOffsetYuan: "0.00",
          operatingProfitYuan: "100000.00",
          grossMarginPercent: "20.00%",
          ownerReceivedYuan: "400000.00",
          affiliateRetainedYuan: "0.00",
          externalPaidYuan: "350000.00",
          unpaidPayableYuan: "50000.00",
          internalBankOpeningAttributedYuan: "0.00",
          internalBankInflowYuan: "400000.00",
          internalBankOutflowYuan: "350000.00",
          internalBankNetPositionYuan: "50000.00",
          necessaryExpenseReserveYuan: "0.00",
          projectDisputedFundsYuan: "0.00",
          constructionEnterpriseFrozenYuan: "0.00",
          totalLockedFundsYuan: "0.00",
          dataIncomplete: false
        },
        {
          projectId: "proj-2",
          projectCode: "XM-02",
          projectName: "待核定项目",
          executionMode: "self_operated_general_contractor",
          executionModeLabel: "我方公司自营总包",
          ownerContractAmountYuan: null,
          ownerSettledIncomeYuan: "300000.00",
          nonOperatingIncomeYuan: "0.00",
          confirmedCostYuan: null,
          legacyDebtOffsetYuan: "0.00",
          operatingProfitYuan: null,
          grossMarginPercent: null,
          ownerReceivedYuan: "200000.00",
          affiliateRetainedYuan: "0.00",
          externalPaidYuan: "0.00",
          unpaidPayableYuan: "0.00",
          internalBankOpeningAttributedYuan: "0.00",
          internalBankInflowYuan: "200000.00",
          internalBankOutflowYuan: "0.00",
          internalBankNetPositionYuan: "200000.00",
          necessaryExpenseReserveYuan: "0.00",
          projectDisputedFundsYuan: "0.00",
          constructionEnterpriseFrozenYuan: "0.00",
          totalLockedFundsYuan: "0.00",
          dataIncomplete: true
        }
      ]
    };

    const built = await buildProjectsOverviewWorkbookBuffer(report, fixedNow);
    const wb = await loadWorkbook(built.buffer);
    const sheet = wb.getWorksheet(PROJECTS_OVERVIEW_SHEET_NAME)!;
    const totalRow = sheet.getRow(4);
    expect(totalRow.getCell(5).value).toBe(800000);
    expect(totalRow.getCell(7).value).toBeNull();
    expect(totalRow.getCell(9).value).toBeNull();
    expect(totalRow.getCell(20).value).toBe("含 1 项未明口径");
  });

  it("builds companies-matrix workbook with TWO worksheets (主体分账汇总 + 法人往来矩阵)", async () => {
    const report: CompaniesMatrixReportResponse = {
      generatedAt: fixedNow.toISOString(),
      companies: [
        {
          companyId: "c1",
          companyName: "@甲公司",
          registeredBalanceYuan: "250000.00",
          asOfDate: "2026-12-17",
          confirmedRevenueYuan: "600000.00",
          nonOperatingIncomeYuan: "1000.00",
          confirmedCostYuan: "480000.00",
          operatingProfitYuan: "121000.00",
          unpaidPayableYuan: "40000.00",
          invoicedYuan: "450000.00",
          uninvoicedYuan: "30000.00",
          netInterCompanyReceivableYuan: "15000.00",
          dataIncomplete: false
        },
        {
          companyId: "c2",
          companyName: "乙公司",
          registeredBalanceYuan: null,
          asOfDate: null,
          confirmedRevenueYuan: "0.00",
          nonOperatingIncomeYuan: "0.00",
          confirmedCostYuan: "100000.00",
          operatingProfitYuan: "-100000.00",
          unpaidPayableYuan: "20000.00",
          invoicedYuan: "80000.00",
          uninvoicedYuan: "20000.00",
          netInterCompanyReceivableYuan: "-15000.00",
          dataIncomplete: false
        }
      ],
      matrix: [
        {
          debtorCompanyId: "c2",
          debtorCompanyName: "乙公司",
          creditorCompanyId: "c1",
          creditorCompanyName: "@甲公司",
          transferLoanYuan: "10000.00",
          proxyPaymentYuan: "3000.00",
          outboundLoanOffsetYuan: "2000.00",
          companyAdvanceYuan: "0.00",
          totalDebtYuan: "15000.00"
        }
      ],
      netPairs: [
        {
          companyAId: "c1",
          companyAName: "@甲公司",
          companyBId: "c2",
          companyBName: "乙公司",
          aOwesBYuan: "0.00",
          bOwesAYuan: "15000.00",
          netDebtorCompanyId: "c2",
          netDebtorCompanyName: "乙公司",
          netCreditorCompanyId: "c1",
          netCreditorCompanyName: "@甲公司",
          netAmountYuan: "15000.00"
        }
      ]
    };

    const built = await buildCompaniesMatrixWorkbookBuffer(report, fixedNow);
    const wb = await loadWorkbook(built.buffer);
    expect(wb.worksheets.map((s) => s.name)).toEqual([
      COMPANIES_SUBLEDGER_SHEET_NAME,
      COMPANIES_MATRIX_SHEET_NAME
    ]);

    const s1 = wb.getWorksheet(COMPANIES_SUBLEDGER_SHEET_NAME)!;
    expect(s1.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
    expect(s1.getRow(2).getCell(1).value).toBe("'@甲公司");
    expect(s1.getRow(2).getCell(2).value).toBe(250000);
    expect(s1.getRow(2).getCell(2).numFmt).toBe(FUND_ACCOUNT_LEDGER_MONEY_FORMAT);
    expect(s1.getRow(2).getCell(5).value).toBe(1000); // nonOperatingIncomeYuan
    expect(s1.getRow(3).getCell(2).value).toBeNull();

    const s2 = wb.getWorksheet(COMPANIES_MATRIX_SHEET_NAME)!;
    expect(s2.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
    expect(s2.getRow(2).getCell(8).value).toBe(15000);
    expect(s2.getRow(3).getCell(1).value).toBe("两两轧差净欠");
    expect(s2.getRow(3).getCell(8).value).toBe(15000);
  });

  it("builds company-overhead workbook with monthly summary and item detail sheets", async () => {
    const report: CompanyOverheadReportResponse = {
      generatedAt: fixedNow.toISOString(),
      year: 2026,
      month: 12,
      summary: {
        reimbursementExpenseYuan: "1500.00",
        generalProcurementYuan: "2300.00",
        bankFeeYuan: "45.50",
        cashReturnFeeYuan: "20.00",
        badDebtLossYuan: "500.00",
        totalOverheadExpenseYuan: "4365.50",
        nonOperatingIncomeYuan: "1000.00",
        netCompanyOverheadYuan: "3365.50"
      },
      monthlyRows: [
        {
          month: "2026-12",
          reimbursementExpenseYuan: "1500.00",
          generalProcurementYuan: "2300.00",
          bankFeeYuan: "45.50",
          cashReturnFeeYuan: "20.00",
          badDebtLossYuan: "500.00",
          totalOverheadExpenseYuan: "4365.50",
          nonOperatingIncomeYuan: "1000.00",
          netCompanyOverheadYuan: "3365.50"
        }
      ],
      recentItems: [
        {
          id: "bf-1",
          occurredOn: "2026-12-10",
          category: "bank_fee",
          categoryLabel: "公司银行手续费",
          companyOrAccountName: "甲公司基本户",
          summary: "-1+1 银行网银手续费",
          amountYuan: "45.50",
          direction: "expense",
          detailPath: "/资金账户"
        }
      ]
    };

    const built = await buildCompanyOverheadWorkbookBuffer(report, fixedNow);
    expect(built.fileName).toBe("公司日常管理费用与财务费用损益总表-2026-12.xlsx");

    const wb = await loadWorkbook(built.buffer);
    expect(wb.worksheets.map((s) => s.name)).toEqual([
      COMPANY_OVERHEAD_MONTHLY_SHEET_NAME,
      COMPANY_OVERHEAD_ITEMS_SHEET_NAME
    ]);

    const monthlySheet = wb.getWorksheet(COMPANY_OVERHEAD_MONTHLY_SHEET_NAME)!;
    expect(monthlySheet.views[0]).toMatchObject({ state: "frozen", ySplit: 1 });
    expect(monthlySheet.getRow(2).getCell(9).value).toBe(3365.5);
    expect(monthlySheet.getRow(3).getCell(1).value).toBe("2026-12 合计");

    const itemsSheet = wb.getWorksheet(COMPANY_OVERHEAD_ITEMS_SHEET_NAME)!;
    expect(itemsSheet.getRow(2).getCell(5).value).toBe("'-1+1 银行网银手续费");
    expect(itemsSheet.getRow(2).getCell(6).value).toBe(45.5);
  });
});
