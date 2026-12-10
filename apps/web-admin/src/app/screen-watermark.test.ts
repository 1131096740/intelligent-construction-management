import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildScreenWatermarkContent,
  formatShanghaiDateStamp,
  formatWatermarkIdentityLine
} from "./screen-watermark";

const adminLayoutSource = readFileSync(
  fileURLToPath(new URL("./AdminLayout.vue", import.meta.url)),
  "utf8"
);

describe("DLP screen watermark", () => {
  it("masks user phone to last 4 digits and never exposes full phone number", () => {
    const identity = formatWatermarkIdentityLine({
      id: "user-123456",
      name: "张财务",
      phone: "13800138888"
    });
    expect(identity).toBe("张财务 8888");
    expect(identity).not.toContain("1380013");
  });

  it("falls back to masked user id suffix when phone is unavailable", () => {
    expect(
      formatWatermarkIdentityLine({
        id: "550e8400-e29b-41d4-a716-44665544ab12",
        name: "李经理",
        phone: null
      })
    ).toBe("李经理 AB12");
  });

  it("formats two-line Shanghai date watermark for authenticated business routes", () => {
    const fixedDate = new Date("2026-12-10T16:30:00.000Z"); // 2026-12-11 00:30 Asia/Shanghai
    expect(formatShanghaiDateStamp(fixedDate)).toBe("2026-12-11");

    const lines = buildScreenWatermarkContent(
      { id: "u-1", name: "王总", phone: "13912345678" },
      "/首页",
      fixedDate
    );
    expect(lines).toEqual([
      { text: "王总 5678", fontSize: 13, fontWeight: "normal" },
      { text: "2026-12-11", fontSize: 12, fontWeight: "normal" }
    ]);
  });

  it("disables watermark on login/public routes and anonymous sessions", () => {
    const user = { id: "u-1", name: "王总", phone: "13912345678" };
    expect(buildScreenWatermarkContent(null, "/首页")).toBeNull();
    expect(buildScreenWatermarkContent(undefined, "/合同工作台")).toBeNull();
    expect(buildScreenWatermarkContent(user, "/login")).toBeNull();
    expect(buildScreenWatermarkContent(user, "/forgot-password")).toBeNull();
    expect(buildScreenWatermarkContent(user, "/register")).toBeNull();
  });

  it("mounts non-removable, non-interactive TDesign <t-watermark> in AdminLayout and hides in print", () => {
    expect(adminLayoutSource).toContain("<t-watermark");
    expect(adminLayoutSource).toContain(':movable="false"');
    expect(adminLayoutSource).toContain(':removable="false"');
    expect(adminLayoutSource).toContain("pointer-events: none;");
    expect(adminLayoutSource).toContain("@media print");
  });
});
