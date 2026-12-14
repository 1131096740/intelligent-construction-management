import { describe, expect, it } from "vitest";
import {
  formatBeijingDate,
  formatBeijingDateTime,
  formatBeijingTime,
  splitBeijingDateTime,
  todayBeijingDate
} from "./date-display";

describe("formatBeijingDate", () => {
  it("converts UTC timestamps near Beijing midnight without losing a day", () => {
    expect(formatBeijingDate("2026-12-06T16:02:34.907Z")).toBe("2026-12-07");
    expect(formatBeijingDate("2026-12-02T16:00:00.000Z")).toBe("2026-12-03");
    expect(formatBeijingDate("2026-12-03T00:00:00.000Z")).toBe("2026-12-03");
  });

  it("normalizes slash dates and keeps ISO date-only strings intact", () => {
    expect(formatBeijingDate("2026/12/7")).toBe("2026-12-07");
    expect(formatBeijingDate("2026-12-07")).toBe("2026-12-07");
  });

  it("returns emptyText for missing inputs and preserves unparseable strings", () => {
    expect(formatBeijingDate(null)).toBe("—");
    expect(formatBeijingDate("", "未登记")).toBe("未登记");
    expect(formatBeijingDate("待定")).toBe("待定");
  });
});

describe("formatBeijingDateTime", () => {
  it("formats UTC timestamps into Asia/Shanghai with optional seconds", () => {
    expect(formatBeijingDateTime("2026-12-06T16:02:34.907Z")).toBe("2026-12-07 00:02");
    expect(
      formatBeijingDateTime("2026-12-06T16:02:34.907Z", { seconds: true })
    ).toBe("2026-12-07 00:02:34");
  });

  it("handles Beijing midnight boundary 15:59:59Z vs 16:00:00Z accurately", () => {
    expect(
      formatBeijingDateTime("2026-12-06T15:59:59.000Z", { seconds: true })
    ).toBe("2026-12-06 23:59:59");
    expect(
      formatBeijingDateTime("2026-12-06T16:00:00.000Z", { seconds: true })
    ).toBe("2026-12-07 00:00:00");
  });
});

describe("splitBeijingDateTime", () => {
  it("returns separate date/time lines while preserving exact raw UTC ISO string for audit tracing", () => {
    expect(splitBeijingDateTime("2026-12-06T16:02:34.907Z")).toEqual({
      date: "2026-12-07",
      time: "00:02:34",
      full: "2026-12-07 00:02:34",
      rawIso: "2026-12-06T16:02:34.907Z"
    });
  });

  it("returns null for empty or invalid timestamps", () => {
    expect(splitBeijingDateTime("")).toBeNull();
    expect(splitBeijingDateTime(null)).toBeNull();
    expect(splitBeijingDateTime("not-a-date")).toBeNull();
  });
});

describe("todayBeijingDate", () => {
  it("returns Beijing calendar date even during 00:00-08:00 CST (previous UTC day)", () => {
    expect(todayBeijingDate(new Date("2026-12-13T16:00:01.000Z"))).toBe("2026-12-14");
    expect(todayBeijingDate(new Date("2026-12-13T23:59:59.000Z"))).toBe("2026-12-14");
    expect(todayBeijingDate(new Date("2026-12-13T15:59:59.000Z"))).toBe("2026-12-13");
  });
});

describe("formatBeijingTime", () => {
  it("formats UTC timestamps into Beijing HH:mm and HH:mm:ss", () => {
    expect(formatBeijingTime("2026-12-14T02:04:01.000Z")).toBe("10:04");
    expect(formatBeijingTime("2026-12-14T02:04:01.000Z", { seconds: true })).toBe("10:04:01");
    expect(formatBeijingTime("2026-12-14T16:05:09.000Z", { seconds: true })).toBe("00:05:09");
    expect(formatBeijingTime(null, { emptyText: "" })).toBe("");
  });
});
