import {
  Injectable,
  Logger,
  ServiceUnavailableException,
  type OnApplicationShutdown,
  type OnModuleDestroy,
  type OnModuleInit
} from "@nestjs/common";
import { constants } from "node:fs";
import { access, lstat, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  findSharedChromiumExecutable,
  launchCdpChromium,
  type SharedChromiumBrowser,
  type SharedChromiumContext,
  type SharedChromiumContextOptions,
  type SharedChromiumPage,
  type SharedChromiumPdfMargin,
  type SharedChromiumPdfOptions,
  type SharedChromiumRoute,
  type SharedChromiumRouteHandler,
  type SharedChromiumSetContentOptions
} from "./cdp-chromium-client";
import { ConcurrencyGate, parsePositiveIntEnv } from "../common/concurrency-gate";

export {
  findSharedChromiumExecutable,
  type SharedChromiumBrowser,
  type SharedChromiumContext,
  type SharedChromiumContextOptions,
  type SharedChromiumPage,
  type SharedChromiumPdfMargin,
  type SharedChromiumPdfOptions,
  type SharedChromiumRoute,
  type SharedChromiumRouteHandler,
  type SharedChromiumSetContentOptions
};

const BUNDLED_FONTS_DIR = resolve(__dirname, "../../assets/fonts");
const STALE_CHROMIUM_TMP_PATTERN = /^(?:org\.chromium\.|playwright_chromiumdev_profile-)/u;

export const DEFAULT_CHROMIUM_IDLE_REAP_MS = 180_000;
export const DEFAULT_CHROMIUM_MAX_RENDERS_PER_BROWSER = 200;
export const DEFAULT_CHROMIUM_MAX_QUEUE = 12;
export const DEFAULT_STALE_CHROMIUM_TMP_MIN_AGE_MS = 10 * 60 * 1_000;
export const DEFAULT_CHROMIUM_LAUNCH_TIMEOUT_MS = 30_000;
export const MIN_CHROMIUM_LAUNCH_TIMEOUT_MS = 10_000;
export const MAX_CHROMIUM_LAUNCH_TIMEOUT_MS = 120_000;
export const DEFAULT_CHROMIUM_RENDER_TIMEOUT_MS = 30_000;
export const DEFAULT_CHROMIUM_PDF_PRINT_TIMEOUT_MS = 20_000;
export const MIN_CHROMIUM_RENDER_TIMEOUT_MS = 10_000;
export const MAX_CHROMIUM_RENDER_TIMEOUT_MS = 120_000;

export function resolveChromiumLaunchTimeoutMs(
  raw: string | undefined
): number {
  return parsePositiveIntEnv(raw, DEFAULT_CHROMIUM_LAUNCH_TIMEOUT_MS, {
    min: MIN_CHROMIUM_LAUNCH_TIMEOUT_MS,
    max: MAX_CHROMIUM_LAUNCH_TIMEOUT_MS
  });
}

export function resolveChromiumRenderTimeoutMs(
  raw: string | undefined,
  fallback: number = DEFAULT_CHROMIUM_RENDER_TIMEOUT_MS
): number {
  return parsePositiveIntEnv(raw, fallback, {
    min: MIN_CHROMIUM_RENDER_TIMEOUT_MS,
    max: MAX_CHROMIUM_RENDER_TIMEOUT_MS
  });
}

export interface SharedChromiumLauncher {
  findExecutable(): Promise<string | null>;
  launch(options: {
    executablePath: string;
    timeout: number;
    args: string[];
    env?: Record<string, string>;
  }): Promise<SharedChromiumBrowser>;
}

const defaultChromiumLauncher: SharedChromiumLauncher = {
  findExecutable: findSharedChromiumExecutable,
  launch: (options) => launchCdpChromium(options)
};

export interface SharedChromiumPoolOptions {
  launcher?: SharedChromiumLauncher;
  maxConcurrency?: number;
  maxQueueSize?: number;
  queueTimeoutMs?: number;
  idleReapMs?: number;
  maxRendersPerBrowser?: number;
  launchTimeoutMs?: number;
  cleanupStaleTempOnLifecycle?: boolean;
}

export interface SharedChromiumStats {
  connected: boolean;
  launchCount: number;
  rendersSinceLaunch: number;
  active: number;
  queued: number;
  closing: boolean;
}

