import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import type { ContractRelationshipLedger, ContractRelationshipLedgerRow } from "@jiangkong/shared-domain";
import { signedSettlementFixture } from "./helpers/signed-settlement-fixture";

const keyword = "高精度幕墙";
const sort = "occurredAt:asc";
const filename = "全口径结算台账.xlsx";
const workbookResponse = Buffer.from("synthetic full-settlement export");

function confirmedRow(id: string, reference: string, amountYuan: string, occurredAt: string): ContractRelationshipLedgerRow {
  return {
    id,
    projectId: "project-1",
    projectName: "一号项目",
    section: "settlements",
    relationship: "inside",
    relationshipLabel: "表内（我方签约）",
    sourceMode: "signed_settlement",
    reference,
    name: "高精度幕墙分包合同",
    signingParty: "四川建工智管建筑工程有限公司",
    counterparty: "高精度结算测试单位",
    companyEntityId: "co-1",
    actualPayer: null,
    amountYuan,
    amountCents: null,
    amountLabel: "确认结算",
    occurredAt,
    statusLabel: "已复核入账",
    accountingEffect: "确认下游结算，付款不再次确认结算",
    detailPath: `/结算工作台/已签登记?projectId=project-1&settlementId=${encodeURIComponent(id)}`
  };
}

const rows = [
  confirmedRow("s-1", "JS-421-PRECISION", "1234567890123456.7890", "2026-11-20T01:30:00.000Z"),
  confirmedRow("s-2", "JS-421-PRECISION-OFFSET", "-25.5001", "2026-11-20T02:30:00.000Z")
];

for (const [label, viewport] of [
  ["电脑", { width: 1440, height: 900 }],
  ["平板", { width: 820, height: 1024 }],
  ["手机", { width: 390, height: 844 }]
] as const) {
  test(`${label}全口径结算台账显示负数四位金额并按查询条件导出`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await page.route(url => url.pathname === "/api/me/notifications", route => route.fulfill({
      json: { unreadCount: 0, items: [] }
    }));
    await signedSettlementFixture(page, "confirmed");
    const pageErrors: string[] = [];
    page.on("pageerror", error => pageErrors.push(error.message));
    await page.route(url => url.pathname === "/api/settlements/ledger-cross-counts", route => route.fulfill({
      json: {
        effectiveTotal: rows.length,
        effectiveByCategory: { inside: rows.length, outside: 0, upward: 0, owner: 0 },
        unclassifiedCount: 0,
        inProgressTotal: 0,
        inProgressByStage: { pending_review: 0, pending_confirm: 0, legacy_in_progress: 0 }
      }
    }));
    await page.route(url => url.pathname === "/api/company-entities", route => route.fulfill({
      json: [{ id: "co-1", name: "四川建工智管建筑工程有限公司" }]
    }));
    await page.route(url => url.pathname === "/api/contract-relationship-ledger", route => {
      const query = new URL(route.request().url()).searchParams;
      const filtered = query.get("section") === "settlements" && query.get("keyword") === keyword && query.get("sort") === sort;
      const ledger: ContractRelationshipLedger = {
        readAt: "2026-11-20T03:00:00.000Z",
        asOf: "2026-11-20",
        notice: "按完整授权范围分项汇总已确认事实。",
        rows: filtered ? rows : [],
        totals: filtered
          ? [{
              relationship: "inside",
              label: "表内（我方签约）",
              knownAmountCents: "0",
              knownAmountYuan: "1234567890123431.2889",
              unknownAmountCount: 0,
              count: rows.length
            }]
          : []
      };
      return route.fulfill({ json: ledger });
    });
    await page.route(url => url.pathname === "/api/contract-relationship-ledger/export", route => route.fulfill({
      contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      headers: { "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}` },
      body: workbookResponse
    }));

    await page.goto("/结算台账");
    await expect(page.getByRole("heading", { name: "结算台账", exact: true })).toBeVisible();
    const search = page.getByPlaceholder("搜索结算编号、合同、项目或甲乙方");
    await search.fill(keyword);
    if (label === "手机") {
      await page.getByTestId("jg-filter-bar-mobile-trigger").click();
      await page.locator(".jg-filter-bar__drawer-body label").filter({ hasText: "排序" }).locator(".t-select").click();
    } else {
      await page.getByRole("button", { name: /更多筛选/u }).click();
      await page.locator("label").filter({ hasText: "排序" }).locator(".t-select").click();
    }
    const listRequest = page.waitForRequest(request => {
      const url = new URL(request.url());
      return url.pathname === "/api/contract-relationship-ledger" && url.searchParams.has("keyword");
    });
    await page.getByText("确认日期从早到晚", { exact: true }).click();
    const listQuery = new URL((await listRequest).url()).searchParams;
    expect(Object.fromEntries(listQuery)).toEqual({ section: "settlements", keyword, sort });
    if (label === "手机") {
      await page.getByTestId("jg-filter-bar-mobile-confirm").click();
    }

    const offsetRow = page.getByRole("row").filter({ hasText: "JS-421-PRECISION-OFFSET" });
    await expect(offsetRow.getByText("已复核入账", { exact: true })).toBeVisible();
    const amount = label === "手机"
      ? offsetRow.getByText(/−¥25\.50.*−¥25\.5001/u)
      : offsetRow.getByText("-¥25.5001", { exact: true });
    await expect(amount).toBeVisible();
    if (label === "手机") {
      await offsetRow.scrollIntoViewIfNeeded();
      await expect(amount).toBeInViewport({ ratio: 1 });
      await expect(offsetRow.getByText("JS-421-PRECISION-OFFSET")).toBeInViewport({ ratio: 1 });
      await expect(offsetRow.getByText("已复核入账", { exact: true })).toBeInViewport({ ratio: 1 });
      const precisionAmount = page
        .getByRole("row")
        .filter({ hasText: /JS-421-PRECISION(?!-OFFSET)/u })
        .getByText(/¥1,234,567,890,123,456\.79.*1,234,567,890,123,456\.7890/u);
      await precisionAmount.scrollIntoViewIfNeeded();
      await expect(precisionAmount).toBeInViewport({ ratio: 1 });
    }
    await page.screenshot({ path: testInfo.outputPath(`full-settlement-ledger-${viewport.width}.png`), fullPage: true });

    // An unsubmitted edit must not replace the filter whose rows are on screen.
    await search.fill("未提交的筛选");
    const [exportRequest, download] = await Promise.all([
      page.waitForRequest(request => new URL(request.url()).pathname === "/api/contract-relationship-ledger/export"),
      page.waitForEvent("download"),
      page.getByRole("button", { name: "导出当前筛选", exact: true }).click()
    ]);
    const exportQuery = new URL(exportRequest.url()).searchParams;
    expect(Object.fromEntries(exportQuery)).toEqual(Object.fromEntries(listQuery));
    expect(download.suggestedFilename()).toBe(filename);
    expect(await download.failure()).toBeNull();
    const savedPath = testInfo.outputPath(filename);
    await download.saveAs(savedPath);
    expect(await readFile(savedPath)).toEqual(workbookResponse);
    expect(pageErrors).toEqual([]);
  });
}
