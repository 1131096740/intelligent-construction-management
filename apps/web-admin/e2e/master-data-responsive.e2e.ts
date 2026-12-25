import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  expectHorizontalScrollOwner,
  expectNoDocumentHorizontalOverflow,
  expectNoNestedHorizontalScrollers
} from "./helpers/responsive-assertions";

const viewports = [
  { width: 1512, height: 982 },
  { width: 1440, height: 900 },
  { width: 1280, height: 800 },
  { width: 1180, height: 820 },
  { width: 1024, height: 768 },
  { width: 900, height: 768 }
] as const;

test.setTimeout(60_000);

async function mockSession(page: Page, role = "super_admin") {
  await page.route("**/api/auth/login", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      user: {
        id: "admin-responsive",
        name: "系统管理员",
        phone: "13900000000",
        mustChangePassword: false,
        roleKeys: [role],
        globalRoleKeys: [role]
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
        pendingApproval: [], startedByMe: [], handledByMe: [], delegatedToMe: [], overdueReminder: []
      }
    })
  }));
  await page.route("**/api/business-parties*", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify([{
      id: "party-responsive",
      name: "城建物资公司",
      unifiedSocialCreditCode: "91530000RESPONSIVE",
      createdAt: "2026-07-14 16:00"
    }])
  }));
  await page.route("**/api/projects/roster", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify([{
      projectId: "project-responsive",
      projectCode: "XM-001",
      projectName: "科技园项目",
      userId: "contract-responsive",
      name: "合同经办人",
      phone: "13800000001",
      positionNames: ["合同员"],
      globalPositionNames: [],
      projectPositionNames: ["合同员"]
    }])
  }));
  await page.route("**/api/projects", (route) => route.fulfill({
    json: [{ id: "project-responsive", code: "XM-001", name: "科技园项目" }]
  }));
  await page.route("**/api/organization/directory", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      summary: { departments: 1, activeUsers: 1, inactiveUsers: 0, positions: 3 },
      departments: [{ id: "department-responsive", name: "合同部", parentId: null, isActive: true, children: [] }],
      positions: [
        { id: "position-admin", key: "super_admin", name: "系统管理员" },
        { id: "position-director", key: "contract_director", name: "合同部主管" },
        { id: "position-staff", key: "contract_staff", name: "合同员" }
      ],
      projects: [{ id: "project-responsive", code: "XM-001", name: "科技园项目", isActive: true }],
      users: [{
        id: "contract-responsive",
        name: "合同经办人",
        phone: "13800000001",
        departmentId: "department-responsive",
        departmentName: "合同部",
        status: "active",
        mustChangePassword: false,
        globalPositions: [{ key: "contract_director", name: "合同部主管" }],
        projectPositions: [{
          projectId: "project-responsive",
          projectCode: "XM-001",
          projectName: "科技园项目",
          keys: ["contract_staff"],
          names: ["合同员"]
        }]
      }]
    })
  }));
  await page.route("**/api/organization/permission-integrity", (route) => route.fulfill({
    contentType: "application/json",
    body: JSON.stringify({
      policy: {
        globalWriteSource: "UserPosition(projectId=null)",
        projectWriteSource: "ProjectMember",
        legacyProjectUserPositionReadCompatibility: true,
        projectSuperAdminAllowed: false
      },
      readiness: { canonicalRoleWritesReady: true, legacyMigrationReady: true },
      summary: {
        globalAssignments: 1,
        canonicalProjectAssignments: 1,
        legacyProjectAssignments: 0,
        duplicateGlobalGroups: 0,
        dualSourceOverlaps: 0,
        invalidRoleAssignments: 0,
        orphanAssignments: 0,
        blockingIssues: 0,
        warningIssues: 0
      },
      issues: []
    })
  }));
  await page.route("**/api/organization/management-capabilities", (route) => route.fulfill({
    json: {
      canCreateUser: true, canManageUsers: true, canManageDepartments: role === "super_admin",
      manageableDepartmentIds: ["department-responsive"], manageableUserIds: [], manageableRoleKeys: ["contract_staff"]
    }
  }));
}

async function login(page: Page) {
  await page.goto("/login");
  await page.getByPlaceholder("请输入手机号").fill("13900000000");
  await page.getByPlaceholder("请输入密码").fill("E2e@2026");
  await page.getByRole("button", { name: "登录" }).click();
}

async function expectDrawerSettled(page: Page) {
  const drawer = page.locator(".jg-fullscreen-page:visible").last();
  await expect(drawer).toBeVisible();
  await expect.poll(async () => drawer.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return Math.abs(rect.right - window.innerWidth) <= 1 && rect.left >= 0;
  })).toBe(true);
}

