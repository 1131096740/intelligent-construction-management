import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { ContractOperatingSourceAdapter } from "../contract/contract-operating-source.adapter";
import { ExpenseClaimApprovalOperatingSourceAdapter } from "../expense-claim/expense-claim-operating-source.adapter";
import { syntheticOperatingWrite } from "./operating-precision.persistence.test-support";

import {
  OperatingLedgerService,
  translateOperatingLedgerWriteConstraint
} from "./operating-ledger.service";

describe("OperatingLedgerService", () => {
  const previousWriteSecret = process.env.OPERATING_LEDGER_DB_WRITE_SECRET;

  beforeAll(() => {
    process.env.OPERATING_LEDGER_DB_WRITE_SECRET = "unit-test-operating-ledger-secret";
  });

  afterAll(() => {
    if (previousWriteSecret === undefined) {
      delete process.env.OPERATING_LEDGER_DB_WRITE_SECRET;
    } else {
      process.env.OPERATING_LEDGER_DB_WRITE_SECRET = previousWriteSecret;
    }
  });

  it.each([
    new Prisma.PrismaClientKnownRequestError("Raw query failed", {
      code: "P2010",
      clientVersion: "5.22.0",
      meta: { code: "40001", database_error: "SQLSTATE 40001" }
    }),
    { code: "40001" }
  ])("maps an operating-ledger serialization failure to HTTP 409", async (error) => {
    await expect(
      translateOperatingLedgerWriteConstraint(Promise.reject(error))
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it("does not map operating-ledger deadlocks as serialization failures", async () => {
    const error = { code: "40P01" };
    await expect(
      translateOperatingLedgerWriteConstraint(Promise.reject(error))
    ).rejects.toBe(error);
  });

  it("does not map an ambiguous Prisma P2034 as a serialization failure", async () => {
    const error = new Prisma.PrismaClientKnownRequestError("Transaction failed", {
      code: "P2034",
      clientVersion: "5.22.0"
    });
    await expect(
      translateOperatingLedgerWriteConstraint(Promise.reject(error))
    ).rejects.toBe(error);
  });

  it("requires project finance permission before appending a formal fact", async () => {
    const prisma = createPrismaMock({
      user: { id: "actor-1", isActive: true },
      projectMembers: [{ positionKey: "project_manager" }],
      project: projectRecord()
    });
    const service = new OperatingLedgerService(prisma as never);

    await expect(service.appendFromSource(baseInput(), "actor-1"))
      .rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.operatingFact.create).not.toHaveBeenCalled();
  });

  it("still requires a participating company on the legacy payment source date", async () => {
    const prisma = createPrismaMock({
      user: { id: "actor-1", isActive: true }, projectMembers: [{ positionKey: "finance_staff" }],
      project: projectRecord(), assignment: assignmentRecord()
    });
    prisma.projectParticipatingCompany.findFirst.mockResolvedValue(null);
    const service = new OperatingLedgerService(prisma as never);
    const input = baseInput();
    await expect(service.appendFromSource({
      ...input, sourceType: "payment_execution", factKind: "downstream_payment",
      subjects: { actualPayer: { kind: "participating_company", id: "company-1" },
        payee: { kind: "downstream_counterparty", id: "counterparty-version-1" } }
    }, "actor-1")).rejects.toThrow("未在本项目事实日参与");
    expect(prisma.projectParticipatingCompany.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        projectId: input.projectId,
        AND: expect.arrayContaining([{ effectiveFrom: { lte: input.occurredAt } }])
      })
    }));
    expect(prisma.operatingFact.create).not.toHaveBeenCalled();
  });

  it("refuses a public-cash payment before registered funding has been installed", async () => {
    const prisma = createPrismaMock({
      user: { id: "actor-1", isActive: true }, projectMembers: [{ positionKey: "finance_staff" }],
      project: projectRecord(), assignment: assignmentRecord()
    });
    const service = new OperatingLedgerService(prisma as never);
    await expect(service.appendFromSource({
      ...baseInput(), sourceType: "payment_execution", factKind: "downstream_payment",
      subjects: { actualPayer: { kind: "public_cash", id: "public_cash" },
        payee: { kind: "downstream_counterparty", id: "counterparty-version-1" } }
    }, "actor-1")).rejects.toThrow("公共现金经营后果必须关联同一正式实付");
    expect(prisma.operatingFact.create).not.toHaveBeenCalled();
  });

  it("requires the registered expense execution, claim and public cash account to match the ledger payment", async () => {
    const prisma = createPrismaMock({
      user: { id: "actor-1", isActive: true }, projectMembers: [{ positionKey: "finance_staff" }],
      project: projectRecord(), assignment: assignmentRecord(), persistControlledRows: true
    });
    const base = baseInput();
    const payer = { kind: "public_cash", id: "public_cash" } as const;
    const input = {
      ...base, sourceType: "expense_claim_payment_execution", sourceBusinessId: "expense-payment-1",
      factKind: "downstream_payment" as const,
      subjects: { actualPayer: payer, payee: { kind: "downstream_counterparty" as const, id: "counterparty-version-1" } },
      impacts: [{
        idempotencyKey: "expense-payment-1:funds", sourceImpactKey: "public_cash_funds_decrease",
        impactKind: "public_cash_funds_decrease" as const, amountCents: base.amountCents,
        direction: "decrease" as const, subjectRole: "actual_payer" as const, subject: payer
      }]
    };
    const funding = {
      actualPayerCompanyId: null, actualPayerName: "公共现金", originalDebtorCompanyId: "company-1",
      projectId: input.projectId, actorUserId: input.confirmedByUserId, amountCents: input.amountCents, paidAt: input.occurredAt,
      account: { kind: "public_cash", scopeKey: "public_cash", companyEntityId: null },
      expenseExecution: { id: input.sourceBusinessId, expenseClaimId: "expense-1", amountCents: input.amountCents,
        paidAt: input.occurredAt, createdAt: input.confirmedAt, recordedByUserId: input.confirmedByUserId }
    };
    const findFunding = jest.fn()
      .mockResolvedValueOnce({ ...funding, projectId: "another-project" })
      .mockResolvedValue(funding);
    const tx = { ...prisma,
      registeredOperationalPayment: { findUnique: findFunding },
      expenseClaim: { findUnique: jest.fn().mockResolvedValue({
        projectId: input.projectId, companyEntityId: "company-1", claimType: "reimbursement"
      }) }
    } as never;
    const service = new OperatingLedgerService(prisma as never);
    await expect(service.appendFromSourceInTransaction(tx, input, "actor-1")).rejects.toThrow("公共现金经营后果必须关联同一正式实付");
    await expect(service.appendFromSourceInTransaction(tx, input, "actor-1")).resolves.toMatchObject({ created: true });
    expect(findFunding).toHaveBeenCalledWith(expect.objectContaining({ where: { expenseExecutionId: "expense-payment-1" } }));
  });

  it("只在末次确认的受控成本入口写账，不查询经营整行或调用通用写函数", async () => {
    const prisma = createPrismaMock({ user: { id: "actor-1", isActive: true }, projectMembers: [{ positionKey: "finance_staff" }],
      project: projectRecord(), assignment: assignmentRecord() });
    const scoped = jest.fn(async (parts: TemplateStringsArray, ...args: unknown[]) => {
      expect(parts.join("?")).toContain("jg_post_contract_work_completion_cost_v1");
      const fact = JSON.parse(String(args[0]));
      const impact = JSON.parse(String(args[1]));
      expect(fact).toMatchObject({ sourceType: "contract_work_completion", sourceBusinessId: "fact-1", amountYuan: "0.0123" });
      expect(impact).toMatchObject({ factId: fact.id, impactKind: "confirmed_cost", amountYuan: "0.0123" });
      return [{ id: fact.id, projectId: "project-1", sourceType: fact.sourceType, sourceBusinessId: "fact-1", impactId: "impact-1" }];
    });
    const tx = { ...prisma, $queryRaw: scoped } as never;
    const service = new OperatingLedgerService(prisma as never);
    const input = { ...baseInput(), sourceType: "contract_work_completion", sourceBusinessId: "fact-1",
      idempotencyKey: "contract_work_completion:fact-1", factKind: "expense", direction: "neutral",
      numericProtocolVersion: 2, amountCents: null, amountYuan: "0.0123",
      sourceSnapshot: { numericFacts: { protocolVersion: 2, amountState: "known", amountYuan: "0.0123" } },
      subjects: { debtor: { kind: "construction_enterprise", id: "affiliate-version-1" },
        costBearingCompany: { kind: "construction_enterprise", id: "affiliate-version-1" },
        creditor: { kind: "downstream_counterparty", id: "counterparty-version-1" } },
      impacts: [{ idempotencyKey: "contract_work_completion:fact-1:confirmed_cost", sourceImpactKey: "confirmed_cost",
        impactKind: "confirmed_cost", amountCents: null, numericProtocolVersion: 2, amountYuan: "0.0123",
        direction: "increase", subjectRole: "debtor", subject: { kind: "construction_enterprise", id: "affiliate-version-1" },
        costCategoryCode: "other_project_cost" }] } as const;
    await expect(service.appendConfirmedSourceInTransaction(tx, input as never, "actor-1"))
      .resolves.toMatchObject({ created: true, impactIds: ["impact-1"] });
    expect(scoped).toHaveBeenCalledTimes(1);
    expect(prisma.operatingFact.findUnique).not.toHaveBeenCalled();
    expect(prisma.operatingImpactEntry.findUnique).not.toHaveBeenCalled();
    await expect(service.replayFromSourceInTransaction(tx, input as never, "actor-1")).rejects.toBeInstanceOf(ForbiddenException);
    expect(scoped).toHaveBeenCalledTimes(1);
  });

  it("经公开经营写入与读取保留合同承诺1.5340元，事实及影响均不冒充分", async () => {
    const prisma = createPrismaMock({ user: { id: "actor-1", isActive: true }, projectMembers: [{ positionKey: "finance_staff" }], project: projectRecord(), assignment: assignmentRecord(), persistControlledRows: true });
    const service = new OperatingLedgerService(prisma as never);
    const input = { ...baseInput(), sourceType: "contract_version", sourceBusinessId: "contract-version-precision", sourceBusinessCode: "HT-PRECISION", factKind: "downstream_contract", direction: "neutral", numericProtocolVersion: 2, amountCents: null, amountYuan: "1.5340", sourceSnapshot: { numericFacts: { protocolVersion: 2, amountState: "known", amountYuan: "1.5340" } }, subjects: { debtor: { kind: "participating_company", id: "company-1" }, creditor: { kind: "downstream_counterparty", id: "counterparty-version-1" } }, impacts: [{ idempotencyKey: "precision-commitment", sourceImpactKey: "contract_commitment_reference", impactKind: "contract_commitment_reference", numericProtocolVersion: 2, amountCents: null, amountYuan: "1.5340", direction: "increase", subjectRole: "debtor", subject: { kind: "participating_company", id: "company-1" } }] };
    await service.appendFromSource(input as never, "actor-1");
    const read = await new OperatingLedgerService(prisma as never).readFacts("project-1", "actor-1") as unknown as Array<{ numericProtocolVersion: number; amountCents: bigint | null; amountYuan: Prisma.Decimal | null; impacts: Array<{ numericProtocolVersion: number; amountCents: bigint | null; amountYuan: Prisma.Decimal | null }> }>;
    expect(read).toHaveLength(1);
    expect(read[0]).toMatchObject({ numericProtocolVersion: 2, amountCents: null });
    expect(read[0].amountYuan?.toFixed(4)).toBe("1.5340");
    expect(read[0].impacts).toHaveLength(1);
    expect(read[0].impacts[0]).toMatchObject({ numericProtocolVersion: 2, amountCents: null });
    expect(read[0].impacts[0].amountYuan?.toFixed(4)).toBe("1.5340");
  });

  it("keeps an exact signed-settlement cost with zero cumulative payable delta and refuses a forged delta", async () => {
    const prisma = createPrismaMock({ user: { id: "actor-1", isActive: true },
      projectMembers: [{ positionKey: "finance_staff" }], project: projectRecord(),
      assignment: assignmentRecord(), persistControlledRows: true });
    const service = new OperatingLedgerService(prisma as never);
    const debtor = { kind: "participating_company", id: "company-1" };
    const operatingNumericFacts = { protocolVersion: 2, cumulativeBeforeYuan: "1.0100",
      cumulativeAfterYuan: "1.0050", payableDeltaCents: "0" };
    const input = {
      ...baseInput(),
      sourceType: "signed_contract_settlement", sourceBusinessId: "signed-settlement-1",
      factKind: "downstream_settlement", direction: "neutral", numericProtocolVersion: 2,
      amountCents: null, amountYuan: "0.0050",
      sourceSnapshot: { formalStatus: "confirmed", contractKind: "downstream",
        relationship: "inside", signedAmountYuan: "-0.0050", operatingNumericFacts },
      subjects: { debtor, creditor: { kind: "downstream_counterparty", id: "counterparty-version-1" } },
      impacts: [{ idempotencyKey: "signed-settlement-1:confirmed_cost", sourceImpactKey: "confirmed_cost",
        impactKind: "confirmed_cost", direction: "decrease", subjectRole: "debtor", subject: debtor,
        costCategoryCode: "crew_and_labor", numericProtocolVersion: 2, amountCents: null, amountYuan: "0.0050" }]
    } as const;
    const wrongDelta = { ...input, sourceSnapshot: { ...input.sourceSnapshot,
      operatingNumericFacts: { ...operatingNumericFacts, payableDeltaCents: "-1" } } };
    await expect(service.appendFromSource(wrongDelta as never, "actor-1")).rejects.toThrow("冻结的累计付款口径不一致");
    expect(prisma.$queryRaw).not.toHaveBeenCalled();

    await expect(service.appendFromSource(input as never, "actor-1")).resolves.toMatchObject({ created: true });
    await expect(service.appendFromSource(input as never, "actor-1")).resolves.toMatchObject({ created: false });
    const [fact] = await service.readFacts("project-1", "actor-1");
    expect(fact).toMatchObject({ numericProtocolVersion: 2, amountCents: null });
    expect(fact.impacts).toHaveLength(1);
    expect(fact.impacts[0]).toMatchObject({ numericProtocolVersion: 2, amountCents: null, direction: "decrease" });
    expect(fact.impacts[0].amountYuan?.toFixed(4)).toBe("0.0050");
  });

  it("公开持久化重读区分待确定合同总价与已知零元，重放不互换", async () => {
    for (const amountYuan of [null, "0.0000"]) {
      const prisma = createPrismaMock({ user: { id: "actor-1", isActive: true }, projectMembers: [{ positionKey: "finance_staff" }], project: projectRecord(), assignment: assignmentRecord(), persistControlledRows: true });
      const input = { ...baseInput(), sourceType: "contract_version", sourceBusinessId: "contract-version-unknown", factKind: "downstream_contract", direction: "neutral", numericProtocolVersion: 2, amountCents: null, amountYuan, subjects: { debtor: { kind: "participating_company", id: "company-1" }, creditor: { kind: "downstream_counterparty", id: "counterparty-version-1" } }, impacts: [{ idempotencyKey: "unknown-commitment", sourceImpactKey: "contract_commitment_reference", impactKind: "contract_commitment_reference", numericProtocolVersion: 2, amountCents: null, amountYuan, direction: amountYuan === null ? "notice" : "increase", subjectRole: "debtor", subject: { kind: "participating_company", id: "company-1" } }] };
      await new OperatingLedgerService(prisma as never).appendFromSource(input as never, "actor-1");
      const reader = new OperatingLedgerService(prisma as never);
      await reader.appendFromSource(input as never, "actor-1");
      const read = await reader.readFacts("project-1", "actor-1");
      expect(read).toHaveLength(1);
      expect(read[0].amountCents).toBeNull();
      expect(read[0].amountYuan === null ? null : read[0].amountYuan.toFixed(4)).toBe(amountYuan);
      expect(read[0].sourceSnapshot).toMatchObject({ numericFacts: { protocolVersion: 2, amountState: amountYuan === null ? "unknown" : "known", amountYuan } });
      expect(read[0].impacts[0].amountYuan === null ? null : read[0].impacts[0].amountYuan.toFixed(4)).toBe(amountYuan);
      const otherAmount = amountYuan === null ? "0.0000" : null;
      await expect(reader.appendFromSource({ ...input, amountYuan: otherAmount, impacts: [{ ...input.impacts[0], amountYuan: otherAmount }] } as never, "actor-1")).rejects.toBeInstanceOf(BadRequestException);
    }
  });

  it("拒绝把待确定合同承诺写成已知零元影响", async () => {
    const prisma = createPrismaMock({ user: { id: "actor-1", isActive: true }, projectMembers: [{ positionKey: "finance_staff" }], project: projectRecord(), assignment: assignmentRecord(), persistControlledRows: true });
    const input = { ...baseInput(), sourceType: "contract_version", sourceBusinessId: "contract-version-mismatch", factKind: "downstream_contract", direction: "neutral", numericProtocolVersion: 2, amountCents: null, amountYuan: null, subjects: { debtor: { kind: "participating_company", id: "company-1" }, creditor: { kind: "downstream_counterparty", id: "counterparty-version-1" } }, impacts: [{ idempotencyKey: "mismatch-commitment", sourceImpactKey: "contract_commitment_reference", impactKind: "contract_commitment_reference", numericProtocolVersion: 2, amountCents: null, amountYuan: "0.0000", direction: "increase", subjectRole: "debtor", subject: { kind: "participating_company", id: "company-1" } }] };
    const service = new OperatingLedgerService(prisma as never);
    await expect(service.appendFromSource(input as never, "actor-1")).rejects.toBeInstanceOf(BadRequestException);
    expect(await service.readFacts("project-1", "actor-1")).toEqual([]);
  });

  it("公开合同适配和经营写入保留前版净减少0.0050元", async () => {
    const prisma = createPrismaMock({ user: { id: "actor-1", isActive: true }, projectMembers: [{ positionKey: "finance_staff" }], project: projectRecord(), assignment: assignmentRecord(), persistControlledRows: true });
    const source = { projectId: "project-1", sourceType: "contract_version", sourceBusinessId: "contract-version-decrease", sourceBusinessCode: "HT-DEC", sourceVersion: 2, status: "confirmed" as const, sourceSnapshot: { numericProtocolVersion: 2, commitmentDeltaYuan: "-0.0050", amountNature: "fixed", signingSubjectType: "our_company", companyEntityVersionId: "company-1", counterpartyVersionId: "counterparty-version-1", occurredAt: "2026-08-14T00:00:00.000Z", confirmedAt: "2026-08-14T01:00:00.000Z", confirmedByUserId: "actor-1", operatingLedgerEffectiveDate: "2026-08-01T00:00:00.000Z", affiliate: { assignmentId: "assignment-1", businessPartyVersionId: "affiliate-version-1", name: "施工企业", creditCode: "91110000000000000A" } } };
    const { input } = new ContractOperatingSourceAdapter().toOperatingFactInput(source);
    await new OperatingLedgerService(prisma as never).appendFromSource(input, "actor-1");
    const read = await new OperatingLedgerService(prisma as never).readFacts("project-1", "actor-1");
    expect(read[0].amountCents).toBeNull();
    expect(read[0].amountYuan?.toFixed(4)).toBe("0.0050");
    expect(read[0].impacts[0].direction).toBe("decrease");
    expect(read[0].impacts[0].amountYuan?.toFixed(4)).toBe("0.0050");
  });

  it("writes one fact with multiple impact keys and replays the same source idempotently", async () => {
    const prisma = createPrismaMock({
      user: { id: "actor-1", isActive: true },
      projectMembers: [{ positionKey: "finance_staff" }],
      project: projectRecord(),
      assignment: assignmentRecord(),
      existingFact: null
    });
    const service = new OperatingLedgerService(prisma as never);

    const first = await service.appendFromSource(baseInput(), "actor-1");
    const replay = await service.appendFromSource(
      {
        ...baseInput(),
        idempotencyKey: "replay-request",
        impacts: [
          ...baseInput().impacts,
          {
            idempotencyKey: "impact-payable",
            sourceImpactKey: "payable",
            impactKind: "payable_increase",
            amountCents: 1000n,
            direction: "increase",
            subjectRole: "debtor",
            subject: { kind: "construction_enterprise", id: "affiliate-version-1" }
          }
        ]
      },
      "actor-1"
    );

    expect(first.id).toBe(replay.id);
    expect(prisma.operatingFact.create).not.toHaveBeenCalled();
    expect(prisma.operatingImpactEntry.create).not.toHaveBeenCalled();
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(3);
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
  });

  it("routes new formal facts and impacts through controlled database write functions", async () => {
    const prisma = createPrismaMock({
      user: { id: "actor-1", isActive: true },
      projectMembers: [{ positionKey: "finance_staff" }],
      project: projectRecord(),
      assignment: assignmentRecord()
    });
    const service = new OperatingLedgerService(prisma as never);

    await service.appendFromSource(baseInput(), "actor-1");

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
    expect(prisma.operatingFact.create).not.toHaveBeenCalled();
    expect(prisma.operatingImpactEntry.create).not.toHaveBeenCalled();
  });

  it("retains every guarded write across a 20-impact source envelope without extra project-close queries", async () => {
    const prisma = createPrismaMock({
      user: { id: "actor-1", isActive: true },
      projectMembers: [{ positionKey: "finance_staff" }],
      project: projectRecord(), assignment: assignmentRecord()
    });
    const input = baseInput();
    input.impacts = Array.from({ length: 20 }, (_, index) => ({
      ...input.impacts[0]!, sourceImpactKey: `cost-${index}`, idempotencyKey: `cost-${index}`
    }));
    const result = await new OperatingLedgerService(prisma as never).appendFromSource(input, "actor-1");
    expect(result.impactIds).toHaveLength(20);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(21);
    expect(prisma.operatingImpactEntry.findUnique).toHaveBeenCalledTimes(20);
  });

  it("keeps the original fact and rejects a correction that crosses projects", async () => {
    const prisma = createPrismaMock({
      user: { id: "actor-1", isActive: true },
      projectMembers: [{ positionKey: "finance_staff" }],
      project: projectRecord("project-2"),
      originalFact: { id: "fact-1", projectId: "project-1" }
    });
    const service = new OperatingLedgerService(prisma as never);

    await expect(
      service.appendCorrection(
        { ...baseInput("project-2"), adjustsFactId: "fact-1" },
        "actor-1"
      )
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.operatingFact.update).not.toHaveBeenCalled();
    expect(prisma.operatingFact.delete).not.toHaveBeenCalled();
  });

  it("binds the confirmed user to the authorized finance actor", async () => {
    const prisma = createPrismaMock({
      user: { id: "actor-1", isActive: true },
      projectMembers: [{ positionKey: "finance_staff" }],
      project: projectRecord(),
      assignment: assignmentRecord()
    });
    const service = new OperatingLedgerService(prisma as never);

    await expect(
      service.appendFromSource({ ...baseInput(), confirmedByUserId: "other-user" }, "actor-1")
    ).rejects.toThrow("正式确认人必须是当前财务操作人");
    expect(prisma.operatingFact.create).not.toHaveBeenCalled();
  });

  it("accepts the frozen source confirmer without granting that domain actor finance access", async () => {
    const prisma = createPrismaMock({
      user: { id: "contract-director", isActive: true },
      projectMembers: [{ positionKey: "contract_director" }],
      project: projectRecord(),
      assignment: assignmentRecord()
    });
    const service = new OperatingLedgerService(prisma as never);
    const input = {
      ...baseInput(),
      confirmedByUserId: "contract-director",
      factKind: "downstream_settlement" as const,
      subjects: {
        debtor: {
          kind: "construction_enterprise" as const,
          id: "affiliate-version-1"
        },
        creditor: {
          kind: "downstream_counterparty" as const,
          id: "counterparty-version-1"
        }
      }
    };

    await expect(
      service.appendConfirmedSourceInTransaction(
        prisma as never,
        input,
        "contract-director"
      )
    ).resolves.toEqual(expect.objectContaining({ created: true }));
  });

  it("does not let a C-level fact create formal impacts", async () => {
    const prisma = createPrismaMock({
      user: { id: "actor-1", isActive: true },
      projectMembers: [{ positionKey: "finance_staff" }],
      project: projectRecord(),
      assignment: assignmentRecord()
    });
    const service = new OperatingLedgerService(prisma as never);

    await expect(
      service.appendFromSource(
        {
          ...baseInput(),
          factKind: "historical_gap",
          evidenceLevel: "C",
          impacts: [{ ...baseInput().impacts[0]!, impactKind: "confirmed_cost" }]
        },
        "actor-1"
      )
    ).rejects.toThrow("C级证据只能登记缺口提示");
    expect(prisma.operatingFact.create).not.toHaveBeenCalled();
  });

  it("allows only wage_statement_version project wage to omit a single payee", async () => {
    const prisma = createPrismaMock({
      user: { id: "actor-1", isActive: true },
      projectMembers: [{ positionKey: "finance_staff" }],
      project: projectRecord(),
      assignment: assignmentRecord()
    });
    const service = new OperatingLedgerService(prisma as never);
    const wage = {
      ...baseInput(),
      sourceType: "wage_statement_version",
      sourceBusinessId: "version-1:project-1",
      sourceBusinessCode: "工资承担单第 1 版/项目 project-1",
      idempotencyKey: "wage-statement-version:version-1:project-1",
      factKind: "project_wage" as const,
      direction: "neutral" as const,
      subjects: {
        debtor: { kind: "participating_company" as const, id: "company-1" },
        costBearingCompany: { kind: "participating_company" as const, id: "company-1" }
      }
    };

    await expect(service.appendConfirmedSourceInTransaction(prisma as never, wage, "actor-1"))
      .resolves.toEqual(expect.objectContaining({ created: true }));

    await expect(
      service.appendConfirmedSourceInTransaction(
        prisma as never,
        { ...wage, sourceType: "expense_claim", sourceBusinessId: "wage-like-expense" },
        "actor-1"
      )
    ).rejects.toThrow("事实种类project_wage必须填写payee主体");
  });

  it("retains the original cost and payable with an explicitly pending bearing company", async () => {
    const prisma = pendingExpensePrisma();
    const service = new OperatingLedgerService(prisma as never);
    const input = pendingExpenseInput();

    await expect(service.appendConfirmedSourceInTransaction(prisma as never, input, "actor-1"))
      .resolves.toEqual(expect.objectContaining({ created: true }));
    expect(prisma.expenseClaim.findFirst).toHaveBeenCalledWith({ where: expect.objectContaining({
      id: input.sourceBusinessId, projectId: input.projectId, approvedAt: input.occurredAt, requestedAmountCents: 800n,
      voidedAt: null, actualPurchaseBatchId: null,
      costBearingCompanySpecified: true, costBearingCompanyEntityId: null
    }), select: { approvalInstanceId: true } });
    expect(prisma.approvalInstance.findFirst).toHaveBeenCalledWith({ where: {
      id: "round-1", businessType: "expense_claim", businessId: input.sourceBusinessId, flowType: "expense_claim.approve", status: "approved"
    }, select: { id: true } });
    expect(prisma.approvalActionLog.findFirst).toHaveBeenCalledWith({ where: {
      approvalInstanceId: "round-1", action: "approve", actorUserId: "actor-1", createdAt: input.confirmedAt
    }, select: { id: true } });
    const writes = prisma.$queryRaw.mock.calls.map(([sql]: [Prisma.Sql]) => syntheticOperatingWrite(sql));
    expect(writes.map(write => write.row)).toEqual([
      expect.objectContaining({ amountCents: 800n, costBearingCompanySubjectId: null, entryKind: "original" }),
      expect.objectContaining({ impactKind: "confirmed_cost", amountCents: 800n, subjectId: null }),
      expect.objectContaining({ impactKind: "payable_increase", amountCents: 800n, subjectKind: "downstream_counterparty" })
    ]);
    await expect(service.materializeSourceForComparisonInTransaction(prisma as never, input))
      .resolves.toEqual(expect.objectContaining({ input: expect.objectContaining({ sourceBusinessId: input.sourceBusinessId }) }));
  });

  it.each(["expenseClaim", "approvalInstance", "approvalActionLog"] as const)(
    "requires the matching persisted %s before allowing the pending bearing company",
    async model => {
      const prisma = pendingExpensePrisma();
      prisma[model].findFirst.mockResolvedValue(null);
      await expect(new OperatingLedgerService(prisma as never).appendConfirmedSourceInTransaction(
        prisma as never, pendingExpenseInput(), "actor-1"
      )).rejects.toThrow("事实种类expense必须填写costBearingCompany主体");
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    }
  );

  it("rejects pending-bearing markers on generic writes and expense corrections", async () => {
    const prisma = pendingExpensePrisma();
    const service = new OperatingLedgerService(prisma as never);
    const input = pendingExpenseInput();
    await expect(service.appendFromSource(input, "actor-1")).rejects.toThrow("必须填写costBearingCompany主体");
    await expect(service.appendConfirmedSourceInTransaction(
      prisma as never, { ...input, sourceVersion: 2, adjustsFactId: "old-fact" }, "actor-1", "correction"
    )).rejects.toThrow("必须填写costBearingCompany主体");
    await expect(service.appendConfirmedSourceInTransaction(
      prisma as never, { ...input, sourceType: "expense_claim" }, "actor-1"
    )).rejects.toThrow("必须填写costBearingCompany主体");
    await expect(service.appendConfirmedSourceInTransaction(
      prisma as never, { ...input, sourceSnapshot: { formalStatus: "confirmed", claimType: "incidental_expense" } }, "actor-1"
    )).rejects.toThrow("必须填写costBearingCompany主体");
    expect(prisma.expenseClaim.findFirst).not.toHaveBeenCalled();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it("does not expose the wage external creditor kind to generic operating facts", async () => {
    const prisma = createPrismaMock({
      user: { id: "actor-1", isActive: true },
      projectMembers: [{ positionKey: "finance_staff" }],
      project: projectRecord(),
      assignment: assignmentRecord()
    });
    const service = new OperatingLedgerService(prisma as never);

    await expect(
      service.appendFromSource({
        ...baseInput(),
        factKind: "downstream_settlement" as const,
        subjects: {
          debtor: { kind: "participating_company" as const, id: "company-1" },
          creditor: { kind: "wage_external_creditor" as const, id: "business-party-version-1" }
        }
      }, "actor-1")
    ).rejects.toThrow("当前经营账尚未接入该主体种类");
  });

  it("keeps invoice references as non-economic notice impacts", async () => {
    const service = new OperatingLedgerService(
      createPrismaMock({}) as never
    );

    await expect(
      service.appendFromSource(
        {
          ...baseInput(),
          factKind: "invoice",
          direction: "neutral",
          subjects: {
            payee: {
              kind: "downstream_counterparty",
              id: "counterparty-version-1"
            }
          },
          impacts: [
            {
              ...baseInput().impacts[0]!,
              impactKind: "invoice_reference",
              direction: "increase",
              subjectRole: "payee",
              subject: {
                kind: "downstream_counterparty",
                id: "counterparty-version-1"
              }
            }
          ]
        },
        "actor-1"
      )
    ).rejects.toThrow("资料依据提示必须使用notice方向");
  });

  it("accepts an employee payee for POL-06 employee reimbursement", async () => {
    const prisma = createPrismaMock({
      user: { id: "actor-1", isActive: true },
      projectMembers: [{ positionKey: "finance_staff" }],
      project: projectRecord(),
      assignment: assignmentRecord()
    });
    const service = new OperatingLedgerService(prisma as never);

    await expect(
      service.appendFromSource(
        {
          ...baseInput(),
          subjects: {
            ...baseInput().subjects,
            payee: { kind: "employee", id: "employee-1" }
          }
        },
        "actor-1"
      )
    ).resolves.toEqual(expect.objectContaining({ created: true }));
  });

  it("fails closed when a company-only fact role uses a counterparty kind", async () => {
    const prisma = createPrismaMock({
      user: { id: "actor-1", isActive: true },
      projectMembers: [{ positionKey: "finance_staff" }],
      project: projectRecord(),
      assignment: assignmentRecord()
    });
    const service = new OperatingLedgerService(prisma as never);

    await expect(
      service.appendFromSource(
        {
          ...baseInput(),
          subjects: {
            costBearingCompany: {
              kind: "downstream_counterparty",
              id: "counterparty-version-1"
            }
          }
        },
        "actor-1"
      )
    ).rejects.toThrow("成本承担公司主体只能是施工企业或我方公司");
    expect(prisma.operatingFact.create).not.toHaveBeenCalled();
  });

  it("accepts an owner as the actual payer of an owner payment", async () => {
    const prisma = createPrismaMock({
      user: { id: "actor-1", isActive: true },
      projectMembers: [{ positionKey: "finance_staff" }],
      project: projectRecord(),
      assignment: assignmentRecord()
    });
    const service = new OperatingLedgerService(prisma as never);
    const input = baseInput();

    await expect(
      service.appendFromSource(
        {
          ...input,
          factKind: "owner_payment",
          direction: "inflow",
          subjects: {
            actualPayer: { kind: "owner", id: "owner-1" },
            payee: {
              kind: "construction_enterprise",
              id: "affiliate-version-1"
            }
          },
          impacts: [
            {
              ...input.impacts[0]!,
              impactKind: "receivable_decrease",
              costCategoryCode: undefined,
              direction: "decrease",
              subjectRole: "actual_payer",
              subject: { kind: "owner", id: "owner-1" }
            }
          ]
        },
        "actor-1"
      )
    ).resolves.toEqual(expect.objectContaining({ created: true }));
  });

  it("fails closed when an impact payer role uses a downstream counterparty", async () => {
    const prisma = createPrismaMock({
      user: { id: "actor-1", isActive: true },
      projectMembers: [{ positionKey: "finance_staff" }],
      project: projectRecord(),
      assignment: assignmentRecord()
    });
    const service = new OperatingLedgerService(prisma as never);
    const input = baseInput();

    await expect(
      service.appendFromSource(
        {
          ...input,
          impacts: [
            {
              ...input.impacts[0]!,
              subjectRole: "actual_payer",
              subject: {
                kind: "downstream_counterparty",
                id: "counterparty-version-1"
              }
            }
          ]
        },
        "actor-1"
      )
    ).rejects.toThrow("实际付款主体只能是业主或施工企业或我方公司");
    expect(prisma.operatingFact.create).not.toHaveBeenCalled();
  });

  it("writes an employee repayment reversal only against its original repayment fact", async () => {
    const input = employeeLoanRepaymentReversalInput();
    const prisma = createPrismaMock({
      user: { id: "actor-1", isActive: true },
      project: projectRecord(),
      assignment: assignmentRecord(),
      originalFact: employeeLoanRepaymentFact()
    });
    const service = new OperatingLedgerService(prisma as never);

    await expect(
      service.appendConfirmedEmployeeLoanReversalInTransaction(prisma as never, input, "actor-1")
    ).resolves.toEqual(expect.objectContaining({ created: true }));
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(3);
  });

  it("rejects an employee repayment reversal when its original fact reference does not match", async () => {
    const input = employeeLoanRepaymentReversalInput();
    const prisma = createPrismaMock({
      user: { id: "actor-1", isActive: true },
      project: projectRecord(),
      assignment: assignmentRecord(),
      originalFact: {
        ...employeeLoanRepaymentFact(),
        sourceBusinessId: "loan-entry-other"
      }
    });
    const service = new OperatingLedgerService(prisma as never);

    await expect(
      service.appendConfirmedEmployeeLoanReversalInTransaction(prisma as never, input, "actor-1")
    ).rejects.toThrow("员工借款还款冲销引用的原经营事实不一致");
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it("reverses a fund execution from the original frozen ownership date after the assignment ended", async () => {
    const originalOccurredAt = new Date("2026-08-14T00:00:00.000Z");
    const assignment = {
      ...assignmentRecord(),
      endedAt: new Date("2026-08-20T00:00:00.000Z")
    };
    const input = fundExecutionReversalInput();
    const prisma = createPrismaMock({
      user: { id: "actor-1", isActive: true },
      project: projectRecord(),
      assignment,
      originalFact: fundExecutionOriginalFact(originalOccurredAt)
    });
    const service = new OperatingLedgerService(prisma as never);

    await expect(
      service.appendFundExecutionReversalInTransaction(
        prisma as never,
        input,
        "actor-1"
      )
    ).resolves.toEqual(expect.objectContaining({ created: true }));

    for (const call of prisma.projectAffiliateAssignment.findFirst.mock.calls) {
      expect(call[0].where.AND[0].effectiveFrom.lte).toEqual(originalOccurredAt);
      expect(call[0].where.AND[1].OR[1].endedAt.gt).toEqual(originalOccurredAt);
    }
    for (const call of prisma.projectParticipatingCompany.findFirst.mock.calls) {
      expect(call[0].where.AND[1].effectiveFrom.lte).toEqual(originalOccurredAt);
      expect(call[0].where.AND[2].OR[1].endedAt.gt).toEqual(originalOccurredAt);
    }
  });

  describe("self-operated general contractor firewall", () => {
    it("rejects any fact write on an unconfigured project", async () => {
      const prisma = createPrismaMock({
        user: { id: "actor-1", isActive: true },
        projectMembers: [{ positionKey: "finance_staff" }],
        project: {
          ...projectRecord(),
          contractingMode: "unconfigured",
          generalContractorCompanyEntityId: null
        } as ReturnType<typeof projectRecord>,
        assignment: assignmentRecord()
      });
      const service = new OperatingLedgerService(prisma as never);

      await expect(service.appendFromSource(baseInput(), "actor-1")).rejects.toThrow(
        "项目尚未完成承包模式配置"
      );
    });

    it("hard-rejects construction_enterprise level, subjects, and fund impacts on self_operated projects", async () => {
      const selfOperatedProject = {
        ...projectRecord(),
        contractingMode: "self_operated",
        generalContractorCompanyEntityId: "company-1"
      } as ReturnType<typeof projectRecord>;
      const makeService = () =>
        new OperatingLedgerService(
          createPrismaMock({
            user: { id: "actor-1", isActive: true },
            projectMembers: [{ positionKey: "finance_staff" }],
            project: selfOperatedProject,
            assignment: assignmentRecord()
          }) as never
        );

      await expect(
        makeService().appendFromSource(
          { ...baseInput(), operatingLevel: "construction_enterprise" },
          "actor-1"
        )
      ).rejects.toThrow(BadRequestException);

      await expect(
        makeService().appendFromSource(
          {
            ...baseInput(),
            subjects: {
              costBearingCompany: { kind: "construction_enterprise", id: "affiliate-version-1" }
            }
          },
          "actor-1"
        )
      ).rejects.toThrow(BadRequestException);

      await expect(
        makeService().appendFromSource(
          {
            ...baseInput(),
            impacts: [
              {
                idempotencyKey: "ce-funds:1",
                sourceImpactKey: "funds",
                impactKind: "construction_enterprise_funds_decrease",
                amountCents: 1000n,
                direction: "decrease",
                subjectRole: "cost_bearing_company",
                subject: { kind: "participating_company", id: "company-1" }
              }
            ]
          },
          "actor-1"
        )
      ).rejects.toThrow(BadRequestException);

      await expect(
        makeService().appendFromSource(
          {
            ...baseInput(),
            impacts: [
              {
                idempotencyKey: "ce-counterparty:1",
                sourceImpactKey: "cost",
                impactKind: "confirmed_cost",
                amountCents: 1000n,
                direction: "increase",
                subjectRole: "cost_bearing_company",
                subject: { kind: "participating_company", id: "company-1" },
                costCategoryCode: "material",
                impactSnapshot: { counterpartySubjectKind: "construction_enterprise" }
              }
            ]
          },
          "actor-1"
        )
      ).rejects.toThrow(BadRequestException);
    });

    it("allows self_operated owner settlement only for generalContractorCompanyEntityId and keeps external mode strict", async () => {
      const makeOwnerSettlement = (creditor: {
        kind: "participating_company" | "construction_enterprise";
        id: string;
      }) => {
        const base = baseInput();
        return {
          ...base,
          sourceType: "project_owner_settlement_entry",
          sourceBusinessId: "owner-settlement-1",
          factKind: "owner_settlement" as const,
          operatingLevel: "project" as const,
          direction: "inflow" as const,
          numericProtocolVersion: 2 as const,
          amountCents: null,
          amountYuan: "100.0000",
          subjects: {
            debtor: { kind: "owner" as const, id: "owner-1" },
            creditor
          },
          impacts: [
            {
              idempotencyKey: "owner-settlement-1:confirmed_income",
              sourceImpactKey: "confirmed_income",
              impactKind: "confirmed_income" as const,
              numericProtocolVersion: 2 as const,
              amountCents: null,
              amountYuan: "100.0000",
              direction: "increase" as const,
              subjectRole: "creditor" as const,
              subject: creditor
            },
            {
              idempotencyKey: "owner-settlement-1:receivable_increase",
              sourceImpactKey: "receivable_increase",
              impactKind: "receivable_increase" as const,
              numericProtocolVersion: 2 as const,
              amountCents: null,
              amountYuan: "100.0000",
              direction: "increase" as const,
              subjectRole: "creditor" as const,
              subject: creditor
            }
          ]
        };
      };

      const selfOperatedPrisma = createPrismaMock({
        user: { id: "actor-1", isActive: true },
        projectMembers: [{ positionKey: "finance_staff" }],
        project: {
          ...projectRecord(),
          contractingMode: "self_operated",
          generalContractorCompanyEntityId: "company-1"
        } as ReturnType<typeof projectRecord>,
        assignment: assignmentRecord()
      });
      const selfService = new OperatingLedgerService(selfOperatedPrisma as never);

      await expect(
        selfService.appendFromSource(
          makeOwnerSettlement({ kind: "participating_company", id: "company-1" }),
          "actor-1"
        )
      ).resolves.toEqual(expect.objectContaining({ created: true }));

      await expect(
        selfService.appendFromSource(
          makeOwnerSettlement({ kind: "participating_company", id: "company-other" }),
          "actor-1"
        )
      ).rejects.toThrow("自营总包项目业主结算债权主体必须为项目绑定的自营总包公司");

      await expect(
        selfService.appendFromSource(
          makeOwnerSettlement({ kind: "construction_enterprise", id: "affiliate-version-1" }),
          "actor-1"
        )
      ).rejects.toThrow(BadRequestException);

      const externalPrisma = createPrismaMock({
        user: { id: "actor-1", isActive: true },
        projectMembers: [{ positionKey: "finance_staff" }],
        project: {
          ...projectRecord(),
          contractingMode: "external_construction_enterprise",
          generalContractorCompanyEntityId: null
        } as ReturnType<typeof projectRecord>,
        assignment: assignmentRecord()
      });
      const externalService = new OperatingLedgerService(externalPrisma as never);

      await expect(
        externalService.appendFromSource(
          makeOwnerSettlement({ kind: "participating_company", id: "company-1" }),
          "actor-1"
        )
      ).rejects.toThrow("业主结算只能按同一金额登记收入及应收，不得记为实付");
    });
  });

  describe("P0-8 & P0-9: expense public_cash reversal & effective debtor verification", () => {
    function makePublicCashReversalMocks(overrides?: {
      openingTreatment?: "not_included" | "included_in_opening";
      executionStatus?: string;
      reversalRegistrationId?: string | null;
      reversalRegStatus?: string;
      reversalRegKind?: string;
      originalDebtorCompanyId?: string | null;
      claimCompanyEntityId?: string | null;
      costBearingCompanySpecified?: boolean;
      costBearingCompanyEntityId?: string | null;
    }) {
      const reversedAt = new Date("2026-12-20T04:00:00.000Z");
      const openingTreatment = overrides?.openingTreatment ?? "not_included";
      const reversalRegistrationId =
        overrides?.reversalRegistrationId !== undefined
          ? overrides.reversalRegistrationId
          : openingTreatment === "included_in_opening"
            ? null
            : "reg-rev-1";
      const originalFact = {
        id: "fact-orig-cash-1",
        projectId: "project-1",
        sourceType: "expense_claim_payment_execution",
        sourceBusinessId: "exec-cash-1",
        entryKind: "original",
        status: "confirmed",
        factKind: "downstream_payment",
        operatingLevel: "project",
        evidenceLevel: "A",
        amountCents: 15000n,
        currencyCode: "CNY",
        direction: "outflow",
        occurredAt: new Date("2026-12-10T00:00:00.000Z"),
        affiliateAssignmentId: "assignment-1",
        affiliateBusinessPartyVersionId: "affiliate-version-1",
        affiliateNameSnapshot: "施工企业",
        affiliateCreditCodeSnapshot: "91110000000000000A",
        debtorSubjectKind: null,
        debtorSubjectId: null,
        creditorSubjectKind: null,
        creditorSubjectId: null,
        approvedPayerSubjectKind: null,
        approvedPayerSubjectId: null,
        actualPayerSubjectKind: "public_cash",
        actualPayerSubjectId: "public_cash",
        payeeSubjectKind: "employee",
        payeeSubjectId: "emp-1",
        costBearingCompanySubjectKind: null,
        costBearingCompanySubjectId: null,
        impacts: [
          {
            sourceImpactKey: "payable:claim-1",
            impactKind: "payable_decrease",
            amountCents: 15000n,
            direction: "decrease",
            subjectRole: "payee",
            subjectKind: "employee",
            subjectId: "emp-1",
            costCategoryCode: null,
            fundPurpose: null
          },
          ...(openingTreatment === "included_in_opening"
            ? []
            : [
                {
                  sourceImpactKey: "public_cash_funds_decrease",
                  impactKind: "public_cash_funds_decrease",
                  amountCents: 15000n,
                  direction: "decrease",
                  subjectRole: "actual_payer",
                  subjectKind: "public_cash",
                  subjectId: "public_cash",
                  costCategoryCode: null,
                  fundPurpose: null
                }
              ])
        ],
        adjustments: []
      };

      const prisma = {
        ...createPrismaMock({
          persistControlledRows: true,
          user: { id: "u-comp", isActive: true },
          project: projectRecord(),
          assignment: assignmentRecord(),
          originalFact
        }),
        registeredOperationalPayment: {
          findUnique: jest.fn().mockResolvedValue({
            accountId: "acc-public-cash",
            openingTreatment,
            actualPayerCompanyId: null,
            actualPayerName: "公共现金",
            originalDebtorCompanyId:
              overrides?.originalDebtorCompanyId !== undefined ? overrides.originalDebtorCompanyId : null,
            projectId: "project-1",
            actorUserId: "u-comp",
            amountCents: 15000n,
            paidAt: new Date("2026-12-10T00:00:00.000Z"),
            account: { kind: "public_cash", scopeKey: "public_cash", companyEntityId: null },
            expenseExecution: {
              id: "exec-cash-1",
              expenseClaimId: "claim-1",
              amountCents: 15000n,
              paidAt: new Date("2026-12-10T00:00:00.000Z"),
              createdAt: new Date("2026-12-10T01:00:00.000Z"),
              recordedByUserId: "u-comp",
              status: overrides?.executionStatus ?? "reversed",
              reversedAt,
              reversedByUserId: "u-comp",
              reversalRegistrationId
            }
          })
        },
        fundAccountBalanceRegistration: {
          findUnique: jest.fn().mockResolvedValue(
            reversalRegistrationId
              ? {
                  id: reversalRegistrationId,
                  accountId: "acc-public-cash",
                  kind: overrides?.reversalRegKind ?? "expense_payment_reversal",
                  status: overrides?.reversalRegStatus ?? "confirmed"
                }
              : null
          )
        },
        expenseClaim: {
          findUnique: jest.fn().mockResolvedValue({
            projectId: "project-1",
            companyEntityId:
              overrides?.claimCompanyEntityId !== undefined ? overrides.claimCompanyEntityId : "co-stale-a",
            costBearingCompanySpecified: overrides?.costBearingCompanySpecified ?? true,
            costBearingCompanyEntityId:
              overrides?.costBearingCompanyEntityId !== undefined ? overrides.costBearingCompanyEntityId : null,
            claimType: "reimbursement"
          })
        }
      };

      const reversalInput = {
        ...baseInput(),
        sourceType: "expense_claim_payment_execution",
        sourceBusinessId: "exec-cash-1:reversal",
        sourceBusinessCode: "BX-001/实付冲销/exec-cash-1",
        sourceVersion: 2,
        idempotencyKey: "expense_claim_payment_execution:exec-cash-1:reversal",
        adjustsFactId: "fact-orig-cash-1",
        occurredAt: reversedAt,
        confirmedAt: reversedAt,
        confirmedByUserId: "u-comp",
        factKind: "downstream_payment" as const,
        operatingLevel: "project" as const,
        evidenceLevel: "A" as const,
        amountCents: 15000n,
        direction: "inflow" as const,
        sourceSnapshot: {
          formalStatus: "confirmed",
          claimId: "claim-1",
          expenseClaimId: "claim-1",
          executionId: "exec-cash-1",
          originalOperatingFactId: "fact-orig-cash-1",
          ...(openingTreatment === "included_in_opening"
            ? { openingTreatment: "included_in_opening" }
            : {}),
          reason: "公共现金实付录错冲销"
        },
        subjects: {
          actualPayer: { kind: "public_cash" as const, id: "public_cash" },
          payee: { kind: "employee" as const, id: "emp-1" }
        },
        impacts: [
          {
            idempotencyKey: "expense_claim_payment_execution:exec-cash-1:reversal:payable:claim-1",
            sourceImpactKey: "payable:claim-1",
            impactKind: "payable_decrease" as const,
            amountCents: 15000n,
            direction: "increase" as const,
            subjectRole: "payee" as const,
            subject: { kind: "employee" as const, id: "emp-1" }
          },
          ...(openingTreatment === "included_in_opening"
            ? []
            : [
                {
                  idempotencyKey:
                    "expense_claim_payment_execution:exec-cash-1:reversal:public_cash_funds_decrease",
                  sourceImpactKey: "public_cash_funds_decrease",
                  impactKind: "public_cash_funds_decrease" as const,
                  amountCents: 15000n,
                  direction: "increase" as const,
                  subjectRole: "actual_payer" as const,
                  subject: { kind: "public_cash" as const, id: "public_cash" }
                }
              ])
        ]
      };

      return { prisma, reversalInput };
    }

    it("accepts legitimate not_included and included_in_opening public_cash expense payment reversals", async () => {
      const regular = makePublicCashReversalMocks({ openingTreatment: "not_included" });
      await expect(
        new OperatingLedgerService(regular.prisma as never).appendConfirmedSourceInTransaction(
          regular.prisma as never,
          regular.reversalInput,
          "u-comp",
          "reversal"
        )
      ).resolves.toEqual(expect.objectContaining({ created: true }));

      const opening = makePublicCashReversalMocks({ openingTreatment: "included_in_opening" });
      await expect(
        new OperatingLedgerService(opening.prisma as never).appendConfirmedSourceInTransaction(
          opening.prisma as never,
          opening.reversalInput,
          "u-comp",
          "reversal"
        )
      ).resolves.toEqual(expect.objectContaining({ created: true }));
    });

    it("rejects forged, unreversed, or mismatched-registration public_cash expense reversals", async () => {
      const notReversed = makePublicCashReversalMocks({ executionStatus: "confirmed" });
      await expect(
        new OperatingLedgerService(notReversed.prisma as never).appendConfirmedSourceInTransaction(
          notReversed.prisma as never,
          notReversed.reversalInput,
          "u-comp",
          "reversal"
        )
      ).rejects.toThrow("公共现金经营后果必须关联同一正式实付及无公司资金容器");

      const wrongRegKind = makePublicCashReversalMocks({ reversalRegKind: "reconciliation" });
      await expect(
        new OperatingLedgerService(wrongRegKind.prisma as never).appendConfirmedSourceInTransaction(
          wrongRegKind.prisma as never,
          wrongRegKind.reversalInput,
          "u-comp",
          "reversal"
        )
      ).rejects.toThrow("公共现金经营后果必须关联同一正式实付及无公司资金容器");

      const missingOpeningMarker = makePublicCashReversalMocks({ openingTreatment: "included_in_opening" });
      delete (missingOpeningMarker.reversalInput.sourceSnapshot as Record<string, unknown>).openingTreatment;
      await expect(
        new OperatingLedgerService(missingOpeningMarker.prisma as never).appendConfirmedSourceInTransaction(
          missingOpeningMarker.prisma as never,
          missingOpeningMarker.reversalInput,
          "u-comp",
          "reversal"
        )
      ).rejects.toThrow("公共现金经营后果必须关联同一正式实付及无公司资金容器");
    });

    it("accepts original public_cash expense payment when costBearingCompanySpecified=true & costBearingCompanyEntityId=null despite stale companyEntityId", async () => {
      const paidAt = new Date("2026-12-10T00:00:00.000Z");
      const createdAt = new Date("2026-12-10T01:00:00.000Z");
      const { prisma } = makePublicCashReversalMocks({
        originalDebtorCompanyId: null,
        claimCompanyEntityId: "co-stale-a",
        costBearingCompanySpecified: true,
        costBearingCompanyEntityId: null
      });
      const originalInput = {
        ...baseInput(),
        sourceType: "expense_claim_payment_execution",
        sourceBusinessId: "exec-cash-1",
        sourceBusinessCode: "BX-001/实付/exec-cash-1",
        sourceVersion: 1,
        idempotencyKey: "expense_claim_payment_execution:exec-cash-1",
        occurredAt: paidAt,
        confirmedAt: createdAt,
        confirmedByUserId: "u-comp",
        factKind: "downstream_payment" as const,
        operatingLevel: "project" as const,
        evidenceLevel: "A" as const,
        amountCents: 15000n,
        direction: "outflow" as const,
        subjects: {
          actualPayer: { kind: "public_cash" as const, id: "public_cash" },
          payee: { kind: "employee" as const, id: "emp-1" }
        },
        impacts: [
          {
            idempotencyKey: "expense_claim_payment_execution:exec-cash-1:payable",
            sourceImpactKey: "payable:claim-1",
            impactKind: "payable_decrease" as const,
            amountCents: 15000n,
            direction: "decrease" as const,
            subjectRole: "payee" as const,
            subject: { kind: "employee" as const, id: "emp-1" }
          },
          {
            idempotencyKey: "expense_claim_payment_execution:exec-cash-1:funds",
            sourceImpactKey: "public_cash_funds_decrease",
            impactKind: "public_cash_funds_decrease" as const,
            amountCents: 15000n,
            direction: "decrease" as const,
            subjectRole: "actual_payer" as const,
            subject: { kind: "public_cash" as const, id: "public_cash" }
          }
        ]
      };

      await expect(
        new OperatingLedgerService(prisma as never).appendConfirmedSourceInTransaction(
          prisma as never,
          originalInput,
          "u-comp",
          "original"
        )
      ).resolves.toEqual(expect.objectContaining({ created: true }));
    });
  });
});

function baseInput(projectId = "project-1") {
  return {
    projectId,
    sourceType: "expense_claim",
    sourceBusinessId: "expense-1",
    sourceBusinessCode: "BX-001",
    sourceVersion: 1,
    idempotencyKey: "expense-1-request",
    occurredAt: new Date("2026-08-14T00:00:00.000Z"),
    confirmedAt: new Date("2026-08-14T01:00:00.000Z"),
    confirmedByUserId: "actor-1",
    factKind: "expense" as const,
    operatingLevel: "project" as const,
    evidenceLevel: "A" as const,
    amountCents: 1000n,
    currencyCode: "CNY",
    direction: "outflow" as const,
    isBeforeOperatingLedgerEffectiveDate: false,
    sourceSnapshot: { businessCode: "BX-001", reason: "项目日常费用" },
    affiliateAssignmentId: "assignment-1",
    affiliateBusinessPartyVersionId: "affiliate-version-1",
    affiliateNameSnapshot: "施工企业",
    affiliateCreditCodeSnapshot: "91110000000000000A",
    subjects: {
      costBearingCompany: { kind: "participating_company" as const, id: "company-1" }
    },
    impacts: [
      {
        idempotencyKey: "impact-cost",
        sourceImpactKey: "cost",
        impactKind: "confirmed_cost" as const,
        amountCents: 1000n,
        direction: "increase" as const,
        subjectRole: "cost_bearing_company" as const,
        subject: { kind: "participating_company" as const, id: "company-1" },
        costCategoryCode: "project_daily_expense" as const
      }
    ]
  };
}

function pendingExpenseInput() {
  return new ExpenseClaimApprovalOperatingSourceAdapter().toOperatingFactInput({
    projectId: "project-1", sourceType: "expense_claim_approval", sourceBusinessId: "expense-1",
    sourceBusinessCode: "BX-001", sourceVersion: 1, status: "confirmed",
    sourceSnapshot: {
      formalStatus: "confirmed", claimType: "incidental_expense", incidentalExpenseCategory: "temporary_service",
      companyEntityId: "company-1", costBearingCompanyEntityId: null, payeeNameSnapshot: "合成服务方",
      requestedAmountCents: "800", companyPayableAmountCents: "800", confirmedByUserId: "actor-1",
      approvedAt: "2026-08-14T00:00:00.000Z", confirmedAt: "2026-08-14T01:00:00.000Z",
      operatingLedgerEffectiveDate: "2026-08-01T00:00:00.000Z",
      affiliate: { assignmentId: "assignment-1", businessPartyVersionId: "affiliate-version-1",
        name: "施工企业", creditCode: "91110000000000000A" }
    }
  }).input;
}

function pendingExpensePrisma() {
  return {
    ...createPrismaMock({ persistControlledRows: true, user: { id: "actor-1", isActive: true },
      project: projectRecord(), assignment: assignmentRecord() }),
    expenseClaim: { findFirst: jest.fn().mockResolvedValue({ approvalInstanceId: "round-1" }) },
    approvalInstance: { findFirst: jest.fn().mockResolvedValue({ id: "round-1" }) },
    approvalActionLog: { findFirst: jest.fn().mockResolvedValue({ id: "action-1" }) }
  };
}

function employeeLoanRepaymentReversalInput() {
  return {
    ...baseInput(),
    sourceType: "employee_project_loan_entry",
    sourceBusinessId: "loan-entry-reversal-1",
    sourceBusinessCode: "员工借款账户/loan-account-1/loan-entry-reversal-1",
    idempotencyKey: "employee_project_loan_entry:loan-entry-reversal-1",
    sourceSnapshot: {
      entryType: "reversal",
      sourceRepaymentId: "repayment-1",
      reversalOfEntryId: "loan-entry-repayment-1"
    },
    factKind: "employee_loan" as const,
    direction: "outflow" as const,
    amountCents: 1000n,
    subjects: {
      debtor: { kind: "employee" as const, id: "employee-1" },
      creditor: { kind: "participating_company" as const, id: "company-1" },
      actualPayer: { kind: "employee" as const, id: "employee-1" },
      payee: { kind: "participating_company" as const, id: "company-1" }
    },
    impacts: [
      {
        idempotencyKey: "employee_project_loan_entry:loan-entry-reversal-1:receivable",
        sourceImpactKey: "receivable",
        impactKind: "receivable_decrease" as const,
        amountCents: 1000n,
        direction: "increase" as const,
        subjectRole: "creditor" as const,
        subject: { kind: "participating_company" as const, id: "company-1" }
      },
      {
        idempotencyKey: "employee_project_loan_entry:loan-entry-reversal-1:funds",
        sourceImpactKey: "funds",
        impactKind: "company_project_funds_increase" as const,
        amountCents: 1000n,
        direction: "decrease" as const,
        subjectRole: "payee" as const,
        subject: { kind: "participating_company" as const, id: "company-1" }
      }
    ],
    adjustsFactId: "fact-1"
  };
}

function employeeLoanRepaymentFact() {
  return {
    id: "fact-1",
    projectId: "project-1",
    sourceType: "employee_project_loan_entry",
    sourceBusinessId: "loan-entry-repayment-1",
    factKind: "employee_loan",
    entryKind: "original",
    amountCents: 1000n,
    debtorSubjectKind: "employee",
    debtorSubjectId: "employee-1",
    creditorSubjectKind: "participating_company",
    creditorSubjectId: "company-1",
    approvedPayerSubjectKind: null,
    approvedPayerSubjectId: null,
    actualPayerSubjectKind: "employee",
    actualPayerSubjectId: "employee-1",
    payeeSubjectKind: "participating_company",
    payeeSubjectId: "company-1",
    costBearingCompanySubjectKind: null,
    costBearingCompanySubjectId: null,
    impacts: [
      {
        sourceImpactKey: "receivable",
        impactKind: "receivable_decrease",
        amountCents: 1000n,
        direction: "decrease",
        subjectRole: "creditor",
        subjectKind: "participating_company",
        subjectId: "company-1",
        costCategoryCode: null,
        fundPurpose: null
      },
      {
        sourceImpactKey: "funds",
        impactKind: "company_project_funds_increase",
        amountCents: 1000n,
        direction: "increase",
        subjectRole: "payee",
        subjectKind: "participating_company",
        subjectId: "company-1",
        costCategoryCode: null,
        fundPurpose: null
      }
    ],
    adjustments: []
  };
}

function fundExecutionReversalInput() {
  return {
    ...baseInput(),
    sourceType: "fund_execution",
    sourceBusinessId: "reverse-line-1",
    sourceBusinessCode: "资金反向执行-fund-reverse-1",
    idempotencyKey: "fund-execution:reverse-line-1:operating-fact",
    occurredAt: new Date("2026-09-01T00:00:00.000Z"),
    sourceSnapshot: {
      fundExecutionId: "fund-reverse-1",
      fundExecutionCaseId: "case-reverse-1",
      originalOperatingFactId: "fact-1"
    },
    basisSnapshot: { originalOperatingFactId: "fact-1" },
    factKind: "fund_movement" as const,
    direction: "inflow" as const,
    subjects: {
      actualPayer: {
        kind: "participating_company" as const,
        id: "company-1"
      },
      payee: {
        kind: "downstream_counterparty" as const,
        id: "counterparty-version-1"
      }
    },
    impacts: [
      {
        idempotencyKey: "fund-execution:reverse-line-1:operating-impact",
        sourceImpactKey: "original-line-1",
        impactKind: "company_project_funds_decrease" as const,
        amountCents: 1000n,
        direction: "increase" as const,
        subjectRole: "actual_payer" as const,
        subject: {
          kind: "participating_company" as const,
          id: "company-1"
        },
        fundExecutionId: "fund-reverse-1",
        fundExecutionCaseId: "case-reverse-1",
        executionAllocationLineId: "reverse-line-1"
      }
    ],
    adjustsFactId: "fact-1",
    fundExecutionId: "fund-reverse-1",
    fundExecutionCaseId: "case-reverse-1"
  };
}

function fundExecutionOriginalFact(occurredAt: Date) {
  return {
    id: "fact-1",
    projectId: "project-1",
    sourceType: "payment_execution",
    sourceBusinessId: "original-line-1",
    occurredAt,
    status: "confirmed",
    factKind: "fund_movement",
    operatingLevel: "project",
    evidenceLevel: "A",
    entryKind: "original",
    amountCents: 1000n,
    currencyCode: "CNY",
    direction: "outflow",
    affiliateAssignmentId: "assignment-1",
    affiliateBusinessPartyVersionId: "affiliate-version-1",
    affiliateNameSnapshot: "施工企业",
    affiliateCreditCodeSnapshot: "91110000000000000A",
    debtorSubjectKind: null,
    debtorSubjectId: null,
    creditorSubjectKind: null,
    creditorSubjectId: null,
    approvedPayerSubjectKind: null,
    approvedPayerSubjectId: null,
    actualPayerSubjectKind: "participating_company",
    actualPayerSubjectId: "company-1",
    payeeSubjectKind: "downstream_counterparty",
    payeeSubjectId: "counterparty-version-1",
    costBearingCompanySubjectKind: null,
    costBearingCompanySubjectId: null,
    impacts: [
      {
        sourceImpactKey: "original-line-1",
        impactKind: "company_project_funds_decrease",
        amountCents: 1000n,
        direction: "decrease",
        subjectRole: "actual_payer",
        subjectKind: "participating_company",
        subjectId: "company-1",
        costCategoryCode: null,
        fundPurpose: null
      }
    ],
    adjustments: []
  };
}

function projectRecord(id = "project-1") {
  return {
    id,
    isActive: true,
    operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z"),
    constructionEnterpriseLockedAt: null
  };
}

function assignmentRecord() {
  return {
    id: "assignment-1",
    projectId: "project-1",
    businessPartyId: "affiliate-1",
    businessPartyVersionId: "affiliate-version-1",
    affiliateNameSnapshot: "施工企业",
    affiliateCreditCodeSnapshot: "91110000000000000A",
    effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
    endedAt: null as Date | null
  };
}

function closeStage(stageKey: string, projectionCutoffAt: Date) {
  return {
    id: `stage-${stageKey}`,
    projectId: "project-1",
    stageKey,
    revision: 1,
    status: "completed",
    previousVersionId: null,
    projectionReadAt: projectionCutoffAt,
    projectionCutoffAt,
    projectionFingerprint: "old-projection",
    amountSnapshot: {},
    stateSnapshot: {},
    basisSnapshot: {},
    confirmedByUserId: "old-actor",
    confirmedAt: projectionCutoffAt
  };
}

function createPrismaMock(options: {
  persistControlledRows?: boolean;
  user?: { id: string; isActive: boolean } | null;
  projectMembers?: Array<{ positionKey: string }>;
  project?: ReturnType<typeof projectRecord> | null;
  assignment?: ReturnType<typeof assignmentRecord> | null;
  existingFact?: unknown;
  originalFact?: unknown;
  closeAggregate?: { projectId: string } | null;
  closeStages?: Array<ReturnType<typeof closeStage>>;
}) {
  let storedFact = (options.existingFact as Record<string, unknown> | null) ?? null;
  const storedImpacts: Array<Record<string, unknown>> = [];
  let controlledWriteCount = 0;
  const tx = {
    contractArchiveFile: { findFirst: jest.fn().mockResolvedValue(null) },
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn().mockImplementation(async (query: Prisma.Sql) => {
      if (query.text.includes("registered_payment_voucher_catalog")) return [{ state: "absent" }];
      if (options.persistControlledRows) {
        const written = syntheticOperatingWrite(query);
        if (written.kind === "Fact") { storedFact = { ...written.row, impacts: storedImpacts }; return [{ id: written.row.id, projectId: written.row.projectId, sourceType: written.row.sourceType, sourceBusinessId: written.row.sourceBusinessId }]; }
        if (written.row.numericProtocolVersion === 2) {
          if (!storedFact || storedFact.numericProtocolVersion !== 2 || written.row.factId !== storedFact.id ||
              written.row.sourceType !== storedFact.sourceType || written.row.sourceBusinessId !== storedFact.sourceBusinessId) {
            throw new Error("合成持久层拒绝来自不同事实的四位分录");
          }
          if (storedFact.sourceType === "signed_contract_settlement") {
            if (written.row.sourceImpactKey !== "confirmed_cost" || written.row.impactKind !== "confirmed_cost" ||
                written.row.direction !== "decrease" || written.row.subjectRole !== "debtor" ||
                written.row.subjectKind !== storedFact.debtorSubjectKind || written.row.subjectId !== storedFact.debtorSubjectId ||
                written.row.amountYuan === null || storedFact.amountYuan === null ||
                !new Prisma.Decimal(String(written.row.amountYuan)).equals(String(storedFact.amountYuan))) {
              throw new Error("合成持久层拒绝不对应已签结算的成本冲减");
            }
          } else if (written.row.sourceImpactKey !== "contract_commitment_reference" || written.row.impactKind !== "contract_commitment_reference" || (written.row.amountYuan === null ? written.row.direction !== "notice" : !["increase", "decrease"].includes(String(written.row.direction))) || written.row.subjectRole !== "debtor" || written.row.subjectKind !== storedFact.debtorSubjectKind || written.row.subjectId !== storedFact.debtorSubjectId || (written.row.amountYuan === null ? storedFact.amountYuan !== null : storedFact.amountYuan === null || !new Prisma.Decimal(String(written.row.amountYuan)).equals(String(storedFact.amountYuan)))) throw new Error("合成持久层拒绝不对应原合同承诺的影响");
        }
        storedImpacts.push(written.row);
        if (storedFact) storedFact.impacts = storedImpacts;
        return [{ id: written.row.id }];
      }
      if (!storedFact) {
        storedFact = {
          id: "fact-1",
          projectId: "project-1",
          sourceType: "expense_claim",
          sourceBusinessId: "expense-1",
          sourceVersion: 1,
          sourceBusinessCode: "BX-001",
          occurredAt: new Date("2026-08-14T00:00:00.000Z"),
          confirmedAt: new Date("2026-08-14T01:00:00.000Z"),
          affiliateAssignmentId: "assignment-1",
          affiliateBusinessPartyVersionId: "affiliate-version-1",
          affiliateNameSnapshot: "施工企业",
          affiliateCreditCodeSnapshot: "91110000000000000A",
          operatingLedgerEffectiveDateSnapshot: new Date("2026-08-01T00:00:00.000Z"),
          isBeforeOperatingLedgerEffectiveDate: false,
          historicalTakeoverBatchId: null,
          factKind: "expense",
          operatingLevel: "project",
          evidenceLevel: "A",
          amountCents: 1000n,
          currencyCode: "CNY",
          direction: "outflow",
          debtorSubjectKind: null,
          debtorSubjectId: null,
          creditorSubjectKind: null,
          creditorSubjectId: null,
          approvedPayerSubjectKind: null,
          approvedPayerSubjectId: null,
          actualPayerSubjectKind: null,
          actualPayerSubjectId: null,
          payeeSubjectKind: null,
          payeeSubjectId: null,
          costBearingCompanySubjectKind: "participating_company",
          costBearingCompanySubjectId: "company-1",
          subjectSnapshot: {
            costBearingCompany: {
              kind: "participating_company",
              id: "company-1",
              companyEntityId: "company-1",
              companyEntityVersionId: "company-version-1",
              name: "我方公司",
              creditCode: "91110000000000000B"
            }
          },
          sourceSnapshot: { businessCode: "BX-001", reason: "项目日常费用" },
          basisSnapshot: null,
          entryKind: "original",
          adjustsFactId: null,
          confirmedByUserId: "actor-1",
          impacts: storedImpacts
        };
        controlledWriteCount += 1;
        return [storedFact];
      }

      const created =
        controlledWriteCount === 1
          ? {
              id: "impact-1",
              factId: "fact-1",
              projectId: "project-1",
              sourceImpactKey: "cost",
              impactKind: "confirmed_cost",
              amountCents: 1000n,
              direction: "increase",
              subjectRole: "cost_bearing_company",
              subjectKind: "participating_company",
              subjectId: "company-1",
              costCategoryCode: "project_daily_expense",
              fundPurpose: null,
              description: null,
              createdAt: new Date("2026-09-18T12:00:00.000Z"),
              impactSnapshot: {
                subjectSnapshot: {
                  kind: "participating_company",
                  id: "company-1",
                  companyEntityId: "company-1",
                  companyEntityVersionId: "company-version-1",
                  name: "我方公司",
                  creditCode: "91110000000000000B"
                }
              }
            }
          : {
              id: `impact-${controlledWriteCount}`,
              createdAt: new Date("2026-09-18T12:00:00.000Z")
            };
      controlledWriteCount += 1;
      storedImpacts.push(created);
      storedFact.impacts = storedImpacts;
      return [created];
    }),
    user: { findUnique: jest.fn().mockResolvedValue(options.user ?? null) },
    projectMember: { findMany: jest.fn().mockResolvedValue(options.projectMembers ?? []) },
    userPosition: { findMany: jest.fn().mockResolvedValue([]) },
    position: { findMany: jest.fn().mockResolvedValue([]) },
    project: { findUnique: jest.fn().mockResolvedValue(options.project ?? null) },
    projectAffiliateAssignment: {
      findFirst: jest.fn().mockResolvedValue(options.assignment ?? null)
    },
    projectParticipatingCompany: {
      findFirst: jest.fn().mockResolvedValue({
        id: "participant-1",
        companyEntityId: "company-1",
        companyEntityVersionId: "company-version-1",
        companyNameSnapshot: "我方公司",
        companyCreditCodeSnapshot: "91110000000000000B"
      })
    },
    operatingFact: {
      findMany: jest.fn().mockImplementation(async () => storedFact ? [{ ...storedFact, impacts: storedImpacts }] : []),
      findUnique: jest.fn().mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
        if (where.id) return options.originalFact ?? null;
        return storedFact;
      }),
      create: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
        storedFact = {
          ...data,
          id: "fact-1",
          projectId: data.projectId,
          sourceType: data.sourceType,
          sourceBusinessId: data.sourceBusinessId,
          impacts: storedImpacts
        };
        return storedFact;
      }),
      update: jest.fn(),
      delete: jest.fn()
    },
    operatingImpactEntry: {
      findUnique: jest.fn().mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
        if (options.persistControlledRows && where.id) return storedImpacts.find(impact => impact.id === where.id) ?? null;
        const key = where.sourceType_sourceBusinessId_sourceImpactKey as Record<string, string> | undefined;
        return storedImpacts.find((impact) => impact.sourceImpactKey === key?.sourceImpactKey) ?? null;
      }),
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
        const created = { ...data, id: `impact-${storedImpacts.length + 1}` };
        storedImpacts.push(created);
        if (storedFact) storedFact.impacts = storedImpacts;
        return created;
      })
    },
    projectCloseAggregate: {
      findUnique: jest.fn().mockResolvedValue(options.closeAggregate ?? null),
      upsert: jest.fn().mockResolvedValue(options.closeAggregate ?? { projectId: "project-1" }),
      update: jest.fn().mockResolvedValue({})
    },
    projectCloseImpact: {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: "close-impact-1" })
    },
    projectCloseStageVersion: {
      findMany: jest.fn().mockResolvedValue(options.closeStages ?? []),
      create: jest.fn().mockResolvedValue({})
    }
  };

  return {
    ...tx,
    $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx))
  };
}
