import { AsyncLocalStorage } from "node:async_hooks";
import { Injectable, type NestMiddleware } from "@nestjs/common";
import type { RoleKey } from "@jiangkong/shared-domain";
import { invalidateMeReadCache } from "../me/me-read-cache";

/**
 * Strictly per-HTTP-request authorization & role-scope memoization store.
 *
 * SECURITY RED LINE:
 * - Lives ONLY for the lifetime of a single HTTP request via `AsyncLocalStorage`
 *   (and automatically garbage-collected when the request finishes).
 * - NEVER shared across concurrent or subsequent HTTP requests.
 * - NEVER substitutes a pre-transaction snapshot for a query running inside an
 *   explicit database transaction `tx` (only active for root non-transactional reads).
 */

export interface VerifiedRequestUserSnapshot {
  id: string;
  name: string;
  phone: string | null;
  isActive: boolean;
  sessionVersion: number;
  mustChangePassword: boolean;
  temporaryPasswordExpiresAt: Date | null;
}

export interface RequestRoleScopes {
  globalRoleKeys: RoleKey[];
  projectRoleKeys: RoleKey[];
}

export class RequestAuthContextStore {
  /** Bound to the root PrismaService instance so transactional `tx` clients never hit this store. */
  rootClient?: object;
  verifiedUser?: VerifiedRequestUserSnapshot;
  extractedProjectId?: string;
  hasExtractedProjectId = false;

  readonly globalUserPositions = new Map<string, Promise<Array<{ positionId: string }>>>();
  readonly projectUserPositions = new Map<string, Promise<Array<{ positionId: string; projectId: string | null }>>>();
  readonly allProjectUserPositions = new Map<string, Promise<Array<{ positionId: string; projectId: string | null }>>>();
  readonly projectMembers = new Map<string, Promise<Array<{ projectId: string; positionKey: string }>>>();
  readonly allProjectMembers = new Map<string, Promise<Array<{ projectId: string; positionKey: string }>>>();
  readonly visibleProjectIds = new Map<string, Promise<string[]>>();
  readonly activeRoleScopes = new Map<string, Promise<RoleKey[]>>();

  memoize<T>(
    map: Map<string, Promise<T>>,
    key: string,
    loader: () => Promise<T>
  ): Promise<T> {
    const existing = map.get(key);
    if (existing) return existing;
    const pending = loader().catch((error) => {
      map.delete(key);
      throw error;
    });
    map.set(key, pending);
    return pending;
  }
}

const requestAuthStorage = new AsyncLocalStorage<RequestAuthContextStore>();

export function runWithRequestAuthContext<T>(fn: () => T): T {
  return requestAuthStorage.run(new RequestAuthContextStore(), fn);
}

/**
 * Returns the current per-request context ONLY if:
 * 1. We are currently inside an active HTTP request context (`AsyncLocalStorage`), AND
 * 2. When `client` is provided, it matches the root non-transactional `PrismaService`
 *    (so `tx` transaction clients ALWAYS query PostgreSQL directly for MVCC correctness!).
 */
export function getRequestAuthContext(
  client?: object,
  expectedRootClient?: object
): RequestAuthContextStore | undefined {
  const store = requestAuthStorage.getStore();
  if (!store) return undefined;
  if (client && expectedRootClient && client !== expectedRootClient) {
    return undefined;
  }
  if (client) {
    if (!store.rootClient) {
      store.rootClient = expectedRootClient ?? client;
    } else if (store.rootClient !== client) {
      return undefined;
    }
  }
  return store;
}

interface HttpLikeRequest {
  method?: string;
}

interface HttpLikeResponse {
  statusCode?: number;
  on?: (event: string, listener: () => void) => void;
}

@Injectable()
export class RequestAuthContextMiddleware implements NestMiddleware {
  use(req: HttpLikeRequest, res: HttpLikeResponse, next: () => void): void {
    const method = (req.method ?? "GET").toUpperCase();
    const isMutation = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
    if (isMutation && typeof res?.on === "function") {
      res.on("finish", () => {
        if ((res.statusCode ?? 200) < 500) {
          invalidateMeReadCache();
        }
      });
    }
    runWithRequestAuthContext(() => next());
  }
}
