import { expect, test, type Locator, type Page } from "@playwright/test";

// =============================================================================
// Deterministic Shanghai Calendar Helpers (never trigger future-date blocks)
// =============================================================================

interface CalendarTriplet {
  today: string;
  asOfDate: string;
  beforeDate: string;
  afterDate: string;
  overdueExpectedRepayOn: string;
}

function getShanghaiTodayParts(): { year: number; month: number; day: number } {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  });
  const [y, m, d] = formatter.format(new Date()).split("-").map(Number);
  return { year: y!, month: m!, day: d! };
}

function formatYmd(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function buildSafeCalendarTriplet(): CalendarTriplet {
  const { year, month, day } = getShanghaiTodayParts();
  const today = formatYmd(year, month, day);

  // Pick beforeDate < asOfDate < afterDate <= today within a single month so
  // the TDesign date picker stays deterministic on any calendar day of the year.
  let anchorYear = year;
  let anchorMonth = month;
  let beforeDay: number;
  let asOfDay: number;
  let afterDay: number;
  if (day >= 5) {
    beforeDay = day - 4;
    asOfDay = day - 3;
    afterDay = day - 1;
  } else {
    anchorMonth = month === 1 ? 12 : month - 1;
    anchorYear = month === 1 ? year - 1 : year;
    beforeDay = 10;
    asOfDay = 12;
    afterDay = 14;
  }

  const overdueMonth = anchorMonth === 1 ? 12 : anchorMonth - 1;
  const overdueYear = anchorMonth === 1 ? anchorYear - 1 : anchorYear;

  return {
    today,
    beforeDate: formatYmd(anchorYear, anchorMonth, beforeDay),
    asOfDate: formatYmd(anchorYear, anchorMonth, asOfDay),
    afterDate: formatYmd(anchorYear, anchorMonth, afterDay),
    overdueExpectedRepayOn: formatYmd(overdueYear, overdueMonth, 1)
  };
}

// =============================================================================
// Auth, Shared API Scaffolding & TDesign Interaction Helpers
// =============================================================================

async function seedAuthenticatedUser(
  page: Page,
  config: {
    id?: string;
    name?: string;
    roleKeys: string[];
    globalRoleKeys: string[];
  }
) {
  await page.addInitScript(
    (user) => {
      localStorage.setItem(
        "jiangkong-web-admin-auth",
        JSON.stringify({
          accessToken: "e2e-outbound-loan-access-token",
          refreshToken: "e2e-outbound-loan-refresh-token",
          user
        })
      );
    },
    {
      id: config.id ?? "e2e-director-1",
      name: config.name ?? "E2E 财务主管",
      phone: "13900001234",
      mustChangePassword: false,
      roleKeys: config.roleKeys,
      globalRoleKeys: config.globalRoleKeys
    }
  );
}

async function installCommonShellMocks(page: Page) {
  // Catch-all fallback for background endpoints (registered first; Playwright matches LIFO)
  await page.route(/^https?:\/\/[^/]+\/api\//u, (route) => {
    const method = route.request().method();
    if (method === "GET") {
      return route.fulfill({ json: {} });
    }
    return route.fulfill({ status: 404, json: { message: `Unhandled mock: ${method} ${route.request().url()}` } });
  });

  await page.route((url) => url.pathname === "/api/me/work-items", (route) =>
    route.fulfill({
      json: {
        generatedAt: new Date().toISOString(),
        visibleProjectCount: 1,
        queues: { pending: [], blocked: [], started: [], drafts: [] },
        approvalCenter: {
          pendingApproval: [],
          startedByMe: [],
          handledByMe: [],
          delegatedToMe: [],
          overdueReminder: []
        }
      }
    })
  );

  await page.route("**/api/approval-delegations/user-options", (route) =>
    route.fulfill({ json: [] })
  );

  await page.route((url) => url.pathname === "/api/user-form-drafts", (route) =>
    route.fulfill({ json: { items: [] } })
  );

  await page.route((url) => url.pathname === "/api/projects", (route) =>
    route.fulfill({ json: [{ id: "proj-1", code: "PJ-01", name: "一号安置房项目" }] })
  );

  await page.route((url) => url.pathname.endsWith("/duty-sms"), (route) =>
    route.fulfill({ json: { notice: null, notices: [] } })
  );
}

async function selectTDesignOption(page: Page, trigger: Locator, optionText: string | RegExp) {
  await trigger.click();
  const popup = page.locator(".t-select__dropdown:visible, .t-popup__content:visible").last();
  await expect(popup).toBeVisible();
  const option = popup.locator(".t-select-option").filter({ hasText: optionText }).first();
  await expect(option).toBeVisible();
  await option.click();
}

async function selectTDesignDate(page: Page, datePickerContainer: Locator, targetYmd: string) {
  const [targetYear, targetMonth, targetDay] = targetYmd.split("-").map(Number) as [number, number, number];
  const input = datePickerContainer.locator("input").first();
  await input.click();

  const panel = page.locator(".t-date-picker__panel:visible").last();
  await expect(panel).toBeVisible();

  const yearController = panel.locator(".t-date-picker__header-controller-year");
  const currentYearText = await yearController.locator("input").inputValue();
  const currentYear = Number.parseInt(currentYearText, 10);
  if (Number.isFinite(currentYear) && currentYear !== targetYear) {
    await yearController.click();
    const yearOption = panel
      .locator(".t-date-picker__header-controller-year-popup:visible .t-select-option")
      .filter({ hasText: new RegExp(`^${targetYear}(?:\\s*年)?$`, "u") })
      .first();
    await yearOption.click();
  }

  const monthController = panel.locator(".t-date-picker__header-controller-month");
  const currentMonthText = await monthController.locator("input").inputValue();
  const currentMonth = Number.parseInt(currentMonthText, 10);
  if (Number.isFinite(currentMonth) && currentMonth !== targetMonth) {
    await monthController.click();
    const monthOption = panel
      .locator(".t-date-picker__header-controller-month-popup:visible .t-select-option")
      .filter({ hasText: new RegExp(`^${targetMonth}\\s*月$`, "u") })
      .first();
    await monthOption.click();
  }

  const dayCell = panel
    .locator(".t-date-picker__cell:not(.t-date-picker__cell--additional)")
    .getByText(String(targetDay), { exact: true })
    .first();
  await dayCell.click();
  await expect(input).toHaveValue(targetYmd);
}

// =============================================================================
// Shared Fixtures for Unified Loan Ledger, Outbound Loans, Repayments & Offsets
// =============================================================================

