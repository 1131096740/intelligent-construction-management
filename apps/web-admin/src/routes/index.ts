import {
  createMemoryHistory,
  createRouter,
  createWebHistory
} from "vue-router";
import type { RouteLocationNormalized, RouterHistory, RouterScrollBehavior } from "vue-router";
import { toastWarning } from "../lib/feedback-toast";
import type { RoleKey } from "@jiangkong/shared-domain";
import { configureApiFetchNavigation } from "../api/api-fetch";
import { useAuthStore } from "../auth/auth.store";
import { buildRouteDocumentTitle } from "../lib/document-title";
import { isScreenLockedForUser } from "../lib/screen-lock-state";
import { hasAnyRole, webAdminRoutes } from "./route-records";

type SavedScrollPosition = Parameters<RouterScrollBehavior>[2];

interface ScrollCoordinates {
  left: number;
  top: number;
}

interface PendingPopTarget {
  position: number;
  routeIdentity: string;
  historyScrollPosition: ScrollCoordinates | null;
}

export class BrowserHistoryScrollPositionRegistry {
  private readonly positions = new Map<number, ScrollCoordinates>();
  private currentPosition: number | null;
  private pendingTarget: PendingPopTarget | null = null;

  constructor(initialHistoryState: unknown) {
    this.currentPosition = readHistoryPosition(initialHistoryState);
  }

  capturePopState(
    targetHistoryState: unknown,
    outgoingScrollPosition: ScrollCoordinates,
    targetRouteIdentity: string
  ) {
    if (this.currentPosition !== null) {
      this.positions.set(
        this.currentPosition,
        normalizeScrollCoordinates(outgoingScrollPosition)
      );
    }
    const targetPosition = readHistoryPosition(targetHistoryState);
    const historyScrollPosition =
      readHistoryScrollPosition(targetHistoryState);
    const canonicalRouteIdentity =
      canonicalizeRouteIdentity(targetRouteIdentity);
    this.pendingTarget =
      targetPosition !== null && canonicalRouteIdentity
        ? {
            position: targetPosition,
            routeIdentity: canonicalRouteIdentity,
            historyScrollPosition
          }
        : null;
  }

  syncCurrentPosition(historyState: unknown) {
    this.currentPosition = readHistoryPosition(historyState);
  }

  consumePendingScrollPosition(
    currentHistoryState: unknown,
    finalRouteIdentity: string
  ): ScrollCoordinates | null {
    const pendingTarget = this.pendingTarget;
    this.pendingTarget = null;
    if (!pendingTarget) {
      return null;
    }

    const currentPosition = readHistoryPosition(currentHistoryState);
    const canonicalRouteIdentity =
      canonicalizeRouteIdentity(finalRouteIdentity);
    if (
      currentPosition !== pendingTarget.position ||
      canonicalRouteIdentity !== pendingTarget.routeIdentity
    ) {
      return null;
    }

    const position =
      this.positions.get(pendingTarget.position) ??
      pendingTarget.historyScrollPosition;
    return position ? { ...position } : null;
  }
}

export function resolveRouteScrollPosition(
  to: { hash?: string },
  savedPosition: SavedScrollPosition,
  pendingPopPosition: ScrollCoordinates | null = null
) {
  if (savedPosition) {
    return savedPosition;
  }
  if (pendingPopPosition) {
    return pendingPopPosition;
  }
  if (to.hash && to.hash !== "#") {
    return { el: to.hash };
  }
  return { left: 0, top: 0 };
}