/**
 * Removes orphaned Chromium temp/profile directories strictly older than `minAgeMs`
 * (default 10 minutes) so live sibling Chromium processes during Blue-Green deployments
 * (`@3000` + `@3001`) or concurrent test workers are never disturbed.
 */
export async function cleanupStaleChromiumTmpDirs(
  logger: Logger,
  options: { tmpRoot?: string; minAgeMs?: number; nowMs?: number } = {}
): Promise<string[]> {
  const dir = options.tmpRoot ?? tmpdir();
  const minAgeMs = Math.max(
    0,
    options.minAgeMs ??
      parsePositiveIntEnv(
        process.env.PDF_CHROMIUM_STALE_TMP_AGE_MS,
        DEFAULT_STALE_CHROMIUM_TMP_MIN_AGE_MS,
        { min: 60_000, max: 24 * 60 * 60 * 1_000 }
      )
  );
  const nowMs = options.nowMs ?? Date.now();
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return [];
  }
  const candidates = entries.filter((name) => STALE_CHROMIUM_TMP_PATTERN.test(name));
  const removed: string[] = [];
  await Promise.all(
    candidates.map(async (name) => {
      const target = join(dir, name);
      try {
        const info = await lstat(target);
        if (nowMs - info.mtimeMs < minAgeMs) {
          return;
        }
        await rm(target, { recursive: true, force: true });
        removed.push(name);
      } catch {
        logger.debug?.(`跳过无法清理的 Chromium 临时目录: ${name}`);
      }
    })
  );
  return removed;
}

/**
 * Generates a lightweight fontconfig overlay on Linux that includes OS system fonts
 * plus our bundled NotoSansSC-Regular.otf directory so Chromium mmaps the CJK font
 * directly from disk once at startup instead of injecting 10.6 MB of Base64 CSS per render.
 * Note: bundled lightweight `.woff2` Latin/digit subsets in the same directory are loaded via
 * cached `data:font/woff2;base64,...` `@font-face` rules (allowed by offline `font-src data:` CSP)
 * so both Linux and macOS render identical Latin/digit typography with precise `unicode-range`.
 */
async function ensureLinuxFontconfigFile(): Promise<string | null> {
  if (process.platform !== "linux") {
    return null;
  }
  const existing = process.env.FONTCONFIG_FILE?.trim();
  if (existing) {
    return existing;
  }
  try {
    await access(BUNDLED_FONTS_DIR, constants.R_OK);
  } catch {
    return null;
  }
  const configPath = join(tmpdir(), `jiangkong-chromium-fonts-${process.pid}.conf`);
  const escapedDir = BUNDLED_FONTS_DIR
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  const xml = `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<fontconfig>
  <include ignore_missing="yes">/etc/fonts/fonts.conf</include>
  <dir>${escapedDir}</dir>
</fontconfig>
`;
  try {
    await writeFile(configPath, xml, { mode: 0o600 });
    return configPath;
  } catch {
    return null;
  }
}

/**
 * Process-wide managed single Chromium browser pool shared by both Contract HTML PDF
 * and Approval Form V3 PDF rendering.
 *
 * Guarantees under 3.6 GiB single-host RAM budget:
 * - Lazy-launches at most 1 Chromium instance on demand.
 * - Serializes page renders via bounded ConcurrencyGate (default max=1, queue=12).
 * - Automatically reaps idle Chromium after inactivity (default 3 min -> 0 MiB idle RAM).
 * - Periodically recycles Chromium after N renders (default 200) to prevent Skia/V8 creep.
 * - Auto-recovers transparently if Chromium crashes or disconnects.
 * - Cleans up stale /tmp/org.chromium.* dirs on startup and closes cleanly on shutdown.
 */
export class SharedChromiumPool {
  private readonly logger = new Logger(SharedChromiumPool.name);
  private readonly launcher: SharedChromiumLauncher;
  private readonly gate: ConcurrencyGate;
  private idleReapMs: number;
  private maxRendersPerBrowser: number;
  private readonly launchTimeoutMs: number;
  private readonly cleanupStaleTempOnLifecycle: boolean;

  private browser: SharedChromiumBrowser | undefined;
  private launchPromise: Promise<SharedChromiumBrowser> | undefined;
  private idleTimer: NodeJS.Timeout | undefined;
  private fontconfigTempPath: string | null = null;
  private staleTmpCleanedOnce = false;
  private launchCount = 0;
  private rendersSinceLaunch = 0;
  private activeRenders = 0;
  private closing = false;
  private exitHookRegistered = false;

