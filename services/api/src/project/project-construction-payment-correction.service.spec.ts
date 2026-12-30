import { ConflictException } from "@nestjs/common";
import { ProjectConstructionPaymentCorrectionService } from "./project-construction-payment-correction.service";
import { listConstructionEnterprisePaid } from "./project-construction-enterprise-paid";
import { ProjectConstructionEnterpriseDeductionService } from "./project-construction-enterprise-deduction.service";

const PROJECT_ID = "proj-1";
const ACTOR_ID = "director-1";
const FINANCE_DIRECTOR_ID = "fd-1";

function baseRoleMocks(roles: string[]) {
  return {
    user: {
      findUnique: jest.fn().mockResolvedValue({
        id: ACTOR_ID,
        isActive: true,
        passwordHash: "hash"
      })
    },
    position: {
      findMany: jest.fn().mockResolvedValue(
        roles.map((key) => ({ id: `pos-${key}`, key }))
      )
    },
    userPosition: {
      findMany: jest.fn().mockResolvedValue(
        roles.map((key) => ({ positionId: `pos-${key}`, position: { key } }))
      )
    },
    projectMember: {
      findMany: jest.fn().mockResolvedValue([])
    },
    project: {
      findFirst: jest.fn().mockResolvedValue({
        id: PROJECT_ID,
        contractingMode: "affiliate",
        generalContractorCompanyEntityId: null
      })
    }
  };
}

