export function resolveInlineApprovalReturnDecision<T extends "reject" | "return_to_applicant">(
  fallback: T,
  returnTarget?: "applicant" | "previous"
): T | "return_to_previous" {
  return returnTarget === "previous" ? "return_to_previous" : fallback;
}
