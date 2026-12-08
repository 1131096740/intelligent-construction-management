import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException
} from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";

@Injectable()
export class ContractNegotiationService {
  constructor(private readonly prisma: PrismaService) {}

  async listRounds(contractVersionId: string, actorUserId: string) {
    return this.prisma.$transaction(async (tx) => {
      const { version } = await this.loadOwnedVersion(tx, contractVersionId, actorUserId);
      const rounds = await tx.contractNegotiationRound.findMany({
        where: { contractVersionId: version.id },
        orderBy: [{ roundNo: "desc" }, { id: "desc" }]
      });
      const result = [];
      for (const round of rounds) {
        const revisions = await tx.contractOfflineRevision.findMany({
          where: { negotiationRoundId: round.id },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }]
        });
        const comparisons = revisions.length
          ? await tx.contractDocumentComparison.findMany({
              where: { offlineRevisionId: { in: revisions.map((item) => item.id) } },
              orderBy: [{ createdAt: "desc" }, { id: "desc" }]
            })
          : [];
        const differences = comparisons.length
          ? await tx.contractDocumentDifference.findMany({
              where: { comparisonId: { in: comparisons.map((item) => item.id) } },
              orderBy: [{ comparisonId: "asc" }, { sortOrder: "asc" }]
            })
          : [];
        result.push({
          id: round.id,
          roundNo: round.roundNo,
          status: round.status,
          sourceRevision: round.sourceRevision,
          note: round.note,
          openedAt: round.openedAt,
          closedAt: round.closedAt,
          revisions: revisions.map((revision) => {
            const comparison = comparisons.find((item) => item.offlineRevisionId === revision.id);
            return {
              id: revision.id,
              label: revision.label,
              note: revision.note,
              status: revision.status,
              hasPreviewPdf:
                revision.status === "succeeded" && Boolean(revision.previewPdfFileId),
              errorMessage: revision.errorMessage,
              createdAt: revision.createdAt,
              completedAt: revision.completedAt,
              comparison: comparison
                ? {
                    id: comparison.id,
                    status: comparison.status,
                    algorithmVersion: comparison.algorithmVersion,
                    errorMessage: comparison.errorMessage,
                    completedAt: comparison.completedAt,
                    differences: differences
                      .filter((item) => item.comparisonId === comparison.id)
                      .map((difference) => ({
                        id: difference.id,
                        sortOrder: difference.sortOrder,
                        changeType: difference.changeType,
                        kind: difference.kind,
                        locationPath: difference.locationPath,
                        basePath: difference.basePath,
                        revisedPath: difference.revisedPath,
                        beforeText: difference.beforeText,
                        afterText: difference.afterText,
                        candidate: difference.candidate,
                        disposition: difference.disposition,
                        dispositionReason: difference.dispositionReason,
                        disposedAt: difference.disposedAt
                      }))
                  }
                : null
            };
          })
        });
      }
      return result;
    });
  }

  async listOfflineRevisionHistory(contractVersionId: string, actorUserId: string) {
    const rounds = await this.listRounds(contractVersionId, actorUserId);
    const governed = rounds.flatMap((round) =>
      round.revisions.map((revision) => ({
        ...revision,
        negotiationRound: {
          id: round.id,
          roundNo: round.roundNo,
          status: round.status,
          sourceRevision: round.sourceRevision
        }
      }))
    );
    const legacy = await this.prisma.$transaction(async (tx) => {
      const { version } = await this.loadOwnedVersion(tx, contractVersionId, actorUserId);
      const revisions = await tx.contractOfflineRevision.findMany({
        where: { contractVersionId: version.id, negotiationRoundId: null },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }]
      });
      return revisions.map((revision) => ({
        id: revision.id,
        label: revision.label,
        note: revision.note,
        status: revision.status,
        hasPreviewPdf: false,
        errorMessage: revision.errorMessage,
        createdAt: revision.createdAt,
        completedAt: revision.completedAt,
        comparison: null,
        negotiationRound: null
      }));
    });
    return [...governed, ...legacy].sort(
      (left, right) => right.createdAt.getTime() - left.createdAt.getTime()
    );
  }

  private async loadOwnedVersion(
    tx: Prisma.TransactionClient,
    contractVersionId: string,
    actorUserId: string
  ) {
    const version = await tx.contractVersion.findUnique({ where: { id: contractVersionId } });
    if (!version) throw new NotFoundException("未找到合同草稿版本，请刷新合同工作台后重试");
    const contract = await tx.contract.findUnique({ where: { id: version.contractId } });
    if (!contract) throw new NotFoundException("未找到合同草稿，请刷新合同工作台后重试");
    if (contract.ownerUserId !== actorUserId) {
      throw new ForbiddenException("只有合同经办人可以管理合同磋商和文档差异");
    }
    if (contract.voidedAt) throw new BadRequestException("合同草稿已作废，不能继续磋商");
    return { version, contract };
  }
}
