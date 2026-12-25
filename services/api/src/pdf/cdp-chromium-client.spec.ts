import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { access, mkdtemp, readdir, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { PDFDocument } from "pdf-lib";
import {
  buildCdpPrintToPdfParams,
  buildChromiumLaunchArgs,
  CdpChromiumBrowser,
  CdpConnection,
  convertPrintParameterToInches,
  findSharedChromiumExecutable,
  launchCdpChromium,
  type CdpWebSocketLike,
  type CdpWebSocketMessageEvent
} from "./cdp-chromium-client";
import { SharedChromiumPool } from "./shared-chromium.service";
import { renderCounterpartyStatementPdf } from "../statements/counterparty-statement-pdf";
import type { CounterpartyStatementReadModel } from "../statements/counterparty-statement.service";
import { pdfPublicTextItems } from "../approval/approval-pdf-text.test-support";

class FakeWebSocket implements CdpWebSocketLike {
  readyState = 0;
  readonly sent: string[] = [];
  closed = false;
  private readonly listeners = new Map<string, Array<(event?: unknown) => void>>();

  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "message", listener: (event: CdpWebSocketMessageEvent) => void): void;
  addEventListener(type: "close", listener: () => void): void;
  addEventListener(type: "error", listener: (event: unknown) => void): void;
  addEventListener(
    type: string,
    listener:
      | (() => void)
      | ((event: CdpWebSocketMessageEvent) => void)
      | ((event: unknown) => void)
  ): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener as (event?: unknown) => void);
    this.listeners.set(type, list);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    this.emit("close");
  }

  triggerOpen(): void {
    this.readyState = 1;
    this.emit("open");
  }

  triggerMessage(payload: unknown): void {
    this.emit("message", { data: typeof payload === "string" ? payload : JSON.stringify(payload) });
  }

  triggerError(err: unknown = new Error("socket error")): void {
    this.readyState = 3;
    this.emit("error", err);
  }

  private emit(type: string, event?: unknown): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(event);
    }
  }
}

