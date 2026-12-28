import { expect, test } from "@playwright/test";
import {
  expectNoDocumentHorizontalOverflow,
  expectNoNestedHorizontalScrollers
} from "./helpers/responsive-assertions";
import { signedSettlementFixture, signedSettlementUrl, syntheticPdf } from "./helpers/signed-settlement-fixture";

const viewports = [
  { width: 1440, height: 900 },
  { width: 1024, height: 768 },
  { width: 820, height: 1024 }
] as const;

test("同单多份已签原件在小屏保持可见并跟随提交", async ({ page }, testInfo) => {
  const calls = await signedSettlementFixture(page);
  const contractOverview = page.waitForRequest(request =>
    new URL(request.url()).pathname.endsWith("/signed-contract-settlements/contract-overview")
  );
  await page.goto(`${signedSettlementUrl}&contractId=contract-1`);
  expect(new URL((await contractOverview).url()).searchParams.get("contractId")).toBe("contract-1");
  await expect(page.getByText("签约双方：建设公司、钢材供应商")).toBeVisible();
  await page.getByLabel("选择已签 PDF 或照片").setInputFiles([syntheticPdf("signed-front.pdf"), syntheticPdf("signed-back.pdf")]);
  for (const viewport of [...viewports, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await expectNoDocumentHorizontalOverflow(page);
    await expectNoNestedHorizontalScrollers(page);
    await expect(page.getByText("signed-front.pdf", { exact: true })).toBeVisible();
    await expect(page.getByText("signed-back.pdf", { exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`signed-settlement-${viewport.width}.png`), fullPage: true });
  }
  await page.getByRole("button", { name: "存草稿" }).click();
  await expect(page.getByText("草稿已保存")).toBeVisible();
  expect(calls.save[0]?.body.fileIds).toEqual(["uploaded-1", "uploaded-2"]);
  expect(calls.legacy).toEqual([]);
});

test("主管以当前已签版本复核，原件保持可读", async ({ page }) => {
  const calls = await signedSettlementFixture(page, "pending_review");
  await page.goto(`${signedSettlementUrl}&settlementId=signed-1`);
  await expect(page.getByText("已签原件.pdf")).toBeVisible();
  await expect(page.getByRole("button", { name: "下载", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "存草稿" })).toHaveCount(0);
  await page.getByRole("button", { name: "通过并入账" }).click();
  await expect(page.getByText("已确认入账")).toBeVisible();
  expect(calls.reviews).toEqual([{ revision: 3, decision: "confirm", reason: "" }]);

  await page.route(url => url.pathname === "/api/settlements/signed-ledger", route => route.fulfill({
    json: {
      rows: calls.reviews.length ? [{
        id: "signed-1", settlementId: "signed-1", projectId: "project-1",
        settlementNo: "JS-01", amount: "¥40.0000", statusLabel: "已复核"
      }] : [],
      meta: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
      columns: [
        { key: "settlementNo", header: "结算编号", required: true },
        { key: "amountYuan", header: "结算金额（元）", required: true },
        { key: "statusLabel", header: "复核状态", required: false }
      ]
    }
  }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/结算台账");
  const confirmed = page.getByRole("row").filter({ hasText: "JS-01" });
  await expect(confirmed.getByText("¥40.0000", { exact: true })).toBeVisible();
  await expect(confirmed.getByText("已复核", { exact: true })).toBeVisible();
  await confirmed.getByRole("link", { name: "查看原单" }).click();
  await expect(page.getByText("已签原件.pdf")).toBeVisible();
  await expect(page.getByPlaceholder("最多四位小数，可填负数")).toHaveValue("40.0000");
  expect(calls.save).toEqual([]);
  expect(calls.legacy).toEqual([]);
});