export function createBrowserHistoryScrollPositionRegistryInstaller() {
  const installations = new Map<
    Window,
    {
      registry: BrowserHistoryScrollPositionRegistry;
      popStateHandler: (event: PopStateEvent) => void;
    }
  >();

  return {
    install(windowRef: Window) {
      const installed = installations.get(windowRef);
      if (installed) {
        return installed.registry;
      }

      const registry = new BrowserHistoryScrollPositionRegistry(
        windowRef.history.state
      );
      const popStateHandler = (event: PopStateEvent) => {
        registry.capturePopState(
          event.state,
          {
            left: windowRef.scrollX,
            top: windowRef.scrollY
          },
          currentWindowRouteIdentity(windowRef.location)
        );
      };
      windowRef.addEventListener("popstate", popStateHandler);
      installations.set(windowRef, { registry, popStateHandler });
      return registry;
    },
    dispose() {
      for (const [windowRef, installation] of installations) {
        windowRef.removeEventListener(
          "popstate",
          installation.popStateHandler
        );
      }
      installations.clear();
    }
  };
}

const browserScrollRegistryInstaller =
  createBrowserHistoryScrollPositionRegistryInstaller();
const hotModule = (
  import.meta as ImportMeta & {
    hot?: { dispose(callback: () => void): void };
  }
).hot;
if (hotModule) {
  hotModule.dispose(() => browserScrollRegistryInstaller.dispose());
}

function readHistoryPosition(state: unknown): number | null {
  if (!state || typeof state !== "object") {
    return null;
  }
  const position = (state as { position?: unknown }).position;
  return typeof position === "number" &&
    Number.isSafeInteger(position) &&
    position >= 0
    ? position
    : null;
}

function readHistoryScrollPosition(state: unknown): ScrollCoordinates | null {
  if (!state || typeof state !== "object") {
    return null;
  }
  const scroll = (state as { scroll?: unknown }).scroll;
  if (!scroll || typeof scroll !== "object") {
    return null;
  }
  const { left, top } = scroll as {
    left?: unknown;
    top?: unknown;
  };
  return typeof left === "number" &&
    Number.isFinite(left) &&
    typeof top === "number" &&
    Number.isFinite(top)
    ? { left, top }
    : null;
}

function normalizeScrollCoordinates(
  position: ScrollCoordinates
): ScrollCoordinates {
  return {
    left: Number.isFinite(position.left) ? position.left : 0,
    top: Number.isFinite(position.top) ? position.top : 0
  };
}

function currentWindowRouteIdentity(
  locationRef: Pick<Location, "pathname" | "search" | "hash">
): string {
  return `${locationRef.pathname}${locationRef.search}${locationRef.hash}`;
}

function canonicalizeRouteIdentity(routeIdentity: string): string | null {
  try {
    const url = new URL(routeIdentity, "https://jiangkong.local");
    if (url.origin !== "https://jiangkong.local") {
      return null;
    }
    return decodeURI(`${url.pathname}${url.search}${url.hash}`);
  } catch {
    return null;
  }
}

