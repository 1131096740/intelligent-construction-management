import { Prisma } from "@prisma/client";
import {
  BadRequestException,
  ForbiddenException
} from "@nestjs/common";
import { REQUIRED_POSITIONS_KEY } from "../auth/decorators/require-positions.decorator";
import { PaymentController } from "./payment.controller";
import { PaymentExecutionOperatingSourceAdapter } from "./payment-operating-source.adapter";
import {
  CROSS_PARTY_OFFSET_DIRECTOR_ONLY_MESSAGE,
  getOutboundLoanOffsetOptions,
  matchContractCounterparty,
  normalizeOutboundLoanOffsetInput,
  outboundLoanOffsetFingerprint,
  persistOutboundLoanOffsetInTx,
  prepareOutboundLoanOffsetInTx,
  reverseOutboundLoanOffsetInTx
} from "./payment-outbound-loan-offset";

describe("payment-outbound-loan-offset unit tests", () => {
  describe("normalizeOutboundLoanOffsetInput", () => {
    it("normalizes yuan and cents inputs and computes cashPaidCents for mixed and 0-cash full offsets", () => {
      const mixed = normalizeOutboundLoanOffsetInput(
        {
          counterpartyKey: "person:张三",
          offsetAmountYuan: "400.50",
          offsetNote: "抵扣张三前期借款"
        },
        100_000n
      );
      expect(mixed).toEqual({
        counterpartyKey: "person:张三",
        offsetAmountCents: 40_050n,
        offsetAmountYuan: "400.5000",
        cashPaidCents: 59_950n,
        offsetNote: "抵扣张三前期借款",
        crossPartyBasis: null,
        crossPartyEvidenceFileId: null,
        confirmationPassword: null
      });

      const fullOffset = normalizeOutboundLoanOffsetInput(
        {
          counterpartyKey: "person:张三",
          offsetAmountCents: "100000",
          offsetAmountYuan: "1000.00",
          offsetNote: "全额抵扣实打 0 元"
        },
        100_000n
      );
      expect(fullOffset?.cashPaidCents).toBe(0n);
      expect(fullOffset?.offsetAmountCents).toBe(100_000n);
      expect(fullOffset?.offsetAmountYuan).toBe("1000.0000");
    });

    it("rejects sub-cent amounts, yuan/cents mismatch, over-total offset, and company:* keys", () => {
      expect(() =>
        normalizeOutboundLoanOffsetInput(
          {
            counterpartyKey: "person:张三",
            offsetAmountYuan: "10.005",
            offsetNote: "含厘小数"
          },
          100_000n
        )
      ).toThrow(BadRequestException);

      expect(() =>
        normalizeOutboundLoanOffsetInput(
          {
            counterpartyKey: "person:张三",
            offsetAmountYuan: "100.00",
            offsetAmountCents: "20000",
            offsetNote: "金额不一致"
          },
          100_000n
        )
      ).toThrow(BadRequestException);

      expect(() =>
        normalizeOutboundLoanOffsetInput(
          {
            counterpartyKey: "person:张三",
            offsetAmountCents: "100001",
            offsetNote: "超本次实付总额"
          },
          100_000n
        )
      ).toThrow(BadRequestException);

      expect(() =>
        normalizeOutboundLoanOffsetInput(
          {
            counterpartyKey: "company:comp-1",
            offsetAmountCents: "10000",
            offsetNote: "内部公司不可抵扣"
          },
          100_000n
        )
      ).toThrow(BadRequestException);
    });
  });

  describe("matchContractCounterparty", () => {
    it("matches by businessPartyId first and then by normalizeContributorName", () => {
      const contractIdentity = {
        displayName: "恒泰劳务有限公司",
        normalizedDisplayName: "恒泰劳务有限公司",
        primaryBusinessPartyId: "bp-1",
        businessPartyIds: new Set(["bp-1"]),
        normalizedNames: new Set(["恒泰劳务有限公司"])
      };

      expect(
        matchContractCounterparty(contractIdentity, {
          counterpartyKey: "construction_enterprise:bp-1",
          borrowerKind: "construction_enterprise",
          borrowerName: "恒泰劳务（旧名）",
          borrowerBusinessPartyId: "bp-1"
        })
      ).toEqual({ isSamePartyMatch: true, matchBasis: "business_party_id" });

      expect(
        matchContractCounterparty(contractIdentity, {
          counterpartyKey: "other:恒泰劳务有限公司",
          borrowerKind: "other",
          borrowerName: "  恒泰劳务有限公司  ",
          borrowerBusinessPartyId: null
        })
      ).toEqual({ isSamePartyMatch: true, matchBasis: "normalized_name" });

      expect(
        matchContractCounterparty(contractIdentity, {
          counterpartyKey: "person:王包工",
          borrowerKind: "person",
          borrowerName: "王包工",
          borrowerBusinessPartyId: null
        })
      ).toEqual({ isSamePartyMatch: false, matchBasis: null });
    });
  });

  describe("getOutboundLoanOffsetOptions (D11 privacy & 6-table projection)", () => {
    function buildOptionsTx(params: {
      globalRoleKeys: string[];
      projectRoleKeys: string[];
    }) {
      return {
        user: {
          findUnique: jest.fn().mockResolvedValue({ id: "u-1", isActive: true })
        },
        userPosition: {
          findMany: jest.fn().mockResolvedValue(
            params.globalRoleKeys.map((key, idx) => ({
              positionId: `pos-${idx}`,
              position: { key }
            }))
          )
        },
        position: {
          findMany: jest.fn().mockResolvedValue(
            params.globalRoleKeys.map((key, idx) => ({ id: `pos-${idx}`, key }))
          )
        },
        projectMember: {
          findMany: jest.fn().mockResolvedValue(
            params.projectRoleKeys.map((positionKey) => ({ positionKey }))
          )
        },
        paymentRequest: {
          findFirst: jest.fn().mockResolvedValue({
            id: "pr-1",
            code: "FK-001",
            projectId: "proj-1",
            contractId: "c-1",
            contractVersionId: "cv-1",
            paymentSubjectType: "our_company",
            status: "approved_pending_payment",
            requestedAmountCents: 500_000n,
            approvedAmountCents: 500_000n,
            paidAmountCents: 0n,
            remainingWithdrawnCents: null
          })
        },
        contractVersion: {
          findUnique: jest.fn().mockResolvedValue({
            signingSubjectType: "our_company",
            companyEntityIdSnapshot: "comp-b",
            companyEntityNameSnapshot: "乙公司"
          })
        },
        contract: {
          findUnique: jest.fn().mockResolvedValue({
            id: "c-1",
            counterparty: "恒泰劳务有限公司"
          })
        },
        contractPartySnapshot: {
          findMany: jest.fn().mockResolvedValue([
            {
              businessPartyVersionId: "bpv-1",
              snapshot: { name: "恒泰劳务有限公司" },
              displayOrder: 1
            }
          ])
        },
        businessPartyVersion: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "bpv-1",
              businessPartyId: "bp-1",
              snapshot: { name: "恒泰劳务有限公司" }
            }
          ])
        },
        businessParty: {
          findMany: jest.fn().mockResolvedValue([
            { id: "bp-1", name: "恒泰劳务有限公司" }
          ])
        },
        outboundLoanDisbursement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "disb-1",
              code: "FK-LOAN-1",
              paidOn: "2026-12-01",
              createdAt: new Date("2026-12-01T00:00:00.000Z"),
              amountYuan: new Prisma.Decimal("1000.0000"),
              fundingChannel: "company",
              companyEntityId: "comp-a",
              accountId: "acc-a",
              accountNameSnapshot: "甲公司基本户",
              companyEntity: { id: "comp-a", name: "甲公司" },
              outboundLoan: {
                id: "loan-1",
                code: "DWJ-1",
                counterpartyKey: "other:恒泰劳务有限公司",
                borrowerKind: "other",
                borrowerNameSnapshot: "恒泰劳务有限公司",
                borrowerBusinessPartyId: "bp-1",
                borrowerUserId: null,
                projectId: "proj-1",
                projectNameSnapshot: "项目1",
                expectedRepayOn: "2026-12-05"
              }
            }
          ])
        },
        outboundLoan: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "loan-2",
              code: "DWJ-2",
              disbursedOn: "2026-12-02",
              createdAt: new Date("2026-12-02T00:00:00.000Z"),
              amountYuan: new Prisma.Decimal("800.0000"),
              fundingChannel: "public_cash",
              companyEntityId: null,
              accountId: "acc-cash",
              accountNameSnapshot: "公共现金",
              companyEntity: null,
              counterpartyKey: "person:王包工",
              borrowerKind: "person",
              borrowerNameSnapshot: "王包工",
              borrowerBusinessPartyId: null,
              borrowerUserId: null,
              projectId: null,
              projectNameSnapshot: null,
              expectedRepayOn: null
            }
          ])
        },
        outboundLoanRepayment: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "rep-1",
              counterpartyKey: "other:恒泰劳务有限公司",
              borrowerKind: "other",
              borrowerNameSnapshot: "恒泰劳务有限公司",
              borrowerBusinessPartyId: "bp-1",
              borrowerUserId: null,
              amountYuan: new Prisma.Decimal("100.0000"),
              status: "confirmed",
              reversedAt: null,
              receivedOn: "2026-12-03",
              createdAt: new Date("2026-12-03T00:00:00.000Z")
            }
          ])
        },
        paymentExecutionOutboundLoanOffset: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "off-1",
              counterpartyKey: "other:恒泰劳务有限公司",
              borrowerKind: "other",
              borrowerNameSnapshot: "恒泰劳务有限公司",
              borrowerBusinessPartyId: "bp-1",
              borrowerUserId: null,
              offsetAmountYuan: new Prisma.Decimal("150.0000"),
              status: "confirmed",
              reversedAt: null,
              confirmedAt: new Date("2026-12-04T00:00:00.000Z"),
              createdAt: new Date("2026-12-04T00:00:00.000Z")
            }
          ])
        },
        outboundLoanWriteOff: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "wo-1",
              counterpartyKey: "other:恒泰劳务有限公司",
              originKind: "approved_disbursement",
              outboundLoanId: "loan-1",
              outboundLoanDisbursementId: "disb-1",
              amountYuan: new Prisma.Decimal("50.0000"),
              status: "approved"
            }
          ])
        },
        loanBilateralOffsetRecord: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "bi-1",
              counterpartyKey: "other:恒泰劳务有限公司",
              amountYuan: new Prisma.Decimal("200.0000"),
              status: "confirmed",
              reversedAt: null,
              offsetOn: "2026-12-05",
              createdAt: new Date("2026-12-05T00:00:00.000Z")
            }
          ])
        }
      };
    }

    it("returns both same-party and cross-party borrowers for global ledger readers with exact 6-table net balance", async () => {
      const tx = buildOptionsTx({
        globalRoleKeys: ["finance_director"],
        projectRoleKeys: []
      });

      const result = await getOutboundLoanOffsetOptions(tx as never, "pr-1", "u-1");
      expect(result.canReadCrossPartyBorrowers).toBe(true);
      expect(result.canConfirmCrossPartyOffset).toBe(true);
      expect(result.samePartyMatches).toHaveLength(1);
      // 1000 - 50 (write-off) - 100 (repayment) - 150 (contract offset) - 200 (bilateral) = 500.0000
      expect(result.samePartyMatches[0]!.netRemainingPrincipalYuan).toBe("500.0000");
      expect(result.samePartyMatches[0]!.maxOffsetCents).toBe("50000");
      expect(result.samePartyMatches[0]!.isSamePartyMatch).toBe(true);
      expect(result.samePartyMatches[0]!.origins[0]!.willCreateInterEntityDebt).toBe(true);

      expect(result.crossPartyCandidates).toHaveLength(1);
      expect(result.crossPartyCandidates[0]!.counterpartyKey).toBe("person:王包工");
      expect(result.crossPartyCandidates[0]!.netRemainingPrincipalYuan).toBe("800.0000");
      expect(result.crossPartyCandidates[0]!.origins[0]!.willCreateInterEntityDebt).toBe(false);
    });

    it("hides cross-party borrowers (D11 privacy) when caller lacks global OUTBOUND_LOAN_LEDGER_READ_ROLES", async () => {
      const tx = buildOptionsTx({
        globalRoleKeys: ["employee"],
        projectRoleKeys: ["finance_staff"]
      });

      const result = await getOutboundLoanOffsetOptions(tx as never, "pr-1", "u-1");
      expect(result.canReadCrossPartyBorrowers).toBe(false);
      expect(result.canConfirmCrossPartyOffset).toBe(false);
      expect(result.samePartyMatches).toHaveLength(1);
      expect(result.crossPartyCandidates).toEqual([]);
      expect(result.candidates).toHaveLength(1);
      expect(result.candidates[0]!.isSamePartyMatch).toBe(true);
    });
  });

  describe("prepareOutboundLoanOffsetInTx & persistOutboundLoanOffsetInTx", () => {
    it("blocks cashier (finance_staff) from cross-party offset with explicit 403 Chinese message", async () => {
      const tx = {
        user: { findUnique: jest.fn().mockResolvedValue({ id: "u-cashier", isActive: true }) },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([{ positionId: "p1", position: { key: "finance_staff" } }])
        },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "p1", key: "finance_staff" }]) },
        contract: { findUnique: jest.fn().mockResolvedValue({ id: "c-1", counterparty: "恒泰劳务有限公司" }) },
        contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) },
        businessPartyVersion: { findMany: jest.fn().mockResolvedValue([]) },
        outboundLoanDisbursement: { findMany: jest.fn().mockResolvedValue([]) },
        outboundLoan: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "loan-2",
              code: "DWJ-2",
              disbursedOn: "2026-12-01",
              createdAt: new Date("2026-12-01T00:00:00.000Z"),
              amountYuan: new Prisma.Decimal("500.0000"),
              fundingChannel: "public_cash",
              companyEntityId: null,
              accountId: "acc-cash",
              accountNameSnapshot: "公共现金",
              companyEntity: null,
              counterpartyKey: "person:王包工",
              borrowerKind: "person",
              borrowerNameSnapshot: "王包工",
              borrowerBusinessPartyId: null,
              borrowerUserId: null,
              projectId: null,
              projectNameSnapshot: null,
              expectedRepayOn: null
            }
          ])
        },
        outboundLoanRepayment: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecutionOutboundLoanOffset: { findMany: jest.fn().mockResolvedValue([]) },
        outboundLoanWriteOff: { findMany: jest.fn().mockResolvedValue([]) },
        loanBilateralOffsetRecord: { findMany: jest.fn().mockResolvedValue([]) }
      };

      const normalized = normalizeOutboundLoanOffsetInput(
        {
          counterpartyKey: "person:王包工",
          offsetAmountCents: "30000",
          offsetNote: "拿包工头借款抵劳务公司工程款",
          crossPartyBasis: "包工头书面确认代扣"
        },
        50_000n
      )!;

      await expect(
        prepareOutboundLoanOffsetInTx(tx as never, {
          payment: {
            id: "pr-1",
            code: "FK-001",
            projectId: "proj-1",
            contractId: "c-1",
            contractVersionId: "cv-1"
          },
          debtorCompanyEntityId: "comp-b",
          actorUserId: "u-cashier",
          idempotencyKey: "11111111-1111-4111-8111-111111111111",
          totalAmountCents: 50_000n,
          normalized
        })
      ).rejects.toThrow(new ForbiddenException(CROSS_PARTY_OFFSET_DIRECTOR_ONLY_MESSAGE));
    });

    it("creates inter-entity entries only for cross-company company-channel slices and never leaks password in fingerprint", async () => {
      const createdInterEntities: Array<Record<string, unknown>> = [];
      const createdSlices: Array<Record<string, unknown>> = [];
      const tx = {
        user: { findUnique: jest.fn().mockResolvedValue({ id: "u-dir", isActive: true }) },
        userPosition: {
          findMany: jest.fn().mockResolvedValue([{ positionId: "p1", position: { key: "finance_director" } }])
        },
        position: { findMany: jest.fn().mockResolvedValue([{ id: "p1", key: "finance_director" }]) },
        contract: { findUnique: jest.fn().mockResolvedValue({ id: "c-1", counterparty: "恒泰劳务有限公司" }) },
        contractPartySnapshot: { findMany: jest.fn().mockResolvedValue([]) },
        businessPartyVersion: { findMany: jest.fn().mockResolvedValue([]) },
        outboundLoanDisbursement: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "disb-a",
              code: "DWJ-F1",
              paidOn: "2026-12-01",
              createdAt: new Date("2026-12-01T00:00:00.000Z"),
              amountYuan: new Prisma.Decimal("300.0000"),
              fundingChannel: "company",
              companyEntityId: "comp-a",
              accountId: "acc-a",
              accountNameSnapshot: "甲公司户",
              companyEntity: { id: "comp-a", name: "甲公司" },
              outboundLoan: {
                id: "loan-a",
                code: "DWJ-1",
                counterpartyKey: "other:恒泰劳务有限公司",
                borrowerKind: "other",
                borrowerNameSnapshot: "恒泰劳务有限公司",
                borrowerBusinessPartyId: null,
                borrowerUserId: null,
                projectId: "proj-1",
                projectNameSnapshot: "项目1",
                expectedRepayOn: null
              }
            }
          ])
        },
        outboundLoan: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "loan-cash",
              code: "DWJ-2",
              disbursedOn: "2026-12-02",
              createdAt: new Date("2026-12-02T00:00:00.000Z"),
              amountYuan: new Prisma.Decimal("400.0000"),
              fundingChannel: "public_cash",
              companyEntityId: null,
              accountId: "acc-cash",
              accountNameSnapshot: "公共现金",
              companyEntity: null,
              counterpartyKey: "other:恒泰劳务有限公司",
              borrowerKind: "other",
              borrowerNameSnapshot: "恒泰劳务有限公司",
              borrowerBusinessPartyId: null,
              borrowerUserId: null,
              projectId: null,
              projectNameSnapshot: null,
              expectedRepayOn: null
            }
          ])
        },
        outboundLoanRepayment: { findMany: jest.fn().mockResolvedValue([]) },
        paymentExecutionOutboundLoanOffset: {
          findMany: jest.fn().mockResolvedValue([]),
          create: jest.fn().mockImplementation(async ({ data }) => data)
        },
        outboundLoanWriteOff: { findMany: jest.fn().mockResolvedValue([]) },
        loanBilateralOffsetRecord: { findMany: jest.fn().mockResolvedValue([]) },
        companyEntity: {
          findMany: jest.fn().mockResolvedValue([
            { id: "comp-a", name: "甲公司", unifiedSocialCreditCode: "91440300MA0001A" }
          ])
        },
        interEntityRelationshipEntry: {
          create: jest.fn().mockImplementation(async ({ data }) => {
            createdInterEntities.push(data);
            return data;
          })
        },
        paymentExecutionOutboundLoanOffsetSlice: {
          create: jest.fn().mockImplementation(async ({ data }) => {
            createdSlices.push(data);
            return data;
          })
        }
      };

      const normalized = normalizeOutboundLoanOffsetInput(
        {
          counterpartyKey: "other:恒泰劳务有限公司",
          offsetAmountCents: "50000",
          offsetNote: "FIFO 跨口袋抵扣",
          confirmationPassword: "SuperSecretPassword123!"
        },
        50_000n
      )!;

      const prepared = await prepareOutboundLoanOffsetInTx(tx as never, {
        payment: {
          id: "pr-1",
          code: "FK-001",
          projectId: "proj-1",
          contractId: "c-1",
          contractVersionId: "cv-1"
        },
        debtorCompanyEntityId: "comp-b",
        actorUserId: "u-dir",
        idempotencyKey: "22222222-2222-4222-8222-222222222222",
        totalAmountCents: 50_000n,
        normalized
      });

      expect(prepared.isCrossParty).toBe(false);
      expect(prepared.plan.slices).toHaveLength(2);
      expect(prepared.plan.interEntityObligations).toHaveLength(1);
      expect(prepared.plan.interEntityObligations[0]!.creditorCompanyId).toBe("comp-a");
      expect(prepared.plan.interEntityObligations[0]!.amountCents).toBe("30000");

      const fp1 = outboundLoanOffsetFingerprint({
        paymentRequestId: "pr-1",
        actorUserId: "u-dir",
        idempotencyKey: "22222222-2222-4222-8222-222222222222",
        totalAmountCents: 50_000n,
        cashPaidCents: 0n,
        offsetAmountCents: 50_000n,
        counterpartyKey: "other:恒泰劳务有限公司",
        offsetNote: "FIFO 跨口袋抵扣",
        crossPartyBasis: null,
        crossPartyEvidenceFileId: null
      });
      expect(prepared.payloadFingerprint).toBe(fp1);

      const receipt = await persistOutboundLoanOffsetInTx(tx as never, {
        execution: {
          id: "exec-1",
          paidAt: new Date("2026-12-10T00:00:00.000Z"),
          companyEntityIdSnapshot: "comp-b",
          companyEntityNameSnapshot: "乙公司",
          companyEntityCreditCodeSnapshot: "91440300MA0002B"
        },
        payment: {
          id: "pr-1",
          code: "FK-001",
          projectId: "proj-1",
          contractId: "c-1",
          contractVersionId: "cv-1"
        },
        actorUserId: "u-dir",
        idempotencyKey: "22222222-2222-4222-8222-222222222222",
        prepared
      });

      expect(createdInterEntities).toHaveLength(1);
      expect(createdInterEntities[0]!.entryKind).toBe("outbound_loan_offset");
      expect(createdInterEntities[0]!.originalDebtorCompanyId).toBe("comp-b");
      expect(createdInterEntities[0]!.creditorCompanyId).toBe("comp-a");
      expect(createdInterEntities[0]!.amountCents).toBe(30_000n);

      expect(createdSlices).toHaveLength(2);
      expect(createdSlices[0]!.interEntityEntryId).toBe(createdInterEntities[0]!.id);
      expect(createdSlices[1]!.fundingChannel).toBe("public_cash");
      expect(createdSlices[1]!.interEntityEntryId).toBeNull();
      expect(receipt.interEntityEntryIds).toEqual([createdInterEntities[0]!.id]);
    });
  });

  describe("reverseOutboundLoanOffsetInTx", () => {
    it("reverses confirmed offset and emits matching outbound_loan_offset_reversal inter-entity entry", async () => {
      const updatedArgs: Array<Record<string, unknown>> = [];
      const createdReversals: Array<Record<string, unknown>> = [];
      const tx = {
        paymentExecutionOutboundLoanOffset: {
          findUnique: jest.fn().mockResolvedValue({
            id: "off-1",
            code: "HTDK-20261210-ABCD",
            counterpartyKey: "other:恒泰劳务有限公司",
            cashPaidCents: 60_000n,
            offsetAmountCents: 40_000n,
            status: "confirmed"
          }),
          update: jest.fn().mockImplementation(async (args) => {
            updatedArgs.push(args);
            return args.data;
          })
        },
        interEntityRelationshipEntry: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: "ier-root-1",
              originalDebtorCompanyId: "comp-b",
              creditorCompanyId: "comp-a",
              approvedPayerCompanyId: "comp-b",
              debtorSnapshot: { companyEntityId: "comp-b", name: "乙公司" },
              creditorSnapshot: { companyEntityId: "comp-a", name: "甲公司" },
              approvedPayerSnapshot: { companyEntityId: "comp-b", name: "乙公司" },
              amountCents: 40_000n,
              currencyCode: "CNY",
              projectId: "proj-1",
              contractId: "c-1",
              contractVersionId: "cv-1",
              sourceAllocationCount: 1
            }
          ]),
          create: jest.fn().mockImplementation(async ({ data }) => {
            createdReversals.push(data);
            return data;
          })
        }
      };

      const reversedAt = new Date("2026-12-12T08:00:00.000Z");
      const res = await reverseOutboundLoanOffsetInTx(tx as never, {
        executionId: "exec-1",
        correctionId: "corr-1",
        correctionReason: "抵扣金额核减冲销",
        actorUserId: "u-dir",
        reversedAt
      });

      expect(res).toMatchObject({
        offsetId: "off-1",
        cashPaidCents: 60_000n,
        offsetAmountCents: 40_000n
      });
      expect(updatedArgs[0]).toMatchObject({
        where: { id: "off-1" },
        data: {
          status: "reversed",
          reversedByUserId: "u-dir",
          reversedAt,
          reversalIdempotencyKey: "payment-correction-offset-rev:corr-1"
        }
      });
      expect(createdReversals).toHaveLength(1);
      expect(createdReversals[0]).toMatchObject({
        entryKind: "outbound_loan_offset_reversal",
        direction: "decrease",
        status: "confirmed",
        adjustsEntryId: "ier-root-1",
        paymentExecutionId: null,
        originalDebtorCompanyId: "comp-b",
        creditorCompanyId: "comp-a",
        amountCents: 40_000n,
        sourceType: "outbound_loan_offset_reversal",
        sourceAggregateId: "off-1"
      });
    });
  });

  describe("PaymentExecutionOperatingSourceAdapter with outboundLoanOffset", () => {
    const adapter = new PaymentExecutionOperatingSourceAdapter();
    const baseSnapshot = {
      projectId: "proj-1",
      sourceType: "payment_execution",
      sourceBusinessId: "exec-1",
      sourceBusinessCode: "FK-1/实付/exec-1",
      sourceVersion: 1,
      status: "confirmed" as const
    };

    it("emits full payable_decrease and cash-only :funds/:proxy for mixed offset", () => {
      const fact = adapter.toOperatingFactInput({
        ...baseSnapshot,
        sourceSnapshot: {
          paidAt: "2026-12-10T00:00:00.000Z",
          confirmedAt: "2026-12-10T01:00:00.000Z",
          operatingLedgerEffectiveDate: "2026-10-01T00:00:00.000Z",
          amountCents: "100000",
          executedByUserId: "u-cashier",
          voucherFileId: null,
          debtorType: "our_company",
          debtorId: "comp-b",
          approvedPayerType: "our_company",
          approvedPayerId: "comp-b",
          actualPayerType: "our_company",
          actualPayerId: "comp-c",
          payeeVersionId: "bpv-1",
          payableAllocations: [{ sourceId: "sett-1", amountCents: "100000" }],
          registeredFunding: { openingTreatment: "not_included" },
          outboundLoanOffset: {
            id: "off-1",
            counterpartyKey: "other:供应商",
            cashPaidCents: "60000",
            offsetAmountCents: "40000",
            status: "confirmed"
          },
          affiliate: {
            assignmentId: "aff-1",
            businessPartyVersionId: "bpv-aff",
            name: "施工企业"
          }
        }
      });

      expect(fact.input.amountCents).toBe(100_000n);
      expect(fact.input.impacts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ impactKind: "payable_decrease", amountCents: 100_000n }),
          expect.objectContaining({ impactKind: "company_project_funds_decrease", amountCents: 60_000n }),
          expect.objectContaining({ impactKind: "inter_subject_balance_increase", amountCents: 60_000n })
        ])
      );
    });

    it("omits :funds and :proxy and allows null voucherFileId for 0-cash full offset", () => {
      const fact = adapter.toOperatingFactInput({
        ...baseSnapshot,
        sourceSnapshot: {
          paidAt: "2026-12-10T00:00:00.000Z",
          confirmedAt: "2026-12-10T01:00:00.000Z",
          operatingLedgerEffectiveDate: "2026-10-01T00:00:00.000Z",
          amountCents: "100000",
          executedByUserId: "u-cashier",
          voucherFileId: null,
          debtorType: "our_company",
          debtorId: "comp-b",
          approvedPayerType: "our_company",
          approvedPayerId: "comp-b",
          actualPayerType: "our_company",
          actualPayerId: "comp-b",
          payeeVersionId: "bpv-1",
          payableAllocations: [{ sourceId: "sett-1", amountCents: "100000" }],
          outboundLoanOffset: {
            id: "off-1",
            counterpartyKey: "other:供应商",
            cashPaidCents: "0",
            offsetAmountCents: "100000",
            status: "confirmed"
          },
          affiliate: {
            assignmentId: "aff-1",
            businessPartyVersionId: "bpv-aff",
            name: "施工企业"
          }
        }
      });

      expect(fact.input.amountCents).toBe(100_000n);
      expect(fact.input.impacts).toHaveLength(1);
      expect(fact.input.impacts[0]!.impactKind).toBe("payable_decrease");
      expect(fact.input.impacts[0]!.amountCents).toBe(100_000n);
      expect(fact.input.basisSnapshot).toMatchObject({
        authority: "outbound_loan_full_offset",
        voucherFileId: null,
        voucherPending: false
      });
    });
  });

  describe("PaymentController outboundLoanOffsetOptions wiring", () => {
    it("guards GET :paymentRequestId/outbound-loan-offset-options with scoped finance/comprehensive positions", () => {
      expect(
        Reflect.getMetadata(
          REQUIRED_POSITIONS_KEY,
          PaymentController.prototype.outboundLoanOffsetOptions
        )
      ).toEqual(["finance_staff", "finance_director", "comprehensive_director"]);
    });

    it("blocks #682 Option A and v2 takeover-root upward contracts in getOutboundLoanOffsetOptions", async () => {
      const upwardDraft = {
        historicalTakeover: true,
        relationship: "upward",
        simpleTakeover: { entry: "simple_takeover" },
        historicalUpwardAuthority: {
          companyEntityId: "comp-b",
          companyEntityVersionId: "comp-v1",
          companyName: "乙公司",
          affiliate: { assignmentId: "aff-1", businessPartyVersionId: "bp-v1", name: "施工企业甲" }
        }
      };

      const makeTx = (draftData: unknown, takeoverRoot?: unknown) =>
        ({
          user: { findUnique: jest.fn().mockResolvedValue({ id: "u-1", isActive: true }) },
          userPosition: {
            findMany: jest.fn().mockResolvedValue([
              { positionId: "pos-1", position: { key: "finance_director" } }
            ])
          },
          position: {
            findMany: jest.fn().mockResolvedValue([{ id: "pos-1", key: "finance_director" }])
          },
          projectMember: { findMany: jest.fn().mockResolvedValue([]) },
          paymentRequest: {
            findFirst: jest.fn().mockResolvedValue({
              id: "pr-up-1",
              code: "FK-UP-001",
              projectId: "proj-1",
              contractId: "c-up-1",
              contractVersionId: "cv-up-2",
              paymentSubjectType: "our_company",
              status: "approved_pending_payment",
              requestedAmountCents: 500_000n,
              approvedAmountCents: 500_000n,
              paidAmountCents: 0n,
              remainingWithdrawnCents: null
            })
          },
          contractVersion: {
            findUnique: jest.fn().mockResolvedValue({
              signingSubjectType: "our_company",
              draftData,
              companyEntityIdSnapshot: "comp-b",
              companyEntityNameSnapshot: "乙公司"
            }),
            findMany: jest.fn().mockResolvedValue(
              takeoverRoot ? [{ id: "cv-up-1", draftData: takeoverRoot }] : []
            )
          },
          contractTakeover: {
            findMany: jest.fn().mockResolvedValue(
              takeoverRoot ? [{ contractId: "c-up-1", contractVersionId: "cv-up-1" }] : []
            )
          }
        }) as never;

      await expect(
        getOutboundLoanOffsetOptions(makeTx(upwardDraft), "pr-up-1", "u-1")
      ).rejects.toThrow("对上合同为施工企业向我方拨款合同，不支持下游付款或资金计划业务");

      await expect(
        getOutboundLoanOffsetOptions(makeTx({}, upwardDraft), "pr-up-1", "u-1")
      ).rejects.toThrow("对上合同为施工企业向我方拨款合同，不支持下游付款或资金计划业务");
    });
  });
});
