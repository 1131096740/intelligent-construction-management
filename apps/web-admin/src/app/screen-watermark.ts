export interface ScreenWatermarkUser {
  id?: string | null;
  name?: string | null;
  phone?: string | null;
}

export interface ScreenWatermarkLine {
  text: string;
  fontSize: number;
  fontWeight: "normal";
}

const PUBLIC_NO_WATERMARK_PATHS = new Set([
  "/login",
  "/register",
  "/registration-status",
  "/forgot-password"
]);

export function formatShanghaiDateStamp(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(now);
}

export function formatWatermarkIdentityLine(user: ScreenWatermarkUser): string {
  const name = user.name?.trim() ?? "";
  if (!name) return "";

  const digits = (user.phone ?? "").replace(/\D/g, "");
  if (digits.length >= 4) {
    return `${name} ${digits.slice(-4)}`;
  }

  const compactId = (user.id ?? "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  if (compactId.length >= 4) {
    return `${name} ${compactId.slice(-4)}`;
  }

  return name;
}

/**
 * 构造登录态全站防截屏水印（两行：姓名 + 手机尾号4位 / 当日日期 YYYY-MM-DD）。
 * 登录页与未登录态返回 null，不渲染水印。
 */
export function buildScreenWatermarkContent(
  user: ScreenWatermarkUser | null | undefined,
  routePath: string,
  now: Date = new Date()
): ScreenWatermarkLine[] | null {
  if (!user) return null;
  if (PUBLIC_NO_WATERMARK_PATHS.has(routePath)) return null;

  const identity = formatWatermarkIdentityLine(user);
  if (!identity) return null;

  return [
    { text: identity, fontSize: 13, fontWeight: "normal" },
    { text: formatShanghaiDateStamp(now), fontSize: 12, fontWeight: "normal" }
  ];
}
