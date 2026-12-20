import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const settingsPage = readFileSync(new URL("./SettingsPage.vue", import.meta.url), "utf8");
const changePasswordPage = readFileSync(new URL("../login/ChangePasswordPage.vue", import.meta.url), "utf8");

describe("self-service account settings", () => {
  it("collects the employee's real name during the forced first password change", () => {
    expect(changePasswordPage).toMatch(/<label[^>]*>\s*<span>真实姓名<\/span>\s*<t-input\s+v-model="form.name"/u);
    expect(changePasswordPage).toContain("auth.changePassword(form.oldPassword, form.newPassword, name)");
  });

  it("lets every signed-in user update their own profile and password or sign out", () => {
    expect(settingsPage).toContain('title="我的账号"');
    expect(settingsPage).toContain("<BusinessEntryForm");
    expect(settingsPage).toContain('"user_self_profile"');
    expect(settingsPage).toContain("updateProfile(");
    expect(settingsPage).toContain("auth.changePassword(");
    expect(settingsPage).toContain("auth.logout()");
    expect(settingsPage).toContain("退出登录");
  });

  it("separates personal settings from super_admin-only system operations and health diagnostics", () => {
    expect(settingsPage).toContain('label: "个人设置"');
    expect(settingsPage).toContain('label: "系统运维"');
    expect(settingsPage).toContain('v-if="isSuperAdmin" v-show="activeTab === \'health\'"');
    expect(settingsPage).toContain('const isSuperAdmin = computed(() => auth.user?.globalRoleKeys?.includes("super_admin") === true);');
    expect(settingsPage).not.toContain("SYSTEM_HEALTH_ROLES");
    expect(settingsPage).not.toContain("canViewSystemHealth");
    expect(settingsPage).not.toContain("<code>{{ entry.key }}</code>");
  });
});