test("主数据台账和员工目录在六档桌面窗口中保持局部滚动", async ({ page }, testInfo) => {
  await mockSession(page);
  await login(page);
  const screenshotDir = process.env.UI_RESPONSIVE_SCREENSHOT_DIR ?? testInfo.outputDir;
  const pages = [
    { path: "/合作单位档案", heading: "合作单位档案", sample: "城建物资公司", slug: "business-parties", scrollAt: 900 },
    { path: "/项目花名册", heading: "项目花名册", sample: "合同经办人", slug: "project-roster", scrollAt: 1024 },
    { path: "/组织权限", heading: "员工目录与办理", sample: "合同经办人", slug: "organization", scrollAt: 1280 }
  ] as const;

  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    for (const target of pages) {
      await page.goto(target.path);
      await expect(page.getByRole("heading", { name: target.heading })).toBeVisible();
      await expect(page.getByRole("row").filter({ hasText: target.sample })).toBeVisible();
      await expectNoDocumentHorizontalOverflow(page);
      await expectNoNestedHorizontalScrollers(page);
      if (viewport.width <= target.scrollAt) {
        await expectHorizontalScrollOwner(page.locator(".jg-table-region .t-table__content").first());
      }
      await page.screenshot({
        path: path.join(screenshotDir, `${target.slug}-${viewport.width}x${viewport.height}.png`),
        fullPage: true
      });
    }
  }

  await page.setViewportSize({ width: 900, height: 768 });
  await page.goto("/组织权限");
  await page.getByRole("button", { name: "新增人员和账号", exact: true }).click();
  const initialPasswordPolicyAlert = page.getByText(
    "账号创建后将生成 24 小时有效的一次性随机临时密码。请通过线下安全渠道转交本人，并提醒其首次登录必须修改。",
    { exact: true }
  );
  await expect(initialPasswordPolicyAlert).toBeVisible();
  await expectDrawerSettled(page);
  await expectNoDocumentHorizontalOverflow(page);
  await expectNoNestedHorizontalScrollers(page);
  await page.screenshot({ path: path.join(screenshotDir, "organization-user-drawer-900x768.png"), fullPage: true });
  await page.locator(".jg-fullscreen-page:visible").getByRole("button", { name: /返回组织与人员管理/ }).click();
  await expect(initialPasswordPolicyAlert).toBeHidden();

  await expect(page.getByText("固定岗位字典（只读）", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "岗位管理", exact: true })).toHaveCount(0);
  await expect(page.getByText("岗位数据预检（只读）", { exact: true })).toBeVisible();

  for (const width of [820, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const record = page.getByRole(width === 390 ? "article" : "row").filter({ hasText: "合同经办人" });
    await expect(record).toContainText("13800000001");
    await expect(record).toContainText("合同员");
    await expect(record.getByRole("button", { name: "重置密码", exact: true })).toHaveCount(0);
    await expectNoDocumentHorizontalOverflow(page);
    await expectNoNestedHorizontalScrollers(page);
    await page.screenshot({ path: path.join(screenshotDir, `organization-${width}x900.png`), fullPage: true });
  }
});

test("项目花名册三端读回任职，综合部主管仍按人员维护范围办理", async ({ page }, testInfo) => {
  await mockSession(page, "comprehensive_director");
  const project = { id: "project-responsive", code: "XM-001", name: "科技园项目" };
  await page.route("**/api/projects", (route) => route.fulfill({ json: [project] }));
  await page.route("**/api/organization/project-roster/options", (route) => route.fulfill({
    json: {
      canManageRoster: true,
      projects: [project],
      users: [{ id: "contract-responsive", name: "合同经办人", phone: "13800000001", canManage: false }]
    }
  }));
  await login(page);
  await page.waitForURL((url) => url.pathname !== "/login");
  await page.goto("/项目花名册");
  const evidence = process.env.UI_RESPONSIVE_SCREENSHOT_DIR ?? testInfo.outputDir;
  for (const width of [1366, 820, 390]) {
    await page.setViewportSize({ width, height: 900 });
    const row = page.getByRole(width === 390 ? "article" : "row").filter({ hasText: "合同经办人" });
    await expect(row).toBeVisible();
    await expect(row).toContainText("合同员");
    await expect(row.getByText("由董事长或其他有权管理员维护")).toBeVisible();
    await expect(row.getByRole("button", { name: "调出项目" })).toHaveCount(0);
    await expectNoDocumentHorizontalOverflow(page);
    await page.screenshot({ path: path.join(evidence, `项目花名册-${width}.png`), fullPage: true });
  }
  const join = page.getByRole("button", { name: "调入人员", exact: true });
  await expect(join).toBeDisabled();
  await page.getByPlaceholder("全部可见项目").click();
  await page.locator(".t-select__dropdown:visible .t-select-option").getByText("XM-001 · 科技园项目").click();
  await expect(join).toBeEnabled();
  await join.click();
  await expect(page.getByRole("button", { name: "预览调整", exact: true })).toBeVisible();
  await page.screenshot({ path: path.join(evidence, "项目花名册-调入人员-390.png") });
});
