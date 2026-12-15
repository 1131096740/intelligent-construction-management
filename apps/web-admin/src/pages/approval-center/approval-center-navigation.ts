import {
  openRouteInNewTab,
  type MinimalNewTabRouter,
  type OpenRouteInNewTabOptions
} from "../../lib/new-tab-navigation";
import { resolveApprovalWorkItemTargetPath } from "./approval-center-view";

interface ApprovalWorkItemTarget {
  targetPath: string;
  businessType?: string;
  businessId?: string;
}

export function navigateToApprovalWorkItem(
  router: MinimalNewTabRouter,
  item: ApprovalWorkItemTarget,
  options?: OpenRouteInNewTabOptions
) {
  const resolved = resolveApprovalWorkItemTargetPath(item);
  if (!resolved) return;
  return openRouteInNewTab(router, resolved, options);
}
