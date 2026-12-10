import { DownloadAnomalyMonitorService } from "./download-anomaly-monitor.service";

describe("DownloadAnomalyMonitorService", () => {
  it("triggers audit log + alerts when file-count threshold is breached within the sliding window and honors cooldown", async () => {
    let now = Date.parse("2026-12-10T10:00:00.000Z");
    const auditRecord = jest.fn().mockResolvedValue({ id: "sec-audit-1" });
    const smsSendOverdue = jest.fn().mockResolvedValue({ status: "accepted", message: "ok" });
    const smtpSender = jest.fn().mockResolvedValue(true);
    const originalFetch = global.fetch;
    const fetchMock = jest.fn().mockResolvedValue({ ok: true });
    global.fetch = fetchMock as unknown as typeof fetch;

    const prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({ name: "李员工" }),
        findMany: jest.fn().mockResolvedValue([{ phone: "13800138000" }])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "pos-chair" }])
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ userId: "chair-1" }])
      }
    };

    const service = new DownloadAnomalyMonitorService(
      prisma as never,
      { record: auditRecord } as never,
      { available: () => true, sendOverdue: smsSendOverdue } as never,
      () => now,
      () => ({
        DLP_DOWNLOAD_WINDOW_MS: String(10 * 60 * 1000),
        DLP_DOWNLOAD_MAX_FILES: "20",
        DLP_DOWNLOAD_MAX_BYTES: String(100 * 1024 * 1024),
        DLP_DOWNLOAD_ALERT_COOLDOWN_MS: String(30 * 60 * 1000),
        SECURITY_ALERT_WEBHOOK_URL: "https://hooks.example.test/security",
        ALERT_EMAIL_TO: "boss@example.test",
        SMTP_USER: "bot@example.test",
        SMTP_PASSWORD: "super-secret-password"
      }),
      smtpSender
    );

    try {
      // 19 files: under threshold
      for (let i = 0; i < 19; i++) {
        const res = await service.recordDownloadAndInspect({
          actorUserId: "user-1",
          fileCount: 1,
          totalBytes: 1024,
          source: "file_download",
          targetLabel: `doc-${i}.pdf`,
          ipAddress: "118.122.45.9",
          userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/128.0.0.0"
        });
        expect(res.alerted).toBe(false);
      }

      // 20th file breaches threshold
      const breached = await service.recordDownloadAndInspect({
        actorUserId: "user-1",
        fileCount: 1,
        totalBytes: 1024,
        source: "file_download",
        targetLabel: "doc-19.pdf",
        ipAddress: "118.122.45.9",
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/128.0.0.0"
      });
      expect(breached.alerted).toBe(true);
      expect(breached.windowFileCount).toBe(20);
      expect(breached.channelsNotified).toEqual(["webhook", "sms", "smtp"]);
      expect(auditRecord).toHaveBeenCalledWith(
        prisma,
        expect.objectContaining({
          actorUserId: "user-1",
          action: "security.mass_download_alert",
          businessType: "user",
          businessId: "user-1",
          ipAddress: "118.122.45.9"
        })
      );
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(smsSendOverdue).toHaveBeenCalledWith("13800138000");
      expect(smtpSender).toHaveBeenCalledTimes(1);

      // Next download within 30 min cooldown must be suppressed (no alert storm)
      now += 2 * 60 * 1000;
      const suppressed = await service.recordDownloadAndInspect({
        actorUserId: "user-1",
        fileCount: 5,
        totalBytes: 1024,
        source: "file_package",
        targetLabel: "bundle.zip"
      });
      expect(suppressed.alerted).toBe(false);
      expect(suppressed.suppressedByCooldown).toBe(true);
      expect(auditRecord).toHaveBeenCalledTimes(1);

      // After 31 minutes cooldown expires, a fresh breach alerts again
      now += 31 * 60 * 1000;
      const reAlerted = await service.recordDownloadAndInspect({
        actorUserId: "user-1",
        fileCount: 20,
        totalBytes: 2048,
        source: "archive_bundle",
        targetLabel: "项目档案-XM001.zip"
      });
      expect(reAlerted.alerted).toBe(true);
      expect(auditRecord).toHaveBeenCalledTimes(2);
    } finally {
      global.fetch = originalFetch;
    }
  });

  it("triggers on byte-volume threshold (>= 100 MiB) and evicts old sliding-window entries", async () => {
    let now = Date.parse("2026-12-10T10:00:00.000Z");
    const auditRecord = jest.fn().mockResolvedValue({ id: "sec-audit-bytes" });
    const service = new DownloadAnomalyMonitorService(
      { user: { findUnique: jest.fn().mockResolvedValue({ name: "王财务" }) } } as never,
      { record: auditRecord } as never,
      undefined,
      () => now,
      () => ({
        DLP_DOWNLOAD_WINDOW_MS: String(10 * 60 * 1000),
        DLP_DOWNLOAD_MAX_FILES: "20",
        DLP_DOWNLOAD_MAX_BYTES: String(100 * 1024 * 1024),
        DLP_DOWNLOAD_ALERT_COOLDOWN_MS: String(30 * 60 * 1000)
      })
    );

    const first = await service.recordDownloadAndInspect({
      actorUserId: "user-bytes",
      fileCount: 1,
      totalBytes: 60 * 1024 * 1024,
      source: "archive_bundle"
    });
    expect(first.alerted).toBe(false);

    // Advance 11 minutes -> first 60 MiB falls outside the 10 min window
    now += 11 * 60 * 1000;
    const second = await service.recordDownloadAndInspect({
      actorUserId: "user-bytes",
      fileCount: 1,
      totalBytes: 60 * 1024 * 1024,
      source: "archive_bundle"
    });
    expect(second.alerted).toBe(false);
    expect(second.windowTotalBytes).toBe(60 * 1024 * 1024);

    // 1 minute later another 50 MiB breaches 100 MiB total
    now += 60 * 1000;
    const third = await service.recordDownloadAndInspect({
      actorUserId: "user-bytes",
      fileCount: 1,
      totalBytes: 50 * 1024 * 1024,
      source: "archive_bundle"
    });
    expect(third.alerted).toBe(true);
    expect(third.reason).toContain("MB");
    expect(auditRecord).toHaveBeenCalledTimes(1);
  });

  it("caps tracked user map size (bounded memory) and fails safely if alert channels throw", async () => {
    let now = Date.parse("2026-12-10T10:00:00.000Z");
    const originalFetch = global.fetch;
    global.fetch = jest.fn().mockRejectedValue(new Error("network down")) as unknown as typeof fetch;

    const service = new DownloadAnomalyMonitorService(
      {} as never,
      { record: jest.fn().mockRejectedValue(new Error("db hiccup")) } as never,
      { available: () => true, sendOverdue: jest.fn().mockRejectedValue(new Error("sms down")) } as never,
      () => now,
      () => ({
        DLP_DOWNLOAD_MAX_FILES: "1",
        DLP_DOWNLOAD_TRACKER_MAX_USERS: "10",
        SECURITY_ALERT_WEBHOOK_URL: "https://hooks.example.test/fail",
        ALERT_EMAIL_TO: "boss@example.test",
        SMTP_USER: "bot@example.test",
        SMTP_PASSWORD: "secret"
      }),
      jest.fn().mockRejectedValue(new Error("smtp down"))
    );

    try {
      for (let i = 0; i < 25; i++) {
        now += 1000;
        const result = await service.recordDownloadAndInspect({
          actorUserId: `user-${i}`,
          actorName: `员工${i}`,
          fileCount: 1,
          totalBytes: 512,
          source: "file_download"
        });
        expect(result.alerted).toBe(true);
        expect(result.channelsNotified).toEqual([]);
      }
      expect(service.getTrackedUserCount()).toBeLessThanOrEqual(10);
    } finally {
      global.fetch = originalFetch;
    }
  });
});