  constructor(options: SharedChromiumPoolOptions = {}) {
    this.launcher = options.launcher ?? defaultChromiumLauncher;
    this.idleReapMs = options.idleReapMs ?? parsePositiveIntEnv(
      process.env.CHROMIUM_IDLE_REAP_MS,
      DEFAULT_CHROMIUM_IDLE_REAP_MS,
      { min: 1_000, max: 3_600_000 }
    );
    this.maxRendersPerBrowser = options.maxRendersPerBrowser ?? parsePositiveIntEnv(
      process.env.CHROMIUM_MAX_RENDERS_PER_BROWSER,
      DEFAULT_CHROMIUM_MAX_RENDERS_PER_BROWSER,
      { min: 1, max: 10_000 }
    );
    this.launchTimeoutMs =
      options.launchTimeoutMs ??
      resolveChromiumLaunchTimeoutMs(process.env.PDF_CHROMIUM_LAUNCH_TIMEOUT_MS);
    this.cleanupStaleTempOnLifecycle = options.cleanupStaleTempOnLifecycle ?? true;

    this.gate = new ConcurrencyGate({
      name: "shared-chromium",
      maxConcurrency: options.maxConcurrency ?? parsePositiveIntEnv(
        process.env.CHROMIUM_PDF_MAX_CONCURRENCY,
        1,
        { min: 1, max: 2 }
      ),
      maxQueueSize: options.maxQueueSize ?? parsePositiveIntEnv(
        process.env.CHROMIUM_PDF_MAX_QUEUE,
        DEFAULT_CHROMIUM_MAX_QUEUE,
        { min: 1, max: 32 }
      ),
      queueTimeoutMs: options.queueTimeoutMs ?? parsePositiveIntEnv(
        process.env.CHROMIUM_PDF_QUEUE_TIMEOUT_MS,
        60_000,
        { min: 100, max: 300_000 }
      ),
      busyMessage: "PDF 渲染服务正忙，请稍后重试"
    });
  }

  stats(): SharedChromiumStats {
    const gateStats = this.gate.stats();
    return {
      connected: Boolean(this.browser?.isConnected()),
      launchCount: this.launchCount,
      rendersSinceLaunch: this.rendersSinceLaunch,
      active: gateStats.active,
      queued: gateStats.queued,
      closing: this.closing
    };
  }

  /**
   * Executes a rendering callback inside an isolated offline BrowserContext on the shared Chromium.
   * Automatically recycles crashed or aged browsers and resets the idle reaper timer.
   */
  async withContext<T>(
    run: (context: SharedChromiumContext) => Promise<T>,
    options: { unavailableMessage?: string; signal?: AbortSignal } = {}
  ): Promise<T> {
    if (this.closing) {
      throw new ServiceUnavailableException(
        options.unavailableMessage ?? "PDF 渲染服务正在重启，请稍后重试"
      );
    }

    return this.gate.run(async () => {
      if (this.closing) {
        throw new ServiceUnavailableException(
          options.unavailableMessage ?? "PDF 渲染服务正在重启，请稍后重试"
        );
      }

      this.clearIdleTimer();
      this.activeRenders += 1;
      let context: SharedChromiumContext | undefined;
      let shouldRecycleAfter = false;
      let crashed = false;

      try {
        const browser = await this.ensureBrowser(options.unavailableMessage);
        context = await browser.newContext({
          javaScriptEnabled: false,
          serviceWorkers: "block",
          offline: true
        });
        const result = await run(context);
        this.rendersSinceLaunch += 1;
        if (this.rendersSinceLaunch >= this.maxRendersPerBrowser) {
          shouldRecycleAfter = true;
        }
        return result;
      } catch (error) {
        crashed = !(error instanceof ServiceUnavailableException);
        throw error;
      } finally {
        await context?.close().catch(() => this.logger.warn("关闭共享 Chromium 渲染上下文失败"));
        this.activeRenders = Math.max(0, this.activeRenders - 1);

        if (crashed || shouldRecycleAfter || !this.browser?.isConnected()) {
          await this.closeBrowserOnly();
        } else if (this.activeRenders === 0 && !this.closing) {
          this.scheduleIdleReap();
        }
      }
    }, { signal: options.signal });
  }