function createLoanLedgerFixtures(cal: CalendarTriplet) {
  const summary = {
    asOfDate: cal.today,
    receivableTotalYuan: "130000.0000",
    payableTotalYuan: "80000.0000",
    outboundLoanNetRemainingYuan: "100000.0000",
    outboundTotalPrincipalYuan: "150000.0000",
    outboundConfirmedWriteOffYuan: "10000.0000",
    outboundPendingWriteOffYuan: "0.0000",
    outboundConfirmedRepaymentYuan: "20000.0000",
    outboundConfirmedContractOffsetYuan: "10000.0000",
    outboundConfirmedBilateralOffsetYuan: "10000.0000",
    outboundExcessReceivedYuan: "0.0000",
    outboundBorrowerCount: 2,
    outboundOutstandingBorrowerCount: 2,
    overdueCount: 1,
    overdueOriginCount: 1,
    overdueAmountYuan: "40000.0000",
    employeeLoanBalanceYuan: "30000.0000",
    employeeLoanOutstandingCount: 1,
    employeeLoanAccountCount: 1,
    employeeLoanReservedOffsetYuan: "5000.0000",
    inboundAdvanceNetRemainingYuan: "80000.0000",
    inboundTotalPrincipalYuan: "100000.0000",
    inboundFormalPaidYuan: "10000.0000",
    inboundFormalReservedYuan: "0.0000",
    inboundBackfillRepaidYuan: "0.0000",
    inboundBilateralOffsetYuan: "10000.0000",
    inboundAvailableForOffsetYuan: "80000.0000",
    inboundExcessRepaidYuan: "2500.0000",
    inboundContributorCount: 1,
    inboundOutstandingContributorCount: 1,
    receivable: {
      totalYuan: "130000.0000",
      outboundLoanNetRemainingYuan: "100000.0000",
      overdueCount: 1,
      overdueOriginCount: 1,
      overdueAmountYuan: "40000.0000",
      outboundExcessReceivedYuan: "0.0000",
      employeeLoanBalanceYuan: "30000.0000",
      employeeLoanOutstandingCount: 1,
      employeeLoanReservedOffsetYuan: "5000.0000"
    },
    payable: {
      totalYuan: "80000.0000",
      inboundAdvanceNetRemainingYuan: "80000.0000",
      inboundFormalReservedYuan: "0.0000",
      inboundExcessRepaidYuan: "2500.0000",
      inboundAvailableForOffsetYuan: "80000.0000"
    },
    companyInternalTransferLoanSummary: {
      excludedFromExternalTotals: true,
      isolationNotice: "公司内部左右口袋往来，不计入上方对外应收/应付总额。",
      netOutstandingBalanceYuan: "50000.0000",
      totalLoanedYuan: "50000.0000",
      totalRepaidYuan: "0.0000",
      inTransitYuan: "0.0000",
      loanRecordCount: 1,
      repaymentRecordCount: 0,
      totalRecordCount: 1,
      outstandingLoanCount: 1
    },
    bilateralMatchCount: 1,
    bilateralMatches: [
      {
        counterpartyKey: "person:张三",
        counterpartyKind: "person",
        counterpartyName: "张三",
        outboundNetRemainingYuan: "60000.0000",
        inboundNetRemainingYuan: "80000.0000",
        inboundFormalReservedYuan: "0.0000",
        inboundAvailableForOffsetYuan: "80000.0000",
        maxBilateralOffsetYuan: "60000.0000",
        referenceNetDiffYuan: "20000.0000",
        signedNetDiffYuan: "-20000.0000",
        netDiffDirection: "payable",
        netDiffDirectionLabel: "参考净应付",
        canCreateBilateralOffset: true
      }
    ]
  };

  const outboundByBorrower = {
    view: "by_borrower",
    asOfDate: cal.today,
    totals: {
      borrowerCount: 2,
      totalPrincipalYuan: "150000.0000",
      totalConfirmedWriteOffYuan: "10000.0000",
      totalPendingWriteOffYuan: "0.0000",
      totalConfirmedRepaymentYuan: "20000.0000",
      totalConfirmedContractOffsetYuan: "10000.0000",
      totalConfirmedBilateralOffsetYuan: "10000.0000",
      totalAllocatedReductionYuan: "40000.0000",
      netRemainingPrincipalYuan: "100000.0000",
      excessReceivedYuan: "0.0000",
      overdueCount: 1,
      overdueOriginCount: 1,
      overdueAmountYuan: "40000.0000"
    },
    items: [
      {
        counterpartyKey: "person:张三",
        borrowerKind: "person",
        borrowerName: "张三",
        borrowerBusinessPartyId: null,
        borrowerUserId: null,
        totalPrincipalYuan: "100000.0000",
        totalConfirmedWriteOffYuan: "10000.0000",
        totalPendingWriteOffYuan: "0.0000",
        totalCollectiblePrincipalYuan: "90000.0000",
        totalConfirmedRepaymentYuan: "20000.0000",
        totalConfirmedContractOffsetYuan: "0.0000",
        totalConfirmedBilateralOffsetYuan: "10000.0000",
        totalReductionPoolYuan: "30000.0000",
        totalAllocatedReductionYuan: "30000.0000",
        pendingReductionYuan: "0.0000",
        excessReceivedYuan: "0.0000",
        netRemainingPrincipalYuan: "60000.0000",
        totalAvailableForWriteOffYuan: "60000.0000",
        originCount: 1,
        loanCount: 1,
        confirmedWriteOffCount: 1,
        pendingWriteOffCount: 0,
        confirmedRepaymentCount: 1,
        confirmedContractOffsetCount: 0,
        confirmedBilateralOffsetCount: 1,
        pendingReductionCount: 0,
        isOverdue: true,
        overdueCount: 1,
        overdueOriginCount: 1,
        maxOverdueDays: 14,
        overdueAmountYuan: "40000.0000",
        origins: [
          {
            originKind: "approved_disbursement",
            originId: "disb-1",
            loanId: "ol-1",
            code: "CJFK-2026-001",
            occurredOn: cal.beforeDate,
            projectId: "proj-1",
            projectName: "一号安置房项目",
            fundingChannel: "company",
            principalYuan: "100000.0000",
            remainingPrincipalYuan: "60000.0000",
            detailRoute: "/借款总台账/对外出借/ol-1",
            overdue: { isOverdue: true, overdueDays: 14, expectedRepayOn: cal.overdueExpectedRepayOn, asOfDate: cal.today }
          }
        ]
      },
      {
        counterpartyKey: "person:王包工",
        borrowerKind: "person",
        borrowerName: "王包工",
        borrowerBusinessPartyId: null,
        borrowerUserId: null,
        totalPrincipalYuan: "50000.0000",
        totalConfirmedWriteOffYuan: "0.0000",
        totalPendingWriteOffYuan: "0.0000",
        totalCollectiblePrincipalYuan: "50000.0000",
        totalConfirmedRepaymentYuan: "0.0000",
        totalConfirmedContractOffsetYuan: "10000.0000",
        totalConfirmedBilateralOffsetYuan: "0.0000",
        totalReductionPoolYuan: "10000.0000",
        totalAllocatedReductionYuan: "10000.0000",
        pendingReductionYuan: "0.0000",
        excessReceivedYuan: "0.0000",
        netRemainingPrincipalYuan: "40000.0000",
        totalAvailableForWriteOffYuan: "40000.0000",
        originCount: 1,
        loanCount: 1,
        confirmedWriteOffCount: 0,
        pendingWriteOffCount: 0,
        confirmedRepaymentCount: 0,
        confirmedContractOffsetCount: 1,
        confirmedBilateralOffsetCount: 0,
        pendingReductionCount: 0,
        isOverdue: false,
        overdueCount: 0,
        overdueOriginCount: 0,
        maxOverdueDays: 0,
        overdueAmountYuan: "0.0000",
        origins: []
      }
    ]
  };

  const outboundByLoan = {
    view: "by_loan",
    asOfDate: cal.today,
    totals: {
      loanCount: 1,
      totalLoanAmountYuan: "100000.0000",
      totalPrincipalYuan: "100000.0000",
      totalConfirmedWriteOffYuan: "10000.0000",
      totalPendingWriteOffYuan: "0.0000",
      totalAllocatedReductionYuan: "30000.0000",
      netRemainingPrincipalYuan: "60000.0000",
      overdueCount: 1,
      overdueAmountYuan: "40000.0000"
    },
    items: [
      {
        id: "ol-1",
        code: "OL-2026-001",
        entryMode: "approval",
        status: "disbursed",
        statusLabel: "已放款",
        counterpartyKey: "person:张三",
        borrowerKind: "person",
        borrowerName: "张三",
        projectId: "proj-1",
        projectName: "一号安置房项目",
        reason: "劳务周转临时借款",
        amountYuan: "100000.0000",
        confirmedPrincipalYuan: "100000.0000",
        confirmedWriteOffYuan: "10000.0000",
        remainingPrincipalYuan: "60000.0000",
        expectedRepayOn: cal.overdueExpectedRepayOn,
        isOverdue: true,
        overdueDays: 14,
        detailRoute: "/借款总台账/对外出借/ol-1"
      }
    ]
  };

  const employeeLoans = {
    asOfDate: cal.today,
    totals: {
      accountCount: 1,
      outstandingCount: 1,
      totalFundedYuan: "30000.0000",
      totalOffsetYuan: "0.0000",
      totalRepaidYuan: "0.0000",
      totalReservedOffsetYuan: "5000.0000",
      totalBalanceYuan: "30000.0000"
    },
    items: [
      {
        loanAccountId: "emp-loan-1",
        employeeId: "emp-1",
        employeeName: "李项目员",
        projectId: "proj-1",
        projectName: "一号安置房项目",
        companyEntityName: "甲公司",
        latestClaimCode: "FY-2026-018",
        fundedAmountYuan: "30000.0000",
        offsetAmountYuan: "0.0000",
        repaidAmountYuan: "0.0000",
        reservedOffsetAmountYuan: "5000.0000",
        balanceAmountYuan: "30000.0000",
        expectedClearanceOn: cal.afterDate,
        isOverdue: false,
        overdueDays: 0,
        detailRoute: "/费用与报销/claim-1"
      }
    ]
  };

  const inbound = {
    totals: {
      contributorCount: 1,
      totalPrincipalYuan: "100000.0000",
      totalFormalPaidYuan: "10000.0000",
      totalFormalReservedYuan: "0.0000",
      totalFormalOccupiedYuan: "10000.0000",
      totalBackfillRepaidYuan: "0.0000",
      totalBilateralOffsetYuan: "10000.0000",
      totalBackfillAllocatedYuan: "10000.0000",
      pendingBackfillYuan: "0.0000",
      pendingBilateralOffsetYuan: "0.0000",
      excessRepaidYuan: "2500.0000",
      netRemainingPrincipalYuan: "80000.0000",
      totalAvailableForFormalApplyYuan: "80000.0000"
    },
    items: [
      {
        contributorKey: "person:张三",
        contributorKind: "person",
        contributorName: "张三",
        contributorId: null,
        totalPrincipalYuan: "100000.0000",
        totalFormalPaidYuan: "10000.0000",
        totalFormalReservedYuan: "0.0000",
        totalFormalOccupiedYuan: "10000.0000",
        totalBackfillRepaidYuan: "0.0000",
        totalBilateralOffsetYuan: "10000.0000",
        totalCombinedBackfillAndBilateralYuan: "10000.0000",
        totalBackfillAllocatedYuan: "10000.0000",
        pendingBackfillYuan: "0.0000",
        pendingBilateralOffsetYuan: "0.0000",
        excessRepaidYuan: "2500.0000",
        netRemainingPrincipalYuan: "80000.0000",
        totalAvailableForFormalApplyYuan: "80000.0000",
        availableForOffsetYuan: "80000.0000",
        originCount: 1,
        confirmedBackfillCount: 0,
        confirmedBilateralOffsetCount: 1,
        pendingBackfillCount: 0,
        pendingBilateralOffsetCount: 0,
        detailRoute: "/资金账户?tab=advance-receipts",
        origins: []
      }
    ]
  };

  const companyTransfers = {
    excludedFromExternalTotals: true,
    isolationNotice: "公司内部左右口袋往来，不计入上方对外应收/应付总额。",
    summary: summary.companyInternalTransferLoanSummary,
    companyBalances: [],
    items: [
      {
        id: "ct-1",
        code: "HZ-2026-009",
        kind: "loan",
        kindLabel: "公司内部借款",
        protocolVersion: 2,
        status: "approved",
        statusLabel: "已生效",
        sourceCompanyId: "co-a",
        sourceCompanyName: "甲公司",
        destinationCompanyId: "co-b",
        destinationCompanyName: "乙公司",
        repaymentDebtorCompanyId: null,
        repaymentDebtorCompanyName: null,
        sourceProjectId: "proj-1",
        sourceProjectName: "一号安置房项目",
        destinationProjectId: "proj-1",
        destinationProjectName: "一号安置房项目",
        originalTransferId: null,
        originalTransferCode: null,
        isLoanRepayment: false,
        amountYuan: "50000.0000",
        sentYuan: "50000.0000",
        receivedYuan: "50000.0000",
        returnedYuan: "0.0000",
        netReceivedYuan: "50000.0000",
        inTransitYuan: "0.0000",
        repaidAgainstLoanYuan: "0.0000",
        remainingLoanYuan: "50000.0000",
        reason: "集团内部公司间周转调剂",
        excludedFromExternalTotals: true,
        detailRoute: "/公司互转台账?recordId=ct-1",
        createdAt: `${cal.beforeDate}T08:00:00.000Z`
      }
    ]
  };

  return { summary, outboundByBorrower, outboundByLoan, employeeLoans, inbound, companyTransfers };
}

async function mockUnifiedLoanLedgerApis(
  page: Page,
  fixtures: ReturnType<typeof createLoanLedgerFixtures>,
  onOutboundRequest?: (url: URL) => void
) {
  await page.route((url) => url.pathname === "/api/loan-ledgers/summary", (route) =>
    route.fulfill({ json: fixtures.summary })
  );
  await page.route((url) => url.pathname === "/api/loan-ledgers/outbound", (route) => {
    const reqUrl = new URL(route.request().url());
    onOutboundRequest?.(reqUrl);
    const view = reqUrl.searchParams.get("view");
    const counterpartyKey = reqUrl.searchParams.get("counterpartyKey");
    if (view === "by_loan") {
      return route.fulfill({ json: fixtures.outboundByLoan });
    }
    if (counterpartyKey) {
      const filtered = fixtures.outboundByBorrower.items.filter(
        (item) => item.counterpartyKey === counterpartyKey
      );
      return route.fulfill({
        json: {
          ...fixtures.outboundByBorrower,
          items: filtered
        }
      });
    }
    return route.fulfill({ json: fixtures.outboundByBorrower });
  });
  await page.route((url) => url.pathname === "/api/loan-ledgers/employee-loans", (route) =>
    route.fulfill({ json: fixtures.employeeLoans })
  );
  await page.route((url) => url.pathname === "/api/loan-ledgers/inbound", (route) =>
    route.fulfill({ json: fixtures.inbound })
  );
  await page.route((url) => url.pathname === "/api/loan-ledgers/company-transfers", (route) =>
    route.fulfill({ json: fixtures.companyTransfers })
  );
}

// =============================================================================
// Suite 1: Unified Loan Ledger (/借款总台账) — Roles, KPIs, 4 Tabs & Isolation
// =============================================================================