function createFakeChildProcess() {
  const emitter = new EventEmitter();
  const stderr = new PassThrough();
  const kill = jest.fn((signal?: NodeJS.Signals | number) => {
    child.signalCode = typeof signal === "string" ? signal : "SIGKILL";
    setImmediate(() => emitter.emit("exit", null, child.signalCode));
    return true;
  });
  const child = Object.assign(emitter, {
    stderr,
    pid: 999999,
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    kill
  });
  return child as unknown as ChildProcess & {
    stderr: PassThrough;
    exitCode: number | null;
    signalCode: NodeJS.Signals | null;
    kill: jest.Mock;
  };
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("cdp-chromium-client unit tests", () => {
  it("converts CSS print dimensions accurately to inches and validates invalid inputs", () => {
    expect(convertPrintParameterToInches(undefined)).toBeUndefined();
    expect(convertPrintParameterToInches("")).toBeUndefined();
    expect(convertPrintParameterToInches("1in")).toBeCloseTo(1, 6);
    expect(convertPrintParameterToInches("96px")).toBeCloseTo(1, 6);
    expect(convertPrintParameterToInches(96)).toBeCloseTo(1, 6);
    expect(convertPrintParameterToInches("72pt")).toBeCloseTo(1, 6);
    expect(convertPrintParameterToInches("2.54cm")).toBeCloseTo(1, 6);
    expect(convertPrintParameterToInches("25.4mm")).toBeCloseTo(1, 6);
    expect(convertPrintParameterToInches("12mm")).toBeCloseTo(12 / 25.4, 6);
    expect(convertPrintParameterToInches("0")).toBe(0);
    expect(() => convertPrintParameterToInches("10em")).toThrow("不支持的打印尺寸单位");
    expect(() => convertPrintParameterToInches("not-a-number")).toThrow("无法解析打印尺寸参数");
    expect(() => convertPrintParameterToInches(Number.NaN)).toThrow("无效的打印尺寸数值");
  });

  it("maps Playwright-compatible pdf options to CDP Page.printToPDF params", () => {
    expect(buildCdpPrintToPdfParams()).toEqual({
      transferMode: "ReturnAsBase64",
      landscape: false,
      displayHeaderFooter: false,
      headerTemplate: "",
      footerTemplate: "",
      printBackground: false,
      scale: 1,
      paperWidth: 8.5,
      paperHeight: 11,
      marginTop: 0,
      marginBottom: 0,
      marginLeft: 0,
      marginRight: 0,
      pageRanges: "",
      preferCSSPageSize: false,
      generateTaggedPDF: false,
      generateDocumentOutline: false
    });

    const a4Params = buildCdpPrintToPdfParams({
      format: "A4",
      preferCSSPageSize: true,
      printBackground: true,
      scale: 0.85,
      landscape: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: "<div>footer</div>",
      margin: { top: "11mm", right: "12mm", bottom: "14mm", left: "12mm" }
    });
    expect(a4Params).toMatchObject({
      paperWidth: 8.27,
      paperHeight: 11.7,
      preferCSSPageSize: true,
      printBackground: true,
      scale: 0.85,
      landscape: true,
      displayHeaderFooter: true,
      headerTemplate: "<span></span>",
      footerTemplate: "<div>footer</div>"
    });
    expect(a4Params.marginTop).toBeCloseTo(11 / 25.4, 6);
    expect(a4Params.marginBottom).toBeCloseTo(14 / 25.4, 6);
    expect(a4Params.marginLeft).toBeCloseTo(12 / 25.4, 6);
    expect(a4Params.marginRight).toBeCloseTo(12 / 25.4, 6);

    const customSize = buildCdpPrintToPdfParams({ width: "595.28pt", height: "419.53pt" });
    expect(customSize.paperWidth).toBeCloseTo(595.28 / 72, 4);
    expect(customSize.paperHeight).toBeCloseTo(419.53 / 72, 4);

    expect(() => buildCdpPrintToPdfParams({ format: "B99" })).toThrow("不支持的纸张规格");
  });

  it("builds correct launch args for full chrome vs headless shell and Linux sandbox", () => {
    const macFull = buildChromiumLaunchArgs(
      "/Users/test/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
      "/tmp/org.chromium.jiangkong-abc",
      ["--disable-gpu", "--custom-flag"],
      "darwin"
    );
    expect(macFull).toContain("--headless=new");
    expect(macFull).not.toContain("--headless");
    expect(macFull).not.toContain("--no-sandbox");
    expect(macFull).toContain("--remote-debugging-port=0");
    expect(macFull).toContain("--user-data-dir=/tmp/org.chromium.jiangkong-abc");
    expect(macFull).toContain("--custom-flag");
    expect(macFull.filter((arg) => arg === "--disable-gpu")).toHaveLength(1);

    const linuxHeadlessShell = buildChromiumLaunchArgs(
      "/root/.cache/ms-playwright/chromium_headless_shell-1255/chrome-headless-shell-linux64/chrome-headless-shell",
      "/tmp/org.chromium.jiangkong-xyz",
      [],
      "linux"
    );
    expect(linuxHeadlessShell).toContain("--headless");
    expect(linuxHeadlessShell).not.toContain("--headless=new");
    expect(linuxHeadlessShell).toContain("--no-sandbox");
  });

  it("discovers Chromium executables in priority order: CHROME_EXECUTABLE_PATH -> newest ms-playwright -> system paths", async () => {
    const existing = new Set([
      "/custom/chrome",
      "/home/ci/.cache/ms-playwright/chromium-1200/chrome-linux64/chrome",
      "/home/ci/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome",
      "/home/ci/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell",
      "/usr/bin/chromium"
    ]);
    const checkExecutable = async (p: string) => existing.has(p);
    const listDir = async (dir: string) =>
      dir === "/home/ci/.cache/ms-playwright"
        ? ["chromium-1200", "chromium-1255", "chromium_headless_shell-1260", "ffmpeg-1013"]
        : [];

    // 1. Explicit CHROME_EXECUTABLE_PATH wins
    await expect(
      findSharedChromiumExecutable({
        env: { CHROME_EXECUTABLE_PATH: "/custom/chrome" },
        homeDir: "/home/ci",
        platform: "linux",
        checkExecutable,
        listDir
      })
    ).resolves.toBe("/custom/chrome");

    // 2. Highest revision full chromium wins over lower revision and over headless_shell
    await expect(
      findSharedChromiumExecutable({
        env: {},
        homeDir: "/home/ci",
        platform: "linux",
        checkExecutable,
        listDir
      })
    ).resolves.toBe("/home/ci/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome");

    // 3. Falls back to headless_shell when full chromium is absent
    existing.delete("/home/ci/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome");
    existing.delete("/home/ci/.cache/ms-playwright/chromium-1200/chrome-linux64/chrome");
    await expect(
      findSharedChromiumExecutable({
        env: {},
        homeDir: "/home/ci",
        platform: "linux",
        checkExecutable,
        listDir
      })
    ).resolves.toBe(
      "/home/ci/.cache/ms-playwright/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell"
    );

    // 4. Falls back to system path when playwright cache is empty
    await expect(
      findSharedChromiumExecutable({
        env: {},
        homeDir: "/home/ci",
        platform: "linux",
        checkExecutable,
        listDir: async () => []
      })
    ).resolves.toBe("/usr/bin/chromium");

    // 5. Returns null when nothing is executable
    await expect(
      findSharedChromiumExecutable({
        env: {},
        homeDir: "/home/ci",
        platform: "linux",
        checkExecutable: async () => false,
        listDir: async () => []
      })
    ).resolves.toBeNull();
  });

  it("multiplexes CDP JSON-RPC commands/events and rejects pending commands on disconnect or timeout", async () => {
    const ws = new FakeWebSocket();
    ws.triggerOpen();
    const conn = new CdpConnection(ws);
    expect(conn.isConnected()).toBe(true);

    const events: Record<string, unknown>[] = [];
    const off = conn.onEvent("sess-1", "Page.loadEventFired", (params) => events.push(params));

    const p1 = conn.send<{ ok: boolean }>("Page.enable", {}, "sess-1");
    const p2 = conn.send("Page.fail", {}, "sess-1");
    const pTimeout = conn.send("Page.slow", {}, "sess-1", 30);

    expect(ws.sent).toHaveLength(3);
    const req1 = JSON.parse(ws.sent[0]) as { id: number; sessionId: string; method: string };
    const req2 = JSON.parse(ws.sent[1]) as { id: number };
    expect(req1).toMatchObject({ sessionId: "sess-1", method: "Page.enable" });

    ws.triggerMessage({ id: req1.id, result: { ok: true } });
    ws.triggerMessage({ id: req2.id, error: { code: -32000, message: "boom" } });
    ws.triggerMessage({ method: "Page.loadEventFired", sessionId: "sess-1", params: { timestamp: 123 } });
    ws.triggerMessage({ method: "Page.loadEventFired", sessionId: "sess-2", params: { timestamp: 456 } });

    await expect(p1).resolves.toEqual({ ok: true });
    await expect(p2).rejects.toThrow("CDP 指令 Page.fail 失败：boom");
    await expect(pTimeout).rejects.toThrow("执行超时");
    expect(events).toEqual([{ timestamp: 123 }]);

    off();
    const disconnectedSpy = jest.fn();
    conn.on("disconnected", disconnectedSpy);
    const pPending = conn.send("Target.createTarget", { url: "about:blank" });
    ws.close();

    await expect(pPending).rejects.toThrow("连接已关闭");
    expect(conn.isConnected()).toBe(false);
    expect(disconnectedSpy).toHaveBeenCalledTimes(1);
    await expect(conn.send("Page.enable")).rejects.toThrow("CDP 连接已关闭");
  });

  it("cleans up userDataDir and kills Chromium on launch timeout or early exit", async () => {
    const tempRoot = await mkdtemp(join(tmpdir(), "jg-cdp-launch-test-"));
    try {
      // 1. Early process exit before DevTools URL
      const earlyChild = createFakeChildProcess();
      const earlyLaunch = launchCdpChromium({
        executablePath: "/usr/bin/chromium",
        timeout: 1_000,
        args: [],
        tmpRoot: tempRoot,
        spawnProcess: (() => {
          setImmediate(() => {
            earlyChild.stderr.write("fatal: missing lib\n");
            earlyChild.exitCode = 1;
            earlyChild.emit("exit", 1, null);
          });
          return earlyChild;
        }) as unknown as typeof import("node:child_process").spawn
      });
      await expect(earlyLaunch).rejects.toThrow("missing lib");
      expect(await readdir(tempRoot)).toEqual([]);

      // 2. Launch timeout sends SIGKILL and deletes userDataDir
      const hungChild = createFakeChildProcess();
      const timedOutLaunch = launchCdpChromium({
        executablePath: "/usr/bin/chromium",
        timeout: 120,
        args: [],
        tmpRoot: tempRoot,
        spawnProcess: (() => hungChild) as unknown as typeof import("node:child_process").spawn
      });
      await expect(timedOutLaunch).rejects.toThrow("就绪超时");
      expect(hungChild.kill).toHaveBeenCalledWith("SIGKILL");
      expect(await readdir(tempRoot)).toEqual([]);
    } finally {
      await rm(tempRoot, { recursive: true, force: true });
    }
  });

  it("handles Fetch.requestPaused by allowing about:/data:, aborting matched routes, and failing closed on handler throw", async () => {
    const ws = new FakeWebSocket();
    ws.triggerOpen();
    const conn = new CdpConnection(ws);
    const child = createFakeChildProcess();
    const browser = new CdpChromiumBrowser(child, conn, join(tmpdir(), "nonexistent-cdp-test-dir"));

    const originalSend = ws.send.bind(ws);
    const calls: Array<{ id: number; method: string; params: Record<string, unknown>; sessionId?: string }> = [];
    ws.send = (raw: string) => {
      originalSend(raw);
      const parsed = JSON.parse(raw) as {
        id: number;
        method: string;
        params?: Record<string, unknown>;
        sessionId?: string;
      };
      calls.push({
        id: parsed.id,
        method: parsed.method,
        params: parsed.params ?? {},
        sessionId: parsed.sessionId
      });
      if (parsed.method === "Target.createBrowserContext") {
        ws.triggerMessage({ id: parsed.id, result: { browserContextId: "ctx-1" } });
      } else if (parsed.method === "Target.createTarget") {
        ws.triggerMessage({ id: parsed.id, result: { targetId: "tgt-1" } });
      } else if (parsed.method === "Target.attachToTarget") {
        ws.triggerMessage({ id: parsed.id, result: { sessionId: "sess-1" } });
      } else if (parsed.method === "Browser.close") {
        ws.triggerMessage({ id: parsed.id, result: {} });
        child.exitCode = 0;
        setImmediate(() => child.emit("exit", 0, null));
      } else {
        ws.triggerMessage({ id: parsed.id, result: {} });
      }
    };

    const context = await browser.newContext({ javaScriptEnabled: false, offline: true });
    const page = await context.newPage();

    let throwNext = false;
    await page.route("**/*", async (route) => {
      if (throwNext) {
        throw new Error("handler crash");
      }
      if (route.request().url().includes("allow-me")) {
        await route.continue();
        return;
      }
      await route.abort();
    });

    ws.triggerMessage({
      method: "Fetch.requestPaused",
      sessionId: "sess-1",
      params: { requestId: "r-data", request: { url: "data:image/png;base64,AA==" }, resourceType: "Image" }
    });
    ws.triggerMessage({
      method: "Fetch.requestPaused",
      sessionId: "sess-1",
      params: { requestId: "r-about", request: { url: "about:blank" }, resourceType: "Document" }
    });
    ws.triggerMessage({
      method: "Fetch.requestPaused",
      sessionId: "sess-1",
      params: { requestId: "r-block", request: { url: "https://evil.example/a.css" }, resourceType: "Stylesheet" }
    });
    ws.triggerMessage({
      method: "Fetch.requestPaused",
      sessionId: "sess-1",
      params: { requestId: "r-allow", request: { url: "https://internal.example/allow-me" }, resourceType: "Fetch" }
    });
    await new Promise((r) => setTimeout(r, 20));

    throwNext = true;
    ws.triggerMessage({
      method: "Fetch.requestPaused",
      sessionId: "sess-1",
      params: { requestId: "r-throw", request: { url: "https://evil.example/boom" }, resourceType: "Image" }
    });
    await new Promise((r) => setTimeout(r, 20));

    expect(calls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ method: "Emulation.setScriptExecutionDisabled", params: { value: true }, sessionId: "sess-1" }),
        expect.objectContaining({ method: "Network.emulateNetworkConditions", params: expect.objectContaining({ offline: true }), sessionId: "sess-1" }),
        expect.objectContaining({ method: "Fetch.continueRequest", params: { requestId: "r-data" }, sessionId: "sess-1" }),
        expect.objectContaining({ method: "Fetch.continueRequest", params: { requestId: "r-about" }, sessionId: "sess-1" }),
        expect.objectContaining({ method: "Fetch.failRequest", params: { requestId: "r-block", errorReason: "BlockedByClient" }, sessionId: "sess-1" }),
        expect.objectContaining({ method: "Fetch.continueRequest", params: { requestId: "r-allow" }, sessionId: "sess-1" }),
        expect.objectContaining({ method: "Fetch.failRequest", params: { requestId: "r-throw", errorReason: "BlockedByClient" }, sessionId: "sess-1" })
      ])
    );

    await context.close();
    await browser.close();
  });
});

