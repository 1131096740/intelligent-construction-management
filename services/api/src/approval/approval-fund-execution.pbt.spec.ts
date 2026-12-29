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

const SEED = 20261208;
const NUM_RUNS = 120;

const BUSINESS_ROLES = ROLE_KEYS.filter((r) => r !== "super_admin");

describe("F8 PBT: approval identity, self-review, and parallel protocol invariants", () => {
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
});