test.describe("统一借款总台账（/借款总台账）", () => {
  test("D11 授权角色展示应收/应付/逾期红标/双向往来提醒条、4 个 Tab 切换及公司内部互转隔离标注", async ({ page }) => {
    const cal = buildSafeCalendarTriplet();
    const fixtures = createLoanLedgerFixtures(cal);
    await installCommonShellMocks(page);
    await mockUnifiedLoanLedgerApis(page, fixtures);
    await seedAuthenticatedUser(page, {
      id: "e2e-director",
      name: "财务主管",
      roleKeys: ["finance_director"],
      globalRoleKeys: ["finance_director"]
    });

    await page.goto("/借款总台账");

    await expect(page.getByRole("heading", { name: "借款总台账" })).toBeVisible();

    // 顶部写操作按钮对财务主管完整开放
    await expect(page.getByRole("button", { name: "发起对外出借", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "补录已出借", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "登记收回本金", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "发起双向互抵", exact: true })).toBeVisible();

    // 顶部应收/应付/内部隔离 KPI 卡片与逾期红标
    const receivableCard = page.getByRole("article", { name: "应收借款总额" });
    await expect(receivableCard).toContainText("¥130,000.00");
    await expect(receivableCard).toContainText("已逾期 1 笔 · 逾期金额 ¥40,000.00");

    const payableCard = page.getByRole("article", { name: "应付借入总额" });
    await expect(payableCard).toContainText("¥80,000.00");
    await expect(payableCard).toContainText("含超还待核对差额 ¥2,500.00");

    const internalCard = page.getByRole("article", { name: "公司内部互转借款隔离统计" });
    await expect(internalCard).toContainText("内部隔离");
    await expect(internalCard).toContainText("¥50,000.00");
    await expect(internalCard).toContainText("公司内部左右口袋往来，不计入上方对外应收/应付总额。");

    // 双向往来提醒条
    const bilateralBanner = page.locator(".loan-ledger__bilateral-alert");
    await expect(bilateralBanner).toContainText("双向往来提醒：当前有 1 位往来对象同时存在「对外出借」与「外部垫资借入」未清余额");
    await expect(bilateralBanner).toContainText("张三");
    await expect(bilateralBanner).toContainText("参考净应付");
    await expect(bilateralBanner.getByRole("button", { name: "去双向互抵" })).toBeVisible();

    // Tab 1: 别人欠我们（按借款人汇总 -> 切换按单据明细）
    await expect(page.getByText("已逾期 14 天 · 1 笔")).toBeVisible();
    await page.getByText("按单据明细", { exact: true }).click();
    await expect(page.getByText("OL-2026-001")).toBeVisible();
    await expect(page.getByText("劳务周转临时借款")).toBeVisible();

    // Tab 2: 员工欠我们（暂支备用金）
    await page.locator(".jg-ledger-card-v3__tabs .t-tabs__nav-item").filter({ hasText: "员工欠我们（暂支备用金）" }).click();
    await expect(page.getByText("李项目员")).toBeVisible();
    await expect(page.getByText("FY-2026-018")).toBeVisible();

    // Tab 3: 我们欠别人（外部垫资借入）
    await page.locator(".jg-ledger-card-v3__tabs .t-tabs__nav-item").filter({ hasText: "我们欠别人（外部垫资借入）" }).click();
    await expect(page.getByText("共 1 笔有效借入来源")).toBeVisible();
    await expect(page.getByRole("button", { name: "登记垫资与借款" })).toBeVisible();

    // Tab 4: 公司内部互转借款 — 显式隔离提示与单据行
    await page.locator(".jg-ledger-card-v3__tabs .t-tabs__nav-item").filter({ hasText: "公司内部互转借款" }).click();
    await expect(
      page.locator(".t-alert").filter({ hasText: "公司内部左右口袋往来，不计入上方对外应收/应付总额。" })
    ).toBeVisible();
    await expect(page.getByText("HZ-2026-009")).toBeVisible();
    await expect(page.getByText("甲公司 → 乙公司")).toBeVisible();
    await expect(page.getByRole("button", { name: "前往公司互转台账" })).toBeVisible();
  });

  test("会计只读角色可查看全部 4 个 Tab 与汇总，但隐藏所有新增/补录/收款/互抵写按钮", async ({ page }) => {
    const cal = buildSafeCalendarTriplet();
    const fixtures = createLoanLedgerFixtures(cal);
    await installCommonShellMocks(page);
    await mockUnifiedLoanLedgerApis(page, fixtures);
    await seedAuthenticatedUser(page, {
      id: "e2e-accountant",
      name: "财务会计",
      roleKeys: ["finance_accountant"],
      globalRoleKeys: ["finance_accountant"]
    });

    await page.goto("/借款总台账");

    await expect(page.getByRole("heading", { name: "借款总台账" })).toBeVisible();
    await expect(page.getByText("只读查账视图")).toBeVisible();
    await expect(page.getByRole("article", { name: "应收借款总额" })).toContainText("¥130,000.00");

    // 严格隐藏全部写按钮（含顶部快捷动作、双向往来提醒条、表格行内收款）
    await expect(page.getByRole("button", { name: "发起对外出借" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "补录已出借" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "登记收回本金" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "发起双向互抵" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "一键发起双向互抵" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "去双向互抵" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "收回本金", exact: true })).toHaveCount(0);

    // 仍可正常切换浏览 4 个 Tab
    await page.locator(".jg-ledger-card-v3__tabs .t-tabs__nav-item").filter({ hasText: "员工欠我们（暂支备用金）" }).click();
    await expect(page.getByText("李项目员")).toBeVisible();

    await page.locator(".jg-ledger-card-v3__tabs .t-tabs__nav-item").filter({ hasText: "我们欠别人（外部垫资借入）" }).click();
    await expect(page.getByText("共 1 笔有效借入来源")).toBeVisible();
    await expect(page.getByRole("button", { name: "登记垫资与借款" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "补录已归还本金" })).toHaveCount(0);

    await page.locator(".jg-ledger-card-v3__tabs .t-tabs__nav-item").filter({ hasText: "公司内部互转借款" }).click();
    await expect(page.getByText("HZ-2026-009")).toBeVisible();
  });

  test("未授权普通员工访问 /借款总台账 被路由守卫拦截拒绝进入", async ({ page }) => {
    let summaryCalled = false;
    await installCommonShellMocks(page);
    await page.route((url) => url.pathname === "/api/loan-ledgers/summary", (route) => {
      summaryCalled = true;
      return route.fulfill({ status: 403, json: { message: "无权限查看借款总台账" } });
    });
    await seedAuthenticatedUser(page, {
      id: "e2e-employee",
      name: "普通员工",
      roleKeys: ["employee"],
      globalRoleKeys: ["employee"]
    });

    await page.goto("/借款总台账");

    // 路由守卫将无权岗位拦截重定向回工作台首页
    await expect(page).toHaveURL(/\/(%E9%A6%96%E9%A1%B5|首页)/u);
    await expect(page.getByRole("heading", { name: "工作台" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "借款总台账" })).toHaveCount(0);
    expect(summaryCalled).toBe(false);
  });
});

// =============================================================================
// Suite 2: Full-Screen Workbenches — Approval Loan, Backfill, Repayment, Bilateral
// =============================================================================

