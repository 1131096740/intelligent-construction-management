import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const detailSource = readFileSync(
  new URL("./ExpenseClaimDetailPage.vue", import.meta.url),
  "utf8"
);

describe("ExpenseClaimDetailPage post-return navigation UX", () => {
  it("shows a success toast and navigates back to approval center or workbench after returning a claim to draft", () => {
    expect(detailSource).toContain('MessagePlugin.success("已退回给报销人修改")');
    expect(detailSource).toContain('if (form.decision === "reject" && (target.parallel || reviewResult?.status === "draft"))');
    expect(detailSource).toContain("await router.replace(postReturnPath);");
    expect(detailSource).toContain('const approvalCenterPath = "/审批中心";');
  });
});
