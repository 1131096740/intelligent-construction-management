import { EventEmitter } from "node:events";
import { access, mkdir, mkdtemp, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Logger, ServiceUnavailableException } from "@nestjs/common";
import { PDFDocument } from "pdf-lib";
import sharpModule = require("sharp");
import { ContractHtmlPdfService } from "../contract-html-document/contract-html-pdf.service";
import {
  cleanupStaleChromiumTmpDirs,
  DEFAULT_CHROMIUM_LAUNCH_TIMEOUT_MS,
  DEFAULT_CHROMIUM_PDF_PRINT_TIMEOUT_MS,
  DEFAULT_CHROMIUM_RENDER_TIMEOUT_MS,
  MAX_CHROMIUM_LAUNCH_TIMEOUT_MS,
  MAX_CHROMIUM_RENDER_TIMEOUT_MS,
  MIN_CHROMIUM_LAUNCH_TIMEOUT_MS,
  MIN_CHROMIUM_RENDER_TIMEOUT_MS,
  resolveChromiumLaunchTimeoutMs,
  resolveChromiumRenderTimeoutMs,
  SharedChromiumPool,
  SharedChromiumService,
  type SharedChromiumBrowser,
  type SharedChromiumContext,
  type SharedChromiumLauncher
} from "./shared-chromium.service";

const sharp = sharpModule as unknown as typeof import("sharp").default;

function createFakeBrowser() {
  const emitter = new EventEmitter();
  let connected = true;
  const close = jest.fn(async () => {
    connected = false;
  });
  const contextClose = jest.fn(async () => undefined);
  const newContext = jest.fn(async () => ({
    close: contextClose,
    newPage: jest.fn()
  }) as unknown as SharedChromiumContext);

  const browser = Object.assign(emitter, {
    isConnected: () => connected,
    close,
    newContext,
    disconnect: () => {
      connected = false;
      emitter.emit("disconnected");
    }
  });
  return { browser: browser as unknown as SharedChromiumBrowser & { disconnect(): void }, close, newContext, contextClose };
}

