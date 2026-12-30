import { BadRequestException } from "@nestjs/common";
import { chinaDateOnly } from "@jiangkong/shared-domain";
import type { Prisma } from "@prisma/client";
import { readLegacyTransferDebt } from "./company-transfer-legacy";
import { resolveOriginalTransferDebtSides } from "./company-transfer.domain";

/** Resolve historical ownership only from an approved repayment and its persisted original debt. */
export async function repaymentOwnershipDate(
  tx: Prisma.TransactionClient,
  locator: { projectId: string; sourceBusinessId: string }
): Promise<Date | undefined> {
  const parts = locator.sourceBusinessId.split(":");
  if (parts[0] === "v2") {
    const [, execId, v2Kind, legId] = parts;
    const exec = await tx.registeredCompanyTransferExecution.findUnique({ where: { id: execId } });
    if (!exec) throw new BadRequestException("互转资金事实不存在，请刷新核对");
    const transfer = await tx.companyTransfer.findUniqueOrThrow({ where: { id: exec.transferId } });
    if (transfer.kind !== "repayment") return undefined;
    const isReversal = v2Kind === "out_reversal" || v2Kind === "in_reversal" || v2Kind === "relationship_reversal";
    if (isReversal && exec.status !== "reversed") throw new BadRequestException("冲销事实须对应已冲销的新版互转实付");
    const isRelationship = v2Kind === "relationship" || v2Kind === "relationship_reversal";
    if (isRelationship && !transfer.originalFundMovementRelationshipId) throw new BadRequestException("归还事实来源不正确");
    const incoming = v2Kind === "in" || v2Kind === "in_reversal";
    const debtorCompanyId = transfer.repaymentDebtorCompanyId ?? transfer.sourceCompanyId;
    const projectId = incoming ? transfer.destinationProjectId : transfer.sourceProjectId;
    if (transfer.status !== "approved" || (!isRelationship && projectId !== locator.projectId)) {
      throw new BadRequestException("归还事实与批准项目不一致");
    }
    let occurredAt: Date | undefined;
    if (transfer.originalTransferId) {
      const original = await tx.companyTransfer.findUniqueOrThrow({ where: { id: transfer.originalTransferId } });
      const sides = original.id !== transfer.id ? resolveOriginalTransferDebtSides(original) : null;
      if (
        !sides ||
        sides.creditorCompanyId !== transfer.destinationCompanyId ||
        sides.debtorCompanyId !== debtorCompanyId ||
        sides.creditorProjectId !== transfer.destinationProjectId ||
        sides.debtorProjectId !== transfer.sourceProjectId
      ) {
        throw new BadRequestException("归还主体与原借款不一致");
      }
      let v1First: Date | undefined;
      if (sides.isThirdPartyRepayment) {
        const v1Events = await tx.companyTransferEvent.findMany({
          where: { transferId: original.id, kind: { in: ["incoming", "returned"] } },
          orderBy: { occurredAt: "asc" },
          select: { id: true, kind: true, amountCents: true, occurredAt: true, returnedIncomingEventId: true }
        });
        const returnedByIncomingId = new Map<string, bigint>();
        for (const ev of v1Events) {
          if (ev.kind === "returned" && ev.returnedIncomingEventId) {
            returnedByIncomingId.set(
              ev.returnedIncomingEventId,
              (returnedByIncomingId.get(ev.returnedIncomingEventId) ?? 0n) + ev.amountCents
            );
          }
        }
        v1First = v1Events.find(
          (ev) =>
            ev.kind === "incoming" &&
            chinaDateOnly(ev.occurredAt) <= exec.paidOn &&
            ev.amountCents > (returnedByIncomingId.get(ev.id) ?? 0n)
        )?.occurredAt;
      } else {
        v1First = (await tx.companyTransferEvent.findFirst({ where: { transferId: original.id, kind: incoming ? "outgoing" : "incoming" }, orderBy: { occurredAt: "asc" } }))?.occurredAt;
      }
      const v2FirstPaidOn = (await tx.registeredCompanyTransferExecution.findFirst({ where: { transferId: original.id, status: "confirmed", paidOn: { lte: exec.paidOn } }, orderBy: { paidOn: "asc" } }))?.paidOn;
      const v2First = v2FirstPaidOn ? new Date(`${v2FirstPaidOn}T00:00:00.000Z`) : undefined;
      if (v1First && chinaDateOnly(v1First) <= exec.paidOn && v2First) {
        occurredAt = v1First <= v2First ? v1First : v2First;
      } else if (v1First && chinaDateOnly(v1First) <= exec.paidOn) {
        occurredAt = v1First;
      } else {
        occurredAt = v2First;
      }
    } else if (transfer.originalProxyId) {
      const original = await tx.contractProxyExecution.findUniqueOrThrow({ where: { id: transfer.originalProxyId } });
      const parties = original.frozenSource as unknown as { debtor: { id: string }; actualPayer: { id: string } };
      if (original.status !== "confirmed" || original.entryKind !== "payment" || original.projectId !== locator.projectId || parties.debtor.id !== debtorCompanyId || parties.actualPayer.id !== transfer.destinationCompanyId) {
        throw new BadRequestException("归还主体与原代付不一致");
      }
      occurredAt = original.occurredAt;
    } else {
      const debt = await readLegacyTransferDebt(tx, transfer);
      if (!debt || debt.sourceCompanyId !== debtorCompanyId || debt.destinationCompanyId !== transfer.destinationCompanyId || debt.sourceProjectId !== transfer.sourceProjectId || debt.destinationProjectId !== transfer.destinationProjectId) {
        throw new BadRequestException("归还主体与原往来不一致");
      }
      if (transfer.originalFundMovementRelationshipId) {
        const root = await tx.fundMovementRelationshipEntry.findUniqueOrThrow({ where: { id: transfer.originalFundMovementRelationshipId } });
        const leg = await tx.fundMovementLeg.findFirst({ where: { movementId: root.movementId, projectId: locator.projectId, ...(isRelationship ? { id: legId } : {}), operatingFactId: { not: null } }, orderBy: { id: "asc" } });
        occurredAt = leg?.operatingFactId ? (await tx.operatingFact.findUniqueOrThrow({ where: { id: leg.operatingFactId } })).occurredAt : undefined;
      } else if (transfer.originalOperationalPaymentId) {
        if (debt.sourceProjectId !== locator.projectId) throw new BadRequestException("原代付项目不一致");
        occurredAt = debt.occurredAt;
      } else if (transfer.originalInterEntityRelationshipId) {
        const root = await tx.interEntityRelationshipEntry.findUniqueOrThrow({ where: { id: transfer.originalInterEntityRelationshipId } });
        if (root.projectId !== locator.projectId) throw new BadRequestException("原代付项目不一致");
        if (root.paymentExecutionId) occurredAt = (await tx.paymentExecution.findUniqueOrThrow({ where: { id: root.paymentExecutionId } })).paidAt;
        else if (root.fundExecutionId) occurredAt = (await tx.fundExecution.findUniqueOrThrow({ where: { id: root.fundExecutionId } })).occurredAt;
      }
    }
    if (!occurredAt || chinaDateOnly(occurredAt) > exec.paidOn) {
      throw new BadRequestException("缺少原债有效归属依据，不能登记归还");
    }
    return occurredAt;
  }
  const [eventId, marker, legId] = parts;
  const event = await tx.companyTransferEvent.findUnique({ where: { id: eventId } });
  if (!event) throw new BadRequestException("互转资金事实不存在，请刷新核对");
  const transfer = await tx.companyTransfer.findUniqueOrThrow({ where: { id: event.transferId } });
  if (transfer.kind !== "repayment") return undefined;
  const refundDestination = marker === "refund_destination" && !!event.returnedIncomingEventId;
  if (marker && !refundDestination && (marker !== "relationship" || !transfer.originalFundMovementRelationshipId ||
    event.kind !== "incoming" && !event.returnedIncomingEventId)) throw new BadRequestException("归还事实来源不正确");
  const incoming = event.kind === "incoming" || refundDestination;
  const debtorCompanyId = transfer.repaymentDebtorCompanyId ?? transfer.sourceCompanyId;
  const projectId = incoming ? transfer.destinationProjectId : transfer.sourceProjectId;
  if (transfer.status !== "approved" || (marker !== "relationship" && projectId !== locator.projectId)) {
    throw new BadRequestException("归还事实与批准项目不一致");
  }
  let occurredAt: Date | undefined;
  if (transfer.originalTransferId) {
    const original = await tx.companyTransfer.findUniqueOrThrow({ where: { id: transfer.originalTransferId } });
    const sides = original.id !== transfer.id ? resolveOriginalTransferDebtSides(original) : null;
    if (
      !sides ||
      sides.creditorCompanyId !== transfer.destinationCompanyId ||
      sides.debtorCompanyId !== debtorCompanyId ||
      sides.creditorProjectId !== transfer.destinationProjectId ||
      sides.debtorProjectId !== transfer.sourceProjectId
    ) {
      throw new BadRequestException("归还主体与原借款不一致");
    }
    let v1First: Date | undefined;
    if (sides.isThirdPartyRepayment) {
      const v1Events = await tx.companyTransferEvent.findMany({
        where: { transferId: original.id, kind: { in: ["incoming", "returned"] } },
        orderBy: { occurredAt: "asc" },
        select: { id: true, kind: true, amountCents: true, occurredAt: true, returnedIncomingEventId: true }
      });
      const returnedByIncomingId = new Map<string, bigint>();
      for (const ev of v1Events) {
        if (ev.kind === "returned" && ev.returnedIncomingEventId) {
          returnedByIncomingId.set(
            ev.returnedIncomingEventId,
            (returnedByIncomingId.get(ev.returnedIncomingEventId) ?? 0n) + ev.amountCents
          );
        }
      }
      v1First = v1Events.find(
        (ev) =>
          ev.kind === "incoming" &&
          ev.occurredAt <= event.occurredAt &&
          ev.amountCents > (returnedByIncomingId.get(ev.id) ?? 0n)
      )?.occurredAt;
    } else {
      v1First = (await tx.companyTransferEvent.findFirst({ where: { transferId: original.id, kind: incoming ? "outgoing" : "incoming", occurredAt: { lte: event.occurredAt } }, orderBy: { occurredAt: "asc" } }))?.occurredAt;
    }
    const v2ExecDelegate = (tx as unknown as {
      registeredCompanyTransferExecution?: {
        findFirst?: (args: Record<string, unknown>) => Promise<{ paidOn: string } | null>;
      };
    }).registeredCompanyTransferExecution;
    const v2FirstPaidOn = v2ExecDelegate?.findFirst
      ? (
          await v2ExecDelegate.findFirst({
            where: {
              transferId: original.id,
              status: "confirmed",
              paidOn: { lte: event.occurredAt.toISOString().slice(0, 10) }
            },
            orderBy: { paidOn: "asc" }
          })
        )?.paidOn
      : undefined;
    const v2First = v2FirstPaidOn ? new Date(`${v2FirstPaidOn}T00:00:00.000Z`) : undefined;
    const validV2First = v2First && v2First <= event.occurredAt ? v2First : undefined;
    if (v1First && validV2First) {
      occurredAt = v1First <= validV2First ? v1First : validV2First;
    } else {
      occurredAt = v1First ?? validV2First;
    }
  } else if (transfer.originalProxyId) {
    const original = await tx.contractProxyExecution.findUniqueOrThrow({ where: { id: transfer.originalProxyId } });
    const parties = original.frozenSource as unknown as { debtor: { id: string }; actualPayer: { id: string } };
    if (original.status !== "confirmed" || original.entryKind !== "payment" || original.projectId !== locator.projectId || parties.debtor.id !== debtorCompanyId || parties.actualPayer.id !== transfer.destinationCompanyId) throw new BadRequestException("归还主体与原代付不一致");
    occurredAt = original.occurredAt;
  } else {
    const debt = await readLegacyTransferDebt(tx, transfer);
    if (!debt || debt.sourceCompanyId !== debtorCompanyId || debt.destinationCompanyId !== transfer.destinationCompanyId || debt.sourceProjectId !== transfer.sourceProjectId || debt.destinationProjectId !== transfer.destinationProjectId) throw new BadRequestException("归还主体与原往来不一致");
    if (transfer.originalFundMovementRelationshipId) {
      const root = await tx.fundMovementRelationshipEntry.findUniqueOrThrow({ where: { id: transfer.originalFundMovementRelationshipId } });
      const leg = await tx.fundMovementLeg.findFirst({ where: { movementId: root.movementId, projectId: locator.projectId, ...(marker === "relationship" ? { id: legId } : {}), operatingFactId: { not: null } }, orderBy: { id: "asc" } });
      occurredAt = leg?.operatingFactId ? (await tx.operatingFact.findUniqueOrThrow({ where: { id: leg.operatingFactId } })).occurredAt : undefined;
    } else if (transfer.originalOperationalPaymentId) {
      if (debt.sourceProjectId !== locator.projectId) throw new BadRequestException("原代付项目不一致");
      occurredAt = debt.occurredAt;
    } else if (transfer.originalInterEntityRelationshipId) {
      const root = await tx.interEntityRelationshipEntry.findUniqueOrThrow({ where: { id: transfer.originalInterEntityRelationshipId } });
      if (root.projectId !== locator.projectId) throw new BadRequestException("原代付项目不一致");
      if (root.paymentExecutionId) occurredAt = (await tx.paymentExecution.findUniqueOrThrow({ where: { id: root.paymentExecutionId } })).paidAt;
      else if (root.fundExecutionId) occurredAt = (await tx.fundExecution.findUniqueOrThrow({ where: { id: root.fundExecutionId } })).occurredAt;
    }
  }
  if (!occurredAt || occurredAt > event.occurredAt) throw new BadRequestException("缺少原债有效归属依据，不能登记归还");
  return occurredAt;
}
