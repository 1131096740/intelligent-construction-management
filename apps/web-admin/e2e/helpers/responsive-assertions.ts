import { expect, type Locator, type Page } from "@playwright/test";

export async function expectBusinessContentWithinViewport(page: Page) {
  const clipped = await page.locator("#main-content").evaluate((root) => {
    const boundary = root.getBoundingClientRect();
    return [...root.querySelectorAll<HTMLElement>("h1,h2,h3,p,label,button,input,textarea,iframe,dt,dd")]
      .filter((element) => {
        if (element.closest(".t-table__content,.jg-workspace-scroll,.jg-document-preview__versions,.t-tabs__nav-scroll,.jg-business-grid__viewport")) return false;
        const bounds = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return bounds.width > 0 && bounds.height > 0 && style.visibility !== "hidden" &&
          (bounds.left < boundary.left - 1 || bounds.right > boundary.right + 1);
      })
      .map((element) => `${element.tagName}.${element.className}: ${element.textContent?.trim().slice(0, 40)}`);
  });
  expect(clipped).toEqual([]);
}

export async function expectNoDocumentHorizontalOverflow(page: Page) {
  const dimensions = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth
  }));

  expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.clientWidth + 1);
}

export async function expectNoNestedHorizontalScrollers(page: Page) {
  const nested = await page.evaluate(() => {
    const activeScrollers = [...document.querySelectorAll<HTMLElement>("body *")].filter((element) => {
      const overflow = getComputedStyle(element).overflowX;
      return (overflow === "auto" || overflow === "scroll") && element.scrollWidth > element.clientWidth + 1;
    });

    return activeScrollers.flatMap((element) =>
      activeScrollers.some((candidate) => candidate !== element && candidate.contains(element))
        ? [element.className || element.tagName]
        : []
    );
  });

  expect(nested).toEqual([]);
}

export async function expectHorizontalScrollOwner(locator: Locator) {
  const result = await locator.evaluate((element) => {
    const node = element as HTMLElement;
    const start = node.scrollLeft;
    node.scrollLeft = Math.min(80, Math.max(0, node.scrollWidth - node.clientWidth));
    const changed = node.scrollLeft !== start;
    node.scrollLeft = start;
    return { changed, clientWidth: node.clientWidth, scrollWidth: node.scrollWidth };
  });

  expect(result.scrollWidth).toBeGreaterThan(result.clientWidth);
  expect(result.changed).toBe(true);
}

export async function expectHorizontalScrollOwnerIfNeeded(locator: Locator) {
  await expect(locator).toBeVisible();
  const overflowing = await locator.evaluate((element) => element.scrollWidth > element.clientWidth + 1);
  if (overflowing) await expectHorizontalScrollOwner(locator);
}

interface OverlayAttachmentReport {
  isOverlayContainer: boolean;
  attachedToBody: boolean;
  trappedInsideContent: boolean;
  parentTag: string | null;
  parentClass: string;
  className: string;
}

/**
 * 校验当前打开的 `.t-dialog__ctx` / `.t-drawer` 必须直接挂载在 `document.body` 下，
 * 而不是困在 `#main-content` / `.content` / `.main-shell` 内部。
 * 在桌面 WebKit CI 上也能 100% 拦住真机 iOS WKChildScrollView 裁切回归。
 */