describe("ProjectConstructionPaymentCorrectionService regressions (Wave 4B Item 1)", () => {
  it("blocks duplicate reversal on already-confirmed-reversed downstream_payment and affiliate_deduction originals", async () => {
    const makeTx = (sourceType: "downstream_payment" | "affiliate_deduction") => ({
      ...baseRoleMocks(["finance_director"]),
      $queryRaw: jest.fn().mockResolvedValue([]),
      projectAffiliatePaymentFact: {
        findFirst: jest.fn(async (args: { where?: { entryKind?: string; id?: string } }) => {
          if (args.where?.entryKind === "reversal") {
            return sourceType === "downstream_payment"
              ? { id: "rev-confirmed-1", status: "confirmed" }
              : null;
          }
          return {
            id: "orig-pay-1",
            projectId: PROJECT_ID,
            entryKind: "original",
            status: "confirmed"
          };
        })
      },
      projectUpstreamFundFact: {
        findFirst: jest.fn(async (args: { where?: { entryKind?: string; id?: string } }) => {
          if (args.where?.entryKind === "reversal") {
            return sourceType === "affiliate_deduction"
              ? { id: "rev-confirmed-ded-1", status: "confirmed" }
              : null;
          }
          return {
            id: "orig-ded-1",
            projectId: PROJECT_ID,
            factType: "affiliate_deduction",
            entryKind: "original",
            status: "confirmed"
          };
        })
      }
    });

    for (const sourceType of ["downstream_payment", "affiliate_deduction"] as const) {
      const tx = makeTx(sourceType);
      const prisma = {
        $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(tx))
      };
      const service = new ProjectConstructionPaymentCorrectionService(prisma as never);
      await expect(
        service.requestCorrection(PROJECT_ID, ACTOR_ID, {
          sourceType,
          originalFactId: sourceType === "downstream_payment" ? "orig-pay-1" : "orig-ded-1",
          correctionReason: "重复冲正尝试",
          idempotencyKey: `idem-${sourceType}`,
          amountCents: "50000"
        })
      ).rejects.toThrow(ConflictException);
      await expect(
        service.requestCorrection(PROJECT_ID, ACTOR_ID, {
          sourceType,
          originalFactId: sourceType === "downstream_payment" ? "orig-pay-1" : "orig-ded-1",
          correctionReason: "重复冲正尝试",
          idempotencyKey: `idem-${sourceType}`,
          amountCents: "50000"
        })
      ).rejects.toThrow("已冲正");
    }
  });

  it("derives counterpartyName from target contract when switching company/contract in affiliate_remittance_to_company correction", async () => {
    const originalFact = {
      id: "remit-orig-1",
      projectId: PROJECT_ID,
      factType: "affiliate_remittance_to_company",
      entryKind: "original",
      adjustsFactId: null,
      effectDirection: "increase",
      occurredAt: new Date("2026-10-01T00:00:00.000Z"),
      amountCents: 100_000n,
      counterpartyName: "甲公司（旧）",
      companyEntityId: "co-a",
      affiliateCompanyContractId: "contract-a",
      affiliateSettlementFactId: "stale-set-a",
      invoiceRecordId: "stale-inv-a",
      affiliateAssignmentId: "assign-1",
      affiliateBusinessPartyVersionId: "party-v1",
      affiliateNameSnapshot: "挂靠施工企业",
      basisType: "written",
      description: "拨款",
      evidenceFileId: "file-1",
      evidenceReference: "回单001",
      fileContentSha256Snapshot: "a".repeat(64),
      fundOpeningTreatment: "included_in_opening",
      fundAccountId: "acc-a",
      fundAnchorAsOfDate: "2026-10-10",
      fundRegistrationId: null,
      fundSourceBatchId: null,
      fundBalanceSkippedReason: null,
      status: "confirmed",
      createdAt: new Date("2026-10-01T00:00:00.000Z")
    };
    const targetContract = {
      id: "contract-b",
      projectId: PROJECT_ID,
      companyEntityId: "co-b",
      companyEntityNameSnapshot: "乙公司（新）",
      affiliateAssignmentId: "assign-1",
      affiliateBusinessPartyVersionId: "party-v1",
      affiliateNameSnapshot: "挂靠施工企业",
      status: "confirmed",
      voidedAt: null
    };
    const createdRows: Array<Record<string, unknown>> = [];
    const tx = {
      ...baseRoleMocks(["finance_director"]),
      $queryRaw: jest.fn(async (query: unknown, ...values: unknown[]) => {
        const sql = Array.isArray(query)
          ? query.join("?")
          : typeof query === "object" && query !== null && "strings" in query
            ? (query as { strings: readonly string[] }).strings.join("?")
            : String(query ?? "");
        if (sql.includes('"RegisteredFundAccount"')) {
          return [{ id: String(values[0] ?? "acc-a"), writeRevision: 1 }];
        }
        return [];
      }),
      projectAffiliatePaymentFact: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      projectUpstreamFundFact: {
        findMany: jest.fn().mockResolvedValue([originalFact]),
        findFirst: jest.fn(async (args: { where?: { id?: string; entryKind?: string } }) => {
          if (args.where?.entryKind === "reversal") return null;
          if (args.where?.id === "remit-orig-1") return originalFact;
          return null;
        }),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          createdRows.push(data);
          return data;
        })
      },
      projectAffiliateCompanyContract: {
        findFirst: jest.fn().mockResolvedValue(targetContract)
      },
      contract: {
        findFirst: jest.fn().mockResolvedValue(null)
      },
      companyEntity: {
        findUnique: jest.fn().mockResolvedValue({ id: "co-b", name: "乙公司（新）" })
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          contentSha256: "a".repeat(64),
          storageStatus: "active",
          uploadedByUserId: ACTOR_ID
        })
      },
      registeredFundAccount: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "acc-a",
            scopeKey: "company:co-a",
            kind: "company",
            companyEntityId: "co-a",
            company: { name: "甲公司（旧）" }
          },
          {
            id: "acc-b",
            scopeKey: "company:co-b",
            kind: "company",
            companyEntityId: "co-b",
            company: { name: "乙公司（新）" }
          }
        ])
      },
      fundAccountBalanceRegistration: {
        findFirst: jest.fn(async (args: { where?: { status?: string; kind?: string } }) => {
          if (args.where?.status === "pending_review") return null;
          if (args.where?.kind === "correction") return null;
          return {
            id: "reg-1",
            version: 1,
            asOfDate: "2026-10-10",
            balanceYuan: { toFixed: () => "5000.0000" },
            sources: []
          };
        })
      },
      auditLog: {
        create: jest.fn().mockResolvedValue({})
      }
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(tx))
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new ProjectConstructionPaymentCorrectionService(
      prisma as never,
      audit as never
    );

    // Caller switches affiliateCompanyContractId & companyEntityId WITHOUT supplying counterpartyName
    const result = await service.requestCorrection(PROJECT_ID, ACTOR_ID, {
      sourceType: "affiliate_remittance_to_company",
      originalFactId: "remit-orig-1",
      correctionReason: "收款公司录错，改为乙公司",
      idempotencyKey: "idem-switch-co",
      companyEntityId: "co-b",
      affiliateCompanyContractId: "contract-b",
      amountCents: "100000",
      occurredAt: "2026-10-01"
    });

    expect(result.status).toBe("pending_confirm");
    const replacement = createdRows.find((row) => row.entryKind === "correction");
    expect(replacement).toMatchObject({
      companyEntityId: "co-b",
      affiliateCompanyContractId: "contract-b",
      counterpartyName: "乙公司（新）",
      affiliateSettlementFactId: null,
      invoiceRecordId: null
    });
  });

  it("exposes pendingCorrection and correctable metadata in paid and deduction list read models for cross-role confirmation", async () => {
    const occurredAt = new Date("2026-12-01T00:00:00.000Z");
    const txPaid = {
      projectAffiliatePaymentFact: {
        findMany: jest
          .fn()
          // 1st call: listConstructionEnterprisePaid page payments
          .mockResolvedValueOnce([
            {
              id: "pay-orig-1",
              entryKind: "original",
              counterpartyName: "供应商甲",
              paidAt: occurredAt,
              amountCents: 80_000n,
              effectDirection: "increase",
              settlementLedgerId: null,
              paymentKind: "direct",
              status: "confirmed"
            }
          ])
          // 2nd call: pending adjustments lookup
          .mockResolvedValueOnce([
            {
              id: "pay-rev-1",
              adjustsFactId: "pay-orig-1",
              entryKind: "reversal",
              status: "pending_confirm",
              amountCents: 80_000n,
              paidAt: occurredAt,
              counterpartyName: "供应商甲",
              recordedByUserId: "comp-dir-1"
            },
            {
              id: "pay-corr-1",
              adjustsFactId: "pay-orig-1",
              entryKind: "correction",
              status: "pending_confirm",
              amountCents: 75_000n,
              paidAt: occurredAt,
              counterpartyName: "供应商乙",
              recordedByUserId: "comp-dir-1"
            }
          ])
          // 3rd call: readConstructionEnterprisePaid summary payments
          .mockResolvedValueOnce([
            {
              id: "pay-orig-1",
              counterpartyName: "供应商甲",
              paidAt: occurredAt,
              amountCents: 80_000n,
              effectDirection: "increase",
              settlementLedgerId: null,
              paymentKind: "direct"
            }
          ])
      },
      projectUpstreamFundFact: {
        findMany: jest.fn().mockResolvedValue([])
      },
      projectAffiliateSettlementFact: {
        findMany: jest.fn().mockResolvedValue([])
      }
    };

    const paidPage = await listConstructionEnterprisePaid(txPaid as never, PROJECT_ID);
    expect(paidPage.items).toHaveLength(1);
    expect(paidPage.items[0]).toMatchObject({
      id: "pay-orig-1",
      correctable: false,
      hasConfirmedReversal: false,
      pendingCorrection: {
        originalFactId: "pay-orig-1",
        reversalFactId: "pay-rev-1",
        replacementFactId: "pay-corr-1",
        amountCents: 75_000n,
        counterpartyName: "供应商乙",
        recordedByUserId: "comp-dir-1"
      }
    });

    const deductionPrisma = {
      project: {
        findFirst: jest.fn().mockResolvedValue({ id: PROJECT_ID })
      },
      projectUpstreamFundFact: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([
            {
              id: "ded-corr-1",
              projectId: PROJECT_ID,
              factType: "affiliate_deduction",
              entryKind: "correction",
              adjustsFactId: "ded-orig-1",
              effectDirection: "increase",
              occurredAt,
              amountCents: 12_000n,
              counterpartyName: "挂靠施工企业",
              basisType: "written",
              deductionCategory: "other",
              description: "管理费（修正）",
              evidenceFileId: null,
              status: "pending_confirm",
              confirmedAt: null,
              createdAt: occurredAt,
              recordedByUserId: "comp-dir-1"
            },
            {
              id: "ded-orig-1",
              projectId: PROJECT_ID,
              factType: "affiliate_deduction",
              entryKind: "original",
              adjustsFactId: null,
              effectDirection: "increase",
              occurredAt,
              amountCents: 10_000n,
              counterpartyName: "挂靠施工企业",
              basisType: "written",
              deductionCategory: "other",
              description: "管理费",
              evidenceFileId: null,
              status: "confirmed",
              confirmedAt: occurredAt,
              createdAt: occurredAt,
              recordedByUserId: FINANCE_DIRECTOR_ID
            }
          ])
          .mockResolvedValueOnce([
            {
              id: "ded-rev-1",
              adjustsFactId: "ded-orig-1",
              entryKind: "reversal",
              status: "pending_confirm",
              description: "管理费",
              amountCents: 10_000n,
              occurredAt,
              recordedByUserId: "comp-dir-1"
            },
            {
              id: "ded-corr-1",
              adjustsFactId: "ded-orig-1",
              entryKind: "correction",
              status: "pending_confirm",
              description: "管理费（修正）",
              amountCents: 12_000n,
              occurredAt,
              recordedByUserId: "comp-dir-1"
            }
          ]),
        aggregate: jest.fn().mockResolvedValue({ _sum: { amountCents: 10_000n } })
      }
    };
    const deductionService = new ProjectConstructionEnterpriseDeductionService(
      deductionPrisma as never
    );
    const dedPage = await deductionService.listDeductions(PROJECT_ID);
    const pendingRow = dedPage.items.find((item) => item.id === "ded-corr-1");
    const origRow = dedPage.items.find((item) => item.id === "ded-orig-1");
    expect(origRow?.correctable).toBe(false);
    expect(origRow?.pendingCorrection).toMatchObject({
      originalFactId: "ded-orig-1",
      reversalFactId: "ded-rev-1",
      replacementFactId: "ded-corr-1",
      feeName: "管理费（修正）",
      amountCents: "12000"
    });
    expect(pendingRow?.pendingCorrection).toMatchObject({
      originalFactId: "ded-orig-1",
      replacementFactId: "ded-corr-1"
    });
  });

  it("R1 Audit Item 10: blocks confirmCorrection with 409 when affiliate_remittance_to_company or owner_payment_to_company original already has a confirmed reversal", async () => {
    for (const sourceType of [
      "affiliate_remittance_to_company",
      "owner_payment_to_company"
    ] as const) {
      const pair = {
        originalFactId: `orig-${sourceType}`,
        reversalFactId: `rev-pending-${sourceType}`,
        replacementFactId: `corr-pending-${sourceType}`
      };
      const contractingMode =
        sourceType === "owner_payment_to_company" ? "self_operated" : "affiliate";
      const tx = {
        ...baseRoleMocks(["finance_director"]),
        $queryRaw: jest.fn(async (query: { sql?: string; strings?: readonly string[] }) => {
          const text = query.sql ?? (query.strings ? query.strings.join("?") : "");
          if (text.includes('FROM "Project"')) {
            return [{ id: PROJECT_ID, contractingMode }];
          }
          if (text.includes('FROM "User"')) {
            return [{ id: ACTOR_ID, isActive: true, name: "财务主管甲" }];
          }
          if (text.includes('FROM "HandwrittenSignatureVersion"')) {
            return [{ id: "sig-v1", fileId: "sig-file-1", contentSha256: "a".repeat(64) }];
          }
          if (text.includes('FROM "FileObject"')) {
            return [{ id: "sig-file-1", storageStatus: "active", contentSha256: "a".repeat(64) }];
          }
          return [{ id: pair.originalFactId }];
        }),
        projectUpstreamFundFact: {
          findUnique: jest.fn().mockResolvedValue({
            id: pair.reversalFactId,
            recordedByUserId: "other-proposer-1"
          }),
          findFirst: jest.fn(
            async (args: {
              where?: { entryKind?: string; status?: string; id?: unknown };
            }) => {
              if (
                args.where?.entryKind === "reversal" &&
                args.where?.status === "pending_confirm"
              ) {
                return { id: pair.reversalFactId };
              }
              if (
                args.where?.entryKind === "correction" &&
                args.where?.status === "pending_confirm"
              ) {
                return { id: pair.replacementFactId };
              }
              if (
                args.where?.entryKind === "reversal" &&
                args.where?.status === "confirmed"
              ) {
                return { id: `prior-rev-${sourceType}` };
              }
              return null;
            }
          ),
          findMany: jest.fn().mockResolvedValue([
            {
              id: pair.reversalFactId,
              projectId: PROJECT_ID,
              factType: sourceType,
              entryKind: "reversal",
              adjustsFactId: pair.originalFactId,
              status: "pending_confirm",
              idempotencyKey: `idem-${sourceType}:reversal`,
              recordedByUserId: "other-proposer-1"
            },
            {
              id: pair.replacementFactId,
              projectId: PROJECT_ID,
              factType: sourceType,
              entryKind: "correction",
              adjustsFactId: pair.originalFactId,
              status: "pending_confirm",
              idempotencyKey: `idem-${sourceType}:correction`,
              recordedByUserId: "other-proposer-1"
            }
          ])
        }
      };
      const prisma = {
        $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(tx))
      };
      const auth = {
        confirmPassword: jest.fn().mockResolvedValue(undefined)
      };
      const service = new ProjectConstructionPaymentCorrectionService(
        prisma as never,
        undefined,
        auth as never
      );
      await expect(
        service.confirmCorrection(PROJECT_ID, sourceType, pair.originalFactId, ACTOR_ID, {
          confirmationActionId: `confirm-${sourceType}`,
          confirmationPassword: "secret"
        })
      ).rejects.toThrow(ConflictException);
      await expect(
        service.confirmCorrection(PROJECT_ID, sourceType, pair.originalFactId, ACTOR_ID, {
          confirmationActionId: `confirm-${sourceType}-2`,
          confirmationPassword: "secret"
        })
      ).rejects.toThrow("原记录已冲正，不能重复确认更正");
    }
  });

  it("P0-4: readPendingPair scopes by projectId and factType and refuses incomplete pairs", async () => {
    const findFirst = jest.fn(
      async (args: {
        where?: { projectId?: string; factType?: string; entryKind?: string; status?: string };
      }) => {
        if (
          args.where?.projectId === PROJECT_ID &&
          args.where?.factType === "affiliate_deduction" &&
          args.where?.entryKind === "reversal"
        ) {
          return { id: "ded-rev-only" };
        }
        return null;
      }
    );
    const tx = {
      ...baseRoleMocks(["finance_director"]),
      $queryRaw: jest.fn().mockResolvedValue([{ id: PROJECT_ID, contractingMode: "affiliate" }]),
      projectUpstreamFundFact: { findFirst }
    };
    const prisma = {
      $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(tx))
    };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const service = new ProjectConstructionPaymentCorrectionService(
      prisma as never,
      undefined,
      auth as never
    );

    await expect(
      service.confirmCorrection(PROJECT_ID, "affiliate_deduction", "orig-ded-1", ACTOR_ID, {
        confirmationActionId: "confirm-incomplete-pair",
        confirmationPassword: "secret"
      })
    ).rejects.toThrow("没有待确认的施工企业付款更正，请刷新后核对");

    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          projectId: PROJECT_ID,
          factType: "affiliate_deduction",
          entryKind: "reversal",
          status: "pending_confirm"
        })
      })
    );
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          projectId: PROJECT_ID,
          factType: "affiliate_deduction",
          entryKind: "correction",
          status: "pending_confirm"
        })
      })
    );
  });

  it("P1-G: resolveDownstreamCorrection supports affiliate_settlement_fact/signed_settlement/affiliate_direct_payment, allows paid same-request corrections, and blocks cross-contract rebinding or over-capacity", async () => {
    const makeServiceTx = (overrides: {
      paymentKind: "normal" | "direct_contract";
      originalRequestId: string;
      targetRequestId?: string;
      requestRow: Record<string, unknown>;
      existingPaymentFacts?: Array<{ amountCents: bigint; effectDirection: string }>;
    }) => {
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([]),
        projectAffiliateContractFact: {
          findFirst: jest.fn().mockResolvedValue({
            id: "cl-1",
            ledgerId: "cl-1",
            externalContractReference: "HT-AFF-01",
            counterpartyName: "乙方单位",
            affiliateAssignmentId: "aff-1",
            affiliateBusinessPartyVersionId: "bpv-1",
            affiliateNameSnapshot: "施工企业甲"
          })
        },
        projectAffiliateSettlementFact: {
          findFirst: jest.fn().mockResolvedValue({
            id: "sf-1",
            ledgerId: "sl-1",
            periodLabel: "2026年10月",
            contractLedgerId: "cl-1",
            counterpartyName: "乙方单位",
            affiliateAssignmentId: "aff-1",
            affiliateBusinessPartyVersionId: "bpv-1"
          }),
          findUnique: jest.fn().mockResolvedValue({ ledgerId: "sl-1" })
        },
        paymentRequest: {
          findFirst: jest.fn().mockResolvedValue(overrides.requestRow)
        },
        projectAffiliatePaymentFact: {
          findMany: jest.fn().mockResolvedValue(
            overrides.existingPaymentFacts ?? [{ amountCents: 100_000n, effectDirection: "increase" }]
          )
        },
        fileObject: {
          findUnique: jest.fn().mockResolvedValue({ id: "file-1", contentSha256: "a".repeat(64) })
        }
      };
      const service = new ProjectConstructionPaymentCorrectionService({} as never) as unknown as {
        resolveDownstreamCorrection(
          client: unknown,
          projectId: string,
          actorId: string,
          original: Record<string, unknown>,
          input: Record<string, unknown>
        ): Promise<Record<string, unknown>>;
      };
      const original = {
        id: "orig-1",
        contractLedgerId: "cl-1",
        settlementLedgerId: overrides.paymentKind === "normal" ? "sl-1" : null,
        paymentRequestId: overrides.originalRequestId,
        counterpartyName: "乙方单位",
        paidAt: new Date("2026-10-15T00:00:00Z"),
        amountCents: 100_000n,
        paymentKind: overrides.paymentKind,
        basisType: "written",
        evidenceFileId: "file-1",
        documentVersion: 1,
        fileContentSha256Snapshot: "a".repeat(64)
      };
      return { tx, service, original };
    };

    // 1. Fully-paid normal request with sourceType="affiliate_settlement_fact" -> allowed when keeping same request and within capacity
    const paidNormal = makeServiceTx({
      paymentKind: "normal",
      originalRequestId: "pr-paid-1",
      requestRow: {
        id: "pr-paid-1",
        status: "paid",
        paymentSubjectType: "affiliate",
        sourceType: "affiliate_settlement_fact",
        contractId: null,
        contractVersionId: null,
        settlementId: null,
        affiliateContractLedgerId: "cl-1",
        affiliateSettlementFactId: "sf-1",
        approvedAmountCents: 100_000n,
        requestedAmountCents: 100_000n,
        remainingWithdrawnCents: null
      }
    });
    const resolvedNormal = await paidNormal.service.resolveDownstreamCorrection(
      paidNormal.tx,
      PROJECT_ID,
      ACTOR_ID,
      paidNormal.original,
      { amountCents: "90000" }
    );
    expect(resolvedNormal.amountCents).toBe(90_000n);
    expect(resolvedNormal.paymentRequestId).toBe("pr-paid-1");

    // 2. Direct contract with sourceType="affiliate_direct_payment" & status="paid" -> allowed
    const paidDirect = makeServiceTx({
      paymentKind: "direct_contract",
      originalRequestId: "pr-direct-1",
      requestRow: {
        id: "pr-direct-1",
        status: "paid",
        paymentSubjectType: "affiliate",
        sourceType: "affiliate_direct_payment",
        contractId: null,
        contractVersionId: null,
        settlementId: null,
        affiliateContractLedgerId: "cl-1",
        affiliateSettlementFactId: null,
        approvedAmountCents: 100_000n,
        requestedAmountCents: 100_000n,
        remainingWithdrawnCents: null
      }
    });
    const resolvedDirect = await paidDirect.service.resolveDownstreamCorrection(
      paidDirect.tx,
      PROJECT_ID,
      ACTOR_ID,
      paidDirect.original,
      { amountCents: "80000" }
    );
    expect(resolvedDirect.amountCents).toBe(80_000n);

    // 3. Rebinding to a paymentRequest belonging to ANOTHER contract -> rejected
    const wrongContract = makeServiceTx({
      paymentKind: "normal",
      originalRequestId: "pr-old",
      requestRow: {
        id: "pr-other-contract",
        status: "approved_pending_payment",
        paymentSubjectType: "affiliate",
        sourceType: "affiliate_settlement_fact",
        contractId: null,
        contractVersionId: null,
        settlementId: null,
        affiliateContractLedgerId: "cl-OTHER",
        affiliateSettlementFactId: "sf-1",
        approvedAmountCents: 500_000n,
        requestedAmountCents: 500_000n,
        remainingWithdrawnCents: null
      }
    });
    await expect(
      wrongContract.service.resolveDownstreamCorrection(
        wrongContract.tx,
        PROJECT_ID,
        ACTOR_ID,
        wrongContract.original,
        { paymentRequestId: "pr-other-contract", amountCents: "50000" }
      )
    ).rejects.toThrow("与当前施工企业合同不一致");

    // 4. Increasing amount past approved capacity -> rejected
    const overCapacity = makeServiceTx({
      paymentKind: "normal",
      originalRequestId: "pr-cap",
      requestRow: {
        id: "pr-cap",
        status: "paid",
        paymentSubjectType: "affiliate",
        sourceType: "affiliate_settlement_fact",
        contractId: null,
        contractVersionId: null,
        settlementId: null,
        affiliateContractLedgerId: "cl-1",
        affiliateSettlementFactId: "sf-1",
        approvedAmountCents: 100_000n,
        requestedAmountCents: 100_000n,
        remainingWithdrawnCents: null
      }
    });
    await expect(
      overCapacity.service.resolveDownstreamCorrection(
        overCapacity.tx,
        PROJECT_ID,
        ACTOR_ID,
        overCapacity.original,
        { amountCents: "150000" }
      )
    ).rejects.toThrow("超过已审批付款申请剩余金额");
  });
});
