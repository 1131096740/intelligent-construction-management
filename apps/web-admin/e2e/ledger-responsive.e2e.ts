import path from "node:path";
import type { ContractRelationshipLedger } from "@jiangkong/shared-domain";
import { expect, test, type Page } from "@playwright/test";
import {
  expectBusinessContentWithinViewport,
  expectHorizontalScrollOwnerIfNeeded,
  expectNoDocumentHorizontalOverflow,
  expectNoNestedHorizontalScrollers
} from "./helpers/responsive-assertions";
import { responsiveViewports } from "./helpers/responsive-viewports";

test.setTimeout(90_000);

const workItem = {
  id: "approval-responsive",
  type: "approval",
  title: "科技园项目付款审批",
  projectName: "科技园项目",
  businessCode: "FK-2026-018",
  amountText: "¥120,000.00",
  currentNode: "财务主管审批",
  stayedText: "停留 2 天",
  nextAction: "前往审批",
  targetPath: "/付款管理/payment-responsive",
  tone: "warning"
};

async function mockSession(page: Page) {
  await page.route("**/api/auth/login", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      user: {
        id: "super-admin-responsive",
        name: "系统管理员",
        phone: "13900000000",
        mustChangePassword: false,
        roleKeys: ["super_admin"],
        globalRoleKeys: ["super_admin"]
      },
      tokens: { accessToken: "access-token", refreshToken: "refresh-token", expiresIn: 900 }
    })
  }));
  await page.route((url) => url.pathname === "/api/me/work-items", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      generatedAt: "2026-07-14T08:00:00.000Z",
      visibleProjectCount: 1,
      queues: { pending: [], blocked: [], started: [] },
      approvalCenter: {
        pendingApproval: [workItem],
        startedByMe: [workItem],
        handledByMe: [],
        delegatedToMe: [],
        overdueReminder: []
      }
    })
  }));
  await page.route("**/api/archives", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      rows: [{
        id: "archive-responsive",
        documentNo: "GD-2026-018",
        fileId: "file-responsive",
        documentType: "合同归档件",
        businessRef: "HT-2026-018",
        project: "科技园项目",
        fileSource: "签署扫描件.pdf",
        fileSizeBytes: 1024,
        canDownload: true,
        disabledReason: null,
        archiveStatus: "已确认",
        statusTone: "success",
        uploadDepartment: "合同部",
        confirmedBy: "合同主管",
        lastAction: "2026-07-14 16:00"
      }],
      summary: { total: 1, contractArchives: 1, settlementArchives: 0, paymentFiles: 0, pending: 0 }
    })
  }));
  await page.route("**/api/audit-logs", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      rows: [{
        id: "audit-responsive",
        occurredAt: "2026-07-14 16:00",
        actor: "合同主管",
        action: "归档确认",
        actionTone: "success",
        businessType: "合同",
        businessTarget: "HT-2026-018",
        ipAddress: "10.0.0.18",
        resultRisk: "成功",
        riskTone: "success",
        trace: "TRACE-RESPONSIVE"
      }],
      summary: { total: 1, login: 0, approval: 0, file: 1, security: 0 }
    })
  }));
  await page.route("**/api/audit-logs/file-downloads", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      rows: [{
        id: "download-responsive",
        occurredAt: "2026-07-14 16:10",
        actor: "合同主管",
        action: "文件下载",
        actionKey: "file.download",
        fileId: "file-responsive",
        fileName: "签署扫描件.pdf",
        businessType: "合同",
        businessTarget: "HT-2026-018",
        downloadReason: "归档复核",
        ipAddress: "10.0.0.18",
        traceId: "TRACE-DOWNLOAD",
        sensitive: "下载地址已脱敏"
      }],
      summary: { total: 1, ticket: 0, downloaded: 1, missingReason: 0 }
    })
  }));
  await page.route("**/api/approval-delegations", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify([{
      id: "delegation-responsive",
      fromUserId: "super-admin-responsive",
      fromUserName: "系统管理员",
      toUserId: "finance-responsive",
      toUserName: "财务主管",
      startsAt: "2026-07-14T00:00:00.000Z",
      endsAt: "2026-07-21T00:00:00.000Z",
      enabled: true
    }])
  }));
  await page.route("**/api/approval-delegations/user-options", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify([{ id: "finance-responsive", name: "财务主管" }])
  }));
  await page.route("**/api/contract-relationship-ledger?*", (route) => {
    const section = new URL(route.request().url()).searchParams.get("section");
    expect(["contracts", "settlements", "payments"]).toContain(section);
    expect(route.request().method()).toBe("GET");
    // The current search index combines the original ledgers below with this
    // additional relationship ledger. This fixture has no supplemental records.
    const ledger = {
      readAt: "2026-10-23T00:00:00.000Z",
      rows: [],
      totals: [],
      notice: "当前验收项目无补充分类记录"
    } satisfies ContractRelationshipLedger;
    return route.fulfill({ contentType: "application/json", body: JSON.stringify(ledger) });
  });
  await page.route("**/api/projects", (route) => route.fulfill({
    json: [{ id: "project-responsive", name: "科技园项目" }]
  }));
  await page.route("**/api/approval-delegations/duty-options", (route) => route.fulfill({ json: [] }));
  await page.route("**/api/contracts", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ rows: [{
      id: "contract-responsive",
      contractNo: "HT-2026-018",
      name: "科技园材料采购合同",
      project: "科技园项目",
      counterparty: "城建物资公司",
      amount: "¥1,200,000.00",
      version: "V1",
      currentNode: "履约中",
      nodeTone: "success",
      ownerDepartment: "合同部",
      pendingOwner: "合同主管",
      stalledFor: "1 天",
      returnReason: "—",
      nextAction: "查看详情",
      updatedAt: "2026-07-14 16:00"
    }], summary: { total: 1, inApproval: 0, pendingSeal: 0, pendingArchive: 0, effective: 1 } })
  }));
  await page.route("**/api/settlements", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ rows: [], summary: { total: 0, inApproval: 0, pendingArchive: 0, effective: 0, payable: 0 } })
  }));
  await page.route("**/api/payments", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({ rows: [], summary: { total: 0, pendingApproval: 0, orSign: 0, pendingPayment: 0, paid: 0 } })
  }));
}

