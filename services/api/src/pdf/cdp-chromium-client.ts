import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { constants } from "node:fs";
import { access, mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join } from "node:path";

export const SYSTEM_CHROMIUM_PATHS: readonly string[] = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome"
];

const DEVTOOLS_WS_REGEX = /DevTools listening on (ws:\/\/[^\s]+)/u;
const CHROMIUM_DIR_REGEX = /^chromium-(\d+)$/u;
const HEADLESS_SHELL_DIR_REGEX = /^chromium_headless_shell-(\d+)$/u;
const HEADLESS_SHELL_BIN_REGEX = /headless[_-]shell/iu;
const ALLOWED_INLINE_PROTOCOL_REGEX = /^(?:about:|data:)/iu;

const PAPER_FORMATS_INCHES: Readonly<Record<string, { width: number; height: number }>> = {
  letter: { width: 8.5, height: 11 },
  legal: { width: 8.5, height: 14 },
  tabloid: { width: 11, height: 17 },
  ledger: { width: 17, height: 11 },
  a0: { width: 33.1, height: 46.8 },
  a1: { width: 23.4, height: 33.1 },
  a2: { width: 16.54, height: 23.4 },
  a3: { width: 11.7, height: 16.54 },
  a4: { width: 8.27, height: 11.7 },
  a5: { width: 5.83, height: 8.27 },
  a6: { width: 4.13, height: 5.83 }
};

const UNIT_TO_INCHES: Readonly<Record<string, number>> = {
  in: 1,
  px: 1 / 96,
  pt: 1 / 72,
  cm: 1 / 2.54,
  mm: 1 / 25.4
};

export interface SharedChromiumRoute {
  abort(errorCode?: string): Promise<void>;
  continue(): Promise<void>;
  request(): { url(): string; resourceType(): string };
}

export type SharedChromiumRouteHandler = (route: SharedChromiumRoute) => Promise<void> | void;

export interface SharedChromiumPdfMargin {
  top?: string | number;
  right?: string | number;
  bottom?: string | number;
  left?: string | number;
}

export interface SharedChromiumPdfOptions {
  scale?: number;
  displayHeaderFooter?: boolean;
  headerTemplate?: string;
  footerTemplate?: string;
  printBackground?: boolean;
  landscape?: boolean;
  pageRanges?: string;
  format?: string;
  width?: string | number;
  height?: string | number;
  preferCSSPageSize?: boolean;
  margin?: SharedChromiumPdfMargin;
  tagged?: boolean;
  outline?: boolean;
}

export interface SharedChromiumSetContentOptions {
  timeout?: number;
  waitUntil?: "load" | "domcontentloaded" | "networkidle" | "commit";
}

export interface SharedChromiumPage {
  route(urlPattern: string | RegExp, handler: SharedChromiumRouteHandler): Promise<void>;
  setContent(html: string, options?: SharedChromiumSetContentOptions): Promise<void>;
  pdf(options?: SharedChromiumPdfOptions): Promise<Buffer>;
  close(): Promise<void>;
}

export interface SharedChromiumContextOptions {
  javaScriptEnabled?: boolean;
  serviceWorkers?: "allow" | "block";
  offline?: boolean;
}

export interface SharedChromiumContext {
  newPage(): Promise<SharedChromiumPage>;
  close(): Promise<void>;
}

export interface SharedChromiumBrowser {
  isConnected(): boolean;
  newContext(options?: SharedChromiumContextOptions): Promise<SharedChromiumContext>;
  close(): Promise<void>;
  on(event: "disconnected", listener: () => void): this;
  off?(event: "disconnected", listener: () => void): this;
}

export interface CdpWebSocketMessageEvent {
  data: unknown;
}

export interface CdpWebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "message", listener: (event: CdpWebSocketMessageEvent) => void): void;
  addEventListener(type: "close", listener: () => void): void;
  addEventListener(type: "error", listener: (event: unknown) => void): void;
}

export interface CdpLaunchOptions {
  executablePath: string;
  timeout: number;
  args: string[];
  env?: Record<string, string>;
  platform?: NodeJS.Platform;
  spawnProcess?: typeof spawn;
  createWebSocket?: (url: string) => CdpWebSocketLike;
  tmpRoot?: string;
}