export function decodeRoutePathOnly(rawPath: string): string {
  const suffixIndex = rawPath.search(/[?#]/u);
  const pathPart = suffixIndex === -1 ? rawPath : rawPath.slice(0, suffixIndex);
  const suffix = suffixIndex === -1 ? "" : rawPath.slice(suffixIndex);
  try {
    const decodedPath = decodeURI(pathPart);
    return decodedPath === pathPart ? rawPath : `${decodedPath}${suffix}`;
  } catch {
    return rawPath;
  }
}

export function createDecodedPathHistory<T extends RouterHistory>(baseHistory: T): T {
  return new Proxy(baseHistory, {
    get(target, prop, receiver) {
      if (prop === "location") {
        return decodeRoutePathOnly(target.location);
      }
      if (prop === "listen") {
        return (callback: Parameters<RouterHistory["listen"]>[0]) =>
          target.listen((to, from, info) =>
            callback(decodeRoutePathOnly(to), decodeRoutePathOnly(from), info)
          );
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
}

const browserHistoryScrollRegistry =
  typeof window === "undefined"
    ? null
    : browserScrollRegistryInstaller.install(window);
const rawRouterHistory =
  typeof window === "undefined" ? createMemoryHistory() : createWebHistory();
const routerHistory = createDecodedPathHistory(rawRouterHistory);

let lastNavigationRestoredScroll = false;

export function resetViewportScrollTop(
  windowRef: Pick<Window, "scrollTo"> | null | undefined =
    typeof window === "undefined" ? null : window,
  documentRef: Pick<Document, "querySelector"> | null | undefined =
    typeof document === "undefined" ? null : document
): void {
  try {
    windowRef?.scrollTo(0, 0);
  } catch {
    // Ignore environments where window.scrollTo is unavailable.
  }
  try {
    const mainContent = documentRef?.querySelector<HTMLElement>("#main-content");
    if (mainContent) {
      if (typeof mainContent.scrollTo === "function") {
        mainContent.scrollTo({ top: 0, left: 0 });
      } else {
        mainContent.scrollTop = 0;
        mainContent.scrollLeft = 0;
      }
    }
  } catch {
    // Ignore scroll errors on detached containers.
  }
}

export const router = createRouter({
  history: routerHistory,
  routes: webAdminRoutes,
  scrollBehavior(to, _from, savedPosition) {
    const pendingPopPosition =
      browserHistoryScrollRegistry?.consumePendingScrollPosition(
        window.history.state,
        to.fullPath
      ) ?? null;
    lastNavigationRestoredScroll = Boolean(savedPosition || pendingPopPosition);
    return resolveRouteScrollPosition(to, savedPosition, pendingPopPosition);
  }
});

interface RouteAccessTarget {
  fullPath: string;
  meta: {
    public?: unknown;
    passwordChange?: unknown;
    requiredRoleKeys?: readonly RoleKey[];
    requiredGlobalRoleKeys?: readonly RoleKey[];
    requiredServerAction?: "business_party.create";
    isNotFound?: unknown;
    title?: unknown;
  };
}

interface RouteAccessAuth {
  isAuthenticated: boolean;
  mustChangePassword?: boolean;
  roleKeys: readonly RoleKey[] | undefined;
  globalRoleKeys?: readonly RoleKey[];
  screenLocked?: boolean;
  sessionExpired?: boolean;
}

interface EncodedRouteTarget {
  path: string;
  query: Record<string, string | null | (string | null)[]>;
  hash: string;
}

interface RouteNavigationTarget extends RouteAccessTarget, EncodedRouteTarget {
  matched: readonly unknown[];
}

interface RouteNavigationSource {
  matched: readonly unknown[];
}

export function buildEncodedRouteRedirect(to: EncodedRouteTarget) {
  try {
    const decodedPath = decodeURI(to.path);
    if (decodedPath === to.path) {
      return null;
    }

    return {
      path: decodedPath,
      query: to.query,
      hash: to.hash,
      replace: true
    };
  } catch {
    return null;
  }
}

export function resolveRouteAccess(to: RouteAccessTarget, auth: RouteAccessAuth) {
  if (to.meta.public) {
    return true;
  }

  if (!auth.isAuthenticated) {
    return { path: "/login", query: { redirect: to.fullPath } };
  }

  if (auth.mustChangePassword && !to.meta.passwordChange) {
    return { path: "/change-password", query: { redirect: to.fullPath } };
  }

  if (!auth.mustChangePassword && to.meta.passwordChange) {
    return { path: "/首页" };
  }

  if (!hasAnyRole(auth.roleKeys, to.meta.requiredRoleKeys)) {
    return { path: "/首页" };
  }

  if (!hasAnyRole(auth.globalRoleKeys ?? [], to.meta.requiredGlobalRoleKeys)) {
    return { path: "/首页" };
  }

  return true;
}

export async function resolveServerRouteAccess(
  to: RouteAccessTarget,
  verify: (action: "business_party.create") => Promise<boolean>
) {
  const action = to.meta.requiredServerAction;
  if (!action) return true;
  try {
    if (await verify(action)) return true;
  } catch {
    // Any transport or authorization ambiguity remains fail-closed.
  }
  return {
    path: "/首页"
  };
}

export function resolveScreenLockNavigation(
  to: Pick<RouteNavigationTarget, "path" | "meta">,
  from: RouteNavigationSource,
  auth: Pick<RouteAccessAuth, "isAuthenticated" | "screenLocked" | "sessionExpired">
): false | { path: string; replace: true } | null {
  if (to.meta.public || !auth.screenLocked) {
    return null;
  }
  if (!auth.isAuthenticated && !auth.sessionExpired) {
    return null;
  }
  if (from.matched.length > 0) {
    return false;
  }
  if (auth.isAuthenticated && to.path === "/手写签名") {
    return { path: "/首页", replace: true };
  }
  return null;
}

export function resolveRouteNavigation(
  to: RouteNavigationTarget,
  from: RouteNavigationSource,
  auth: RouteAccessAuth
) {
  const lockNavigation = resolveScreenLockNavigation(to, from, auth);
  if (lockNavigation !== null) {
    return lockNavigation;
  }

  if (to.meta.isNotFound) {
    const encodedRouteRedirect = buildEncodedRouteRedirect(to);
    if (encodedRouteRedirect) {
      return encodedRouteRedirect;
    }
  }

  if (to.matched.length === 0) {
    const encodedRouteRedirect = buildEncodedRouteRedirect(to);
    if (encodedRouteRedirect) {
      return encodedRouteRedirect;
    }
    const access = resolveRouteAccess(to, auth);
    if (access !== true) {
      return access;
    }
    return { path: "/首页", replace: true };
  }

  return resolveRouteAccess(to, auth);
}

export { buildRouteDocumentTitle };

export const ROUTE_FORBIDDEN_WARNING_MESSAGE = "当前账号岗位暂无权访问该页面，已返回首页";
export const ROUTE_NOT_FOUND_WARNING_MESSAGE = "访问的页面不存在，已为您返回工作台";

export function isRouteRoleForbidden(to: RouteAccessTarget, auth: RouteAccessAuth): boolean {
  if (to.meta.public || !auth.isAuthenticated) {
    return false;
  }

  if (auth.mustChangePassword && !to.meta.passwordChange) {
    return false;
  }

  if (!auth.mustChangePassword && to.meta.passwordChange) {
    return false;
  }

  return (
    !hasAnyRole(auth.roleKeys, to.meta.requiredRoleKeys) ||
    !hasAnyRole(auth.globalRoleKeys ?? [], to.meta.requiredGlobalRoleKeys)
  );
}

export function createRouteForbiddenNotifier(options?: {
  notify?: (message: string) => void;
  cooldownMs?: number;
  now?: () => number;
}) {
  const cooldownMs = options?.cooldownMs ?? 2000;
  const now = options?.now ?? (() => Date.now());
  const notify =
    options?.notify ??
    ((message: string) => {
      if (typeof window === "undefined") {
        return;
      }
      toastWarning(message);
    });

  let lastNotifiedAt: number | null = null;

  return {
    notifyForbidden(): boolean {
      const current = now();
      if (lastNotifiedAt !== null && current - lastNotifiedAt < cooldownMs) {
        return false;
      }
      lastNotifiedAt = current;
      notify(ROUTE_FORBIDDEN_WARNING_MESSAGE);
      return true;
    },
    reset() {
      lastNotifiedAt = null;
    }
  };
}

const routeForbiddenNotifier = createRouteForbiddenNotifier();

export function createRouteNotFoundNotifier(options?: {
  notify?: (message: string) => void;
  cooldownMs?: number;
  now?: () => number;
}) {
  const cooldownMs = options?.cooldownMs ?? 2000;
  const now = options?.now ?? (() => Date.now());
  const notify =
    options?.notify ??
    ((message: string) => {
      if (typeof window === "undefined") {
        return;
      }
      toastWarning(message);
    });

  let lastNotifiedAt: number | null = null;

  return {
    notifyNotFound(): boolean {
      const current = now();
      if (lastNotifiedAt !== null && current - lastNotifiedAt < cooldownMs) {
        return false;
      }
      lastNotifiedAt = current;
      notify(ROUTE_NOT_FOUND_WARNING_MESSAGE);
      return true;
    },
    reset() {
      lastNotifiedAt = null;
    }
  };
}

const routeNotFoundNotifier = createRouteNotFoundNotifier();

export function shouldFocusMainContentAfterNavigation(
  to: Pick<RouteLocationNormalized, "path">,
  from: Pick<RouteLocationNormalized, "path">,
  failure?: unknown
): boolean {
  return !failure && to.path !== from.path;
}

export function focusMainContent(documentRef: Pick<Document, "querySelector">) {
  documentRef.querySelector<HTMLElement>("#main-content")?.focus({ preventScroll: true });
}

router.beforeEach(async (to, from) => {
  const auth = useAuthStore();
  const screenLocked = Boolean(
    auth.user?.id && (auth.sessionExpired || isScreenLockedForUser(auth.user.id))
  );
  const routeAuth: RouteAccessAuth = {
    isAuthenticated: auth.isAuthenticated,
    mustChangePassword: Boolean(auth.user?.mustChangePassword),
    roleKeys: auth.user?.roleKeys,
    globalRoleKeys: auth.user?.globalRoleKeys,
    screenLocked,
    sessionExpired: auth.sessionExpired
  };
  const lockNavigation = resolveScreenLockNavigation(to, from, routeAuth);
  if (lockNavigation !== null) {
    return lockNavigation;
  }
  if (to.meta.requiredServerAction) {
    const serverActionTarget = {
      ...to,
      meta: { ...to.meta, requiredGlobalRoleKeys: undefined }
    };
    const authentication = resolveRouteAccess(serverActionTarget, routeAuth);
    if (authentication !== true) {
      if (isRouteRoleForbidden(serverActionTarget, routeAuth)) {
        routeForbiddenNotifier.notifyForbidden();
      }
      return authentication;
    }
    if (!screenLocked) {
      const serverAccess = await resolveServerRouteAccess(to, async (action) => {
        const { getBusinessPartyCreateCapability } = await import(
          "../api/contract-workbench.api"
        );
        const capability = await getBusinessPartyCreateCapability();
        return capability.availableActions.includes(action);
      });
      if (serverAccess !== true) {
        routeForbiddenNotifier.notifyForbidden();
        return serverAccess;
      }
    }
  }
  const navigation = resolveRouteNavigation(to, from, routeAuth);
  if (navigation !== true && to.matched.length > 0 && isRouteRoleForbidden(to, routeAuth)) {
    routeForbiddenNotifier.notifyForbidden();
  } else if (
    to.matched.length === 0 &&
    !buildEncodedRouteRedirect(to) &&
    typeof navigation === "object" &&
    navigation !== null &&
    "path" in navigation &&
    navigation.path === "/首页"
  ) {
    routeNotFoundNotifier.notifyNotFound();
  }
  return navigation;
});

router.afterEach((to, from, failure) => {
  if (typeof document === "undefined" || typeof window === "undefined") {
    return;
  }
  if (failure) {
    return;
  }

  browserHistoryScrollRegistry?.syncCurrentPosition(window.history.state);
  document.title = buildRouteDocumentTitle(to);
  // 仅在真实切换路径（而非同页 query 同步）时转移焦点并重置桌面与移动端滚动容器到顶部
  if (shouldFocusMainContentAfterNavigation(to, from, failure)) {
    const hasHash = Boolean(to.hash && to.hash !== "#");
    if (!lastNavigationRestoredScroll && !hasHash) {
      resetViewportScrollTop(window, document);
    }
    lastNavigationRestoredScroll = false;
    window.setTimeout(() => focusMainContent(document), 0);
  } else {
    lastNavigationRestoredScroll = false;
  }
});

configureApiFetchNavigation({
  isOnLoginRoute: () => router.currentRoute.value.path === "/login",
  redirectToLogin: () => {
    const current = router.currentRoute.value;
    if (current.path !== "/login") {
      void router.push({ path: "/login", query: { redirect: current.fullPath } });
    }
  },
  redirectToPasswordChange: () => {
    const current = router.currentRoute.value;
    if (current.path !== "/change-password") {
      void router.push({ path: "/change-password", query: { redirect: current.fullPath } });
    }
  }
});