export async function assertDialogAttachedToBody(page: Page, dialogSelector?: string | Locator) {
  if (dialogSelector) {
    const target = typeof dialogSelector === "string" ? page.locator(dialogSelector) : dialogSelector;
    await expect(target.first()).toBeVisible();
    const report = await target.first().evaluate((element): OverlayAttachmentReport => {
      const overlayRoot = element.closest<HTMLElement>(".t-dialog__ctx, .t-drawer") ?? (element as HTMLElement);
      return {
        isOverlayContainer: overlayRoot.matches(".t-dialog__ctx, .t-drawer"),
        attachedToBody: overlayRoot.parentElement === document.body,
        trappedInsideContent: Boolean(overlayRoot.closest("#main-content, .content, .main-shell")),
        parentTag: overlayRoot.parentElement?.tagName.toLowerCase() ?? null,
        parentClass: overlayRoot.parentElement?.className ?? "",
        className: overlayRoot.className
      };
    });

    expect(
      report.isOverlayContainer,
      `预期目标位于 .t-dialog__ctx 或 .t-drawer 容器内，实际命中 class="${report.className}"`
    ).toBe(true);
    expect(
      report.trappedInsideContent,
      `浮层 (${report.className}) 被困在 #main-content/.content/.main-shell 内，真机 iOS 会被顶/底栏裁切`
    ).toBe(false);
    expect(
      report.attachedToBody,
      `浮层 (${report.className}) 必须直接挂载在 document.body 下（attach="body"），当前父节点为 <${report.parentTag ?? "null"} class="${report.parentClass}">`
    ).toBe(true);
    return;
  }

  let openOverlays: OverlayAttachmentReport[] = [];
  await expect
    .poll(async () => {
      openOverlays = await page.evaluate((): OverlayAttachmentReport[] => {
        const candidates = [...document.querySelectorAll<HTMLElement>(".t-dialog__ctx, .t-drawer")];
        const visible = candidates.filter((node) => {
          const style = getComputedStyle(node);
          if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
            return false;
          }
          const rect = node.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) return true;
          const inner = node.querySelector<HTMLElement>(".t-dialog, .t-drawer__content-wrapper");
          if (!inner) return false;
          const innerStyle = getComputedStyle(inner);
          const innerRect = inner.getBoundingClientRect();
          return (
            innerStyle.display !== "none" &&
            innerStyle.visibility !== "hidden" &&
            innerRect.width > 0 &&
            innerRect.height > 0
          );
        });
        return visible.map((overlayRoot) => ({
          isOverlayContainer: true,
          attachedToBody: overlayRoot.parentElement === document.body,
          trappedInsideContent: Boolean(overlayRoot.closest("#main-content, .content, .main-shell")),
          parentTag: overlayRoot.parentElement?.tagName.toLowerCase() ?? null,
          parentClass: overlayRoot.parentElement?.className ?? "",
          className: overlayRoot.className
        }));
      });
      return openOverlays.length;
    })
    .toBeGreaterThan(0);

  for (const report of openOverlays) {
    expect(
      report.trappedInsideContent,
      `浮层 (${report.className}) 被困在 #main-content/.content/.main-shell 内，真机 iOS 会被顶/底栏裁切`
    ).toBe(false);
    expect(
      report.attachedToBody,
      `浮层 (${report.className}) 必须直接挂载在 document.body 下（attach="body"），当前父节点为 <${report.parentTag ?? "null"} class="${report.parentClass}">`
    ).toBe(true);
  }
}

interface HitPointReport {
  name: "top" | "center" | "bottom";
  x: number;
  y: number;
  hitTag: string | null;
  hitClass: string;
  hitInHeader: boolean;
  hitInMobileBottom: boolean;
  hitBelongsToTarget: boolean;
}

interface MobileChromeOcclusionReport {
  label: string;
  rect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
  viewport: { width: number; height: number };
  headerRect: { top: number; bottom: number } | null;
  bottomRect: { top: number; bottom: number } | null;
  overlayCoversChrome: boolean;
  samples: HitPointReport[];
}

/**
 * 校验移动端交互目标不被顶部 `.header` 或底部 `.mobile-bottom` 遮挡：
 * - 普通页面元素（或未 attach="body" 的浮层内元素）：boundingBox 必须完整位于 `.header` 下方与 `.mobile-bottom` 上方；
 * - 正确挂载在 `document.body` 的全屏/模态浮层内元素：允许盖住顶/底栏区域，但上/中/下三点 `document.elementFromPoint` 均须命中目标自身或其子节点，不得落到 `.header` / `.mobile-bottom`。
 */