export interface FindChromiumExecutableOptions {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  platform?: NodeJS.Platform;
  systemPaths?: readonly string[];
  checkExecutable?: (filePath: string) => Promise<boolean>;
  listDir?: (dirPath: string) => Promise<string[]>;
}

const WS_OPEN = 1;

function createNativeWebSocket(url: string): CdpWebSocketLike {
  const WebSocketCtor = (globalThis as unknown as {
    WebSocket?: new (wsUrl: string) => CdpWebSocketLike;
  }).WebSocket;
  if (typeof WebSocketCtor !== "function") {
    throw new Error("当前 Node.js 运行环境不支持原生 WebSocket（需要 Node 22 及以上版本）");
  }
  return new WebSocketCtor(url);
}

async function defaultCheckExecutable(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return false;
    await access(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function defaultListDir(dirPath: string): Promise<string[]> {
  try {
    return await readdir(dirPath);
  } catch {
    return [];
  }
}

function getChromiumRelativeCandidates(platform: NodeJS.Platform): readonly string[] {
  if (platform === "darwin") {
    return [
      "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
      "chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
      "chrome-mac/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
      "chrome-mac-arm64/Chromium.app/Contents/MacOS/Chromium",
      "chrome-mac-x64/Chromium.app/Contents/MacOS/Chromium",
      "chrome-mac/Chromium.app/Contents/MacOS/Chromium"
    ];
  }
  return [
    "chrome-linux64/chrome",
    "chrome-linux/chrome",
    "chrome-linux-arm64/chrome"
  ];
}

function getHeadlessShellRelativeCandidates(platform: NodeJS.Platform): readonly string[] {
  if (platform === "darwin") {
    return [
      "chrome-headless-shell-mac-arm64/chrome-headless-shell",
      "chrome-headless-shell-mac-x64/chrome-headless-shell",
      "chrome-mac-arm64/chrome-headless-shell",
      "chrome-mac/headless_shell"
    ];
  }
  return [
    "chrome-headless-shell-linux64/chrome-headless-shell",
    "chrome-headless-shell-linux-arm64/chrome-headless-shell",
    "chrome-linux/headless_shell",
    "chrome-linux64/headless_shell"
  ];
}

function sortByRevisionDesc(entries: readonly string[], pattern: RegExp): string[] {
  const matched: Array<{ name: string; revision: number }> = [];
  for (const name of entries) {
    const match = pattern.exec(name);
    if (!match) continue;
    matched.push({ name, revision: Number.parseInt(match[1], 10) });
  }
  matched.sort((a, b) => b.revision - a.revision);
  return matched.map((item) => item.name);
}

/**
 * Discovers a usable Chromium/Chrome executable directly via Node built-ins:
 * 1. `CHROME_EXECUTABLE_PATH` environment override
 * 2. Playwright browser cache directories (`PLAYWRIGHT_BROWSERS_PATH`, `~/.cache/ms-playwright`, `~/Library/Caches/ms-playwright`)
 * 3. Standard OS system Chromium/Chrome installation paths
 */
export async function findSharedChromiumExecutable(
  options: FindChromiumExecutableOptions = {}
): Promise<string | null> {
  const env = options.env ?? process.env;
  const home = options.homeDir ?? homedir();
  const platform = options.platform ?? process.platform;
  const systemPaths = options.systemPaths ?? SYSTEM_CHROMIUM_PATHS;
  const checkExecutable = options.checkExecutable ?? defaultCheckExecutable;
  const listDir = options.listDir ?? defaultListDir;

  const envPath = env.CHROME_EXECUTABLE_PATH?.trim();
  if (envPath && (await checkExecutable(envPath))) {
    return envPath;
  }

  const cacheRoots: string[] = [];
  const customBrowsersPath = env.PLAYWRIGHT_BROWSERS_PATH?.trim();
  if (customBrowsersPath && customBrowsersPath !== "0") {
    cacheRoots.push(customBrowsersPath);
  }
  const defaultCacheRoots =
    platform === "darwin"
      ? [join(home, "Library", "Caches", "ms-playwright"), join(home, ".cache", "ms-playwright")]
      : [join(home, ".cache", "ms-playwright"), join(home, "Library", "Caches", "ms-playwright")];
  for (const root of defaultCacheRoots) {
    if (!cacheRoots.includes(root)) {
      cacheRoots.push(root);
    }
  }

  const chromiumRelatives = getChromiumRelativeCandidates(platform);
  const headlessShellRelatives = getHeadlessShellRelativeCandidates(platform);

  for (const root of cacheRoots) {
    const entries = await listDir(root);
    if (entries.length === 0) continue;

    for (const dirName of sortByRevisionDesc(entries, CHROMIUM_DIR_REGEX)) {
      for (const rel of chromiumRelatives) {
        const candidate = join(root, dirName, rel);
        if (await checkExecutable(candidate)) {
          return candidate;
        }
      }
    }

    for (const dirName of sortByRevisionDesc(entries, HEADLESS_SHELL_DIR_REGEX)) {
      for (const rel of headlessShellRelatives) {
        const candidate = join(root, dirName, rel);
        if (await checkExecutable(candidate)) {
          return candidate;
        }
      }
    }
  }

  for (const candidate of systemPaths) {
    if (candidate && (await checkExecutable(candidate))) {
      return candidate;
    }
  }

  return null;
}

/**
 * Converts a Playwright-style CSS dimension (e.g. "12mm", "1.5cm", "1in", "72pt", "96px", or numeric px)
 * to inches for CDP `Page.printToPDF`.
 */
export function convertPrintParameterToInches(value: string | number | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new Error(`无效的打印尺寸数值：${String(value)}`);
    }
    return value / 96;
  }
  const trimmed = value.trim();
  if (!trimmed) return undefined;

  const match = /^([+-]?(?:\d+\.?\d*|\.\d+))\s*([a-zA-Z]*)$/u.exec(trimmed);
  if (!match) {
    throw new Error(`无法解析打印尺寸参数：${value}`);
  }
  const numeric = Number(match[1]);
  const unit = (match[2] || "px").toLowerCase();
  const multiplier = UNIT_TO_INCHES[unit];
  if (!Number.isFinite(numeric) || multiplier === undefined) {
    throw new Error(`不支持的打印尺寸单位：${value}`);
  }
  return numeric * multiplier;
}