  private async ensureBrowser(unavailableMessage?: string): Promise<SharedChromiumBrowser> {
    if (this.browser?.isConnected()) {
      return this.browser;
    }
    if (this.launchPromise) {
      return this.launchPromise;
    }

    this.launchPromise = (async () => {
      if (this.cleanupStaleTempOnLifecycle && !this.staleTmpCleanedOnce) {
        this.staleTmpCleanedOnce = true;
        await cleanupStaleChromiumTmpDirs(this.logger);
      }
      const executablePath = await this.launcher.findExecutable();
      if (!executablePath) {
        throw new ServiceUnavailableException(
          unavailableMessage ?? "PDF 渲染服务暂未就绪，请联系管理员"
        );
      }

      const fontconfigFile = await ensureLinuxFontconfigFile();
      if (fontconfigFile && !process.env.FONTCONFIG_FILE?.trim()) {
        this.fontconfigTempPath = fontconfigFile;
      }
      const env: Record<string, string> | undefined = fontconfigFile
        ? { ...(process.env as Record<string, string>), FONTCONFIG_FILE: fontconfigFile }
        : undefined;

      const launched = await this.launcher.launch({
        executablePath,
        timeout: this.launchTimeoutMs,
        args: [
          "--disable-background-networking",
          "--disable-component-update",
          "--no-proxy-server",
          "--disable-dev-shm-usage",
          "--disable-gpu"
        ],
        ...(env ? { env } : {})
      });

      // Guard against shutdown arriving while Chromium was still launching.
      if (this.closing) {
        await launched.close().catch(() => undefined);
        throw new ServiceUnavailableException("PDF 渲染服务正在关闭，请稍后重试");
      }

      this.browser = launched;
      this.launchCount += 1;
      this.rendersSinceLaunch = 0;

      if (typeof launched.on === "function") {
        launched.on("disconnected", () => {
          if (this.browser === launched) {
            this.browser = undefined;
            this.clearIdleTimer();
          }
        });
      }

      if (!this.exitHookRegistered) {
        this.exitHookRegistered = true;
        process.once("beforeExit", () => {
          void this.close();
        });
      }

      return launched;
    })();

    try {
      return await this.launchPromise;
    } finally {
      this.launchPromise = undefined;
    }
  }

  private scheduleIdleReap(): void {
    this.clearIdleTimer();
    if (this.idleReapMs <= 0 || !this.browser) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      if (this.activeRenders === 0) {
        void this.closeBrowserOnly();
      }
    }, this.idleReapMs);
    this.idleTimer.unref?.();
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
  }

  private async closeBrowserOnly(): Promise<void> {
    this.clearIdleTimer();
    const browser = this.browser;
    this.browser = undefined;
    this.rendersSinceLaunch = 0;
    await browser?.close().catch(() => this.logger.warn("关闭共享 Chromium 实例失败"));
  }

  /** Re-enables the pool after a previous shutdown (e.g., new Nest app lifecycle in tests). */
  reopen(): void {
    this.closing = false;
  }

  /**
   * Closes the active Chromium instance and temp fontconfig overlay.
   * When `permanent` is false (default / normal `app.close()` without OS signal),
   * `closing` is reset to `false` so subsequent lifecycles can lazily re-launch cleanly.
   */
  async close(options: { permanent?: boolean } = {}): Promise<void> {
    this.closing = Boolean(options.permanent);
    this.clearIdleTimer();
    await this.closeBrowserOnly();
    if (this.fontconfigTempPath) {
      const target = this.fontconfigTempPath;
      this.fontconfigTempPath = null;
      await rm(target, { force: true }).catch(() => undefined);
    }
    if (this.cleanupStaleTempOnLifecycle) {
      await cleanupStaleChromiumTmpDirs(this.logger);
    }
  }
}

export const sharedChromiumPool = new SharedChromiumPool();

@Injectable()
export class SharedChromiumService implements OnModuleInit, OnModuleDestroy, OnApplicationShutdown {
  get pool(): SharedChromiumPool {
    return sharedChromiumPool;
  }

  onModuleInit(): void {
    sharedChromiumPool.reopen();
  }

  async onModuleDestroy(): Promise<void> {
    await sharedChromiumPool.close({ permanent: false });
  }

  async onApplicationShutdown(signal?: string): Promise<void> {
    await sharedChromiumPool.close({ permanent: Boolean(signal) });
  }
}
