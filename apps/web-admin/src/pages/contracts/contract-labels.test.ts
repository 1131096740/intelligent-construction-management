import { describe, expect, it } from "vitest";
import {
  contractTypeLabel,
  contractVersionStatusLabel,
  templateStatusLabel
} from "./contract-labels";

describe("contract labels", () => {
  it("maps backend keys to user-facing Chinese labels without leaking unknown English enums", () => {
    expect(contractTypeLabel("other")).toBe("其他合同");
    expect(contractTypeLabel("generic_contract")).toBe("其他合同");
    expect(contractTypeLabel("general_settlement")).toBe("其他合同");
    expect(contractTypeLabel("general_direct_payment")).toBe("直接付款合同");
    expect(contractTypeLabel("generic_contract", "direct_payment")).toBe("直接付款合同");
    expect(contractTypeLabel("other", "direct_payment")).toBe("直接付款合同");
    expect(contractTypeLabel("other", "settlement_required")).toBe("其他合同");
    expect(contractTypeLabel("material_purchase")).toBe("材料采购合同");
    expect(contractTypeLabel("custom_type")).toBe("其他合同");
    expect(contractVersionStatusLabel("in_approval")).toBe("审批中");
    expect(contractVersionStatusLabel("abandoned")).toBe("已放弃");
    expect(contractVersionStatusLabel("sealed_pending_archive")).toBe("待上传双签件");
    expect(contractVersionStatusLabel("approved_pending_archive")).toBe("待上传双签件");
    expect(contractVersionStatusLabel("approval_rejected")).toBe("已驳回");
    expect(contractVersionStatusLabel("rejected")).toBe("已驳回");
    expect(contractVersionStatusLabel("returned")).toBe("已退回待修改");
    expect(contractVersionStatusLabel("pending_confirm")).toBe("待确认");
    expect(contractVersionStatusLabel("pending_review")).toBe("待复核");
    expect(contractVersionStatusLabel("confirmed")).toBe("已生效");
    expect(contractVersionStatusLabel("internal_status")).toBe("未知状态");
    expect(templateStatusLabel("succeeded")).toBe("已完成");
    expect(templateStatusLabel("custom_unknown")).toBe("未知状态");
  });
});