export function buildCdpPrintToPdfParams(options: SharedChromiumPdfOptions = {}): Record<string, unknown> {
  const {
    scale = 1,
    displayHeaderFooter = false,
    headerTemplate = "",
    footerTemplate = "",
    printBackground = false,
    landscape = false,
    pageRanges = "",
    preferCSSPageSize = false,
    margin = {},
    tagged = false,
    outline = false
  } = options;

  let paperWidth = 8.5;
  let paperHeight = 11;
  if (options.format) {
    const format = PAPER_FORMATS_INCHES[options.format.trim().toLowerCase()];
    if (!format) {
      throw new Error(`不支持的纸张规格：${options.format}`);
    }
    paperWidth = format.width;
    paperHeight = format.height;
  } else {
    const parsedWidth = convertPrintParameterToInches(options.width);
    const parsedHeight = convertPrintParameterToInches(options.height);
    if (parsedWidth !== undefined) paperWidth = parsedWidth;
    if (parsedHeight !== undefined) paperHeight = parsedHeight;
  }

  return {
    transferMode: "ReturnAsBase64",
    landscape,
    displayHeaderFooter,
    headerTemplate,
    footerTemplate,
    printBackground,
    scale,
    paperWidth,
    paperHeight,
    marginTop: convertPrintParameterToInches(margin.top) ?? 0,
    marginBottom: convertPrintParameterToInches(margin.bottom) ?? 0,
    marginLeft: convertPrintParameterToInches(margin.left) ?? 0,
    marginRight: convertPrintParameterToInches(margin.right) ?? 0,
    pageRanges,
    preferCSSPageSize,
    generateTaggedPDF: tagged,
    generateDocumentOutline: outline
  };
}