export async function assertInteractiveTargetsNotOccludedByMobileChrome(
  _page: Page,
  locators: Locator[]
) {
  expect(locators.length, "至少需要传入 1 个待校验的交互目标 Locator").toBeGreaterThan(0);

  for (const locator of locators) {
    await expect(locator).toBeVisible();
    await expect(async () => {
      const report = await locator.evaluate((element): MobileChromeOcclusionReport => {
        const target = element as HTMLElement;
        const r = target.getBoundingClientRect();
        const viewport = { width: window.innerWidth, height: window.innerHeight };

        const findVisibleChrome = (selector: string) => {
          const node = document.querySelector<HTMLElement>(selector);
          if (!node) return { node: null as HTMLElement | null, rect: null as { top: number; bottom: number } | null };
          const style = getComputedStyle(node);
          if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
            return { node: null as HTMLElement | null, rect: null as { top: number; bottom: number } | null };
          }
          const cr = node.getBoundingClientRect();
          if (cr.width <= 0 || cr.height <= 0) {
            return { node: null as HTMLElement | null, rect: null as { top: number; bottom: number } | null };
          }
          return { node, rect: { top: cr.top, bottom: cr.bottom } };
        };

        const header = findVisibleChrome(".header");
        const mobileBottom = findVisibleChrome(".mobile-bottom");
        const overlayRoot = target.closest<HTMLElement>(".t-dialog__ctx, .t-drawer, .jg-fullscreen-page");
        const overlayCoversChrome = Boolean(
          overlayRoot &&
            overlayRoot.parentElement === document.body &&
            !overlayRoot.closest("#main-content, .content, .main-shell")
        );

        const cx = Math.min(Math.max(r.left + r.width / 2, 0), Math.max(0, viewport.width - 1));
        const insetY = Math.min(4, r.height / 4);
        const rawPoints: Array<{ name: "top" | "center" | "bottom"; x: number; y: number }> = [
          { name: "top", x: cx, y: r.top + insetY },
          { name: "center", x: cx, y: r.top + r.height / 2 },
          { name: "bottom", x: cx, y: r.bottom - insetY }
        ];

        const samples: HitPointReport[] = rawPoints.map((pt) => {
          const clampedY = Math.min(Math.max(pt.y, 0), Math.max(0, viewport.height - 1));
          const hit = document.elementFromPoint(pt.x, clampedY) as HTMLElement | null;
          const hitInHeader = Boolean(hit && header.node && (hit === header.node || header.node.contains(hit)));
          const hitInMobileBottom = Boolean(
            hit && mobileBottom.node && (hit === mobileBottom.node || mobileBottom.node.contains(hit))
          );
          const hitBelongsToTarget = Boolean(
            hit &&
              !hitInHeader &&
              !hitInMobileBottom &&
              (hit === target ||
                target.contains(hit) ||
                (hit.contains(target) && hit.matches("button, a, label, [role='button']")))
          );
          return {
            name: pt.name,
            x: Math.round(pt.x * 10) / 10,
            y: Math.round(clampedY * 10) / 10,
            hitTag: hit?.tagName.toLowerCase() ?? null,
            hitClass: typeof hit?.className === "string" ? hit.className : "",
            hitInHeader,
            hitInMobileBottom,
            hitBelongsToTarget
          };
        });

        const label =
          target.getAttribute("aria-label")?.trim() ||
          target.textContent?.trim().replace(/\s+/g, " ").slice(0, 40) ||
          target.tagName.toLowerCase();

        return {
          label,
          rect: {
            left: r.left,
            top: r.top,
            right: r.right,
            bottom: r.bottom,
            width: r.width,
            height: r.height
          },
          viewport,
          headerRect: header.rect,
          bottomRect: mobileBottom.rect,
          overlayCoversChrome,
          samples
        };
      });

      expect(report.rect.width, `目标「${report.label}」宽度必须大于 0`).toBeGreaterThan(0);
      expect(report.rect.height, `目标「${report.label}」高度必须大于 0`).toBeGreaterThan(0);
      expect(report.rect.left, `目标「${report.label}」左侧超出视口`).toBeGreaterThanOrEqual(-1);
      expect(report.rect.top, `目标「${report.label}」顶部超出视口`).toBeGreaterThanOrEqual(-1);
      expect(report.rect.right, `目标「${report.label}」右侧超出视口`).toBeLessThanOrEqual(report.viewport.width + 1);
      expect(report.rect.bottom, `目标「${report.label}」底部超出视口`).toBeLessThanOrEqual(report.viewport.height + 1);

      for (const sample of report.samples) {
        expect(
          sample.hitInHeader,
          `目标「${report.label}」的 ${sample.name} 点 (${sample.x}, ${sample.y}) 被顶部 .header 遮挡`
        ).toBe(false);
        expect(
          sample.hitInMobileBottom,
          `目标「${report.label}」的 ${sample.name} 点 (${sample.x}, ${sample.y}) 被底部 .mobile-bottom 遮挡`
        ).toBe(false);
        expect(
          sample.hitBelongsToTarget,
          `目标「${report.label}」的 ${sample.name} 点 (${sample.x}, ${sample.y}) 未命中目标本身，实际命中 <${sample.hitTag ?? "null"} class="${sample.hitClass}">`
        ).toBe(true);
      }

      if (!report.overlayCoversChrome) {
        if (report.headerRect) {
          expect(
            report.rect.top,
            `目标「${report.label}」顶部 (${report.rect.top}px) 被顶部 .header (bottom=${report.headerRect.bottom}px) 压盖`
          ).toBeGreaterThanOrEqual(report.headerRect.bottom - 1);
        }
        if (report.bottomRect) {
          expect(
            report.rect.bottom,
            `目标「${report.label}」底部 (${report.rect.bottom}px) 被底部 .mobile-bottom (top=${report.bottomRect.top}px) 压盖`
          ).toBeLessThanOrEqual(report.bottomRect.top + 1);
        }
      }
    }).toPass({ timeout: 5_000 });
  }
}
