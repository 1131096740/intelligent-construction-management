export const COMPACT_NAVIGATION_MEDIA_QUERY = "(max-width: 1023px)";
export const AUTO_COLLAPSE_SIDEBAR_MEDIA_QUERY = "(min-width: 1024px) and (max-width: 1280px)";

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