async function login(page: Page) {
  await page.goto("/login");
  await page.getByPlaceholder("请输入手机号").fill("13900000000");
  await page.getByPlaceholder("请输入密码").fill("E2e@2026");
  await page.getByRole("button", { name: "登录" }).click();
  await expect(page).not.toHaveURL(/\/login(?:\?|$)/);
}

test("五类业务台账在手机、平板和电脑中只由数据区横向滚动", async ({ page }, testInfo) => {
  await mockSession(page);
  await login(page);
  const screenshotDir = process.env.UI_RESPONSIVE_SCREENSHOT_DIR ?? testInfo.outputDir;
  const ledgers = [
    { path: "/审批中心", heading: "审批中心", slug: "approval-center", cards: ".approval-list" },
    { path: "/资料库", heading: "资料库", slug: "archives", cards: ".record-cards" },
    { path: "/审计日志", heading: "审计日志", slug: "audit", cards: ".audit-cards" },
    { path: "/委托台账", heading: "审批委托台账", slug: "delegations", cards: ".delegation-records" },
    { path: "/全局搜索", heading: "全局搜索", slug: "global-search", cards: ".search-result-cards" }
  ] as const;

  for (const viewport of responsiveViewports) {
    await page.setViewportSize(viewport);
    for (const ledger of ledgers) {
      await page.goto(ledger.path);
      await expect(page.getByRole("heading", { name: ledger.heading, exact: true })).toBeVisible();
      await expectNoDocumentHorizontalOverflow(page);
      await expectNoNestedHorizontalScrollers(page);
      await expectBusinessContentWithinViewport(page);
      const table = page.locator(".jg-table-region:visible .t-table__content:visible").first();
      if (await table.count()) {
        await expectHorizontalScrollOwnerIfNeeded(table);
      } else {
        await expect(page.locator(ledger.cards).first()).toBeVisible();
      }
      await page.screenshot({
        path: path.join(screenshotDir, `${ledger.slug}-${viewport.width}x${viewport.height}.png`),
        fullPage: true
      });
    }
  }
});

