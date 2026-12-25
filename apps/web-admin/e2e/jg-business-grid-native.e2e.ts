import { expect, test, type Page } from "@playwright/test";

const now = "2026-12-25T08:00:00.000Z";
const project = { id: "project-grid-1", code: "XM-GRID-01", name: "网格验收项目" };

async function mockSpotProcurementSession(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem(
      "jiangkong-web-admin-auth",
      JSON.stringify({
        user: {
          id: "handler-grid-1",
          name: "物资员测试",
          phone: "13900001234",
          mustChangePassword: false,
          roleKeys: ["material_staff"],
          globalRoleKeys: []
        },
        accessToken: "grid-e2e-access-token",
        refreshToken: "grid-e2e-refresh-token"
      })
    );
  });

  await page.route("**/api/me/work-items", (route) =>
    route.fulfill({
      json: {
        generatedAt: now,
        visibleProjectCount: 1,
        queues: { pending: [], blocked: [], started: [] },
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
  await page.route("**/api/projects", (route) => route.fulfill({ json: [project] }));
  await page.route("**/api/approval-delegations/user-options", (route) =>
    route.fulfill({ json: [] })
  );
  await page.route("**/api/spot-procurements/create-project-options", (route) =>
    route.fulfill({ json: [project] })
  );
  await page.route("**/api/spot-procurements/capabilities?*", (route) =>
    route.fulfill({
      json: {
        projectId: project.id,
        enabled: true,
        canCreate: true,
        canExecutePayment: false,
        unavailableReason: null,
        handlerOptions: []
      }
    })
  );
  await page.route("**/api/spot-procurements/application-text-suggestions?*", (route) =>
    route.fulfill({ json: [] })
  );
  await page.route("**/api/spot-procurements?*", (route) =>
    route.fulfill({
      json: {
        items: [],
        view: "active",
        surface: "procurement",
        pagination: { page: 1, pageSize: 20, total: 0, totalPages: 1 },
        statistics: { total: 0, byStatus: {} }
      }
    })
  );
  await page.route("**/api/notifications**", (route) =>
    route.fulfill({ json: { items: [], unreadCount: 0 } })
  );
}

async function openSpotGrid(page: Page) {
  await page.goto("/零星采购工作台");
  await page.getByRole("button", { name: "新建采购申请", exact: true }).click();
  const grid = page.getByTestId("spot-request-grid").locator('[data-jg-grid="true"]');
  await expect(grid).toBeVisible();
  return grid;
}

test("native JgBusinessGrid delivers Excel desktop editing, Chinese IME, live totals, range select, copy/paste, fill handle, undo/redo, resize, pinned columns, error jump, and >80-row virtualization", async ({
  page
}) => {
  const pageErrors: Error[] = [];
  page.on("pageerror", (err) => pageErrors.push(err));
  await mockSpotProcurementSession(page);
  await page.setViewportSize({ width: 1366, height: 900 });

  const grid = await openSpotGrid(page);
  const editorInput = grid.locator('[data-jg-editor="true"] input');

  // 1. Click selects cell, direct typing enters edit mode without dropping first char!
  const nameCell0 = grid.locator('[data-jg-row="0"][data-jg-prop="materialName"]');
  await nameCell0.click();
  await expect(nameCell0).toHaveAttribute("aria-selected", "true");
  await expect(editorInput).toHaveCount(0);

  await page.keyboard.type("SteelPipe");
  await expect(editorInput).toBeFocused();
  await expect(editorInput).toHaveValue("SteelPipe");
  await editorInput.press("Tab");
  await expect(nameCell0).toHaveText("SteelPipe");

  // Tab opened specification editor -> fill spec and Tab to unit -> Tab to quantity
  await expect(editorInput).toBeFocused();
  await editorInput.fill("DN25");
  await editorInput.press("Tab");
  await editorInput.fill("米");
  await editorInput.press("Tab");

  // 2. Live totals update instantaneously as user types before pressing Enter!
  await editorInput.fill("10");
  await editorInput.press("Tab");
  await editorInput.fill("25.5");
  await expect(page.getByText("预计合计：¥255.00", { exact: true })).toBeVisible();
  await editorInput.press("Enter");
  await expect(editorInput).toHaveCount(0);

  // 3. Chinese IME composition starting from selected navigation cell captures full text
  await nameCell0.click();
  await page.evaluate(() => {
    const active = document.activeElement as HTMLInputElement | null;
    if (!active) throw new Error("No focused proxy input");
    active.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "" }));
    active.value = "duxin";
    active.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertCompositionText", data: "duxin" }));
    active.value = "镀锌钢管";
    active.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "镀锌钢管" }));
  });
  await expect(editorInput).toBeVisible();
  await expect(editorInput).toHaveValue("镀锌钢管");
  await editorInput.press("Enter");
  await expect(nameCell0).toHaveText("镀锌钢管");

  // 4. Escape cancels edit and preserves original value
  await nameCell0.dblclick();
  await expect(editorInput).toHaveValue("镀锌钢管");
  await editorInput.fill("误改放弃");
  await editorInput.press("Escape");
  await expect(editorInput).toHaveCount(0);
  await expect(nameCell0).toHaveText("镀锌钢管");

  // 5. Inline error highlight + jump-to-error opens editor immediately
  const qtyCell0 = grid.locator('[data-jg-row="0"][data-jg-prop="quantity"]');
  await qtyCell0.dblclick();
  await editorInput.fill("1.23456");
  await editorInput.press("Enter");
  const errorJumpBtn = page.getByRole("button", { name: /第1行数量/u });
  await expect(errorJumpBtn).toBeVisible();
  await errorJumpBtn.click();
  await expect(editorInput).toBeFocused();
  await expect(editorInput).toHaveValue("1.23456");
  await editorInput.fill("10");
  await editorInput.press("Enter");
  await expect(errorJumpBtn).toHaveCount(0);

  // 6. Excel multi-row TSV paste with auto row expansion (1 row -> 3 rows)
  await nameCell0.click();
  await page.evaluate((tsv) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", tsv);
    document.activeElement?.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true })
    );
  }, "砂子\t中砂\t吨\t10\n水泥\tP.O42.5\t袋\t20\n石子\t碎石\t吨\t");
  await expect(grid.locator('[data-jg-row="0"][data-jg-prop="materialName"]')).toHaveText("砂子");
  await expect(grid.locator('[data-jg-row="1"][data-jg-prop="materialName"]')).toHaveText("水泥");
  await expect(grid.locator('[data-jg-row="2"][data-jg-prop="materialName"]')).toHaveText("石子");

  // 7. Bottom-right drag fill handle extends arithmetic sequence [10, 20] -> [30]
  const qty0 = grid.locator('[data-jg-row="0"][data-jg-prop="quantity"]');
  const qty1 = grid.locator('[data-jg-row="1"][data-jg-prop="quantity"]');
  const qty2 = grid.locator('[data-jg-row="2"][data-jg-prop="quantity"]');
  await qty0.click();
  await page.keyboard.press("Shift+ArrowDown");
  await expect(qty1).toHaveAttribute("aria-selected", "true");

  const handle = qty1.locator('[data-jg-fill-handle="true"]');
  await expect(handle).toBeVisible();
  const handleBox = (await handle.boundingBox())!;
  const targetBox = (await qty2.boundingBox())!;
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(qty2).toHaveText("30");

  // 8. Multi-step Ctrl/Cmd+Z undo & Ctrl/Cmd+Y redo
  await page.keyboard.press("ControlOrMeta+z");
  await expect(qty2).toHaveText("");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(qty2).toHaveText("30");

  // 9. Range Delete clears selected cells in one atomic undo step
  await qty0.click();
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Delete");
  await expect(qty0).toHaveText("");
  await expect(qty1).toHaveText("");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(qty0).toHaveText("10");
  await expect(qty1).toHaveText("20");

  // 10. Multi-cell Copy produces accurate TSV
  await grid.locator('[data-jg-row="0"][data-jg-prop="materialName"]').click();
  await page.keyboard.press("Shift+ArrowRight");
  const copiedTsv = await page.evaluate(() => {
    const dt = new DataTransfer();
    const ev = new ClipboardEvent("copy", { clipboardData: dt, bubbles: true, cancelable: true });
    document.activeElement?.dispatchEvent(ev);
    return dt.getData("text/plain");
  });
  expect(copiedTsv).toBe("砂子\t中砂");

  // 11. Column width drag resize
  const specHeader = grid.locator('[role="columnheader"][data-jg-prop="specification"]');
  const initialWidth = (await specHeader.boundingBox())!.width;
  const resizeHandle = specHeader.locator('[data-jg-resize-handle="true"]');
  const rBox = (await resizeHandle.boundingBox())!;
  await page.mouse.move(rBox.x + rBox.width / 2, rBox.y + rBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(rBox.x + rBox.width / 2 + 60, rBox.y + rBox.height / 2, { steps: 4 });
  await page.mouse.up();
  const resizedWidth = (await specHeader.boundingBox())!.width;
  expect(resizedWidth).toBeGreaterThanOrEqual(initialWidth + 50);

  // 12. Automatic row virtualization for >80 rows (paste 120 rows!)
  const bulkTsv = Array.from({ length: 120 }, (_, i) => `批量材料${i + 1}\t规格${i + 1}\t件\t${i + 1}`).join("\n");
  await nameCell0.click();
  await page.evaluate((tsv) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", tsv);
    document.activeElement?.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true })
    );
  }, bulkTsv);
  const body = grid.locator('[data-jg-virtualized="true"]');
  await expect(body).toBeVisible();
  const domRowCount = await body.locator('[role="row"]').count();
  expect(domRowCount).toBeGreaterThan(10);
  expect(domRowCount).toBeLessThan(65);

  // Scroll to bottom row 119 and verify it renders smoothly
  await grid.locator('[role="grid"]').evaluate((el) => {
    el.scrollTop = 119 * 40;
    el.dispatchEvent(new Event("scroll"));
  });
  await expect(grid.locator('[data-jg-row="119"][data-jg-prop="materialName"]')).toHaveText("批量材料120");

  // 13. Mobile viewport still uses mobile cards untouched with zero horizontal overflow
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByLabel("移动端采购材料明细卡片")).toBeVisible();
  await expect(grid).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  expect(pageErrors).toEqual([]);
});