export function buildChromiumLaunchArgs(
  executablePath: string,
  userDataDir: string,
  extraArgs: readonly string[],
  platform: NodeJS.Platform = process.platform
): string[] {
  const isHeadlessShell = HEADLESS_SHELL_BIN_REGEX.test(basename(executablePath));
  const baseArgs = [
    isHeadlessShell ? "--headless" : "--headless=new",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-component-update",
    "--no-proxy-server",
    "--disable-dev-shm-usage",
    "--disable-gpu",
    "--disable-extensions",
    "--disable-sync",
    "--mute-audio",
    "--hide-scrollbars"
  ];

  if (platform === "linux") {
    baseArgs.push("--no-sandbox");
  }

  const seen = new Set(baseArgs);
  for (const arg of extraArgs) {
    if (!seen.has(arg)) {
      seen.add(arg);
      baseArgs.push(arg);
    }
  }
  return baseArgs;
}

function matchesRoutePattern(url: string, pattern: string | RegExp): boolean {
  if (pattern instanceof RegExp) {
    return pattern.test(url);
  }
  if (pattern === "**/*" || pattern === "*" || pattern === "**") {
    return true;
  }
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/gu, "\\$&")
    .replace(/\*\*/gu, ".*")
    .replace(/\*/gu, "[^/]*")
    .replace(/\?/gu, ".");
  return new RegExp(`^${escaped}$`, "u").test(url);
}

interface PendingCommand {
  method: string;
  resolve: (result: Record<string, unknown>) => void;
  reject: (error: Error) => void;
  timer?: NodeJS.Timeout;
}

type CdpEventListener = (params: Record<string, unknown>) => void;

export class CdpConnection extends EventEmitter {
  private readonly ws: CdpWebSocketLike;
  private nextId = 1;
  private connected = false;
  private closed = false;
  private readonly pending = new Map<number, PendingCommand>();
  private readonly sessionListeners = new Map<string, Set<CdpEventListener>>();

  constructor(ws: CdpWebSocketLike) {
    super();
    this.ws = ws;
    if (ws.readyState === WS_OPEN) {
      this.connected = true;
    }

    ws.addEventListener("open", () => {
      if (!this.closed) {
        this.connected = true;
      }
    });

    ws.addEventListener("message", (event) => {
      this.handleMessage(event.data);
    });

    ws.addEventListener("close", () => {
      this.handleDisconnect(new Error("Chromium CDP WebSocket 连接已关闭"));
    });

    ws.addEventListener("error", () => {
      this.handleDisconnect(new Error("Chromium CDP WebSocket 连接异常"));
    });
  }

  isConnected(): boolean {
    return this.connected && !this.closed;
  }

