import type { App } from "vue";

export const CHUNK_RELOAD_GUARD_KEY = "jiangkong:web-admin:chunk-reload-guard";
export const CHUNK_RELOAD_COOLDOWN_MS = 30_000;

interface ChunkReloadGuardRecord {
  at: number;
  target: string;
}

const STALE_CHUNK_PATTERNS = [
  /Failed to fetch dynamically imported module/i,
  /Importing a module script failed/i,
  /error loading dynamically imported module/i,
  /Loading chunk [\w-]+ failed/i,
  /Loading CSS chunk [\w-]+ failed/i,
  /Unable to preload CSS/i,
  /ChunkLoadError/i
];

export function isStaleChunkError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === "string") {
    return STALE_CHUNK_PATTERNS.some((pattern) => pattern.test(error));
  }
  if (typeof error === "object") {
    const candidate = error as { name?: unknown; message?: unknown; cause?: unknown };
    const text = [candidate.name, candidate.message]
      .filter((value): value is string => typeof value === "string")
      .join(" ");
    if (text && STALE_CHUNK_PATTERNS.some((pattern) => pattern.test(text))) {
      return true;
    }
    if (candidate.cause && candidate.cause !== error) {
      return isStaleChunkError(candidate.cause);
    }
  }
  return false;
}

function defaultSessionStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

export function attemptStaleChunkReload(options: {
  storage?: Storage | null;
  location?: Pick<Location, "href" | "pathname" | "search" | "hash" | "reload"> | null;
  now?: () => number;
  cooldownMs?: number;
  targetKey?: string;
} = {}): boolean {
  const storage = options.storage === undefined ? defaultSessionStorage() : options.storage;
  const locationRef =
    options.location === undefined
      ? typeof window === "undefined"
        ? null
        : window.location
      : options.location;
  if (!locationRef) return false;

  const now = (options.now ?? Date.now)();
  const cooldownMs = options.cooldownMs ?? CHUNK_RELOAD_COOLDOWN_MS;
  const target =
    options.targetKey ??
    `${locationRef.pathname}${locationRef.search}${locationRef.hash}`;

  if (storage) {
    try {
      const raw = storage.getItem(CHUNK_RELOAD_GUARD_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<ChunkReloadGuardRecord>;
        if (
          typeof parsed.at === "number" &&
          now - parsed.at < cooldownMs &&
          (parsed.target === target || !parsed.target)
        ) {
          return false;
        }
      }
      storage.setItem(
        CHUNK_RELOAD_GUARD_KEY,
        JSON.stringify({ at: now, target } satisfies ChunkReloadGuardRecord)
      );
    } catch {
      // If sessionStorage is unavailable, refuse automatic reload to guarantee no reload loop.
      return false;
    }
  } else {
    return false;
  }

  locationRef.reload();
  return true;
}

export function installVitePreloadErrorHandler(
  win: Window | undefined = typeof window === "undefined" ? undefined : window
): () => void {
  if (!win || typeof win.addEventListener !== "function") {
    return () => undefined;
  }
  const handler = (event: Event) => {
    const reloaded = attemptStaleChunkReload({
      storage: (() => {
        try {
          return win.sessionStorage;
        } catch {
          return null;
        }
      })(),
      location: win.location
    });
    if (reloaded) {
      event.preventDefault();
    }
  };
  win.addEventListener("vite:preloadError", handler);
  return () => win.removeEventListener("vite:preloadError", handler);
}

export const globalErrorHandlerPlugin = {
  install(app: App): void {
    app.config.errorHandler = (error, _instance, info) => {
      if (isStaleChunkError(error) && attemptStaleChunkReload()) {
        return;
      }
      console.error("[web-admin] 未捕获界面异常", info, error);
    };
  }
};
