/**
 * 深链锚定定位辅助工具（供工作台 / 待办跳转后高亮与居中滚动复用）。
 */

export type AffiliateBusinessSubTab = "contract" | "settlement" | "payment";

export function normalizeAffiliateBusinessSubTab(
  value: unknown
): AffiliateBusinessSubTab | "" {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (trimmed === "contract" || trimmed === "settlement" || trimmed === "payment") {
    return trimmed;
  }
  return "";
}

type ScrollContainerLike =
  | ParentNode
  | { $el?: ParentNode | null }
  | null
  | undefined;

function resolveContainerNode(container: ScrollContainerLike): ParentNode | null {
  if (!container) return null;
  if ("querySelectorAll" in container && typeof container.querySelectorAll === "function") {
    return container;
  }
  if ("$el" in container && container.$el && typeof container.$el.querySelectorAll === "function") {
    return container.$el;
  }
  return null;
}

/**
 * 依据 data-deep-link-id 属性查找目标 DOM 节点并平滑居中滚动。
 * 若在 SSR 或无 scrollIntoView 的测试环境中调用，安全降级返回 false。
 */
export function scrollDeepLinkTargetIntoView(
  recordId: string,
  container?: ScrollContainerLike
): boolean {
  const normalized = recordId.trim();
  if (!normalized || typeof document === "undefined") return false;
  const root: ParentNode = resolveContainerNode(container) ?? document;
  const candidates = root.querySelectorAll<HTMLElement>("[data-deep-link-id]");
  for (const element of candidates) {
    if (element.dataset.deepLinkId === normalized) {
      if (typeof element.scrollIntoView === "function") {
        element.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      return true;
    }
  }
  return false;
}