  onEvent(sessionId: string | undefined, method: string, listener: CdpEventListener): () => void {
    const key = `${sessionId ?? ""}:${method}`;
    let set = this.sessionListeners.get(key);
    if (!set) {
      set = new Set();
      this.sessionListeners.set(key, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
      if (set && set.size === 0) {
        this.sessionListeners.delete(key);
      }
    };
  }

  removeSessionListeners(sessionId: string): void {
    const prefix = `${sessionId}:`;
    for (const key of this.sessionListeners.keys()) {
      if (key.startsWith(prefix)) {
        this.sessionListeners.delete(key);
      }
    }
  }

  send<T extends Record<string, unknown> = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
    timeoutMs?: number
  ): Promise<T> {
    if (!this.isConnected()) {
      return Promise.reject(new Error(`CDP 连接已关闭，无法执行指令 ${method}`));
    }

    const id = this.nextId++;
    const payload = sessionId
      ? JSON.stringify({ id, method, params, sessionId })
      : JSON.stringify({ id, method, params });

    return new Promise<T>((resolve, reject) => {
      const entry: PendingCommand = {
        method,
        resolve: resolve as (result: Record<string, unknown>) => void,
        reject
      };
      if (timeoutMs !== undefined && timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`CDP 指令 ${method} 执行超时（${timeoutMs}ms）`));
        }, timeoutMs);
        entry.timer.unref?.();
      }
      this.pending.set(id, entry);
      try {
        this.ws.send(payload);
      } catch (error) {
        if (entry.timer) clearTimeout(entry.timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  close(): void {
    this.handleDisconnect(new Error("Chromium CDP 连接已关闭"));
    try {
      this.ws.close();
    } catch {
      // Ignore WebSocket close errors on already-closed sockets.
    }
  }

  private handleMessage(rawData: unknown): void {
    let text: string;
    if (typeof rawData === "string") {
      text = rawData;
    } else if (rawData instanceof ArrayBuffer) {
      text = Buffer.from(rawData).toString("utf8");
    } else if (Buffer.isBuffer(rawData)) {
      text = rawData.toString("utf8");
    } else {
      return;
    }

    let parsed: {
      id?: number;
      method?: string;
      params?: Record<string, unknown>;
      result?: Record<string, unknown>;
      error?: { code?: number; message?: string };
      sessionId?: string;
    };
    try {
      parsed = JSON.parse(text) as typeof parsed;
    } catch {
      return;
    }

    if (typeof parsed.id === "number") {
      const entry = this.pending.get(parsed.id);
      if (!entry) return;
      this.pending.delete(parsed.id);
      if (entry.timer) clearTimeout(entry.timer);

      if (parsed.error) {
        entry.reject(
          new Error(`CDP 指令 ${entry.method} 失败：${parsed.error.message ?? "未知错误"}`)
        );
      } else {
        entry.resolve(parsed.result ?? {});
      }
      return;
    }

    if (typeof parsed.method === "string") {
      const key = `${parsed.sessionId ?? ""}:${parsed.method}`;
      const listeners = this.sessionListeners.get(key);
      if (!listeners || listeners.size === 0) return;
      const params = parsed.params ?? {};
      for (const listener of [...listeners]) {
        try {
          listener(params);
        } catch {
          // Listener errors are isolated per handler.
        }
      }
    }
  }

  private handleDisconnect(reason: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.connected = false;
    for (const [id, entry] of this.pending.entries()) {
      if (entry.timer) clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.reject(reason);
    }
    this.sessionListeners.clear();
    this.emit("disconnected");
  }
}

class CdpChromiumPage implements SharedChromiumPage {
  private readonly connection: CdpConnection;
  private readonly targetId: string;
  private readonly sessionId: string;
  private readonly onClosed: () => void;
  private closed = false;
  private fetchEnabled = false;
  private readonly routes: Array<{ pattern: string | RegExp; handler: SharedChromiumRouteHandler }> = [];
  private unsubscribeFetch?: () => void;

  constructor(
    connection: CdpConnection,
    targetId: string,
    sessionId: string,
    onClosed: () => void
  ) {
    this.connection = connection;
    this.targetId = targetId;
    this.sessionId = sessionId;
    this.onClosed = onClosed;
  }

  async route(urlPattern: string | RegExp, handler: SharedChromiumRouteHandler): Promise<void> {
    this.routes.push({ pattern: urlPattern, handler });
    if (this.fetchEnabled) return;

    this.fetchEnabled = true;
    this.unsubscribeFetch = this.connection.onEvent(
      this.sessionId,
      "Fetch.requestPaused",
      (params) => {
        void this.handlePausedRequest(params);
      }
    );
    await this.connection.send(
      "Fetch.enable",
      { patterns: [{ urlPattern: "*" }] },
      this.sessionId
    );
  }

  async setContent(html: string, options: SharedChromiumSetContentOptions = {}): Promise<void> {
    const timeout = options.timeout ?? 30_000;
    const waitUntil = options.waitUntil ?? "load";

    const frameTreeResult = await this.connection.send<{
      frameTree?: { frame?: { id?: string } };
    }>("Page.getFrameTree", {}, this.sessionId, timeout);
    const frameId = frameTreeResult.frameTree?.frame?.id;
    if (!frameId) {
      throw new Error("Chromium CDP 未返回主文档 Frame 标识");
    }

    if (waitUntil === "commit") {
      await this.connection.send("Page.setDocumentContent", { frameId, html }, this.sessionId, timeout);
      return;
    }

    const eventName = waitUntil === "domcontentloaded" ? "Page.domContentEventFired" : "Page.loadEventFired";

    let resolved = false;
    let resolveLoad!: () => void;
    let rejectLoad!: (error: Error) => void;
    const loadPromise = new Promise<void>((resolve, reject) => {
      resolveLoad = resolve;
      rejectLoad = reject;
    });

    const timer = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        rejectLoad(new Error(`页面内容加载超时（${timeout}ms），等待事件 ${eventName}`));
      }
    }, timeout);
    timer.unref?.();

    const offEvent = this.connection.onEvent(this.sessionId, eventName, () => {
      if (!resolved) {
        resolved = true;
        resolveLoad();
      }
    });

    const onDisconnect = () => {
      if (!resolved) {
        resolved = true;
        rejectLoad(new Error("页面内容加载期间 Chromium 连接断开"));
      }
    };
    this.connection.once("disconnected", onDisconnect);

    try {
      await this.connection.send("Page.setDocumentContent", { frameId, html }, this.sessionId, timeout);
      await loadPromise;
    } finally {
      clearTimeout(timer);
      offEvent();
      this.connection.off("disconnected", onDisconnect);
    }
  }

  async pdf(options: SharedChromiumPdfOptions = {}): Promise<Buffer> {
    const params = buildCdpPrintToPdfParams(options);
    const result = await this.connection.send<{ data?: string }>(
      "Page.printToPDF",
      params,
      this.sessionId
    );
    if (typeof result.data !== "string") {
      throw new Error("Chromium CDP Page.printToPDF 未返回 PDF 数据");
    }
    return Buffer.from(result.data, "base64");
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.unsubscribeFetch?.();
    this.unsubscribeFetch = undefined;
    this.connection.removeSessionListeners(this.sessionId);
    this.onClosed();

    if (!this.connection.isConnected()) return;
    await this.connection
      .send("Target.closeTarget", { targetId: this.targetId }, undefined, 3_000)
      .catch(() => undefined);
  }

  private async handlePausedRequest(params: Record<string, unknown>): Promise<void> {
    const requestId = typeof params.requestId === "string" ? params.requestId : "";
    if (!requestId || this.closed || !this.connection.isConnected()) return;

    const req = (params.request ?? {}) as { url?: unknown };
    const url = typeof req.url === "string" ? req.url : "";
    const resourceType = typeof params.resourceType === "string" ? params.resourceType : "Other";

    if (ALLOWED_INLINE_PROTOCOL_REGEX.test(url)) {
      await this.connection
        .send("Fetch.continueRequest", { requestId }, this.sessionId)
        .catch(() => undefined);
      return;
    }

    const matched = this.routes.find((entry) => matchesRoutePattern(url, entry.pattern));
    if (!matched) {
      await this.connection
        .send("Fetch.continueRequest", { requestId }, this.sessionId)
        .catch(() => undefined);
      return;
    }

    let handled = false;
    const route: SharedChromiumRoute = {
      abort: async () => {
        if (handled) return;
        handled = true;
        await this.connection
          .send(
            "Fetch.failRequest",
            { requestId, errorReason: "BlockedByClient" },
            this.sessionId
          )
          .catch(() => undefined);
      },
      continue: async () => {
        if (handled) return;
        handled = true;
        await this.connection
          .send("Fetch.continueRequest", { requestId }, this.sessionId)
          .catch(() => undefined);
      },
      request: () => ({
        url: () => url,
        resourceType: () => resourceType
      })
    };

    try {
      await matched.handler(route);
    } catch {
      // Fail-closed below if the route handler threw before acting.
    }

    if (!handled && !this.closed && this.connection.isConnected()) {
      await this.connection
        .send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }, this.sessionId)
        .catch(() => undefined);
    }
  }
}