describe("cdp-chromium-client real Chromium end-to-end verification", () => {
  jest.setTimeout(65_000);

  it("renders PDF via native CDP, blocks external network requests while allowing data: URIs, and leaves zero Chromium processes or temp dirs", async () => {
    const executablePath = await findSharedChromiumExecutable();
    expect(executablePath).toBeTruthy();

    const isolatedTmp = await mkdtemp(join(tmpdir(), "jg-cdp-e2e-tmp-"));
    let externalHits = 0;
    const server = createServer((_req, res) => {
      externalHits += 1;
      res.end("blocked");
    });

    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const png1x1 =
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=";

      const browser = await launchCdpChromium({
        executablePath: executablePath!,
        timeout: 30_000,
        args: ["--disable-dev-shm-usage", "--disable-gpu"],
        tmpRoot: isolatedTmp
      });

      const createdDirs = await readdir(isolatedTmp);
      expect(createdDirs).toHaveLength(1);
      expect(createdDirs[0]).toMatch(/^org\.chromium\.jiangkong-/u);
      const userDataDirPath = join(isolatedTmp, createdDirs[0]);
      const childPid = (browser as unknown as { child?: { pid?: number } }).child?.pid;
      expect(childPid).toBeGreaterThan(0);

      try {
        expect(browser.isConnected()).toBe(true);
        const context = await browser.newContext({
          javaScriptEnabled: false,
          serviceWorkers: "block",
          offline: true
        });
        try {
          const page = await context.newPage();
          try {
            await page.route("**/*", (route) => route.abort());
            await page.setContent(
              `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>@page { size: A4; margin: 12mm; }</style></head>
              <body>
                <h1>零依赖原生 CDP 测试文档</h1>
                <img src="${png1x1}" width="16" height="16" />
                <img src="${baseUrl}/leak.png" />
                <link rel="stylesheet" href="${baseUrl}/leak.css" />
                <script>fetch("${baseUrl}/leak-js");</script>
              </body></html>`,
              { waitUntil: "load", timeout: 20_000 }
            );
            const pdfBytes = await page.pdf({
              preferCSSPageSize: true,
              printBackground: true
            });
            expect(pdfBytes.subarray(0, 5).toString()).toBe("%PDF-");
            const pdf = await PDFDocument.load(pdfBytes);
            expect(pdf.getPageCount()).toBe(1);
            expect(pdf.getPage(0).getWidth()).toBeCloseTo(595.28, 0);
            expect(pdf.getPage(0).getHeight()).toBeCloseTo(841.89, 0);
            expect(externalHits).toBe(0);
          } finally {
            await page.close();
          }
        } finally {
          await context.close();
        }
      } finally {
        await browser.close();
      }

      expect(browser.isConnected()).toBe(false);
      await expect(access(userDataDirPath)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await readdir(isolatedTmp)).toEqual([]);
      if (childPid) {
        expect(isPidAlive(childPid)).toBe(false);
      }
    } finally {
      await rm(isolatedTmp, { recursive: true, force: true });
      if (server.listening) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }
  });

  it("recovers automatically in SharedChromiumPool when the real Chromium child process crashes (SIGKILL)", async () => {
    const pool = new SharedChromiumPool({
      idleReapMs: 60_000,
      cleanupStaleTempOnLifecycle: false
    });
    try {
      const renderSimple = () =>
        pool.withContext(async (context) => {
          const page = await context.newPage();
          try {
            await page.route("**/*", (route) => route.abort());
            await page.setContent("<!doctype html><html><body><p>崩溃恢复验证</p></body></html>", {
              waitUntil: "load",
              timeout: 20_000
            });
            return await page.pdf({ format: "A4", printBackground: true });
          } finally {
            await page.close();
          }
        });

      const firstPdf = await renderSimple();
      expect(firstPdf.subarray(0, 5).toString()).toBe("%PDF-");
      expect(pool.stats().launchCount).toBe(1);

      const firstBrowser = (pool as unknown as { browser?: { child?: ChildProcess } }).browser;
      const firstPid = firstBrowser?.child?.pid;
      expect(firstPid).toBeGreaterThan(0);

      // Simulate sudden Chromium OOM / SIGKILL crash
      firstBrowser?.child?.kill("SIGKILL");
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(pool.stats().connected).toBe(false);

      // Next render must transparently launch a fresh Chromium and succeed
      const secondPdf = await renderSimple();
      expect(secondPdf.subarray(0, 5).toString()).toBe("%PDF-");
      expect(pool.stats().launchCount).toBe(2);
      expect(pool.stats().connected).toBe(true);
    } finally {
      await pool.close();
      expect(pool.stats().connected).toBe(false);
    }
  });

  it("renders CounterpartyStatement PDF end-to-end with real Chromium (A4, displayHeaderFooter, margins, CJK text)", async () => {
    const pool = new SharedChromiumPool({
      idleReapMs: 60_000,
      cleanupStaleTempOnLifecycle: false
    });
    const statement: CounterpartyStatementReadModel = {
      statementNo: "DZ-20261225-001",
      asOfDate: "2026-12-25",
      generatedAt: "2026-12-25T10:00:00.000Z",
      projectId: "proj-e2e",
      projectName: "锦江示范项目",
      projectCode: "XM-2026-01",
      contractId: "contract-e2e",
      contractCode: "HT-2026-088",
      contractName: "锦江示范项目钢材采购合同",
      contractRelationship: "downstream",
      partyA: "四川建工建设有限公司",
      partyB: "成都兴源建材有限公司",
      basisNote: "按截至 2026-12-25 已生效结算及实际付款口径核对。",
      legalDeclarations: [],
      hasRetentionWithheld: true,
      summary: {
        baseContractAmountCents: "100000000",
        baseContractAmountYuan: "1000000.00",
        baseContractAmountDisplay: "1,000,000.00",
        supplementalTotalDeltaCents: "0",
        supplementalTotalDeltaYuan: "0.00",
        supplementalTotalDeltaDisplay: "0.00",
        effectiveContractAmountCents: "100000000",
        effectiveContractAmountYuan: "1000000.00",
        effectiveContractAmountDisplay: "1,000,000.00",
        remainingContractAmountCents: "40000000",
        remainingContractAmountYuan: "400000.00",
        remainingContractAmountDisplay: "400,000.00",
        cumulativeEffectiveSettlementCents: "80000000",
        cumulativeEffectiveSettlementYuan: "800000.00",
        cumulativeEffectiveSettlementDisplay: "800,000.00",
        retentionWithheldCents: "4000000",
        retentionWithheldYuan: "40000.00",
        retentionWithheldDisplay: "40,000.00",
        cumulativePayableCents: "76000000",
        cumulativePayableYuan: "760000.00",
        cumulativePayableDisplay: "760,000.00",
        cumulativePaidCents: "60000000",
        cumulativePaidYuan: "600000.00",
        cumulativePaidDisplay: "600,000.00",
        refundedCents: "0",
        refundedYuan: "0.00",
        refundedDisplay: "0.00",
        receivedInvoiceCents: "55000000",
        receivedInvoiceYuan: "550000.00",
        receivedInvoiceDisplay: "550,000.00",
        missingInvoiceCents: "5000000",
        missingInvoiceYuan: "50000.00",
        missingInvoiceDisplay: "50,000.00",
        unbilledSettledCents: "25000000",
        unbilledSettledYuan: "250000.00",
        unbilledSettledDisplay: "250,000.00",
        payableUnpaidCents: "16000000",
        payableUnpaidYuan: "160000.00",
        payableUnpaidDisplay: "160,000.00",
        payableUnpaidUppercase: "人民币壹拾陆万元整",
        isOverpaid: false
      },
      supplementalAgreements: [],
      settlements: [
        {
          id: "set-1",
          code: "JS-2026-001",
          source: "system",
          effectiveDate: "2026-11-30",
          periodLabel: "第一期进度结算",
          amountCents: "80000000",
          amountYuan: "800000.00",
          amountDisplay: "800,000.00",
          retentionWithheldCents: "4000000",
          retentionWithheldYuan: "40000.00",
          retentionWithheldDisplay: "40,000.00",
          payableAmountCents: "76000000",
          payableAmountYuan: "760000.00",
          payableAmountDisplay: "760,000.00"
        }
      ],
      payments: [
        {
          id: "pay-1",
          paidDate: "2026-12-10",
          payerCompanyName: "四川建工建设有限公司",
          paymentMethodSummary: "银行转账 · 工程进度款",
          amountCents: "60000000",
          amountYuan: "600000.00",
          amountDisplay: "600,000.00",
          source: "payment_execution",
          isRefund: false
        }
      ],
      invoices: [
        {
          id: "inv-1",
          issueDate: "2026-12-05",
          invoiceNumber: "FP-2026-8801",
          invoiceTypeLabel: "增值税专用发票",
          taxRateDisplay: "13%",
          amountCents: "55000000",
          amountYuan: "550000.00",
          amountDisplay: "550,000.00"
        }
      ]
    };

    try {
      const pdfBytes = await renderCounterpartyStatementPdf(statement, {
        chromiumPool: pool
      });
      expect(pdfBytes.subarray(0, 5).toString()).toBe("%PDF-");
      const pdf = await PDFDocument.load(pdfBytes);
      expect(pdf.getPageCount()).toBeGreaterThanOrEqual(1);
      for (const page of pdf.getPages()) {
        expect(page.getWidth()).toBeCloseTo(595.28, 0);
        expect(page.getHeight()).toBeCloseTo(841.89, 0);
      }
      const extractedText = pdfPublicTextItems(pdfBytes)
        .map((item) => item.text)
        .join("");
      expect(extractedText).toContain("DZ-20261225-001");
      expect(extractedText).toContain("四川建工建设有限公司");
      expect(extractedText).toContain("成都兴源建材有限公司");
      expect(extractedText).toContain("160,000.00");
    } finally {
      await pool.close();
    }
  });
});