describe("SharedChromiumPool and pdf-lib image appendix fast path", () => {
  it("lazy-launches a single shared Chromium, serializes renders (max=1), and reuses the browser", async () => {
    const fake = createFakeBrowser();
    const launcher: SharedChromiumLauncher = {
      findExecutable: jest.fn().mockResolvedValue("/usr/bin/chromium"),
      launch: jest.fn().mockResolvedValue(fake.browser)
    };
    const pool = new SharedChromiumPool({
      launcher,
      maxConcurrency: 1,
      idleReapMs: 60_000,
      cleanupStaleTempOnLifecycle: false
    });

    expect(pool.stats().launchCount).toBe(0);

    let overlap = 0;
    let maxOverlap = 0;
    const render = () =>
      pool.withContext(async () => {
        overlap += 1;
        maxOverlap = Math.max(maxOverlap, overlap);
        await new Promise((r) => setTimeout(r, 20));
        overlap -= 1;
        return "ok";
      });

    const results = await Promise.all([render(), render(), render()]);
    expect(results).toEqual(["ok", "ok", "ok"]);
    expect(maxOverlap).toBe(1);
    expect(launcher.launch).toHaveBeenCalledTimes(1);
    expect(launcher.launch).toHaveBeenCalledWith(
      expect.objectContaining({
        args: expect.arrayContaining(["--disable-dev-shm-usage", "--disable-gpu"])
      })
    );
    expect(pool.stats().connected).toBe(true);
    expect(pool.stats().rendersSinceLaunch).toBe(3);

    await pool.close();
    expect(fake.close).toHaveBeenCalledTimes(1);
    expect(pool.stats().connected).toBe(false);
  });

  it("auto-reaps idle Chromium after inactivity and relaunches on next demand", async () => {
    const first = createFakeBrowser();
    const second = createFakeBrowser();
    const launcher: SharedChromiumLauncher = {
      findExecutable: jest.fn().mockResolvedValue("/usr/bin/chromium"),
      launch: jest.fn().mockResolvedValueOnce(first.browser).mockResolvedValueOnce(second.browser)
    };
    const pool = new SharedChromiumPool({
      launcher,
      idleReapMs: 40,
      cleanupStaleTempOnLifecycle: false
    });

    await pool.withContext(async () => "first");
    expect(pool.stats().connected).toBe(true);

    await new Promise((r) => setTimeout(r, 90));
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(pool.stats().connected).toBe(false);

    await pool.withContext(async () => "second");
    expect(launcher.launch).toHaveBeenCalledTimes(2);
    expect(pool.stats().connected).toBe(true);

    await pool.close();
  });

  it("auto-recovers transparently when Chromium crashes or disconnects", async () => {
    const crashed = createFakeBrowser();
    const healthy = createFakeBrowser();
    const launcher: SharedChromiumLauncher = {
      findExecutable: jest.fn().mockResolvedValue("/usr/bin/chromium"),
      launch: jest.fn().mockResolvedValueOnce(crashed.browser).mockResolvedValueOnce(healthy.browser)
    };
    const pool = new SharedChromiumPool({
      launcher,
      idleReapMs: 60_000,
      cleanupStaleTempOnLifecycle: false
    });

    await pool.withContext(async () => "before-crash");
    crashed.browser.disconnect();
    expect(pool.stats().connected).toBe(false);

    await expect(pool.withContext(async () => "after-crash")).resolves.toBe("after-crash");
    expect(launcher.launch).toHaveBeenCalledTimes(2);

    // Also recycles when render callback throws an unexpected error
    const third = createFakeBrowser();
    (launcher.launch as jest.Mock).mockResolvedValueOnce(third.browser);
    await expect(
      pool.withContext(async () => {
        throw new Error("Target page crashed");
      })
    ).rejects.toThrow("Target page crashed");
    expect(healthy.close).toHaveBeenCalledTimes(1);

    await expect(pool.withContext(async () => "recovered")).resolves.toBe("recovered");
    expect(launcher.launch).toHaveBeenCalledTimes(3);
    await pool.close();
  });

  it("recycles Chromium after maxRendersPerBrowser renders and rejects new renders after permanent shutdown", async () => {
    const first = createFakeBrowser();
    const second = createFakeBrowser();
    const launcher: SharedChromiumLauncher = {
      findExecutable: jest.fn().mockResolvedValue("/usr/bin/chromium"),
      launch: jest.fn().mockResolvedValueOnce(first.browser).mockResolvedValueOnce(second.browser)
    };
    const pool = new SharedChromiumPool({
      launcher,
      maxRendersPerBrowser: 2,
      idleReapMs: 60_000,
      cleanupStaleTempOnLifecycle: false
    });

    await pool.withContext(async () => 1);
    expect(first.close).not.toHaveBeenCalled();
    await pool.withContext(async () => 2);
    expect(first.close).toHaveBeenCalledTimes(1);

    await pool.withContext(async () => 3);
    expect(launcher.launch).toHaveBeenCalledTimes(2);

    await pool.close({ permanent: true });
    await expect(pool.withContext(async () => 4)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it("embeds JPEG and PNG image appendices via pdf-lib directly without opening additional Chromium pages", async () => {
    const basePdf = await PDFDocument.create();
    basePdf.addPage([595.28, 841.89]);
    const baseBytes = Buffer.from(await basePdf.save());

    const newPageSpy = jest.fn(async () => ({
      route: jest.fn().mockResolvedValue(undefined),
      setContent: jest.fn().mockResolvedValue(undefined),
      pdf: jest.fn().mockResolvedValue(baseBytes),
      close: jest.fn().mockResolvedValue(undefined)
    }));
    const fakeBrowser = {
      isConnected: () => true,
      close: jest.fn().mockResolvedValue(undefined),
      on: jest.fn(),
      newContext: jest.fn().mockResolvedValue({
        newPage: newPageSpy,
        close: jest.fn().mockResolvedValue(undefined)
      })
    } as unknown as SharedChromiumBrowser;

    const pool = new SharedChromiumPool({
      launcher: {
        findExecutable: jest.fn().mockResolvedValue("/usr/bin/chromium"),
        launch: jest.fn().mockResolvedValue(fakeBrowser)
      },
      idleReapMs: 60_000,
      cleanupStaleTempOnLifecycle: false
    });

    const service = new ContractHtmlPdfService({ pool } as unknown as SharedChromiumService);
    const landscapePng = await sharp({
      create: { width: 400, height: 200, channels: 3, background: { r: 20, g: 100, b: 180 } }
    }).png().toBuffer();
    const portraitJpg = await sharp({
      create: { width: 200, height: 400, channels: 3, background: { r: 180, g: 90, b: 40 } }
    }).jpeg().toBuffer();

    const output = await service.render("<h1>测试合同</h1><p>正文内容</p>", [
      { originalName: "横版执照.png", mimeType: "image/png", buffer: landscapePng },
      { originalName: "竖版资质.jpg", mimeType: "image/jpeg", buffer: portraitJpg }
    ]);

    // Chromium newPage() was called ONLY ONCE (for the HTML body), ZERO times for the 2 images!
    expect(newPageSpy).toHaveBeenCalledTimes(1);

    const parsed = await PDFDocument.load(output);
    expect(parsed.getPageCount()).toBe(3);
    // Page 1 (index 1): landscape A4
    expect(parsed.getPage(1).getWidth()).toBeCloseTo(841.89, 0);
    expect(parsed.getPage(1).getHeight()).toBeCloseTo(595.28, 0);
    // Page 2 (index 2): portrait A4
    expect(parsed.getPage(2).getWidth()).toBeCloseTo(595.28, 0);
    expect(parsed.getPage(2).getHeight()).toBeCloseTo(841.89, 0);

    await pool.close();
  });

  it("allows lazy re-launch after non-permanent close/app.close(), seals on permanent signal shutdown, and closes mid-launch browser on shutdown", async () => {
    const first = createFakeBrowser();
    const second = createFakeBrowser();
    let resolveMidLaunch!: (browser: SharedChromiumBrowser) => void;
    let markMidLaunchStarted!: () => void;
    const midLaunchStarted = new Promise<void>((resolve) => {
      markMidLaunchStarted = resolve;
    });
    const midLaunchBrowser = createFakeBrowser();
    const launch = jest
      .fn()
      .mockResolvedValueOnce(first.browser)
      .mockResolvedValueOnce(second.browser)
      .mockImplementationOnce(
        () =>
          new Promise<SharedChromiumBrowser>((resolve) => {
            resolveMidLaunch = resolve;
            markMidLaunchStarted();
          })
      );

    const pool = new SharedChromiumPool({
      launcher: { findExecutable: jest.fn().mockResolvedValue("/usr/bin/chromium"), launch },
      idleReapMs: 60_000,
      cleanupStaleTempOnLifecycle: false
    });

    await pool.withContext(async () => "first-ok");
    // Non-permanent close (as triggered by normal app.close() without OS signal)
    await pool.close({ permanent: false });
    expect(pool.stats().closing).toBe(false);

    // Must NOT be bricked: lazily launches again cleanly
    await expect(pool.withContext(async () => "second-ok")).resolves.toBe("second-ok");
    expect(launch).toHaveBeenCalledTimes(2);
    await pool.close({ permanent: false });

    // Start a 3rd launch and trigger permanent shutdown mid-launch
    const pendingRender = pool.withContext(async () => "never");
    await midLaunchStarted;
    await pool.close({ permanent: true });
    resolveMidLaunch(midLaunchBrowser.browser);

    await expect(pendingRender).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(midLaunchBrowser.close).toHaveBeenCalledTimes(1);

    // Explicit reopen() restores pool usability
    pool.reopen();
    expect(pool.stats().closing).toBe(false);
  });

  it("preserves fresh Blue-Green sibling Chromium temp dirs and only removes stale dirs older than minAgeMs", async () => {
    const root = await mkdtemp(join(tmpdir(), "jg-chromium-tmp-test-"));
    try {
      const freshDir = join(root, "org.chromium.Chromium.fresh123");
      const staleDir = join(root, "org.chromium.Chromium.stale456");
      const stalePlaywright = join(root, "playwright_chromiumdev_profile-old789");
      const unrelated = join(root, "unrelated-dir");
      await Promise.all([
        mkdir(freshDir),
        mkdir(staleDir),
        mkdir(stalePlaywright),
        mkdir(unrelated)
      ]);
      const nowMs = Date.now();
      const oldDate = new Date(nowMs - 20 * 60 * 1_000);
      await utimes(staleDir, oldDate, oldDate);
      await utimes(stalePlaywright, oldDate, oldDate);

      const removed = await cleanupStaleChromiumTmpDirs(new Logger("Test"), {
        tmpRoot: root,
        minAgeMs: 10 * 60 * 1_000,
        nowMs
      });

      expect(removed.sort()).toEqual([
        "org.chromium.Chromium.stale456",
        "playwright_chromiumdev_profile-old789"
      ]);
      await expect(access(freshDir)).resolves.toBeUndefined();
      await expect(access(unrelated)).resolves.toBeUndefined();
      await expect(access(staleDir)).rejects.toMatchObject({ code: "ENOENT" });
      await expect(access(stalePlaywright)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("SharedChromiumService passes permanent=false on signal-less app.close() and permanent=true on SIGTERM", async () => {
    const svc = new SharedChromiumService();
    const closeSpy = jest.spyOn(svc.pool, "close").mockResolvedValue(undefined);
    const reopenSpy = jest.spyOn(svc.pool, "reopen").mockImplementation(() => undefined);
    try {
      svc.onModuleInit();
      expect(reopenSpy).toHaveBeenCalledTimes(1);

      await svc.onApplicationShutdown(undefined);
      expect(closeSpy).toHaveBeenLastCalledWith({ permanent: false });

      await svc.onApplicationShutdown("SIGTERM");
      expect(closeSpy).toHaveBeenLastCalledWith({ permanent: true });
    } finally {
      closeSpy.mockRestore();
      reopenSpy.mockRestore();
    }
  });

  it("parses, falls back, and clamps PDF_CHROMIUM_LAUNCH_TIMEOUT_MS and PDF_CHROMIUM_RENDER_TIMEOUT_MS safely", () => {
    expect(resolveChromiumLaunchTimeoutMs(undefined)).toBe(DEFAULT_CHROMIUM_LAUNCH_TIMEOUT_MS);
    expect(resolveChromiumLaunchTimeoutMs("")).toBe(DEFAULT_CHROMIUM_LAUNCH_TIMEOUT_MS);
    expect(resolveChromiumLaunchTimeoutMs("   ")).toBe(DEFAULT_CHROMIUM_LAUNCH_TIMEOUT_MS);
    expect(resolveChromiumLaunchTimeoutMs("abc")).toBe(DEFAULT_CHROMIUM_LAUNCH_TIMEOUT_MS);
    expect(resolveChromiumLaunchTimeoutMs("0")).toBe(DEFAULT_CHROMIUM_LAUNCH_TIMEOUT_MS);
    expect(resolveChromiumLaunchTimeoutMs("-5000")).toBe(DEFAULT_CHROMIUM_LAUNCH_TIMEOUT_MS);
    expect(resolveChromiumLaunchTimeoutMs("45000.5")).toBe(DEFAULT_CHROMIUM_LAUNCH_TIMEOUT_MS);
    expect(resolveChromiumLaunchTimeoutMs("90000")).toBe(90_000);
    expect(resolveChromiumLaunchTimeoutMs("5000")).toBe(MIN_CHROMIUM_LAUNCH_TIMEOUT_MS);
    expect(resolveChromiumLaunchTimeoutMs("999999")).toBe(MAX_CHROMIUM_LAUNCH_TIMEOUT_MS);

    expect(resolveChromiumRenderTimeoutMs(undefined)).toBe(DEFAULT_CHROMIUM_RENDER_TIMEOUT_MS);
    expect(resolveChromiumRenderTimeoutMs(undefined, DEFAULT_CHROMIUM_PDF_PRINT_TIMEOUT_MS)).toBe(
      DEFAULT_CHROMIUM_PDF_PRINT_TIMEOUT_MS
    );
    expect(resolveChromiumRenderTimeoutMs("bad", DEFAULT_CHROMIUM_PDF_PRINT_TIMEOUT_MS)).toBe(
      DEFAULT_CHROMIUM_PDF_PRINT_TIMEOUT_MS
    );
    expect(resolveChromiumRenderTimeoutMs("-1", DEFAULT_CHROMIUM_RENDER_TIMEOUT_MS)).toBe(
      DEFAULT_CHROMIUM_RENDER_TIMEOUT_MS
    );
    expect(resolveChromiumRenderTimeoutMs("60000")).toBe(60_000);
    expect(resolveChromiumRenderTimeoutMs("1000")).toBe(MIN_CHROMIUM_RENDER_TIMEOUT_MS);
    expect(resolveChromiumRenderTimeoutMs("999999")).toBe(MAX_CHROMIUM_RENDER_TIMEOUT_MS);
  });

  it("forwards bounded PDF_CHROMIUM_LAUNCH_TIMEOUT_MS to launcher.launch and preserves default 30s and explicit option override", async () => {
    const previous = process.env.PDF_CHROMIUM_LAUNCH_TIMEOUT_MS;
    try {
      delete process.env.PDF_CHROMIUM_LAUNCH_TIMEOUT_MS;
      const defaultLaunch = jest.fn().mockResolvedValue(createFakeBrowser().browser);
      const defaultPool = new SharedChromiumPool({
        launcher: { findExecutable: jest.fn().mockResolvedValue("/usr/bin/chromium"), launch: defaultLaunch },
        idleReapMs: 60_000,
        cleanupStaleTempOnLifecycle: false
      });
      await defaultPool.withContext(async () => "ok");
      expect(defaultLaunch).toHaveBeenCalledWith(expect.objectContaining({ timeout: 30_000 }));
      await defaultPool.close();

      process.env.PDF_CHROMIUM_LAUNCH_TIMEOUT_MS = "90000";
      const envLaunch = jest.fn().mockResolvedValue(createFakeBrowser().browser);
      const envPool = new SharedChromiumPool({
        launcher: { findExecutable: jest.fn().mockResolvedValue("/usr/bin/chromium"), launch: envLaunch },
        idleReapMs: 60_000,
        cleanupStaleTempOnLifecycle: false
      });
      await envPool.withContext(async () => "ok");
      expect(envLaunch).toHaveBeenCalledWith(expect.objectContaining({ timeout: 90_000 }));
      await envPool.close();

      process.env.PDF_CHROMIUM_LAUNCH_TIMEOUT_MS = "999999";
      const clampedLaunch = jest.fn().mockResolvedValue(createFakeBrowser().browser);
      const clampedPool = new SharedChromiumPool({
        launcher: { findExecutable: jest.fn().mockResolvedValue("/usr/bin/chromium"), launch: clampedLaunch },
        idleReapMs: 60_000,
        cleanupStaleTempOnLifecycle: false
      });
      await clampedPool.withContext(async () => "ok");
      expect(clampedLaunch).toHaveBeenCalledWith(
        expect.objectContaining({ timeout: MAX_CHROMIUM_LAUNCH_TIMEOUT_MS })
      );
      await clampedPool.close();

      process.env.PDF_CHROMIUM_LAUNCH_TIMEOUT_MS = "invalid";
      const fallbackLaunch = jest.fn().mockResolvedValue(createFakeBrowser().browser);
      const fallbackPool = new SharedChromiumPool({
        launcher: { findExecutable: jest.fn().mockResolvedValue("/usr/bin/chromium"), launch: fallbackLaunch },
        idleReapMs: 60_000,
        cleanupStaleTempOnLifecycle: false
      });
      await fallbackPool.withContext(async () => "ok");
      expect(fallbackLaunch).toHaveBeenCalledWith(
        expect.objectContaining({ timeout: DEFAULT_CHROMIUM_LAUNCH_TIMEOUT_MS })
      );
      await fallbackPool.close();

      process.env.PDF_CHROMIUM_LAUNCH_TIMEOUT_MS = "90000";
      const explicitLaunch = jest.fn().mockResolvedValue(createFakeBrowser().browser);
      const explicitPool = new SharedChromiumPool({
        launcher: { findExecutable: jest.fn().mockResolvedValue("/usr/bin/chromium"), launch: explicitLaunch },
        launchTimeoutMs: 45_000,
        idleReapMs: 60_000,
        cleanupStaleTempOnLifecycle: false
      });
      await explicitPool.withContext(async () => "ok");
      expect(explicitLaunch).toHaveBeenCalledWith(expect.objectContaining({ timeout: 45_000 }));
      await explicitPool.close();
    } finally {
      if (previous === undefined) {
        delete process.env.PDF_CHROMIUM_LAUNCH_TIMEOUT_MS;
      } else {
        process.env.PDF_CHROMIUM_LAUNCH_TIMEOUT_MS = previous;
      }
    }
  });
});