test.describe("核心全屏工作页交互闭环", () => {
  test("审批型对外出借新建校验提交与详情审批/放款/坏账核销弹窗入口", async ({ page }) => {
    const cal = buildSafeCalendarTriplet();
    await installCommonShellMocks(page);

    const optionsFixture = {
      canApplyApproval: true,
      canApplyCompanyLevel: true,
      canCreateBackfill: true,
      canDisburse: true,
      projects: [{ id: "proj-1", name: "一号安置房项目", code: "PJ-01" }],
      constructionEnterprises: [{ id: "bp-ce-1", name: "甲建工集团" }],
      employees: [{ id: "emp-1", name: "王五", phone: "13800001111" }],
      existingBorrowers: [
        {
          borrowerKind: "person",
          counterpartyKey: "person:张三",
          borrowerName: "张三",
          borrowerBusinessPartyId: null,
          borrowerUserId: null
        }
      ],
      accounts: [
        {
          accountId: "acc-1",
          scopeKey: "company:co-1",
          kind: "company",
          name: "甲公司基本户",
          companyEntityId: "co-1",
          currentRegistrationId: "reg-1",
          asOfDate: cal.asOfDate,
          balanceYuan: "500000.0000",
          hasPendingCorrection: false,
          hasAmbiguousHold: false,
          isCustodian: false,
          backfillGovernance: {
            allowedOpeningTreatments: ["included_in_opening", "post_opening_deduct"],
            canDeductPostOpening: true,
            canRecordHistorical: true,
            directConfirmForPostOpening: true,
            directConfirmForHistorical: true,
            requiresPasswordForPostOpening: true,
            requiresPasswordForHistorical: true
          },
          disbursementGovernance: {
            canDisburse: true,
            executionMode: "director_proxy",
            requiresDirectorProxyReason: true,
            supportsAttachedBankFee: true
          },
          sources: [
            {
              id: "src-1",
              lineNo: 1,
              sourceStatus: "known",
              sourceName: "自有资金池",
              projectStatus: "company_daily",
              projectId: null,
              amountYuan: "500000.0000",
              isPendingAllocated: false
            }
          ]
        }
      ],
      externalChannel: {
        allowed: true,
        directConfirm: true,
        requiresPassword: true
      }
    };

    let currentLoan = {
      id: "ol-e2e-1",
      code: "OL-2026-E2E01",
      entryMode: "approval",
      status: "approval_pending",
      statusLabel: "审批中",
      revision: 1,
      counterpartyKey: "person:张三",
      borrowerKind: "person",
      borrowerNameSnapshot: "张三",
      borrowerBusinessPartyId: null,
      borrowerUserId: null,
      projectId: "proj-1",
      projectNameSnapshot: "一号安置房项目",
      amountYuan: "50000.0000",
      disbursedYuan: "0.0000",
      remainingToDisburseYuan: "50000.0000",
      expectedRepayOn: null,
      preferredFundingChannel: "company",
      reason: "项目劳务周转临时出借",
      interestNote: "无息",
      note: null,
      evidenceFile: null,
      approvalInstanceId: "inst-ol-e2e-1",
      approvedAt: null,
      rejectedAt: null,
      withdrawnAt: null,
      disbursedOn: null,
      fundingChannel: null,
      fundingChannelLabel: null,
      openingTreatment: null,
      openingTreatmentLabel: null,
      anchorAsOfDate: null,
      accountId: null,
      scopeKey: null,
      accountNameSnapshot: null,
      companyEntityId: null,
      externalChannelLabel: null,
      evidenceReference: null,
      registrationId: null,
      reversalRegistrationId: null,
      createdBy: { id: "user-staff-1", name: "综合部职员" },
      confirmedAt: null,
      confirmedBy: null,
      reviewNote: null,
      returnedAt: null,
      returnedBy: null,
      returnReason: null,
      cancelledAt: null,
      cancelledBy: null,
      cancelReason: null,
      reversedAt: null,
      reversedBy: null,
      reversalReason: null,
      createdAt: `${cal.today}T08:00:00.000Z`,
      updatedAt: `${cal.today}T08:00:00.000Z`,
      backfillAllocations: [],
      attachedBankFee: null,
      disbursements: [] as Array<Record<string, unknown>>,
      origins: [] as Array<Record<string, unknown>>,
      overdue: {
        expectedRepayOn: null,
        asOfDate: cal.today,
        isOverdue: false,
        overdueDays: 0
      },
      borrowerRollingSummary: null,
      approvalDuties: [{ nodeIndex: 2, roleKeys: ["finance_director"], requiresSelfPassword: false }],
      canApprove: true,
      canWithdraw: false,
      canResubmitApproval: false,
      canDisburse: false,
      canConfirmBackfill: false,
      canReturnBackfill: false,
      canResubmitBackfill: false,
      canCancelBackfill: false,
      canReverseBackfill: false,
      backfillReversalBlockedReason: null,
      currentAccountRegistrationId: null
    };

    let createdLoanBody: Record<string, unknown> | null = null;
    let approvalActionBody: Record<string, unknown> | null = null;
    let writeOffCreateBody: Record<string, unknown> | null = null;
    const writeOffList: Array<Record<string, unknown>> = [];

    await page.route((url) => url.pathname === "/api/outbound-loans/options", (route) =>
      route.fulfill({ json: optionsFixture })
    );
    await page.route((url) => url.pathname === "/api/outbound-loans", async (route) => {
      expect(route.request().method()).toBe("POST");
      createdLoanBody = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({ json: currentLoan });
    });
    await page.route((url) => url.pathname === "/api/outbound-loans/ol-e2e-1", (route) =>
      route.fulfill({ json: currentLoan })
    );
    await page.route((url) => url.pathname === "/api/outbound-loans/ol-e2e-1/actions", async (route) => {
      approvalActionBody = route.request().postDataJSON() as Record<string, unknown>;
      currentLoan = {
        ...currentLoan,
        status: "partially_disbursed",
        statusLabel: "部分已放款",
        revision: 2,
        disbursedYuan: "20000.0000",
        remainingToDisburseYuan: "30000.0000",
        canApprove: false,
        approvalDuties: [],
        canDisburse: true,
        disbursements: [
          {
            id: "disb-e2e-1",
            code: "CJFK-2026-E2E01",
            status: "confirmed",
            fundingChannel: "company",
            fundingChannelLabel: "公司对公户",
            openingTreatment: "post_opening_deduct",
            openingTreatmentLabel: "核对后实付（扣减余额）",
            anchorAsOfDate: cal.asOfDate,
            accountId: "acc-1",
            scopeKey: "company:co-1",
            accountNameSnapshot: "甲公司基本户",
            companyEntityId: "co-1",
            amountYuan: "20000.0000",
            paidOn: cal.afterDate,
            paymentMethod: "银行对公转账",
            directorProxyReason: null,
            evidenceReference: "回单 2026-001",
            voucherFile: null,
            voucherUploadedAt: null,
            note: null,
            registrationId: "reg-disb-1",
            reversalRegistrationId: null,
            executedBy: { id: "user-cashier", name: "出纳小王" },
            executedAt: `${cal.afterDate}T09:00:00.000Z`,
            reversedAt: null,
            reversedBy: null,
            reversalReason: null,
            sourceAllocations: [],
            attachedBankFee: null,
            canAttachVoucher: true,
            canReverse: true,
            reversalBlockedReason: null,
            currentAccountRegistrationId: "reg-1"
          }
        ],
        origins: [
          {
            originKind: "approved_disbursement",
            originId: "disb-e2e-1",
            loanId: "ol-e2e-1",
            code: "CJFK-2026-E2E01",
            occurredOn: cal.afterDate,
            projectId: "proj-1",
            projectName: "一号安置房项目",
            fundingChannel: "company",
            principalYuan: "20000.0000",
            confirmedWriteOffYuan: "0.0000",
            pendingWriteOffYuan: "0.0000",
            collectiblePrincipalYuan: "20000.0000",
            allocatedReductionYuan: "0.0000",
            remainingPrincipalYuan: "20000.0000",
            availableForWriteOffYuan: "20000.0000"
          }
        ]
      };
      return route.fulfill({ json: currentLoan });
    });
    await page.route((url) => url.pathname === "/api/outbound-loan-write-offs", (route) => {
      if (route.request().method() === "GET") {
        return route.fulfill({ json: { items: writeOffList } });
      }
      writeOffCreateBody = route.request().postDataJSON() as Record<string, unknown>;
      const createdWriteOff = {
        id: "wo-e2e-1",
        code: "OLWO-2026-E2E01",
        status: "approval_pending",
        statusLabel: "审批中",
        outboundLoanId: "ol-e2e-1",
        outboundLoanCode: "OL-2026-E2E01",
        originKind: "approved_disbursement",
        outboundLoanDisbursementId: "disb-e2e-1",
        outboundLoanDisbursementCode: "CJFK-2026-E2E01",
        counterpartyKey: "person:张三",
        borrowerKind: "person",
        borrowerName: "张三",
        projectId: "proj-1",
        projectName: "一号安置房项目",
        lossAttributionScope: "project_and_company_subledger",
        fundingChannel: "company",
        fundingChannelLabel: "公司对公户",
        amountYuan: "8000.0000",
        reason: "法院终本裁定无法追回",
        note: null,
        evidenceFileId: null,
        evidenceFile: null,
        approvalInstanceId: "inst-wo-e2e-1",
        operatingFactId: null,
        operatingImpactEntryId: null,
        requestedByUserId: "e2e-director",
        requestedBy: { id: "e2e-director", name: "财务主管" },
        createdAt: `${cal.today}T10:00:00.000Z`,
        updatedAt: `${cal.today}T10:00:00.000Z`,
        approvalDuties: [],
        approvalLogs: [],
        canApprove: false,
        canWithdraw: true,
        canViewBorrowerLedger: true
      };
      writeOffList.push(createdWriteOff);
      return route.fulfill({ json: createdWriteOff });
    });
    await page.route((url) => url.pathname === "/api/outbound-loan-write-offs/options", (route) =>
      route.fulfill({
        json: {
          eligibleOrigins: [
            {
              originKind: "approved_disbursement",
              originId: "disb-e2e-1",
              availableForWriteOffYuan: "20000.0000"
            }
          ]
        }
      })
    );
    await page.route((url) => url.pathname.startsWith("/api/approval-progress"), (route) =>
      route.fulfill({
        json: {
          id: "inst-ol-e2e-1",
          businessType: "outbound_loan",
          businessId: "ol-e2e-1",
          title: "对外出借审批",
          businessCode: "OL-2026-E2E01",
          projectName: "一号安置房项目",
          applicant: { id: "user-staff-1", name: "综合部职员" },
          status: currentLoan.canApprove ? "pending" : "approved",
          createdAt: `${cal.today}T08:00:00.000Z`,
          currentNodeIndex: 0,
          currentNodeName: currentLoan.canApprove ? "并联审批中" : "已通过",
          nodes: [],
          pendingRecipients: [],
          viewerOnly: false,
          canHandle: false,
          reminderToken: "a".repeat(64),
          canRemind: false,
          reminderUnavailableReason: "",
          nextRemindAt: null,
          history: [],
          reminders: []
        }
      })
    );

    await seedAuthenticatedUser(page, {
      id: "e2e-director",
      name: "财务主管",
      roleKeys: ["finance_director"],
      globalRoleKeys: ["finance_director"]
    });

    // 1. 先进入详情页完成审批通过、展开分次放款面板与坏账核销弹窗提交
    await page.goto("/借款总台账/对外出借/ol-e2e-1");
    await expect(page.getByRole("heading", { name: "对外出借详情" })).toBeVisible();
    await expect(page.getByText("OL-2026-E2E01", { exact: true })).toBeVisible();
    await expect(page.getByText("审批办理", { exact: true })).toBeVisible();

    await page.getByPlaceholder("请填写审批意见或驳回原因").fill("同意办理");
    await page.getByRole("button", { name: "同意通过（使用本人手写签名）" }).click();
    await page.getByRole("button", { name: "确认通过" }).click();

    await expect.poll(() => approvalActionBody).toMatchObject({
      action: "approve",
      expectedRevision: 1,
      nodeIndex: 2,
      reason: "同意办理"
    });

    // 审批后展开分次放款面板与坏账核销入口弹窗
    await expect(page.getByText("登记实际放款（支持分次与跨口袋放款）")).toBeVisible();
    await expect(page.getByText("CJFK-2026-E2E01")).toBeVisible();

    await page.getByRole("button", { name: "发起坏账核销" }).click();
    const writeOffDialog = page.locator(".t-dialog").filter({ hasText: "发起坏账核销申请" });
    await expect(writeOffDialog).toBeVisible();
    await expect(writeOffDialog).toContainText("原出款公司分账");

    await writeOffDialog.getByPlaceholder("输入拟核销金额").fill("8000");
    await writeOffDialog
      .getByPlaceholder("请写明核销依据，例如：债务人失联、法院终本裁定、书面和解减免等")
      .fill("法院终本裁定无法追回");
    await writeOffDialog.getByRole("button", { name: "提交并联审批" }).click();

    await expect.poll(() => writeOffCreateBody).toMatchObject({
      outboundLoanId: "ol-e2e-1",
      originKind: "approved_disbursement",
      outboundLoanDisbursementId: "disb-e2e-1",
      amountYuan: "8000.0000",
      reason: "法院终本裁定无法追回"
    });
    await expect(page.getByText("OLWO-2026-E2E01", { exact: true })).toBeVisible();

    // 2. 新建页表单校验、3 岗/4 岗并联审批切换与提交跳转详情页
    await page.goto("/借款总台账/对外出借/新建");
    await expect(page.getByRole("heading", { name: "发起对外出借申请" })).toBeVisible();
    await expect(page.getByText("走 3 岗并联审批")).toBeVisible();

    // 空提交应校验借款人类型
    await page.getByRole("button", { name: "提交对外出借并联审批" }).click();
    await expect(page.getByText("请选择借款人类型")).toBeVisible();

    // 选择借款人类型并填写借款人、项目、金额
    await selectTDesignOption(
      page,
      page.locator(".outbound-loan-borrower-selector .t-select__wrap").first(),
      "外部个人 / 包工头 / 员工个人借款"
    );
    await page.getByPlaceholder("优先从已有借款人中选择，或直接输入姓名").fill("张三");
    await page.getByPlaceholder("例如 100000.00").fill("50000");

    // 选择关联项目后自动切换为 4 岗并联审批提示
    await selectTDesignOption(
      page,
      page.locator(".outbound-loan-form__field").filter({ hasText: "关联项目" }).locator(".t-select__wrap"),
      "一号安置房项目"
    );
    await expect(page.getByText("走 4 岗并联审批")).toBeVisible();

    // 未填借款事由应拦截
    await page.getByRole("button", { name: "提交对外出借并联审批" }).click();
    await expect(page.getByText("请填写借款事由（必填）")).toBeVisible();

    await page.getByPlaceholder("请写明出借原因、资金用途及还款来源安排").fill("项目劳务周转临时出借");
    await page.getByRole("button", { name: "提交对外出借并联审批" }).click();

    // 提交成功自动跳转详情页
    await expect(page).toHaveURL(/\/(%E5%80%9F%E6%AC%BE%E6%80%BB%E5%8F%B0%E8%B4%A6|借款总台账)\/(%E5%AF%B9%E5%A4%96%E5%87%BA%E5%80%9F|对外出借)\/ol-e2e-1/u);
    expect(createdLoanBody).toMatchObject({
      borrowerKind: "person",
      borrowerName: "张三",
      projectId: "proj-1",
      amountYuan: "50000.0000",
      reason: "项目劳务周转临时出借"
    });
    await expect(page.getByRole("heading", { name: "对外出借详情" })).toBeVisible();
  });

  test("补录已出借核对日三态防错、来源批次分摊展开与非系统外部渠道切换提交", async ({ page }) => {
    const cal = buildSafeCalendarTriplet();
    await installCommonShellMocks(page);

    let submittedBackfillBody: Record<string, unknown> | null = null;
    const backfillRecord = {
      id: "ol-bf-e2e-1",
      code: "OLB-2026-E2E01",
      entryMode: "backfill",
      status: "confirmed",
      statusLabel: "已生效",
      revision: 1,
      counterpartyKey: "person:张三",
      borrowerKind: "person",
      borrowerNameSnapshot: "张三",
      borrowerBusinessPartyId: null,
      borrowerUserId: null,
      projectId: null,
      projectNameSnapshot: null,
      amountYuan: "30000.0000",
      disbursedYuan: "30000.0000",
      remainingToDisburseYuan: "0.0000",
      expectedRepayOn: null,
      preferredFundingChannel: null,
      reason: "历史外部手工账出借补录",
      interestNote: null,
      note: null,
      evidenceFile: null,
      approvalInstanceId: null,
      approvedAt: null,
      rejectedAt: null,
      withdrawnAt: null,
      disbursedOn: cal.beforeDate,
      fundingChannel: "external_channel",
      fundingChannelLabel: "历史外部渠道",
      openingTreatment: "included_in_opening",
      openingTreatmentLabel: "已含当前核对余额（不动系统余额）",
      anchorAsOfDate: null,
      accountId: null,
      scopeKey: null,
      accountNameSnapshot: null,
      companyEntityId: null,
      externalChannelLabel: "系统启用前手工现金账",
      evidenceReference: "历史借条 2025-09",
      registrationId: null,
      reversalRegistrationId: null,
      createdBy: { id: "e2e-director", name: "财务主管" },
      confirmedAt: `${cal.today}T09:00:00.000Z`,
      confirmedBy: { id: "e2e-director", name: "财务主管" },
      reviewNote: null,
      returnedAt: null,
      returnedBy: null,
      returnReason: null,
      cancelledAt: null,
      cancelledBy: null,
      cancelReason: null,
      reversedAt: null,
      reversedBy: null,
      reversalReason: null,
      createdAt: `${cal.today}T09:00:00.000Z`,
      updatedAt: `${cal.today}T09:00:00.000Z`,
      backfillAllocations: [],
      attachedBankFee: null,
      disbursements: [],
      origins: [],
      overdue: { expectedRepayOn: null, asOfDate: cal.today, isOverdue: false, overdueDays: 0 },
      borrowerRollingSummary: null,
      approvalDuties: [],
      canApprove: false,
      canWithdraw: false,
      canResubmitApproval: false,
      canDisburse: false,
      canConfirmBackfill: false,
      canReturnBackfill: false,
      canResubmitBackfill: false,
      canCancelBackfill: false,
      canReverseBackfill: true,
      backfillReversalBlockedReason: null,
      currentAccountRegistrationId: null
    };

    await page.route((url) => url.pathname === "/api/outbound-loans/options", (route) =>
      route.fulfill({
        json: {
          canApplyApproval: true,
          canApplyCompanyLevel: true,
          canCreateBackfill: true,
          canDisburse: true,
          projects: [{ id: "proj-1", name: "一号安置房项目", code: "PJ-01" }],
          constructionEnterprises: [],
          employees: [],
          existingBorrowers: [],
          accounts: [
            {
              accountId: "acc-1",
              scopeKey: "company:co-1",
              kind: "company",
              name: "甲公司基本户",
              companyEntityId: "co-1",
              currentRegistrationId: "reg-1",
              asOfDate: cal.asOfDate,
              balanceYuan: "500000.0000",
              hasPendingCorrection: false,
              hasAmbiguousHold: false,
              isCustodian: false,
              backfillGovernance: {
                allowedOpeningTreatments: ["included_in_opening", "post_opening_deduct"],
                canDeductPostOpening: true,
                canRecordHistorical: true,
                directConfirmForPostOpening: true,
                directConfirmForHistorical: true,
                requiresPasswordForPostOpening: true,
                requiresPasswordForHistorical: true
              },
              disbursementGovernance: {
                canDisburse: true,
                executionMode: "director_proxy",
                requiresDirectorProxyReason: true,
                supportsAttachedBankFee: true
              },
              sources: [
                {
                  id: "src-1",
                  lineNo: 1,
                  sourceStatus: "known",
                  sourceName: "自有资金池",
                  projectStatus: "company_daily",
                  projectId: null,
                  amountYuan: "500000.0000",
                  isPendingAllocated: false
                }
              ]
            }
          ],
          externalChannel: {
            allowed: true,
            directConfirm: true,
            requiresPassword: true
          }
        }
      })
    );
    await page.route((url) => url.pathname === "/api/outbound-loans/backfills", async (route) => {
      submittedBackfillBody = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({ json: backfillRecord });
    });
    await page.route((url) => url.pathname === "/api/outbound-loans/ol-bf-e2e-1", (route) =>
      route.fulfill({ json: backfillRecord })
    );
    await page.route((url) => url.pathname === "/api/outbound-loan-write-offs", (route) =>
      route.fulfill({ json: { items: [] } })
    );

    await seedAuthenticatedUser(page, {
      id: "e2e-director",
      name: "财务主管",
      roleKeys: ["finance_director"],
      globalRoleKeys: ["finance_director"]
    });

    await page.goto("/借款总台账/补录已出借/新建");
    await expect(page.getByRole("heading", { name: "补录已出借" })).toBeVisible();
    await expect(page.locator(".outbound-loan-backfill-form__anchor-bar")).toContainText(cal.asOfDate);

    const disbursedDateField = page
      .locator(".outbound-loan-backfill-form__field")
      .filter({ hasText: "实际出借日期" });
    const postOpeningRadio = page.locator("input[type='radio'][value='post_opening_deduct']");
    const includedInOpeningRadio = page.locator("input[type='radio'][value='included_in_opening']");

    // 1) 早于核对日 -> 锁死 included_in_opening，禁用 post_opening_deduct，隐藏来源分摊
    await selectTDesignDate(page, disbursedDateField, cal.beforeDate);
    await expect(includedInOpeningRadio).toBeChecked();
    await expect(postOpeningRadio).toBeDisabled();
    await expect(page.getByText("资金来源批次扣减分摊")).toHaveCount(0);

    // 2) 同核对日 -> 二选一并显示同日防错提醒
    await selectTDesignDate(page, disbursedDateField, cal.asOfDate);
    await expect(postOpeningRadio).toBeEnabled();
    await expect(includedInOpeningRadio).toBeEnabled();
    await expect(page.locator(".t-alert").filter({ hasText: cal.asOfDate })).toBeVisible();

    // 3) 晚于核对日 -> 锁死 post_opening_deduct，自动展开来源批次分摊区
    await selectTDesignDate(page, disbursedDateField, cal.afterDate);
    await expect(postOpeningRadio).toBeChecked();
    await expect(includedInOpeningRadio).toBeDisabled();
    await expect(page.getByText("资金来源批次扣减分摊")).toBeVisible();

    // 4) 切换非系统外部渠道 -> 隐藏系统资金账户、展示外部渠道说明并锁死不动余额
    await page.getByText("非系统登记渠道 / 历史外部出款（永不动系统账户余额）").click();
    await expect(page.getByText("实际出款资金账户（必填）")).toHaveCount(0);
    await expect(page.getByText("非系统外部出款渠道说明（必填）")).toBeVisible();
    await expect(includedInOpeningRadio).toBeChecked();
    await expect(postOpeningRadio).toBeDisabled();

    // 填写完整字段并一步确认提交
    await selectTDesignOption(
      page,
      page.locator(".outbound-loan-borrower-selector .t-select__wrap").first(),
      "外部个人 / 包工头 / 员工个人借款"
    );
    await page.getByPlaceholder("优先从已有借款人中选择，或直接输入姓名").fill("张三");
    await page.getByPlaceholder("例如 80000.00").fill("30000");
    await page
      .getByPlaceholder("例如：系统启用前原现金手工账 / 历史外部代付出款")
      .fill("系统启用前手工现金账");
    await page.getByPlaceholder("请写明该笔历史/线下出借的借款事由与用途").fill("历史外部手工账出借补录");
    await page
      .getByPlaceholder("请写明借条编号、银行回单号、现金收据号或历史台账核对记录")
      .fill("历史借条 2025-09");
    await page.getByPlaceholder("请输入本人当前登录密码以一步确认补录已出借").fill("DirectorSecret@2026");

    await page.getByRole("button", { name: "确认补录并立即生效" }).click();

    await expect(page).toHaveURL(/\/(%E5%80%9F%E6%AC%BE%E6%80%BB%E5%8F%B0%E8%B4%A6|借款总台账)\/(%E8%A1%A5%E5%BD%95%E5%B7%B2%E5%87%BA%E5%80%9F|补录已出借)\/ol-bf-e2e-1/u);
    expect(submittedBackfillBody).toMatchObject({
      borrowerKind: "person",
      borrowerName: "张三",
      amountYuan: "30000.0000",
      fundingChannel: "external_channel",
      openingTreatment: "included_in_opening",
      externalChannelLabel: "系统启用前手工现金账",
      confirmationPassword: "DirectorSecret@2026"
    });
  });

  test("收回本金借款人选择、实时 FIFO/超收预览、勾选第三方代还展开必填字段并提交", async ({ page }) => {
    const cal = buildSafeCalendarTriplet();
    await installCommonShellMocks(page);

    const borrowerSummary = {
      borrowerKind: "person",
      borrowerName: "张三",
      borrowerBusinessPartyId: null,
      borrowerUserId: null,
      counterpartyKey: "person:张三",
      totalPrincipalYuan: "100000.0000",
      totalConfirmedWriteOffYuan: "10000.0000",
      totalPendingWriteOffYuan: "0.0000",
      totalCollectiblePrincipalYuan: "90000.0000",
      totalConfirmedRepaymentYuan: "20000.0000",
      totalConfirmedContractOffsetYuan: "10000.0000",
      totalConfirmedBilateralOffsetYuan: "5000.0000",
      totalReductionPoolYuan: "35000.0000",
      totalAllocatedReductionYuan: "35000.0000",
      pendingReductionYuan: "0.0000",
      excessReceivedYuan: "0.0000",
      netRemainingPrincipalYuan: "55000.0000",
      totalAvailableForWriteOffYuan: "55000.0000",
      originCount: 2,
      confirmedWriteOffCount: 1,
      pendingWriteOffCount: 0,
      confirmedRepaymentCount: 1,
      confirmedContractOffsetCount: 1,
      confirmedBilateralOffsetCount: 1,
      pendingReductionCount: 0
    };

    const rollingLedger = {
      counterpartyKey: "person:张三",
      origins: [
        {
          originKind: "backfill_loan",
          originId: "origin-1",
          loanId: "loan-1",
          code: "CJB-2026-001",
          projectId: "proj-1",
          projectName: "一号安置房项目",
          occurredOn: cal.beforeDate,
          fundingChannel: "company",
          sourceCompanyEntityId: "co-1",
          sourceCompanyEntityName: "甲公司",
          sourceAccountId: "acc-1",
          sourceAccountName: "甲公司基本户",
          expectedRepayOn: cal.overdueExpectedRepayOn,
          borrowerName: "张三",
          principalYuan: "60000.0000",
          confirmedWriteOffYuan: "10000.0000",
          pendingWriteOffYuan: "0.0000",
          collectiblePrincipalYuan: "50000.0000",
          allocatedReductionYuan: "35000.0000",
          remainingPrincipalYuan: "15000.0000",
          availableForWriteOffYuan: "15000.0000"
        },
        {
          originKind: "approved_disbursement",
          originId: "origin-2",
          loanId: "loan-2",
          code: "CJF-2026-002",
          projectId: null,
          projectName: null,
          occurredOn: cal.asOfDate,
          fundingChannel: "public_cash",
          sourceCompanyEntityId: null,
          sourceCompanyEntityName: null,
          sourceAccountId: "acc-cash",
          sourceAccountName: "公共现金",
          expectedRepayOn: null,
          borrowerName: "张三",
          principalYuan: "40000.0000",
          confirmedWriteOffYuan: "0.0000",
          pendingWriteOffYuan: "0.0000",
          collectiblePrincipalYuan: "40000.0000",
          allocatedReductionYuan: "0.0000",
          remainingPrincipalYuan: "40000.0000",
          availableForWriteOffYuan: "40000.0000"
        }
      ],
      summary: borrowerSummary
    };

    let createdRepaymentBody: Record<string, unknown> | null = null;
    const repaymentDetail = {
      id: "repay-e2e-1",
      code: "CJHK-2026-E2E01",
      status: "confirmed",
      statusLabel: "已确认生效",
      revision: 1,
      counterpartyKey: "person:张三",
      borrowerKind: "person",
      borrowerNameSnapshot: "张三",
      borrowerBusinessPartyId: null,
      borrowerUserId: null,
      projectId: null,
      projectNameSnapshot: null,
      amountYuan: "60000.0000",
      receivedOn: cal.afterDate,
      receiptChannel: "company",
      receiptChannelLabel: "我方公司对公户",
      openingTreatment: "post_opening_add",
      openingTreatmentLabel: "核对后实收（增加当前余额）",
      anchorAsOfDate: cal.asOfDate,
      accountId: "acc-1",
      scopeKey: "company:co-1",
      accountNameSnapshot: "甲公司基本户",
      companyEntityId: "co-1",
      externalChannelLabel: null,
      thirdPartyPayerEnabled: true,
      actualPayerName: "张四（亲属代还）",
      thirdPartyPayerBasis: "借款人微信书面委托张四代还本金",
      evidenceReference: "建行回单 2026-999",
      evidenceFile: null,
      note: null,
      registrationId: "reg-repay-1",
      sourceBatchId: "batch-repay-1",
      reversalRegistrationId: null,
      createdBy: { id: "e2e-director", name: "财务主管" },
      confirmedAt: `${cal.today}T10:00:00.000Z`,
      confirmedBy: { id: "e2e-director", name: "财务主管" },
      reviewNote: null,
      returnedAt: null,
      returnedBy: null,
      returnReason: null,
      cancelledAt: null,
      cancelledBy: null,
      cancelReason: null,
      reversedAt: null,
      reversedBy: null,
      reversalReason: null,
      createdAt: `${cal.today}T10:00:00.000Z`,
      updatedAt: `${cal.today}T10:00:00.000Z`,
      borrowerRollingSummary: borrowerSummary,
      canConfirm: false,
      canReturn: false,
      canResubmit: false,
      canCancel: false,
      canReverse: true,
      reversalBlockedReason: null,
      currentAccountRegistrationId: "reg-10"
    };

    await page.route((url) => url.pathname === "/api/outbound-loans/options", (route) =>
      route.fulfill({
        json: {
          canApplyApproval: true,
          canApplyCompanyLevel: true,
          canCreateBackfill: true,
          canDisburse: true,
          projects: [{ id: "proj-1", name: "一号安置房项目", code: "PJ-01" }],
          constructionEnterprises: [],
          employees: [],
          existingBorrowers: [],
          accounts: [],
          externalChannel: {
            allowed: true,
            directConfirm: true,
            requiresPassword: true
          }
        }
      })
    );
    await page.route((url) => url.pathname === "/api/outbound-loan-repayments/options", (route) =>
      route.fulfill({
        json: {
          projects: [{ id: "proj-1", name: "一号安置房项目", code: "PJ-01" }],
          constructionEnterprises: [],
          employees: [],
          existingBorrowers: [
            {
              borrowerKind: "person",
              counterpartyKey: "person:张三",
              borrowerName: "张三",
              borrowerBusinessPartyId: null,
              borrowerUserId: null
            }
          ],
          accounts: [
            {
              accountId: "acc-1",
              scopeKey: "company:co-1",
              kind: "company",
              name: "甲公司基本户",
              companyEntityId: "co-1",
              currentRegistrationId: "reg-10",
              asOfDate: cal.asOfDate,
              balanceYuan: "200000.0000",
              hasPendingCorrection: false,
              isCustodian: false,
              allowedOpeningTreatments: ["post_opening_add", "included_in_opening"],
              canAddPostOpening: true,
              canRecordHistorical: true,
              directConfirmForPostOpening: true,
              directConfirmForHistorical: true,
              requiresPasswordForPostOpening: true,
              requiresPasswordForHistorical: true
            }
          ],
          externalChannel: {
            allowed: true,
            directConfirm: true,
            requiresPassword: true
          },
          borrowerSummaries: [borrowerSummary]
        }
      })
    );
    await page.route((url) => url.pathname === "/api/outbound-loan-repayments/borrower-preview", (route) =>
      route.fulfill({
        json: {
          counterpartyKey: "person:张三",
          borrower: {
            borrowerKind: "person",
            borrowerName: "张三",
            borrowerBusinessPartyId: null,
            borrowerUserId: null
          },
          ledger: rollingLedger,
          preview: null,
          overdueSummary: {
            overdueOriginCount: 1,
            maxOverdueDays: 14,
            overdueAmountYuan: "15000.0000"
          }
        }
      })
    );
    await page.route((url) => url.pathname === "/api/outbound-loan-repayments", async (route) => {
      createdRepaymentBody = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({ json: repaymentDetail });
    });
    await page.route((url) => url.pathname === "/api/outbound-loan-repayments/repay-e2e-1", (route) =>
      route.fulfill({ json: repaymentDetail })
    );

    await seedAuthenticatedUser(page, {
      id: "e2e-director",
      name: "财务主管",
      roleKeys: ["finance_director"],
      globalRoleKeys: ["finance_director"]
    });

    await page.goto("/借款总台账/收回本金/新建");
    await expect(page.getByRole("heading", { name: "登记收回出借本金" })).toBeVisible();

    // 1. 快速选择已有借款人，自动展示实时滚动摘要与逾期标签
    const quickBorrowerField = page
      .locator(".repayment-form__field")
      .filter({ hasText: "快速选择已有借款人" });
    await selectTDesignOption(page, quickBorrowerField.locator(".t-select__wrap"), "张三");

    const previewBox = page.locator(".repayment-form__preview");
    await expect(previewBox).toContainText("借款人滚动本金与 FIFO 抵扣实时预览：张三");
    await expect(previewBox).toContainText("已逾期 1 笔");
    await expect(previewBox).toContainText("¥55,000.00");

    // 2. 输入部分收回金额 30000 -> 实时 FIFO 按借出时间从早到晚冲抵 2 笔
    const amountInput = page.getByPlaceholder("例如 50000.00");
    await amountInput.fill("30000");
    await expect(previewBox).toContainText("本次预计核销待还本金：¥30,000.00");
    await expect(previewBox).toContainText("生效后净待还本金：¥25,000.00");
    await expect(previewBox).toContainText("CJB-2026-001");
    await expect(previewBox).toContainText("CJF-2026-002");

    // 3. 输入超收金额 60000 -> 弹出超收差额警告 ¥5,000.00（不卡单）
    await amountInput.fill("60000");
    await expect(previewBox).toContainText("本次预计核销待还本金：¥55,000.00");
    await expect(previewBox).toContainText("本次新增超收差额：¥5,000.00");
    await expect(previewBox).toContainText("系统不卡单");

    // 4. 勾选第三方代还 -> 展开必填字段并拦截漏填
    await expect(page.getByPlaceholder("填写银行回单/收据上的实际打款人姓名或单位全称")).toHaveCount(0);
    await page.getByText("由第三方代为归还（资金由第三方打入，账务仍精确冲抵原借款人本金）").click();
    const actualPayerInput = page.getByPlaceholder("填写银行回单/收据上的实际打款人姓名或单位全称");
    const thirdPartyBasisInput = page.getByPlaceholder("例如：借款人微信/书面委托某单位或亲属代还本金");
    await expect(actualPayerInput).toBeVisible();
    await expect(thirdPartyBasisInput).toBeVisible();

    const receivedDateField = page
      .locator(".repayment-form__field")
      .filter({ hasText: "实际收款日期" });
    await selectTDesignDate(page, receivedDateField, cal.afterDate);
    await page
      .getByPlaceholder("请写明银行回单流水号、现金收据号、对账记录或借款人还款确认说明")
      .fill("建行回单 2026-999");

    // 未填实际付款人应拦截
    await page.getByRole("button", { name: "确认收回并立即生效" }).click();
    await expect(page.getByText("勾选「由第三方代为归还」时，必须填写实际付款人/单位名称")).toBeVisible();

    // 填齐第三方代还信息与密码后提交成功
    await actualPayerInput.fill("张四（亲属代还）");
    await thirdPartyBasisInput.fill("借款人微信书面委托张四代还本金");
    await page.getByPlaceholder("请输入本人当前登录密码以一步确认收回本金").fill("DirectorSecret@2026");
    await page.getByRole("button", { name: "确认收回并立即生效" }).click();

    await expect(page).toHaveURL(/\/(%E5%80%9F%E6%AC%BE%E6%80%BB%E5%8F%B0%E8%B4%A6|借款总台账)\/(%E6%94%B6%E5%9B%9E%E6%9C%AC%E9%87%91|收回本金)\/repay-e2e-1/u);
    expect(createdRepaymentBody).toMatchObject({
      borrowerKind: "person",
      borrowerName: "张三",
      amountYuan: "60000.0000",
      thirdPartyPayerEnabled: true,
      actualPayerName: "张四（亲属代还）",
      thirdPartyPayerBasis: "借款人微信书面委托张四代还本金",
      confirmationPassword: "DirectorSecret@2026"
    });
  });

  test("同人双向显式互抵预选往来对象、双边剩余与上限实时预览及财务主管密码确认提交", async ({ page }) => {
    const cal = buildSafeCalendarTriplet();
    await installCommonShellMocks(page);

    let createdBilateralBody: Record<string, unknown> | null = null;
    const bilateralDetail = {
      id: "bilateral-e2e-1",
      code: "JKHD-2026-E2E01",
      status: "confirmed",
      statusLabel: "已确认生效",
      revision: 1,
      counterpartyKey: "person:张三",
      counterpartyKind: "person",
      counterpartyId: null,
      counterpartyName: "张三",
      amountYuan: "25000.0000",
      offsetOn: cal.today,
      basisText: "双方书面互抵确认单 2026-01",
      note: null,
      evidenceFileId: null,
      evidenceFile: null,
      createdByUserId: "e2e-director",
      createdBy: { id: "e2e-director", name: "财务主管" },
      confirmedAt: `${cal.today}T10:30:00.000Z`,
      confirmedBy: { id: "e2e-director", name: "财务主管" },
      reviewNote: null,
      returnedAt: null,
      returnedBy: null,
      returnReason: null,
      cancelledAt: null,
      cancelledBy: null,
      cancelReason: null,
      reversedAt: null,
      reversedBy: null,
      reversalReason: null,
      createdAt: `${cal.today}T10:30:00.000Z`,
      updatedAt: `${cal.today}T10:30:00.000Z`,
      canConfirm: false,
      canReturn: false,
      canResubmit: false,
      canCancel: false,
      canReverse: true,
      outboundRollingSummary: null,
      inboundRollingSummary: null,
      inboundBilateralSummary: null
    };

    await page.route((url) => url.pathname === "/api/loan-bilateral-offsets/options", (route) =>
      route.fulfill({
        json: {
          candidates: [
            {
              counterpartyKey: "person:张三",
              counterpartyKind: "person",
              counterpartyId: null,
              counterpartyName: "张三",
              outboundTotalPrincipalYuan: "100000.0000",
              outboundNetRemainingYuan: "55000.0000",
              outboundConfirmedBilateralOffsetYuan: "5000.0000",
              inboundTotalPrincipalYuan: "80000.0000",
              inboundFormalOccupiedYuan: "20000.0000",
              inboundNetRemainingYuan: "60000.0000",
              inboundAvailableForOffsetYuan: "40000.0000",
              inboundConfirmedBilateralOffsetYuan: "5000.0000",
              maxOffsetYuan: "40000.0000",
              referenceNetDiffYuan: "5000.0000",
              referenceNetDirection: "we_owe_them"
            }
          ],
          defaultOffsetOn: cal.today,
          actorPermissions: {
            canDirectConfirm: true,
            canSubmitForReview: false,
            canReview: true,
            canReverse: true
          }
        }
      })
    );
    await page.route((url) => url.pathname === "/api/loan-bilateral-offsets", async (route) => {
      createdBilateralBody = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({ json: bilateralDetail });
    });
    await page.route((url) => url.pathname === "/api/loan-bilateral-offsets/bilateral-e2e-1", (route) =>
      route.fulfill({ json: bilateralDetail })
    );

    await seedAuthenticatedUser(page, {
      id: "e2e-director",
      name: "财务主管",
      roleKeys: ["finance_director"],
      globalRoleKeys: ["finance_director"]
    });

    await page.goto(`/借款总台账/双向互抵/新建?counterpartyKey=${encodeURIComponent("person:张三")}`);
    await expect(page.getByRole("heading", { name: "发起同人双向显式互抵" })).toBeVisible();

    // 预选往来对象并渲染双边剩余与上限
    const previewCard = page.locator(".bilateral-form__preview");
    await expect(previewCard).toContainText("双边可互抵额度实时核对：张三");
    await expect(previewCard).toContainText("¥55,000.00");
    await expect(previewCard).toContainText("¥40,000.00");

    // 输入超限金额 45000 -> 实时阻断提示
    const offsetAmountInput = page.getByPlaceholder("例如 20000.00");
    await offsetAmountInput.fill("45000");
    await expect(page.getByText(/本次填写互抵金额超过可互抵上限/u)).toBeVisible();
    await expect(page.getByRole("button", { name: "确认互抵并立即生效" })).toBeDisabled();

    // 改为合法金额 25000 -> 实时预览双边剩余且不动资金账户余额
    await offsetAmountInput.fill("25000");
    const postPreview = page.locator(".bilateral-form__post-preview");
    await expect(postPreview).toContainText("¥30,000.00");
    await expect(postPreview).toContainText("¥15,000.00");
    await expect(postPreview).toContainText("¥0.00（不动余额）");

    await page
      .getByPlaceholder("请写明双方书面互抵协议编号、微信/会议对账确认结论及抵扣范围")
      .fill("双方书面互抵确认单 2026-01");

    // 财务主管密码二次确认字段可见且未填时拦截
    const passwordInput = page.getByPlaceholder("请输入本人当前登录密码以一步生效双向互抵");
    await expect(passwordInput).toBeVisible();
    await page.getByRole("button", { name: "确认互抵并立即生效" }).click();
    await expect(page.getByText("财务主管直接生效双向互抵必须输入本人当前登录密码二次确认")).toBeVisible();

    await passwordInput.fill("DirectorSecret@2026");
    await page.getByRole("button", { name: "确认互抵并立即生效" }).click();

    await expect(page).toHaveURL(/\/(%E5%80%9F%E6%AC%BE%E6%80%BB%E5%8F%B0%E8%B4%A6|借款总台账)\/(%E5%8F%8C%E5%90%91%E4%BA%92%E6%8A%B5|双向互抵)\/bilateral-e2e-1/u);
    expect(createdBilateralBody).toMatchObject({
      counterpartyKey: "person:张三",
      amountYuan: "25000.0000",
      basisText: "双方书面互抵确认单 2026-01",
      confirmationPassword: "DirectorSecret@2026"
    });
  });
});

