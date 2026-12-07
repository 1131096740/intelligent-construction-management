import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { ROLE_KEYS, type RoleKey } from "@jiangkong/shared-domain";
import fc from "fast-check";
import { resolveApprovalReviewIdentity } from "./approval-review-identity";
import {
  assertOrdinaryApplicantCannotReview,
  confirmApprovalSelfReview
} from "./approval-self-review";
import {
  activeApprovalNodeIndexes,
  isApprovalDutyComplete,
  isParallelApprovalRound
} from "./parallel-approval-protocol";
import {
  EXECUTION_ALLOCATION_AXES,
  assertFundExecutionConfirmationSeparation,
  planReverseExecutionAxisEffects,
  type ExecutionAllocationAxisEffect
} from "../fund-execution/fund-execution.domain";

const SEED = 20261208;
const NUM_RUNS = 120;

const BUSINESS_ROLES = ROLE_KEYS.filter((r) => r !== "super_admin");

describe("F8 & F10 PBT: approval identity, self-review, parallel protocol & fund-execution invariants", () => {
  it("resolveApprovalReviewIdentity always returns null for super_admin regardless of node roles, assignments, or delegations", () => {
    fc.assert(
      fc.property(
        fc.subarray([...BUSINESS_ROLES], { minLength: 1, maxLength: 4 }),
        fc.boolean(),
        (nodeRoles, viaGlobalScope) => {
          const targetRole = nodeRoles[0];
          const res = resolveApprovalReviewIdentity({
            node: {
              name: "测试节点",
              mode: "any",
              roleKeys: nodeRoles,
              approvedRoleKeys: [],
              assignments: [
                {
                  kind: "delegate",
                  fromUserId: "delegator-1",
                  fromRoleKey: targetRole,
                  toUserId: "admin-user"
                }
              ]
            },
            actorUserId: "admin-user",
            actorRoleKeys: viaGlobalScope ? [targetRole] : ["super_admin", targetRole],
            actorRoleScopes: viaGlobalScope
              ? { globalRoleKeys: ["super_admin"], projectRoleKeys: [targetRole] }
              : undefined,
            activeDelegators: [{ userId: "delegator-1", roleKeys: [targetRole] }]
          });
          expect(res).toBeNull();
        }
      ),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("assertOrdinaryApplicantCannotReview always blocks super_admin and proxy/assignment self-review, and confirmApprovalSelfReview requires reason + password", async () => {
    fc.assert(
      fc.property(
        fc.constantFrom<RoleKey>(...BUSINESS_ROLES),
        fc.boolean(),
        (role, viaAssignment) => {
          // super_admin self-review is always forbidden
          expect(() =>
            assertOrdinaryApplicantCannotReview({
              applicantUserId: "u-1",
              actorUserId: "u-1",
              actorRoleKeys: ["super_admin"],
              approvedRoleKey: "super_admin",
              representedUserId: "u-1",
              viaAssignment: false
            })
          ).toThrow(ForbiddenException);

          // Proxy (representedUserId !== actor) or assignment (viaAssignment === true) self-review always fails closed for EVERY role
          expect(() =>
            assertOrdinaryApplicantCannotReview({
              applicantUserId: "u-1",
              actorUserId: "u-1",
              actorRoleKeys: [role],
              approvedRoleKey: role,
              representedUserId: viaAssignment ? "u-1" : "other-principal",
              viaAssignment
            })
          ).toThrow(ForbiddenException);
        }
      ),
      { seed: SEED, numRuns: NUM_RUNS }
    );

    // Direct self-review without reason or password always rejects with BadRequestException
    await expect(
      confirmApprovalSelfReview({
        applicantUserId: "u-1",
        actorUserId: "u-1",
        actorRoleKeys: ["chairman"],
        approvedRoleKey: "chairman",
        representedUserId: "u-1",
        viaAssignment: false,
        selfReviewReason: "   ",
        confirmationPassword: "secret",
        confirmPassword: async () => undefined
      })
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      confirmApprovalSelfReview({
        applicantUserId: "u-1",
        actorUserId: "u-1",
        actorRoleKeys: ["chairman"],
        approvedRoleKey: "chairman",
        representedUserId: "u-1",
        viaAssignment: false,
        selfReviewReason: "紧急审批说明",
        confirmationPassword: "   ",
        confirmPassword: async () => undefined
      })
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("activeApprovalNodeIndexes matches exact set of incomplete parallel duties", () => {
    const nodeArb = fc.record({
      mode: fc.constantFrom<"any" | "all">("any", "all"),
      roleKeys: fc.subarray([...BUSINESS_ROLES], { minLength: 1, maxLength: 3 }),
      approvedMask: fc.array(fc.boolean(), { minLength: 3, maxLength: 3 })
    });

    fc.assert(
      fc.property(fc.array(nodeArb, { minLength: 1, maxLength: 6 }), (specs) => {
        const nodes = specs.map((s) => ({
          protocolVersion: 1,
          executionMode: "parallel",
          mode: s.mode,
          roleKeys: s.roleKeys,
          approvedRoleKeys: s.roleKeys.filter((_, idx) => s.approvedMask[idx])
        }));
        expect(isParallelApprovalRound(nodes)).toBe(true);
        const active = activeApprovalNodeIndexes(nodes, 0);
        const expected = nodes
          .map((n, i) => (isApprovalDutyComplete(n) ? -1 : i))
          .filter((i) => i >= 0);
        expect(active).toEqual(expected);
      }),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("assertFundExecutionConfirmationSeparation matches exact undirected connected-component reachability over random delegation graphs", () => {
    const userIds = ["u0", "u1", "u2", "u3", "u4", "u5", "u6", "u7"] as const;
    const edgeArb = fc.record({
      fromUserId: fc.constantFrom(...userIds),
      toUserId: fc.constantFrom(...userIds)
    });

    fc.assert(
      fc.property(
        fc.constantFrom(...userIds),
        fc.constantFrom(...userIds),
        fc.constantFrom(...userIds),
        fc.constantFrom(...userIds),
        fc.array(edgeArb, { minLength: 0, maxLength: 10 }),
        (confirmer, handler, executor, approver, delegations) => {
          // Independent BFS reference oracle over undirected graph
          const adj = new Map<string, Set<string>>();
          for (const u of userIds) adj.set(u, new Set());
          for (const e of delegations) {
            adj.get(e.fromUserId)!.add(e.toUserId);
            adj.get(e.toUserId)!.add(e.fromUserId);
          }
          const visited = new Set<string>([confirmer]);
          const queue: string[] = [confirmer];
          while (queue.length) {
            const cur = queue.shift()!;
            for (const nxt of adj.get(cur)!) {
              if (!visited.has(nxt)) {
                visited.add(nxt);
                queue.push(nxt);
              }
            }
          }
          const prohibited = [handler, executor, approver];
          const shouldThrow = prohibited.some((p) => visited.has(p));

          const run = () =>
            assertFundExecutionConfirmationSeparation({
              confirmerUserId: confirmer,
              handledByUserId: handler,
              paymentExecutedByUserId: executor,
              finalApprovalActorUserId: approver,
              finalApprovalRepresentedUserId: null,
              caseParticipantUserIds: [],
              approvalParticipantUserIds: [],
              delegations
            });

          if (shouldThrow) {
            expect(run).toThrow();
          } else {
            expect(run).not.toThrow();
          }
        }
      ),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });

  it("planReverseExecutionAxisEffects is additive across sequential partial reversals on all 4 axes", () => {
    fc.assert(
      fc.property(
        fc.array(fc.bigInt({ min: 1n, max: 500_000n }), { minLength: 1, maxLength: 5 }),
        fc.integer({ min: 1, max: 99 }),
        fc.integer({ min: 1, max: 99 }),
        (consequenceAmounts, r1Pct, r2Pct) => {
          const total = consequenceAmounts.reduce((a, b) => a + b, 0n);
          const r1 = (total * BigInt(r1Pct)) / 100n;
          const remaining = total - r1;
          const r2 = (remaining * BigInt(r2Pct)) / 100n;
          fc.pre(r1 > 0n && r2 > 0n && r1 + r2 <= total);

          const originalEffects: ExecutionAllocationAxisEffect[] = EXECUTION_ALLOCATION_AXES.map(
            (axis, axisIdx) => ({
              id: `ax-${axis}`,
              axis,
              status: axisIdx === 3 ? "not_applicable" : "applied",
              amountCents: axisIdx === 3 ? 0n : total,
              consequences:
                axisIdx === 3
                  ? []
                  : consequenceAmounts.map((amt, i) => ({
                      id: `c-${axis}-${i}`,
                      sequence: i + 1,
                      consequenceType: "test_slice",
                      consequenceIdentity: `id-${axis}-${i}`,
                      sliceIdentity: null,
                      amountCents: amt,
                      consequenceFingerprint: "f".repeat(64)
                    }))
            })
          );

          const combined = planReverseExecutionAxisEffects(originalEffects, r1 + r2, 0n);
          const step1 = planReverseExecutionAxisEffects(originalEffects, r1, 0n);
          const step2 = planReverseExecutionAxisEffects(originalEffects, r2, r1);

          for (let a = 0; a < EXECUTION_ALLOCATION_AXES.length; a++) {
            const cAxis = combined[a];
            const s1Axis = step1[a];
            const s2Axis = step2[a];
            if (cAxis.status === "not_applicable") {
              expect(cAxis.amountCents).toBe(0n);
              expect(s1Axis.amountCents).toBe(0n);
              expect(s2Axis.amountCents).toBe(0n);
              continue;
            }
            expect(cAxis.amountCents).toBe(r1 + r2);
            expect(s1Axis.amountCents + s2Axis.amountCents).toBe(cAxis.amountCents);
            const sumConsequences = (plan: typeof cAxis) => {
              const byId = new Map<string, bigint>();
              for (const item of plan.consequences) {
                byId.set(item.originalConsequenceId, (byId.get(item.originalConsequenceId) ?? 0n) + item.amountCents);
              }
              return byId;
            };
            const combMap = sumConsequences(cAxis);
            const s1Map = sumConsequences(s1Axis);
            const s2Map = sumConsequences(s2Axis);
            for (const [id, amt] of combMap) {
              expect((s1Map.get(id) ?? 0n) + (s2Map.get(id) ?? 0n)).toBe(amt);
            }
          }
        }
      ),
      { seed: SEED, numRuns: NUM_RUNS }
    );
  });
});
