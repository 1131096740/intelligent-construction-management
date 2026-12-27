export const COMPACT_NAVIGATION_MEDIA_QUERY = "(max-width: 1023px)";
export const AUTO_COLLAPSE_SIDEBAR_MEDIA_QUERY = "(min-width: 1024px) and (max-width: 1280px)";

const MOBILE_FOCUS_SUBPAGE_SEGMENT_RE =
  /\/(?:新建|表外对上新建|修改|修改草稿|维护|编辑|已签登记|已签补录|补录)(?:\/|$)/u;

/**
 * 移动端（< 768px）进入二级详情或填报专注页时隐藏全局底部 TabBar，
 * 将屏幕底端完整让给页内单行操作条（原生 App 推入页体验），避免双底栏叠罗汉与遮挡。
 */
export function isMobileFocusSubpageRoute(route: {
  path?: string;
  params?: Record<string, unknown>;
  meta?: Record<string, unknown>;
}): boolean {
  if (route.meta?.showMobileBottomNav === true) return false;
  if (route.meta?.hideMobileBottomNav === true) return true;
  const hasRouteParams = Object.values(route.params ?? {}).some((value) => {
    if (Array.isArray(value)) {
      return value.some((item) => String(item ?? "").trim().length > 0);
    }
    return String(value ?? "").trim().length > 0;
  });
  if (hasRouteParams) return true;
  const rawPath = route.path ?? "";
  let decodedPath = rawPath;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    decodedPath = rawPath;
  }
  return MOBILE_FOCUS_SUBPAGE_SEGMENT_RE.test(decodedPath);
}

export function sidebarCollapsedStorageKey(userId: string): string {
  return `jg:sidebar-collapsed:${userId}`;
}

export function readExplicitSidebarPreference(
  userId: string | null | undefined,
  storage?: Pick<Storage, "getItem"> | null
): boolean | null {
  if (!userId) return null;
  const resolvedStorage =
    storage !== undefined
      ? storage
      : typeof window !== "undefined"
        ? window.localStorage
        : null;
  if (!resolvedStorage) return null;
  try {
    const saved = resolvedStorage.getItem(sidebarCollapsedStorageKey(userId));
    if (saved === "1") return true;
    if (saved === "0") return false;
    return null;
  } catch {
    return null;
  }
}

export function resolveSidebarCollapsedState(options: {
  userId: string | null | undefined;
  autoCollapseMatches: boolean;
  storage?: Pick<Storage, "getItem"> | null;
}): boolean {
  const explicitPreference = readExplicitSidebarPreference(options.userId, options.storage);
  if (explicitPreference !== null) {
    return explicitPreference;
  }
  return options.autoCollapseMatches;
}
