import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync(new URL("./ChangePasswordPage.vue", import.meta.url), "utf8");

describe("ChangePasswordPage account switch guard", () => {
  it("provides an explicit logout and switch-account exit so users are never locked on the forced password page", () => {
    expect(page).toContain("退出并切换账号");
    expect(page).toContain("await auth.logout()");
    expect(page).toContain('router.replace("/login")');
  });
});
