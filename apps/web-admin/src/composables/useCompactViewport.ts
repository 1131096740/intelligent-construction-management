import { onBeforeUnmount, ref, watch, type Ref } from "vue";

export const DEFAULT_COMPACT_MEDIA_QUERY = "(max-width: 720px)";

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

  return activeEntry.matches;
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
