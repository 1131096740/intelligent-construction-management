import {
  WORK_ITEM_ACTION_GROUPS,
  groupWorkItems,
  workItemActionGroup,
  type WorkItemActionGroupInput
} from "./work-item-action-group";

function item(overrides: Partial<WorkItemActionGroupInput>): WorkItemActionGroupInput {
  return {
    id: "item-1",
    type: "approval",
    title: "审批待办",
    currentNode: "当前节点",
    nextAction: "去办理",
    ...overrides
  };
}

describe("work item action group projection", () => {
  it("把现有待办生产者映射到动作分组，不落进「其他」", () => {
    const cases: Array<[string, WorkItemActionGroupInput, string]> = [
      ["审批实例", item({ id: "approval:1", type: "approval", businessType: "contract_version" }), "approval"],
      ["付款实付", item({ id: "payment-execution:1", type: "payment_execution", businessType: "payment_request" }), "payment"],
      ["零星采购", item({ id: "spot-procurement-purchase:1", type: "procurement", businessType: "spot_procurement" }), "procurement"],
      ["综合采购任务", item({ id: "general-procurement:1", type: "procurement", businessType: "general_procurement" }), "procurement"],
      ["履约复核", item({ id: "contract_economic_review:1", type: "approval", businessType: "contract_economic_review" }), "review"],
      ["银行核验", item({ id: "contract_bank_verification:1", type: "approval", businessType: "contract_bank_verification" }), "review"],
      ["用章同意", item({ type: "archive", currentNode: "待同意用章" }), "approval"],
      ["合同归档确认", item({ type: "archive", currentNode: "确认合同归档" }), "review"],
      ["盖章件上传", item({ type: "archive", currentNode: "上传盖章合同" }), "supplement"],
      ["接管复核", item({ type: "contract_takeover", title: "复核历史合同接管" }), "review"],
      ["接管补录", item({ type: "contract_takeover", title: "补录历史合同" }), "supplement"],
      ["已归还本金补录待复核", item({ type: "approval", businessType: "principal_repayment_backfill", currentNode: "财务主管复核" }), "review"],
      ["已归还本金补录已退回", item({ type: "draft", businessType: "principal_repayment_backfill", title: "甲公司已归还本金补录已退回待修改" }), "supplement"],
      ["公司银行扣费待复核", item({ type: "approval", businessType: "bank_fee_registration", currentNode: "财务主管复核" }), "review"],
      ["公司银行扣费已退回", item({ type: "draft", businessType: "bank_fee_registration", title: "甲公司账户管理月费已退回待修改" }), "supplement"],
      ["对外出借审批", item({ type: "approval", businessType: "outbound_loan", currentNode: "财务主管审批" }), "approval"],
      ["对外出借待放款", item({ type: "payment_execution", businessType: "outbound_loan", currentNode: "对公户放款登记" }), "payment"],
      ["补录已出借待复核", item({ type: "approval", businessType: "outbound_loan_backfill", currentNode: "财务主管复核" }), "review"],
      ["补录已出借已退回", item({ type: "draft", businessType: "outbound_loan_backfill", title: "甲公司补录已出借已退回待修改" }), "supplement"],
      ["收回出借本金待复核", item({ type: "approval", businessType: "outbound_loan_repayment", currentNode: "财务主管复核" }), "review"],
      ["收回出借本金已退回", item({ type: "draft", businessType: "outbound_loan_repayment", title: "甲公司收回出借本金已退回待修改" }), "supplement"],
      ["坏账核销审批", item({ type: "approval", businessType: "outbound_loan_write_off", currentNode: "财务主管审批" }), "approval"],
      ["双向互抵待复核", item({ type: "approval", businessType: "loan_bilateral_offset", currentNode: "财务主管复核" }), "review"],
      ["双向互抵已退回", item({ type: "draft", businessType: "loan_bilateral_offset", title: "张三 · 双向显式互抵已退回待修改" }), "supplement"],
      ["未来新增审批类型", item({ type: "approval", businessType: "future_unknown_type" }), "approval"]
    ];
    for (const [label, input, expected] of cases) {
      expect([label, workItemActionGroup(input)]).toEqual([label, expected]);
    }
  });

  it("草稿与阻塞事项不属于首页动作分组", () => {
    expect(workItemActionGroup(item({ type: "draft" }))).toBe("other");
    expect(workItemActionGroup(item({ type: "blocker" }))).toBe("other");
  });

  it("分组计数取全量、摘要最多三条、顺序稳定且省略空分组", () => {
    const items = [
      item({ id: "approval:1" }),
      item({ id: "approval:2", title: "第二个审批" }),
      item({ id: "approval:3", title: "第三个审批" }),
      item({ id: "approval:4", title: "第四个审批" }),
      item({ id: "payment-execution:1", type: "payment_execution", businessType: "payment_request" })
    ];
    const groups = groupWorkItems(items);
    expect(groups.map((group) => group.key)).toEqual(["approval", "payment"]);
    expect(groups[0]).toMatchObject({
      key: "approval",
      title: "待审批",
      count: 4,
      targetPath: "/审批中心?view=pendingApproval"
    });
    expect(groups[0].items).toHaveLength(3);
    expect(groups[0].items.map((entry) => entry.id)).toEqual(["approval:1", "approval:2", "approval:3"]);
    expect(groups[1]).toMatchObject({ key: "payment", count: 1, title: "待付款" });
    expect(groups[1].targetPath).toBe("/付款工作台");
  });

  it("每个分组都有中文标题、描述与直达路径", () => {
    for (const group of WORK_ITEM_ACTION_GROUPS) {
      expect(group.title.length).toBeGreaterThan(0);
      expect(group.description.length).toBeGreaterThan(5);
      expect(group.targetPath.startsWith("/")).toBe(true);
    }
    expect(WORK_ITEM_ACTION_GROUPS.map((group) => group.key)).toEqual([
      "approval",
      "review",
      "procurement",
      "payment",
      "supplement"
    ]);
  });

  it("routes takeover-only review groups to historical takeover workspace instead of approval center (P2-8)", () => {
    const singleGroup = groupWorkItems([
      item({
        id: "takeover:tk-1",
        type: "contract_takeover",
        currentNode: "合同主管复核",
        nextAction: "复核历史合同",
        targetPath: "/历史合同接管?takeoverId=tk-1"
      })
    ]);
    expect(singleGroup).toEqual([
      expect.objectContaining({
        key: "review",
        title: "待复核",
        targetPath: "/历史合同接管?takeoverId=tk-1"
      })
    ]);

    const multiGroup = groupWorkItems([
      item({
        id: "takeover:tk-1",
        type: "contract_takeover",
        currentNode: "财务核对期初",
        nextAction: "核对期初金额",
        targetPath: "/历史合同接管?takeoverId=tk-1"
      }),
      item({
        id: "takeover:tk-2",
        type: "contract_takeover",
        currentNode: "合同主管复核",
        nextAction: "复核历史合同",
        targetPath: "/历史合同接管?takeoverId=tk-2"
      })
    ]);
    expect(multiGroup).toEqual([
      expect.objectContaining({
        key: "review",
        count: 2,
        targetPath: "/历史合同接管"
      })
    ]);
  });

  it("routes supplement group dynamically instead of hardcoding /历史合同接管", () => {
    const supplementDef = WORK_ITEM_ACTION_GROUPS.find((g) => g.key === "supplement");
    expect(supplementDef?.targetPath).toBe("/首页");

    // Single contract upload item routes directly to the contract detail page
    const singleContract = groupWorkItems([
      item({
        id: "contract-v2-archive:v-1",
        type: "archive",
        actionGroup: "supplement",
        businessType: "contract_version",
        currentNode: "上传双方签章原件",
        targetPath: "/合同管理/HT-01"
      })
    ]);
    expect(singleContract[0]?.targetPath).toBe("/合同管理/HT-01");

    // Multiple contract upload items route to /合同工作台
    const multiContract = groupWorkItems([
      item({
        id: "contract-v2-archive:v-1",
        type: "archive",
        actionGroup: "supplement",
        businessType: "contract_version",
        targetPath: "/合同管理/HT-01"
      }),
      item({
        id: "external-contract-archive-upload:e-1",
        type: "archive",
        actionGroup: "supplement",
        businessType: "external_contract_application",
        targetPath: "/合同工作台/表外对上/e-1"
      })
    ]);
    expect(multiContract[0]?.targetPath).toBe("/合同工作台");

    // Takeover-only multiple items route to /历史合同接管
    const multiTakeover = groupWorkItems([
      item({ id: "tk-1", type: "contract_takeover", title: "补录历史合同1", targetPath: "/历史合同接管?takeoverId=tk-1" }),
      item({ id: "tk-2", type: "contract_takeover", title: "补录历史合同2", targetPath: "/历史合同接管?takeoverId=tk-2" })
    ]);
    expect(multiTakeover[0]?.targetPath).toBe("/历史合同接管");

    // Mixed supplement items fall back to /首页
    const mixed = groupWorkItems([
      item({ id: "contract-v2-archive:v-1", type: "archive", actionGroup: "supplement", businessType: "contract_version", targetPath: "/合同管理/HT-01" }),
      item({ id: "tk-1", type: "contract_takeover", title: "补录历史合同1", targetPath: "/历史合同接管?takeoverId=tk-1" })
    ]);
    expect(mixed[0]?.targetPath).toBe("/首页");
  });
});
