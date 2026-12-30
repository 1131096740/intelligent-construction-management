import { finalApprovalEvidence, settlementApprovalActionSetHash } from "./approval-evidence";

const nodes = [
  { name: "物资部主管", mode: "any", roleKeys: ["material_director"] },
  { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
  { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
];
const approve = (id: string, role: string) => ({
  id, action: "approve", actorUserId: "same-person", approvedRoleKey: role,
  signatureFileIdSnapshot: `file-${id}`, signatureSha256Snapshot: "a".repeat(64),
  signatureVersionIdSnapshot: `version-${id}`, metadata: { approverName: "审批时姓名" }
});

describe("formal approval evidence", () => {
  it("requires the represented identity for delegation and binds signature versions in the final hash", () => {
    const direct = { ...approve("1", "material_director"), createdAt: new Date("2026-10-20T01:00:00Z") };
    const delegate = { ...direct, representedUserId: "principal" };
    expect(() => finalApprovalEvidence("approved", nodes.slice(0, 1), [delegate])).toThrow("被代表审批人");
    const valid = { ...delegate, metadata: { approverName: "实际签署人", representedName: "被代表人" } };
    expect(finalApprovalEvidence("approved", nodes.slice(0, 1), [valid])).toEqual([valid]);
    expect(settlementApprovalActionSetHash([direct])).not.toBe(settlementApprovalActionSetHash([
      { ...direct, signatureVersionIdSnapshot: "different-version" }
    ]));
  });
  it.each(["void", "abandon", "withdraw", "terminate"])("does not retain approvals after %s", action => {
    const logs = [approve("1", "material_director"), approve("2", "project_manager"), approve("3", "chairman"), { id: "end", action }];
    expect(() => finalApprovalEvidence("approved", nodes, logs)).toThrow("不完整");
  });
  it("retains separate actions for the same person and only the actual OR signer", () => {
    const logs = [approve("1", "material_director"), approve("2", "project_manager"), approve("3", "general_manager")];
    expect(finalApprovalEvidence("approved", nodes, logs)).toEqual(logs);
  });
  it("removes superseded approvals after returning to the preceding node", () => {
    const logs = [approve("old", "material_director"), { id: "return", action: "reject_previous" },
      approve("1", "material_director"), approve("2", "project_manager"), approve("3", "chairman")];
    expect(finalApprovalEvidence("approved", nodes, logs).map(log => log.id)).toEqual(["1", "2", "3"]);
  });
  it("uses only the new round after payer reapproval", () => {
    const old = [approve("old1", "material_director"), approve("old2", "project_manager"), approve("old3", "chairman")];
    const current = [approve("1", "material_director"), approve("2", "project_manager"), approve("3", "general_manager")];
    expect(finalApprovalEvidence("approved", nodes, [...old, { id: "reset", action: "payer_changed_reapproval" }, ...current])).toEqual(current);
  });
  it("uses only post-change signatures in a migrated parallel payment round", () => {
    const old = [approve("old-last", "general_manager"), approve("old-first", "material_director")];
    const first = approve("new-first", "material_director");
    const middle = approve("new-middle", "project_manager");
    const last = approve("new-last", "chairman");
    const parallel = nodes.map((node, index) => ({
      ...node,
      protocolVersion: 1,
      executionMode: "parallel",
      legacySerialCutover: true,
      approvedRoleKeys: [[first, middle, last][index].approvedRoleKey]
    }));
    const actions = [...old, { id: "reset", action: "payer_changed_reapproval" }, last, first, middle];
    expect(finalApprovalEvidence("approved", parallel, actions)).toEqual([first, middle, last]);
    expect(() => finalApprovalEvidence("approved", parallel, actions.slice(0, -1))).toThrow();
    expect(actions.slice(0, 2)).toEqual(old);
  });
  it.each(["in_progress", "rejected", "withdrawn", "terminated"])("rejects %s", status => {
    expect(() => finalApprovalEvidence(status, nodes, [])).toThrow("最终审批通过");
  });
  it("accepts registered_payment_execution_notification_v1 outbox events on approved parallel rounds only", () => {
    const first = approve("pfp-1", "material_director");
    const middle = approve("pfp-2", "project_manager");
    const last = approve("pfp-3", "general_manager");
    const parallel = nodes.map((node, index) => ({
      ...node,
      protocolVersion: 1,
      executionMode: "parallel",
      approvedRoleKeys: [[first, middle, last][index].approvedRoleKey]
    }));
    const anchor = {
      id: "anchor-1",
      action: "system_notification",
      actorUserId: "same-person",
      metadata: {
        kind: "registered_payment_execution_notification_v1",
        event: "approved_anchor",
        paymentId: "pay-1",
        roundId: "inst-1"
      }
    };
    const queued = {
      id: "queued-1",
      action: "system_notification",
      actorUserId: "same-person",
      metadata: {
        kind: "registered_payment_execution_notification_v1",
        event: "queued",
        paymentId: "pay-1",
        roundId: "inst-1",
        duty: "payment_execution",
        recipientId: "cashier-1"
      }
    };
    expect(finalApprovalEvidence("approved", parallel, [first, middle, last, anchor, queued])).toEqual([first, middle, last]);
    expect(() => finalApprovalEvidence("approval_pending", parallel, [first, middle, last, anchor])).toThrow("无法识别");
    expect(() =>
      finalApprovalEvidence("approved", parallel, [
        first,
        middle,
        last,
        { ...anchor, signatureSha256Snapshot: "a".repeat(64) }
      ])
    ).toThrow("无法识别");
  });
  it("rejects missing signatures, missing names, incomplete and extra approvals", () => {
    const logs = [approve("1", "material_director"), approve("2", "project_manager"), approve("3", "chairman")];
    expect(() => finalApprovalEvidence("approved", nodes, logs.slice(0, 2))).toThrow();
    expect(() => finalApprovalEvidence("approved", nodes, [...logs, approve("4", "general_manager")])).toThrow();
    expect(() => finalApprovalEvidence("approved", nodes, [{ ...logs[0], signatureVersionIdSnapshot: null }, ...logs.slice(1)])).toThrow();
    expect(() => finalApprovalEvidence("approved", nodes, [{ ...logs[0], metadata: {} }, ...logs.slice(1)])).toThrow();
  });

  it("verifies approved serial rounds with dynamically skipped engineering_director and return_to_previous recovery", () => {
    const serialNodesWithSkip = [
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "项目技术总工", mode: "any", roleKeys: ["engineering_director"], skipped: true },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ];
    const pm = approve("pm-1", "project_manager");
    const skip = { id: "skip-1", action: "node_skipped", actorUserId: "u-pm", approvedRoleKey: null, metadata: { nodeIndex: 1 } };
    const chair = approve("ch-1", "chairman");

    expect(finalApprovalEvidence("approved", serialNodesWithSkip, [pm, skip, chair])).toEqual([pm, chair]);

    // After return_to_previous rewinds across skipped node 1 and clears skipped flag, node 1 is later signed normally
    const recoveredNodes = [
      { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
      { name: "项目技术总工", mode: "any", roleKeys: ["engineering_director"] },
      { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"] }
    ];
    const ret = { id: "ret-1", action: "return_to_previous", actorUserId: "u-ch", metadata: { nodeIndex: 2, targetNodeIndex: 0 } };
    const pm2 = approve("pm-2", "project_manager");
    const eng2 = approve("eng-2", "engineering_director");
    const chair2 = approve("ch-2", "chairman");
    expect(
      finalApprovalEvidence("approved", recoveredNodes, [pm, skip, ret, pm2, eng2, chair2])
    ).toEqual([pm2, eng2, chair2]);

    // Security fail-closed checks: skipped flag mismatch, skipping final node, or signed node_skipped must reject
    expect(() => finalApprovalEvidence("approved", recoveredNodes, [pm, skip, chair])).toThrow("冻结节点不一致");
    expect(() =>
      finalApprovalEvidence("approved", [
        { name: "项目经理", mode: "any", roleKeys: ["project_manager"] },
        { name: "董事长/总经理", mode: "any", roleKeys: ["chairman", "general_manager"], skipped: true }
      ], [pm, { id: "skip-final", action: "node_skipped", metadata: { nodeIndex: 1 } }])
    ).toThrow("冻结节点不一致");
    expect(() =>
      finalApprovalEvidence("approved", serialNodesWithSkip, [
        pm,
        { ...skip, signatureFileIdSnapshot: "file-bad" },
        chair
      ])
    ).toThrow("冻结节点不一致");
  });
});
