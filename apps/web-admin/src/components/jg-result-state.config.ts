export type JgResultState = "loading" | "error" | "permission" | "empty" | "ready";

export interface JgResultStateAction {
  label: string;
  to: string;
  primary?: boolean;
}

export function normalizeJgResultStateActions(
  actions: readonly unknown[]
): JgResultStateAction[] {
  return actions.flatMap((action) => {
    if (typeof action !== "object" || action === null || Array.isArray(action)) {
      return [];
    }

    const record = action as Record<string, unknown>;
    const label = typeof record.label === "string" ? record.label.trim() : "";
    const to = typeof record.to === "string" ? record.to.trim() : "";

    if (!label || !to) {
      return [];
    }

    return [{ label, to, ...(record.primary === true ? { primary: true } : {}) }];
  });
}

export function resolveJgResultState(input: {
  loading: boolean;
  error?: string | null;
  permissionReason?: string | null;
  hasResults: boolean;
}): JgResultState {
  if (input.hasResults) return "ready";
  if (input.permissionReason?.trim()) return "permission";
  if (input.error?.trim()) return "error";
  if (input.loading) return "loading";
  return "empty";
}
