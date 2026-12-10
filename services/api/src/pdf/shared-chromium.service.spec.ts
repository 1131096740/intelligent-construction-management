import { EventEmitter } from "node:events";
import { ServiceUnavailableException } from "@nestjs/common";
import { PDFDocument } from "pdf-lib";
import type { Browser, BrowserContext } from "playwright-core";
import sharpModule = require("sharp");
import { ContractHtmlPdfService } from "../contract-html-document/contract-html-pdf.service";
import {
  SharedChromiumPool,
  type SharedChromiumLauncher,
  type SharedChromiumService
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
  }) as unknown as BrowserContext);

  const browser = Object.assign(emitter, {
    isConnected: () => connected,
    close,
    newContext,
    disconnect: () => {
      connected = false;
      emitter.emit("disconnected");
    }
  });
  return { browser: browser as unknown as Browser & { disconnect(): void }, close, newContext, contextClose };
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
    } as unknown as Browser;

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
});