class CdpChromiumContext implements SharedChromiumContext {
  private readonly connection: CdpConnection;
  private readonly browserContextId: string;
  private readonly options: SharedChromiumContextOptions;
  private readonly pages = new Set<CdpChromiumPage>();
  private closed = false;

  constructor(
    connection: CdpConnection,
    browserContextId: string,
    options: SharedChromiumContextOptions
  ) {
    this.connection = connection;
    this.browserContextId = browserContextId;
    this.options = options;
  }

  async newPage(): Promise<SharedChromiumPage> {
    if (this.closed) {
      throw new Error("浏览器渲染上下文已关闭");
    }
    const { targetId } = await this.connection.send<{ targetId?: string }>(
      "Target.createTarget",
      { url: "about:blank", browserContextId: this.browserContextId }
    );
    if (!targetId) {
      throw new Error("Chromium CDP Target.createTarget 未返回页面标识");
    }

    const { sessionId } = await this.connection.send<{ sessionId?: string }>(
      "Target.attachToTarget",
      { targetId, flatten: true }
    );
    if (!sessionId) {
      await this.connection
        .send("Target.closeTarget", { targetId }, undefined, 2_000)
        .catch(() => undefined);
      throw new Error("Chromium CDP Target.attachToTarget 未返回会话标识");
    }

    const page = new CdpChromiumPage(this.connection, targetId, sessionId, () => {
      this.pages.delete(page);
    });
    this.pages.add(page);

    try {
      await this.connection.send("Page.enable", {}, sessionId);
      await this.connection.send("Network.enable", {}, sessionId);
      if (this.options.offline) {
        await this.connection.send(
          "Network.emulateNetworkConditions",
          { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 },
          sessionId
        );
      }
      if (this.options.javaScriptEnabled === false) {
        await this.connection.send("Emulation.setScriptExecutionDisabled", { value: true }, sessionId);
      }
    } catch (error) {
      await page.close().catch(() => undefined);
      throw error;
    }

    return page;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;

    const openPages = [...this.pages];
    this.pages.clear();
    await Promise.all(openPages.map((page) => page.close().catch(() => undefined)));

    if (!this.connection.isConnected()) return;
    await this.connection
      .send("Target.disposeBrowserContext", { browserContextId: this.browserContextId }, undefined, 3_000)
      .catch(() => undefined);
  }
}

