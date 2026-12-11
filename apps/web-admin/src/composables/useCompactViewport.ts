import { getCurrentInstance, onBeforeUnmount, ref, watch, type Ref } from "vue";

/**
 * Official 3-tier / 4-range viewport breakpoint single source of truth:
 * - Mobile:  <= 767px
 * - Tablet:  768px - 1023px (drawer navigation, no mobile bottom bar)
 * - Laptop:  1024px - 1280px (auto-collapsed 56px icon sidebar, no mobile bottom bar)
 * - Desktop: >= 1281px (widescreen enhancement >= 1440px)
 */
export const MOBILE_MAX_WIDTH = 767;
export const DRAWER_NAV_MAX_WIDTH = 1023;
export const LAPTOP_MIN_WIDTH = 1024;
export const LAPTOP_MAX_WIDTH = 1280;
export const DESKTOP_MIN_WIDTH = 1281;
export const WIDESCREEN_MIN_WIDTH = 1440;

export const MOBILE_MEDIA_QUERY = `(max-width: ${MOBILE_MAX_WIDTH}px)`;
export const DRAWER_NAV_MEDIA_QUERY = `(max-width: ${DRAWER_NAV_MAX_WIDTH}px)`;
export const TABLET_MEDIA_QUERY = `(min-width: ${MOBILE_MAX_WIDTH + 1}px) and (max-width: ${DRAWER_NAV_MAX_WIDTH}px)`;
export const LAPTOP_MEDIA_QUERY = `(min-width: ${LAPTOP_MIN_WIDTH}px) and (max-width: ${LAPTOP_MAX_WIDTH}px)`;
export const AUTO_COLLAPSE_SIDEBAR_MEDIA_QUERY = LAPTOP_MEDIA_QUERY;
export const DESKTOP_MEDIA_QUERY = `(min-width: ${DESKTOP_MIN_WIDTH}px)`;
export const WIDESCREEN_MEDIA_QUERY = `(min-width: ${WIDESCREEN_MIN_WIDTH}px)`;

export const DEFAULT_COMPACT_MEDIA_QUERY = MOBILE_MEDIA_QUERY;

interface SharedMediaEntry {
  mql: MediaQueryList;
  matches: Ref<boolean>;
  subscribers: number;
  handler: (event: MediaQueryListEvent) => void;
}

const sharedQueries = new Map<string, SharedMediaEntry>();

function resolveMediaQuery(queryOrMaxWidth: string | number): string {
  return typeof queryOrMaxWidth === "number"
    ? `(max-width: ${queryOrMaxWidth}px)`
    : queryOrMaxWidth;
}

/**
 * Shared, ref-counted MediaQueryList composable so pages do not mount
 * duplicate desktop <table> + mobile card DOM trees or register redundant listeners.
 */
export function useCompactViewport(
  queryOrMaxWidth: string | number = DEFAULT_COMPACT_MEDIA_QUERY
): Readonly<Ref<boolean>> {
  const query = resolveMediaQuery(queryOrMaxWidth);
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return ref(false);
  }

  let entry = sharedQueries.get(query);
  if (!entry) {
    const mql = window.matchMedia(query);
    const matches = ref(Boolean(mql.matches));
    const handler = (event: MediaQueryListEvent) => {
      matches.value = event.matches;
    };
    if (typeof mql.addEventListener === "function") {
      mql.addEventListener("change", handler);
    } else if (typeof mql.addListener === "function") {
      mql.addListener(handler);
    }
    entry = { mql, matches, subscribers: 0, handler };
    sharedQueries.set(query, entry);
  }

  entry.subscribers += 1;
  const activeEntry = entry;

  if (getCurrentInstance()) {
    onBeforeUnmount(() => {
      activeEntry.subscribers -= 1;
      if (activeEntry.subscribers <= 0) {
        if (typeof activeEntry.mql.removeEventListener === "function") {
          activeEntry.mql.removeEventListener("change", activeEntry.handler);
        } else if (typeof activeEntry.mql.removeListener === "function") {
          activeEntry.mql.removeListener(activeEntry.handler);
        }
        sharedQueries.delete(query);
      }
    });
  }

  return activeEntry.matches;
}

export function useMobileViewport(): Readonly<Ref<boolean>> {
  return useCompactViewport(MOBILE_MEDIA_QUERY);
}

export function useDrawerNavigationViewport(): Readonly<Ref<boolean>> {
  return useCompactViewport(DRAWER_NAV_MEDIA_QUERY);
}

export function useAutoCollapseSidebarViewport(): Readonly<Ref<boolean>> {
  return useCompactViewport(AUTO_COLLAPSE_SIDEBAR_MEDIA_QUERY);
}

/**
 * Tracks whether a CSS container element is narrower than `maxWidthPx`
 * (mirroring `@container ... (max-width: Npx)` or `(width < Npx)`), so
 * container-responsive ledgers mount only one of desktop table vs mobile cards.
 */
export function useCompactContainer(
  containerRef: Ref<HTMLElement | null | undefined>,
  maxWidthPx: number,
  options: { inclusive?: boolean; fallbackViewportPx?: number } = {}
): Readonly<Ref<boolean>> {
  const inclusive = options.inclusive ?? true;
  const fallbackViewportPx = options.fallbackViewportPx ?? maxWidthPx;
  const viewportFallback = useCompactViewport(fallbackViewportPx);
  const compact = ref(viewportFallback.value);
  let observer: ResizeObserver | null = null;
  let observedElement: HTMLElement | null = null;
  let measured = false;

  const updateFromWidth = (width: number) => {
    if (!Number.isFinite(width) || width <= 0) return;
    measured = true;
    compact.value = inclusive ? width <= maxWidthPx : width < maxWidthPx;
  };

  const stopObserver = () => {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    observedElement = null;
  };

  const bindElement = (el: HTMLElement | null | undefined) => {
    if (el === observedElement) return;
    stopObserver();
    if (!el) return;
    observedElement = el;
    const initialWidth =
      typeof el.getBoundingClientRect === "function"
        ? el.getBoundingClientRect().width
        : el.clientWidth;
    if (initialWidth > 0) {
      updateFromWidth(initialWidth);
    }
    if (typeof ResizeObserver === "function") {
      observer = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) return;
        const rawBox = entry.contentBoxSize as
          | readonly ResizeObserverSize[]
          | ResizeObserverSize
          | undefined;
        const box = Array.isArray(rawBox) ? rawBox[0] : (rawBox as ResizeObserverSize | undefined);
        const inlineSize = box?.inlineSize ?? entry.contentRect.width;
        updateFromWidth(inlineSize);
      });
      observer.observe(el);
    }
  };

  watch(containerRef, (el) => {
    bindElement(el);
  }, { immediate: true });

  watch(viewportFallback, (next) => {
    if (!measured) {
      compact.value = next;
    }
  });

  onBeforeUnmount(() => {
    stopObserver();
  });

  return compact;
}

export function resetCompactViewportCacheForTests(): void {
  for (const entry of sharedQueries.values()) {
    if (typeof entry.mql.removeEventListener === "function") {
      entry.mql.removeEventListener("change", entry.handler);
    } else if (typeof entry.mql.removeListener === "function") {
      entry.mql.removeListener(entry.handler);
    }
  }
  sharedQueries.clear();
}
