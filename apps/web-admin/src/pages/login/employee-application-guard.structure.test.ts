import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const page = readFileSync(
  new URL("./EmployeeApplicationPage.vue", import.meta.url),
  "utf8"
);

describe("EmployeeApplicationPage session guard", () => {
  it("never pre-fetches /employee-onboarding/mine when no application token exists", () => {
    expect(page).toContain("getApplicationSessionToken()");
    expect(page).toContain("未检测到入职申请查询会话");
    const loadIdx = page.indexOf("async function load()");
    const guardIdx = page.indexOf("if (!getApplicationSessionToken())", loadIdx);
    const fetchIdx = page.indexOf("fetchMyApplication()", loadIdx);
    expect(guardIdx).toBeGreaterThan(loadIdx);
    expect(fetchIdx).toBeGreaterThan(guardIdx);
  });
});