// =============================================================================
// Suite 3: Contract Payment Execution Offset & Cross-Page Navigation
// =============================================================================

test.describe("合同工程款实付抵扣交互与跨页跳转", () => {
  async function setupContractPaymentOffsetMocks(
    page: Page,
    cal: CalendarTriplet,
    options: {
      canConfirmCrossPartyOffset: boolean;
      onRecord?: (body: Record<string, unknown>) => void;
    }
  ) {
    const paymentId = "pay-offset-1";
    const paymentCode = "FK-OFFSET-001";

    const samePartyCandidate = {
      counterpartyKey: "other:恒泰劳务",
      borrowerKind: "other",
      borrowerName: "恒泰劳务",
      borrowerBusinessPartyId: "bp-1",
      borrowerUserId: null,
      isSamePartyMatch: true,
      matchBasis: "normalized_name",
      netRemainingPrincipalYuan: "5000.0000",
      maxOffsetCents: "500000",
      totalPrincipalYuan: "5000.0000",
      totalConfirmedRepaymentYuan: "0.0000",
      totalConfirmedContractOffsetYuan: "0.0000",
      totalConfirmedBilateralOffsetYuan: "0.0000",
      totalConfirmedWriteOffYuan: "0.0000",
      excessReceivedYuan: "0.0000",
      overdueOriginCount: 1,
      maxOverdueDays: 12,
      overdueAmountYuan: "3000.0000",
      origins: [
        {
          originKind: "backfill_loan",
          originId: "loan-1",
          loanId: "loan-1",
          code: "OL-001",
          projectId: "proj-1",
          projectName: "一号安置房项目",
          occurredOn: cal.beforeDate,
          fundingChannel: "company",
          sourceCompanyEntityId: "comp-a",
          sourceCompanyEntityName: "甲公司",
          remainingPrincipalYuan: "3000.0000",
          willCreateInterEntityDebt: true
        }
      ]
    };

    const crossPartyCandidate = {
      counterpartyKey: "person:王包工",
      borrowerKind: "person",
      borrowerName: "王包工",
      borrowerBusinessPartyId: null,
      borrowerUserId: null,
      isSamePartyMatch: false,
      matchBasis: null,
      netRemainingPrincipalYuan: "1500.0000",
      maxOffsetCents: "150000",
      totalPrincipalYuan: "1500.0000",
      totalConfirmedRepaymentYuan: "0.0000",
      totalConfirmedContractOffsetYuan: "0.0000",
      totalConfirmedBilateralOffsetYuan: "0.0000",
      totalConfirmedWriteOffYuan: "0.0000",
      excessReceivedYuan: "0.0000",
      overdueOriginCount: 0,
      maxOverdueDays: 0,
      overdueAmountYuan: "0.0000",
      origins: [
        {
          originKind: "backfill_loan",
          originId: "loan-3",
          loanId: "loan-3",
          code: "OL-003",
          projectId: "proj-1",
          projectName: "一号安置房项目",
          occurredOn: cal.beforeDate,
          fundingChannel: "company",
          sourceCompanyEntityId: "comp-b",
          sourceCompanyEntityName: "乙公司",
          remainingPrincipalYuan: "1500.0000",
          willCreateInterEntityDebt: false
        }
      ]
    };

    const workItem = {
      paymentId,
      code: paymentCode,
      projectId: "proj-1",
      paidAmountCents: "0",
      remainingAmountCents: "600000",
      expectedPaymentUpdatedAt: `${cal.today}T00:00:00.000Z`
    };

    await page.route((url) => url.pathname === `/api/payments/${paymentId}`, (route) =>
      route.fulfill({
        json: {
          id: paymentId,
          lifecycleUpdatedAt: workItem.expectedPaymentUpdatedAt,
          reviewApprovalContext: null,
          title: `${paymentCode} · 恒泰劳务工程进度款`,
          meta: [
            { label: "审批状态", value: "已通过", tone: "success" },
            { label: "实付状态", value: "已批待付", tone: "warning" },
            { label: "责任部门", value: "财务部" },
            { label: "下一步动作", value: "出纳付款登记", tone: "primary" }
          ],
          baseInfo: [
            { label: "付款编号", value: paymentCode },
            { label: "收款方", value: "恒泰劳务" },
            { label: "申请金额", value: "¥6,000.00" }
          ],
          approvalSteps: [{ label: "审批通过", status: "已批待付", owner: "系统", tone: "warning" }],
          executionSteps: [{ label: "出纳付款登记", status: "待处理", owner: "出纳", tone: "primary" }],
          executionAllocations: [],
          executionCoverages: [],
          evidenceFiles: [],
          approvalTimeline: [],
          availableActions: [],
          primaryAction: null,
          disabledReasons: [],
          traceRules: [],
          executionBlockMessage: "",
          chainLinks: []
        }
      })
    );
    await page.route((url) => url.pathname === `/api/payments/${paymentId}/capability`, (route) =>
      route.fulfill({ json: { paymentId, availableActions: [] } })
    );
    await page.route((url) => url.pathname === `/api/payments/${paymentId}/registered-execution-capability`, (route) =>
      route.fulfill({ json: { supportedDomain: true, blockedReason: null } })
    );
    await page.route((url) => url.pathname === "/api/approval-forms/payment_request/" + paymentId + "/capability", (route) =>
      route.fulfill({ json: { available: false } })
    );
    await page.route((url) => url.pathname === "/api/approval-insights/risk-summary", (route) =>
      route.fulfill({
        json: {
          businessType: "payment_request",
          businessId: paymentId,
          businessCode: paymentCode,
          title: "恒泰劳务工程进度款",
          projectName: "一号安置房项目",
          amountCents: "600000",
          amountLabel: "申请金额",
          metrics: [],
          progress: null,
          completeness: {
            archiveStatus: "not_required",
            archiveLabel: "无需归档",
            invoiceStatus: "not_required",
            invoiceLabel: "暂无需发票"
          },
          counterparty: null,
          riskFlags: [],
          overallRiskLevel: "clear",
          duplicateRadar: { hasDuplicates: false, fileHashMatches: [], nearDuplicateMatches: [] }
        }
      })
    );
    await page.route((url) => url.pathname === "/api/approval-progress", (route) =>
      route.fulfill({ json: { items: [], nextCursor: null } })
    );
    await page.route((url) => url.pathname === "/api/payment-executions/work-items", (route) =>
      route.fulfill({ json: { items: [workItem], total: 1 } })
    );
    await page.route((url) => url.pathname === "/api/payment-executions/recorded-items", (route) =>
      route.fulfill({ json: { items: [], total: 0 } })
    );
    await page.route((url) => url.pathname === `/api/payment-executions/${paymentId}/registration-options`, (route) =>
      route.fulfill({
        json: {
          ...workItem,
          canRegisterPayment: true,
          contractHistoryBasis: { required: false, fingerprint: "", records: [] },
          accounts: [
            {
              scopeKey: "company:comp-b",
              name: "乙公司",
              eligible: true,
              reason: null,
              currentRegistrationId: "reg-b"
            }
          ]
        }
      })
    );
    await page.route((url) => url.pathname === `/api/payments/${paymentId}/outbound-loan-offset-options`, (route) =>
      route.fulfill({
        json: {
          paymentRequestId: paymentId,
          code: paymentCode,
          projectId: "proj-1",
          debtorCompanyEntityId: "comp-b",
          debtorCompanyName: "乙公司",
          remainingPayableCents: "600000",
          contractCounterparty: {
            name: "恒泰劳务",
            normalizedName: "恒泰劳务",
            businessPartyId: "bp-1"
          },
          canReadCrossPartyBorrowers: true,
          canConfirmCrossPartyOffset: options.canConfirmCrossPartyOffset,
          samePartyMatches: [samePartyCandidate],
          crossPartyCandidates: [crossPartyCandidate],
          candidates: [samePartyCandidate, crossPartyCandidate]
        }
      })
    );
    await page.route((url) => url.pathname === "/api/fund-accounts", (route) =>
      route.fulfill({
        json: {
          accounts: [
            {
              scopeKey: "company:comp-b",
              kind: "company",
              name: "乙公司",
              active: true,
              companyEntityId: "comp-b",
              currentRegistrationId: "reg-b",
              balanceYuan: "50000.00",
              asOfDate: cal.asOfDate,
              custodianLabel: "财务部",
              sources: [
                {
                  id: "batch-1",
                  sourceStatus: "known",
                  sourceName: "工程回款",
                  projectStatus: "project",
                  projectId: "proj-1",
                  amountYuan: "50000.00",
                  pendingAllocation: false
                }
              ],
              projectBalances: [],
              history: [],
              canRegisterBalance: true,
              canRegisterOpening: false,
              canRequestCorrection: true,
              canReview: true
            }
          ],
          projects: [{ id: "proj-1", name: "一号安置房项目" }],
          notice: ""
        }
      })
    );
    await page.route((url) => url.pathname === `/api/payment-executions/${paymentId}/registrations`, async (route) => {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      options.onRecord?.(body);
      return route.fulfill({
        json: {
          id: "exec-e2e-cross",
          idempotencyKey: body.idempotencyKey,
          paymentRequestId: paymentId,
          amountCents: body.amountCents,
          paidAt: `${cal.today}T00:00:00.000Z`
        }
      });
    });
  }

  test("出纳端：同名高亮、0 现金全额抵扣自动隐藏银行账户/分摊/手续费，且跨名抵扣被阻断", async ({ page }) => {
    const cal = buildSafeCalendarTriplet();
    await installCommonShellMocks(page);
    await setupContractPaymentOffsetMocks(page, cal, { canConfirmCrossPartyOffset: false });
    await seedAuthenticatedUser(page, {
      id: "e2e-cashier",
      name: "出纳小王",
      roleKeys: ["finance_staff"],
      globalRoleKeys: ["finance_staff"]
    });

    await page.goto("/payments/pay-offset-1");

    const regSection = page.locator("#registered-payment-entry");
    await expect(regSection.getByRole("button", { name: "办理实付登记" })).toBeVisible();
    await regSection.getByRole("button", { name: "办理实付登记" }).click();

    // 同名借款人高亮提示
    const offsetSection = page.locator("section[aria-label='同时抵扣对外出借借款']");
    await expect(offsetSection).toContainText("已优先匹配合同签约方同名借款人：恒泰劳务");
    await expect(offsetSection).toContainText("同名可抵 ¥5,000.00");

    // 展开抵扣区：自动选中同名借款人并显示跨公司抵扣提示
    await offsetSection.locator(".t-switch").click();
    await expect(offsetSection.getByText("合同签约方同名推荐")).toBeVisible();
    await expect(offsetSection).toContainText("跨公司抵扣");

    // 输入 0 现金全额抵扣（实际打款 0，抵扣 1500.00）
    const cashInput = regSection
      .locator("label[aria-label='实际打款金额（现金/转账，元）'] input");
    await cashInput.fill("0");
    await offsetSection.getByPlaceholder("输入本次抵扣借款本金（元）").fill("1500.00");

    // 断言 0 现金全额抵扣自动隐藏账户选择、期初核对、来源分摊、银行手续费
    await expect(offsetSection).toContainText("全额抵扣（实打 ¥0.00）");
    await expect(offsetSection).toContainText("无需选择付款资金账户与来源分摊、无需上传银行回单、无随单银行手续费");
    await expect(regSection.locator("label[aria-label='实际付款资金']")).toHaveCount(0);
    await expect(regSection.getByText("本次实付是否已包含在所选资金期初余额中")).toHaveCount(0);
    await expect(regSection.locator("label[aria-label='期初核对原因']")).toHaveCount(0);
    await expect(regSection.locator(".jg-bank-fee-field")).toHaveCount(0);
    await expect(regSection.getByRole("button", { name: "确认登记全额抵扣实付" })).toBeVisible();

    // 切换跨名借款人 -> 出纳端展示权限阻断提示且提交按钮禁用
    await selectTDesignOption(
      page,
      offsetSection.locator("label[aria-label='选择抵扣借款人'] .t-select__wrap"),
      "【跨名关联】王包工"
    );
    await expect(offsetSection).toContainText("跨名抵扣办理权限受限");
    await expect(offsetSection).toContainText("跨名抵扣借款需由财务主管本人登录密码确认办理");
    await expect(regSection.getByRole("button", { name: "确认登记全额抵扣实付" })).toBeDisabled();
  });

  test("财务主管端：跨名抵扣可填依据+密码提交，并点击精准跳转 /借款总台账?counterpartyKey=...", async ({ page }) => {
    const cal = buildSafeCalendarTriplet();
    const ledgerFixtures = createLoanLedgerFixtures(cal);
    let recordedCommand: Record<string, unknown> | null = null;
    const outboundRequests: string[] = [];

    // Context-level routes so new tab (/借款总台账?counterpartyKey=...) shares all mocks cleanly
    const context = page.context();
    await context.route(/^https?:\/\/[^/]+\/api\//u, (route) => {
      if (route.request().method() === "GET") return route.fulfill({ json: {} });
      return route.continue();
    });
    await context.route((url) => url.pathname === "/api/me/work-items", (route) =>
      route.fulfill({
        json: {
          generatedAt: new Date().toISOString(),
          visibleProjectCount: 1,
          queues: { pending: [], blocked: [], started: [], drafts: [] },
          approvalCenter: {
            pendingApproval: [],
            startedByMe: [],
            handledByMe: [],
            delegatedToMe: [],
            overdueReminder: []
          }
        }
      })
    );
    await context.route("**/api/approval-delegations/user-options", (route) =>
      route.fulfill({ json: [] })
    );
    await context.route((url) => url.pathname === "/api/loan-ledgers/summary", (route) =>
      route.fulfill({ json: ledgerFixtures.summary })
    );
    await context.route((url) => url.pathname === "/api/loan-ledgers/outbound", (route) => {
      const reqUrl = new URL(route.request().url());
      outboundRequests.push(reqUrl.search);
      const cpKey = reqUrl.searchParams.get("counterpartyKey");
      const items = cpKey
        ? ledgerFixtures.outboundByBorrower.items.filter((i) => i.counterpartyKey === cpKey)
        : ledgerFixtures.outboundByBorrower.items;
      return route.fulfill({
        json: { ...ledgerFixtures.outboundByBorrower, items }
      });
    });

    await setupContractPaymentOffsetMocks(page, cal, {
      canConfirmCrossPartyOffset: true,
      onRecord: (body) => {
        recordedCommand = body;
      }
    });
    await seedAuthenticatedUser(page, {
      id: "e2e-director",
      name: "财务主管",
      roleKeys: ["finance_director"],
      globalRoleKeys: ["finance_director"]
    });
    // Also seed auth in context so newly opened tabs are authenticated immediately
    await context.addInitScript(() => {
      localStorage.setItem(
        "jiangkong-web-admin-auth",
        JSON.stringify({
          accessToken: "e2e-outbound-loan-access-token",
          refreshToken: "e2e-outbound-loan-refresh-token",
          user: {
            id: "e2e-director",
            name: "财务主管",
            phone: "13900001234",
            mustChangePassword: false,
            roleKeys: ["finance_director"],
            globalRoleKeys: ["finance_director"]
          }
        })
      );
    });

    await page.goto("/payments/pay-offset-1");

    const regSection = page.locator("#registered-payment-entry");
    await regSection.getByRole("button", { name: "办理实付登记" }).click();

    const offsetSection = page.locator("section[aria-label='同时抵扣对外出借借款']");
    await offsetSection.locator(".t-switch").click();

    // 切换跨名借款人：王包工
    await selectTDesignOption(
      page,
      offsetSection.locator("label[aria-label='选择抵扣借款人'] .t-select__wrap"),
      "【跨名关联】王包工"
    );
    await expect(offsetSection).toContainText("跨名抵扣借款核验");

    // 点击「查看借款总台账」精准跳转至 /借款总台账?counterpartyKey=person%3A王包工
    const [ledgerTab] = await Promise.all([
      context.waitForEvent("page"),
      offsetSection.getByRole("button", { name: "查看借款总台账" }).click()
    ]);
    await expect(ledgerTab).toHaveURL(/counterpartyKey=person%3A%E7%8E%8B%E5%8C%85%E5%B7%A5/u);
    await expect(ledgerTab.getByRole("heading", { name: "借款总台账" })).toBeVisible();
    await expect(ledgerTab.getByText("定位借款人：王包工")).toBeVisible();
    await expect(ledgerTab.locator("table").getByText("王包工")).toBeVisible();
    expect(outboundRequests.some((q) => q.includes("counterpartyKey=person%3A%E7%8E%8B%E5%8C%85%E5%B7%A5"))).toBe(true);
    await ledgerTab.close();

    // 财务主管填写 0 现金跨名抵扣依据与登录密码并原子提交
    await regSection.locator("label[aria-label='实际打款金额（现金/转账，元）'] input").fill("0");
    await offsetSection.getByPlaceholder("输入本次抵扣借款本金（元）").fill("1000.00");
    await offsetSection
      .getByPlaceholder("填写本次合同工程款抵扣对外出借借款的说明（1-500字）")
      .fill("财务主管确认跨名抵扣王包工借款");
    await offsetSection
      .getByPlaceholder("说明为何以该合同工程款抵扣非同名借款人借款（如三方书面确认/包工头委托扣款依据）")
      .fill("王包工与恒泰劳务三方签字确认代扣");
    await offsetSection
      .getByPlaceholder("输入财务主管本人登录密码以确认跨名抵扣（不保存在本地）")
      .fill("DirectorSecret@2026");

    await regSection.getByRole("button", { name: "确认登记全额抵扣实付" }).click();

    // 弹出二次确认弹窗，核对跨名依据后提交
    const confirmDialog = page.locator(".t-dialog").filter({ hasText: "确认登记系统外已支付的款项" });
    await expect(confirmDialog).toBeVisible();
    await expect(confirmDialog).toContainText("跨名扣款依据：王包工与恒泰劳务三方签字确认代扣");
    await confirmDialog.getByRole("button", { name: "已核实并确认全额抵扣" }).click();

    await expect.poll(() => recordedCommand).toMatchObject({
      amountCents: "100000",
      confirmationPassword: "DirectorSecret@2026",
      outboundLoanOffset: {
        counterpartyKey: "person:王包工",
        offsetAmountCents: "100000",
        offsetNote: "财务主管确认跨名抵扣王包工借款",
        crossPartyBasis: "王包工与恒泰劳务三方签字确认代扣",
        confirmationPassword: "DirectorSecret@2026"
      }
    });
    expect(recordedCommand).not.toHaveProperty("scopeKey");
    await expect(regSection).toContainText("全额抵扣实付已登记");
  });
});