export class CdpChromiumBrowser extends EventEmitter implements SharedChromiumBrowser {
  private readonly child: ChildProcess;
  private readonly connection: CdpConnection;
  private readonly userDataDir: string;
  private readonly exitPromise: Promise<void>;
  private exited = false;
  private disconnected = false;
  private closePromise: Promise<void> | undefined;

  constructor(child: ChildProcess, connection: CdpConnection, userDataDir: string) {
    super();
    this.child = child;
    this.connection = connection;
    this.userDataDir = userDataDir;

    this.exitPromise = new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        this.exited = true;
        resolve();
        return;
      }
      child.once("exit", () => {
        this.exited = true;
        this.connection.close();
        this.markDisconnected();
        void rm(this.userDataDir, { recursive: true, force: true }).catch(() => undefined);
        resolve();
      });
      child.once("error", () => {
        this.exited = true;
        this.connection.close();
        this.markDisconnected();
        void rm(this.userDataDir, { recursive: true, force: true }).catch(() => undefined);
        resolve();
      });
    });

    this.connection.on("disconnected", () => {
      this.markDisconnected();
    });
  }

  isConnected(): boolean {
    return !this.disconnected && !this.exited && this.connection.isConnected();
  }

  async newContext(options: SharedChromiumContextOptions = {}): Promise<SharedChromiumContext> {
    const { browserContextId } = await this.connection.send<{ browserContextId?: string }>(
      "Target.createBrowserContext",
      { disposeOnDetach: true }
    );
    if (!browserContextId) {
      throw new Error("Chromium CDP Target.createBrowserContext 未返回上下文标识");
    }
    return new CdpChromiumContext(this.connection, browserContextId, options);
  }

  async close(): Promise<void> {
    if (this.closePromise) {
      return this.closePromise;
    }

    this.closePromise = (async () => {
      if (this.connection.isConnected()) {
        await this.connection.send("Browser.close", {}, undefined, 2_000).catch(() => undefined);
      }
      this.connection.close();
      this.markDisconnected();

      if (!this.exited) {
        const exitedGracefully = await waitWithTimeout(this.exitPromise, 1_500);
        if (!exitedGracefully && !this.exited) {
          try {
            this.child.kill("SIGTERM");
          } catch {
            // Process may have already exited.
          }
          const exitedOnSigterm = await waitWithTimeout(this.exitPromise, 2_000);
          if (!exitedOnSigterm && !this.exited) {
            try {
              this.child.kill("SIGKILL");
            } catch {
              // Ignore kill errors if already gone.
            }
            await waitWithTimeout(this.exitPromise, 1_000);
          }
        }
      }

      await rm(this.userDataDir, { recursive: true, force: true }).catch(() => undefined);
    })();

    return this.closePromise;
  }

  private markDisconnected(): void {
    if (this.disconnected) return;
    this.disconnected = true;
    this.emit("disconnected");
  }
}

