export const API_KEEP_ALIVE_TIMEOUT_MS = 65_000;
export const API_HEADERS_TIMEOUT_MS = 66_000;

export interface ApiHttpServerLike {
  keepAliveTimeout?: number;
  headersTimeout?: number;
}

export interface ApiListenTarget {
  listen(port: number, host?: string): Promise<unknown>;
  getHttpServer?: () => unknown;
}

function parseTimeoutMs(raw: string | undefined, fallback: number): number {
  if (!raw || !raw.trim()) return fallback;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || parsed < 1_000) return fallback;
  return Math.floor(parsed);
}

export function resolveApiHttpTimeouts(
  env: NodeJS.ProcessEnv = process.env
): { keepAliveTimeoutMs: number; headersTimeoutMs: number } {
  const keepAliveTimeoutMs = parseTimeoutMs(
    env.API_KEEP_ALIVE_TIMEOUT_MS,
    API_KEEP_ALIVE_TIMEOUT_MS
  );
  const requestedHeadersTimeoutMs = parseTimeoutMs(
    env.API_HEADERS_TIMEOUT_MS,
    API_HEADERS_TIMEOUT_MS
  );
  // Node.js requires headersTimeout > keepAliveTimeout to avoid premature 408/connection reset races.
  const headersTimeoutMs = Math.max(requestedHeadersTimeoutMs, keepAliveTimeoutMs + 1_000);
  return { keepAliveTimeoutMs, headersTimeoutMs };
}

export function applyHttpServerKeepAliveTimeouts(
  server: unknown,
  env: NodeJS.ProcessEnv = process.env
): { keepAliveTimeoutMs: number; headersTimeoutMs: number } | null {
  if (!server || typeof server !== "object") {
    return null;
  }
  const timeouts = resolveApiHttpTimeouts(env);
  const target = server as ApiHttpServerLike;
  target.keepAliveTimeout = timeouts.keepAliveTimeoutMs;
  target.headersTimeout = timeouts.headersTimeoutMs;
  return timeouts;
}

export async function listenApi(
  app: ApiListenTarget,
  port: number,
  rawHost?: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<void> {
  const host = rawHost?.trim() || "127.0.0.1";
  const listenedServer = await app.listen(port, host);
  const httpServer = app.getHttpServer?.() ?? listenedServer;
  applyHttpServerKeepAliveTimeouts(httpServer, env);
}