// =============================================================================
// Suite 4: Fund Account Ledger — Outbound Loan Kinds, Tags, Filter & Links
// =============================================================================

test.describe("资金明细账对外出借新类型筛选与跳转", () => {
  test("资金账户明细账展示并筛选 outbound_loan_disbursement / outbound_loan_repayment 标签与跳转链接", async ({ page }) => {
    const cal = buildSafeCalendarTriplet();
    await installCommonShellMocks(page);

    const ledgerEntries = [
      {
        id: "reg:ol-disb-1",
        entrySource: "outbound_loan",
        registrationId: "reg-disb-1",
        executionId: null,
        scopeKey: "company:co-1",
        accountName: "甲公司基本户",
        accountKind: "company",
        kind: "outbound_loan_disbursement",
        businessKind: "outbound_loan_disbursement",
        businessKindLabel: "对外出借放款",
        status: "confirmed",
        statusLabel: "已生效",
        affectsBalance: true,
        includedInOpening: false,
        direction: "outflow",
        changeYuan: "-50000.0000",
        originalAmountYuan: "50000.0000",
        balanceAfterYuan: "450000.0000",
        occurredDate: cal.afterDate,
        recordedAt: `${cal.afterDate}T08:30:00.000Z`,
        sequenceOrder: 20,
        businessCode: "CJFK-2026-001",
        projectId: "proj-1",
        projectName: "一号安置房项目",
        summary: "对外出借放款 · 借款人：张三 · CJFK-2026-001",
        payerName: "甲公司基本户",
        payeeName: "张三",
        reason: "劳务周转临时借款",
        evidenceReference: "建行回单 2026-1001",
        reconciliationNote: null,
        actorName: "出纳小王",
        confirmedByName: "出纳小王",
        confirmedAt: `${cal.afterDate}T08:30:00.000Z`,
        reviewNote: null,
        closeReason: null,
        closedByName: null,
        detailPath: "/借款总台账/对外出借/ol-1",
        detailActionLabel: "查看对外出借",
        sourceChanges: [],
        coveredPaymentCount: 0,
        approvalEvidence: [],
        canConfirm: false,
        canWithdraw: false,
        pendingConfiguration: false
      },
      {
        id: "reg:ol-rep-1",
        entrySource: "outbound_loan_repayment",
        registrationId: "reg-rep-1",
        executionId: null,
        scopeKey: "company:co-1",
        accountName: "甲公司基本户",
        accountKind: "company",
        kind: "outbound_loan_repayment",
        businessKind: "outbound_loan_repayment",
        businessKindLabel: "对外出借收回本金",
        status: "confirmed",
        statusLabel: "已生效",
        affectsBalance: true,
        includedInOpening: false,
        direction: "inflow",
        changeYuan: "+20000.0000",
        originalAmountYuan: "20000.0000",
        balanceAfterYuan: "470000.0000",
        occurredDate: cal.today,
        recordedAt: `${cal.today}T09:15:00.000Z`,
        sequenceOrder: 21,
        businessCode: "CJHK-2026-001",
        projectId: "proj-1",
        projectName: "一号安置房项目",
        summary: "对外出借收回本金 · 借款人：张三 · 实际付款方：李四（第三方代还） · CJHK-2026-001",
        payerName: "李四（第三方代还）",
        payeeName: "甲公司基本户",
        reason: "分期归还出借本金",
        evidenceReference: "建行回单 2026-2002",
        reconciliationNote: null,
        actorName: "财务主管",
        confirmedByName: "财务主管",
        confirmedAt: `${cal.today}T09:15:00.000Z`,
        reviewNote: null,
        closeReason: null,
        closedByName: null,
        detailPath: "/借款总台账/收回本金/rep-1",
        detailActionLabel: "查看收回本金",
        sourceChanges: [],
        coveredPaymentCount: 0,
        approvalEvidence: [],
        canConfirm: false,
        canWithdraw: false,
        pendingConfiguration: false
      },
      {
        id: "reg:expense-1",
        entrySource: "registration",
        registrationId: "reg-exp-1",
        executionId: null,
        scopeKey: "company:co-1",
        accountName: "甲公司基本户",
        accountKind: "company",
        kind: "operational_payment",
        businessKind: "expense_reimbursement",
        businessKindLabel: "费用报销",
        status: "confirmed",
        statusLabel: "已生效",
        affectsBalance: true,
        includedInOpening: false,
        direction: "outflow",
        changeYuan: "-1200.0000",
        originalAmountYuan: "1200.0000",
        balanceAfterYuan: "468800.0000",
        occurredDate: cal.today,
        recordedAt: `${cal.today}T10:00:00.000Z`,
        sequenceOrder: 22,
        businessCode: "BX-2026-001",
        projectId: "proj-1",
        projectName: "一号安置房项目",
        summary: "办公耗材报销",
        payerName: "甲公司基本户",
        payeeName: "文具店",
        reason: "办公耗材报销",
        evidenceReference: "BX-2026-001",
        reconciliationNote: null,
        actorName: "出纳小王",
        confirmedByName: "出纳小王",
        confirmedAt: `${cal.today}T10:00:00.000Z`,
        reviewNote: null,
        closeReason: null,
        closedByName: null,
        detailPath: "/费用与报销/claim-99",
        detailActionLabel: "查看原单",
        sourceChanges: [],
        coveredPaymentCount: 0,
        approvalEvidence: [],
        canConfirm: false,
        canWithdraw: false,
        pendingConfiguration: false
      }
    ];

    await page.route((url) => url.pathname === "/api/fund-accounts", (route) =>
      route.fulfill({
        json: {
          accounts: [
            {
              scopeKey: "company:co-1",
              name: "甲公司基本户",
              kind: "company",
              active: true,
              companyEntityId: "co-1",
              balanceYuan: "468800.0000",
              currentRegistrationId: "reg-exp-1",
              asOfDate: cal.asOfDate,
              custodianLabel: "财务部",
              sources: [],
              projectBalances: [],
              history: [],
              ledgerEntries,
              canRegisterBalance: true,
              canRegisterOpening: false,
              canRequestCorrection: true,
              canReview: true
            }
          ],
          projects: [{ id: "proj-1", name: "一号安置房项目" }],
          notice: ""
        }
      })
    );

    // Stub auxiliary list requests made by FundAccountsPage
    for (const listPath of [
      "/api/offline-paid-backfills",
      "/api/fund-account-cash-returns",
      "/api/fund-account-advances",
      "/api/non-operating-incomes",
      "/api/principal-repayment-backfills",
      "/api/bank-fees"
    ]) {
      await page.route((url) => url.pathname === listPath, (route) =>
        route.fulfill({ json: { items: [], canCreate: false, readOnly: true } })
      );
    }

    await seedAuthenticatedUser(page, {
      id: "e2e-director",
      name: "财务主管",
      roleKeys: ["finance_director"],
      globalRoleKeys: ["finance_director"]
    });

    await page.goto("/资金账户?tab=history");

    const ledgerSection = page.locator("section[aria-label='登记流水与核对记录']");
    await expect(ledgerSection).toBeVisible();

    // 初始展示全部 3 条流水（含对外出借放款、对外出借收回本金与第三方代还标签）
    await expect(ledgerSection).toContainText("CJFK-2026-001");
    await expect(ledgerSection).toContainText("对外出借放款");
    await expect(ledgerSection).toContainText("-¥50,000.00");
    await expect(ledgerSection).toContainText("CJHK-2026-001");
    await expect(ledgerSection).toContainText("对外出借收回本金");
    await expect(ledgerSection).toContainText("第三方代还");
    await expect(ledgerSection).toContainText("+¥20,000.00");
    await expect(ledgerSection).toContainText("BX-2026-001");

    // 校验跳转链接目标路径
    const disbLink = ledgerSection.getByRole("link", { name: "查看对外出借" });
    await expect(disbLink).toHaveAttribute(
      "href",
      /\/(%E5%80%9F%E6%AC%BE%E6%80%BB%E5%8F%B0%E8%B4%A6|借款总台账)\/(%E5%AF%B9%E5%A4%96%E5%87%BA%E5%80%9F|对外出借)\/ol-1/u
    );
    const repayLink = ledgerSection.getByRole("link", { name: "查看收回本金" });
    await expect(repayLink).toHaveAttribute(
      "href",
      /\/(%E5%80%9F%E6%AC%BE%E6%80%BB%E5%8F%B0%E8%B4%A6|借款总台账)\/(%E6%94%B6%E5%9B%9E%E6%9C%AC%E9%87%91|收回本金)\/rep-1/u
    );

    const kindSelect = ledgerSection.locator(".fund-ledger__filter-kind");

    // 筛选：对外出借放款（含冲销） -> 仅留 CJFK-2026-001
    await selectTDesignOption(page, kindSelect, "对外出借放款（含冲销）");
    await expect(ledgerSection).toContainText("CJFK-2026-001");
    await expect(ledgerSection).not.toContainText("CJHK-2026-001");
    await expect(ledgerSection).not.toContainText("BX-2026-001");

    // 筛选：对外出借收回本金（含冲销） -> 仅留 CJHK-2026-001
    await selectTDesignOption(page, kindSelect, "对外出借收回本金（含冲销）");
    await expect(ledgerSection).toContainText("CJHK-2026-001");
    await expect(ledgerSection).toContainText("第三方代还");
    await expect(ledgerSection).not.toContainText("CJFK-2026-001");
    await expect(ledgerSection).not.toContainText("BX-2026-001");
  });
});
