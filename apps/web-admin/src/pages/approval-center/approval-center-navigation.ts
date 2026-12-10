import {
  openRouteInNewTab,
  type MinimalNewTabRouter,
  type OpenRouteInNewTabOptions
} from "../../lib/new-tab-navigation";

interface ApprovalWorkItemTarget {
  targetPath: string;
}

export function navigateToApprovalWorkItem(
  router: MinimalNewTabRouter,
  item: ApprovalWorkItemTarget,
  options?: OpenRouteInNewTabOptions
) {
  return openRouteInNewTab(router, item.targetPath, options);
}