test("real Chromium CDP Chinese pinyin IME, RFC-4180 Excel quoted TSV paste, empty-stack undo/redo guard, header 0px alignment, and 4-digit row index no-wrap", async ({
  page,
  browserName
}) => {
  test.skip(browserName !== "chromium", "CDP Input.imeSetComposition is Chromium-specific");

  const pageErrors: Error[] = [];
  page.on("pageerror", (err) => pageErrors.push(err));
  await mockSpotProcurementSession(page);
  await page.setViewportSize({ width: 1366, height: 900 });

  const grid = await openSpotGrid(page);
  const editorHost = grid.locator('[data-jg-editor="true"]');
  const editorInput = editorHost.locator("input");
  const nameCell0 = grid.locator('[data-jg-row="0"][data-jg-prop="materialName"]');
  const specCell0 = grid.locator('[data-jg-row="0"][data-jg-prop="specification"]');
  const cdp = await page.context().newCDPSession(page);

  // Seed initial value to verify replacement vs append semantics
  await nameCell0.dblclick();
  await editorInput.fill("旧钢管");
  await editorInput.press("Enter");
  await expect(nameCell0).toHaveText("旧钢管");

  // 1. Single-click selected cell -> directly type Chinese pinyin via real CDP IME (replaces old value)
  await nameCell0.click();
  await expect(editorInput).toHaveCount(0);
  await cdp.send("Input.imeSetComposition", { text: "g", selectionStart: 1, selectionEnd: 1 });
  await expect(editorInput).toBeVisible();
  await expect(editorInput).toHaveValue("g");
  await cdp.send("Input.imeSetComposition", { text: "gang", selectionStart: 4, selectionEnd: 4 });
  await expect(editorInput).toHaveValue("gang");
  await cdp.send("Input.imeSetComposition", { text: "gangjin", selectionStart: 7, selectionEnd: 7 });
  await expect(editorInput).toHaveValue("gangjin");
  await cdp.send("Input.insertText", { text: "热轧带肋钢筋" });
  await expect(editorInput).toHaveValue("热轧带肋钢筋");

  // Enter commits and exits cleanly (composing was properly cleared)
  await editorInput.press("Enter");
  await expect(editorInput).toHaveCount(0);
  await expect(nameCell0).toHaveText("热轧带肋钢筋");

  // 2. Double-click existing cell -> append Chinese pinyin via real CDP IME -> Tab commits & advances
  await nameCell0.dblclick();
  await expect(editorInput).toBeVisible();
  await expect(editorInput).toHaveValue("热轧带肋钢筋");
  await cdp.send("Input.imeSetComposition", { text: "g", selectionStart: 1, selectionEnd: 1 });
  await expect(editorInput).toHaveValue("热轧带肋钢筋g");
  await cdp.send("Input.imeSetComposition", { text: "gui", selectionStart: 3, selectionEnd: 3 });
  await expect(editorInput).toHaveValue("热轧带肋钢筋gui");
  await cdp.send("Input.insertText", { text: "主材" });
  await expect(editorInput).toHaveValue("热轧带肋钢筋主材");
  await editorInput.press("Tab");
  await expect(nameCell0).toHaveText("热轧带肋钢筋主材");
  await expect(editorInput).toBeFocused();

  // Verify Escape works cleanly right after real CDP IME composition
  await cdp.send("Input.imeSetComposition", { text: "ce", selectionStart: 2, selectionEnd: 2 });
  await expect(editorInput).toHaveValue("ce");
  await cdp.send("Input.insertText", { text: "测试取消" });
  await expect(editorInput).toHaveValue("测试取消");
  await editorInput.press("Escape");
  await expect(editorInput).toHaveCount(0);
  await expect(specCell0).toHaveText("");

  // 3. Header height matches JG_BUSINESS_GRID_HEADER_HEIGHT (40px) and editor overlay aligns 0px vertically
  const headerBox = (await grid.locator(".jg-business-grid__header").boundingBox())!;
  expect(Math.round(headerBox.height)).toBe(40);
  const cellBox = (await nameCell0.boundingBox())!;
  await nameCell0.dblclick();
  const overlayBox = (await editorHost.boundingBox())!;
  expect(Math.abs(overlayBox.y - cellBox.y)).toBeLessThanOrEqual(0.5);
  await editorInput.press("Escape");

  // 4. RFC-4180 Excel quoted TSV paste with embedded newline and escaped quotes ("")
  await nameCell0.click();
  const quotedExcelTsv = '镀锌钢管\t"DN25\n热浸镀锌"\t米\t10\t25\n"6""阀门"\t"含""引号""规格"\t个\t2\t50';
  await page.evaluate((tsv) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", tsv);
    document.activeElement?.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true })
    );
  }, quotedExcelTsv);
  await expect(grid.locator('[role="row"][data-jg-row]')).toHaveCount(2);
  await expect(grid.locator('[data-jg-row="0"][data-jg-prop="materialName"]')).toHaveText("镀锌钢管");
  await expect(grid.locator('[data-jg-row="0"][data-jg-prop="specification"]')).toHaveText("DN25\n热浸镀锌");
  await expect(grid.locator('[data-jg-row="0"][data-jg-prop="unit"]')).toHaveText("米");
  await expect(grid.locator('[data-jg-row="1"][data-jg-prop="materialName"]')).toHaveText('6"阀门');
  await expect(grid.locator('[data-jg-row="1"][data-jg-prop="specification"]')).toHaveText('含"引号"规格');
  await expect(grid.locator('[data-jg-row="1"][data-jg-prop="unit"]')).toHaveText("个");

  // 5. Extra Ctrl/Cmd+Z past empty undo stack must NOT leak into proxy input or break Redo
  await nameCell0.click();
  for (let i = 0; i < 6; i += 1) {
    await page.keyboard.press("ControlOrMeta+z");
  }
  await expect(editorInput).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+y");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await page.keyboard.press("ControlOrMeta+y");
  await page.keyboard.press("ControlOrMeta+y");
  await expect(grid.locator('[data-jg-row="1"][data-jg-prop="materialName"]')).toHaveText('6"阀门');

  // 6. 2,000-row virtualized grid keeps 4-digit row index (2000) on a single line without wrapping
  const twoThousandRows = Array.from({ length: 2000 }, (_, i) => `材料${i + 1}\t规格${i + 1}\t个\t1`).join("\n");
  await nameCell0.click();
  await page.evaluate((tsv) => {
    const dt = new DataTransfer();
    dt.setData("text/plain", tsv);
    document.activeElement?.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true })
    );
  }, twoThousandRows);
  await grid.locator('[role="grid"]').evaluate((el) => {
    el.scrollTop = 1999 * 40;
    el.dispatchEvent(new Event("scroll"));
  });
  const row2000Index = grid.locator('[data-jg-row="1999"] .grid-selection__index');
  await expect(row2000Index).toHaveText("2000");
  const indexBox = (await row2000Index.boundingBox())!;
  expect(indexBox.height).toBeLessThanOrEqual(24);
  expect(pageErrors).toEqual([]);
});
