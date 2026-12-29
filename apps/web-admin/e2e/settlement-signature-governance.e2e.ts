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
  await page.locator('input[type="file"]').first().setInputFiles([syntheticPdf("signed-front.pdf"), syntheticPdf("signed-back.pdf")]);
  for (const viewport of [...viewports, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await expectNoDocumentHorizontalOverflow(page);
    await expectNoNestedHorizontalScrollers(page);
    await expect(page.getByText("signed-front.pdf", { exact: true })).toBeVisible();
    await expect(page.getByText("signed-back.pdf", { exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`signed-settlement-${viewport.width}.png`), fullPage: true });
  }
  await page.getByRole("button", { name: "保存草稿" }).click();
  await expect(page.getByText("草稿已保存")).toBeVisible();
  expect(calls.save[0]?.body.fileIds).toEqual(["uploaded-1", "uploaded-2"]);
  expect(calls.legacy).toEqual([]);
});

test("主管以当前已签版本复核，原件保持可读", async ({ page }) => {
  const calls = await signedSettlementFixture(page, "pending_review");
  await page.goto(`${signedSettlementUrl}&settlementId=signed-1`);
  await expect(page.getByText("已签原件.pdf")).toBeVisible();
  await expect(page.getByRole("button", { name: "下载原件", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "保存草稿" })).toHaveCount(0);
  await page.getByRole("button", { name: "通过并入账" }).click();
  await page.getByPlaceholder("用于确认当前操作者身份").fill("Local@2026");
  await page.getByRole("button", { name: "确认通过并入账" }).click();
  await expect(page.getByText("已确认入账")).toBeVisible();
  expect(calls.reviews[0]).toMatchObject({ revision: 3, decision: "confirm", reason: "" });

  await page.route((url) => url.pathname === "/api/contract-relationship-ledger", (route) =>
    route.fulfill({
      json: {
        readAt: "2026-12-30T00:00:00.000Z",
        companies: [],
        rows: calls.reviews.length
          ? [{
              id: "signed-1",
              projectId: "project-1",
              projectName: "一号项目",
              section: "settlements",
              relationship: "inside",
              relationshipLabel: "表内下游",
              sourceMode: "signed_settlement",
              reference: "JS-01",
              name: "钢材采购合同",
              signingParty: "建设公司",
              counterparty: "钢材供应商",
              companyEntityId: null,
              actualPayer: null,
              initiatorName: "合同经办",
              amountCents: null,
              amountYuan: "40.0000",
              amountLabel: "确认结算",
              occurredAt: "2026-12-30",
              createdAt: "2026-12-30T08:00:00.000Z",
              statusLabel: "已复核",
              accountingEffect: "确认表内下游结算",
              detailPath: "/结算工作台/已签登记?projectId=project-1&settlementId=signed-1"
            }]
          : [],
        totals: calls.reviews.length
          ? [{
              relationship: "inside",
              label: "表内下游",
              knownAmountCents: "4000",
              knownAmountYuan: "40.0000",
              unknownAmountCount: 0,
              count: 1
            }]
          : []
      }
    })
  );
  await page.route((url) => url.pathname === "/api/settlements/ledger-cross-counts", (route) =>
    route.fulfill({
      json: {
        effectiveTotal: calls.reviews.length ? 1 : 0,
        effectiveByCategory: { inside: calls.reviews.length ? 1 : 0, outside: 0, upward: 0, owner: 0 },
        unclassifiedCount: 0,
        inProgressTotal: 0,
        inProgressByStage: { pending_review: 0, pending_confirm: 0, legacy_in_progress: 0 }
      }
    })
  );
  await page.route((url) => url.pathname === "/api/company-entities", (route) =>
    route.fulfill({ json: [] })
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/结算台账");
  const confirmed = page.getByRole("row").filter({ hasText: "JS-01" });
  await expect(confirmed).toContainText("¥40.00");
  await expect(confirmed.getByText("已复核", { exact: true })).toBeVisible();
  await confirmed.getByRole("link", { name: "查看详情" }).click();
  await expect(page.getByText("已签原件.pdf")).toBeVisible();
  await expect(page.locator('input[placeholder*="例如：30000.00"]')).toHaveValue("40.0000");
  expect(calls.save).toEqual([]);
  expect(calls.legacy).toEqual([]);
});
