import { describe, expect, it } from "vitest";
import {
  dateOnlyToUtcMidnightIso,
  utcDateTimeToDateOnly
} from "./date-only";

describe("date-only UTC persistence", () => {
  it("persists a selected business date as UTC midnight without using local timezone", () => {
    expect(dateOnlyToUtcMidnightIso("2026-07-18")).toBe(
      "2026-07-18T00:00:00.000Z"
    );
  });

  it("round-trips the backend UTC-midnight contract to the same date", () => {
    const persisted = dateOnlyToUtcMidnightIso("2026-07-18");
    expect(utcDateTimeToDateOnly(persisted)).toBe("2026-07-18");
  });

  it("formats UTC timestamps during Beijing 00:00-07:59 onto the Beijing calendar day without UTC day drift", () => {
    // 2026-07-17T15:59:59.999Z -> Beijing 2026-07-17 23:59:59.999
    expect(utcDateTimeToDateOnly("2026-07-17T15:59:59.999Z")).toBe("2026-07-17");
    // 2026-07-17T16:00:00.000Z -> Beijing 2026-07-18 00:00:00.000
    expect(utcDateTimeToDateOnly("2026-07-17T16:00:00.000Z")).toBe("2026-07-18");
    // 2026-07-17T23:59:59.999Z -> Beijing 2026-07-18 07:59:59.999
    expect(utcDateTimeToDateOnly("2026-07-17T23:59:59.999Z")).toBe("2026-07-18");
    // Cross-year boundary: 2026-12-31T16:05:00.000Z -> Beijing 2027-01-01 00:05:00
    expect(utcDateTimeToDateOnly("2026-12-31T16:05:00.000Z")).toBe("2027-01-01");
    // Microsecond ISO timestamp from PostgreSQL stays exact on Beijing calendar day
    expect(utcDateTimeToDateOnly("2026-07-17T16:00:00.123456Z")).toBe("2026-07-18");
    // Date-only string passes through cleanly
    expect(utcDateTimeToDateOnly("2026-07-18")).toBe("2026-07-18");
  });

  it("rejects impossible dates and returns an empty editor value for malformed server facts", () => {
    expect(() => dateOnlyToUtcMidnightIso("2026-02-30")).toThrow(
      "日期格式不正确"
    );
    expect(utcDateTimeToDateOnly("2026-02-30")).toBe("");
    expect(utcDateTimeToDateOnly("2026-02-30T00:00:00.000Z")).toBe("");
    expect(utcDateTimeToDateOnly("2026-02-30T16:00:00.123456Z")).toBe("");
    expect(utcDateTimeToDateOnly("not-a-date")).toBe("");
    expect(utcDateTimeToDateOnly(null)).toBe("");
    expect(utcDateTimeToDateOnly("   ")).toBe("");
  });
});
