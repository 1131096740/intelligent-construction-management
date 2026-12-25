import { expect, test, type Page } from "@playwright/test";
import {
  expectNoDocumentHorizontalOverflow,
  expectNoNestedHorizontalScrollers
} from "./helpers/responsive-assertions";

test("统一资金办理工作台只读取服务端聚合并按视图和来源筛选", async ({ page }) => {
  const requests: string[] = [];
  await mockFundsSession(page, requests);
  await login(page);

  await page.goto("/统一资金办理工作台");
  await expect(page.getByRole("heading", { name: "统一资金办理工作台" })).toBeVisible();
  await expect(page.getByText("BX-20260723-001", { exact: true })).toBeVisible();
  await expect(page.getByRole("cell", { name: "费用报销补付", exact: true }).first()).toBeVisible();
  await expect(page.getByText("实际付款仍在各来源的受控流程中办理", { exact: false })).toBeVisible();
  await expectNoDocumentHorizontalOverflow(page);
  await expectNoNestedHorizontalScrollers(page);

  await page.setViewportSize({ width: 390, height: 844 });
  await expectNoDocumentHorizontalOverflow(page);
  await expectNoNestedHorizontalScrollers(page);
  await page.setViewportSize({ width: 1280, height: 720 });

  await page.getByRole("textbox", { name: "视图" }).click();
  await page.getByRole("listitem", { name: "已批待付", exact: true }).click();
  await page.getByRole("textbox", { name: "来源" }).click();
  await page.getByRole("listitem", { name: "费用报销补付", exact: true }).click();
  await expect.poll(() => requests).toContain("/api/funds-workbench?view=pending_funds&source=expense_reimbursement");
  await page.getByRole("textbox", { name: "视图" }).click();
  await page.getByRole("listitem", { name: "部分支付", exact: true }).click();
  await expect.poll(() => requests).toContain("/api/funds-workbench?view=partial_payment&source=expense_reimbursement");
  await page.getByRole("textbox", { name: "视图" }).click();
  await page.getByRole("listitem", { name: "待退款处理", exact: true }).click();
  await expect.poll(() => requests).toContain("/api/funds-workbench?view=pending_refund&source=expense_reimbursement");
  await page.getByRole("textbox", { name: "视图" }).click();
  await page.getByRole("listitem", { name: "待我办理", exact: true }).click();
  await expect.poll(() => requests).toContain("/api/funds-workbench?view=pending_action&source=expense_reimbursement");
  await page.getByRole("textbox", { name: "视图" }).click();
  await page.getByRole("listitem", { name: "待补凭证", exact: true }).click();
  await expect.poll(() => requests).toContain("/api/funds-workbench?view=pending_evidence&source=expense_reimbursement");
});

test("手机资金办理在原入口显示金额、状态与来源单据", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockFundsSession(page, []);
  await login(page);
  await page.goto("/统一资金办理工作台");

  await expect(page.getByRole("heading", { name: "统一资金办理工作台" })).toBeVisible();
  const reimbursement = page.getByRole("article").filter({ hasText: "BX-20260723-001" });
  await expect(reimbursement.getByText("现场交通")).toBeVisible();
  await expect(reimbursement.getByText("已批待付")).toBeVisible();
  await expect(reimbursement.getByText("¥0.00", { exact: true })).toBeVisible();

  const payment = page.getByRole("article").filter({ hasText: "FK-20260723-001" });
  await expect(payment.getByText("待核对", { exact: true })).toBeVisible();
  await expectNoDocumentHorizontalOverflow(page);
  await payment.getByRole("button", { name: "查看原单" }).click();
  await expect(page).toHaveURL(/payment-1$/);
});

async function mockFundsSession(page: Page, requests: string[]) {
  await page.route("**/api/auth/login", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      user: {
        id: "funds-canary",
        name: "资金金丝雀",
        phone: "13900000003",
        mustChangePassword: false,
        roleKeys: ["finance_staff"],
        globalRoleKeys: ["finance_staff"]
      },
      tokens: { accessToken: "access-token", refreshToken: "refresh-token", expiresIn: 900 }
    })
  }));
  await page.route((url) => url.pathname === "/api/me/work-items", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      generatedAt: "2026-07-23T00:00:00.000Z",
      visibleProjectCount: 1,
      queues: { pending: [], blocked: [], started: [] },
      approvalCenter: { pendingApproval: [], startedByMe: [], handledByMe: [], delegatedToMe: [], overdueReminder: [] }
    })
  }));
  await page.route("**/api/projects", (route) => route.fulfill({
    json: [{ id: "project-1", code: "JG-001", name: "科技园" }]
  }));
  await page.route("**/api/contract-relationship-ledger?*", (route) =>
    route.fulfill({ json: { readAt: "2026-07-23T00:00:00.000Z", rows: [], totals: [], notice: "" } }));
  await page.route("**/api/operating-projections/as-of?*", (route) =>
    route.fulfill({ json: {
      asOf: { businessDate: "2026-07-23", readAt: "2026-07-23T00:00:00.000Z" },
      integrity: { statusLabel: "金额完整", moneyComplete: true, notices: [] },
      operating: { receivableCents: "0", payableCents: "0" }
    } }));
  await page.route((url) => url.pathname === "/api/funds-workbench", (route) => {
    const url = new URL(route.request().url());
    requests.push(`${url.pathname}${url.search}`);
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({
      view: url.searchParams.get("view") ?? "all",
      source: url.searchParams.get("source") ?? "all",
      viewCounts: { all: 2, pending_action: 0, in_progress: 0, pending_funds: 2, partial_payment: 0, pending_refund: 0, pending_evidence: 0, completed: 0 },
      sourceCounts: { contract_payment: 1, spot_procurement_payment: 0, expense_reimbursement: 1, loan_disbursement: 0 },
      items: [
        {
          id: "expense-1", code: "BX-20260723-001", source: "expense_reimbursement",
          project: null, sourceDocument: "费用报销补付", reason: "现场交通", payeeName: "张三", payerName: "建工智管有限公司",
          requestedAmountCents: "100000", paidAmountCents: "0", remainingAmountCents: "100000",
          status: "approved_pending_payment", statusLabel: "已批待付", pendingRefund: false, pendingEvidence: false, pendingMyAction: false, updatedAt: "2026-07-23T10:00:00.000Z"
        },
        {
          id: "payment-1", code: "FK-20260723-001", source: "contract_payment",
          project: { id: "project-1", code: "JG-001", name: "科技园" }, sourceDocument: "合同结算付款", reason: "合同付款申请", payeeName: null, payerName: null,
          requestedAmountCents: "200000", paidAmountCents: null, remainingAmountCents: "200000",
          status: "approved_pending_payment", statusLabel: "已批待付", pendingRefund: false, pendingEvidence: false, pendingMyAction: false, updatedAt: "2026-07-23T09:00:00.000Z"
        }
      ]
    }) });
  });
}

async function login(page: Page) {
  await page.goto("/login");
  await page.getByPlaceholder("请输入手机号").fill("13900000003");
  await page.getByPlaceholder("请输入密码").fill("E2e@2026");
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page).toHaveURL(new URL("/首页", page.url()).href);
  await expect(page.getByRole("heading", { name: "工作台" })).toBeVisible();
}
