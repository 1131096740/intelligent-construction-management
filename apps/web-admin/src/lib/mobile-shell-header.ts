import {
  computed,
  inject,
  onBeforeUnmount,
  provide,
  reactive,
  toValue,
  watchEffect,
  type ComputedRef,
  type InjectionKey,
  type MaybeRefOrGetter
} from "vue";
import type { RouteLocationRaw } from "vue-router";

export interface MobileShellHeaderEntry {
  title?: string;
  backTo?: RouteLocationRaw | null;
  backLabel?: string;
  onBack?: (() => void) | null;
  hasBack?: boolean;
  /**
   * When true (e.g. JgDetailHeader), the body keeps its own full document title visible
   * so the mobile top bar can prefer the concise route/page title instead of duplicating.
   */
  keepBodyTitleVisible?: boolean;
  priority?: number;
}

export interface ResolvedMobileShellHeader {
  title: string;
  backTo: RouteLocationRaw | null;
  backLabel: string;
  onBack: (() => void) | null;
  hasBack: boolean;
  keepBodyTitleVisible: boolean;
  hasRegisteredHeader: boolean;
}

export interface MobileShellHeaderController {
  readonly current: ComputedRef<ResolvedMobileShellHeader>;
  register(entry: MobileShellHeaderEntry): symbol;
  update(id: symbol, entry: MobileShellHeaderEntry): void;
  unregister(id: symbol): void;
}

interface StoredHeaderRecord {
  id: symbol;
  order: number;
  entry: MobileShellHeaderEntry;
}

export const mobileShellHeaderKey: InjectionKey<MobileShellHeaderController> =
  Symbol("jg-mobile-shell-header");

function hasExplicitBack(entry: MobileShellHeaderEntry): boolean {
  return Boolean(
    entry.hasBack ||
      entry.backTo ||
      entry.onBack ||
      (entry.backLabel && entry.backLabel.trim().length > 0)
  );
}

export function createMobileShellHeaderController(): MobileShellHeaderController {
  const records = reactive<StoredHeaderRecord[]>([]);
  let seq = 0;

  const current = computed<ResolvedMobileShellHeader>(() => {
    if (!records.length) {
      return {
        title: "",
        backTo: null,
        backLabel: "",
        onBack: null,
        hasBack: false,
        keepBodyTitleVisible: false,
        hasRegisteredHeader: false
      };
    }

    const sorted = [...records].sort((left, right) => {
      const priorityDiff = (right.entry.priority ?? 0) - (left.entry.priority ?? 0);
      if (priorityDiff !== 0) return priorityDiff;
      return right.order - left.order;
    });

    const titleSource = sorted.find((record) => Boolean(record.entry.title?.trim()));
    const backSource = sorted.find((record) => hasExplicitBack(record.entry));

    return {
      title: titleSource?.entry.title?.trim() ?? "",
      backTo: backSource?.entry.backTo ?? null,
      backLabel: backSource?.entry.backLabel?.trim() ?? "",
      onBack: backSource?.entry.onBack ?? null,
      hasBack: Boolean(backSource),
      keepBodyTitleVisible: Boolean(titleSource?.entry.keepBodyTitleVisible),
      hasRegisteredHeader: true
    };
  });

  function register(entry: MobileShellHeaderEntry): symbol {
    const id = Symbol("jg-mobile-shell-header-entry");
    records.push({ id, order: ++seq, entry: { ...entry } });
    return id;
  }

  function update(id: symbol, entry: MobileShellHeaderEntry): void {
    const target = records.find((record) => record.id === id);
    if (!target) return;
    target.entry = { ...entry };
  }

  function unregister(id: symbol): void {
    const index = records.findIndex((record) => record.id === id);
    if (index >= 0) {
      records.splice(index, 1);
    }
  }

  return {
    current,
    register,
    update,
    unregister
  };
}

export function provideMobileShellHeader(): MobileShellHeaderController {
  const controller = createMobileShellHeaderController();
  provide(mobileShellHeaderKey, controller);
  return controller;
}

export function useMobileShellHeader(
  source: MaybeRefOrGetter<MobileShellHeaderEntry | null | undefined>
): void {
  const controller = inject(mobileShellHeaderKey, null);
  if (!controller) return;

  let entryId: symbol | null = null;

  watchEffect(() => {
    const next = toValue(source);
    if (!next) {
      if (entryId) {
        controller.unregister(entryId);
        entryId = null;
      }
      return;
    }
    if (!entryId) {
      entryId = controller.register(next);
    } else {
      controller.update(entryId, next);
    }
  });

  onBeforeUnmount(() => {
    if (entryId) {
      controller.unregister(entryId);
      entryId = null;
    }
  });
}

export function countDecodedRouteDepth(rawPath?: string): number {
  const path = (rawPath ?? "").trim();
  if (!path) return 0;
  let decoded = path;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    decoded = path;
  }
  return decoded
    .split("/")
    .map((segment) => segment.trim())
    .filter(Boolean).length;
}

export function isMobileSecondarySubpageRoute(
  route: {
    path?: string;
    params?: Record<string, unknown>;
    meta?: Record<string, unknown>;
  },
  registeredHeader?: Pick<ResolvedMobileShellHeader, "hasBack" | "backTo"> | null
): boolean {
  if (route.meta?.showMobileBottomNav === true) return false;
  if (route.meta?.hideMobileBottomNav === true) return true;
  if (registeredHeader?.hasBack || registeredHeader?.backTo) return true;
  return countDecodedRouteDepth(route.path) >= 2;
}

export function hasInAppRouterHistory(
  historyState?: { back?: unknown; position?: unknown } | null
): boolean {
  const state =
    historyState !== undefined
      ? historyState
      : typeof window !== "undefined"
        ? (window.history.state as { back?: unknown; position?: unknown } | null)
        : null;
  if (!state) return false;
  if (typeof state.back === "string" && state.back.trim().length > 0) {
    return true;
  }
  return typeof state.position === "number" && state.position > 0;
}

export function resolveMobileShellBackTarget(options: {
  registeredBackTo?: RouteLocationRaw | null;
  activeNavigationPath?: string;
  currentPath?: string;
  fallbackPath?: string;
}): RouteLocationRaw {
  if (options.registeredBackTo) {
    return options.registeredBackTo;
  }
  const activeNav = (options.activeNavigationPath ?? "").trim();
  const current = (options.currentPath ?? "").trim();
  if (activeNav && activeNav !== current) {
    return activeNav;
  }
  return options.fallbackPath ?? "/首页";
}
