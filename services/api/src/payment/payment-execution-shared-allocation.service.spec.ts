import { ConflictException } from "@nestjs/common";

import { fundExecutionSelectionRefFingerprint } from "./fund-execution-selection-ref.service";
import {
  PaymentExecutionSharedAllocationService,
  type ClaimedPaymentExecutionInput
} from "./payment-execution-shared-allocation.service";

describe("PaymentExecutionSharedAllocationService", () => {
  const service = new PaymentExecutionSharedAllocationService();
  const observationSelectionRef = "payment-observation-selection-ref";
  const input: ClaimedPaymentExecutionInput = {
    actorUserId: "finance-staff-1",
    auditRequestId: "a1111111-1111-4111-8111-111111111111",
    observationSelectionRef,
    paymentExecutionId: "payment-execution-1",
    paymentRequestId: "payment-request-1",
    projectId: "project-1",
    amountCents: 30_000n,
    occurredAt: new Date("2026-08-30T02:03:04.000Z"),
    wagePayableBindings: [
      { payableRef: "00000000-0000-4000-8000-000000000223", amountCents: 30_000n }
    ]
  };

  function makeTx(overrides?: {
    claim?: Record<string, unknown> | null;
    lines?: Array<{ id: string; amountCents: bigint }>;
    effects?: Array<{ id: string }>;
  }) {
    return {
      bankTransactionClaim: {
        findUnique: jest.fn().mockResolvedValue(
          overrides && "claim" in overrides
            ? overrides.claim
            : {
                targetType: "payment_execution",
                selectionRefFingerprint: fundExecutionSelectionRefFingerprint(
                  observationSelectionRef
                )
              }
        )
      },
      executionAllocationLine: {
        findMany: jest.fn().mockResolvedValue(
          overrides?.lines ?? [{ id: "line-1", amountCents: 30_000n }]
        )
      },
      executionAllocationAxisEffect: {
        findMany: jest.fn().mockResolvedValue(
          overrides?.effects ?? [{ id: "e1" }, { id: "e2" }, { id: "e3" }, { id: "e4" }]
        )
      }
    };
  }

  it("verifies historical bank-claimed payment execution replay integrity", async () => {
    await expect(service.assertReplayInTransaction(makeTx() as never, input)).resolves.toEqual({
      allocationLineCount: 1
    });
  });

  it("rejects missing claim, selectionRef drift, line sum drift, and incomplete 4-axis effects", async () => {
    await expect(
      service.assertReplayInTransaction(makeTx({ claim: null }) as never, input)
    ).rejects.toThrow(ConflictException);

    await expect(
      service.assertReplayInTransaction(makeTx() as never, {
        ...input,
        observationSelectionRef: "different-selection-ref"
      })
    ).rejects.toThrow("付款执行共享银行认领与原始候选引用不一致");

    await expect(
      service.assertReplayInTransaction(
        makeTx({ lines: [{ id: "line-1", amountCents: 29_999n }] }) as never,
        input
      )
    ).rejects.toThrow("付款执行共享分配重放证据不完整");

    await expect(
      service.assertReplayInTransaction(
        makeTx({ effects: [{ id: "e1" }, { id: "e2" }, { id: "e3" }] }) as never,
        input
      )
    ).rejects.toThrow("付款执行共享四轴重放证据不完整");
  });
});