test("合同与结算正式台账在各视口独立查询", async ({ page }) => {
  await mockSession(page);
  await page.route("**/api/auth/login", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      user: {
        id: "finance-director-responsive",
        name: "财务主管",
        phone: "13900000000",
        mustChangePassword: false,
        roleKeys: ["finance_director"],
        globalRoleKeys: ["finance_director"]
      },
      tokens: { accessToken: "access-token", refreshToken: "refresh-token", expiresIn: 900 }
    })
  }));
  const ledgerQueries: URLSearchParams[] = [];
  await page.route((url) => url.pathname === "/api/contract-relationship-ledger", (route) => {
    const searchParams = new URL(route.request().url()).searchParams;
    ledgerQueries.push(searchParams);
    if (searchParams.get("section") === "settlements") {
      return route.fulfill({
        json: {
          readAt: "2026-12-30T00:00:00.000Z",
          companies: [],
          rows: [{
            id: "settlement-responsive",
            projectId: "project-responsive",
            projectName: "科技园项目",
            section: "settlements",
            relationship: "inside",
            relationshipLabel: "表内下游",
            sourceMode: "signed_settlement",
            reference: "JS-2026-018",
            name: "科技园材料结算",
            signingParty: "建筑施工企业",
            counterparty: "陈明材料供应商",
            companyEntityId: null,
            actualPayer: null,
            initiatorName: "合同员",
            amountCents: null,
            amountYuan: "1200.0050",
            amountLabel: "确认结算",
            occurredAt: "2026-12-18",
            createdAt: "2026-12-18T08:00:00.000Z",
            statusLabel: "已复核",
            accountingEffect: "确认表内下游结算",
            detailPath: ""
          }],
          totals: [{
            relationship: "inside",
            label: "表内下游",
            knownAmountCents: "120001",
            knownAmountYuan: "1200.0050",
            unknownAmountCount: 0,
            count: 1
          }]
        }
      });
    }
    return route.fulfill({
      json: {
        readAt: "2026-12-30T00:00:00.000Z",
        companies: [],
        rows: [],
        totals: []
      }
    });
  });
  await page.route((url) => url.pathname === "/api/contracts/ledger-cross-counts", (route) =>
    route.fulfill({
      json: {
        effectiveTotal: 0,
        effectiveByCategory: { inside: 0, outside: 0, upward: 0, owner: 0 },
        unclassifiedCount: 0,
        inProgressTotal: 1,
        inProgressByCategory: { inside: 1, outside: 0, upward: 0, owner: 0 }
      }
    })
  );
  await page.route((url) => url.pathname === "/api/settlements/ledger-cross-counts", (route) =>
    route.fulfill({
      json: {
        effectiveTotal: 1,
        effectiveByCategory: { inside: 1, outside: 0, upward: 0, owner: 0 },
        unclassifiedCount: 0,
        inProgressTotal: 0,
        inProgressByStage: { pending_review: 0, pending_confirm: 0, legacy_in_progress: 0 }
      }
    })
  );
  await page.route((url) => url.pathname === "/api/company-entities", (route) =>
    route.fulfill({ json: [] })
  );
  const legacySettlements: string[] = [];
  await page.route((url) => url.pathname === "/api/settlements/lifecycle-ledger", (route) => {
    legacySettlements.push(route.request().method());
    return route.fulfill({ status: 501, json: { message: "正式台账不能读取工作台草稿" } });
  });

  await login(page);
  for (const viewport of responsiveViewports) {
    await page.setViewportSize(viewport);
    await page.goto("/合同台账?view=my_drafts");
    await expect(page.getByRole("heading", { name: "合同台账" }).first()).toBeVisible();
    await expect(page.getByText("当前筛选条件下暂无已入账合同")).toBeVisible();
    await expect(page.getByRole("button", { name: "新建合同" })).toHaveCount(0);
    await expect(page.getByRole("tab", { name: /我的草稿/ })).toHaveCount(0);
    await expectNoDocumentHorizontalOverflow(page);

    await page.goto("/结算台账");
    await expect(page.getByRole("heading", { name: "结算台账", exact: true })).toBeVisible();
    const formalRow = page.getByRole("row").filter({ hasText: "JS-2026-018" });
    await expect(formalRow.getByText("JS-2026-018", { exact: true })).toBeVisible();
    if (viewport.width <= 720) {
      await expect(formalRow).toContainText("1,200.0050");
    } else {
      await expect(formalRow.getByText("¥1200.0050", { exact: true })).toBeVisible();
    }
    await expect(page.getByRole("button", { name: "已签结算登记" })).toHaveCount(0);
    await expect(formalRow.getByRole("link", { name: "查看原单" })).toHaveCount(0);
    await expectNoDocumentHorizontalOverflow(page);
    await expectNoNestedHorizontalScrollers(page);
    if (viewport.width > 720) {
      await expectHorizontalScrollOwnerIfNeeded(page.locator(".jg-table-region .t-table__content"));
    }
  }
  const contractQueries = ledgerQueries.filter((query) => query.get("section") === "contracts");
  const settlementQueries = ledgerQueries.filter((query) => query.get("section") === "settlements");
  expect(contractQueries.length).toBeGreaterThanOrEqual(responsiveViewports.length);
  expect(settlementQueries.length).toBeGreaterThanOrEqual(responsiveViewports.length);
  expect(legacySettlements).toEqual([]);

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/合同台账");
  await page.getByPlaceholder("搜索合同编号、名称、项目或甲乙方").fill("幕墙");
  const matchingList = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/api/contract-relationship-ledger" && url.searchParams.get("keyword") === "幕墙";
  });
  await page.getByRole("button", { name: "查询" }).click();
  expect((await matchingList).status()).toBe(200);
  expect(ledgerQueries.at(-1)?.get("section")).toBe("contracts");
  expect(ledgerQueries.at(-1)?.get("keyword")).toBe("幕墙");
});
