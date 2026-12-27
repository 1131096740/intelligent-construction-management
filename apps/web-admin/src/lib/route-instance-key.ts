export interface RouteViewKeyInput {
  path?: string | null;
  params?: Record<string, unknown> | null;
}

/**
 * Normalize a route path so percent-encoded UTF-8 Chinese segments, duplicate
 * slashes, and trailing slashes map to the same canonical path while keeping
 * encoded `%2F` inside a single segment unambiguous.
 */
export function normalizeRouteInstancePath(rawPath: string | null | undefined): string {
  const trimmed = (rawPath ?? "").trim();
  if (!trimmed) return "/";
  const segments = trimmed
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => {
      try {
        return decodeURIComponent(segment).replaceAll("/", "%2F");
      } catch {
        return segment;
      }
    });
  return segments.length ? `/${segments.join("/")}` : "/";
}

function serializeRouteParams(params: Record<string, unknown> | null | undefined): string {
  if (!params || typeof params !== "object") return "";
  const entries = Object.entries(params)
    .filter(([key, value]) => {
      if (!key) return false;
      if (value === undefined || value === null || value === "") return false;
      if (Array.isArray(value) && value.length === 0) return false;
      return true;
    })
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => {
      const normalizedValue = Array.isArray(value)
        ? value.map((item) => String(item ?? "")).join(",")
        : String(value);
      return `${key}=${normalizedValue}`;
    });
  return entries.join("&");
}

/**
 * Build a deterministic `<router-view>` isolation key from normalized path,
 * dynamic route params, and error-recovery counter.
 *
 * - Changes whenever the path or any dynamic param (`:id`, `:contractId`, etc.)
 *   changes, cleanly remounting shared create/edit & detail pages so record A's
 *   state can never leak into record B.
 * - Ignores `route.query` and `route.hash` so list filtering (`?q=`),
 *   pagination (`?page=`), quick peek (`?peek=`), and in-record tabs (`?tab=`)
 *   never cause unnecessary remount flicker.
 */
export function buildRouteViewKey(
  route: RouteViewKeyInput | null | undefined,
  recoveryKey = 0
): string {
  const normalizedPath = normalizeRouteInstancePath(route?.path);
  const serializedParams = serializeRouteParams(route?.params);
  const base = serializedParams ? `${normalizedPath}?params:${serializedParams}` : normalizedPath;
  return `${recoveryKey}:${base}`;
}
