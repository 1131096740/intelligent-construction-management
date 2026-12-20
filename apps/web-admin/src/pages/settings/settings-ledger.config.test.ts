import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ActiveSessionItem } from "../../api/auth-sessions.api";
import {
  ACTIVE_SESSION_COLUMNS,
  DEFAULT_ACTIVE_SESSIONS_SORT,
  DEFAULT_RETENTION_PREVIEW_SORT,
  SETTINGS_RETENTION_COLUMNS,
  formatRetentionDays,
  parseSettingsTableSortContext,
  resolveNextSettingsTableSort,
  sortActiveSessions,
  sortDraftRetentionCategories,
  type DraftRetentionCategoryRow
} from "./settings-ledger.config";

const settingsSource = readFileSync(new URL("./SettingsPage.vue", import.meta.url), "utf8");
const sessionsSource = readFileSync(new URL("./components/JgActiveSessionsPanel.vue", import.meta.url), "utf8");

describe("settings ledger tables & sorting", () => {
  it("migrates retention preview and active sessions tables to JgLedgerTable + useTablePreferences", () => {
    expect(settingsSource).toContain("<JgLedgerTable");
    expect(settingsSource).toContain('pageId: "settings-draft-retention-preview"');
    expect(settingsSource).toContain('class="jg-table-region"');
    expect(settingsSource).not.toContain("<t-table");

    expect(sessionsSource).toContain("<JgLedgerTable");
    expect(sessionsSource).toContain('pageId: "settings-active-sessions"');
    expect(sessionsSource).toContain("BusinessRecordCard");
    expect(sessionsSource).toContain("useCompactViewport");
    expect(sessionsSource).not.toContain("<t-table");

    expect(SETTINGS_RETENTION_COLUMNS.find((c) => c.key === "rule")?.cellRole).toBe("summary");
    expect(ACTIVE_SESSION_COLUMNS.find((c) => c.key === "loginAt")?.sortable).toBe(true);
    expect(formatRetentionDays(null)).toBe("—");
    expect(formatRetentionDays(undefined)).toBe("—");
    expect(formatRetentionDays(7)).toBe("7");
    expect(formatRetentionDays(0)).toBe("0");
    expect(settingsSource).toContain("retention-mobile-cards");
    expect(settingsSource).toContain("formatRetentionDays");
  });

  it("cycles default desc sort smoothly and sorts retention categories and active sessions", () => {
    const nextSessionSort = resolveNextSettingsTableSort(
      parseSettingsTableSortContext(undefined),
      DEFAULT_ACTIVE_SESSIONS_SORT,
      DEFAULT_ACTIVE_SESSIONS_SORT
    );
    expect(nextSessionSort).toEqual({ key: "loginAt", direction: "asc" });
    expect(
      resolveNextSettingsTableSort(
        parseSettingsTableSortContext(undefined),
        nextSessionSort,
        DEFAULT_ACTIVE_SESSIONS_SORT
      )
    ).toEqual(DEFAULT_ACTIVE_SESSIONS_SORT);

    const categories: DraftRetentionCategoryRow[] = [
      { key: "k1", label: "合同草稿", retentionDays: 90, candidateCount: 2, oldestCandidateAt: "2026-01-01T00:00:00.000Z", rule: "超过 90 天" },
      { key: "k2", label: "报销草稿", retentionDays: 30, candidateCount: 8, oldestCandidateAt: "2026-02-01T00:00:00.000Z", rule: "超过 30 天" }
    ];
    expect(sortDraftRetentionCategories(categories, DEFAULT_RETENTION_PREVIEW_SORT).map((c) => c.key)).toEqual(["k2", "k1"]);
    expect(sortDraftRetentionCategories(categories, { key: "retentionDays", direction: "asc" }).map((c) => c.key)).toEqual(["k2", "k1"]);
    expect(sortDraftRetentionCategories(categories, { key: "oldestCandidateAt", direction: "asc" }).map((c) => c.key)).toEqual(["k1", "k2"]);

    const sessions: ActiveSessionItem[] = [
      { id: "s1", deviceLabel: "Safari / iOS", ipAddress: "10.0.0.2", loginAt: "2026-01-01T08:00:00.000Z", lastActiveAt: "2026-01-05T08:00:00.000Z", expiresAt: "2026-02-01T08:00:00.000Z", isCurrent: false },
      { id: "s2", deviceLabel: "Chrome / macOS", ipAddress: "10.0.0.1", loginAt: "2026-01-02T08:00:00.000Z", lastActiveAt: "2026-01-04T08:00:00.000Z", expiresAt: "2026-02-02T08:00:00.000Z", isCurrent: true }
    ];
    expect(sortActiveSessions(sessions, null).map((s) => s.id)).toEqual(["s2", "s1"]);
    expect(sortActiveSessions(sessions, { key: "lastActiveAt", direction: "desc" }).map((s) => s.id)).toEqual(["s1", "s2"]);
    expect(sortActiveSessions(sessions, { key: "device", direction: "asc" }).map((s) => s.id)).toEqual(["s2", "s1"]);
  });
});