function waitWithTimeout(promise: Promise<void>, timeoutMs: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(false);
      }
    }, timeoutMs);
    timer.unref?.();

    promise.then(
      () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(true);
        }
      },
      () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(true);
        }
      }
    );
  });
}

function waitForDevToolsWsUrl(
  child: ChildProcess,
  timeoutMs: number
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let settled = false;
    let stderrTail = "";

    const cleanup = () => {
      clearTimeout(timer);
      child.off("error", onError);
      child.off("exit", onExit);
      child.stderr?.off("data", onData);
    };

    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(message));
    };

    const succeed = (wsUrl: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      // Keep draining stderr so Chromium never blocks on a full pipe buffer.
      child.stderr?.resume();
      resolve(wsUrl);
    };

    const timer = setTimeout(() => {
      fail(`等待 Chromium DevTools WebSocket 就绪超时（${timeoutMs}ms）`);
    }, timeoutMs);
    timer.unref?.();

    const onError = (error: Error) => {
      fail(`启动 Chromium 进程失败：${error.message}`);
    };

    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      const tail = stderrTail.trim();
      fail(
        `Chromium 在 DevTools 就绪前提前退出（code=${String(code)}, signal=${String(signal)}）${tail ? `：${tail}` : ""}`
      );
    };

    const onData = (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      stderrTail = (stderrTail + text).slice(-2048);
      const match = DEVTOOLS_WS_REGEX.exec(stderrTail);
      if (match?.[1]) {
        succeed(match[1]);
      }
    };

    child.once("error", onError);
    child.once("exit", onExit);
    child.stderr?.on("data", onData);
  });
}

function waitForWebSocketOpen(ws: CdpWebSocketLike, timeoutMs: number): Promise<void> {
  if (ws.readyState === WS_OPEN) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error(`连接 Chromium CDP WebSocket 超时（${timeoutMs}ms）`));
      }
    }, timeoutMs);
    timer.unref?.();

    ws.addEventListener("open", () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve();
      }
    });
    ws.addEventListener("error", () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error("连接 Chromium CDP WebSocket 失败"));
      }
    });
    ws.addEventListener("close", () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error("Chromium CDP WebSocket 在建立连接前关闭"));
      }
    });
  });
}

/**
 * Launches a managed headless Chromium process and connects to it via native CDP WebSocket.
 */
export async function launchCdpChromium(options: CdpLaunchOptions): Promise<SharedChromiumBrowser> {
  const timeoutMs = Math.max(100, options.timeout);
  const deadline = Date.now() + timeoutMs;
  const userDataDir = await mkdtemp(join(options.tmpRoot ?? tmpdir(), "org.chromium.jiangkong-"));
  const launchArgs = buildChromiumLaunchArgs(
    options.executablePath,
    userDataDir,
    options.args,
    options.platform ?? process.platform
  );
  const spawnFn = options.spawnProcess ?? spawn;
  const createWs = options.createWebSocket ?? createNativeWebSocket;

  let child: ChildProcess | undefined;
  let ws: CdpWebSocketLike | undefined;

  try {
    child = spawnFn(options.executablePath, launchArgs, {
      stdio: ["ignore", "ignore", "pipe"],
      env: options.env ?? process.env
    });

    const wsUrl = await waitForDevToolsWsUrl(child, Math.max(50, deadline - Date.now()));
    ws = createWs(wsUrl);
    const connection = new CdpConnection(ws);
    await waitForWebSocketOpen(ws, Math.max(50, deadline - Date.now()));

    return new CdpChromiumBrowser(child, connection, userDataDir);
  } catch (error) {
    try {
      ws?.close();
    } catch {
      // Ignore cleanup errors.
    }
    if (child && child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore cleanup errors.
      }
    }
    await rm(userDataDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}
