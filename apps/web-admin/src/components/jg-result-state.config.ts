export type JgResultState = "loading" | "error" | "permission" | "empty" | "ready";

export interface JgResultStateAction {
  label: string;
  to?: string;
  onClick?: () => void;
  primary?: boolean;
}

export function normalizeJgResultStateActions(
  actions: readonly unknown[]
): JgResultStateAction[] {
  return actions.flatMap<JgResultStateAction>((action) => {
    if (typeof action !== "object" || action === null || Array.isArray(action)) {
      return [];
    }

    const record = action as Record<string, unknown>;
    const label = typeof record.label === "string" ? record.label.trim() : "";
    if (!label) {
      return [];
    }

    const primaryProp = record.primary === true ? { primary: true } : {};
    if (typeof record.onClick === "function") {
      return [{ label, onClick: record.onClick as () => void, ...primaryProp }];
    }

    const to = typeof record.to === "string" ? record.to.trim() : "";
    if (!to) {
      return [];
    }

    return [{ label, to, ...primaryProp }];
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
