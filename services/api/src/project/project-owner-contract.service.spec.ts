import { BadRequestException, ConflictException, ForbiddenException } from "@nestjs/common";
import { ProjectOwnerContractService } from "./project-owner-contract.service";

describe("ProjectOwnerContractService", () => {
  const SHA = "a".repeat(64);

  function buildHarness() {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: {
        findUnique: jest.fn().mockResolvedValue({
          id: "proj-1",
          name: "测试总包项目",
          code: "PRJ-001",
          isActive: true
        })
      },
      userPosition: {
        findMany: jest.fn().mockResolvedValue([{ positionId: "pos-dir" }])
      },
      projectMember: {
        findMany: jest.fn().mockResolvedValue([])
      },
      position: {
        findMany: jest.fn().mockResolvedValue([{ id: "pos-dir", key: "contract_director" }])
      },
      projectAffiliateAssignment: {
        findFirst: jest.fn().mockResolvedValue({
          id: "aff-1",
          affiliateNameSnapshot: "中建某局集团有限公司",
          affiliateCreditCodeSnapshot: "91110000100000001X"
        })
      },
      projectOwnerContract: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "oc-1",
            projectId: "proj-1",
            ownerName: "厦门市某建设投资有限公司",
            contractName: "一期工程施工总承包合同",
            contractCode: "YZ-2026-001",
            signedAt: new Date("2026-06-01T00:00:00Z"),
            amountNature: "fixed",
            amountCents: 100_000_000n,
            estimatedAmountCents: null,
            taxRateBps: 900,
            pricingMethod: "固定总价",
            paymentTermsSummary: "按月进度80%支付",
            retentionSummary: "3%质保金",
            affiliateAssignmentId: "aff-1",
            affiliateBusinessPartyVersionId: "bpv-1",
            affiliateNameSnapshot: "中建某局集团有限公司",
            affiliateCreditCodeSnapshot: "91110000100000001X",
            fileId: "file-oc-1",
            documentVersion: 1,
            fileContentSha256Snapshot: SHA,
            recordedByUserId: "director-1",
            recordedByRoleKey: "contract_director",
            confirmedByUserId: "director-1",
            confirmedAt: new Date("2026-06-02T00:00:00Z"),
            selfConfirmed: true,
            selfConfirmReason: "主管现场核验签章原件",
            status: "effective",
            returnReason: null,
            returnedByUserId: null,
            returnedAt: null,
            withdrawnByUserId: null,
            withdrawnAt: null,
            withdrawReason: null,
            voidedAt: null,
            voidedByUserId: null,
            voidReason: null,
            createdAt: new Date("2026-06-01T00:00:00Z"),
            updatedAt: new Date("2026-06-02T00:00:00Z")
          }
        ]),
        findFirst: jest.fn(),
        findUniqueOrThrow: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn()
      },
      projectOwnerContractSupplement: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "supp-1",
            projectId: "proj-1",
            ownerContractId: "oc-1",
            supplementCode: "YZ-2026-001-B1",
            supplementName: "增加室外管网补充协议",
            signedAt: new Date("2026-08-01T00:00:00Z"),
            changeDirection: "increase",
            amountDeltaCents: 20_000_000n,
            summary: "新增室外管网工程量",
            fileId: "file-supp-1",
            documentVersion: 1,
            fileContentSha256Snapshot: SHA,
            recordedByUserId: "staff-1",
            recordedByRoleKey: "contract_staff",
            status: "effective",
            confirmedByUserId: "director-1",
            confirmedAt: new Date("2026-08-02T00:00:00Z"),
            selfConfirmed: false,
            selfConfirmReason: null,
            returnReason: null,
            returnedByUserId: null,
            returnedAt: null,
            withdrawnByUserId: null,
            withdrawnAt: null,
            withdrawReason: null,
            voidedAt: null,
            voidedByUserId: null,
            voidReason: null,
            createdAt: new Date("2026-08-01T00:00:00Z"),
            updatedAt: new Date("2026-08-02T00:00:00Z")
          }
        ]),
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findUniqueOrThrow: jest.fn()
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "director-1", name: "合同主管" },
          { id: "staff-1", name: "合同专员" }
        ])
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-supp-2",
          uploadedByUserId: "director-1",
          storageStatus: "active",
          contentSha256: SHA
        })
      }
    };
    const prisma = {
      $transaction: jest.fn(async (work: (client: typeof tx) => unknown) => work(tx))
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
    const service = new ProjectOwnerContractService(prisma as never, audit as never, auth as never);
    return { service, tx, audit, auth };
  }

  it("lists project owner contracts with effective total including confirmed supplements and director record action", async () => {
    const { service } = buildHarness();
    const res = await service.listByProject("proj-1", "director-1");

    expect(res.availableActions).toEqual(["record_owner_contract"]);
    expect(res.canSelfConfirm).toBe(true);
    expect(res.summary).toMatchObject({
      totalCount: 1,
      effectiveCount: 1,
      effectiveFixedTotalCents: "120000000"
    });
    expect(res.contracts[0]).toMatchObject({
      contractCode: "YZ-2026-001",
      effectiveAmountCents: "120000000",
      supplementDeltaCents: "20000000",
      selfConfirmed: true
    });
  });

  it("requires selfConfirmReason when contract_director self-confirms their own supplement and logs 主管自录自认", async () => {
    const { service, tx, audit } = buildHarness();
    tx.projectOwnerContract.findFirst.mockResolvedValue({
      id: "oc-1",
      amountNature: "fixed",
      amountCents: 100_000_000n,
      estimatedAmountCents: null
    });
    tx.projectOwnerContractSupplement.findFirst.mockResolvedValue({
      id: "supp-self",
      projectId: "proj-1",
      ownerContractId: "oc-1",
      changeDirection: "increase",
      amountDeltaCents: 5_000_000n,
      recordedByUserId: "director-1",
      status: "pending_confirm"
    });
    tx.projectOwnerContractSupplement.update.mockResolvedValue({
      id: "supp-self",
      projectId: "proj-1",
      ownerContractId: "oc-1",
      supplementCode: "YZ-B2",
      supplementName: "增项协议",
      signedAt: new Date("2026-09-01T00:00:00Z"),
      changeDirection: "increase",
      amountDeltaCents: 5_000_000n,
      summary: "新增项",
      fileId: "file-supp-2",
      documentVersion: 1,
      fileContentSha256Snapshot: SHA,
      recordedByUserId: "director-1",
      recordedByRoleKey: "contract_director",
      status: "effective",
      confirmedByUserId: "director-1",
      confirmedAt: new Date(),
      selfConfirmed: true,
      selfConfirmReason: "主管原件核对无误",
      returnReason: null,
      returnedAt: null,
      withdrawReason: null,
      withdrawnAt: null,
      voidReason: null,
      voidedAt: null,
      createdAt: new Date(),
      updatedAt: new Date()
    });

    await expect(
      service.confirmSupplement("proj-1", "oc-1", "supp-self", "director-1", {
        confirmationPassword: "pw"
      })
    ).rejects.toThrow(BadRequestException);

    const confirmed = await service.confirmSupplement("proj-1", "oc-1", "supp-self", "director-1", {
      confirmationPassword: "pw",
      selfConfirmReason: "主管原件核对无误"
    });
    expect(confirmed.selfConfirmed).toBe(true);
    expect(audit.record).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        action: "project.owner_contract_supplement.confirm",
        metadata: expect.objectContaining({
          selfConfirmed: true,
          auditTag: "主管自录自认"
        })
      })
    );
  });

  it("blocks another user from withdrawing someone else's pending owner contract", async () => {
    const { service, tx } = buildHarness();
    tx.projectOwnerContract.findFirst.mockResolvedValue({
      id: "oc-pending",
      projectId: "proj-1",
      recordedByUserId: "staff-1",
      status: "pending_confirm"
    });

    await expect(
      service.withdrawOwnerContract("proj-1", "oc-pending", "director-1", {})
    ).rejects.toThrow(ForbiddenException);
  });

  it("strictly isolates project-only employees and super_admin from owner contracts while allowing material_director read-only detail (Wave 1)", async () => {
    const { service, tx } = buildHarness();
    tx.userPosition.findMany.mockResolvedValue([]);
    tx.projectMember.findMany.mockResolvedValue([{ positionKey: "employee" }]);
    tx.position.findMany.mockResolvedValue([]);
    const effectiveContract = (await tx.projectOwnerContract.findMany())[0];

    await expect(service.listByProject("proj-1", "emp-1")).rejects.toThrow(
      ForbiddenException
    );

    tx.projectOwnerContract.findFirst.mockResolvedValueOnce(effectiveContract);
    await expect(service.getDetail("proj-1", "oc-1", "emp-1")).rejects.toThrow(
      ForbiddenException
    );

    tx.userPosition.findMany.mockResolvedValue([{ positionId: "pos-md", projectId: null }]);
    tx.projectMember.findMany.mockResolvedValue([]);
    tx.position.findMany.mockResolvedValue([{ id: "pos-md", key: "material_director" }]);
    tx.projectOwnerContract.findFirst.mockResolvedValueOnce(effectiveContract);
    const mdDetail = await service.getDetail("proj-1", "oc-1", "md-1");
    expect(mdDetail.contract.contractCode).toBe("YZ-2026-001");
    expect(mdDetail.contract.amountCents).toBe("100000000");

    tx.userPosition.findMany.mockResolvedValue([{ positionId: "pos-sa", projectId: null }]);
    tx.position.findMany.mockResolvedValue([{ id: "pos-sa", key: "super_admin" }]);
    await expect(service.listByProject("proj-1", "admin-1")).rejects.toThrow(
      ForbiddenException
    );
  });

  it("blocks global-only employees without project membership from reading project owner contracts (P1-4)", async () => {
    const { service, tx } = buildHarness();
    tx.userPosition.findMany.mockImplementation(({ where }: { where: { projectId: string | null } }) =>
      Promise.resolve(where.projectId === null ? [{ positionId: "pos-emp" }] : [])
    );
    tx.projectMember.findMany.mockResolvedValue([]);
    tx.position.findMany.mockResolvedValue([{ id: "pos-emp", key: "employee" }]);

    await expect(service.listByProject("proj-1", "outsider-emp")).rejects.toThrow(
      ForbiddenException
    );
  });

  describe("Wave 3 B1/B2 owner contract & supplement withdraw-to-draft lifecycle", () => {
    const SHA_2 = "b".repeat(64);

    function makeOwnerContractRow(overrides: Record<string, unknown> = {}) {
      return {
        id: "oc-pending",
        projectId: "proj-1",
        ownerName: "厦门市某建设投资有限公司",
        contractName: "一期工程施工总承包合同",
        contractCode: "YZ-2026-002",
        signedAt: new Date("2026-06-01T00:00:00Z"),
        amountNature: "fixed",
        amountCents: 100_000_000n,
        estimatedAmountCents: null,
        taxRateBps: 900,
        pricingMethod: "固定总价",
        paymentTermsSummary: "按月进度80%支付",
        retentionSummary: "3%质保金",
        affiliateAssignmentId: "aff-1",
        affiliateBusinessPartyVersionId: "bpv-1",
        affiliateNameSnapshot: "中建某局集团有限公司",
        affiliateCreditCodeSnapshot: "91110000100000001X",
        generalContractorCompanyEntityId: null,
        generalContractorCompanyEntityVersionId: null,
        generalContractorNameSnapshot: null,
        generalContractorCreditCodeSnapshot: null,
        fileId: "file-oc-2",
        documentVersion: 1,
        fileContentSha256Snapshot: SHA,
        recordedByUserId: "staff-1",
        recordedByRoleKey: "contract_staff",
        confirmedByUserId: null,
        confirmedAt: null,
        selfConfirmed: false,
        selfConfirmReason: null,
        status: "pending_confirm",
        returnReason: null,
        returnedByUserId: null,
        returnedAt: null,
        withdrawnByUserId: null,
        withdrawnAt: null,
        withdrawReason: null,
        voidedAt: null,
        voidedByUserId: null,
        voidReason: null,
        createdAt: new Date("2026-06-01T00:00:00Z"),
        updatedAt: new Date("2026-06-01T00:00:00Z"),
        ...overrides
      };
    }

    function makeSupplementRow(overrides: Record<string, unknown> = {}) {
      return {
        id: "supp-pending",
        projectId: "proj-1",
        ownerContractId: "oc-1",
        supplementCode: "YZ-2026-001-B2",
        supplementName: "增加精装范围补充协议",
        signedAt: new Date("2026-09-01T00:00:00Z"),
        changeDirection: "increase",
        amountDeltaCents: 15_000_000n,
        summary: "新增精装工程",
        fileId: "file-supp-2",
        documentVersion: 1,
        fileContentSha256Snapshot: SHA,
        recordedByUserId: "staff-1",
        recordedByRoleKey: "contract_staff",
        status: "pending_confirm",
        confirmedByUserId: null,
        confirmedAt: null,
        selfConfirmed: false,
        selfConfirmReason: null,
        returnReason: null,
        returnedByUserId: null,
        returnedAt: null,
        withdrawnByUserId: null,
        withdrawnAt: null,
        withdrawReason: null,
        voidedAt: null,
        voidedByUserId: null,
        voidReason: null,
        createdAt: new Date("2026-09-01T00:00:00Z"),
        updatedAt: new Date("2026-09-01T00:00:00Z"),
        ...overrides
      };
    }

    it("withdraws pending owner contract to draft with FOR UPDATE lock, optional reason, no password, and audit log", async () => {
      const { service, tx, audit, auth } = buildHarness();
      const pending = makeOwnerContractRow({ status: "pending_confirm" });
      tx.projectOwnerContract.findFirst.mockResolvedValue(pending);
      tx.projectOwnerContract.update.mockImplementation(async ({ data }) => ({
        ...pending,
        ...data
      }));

      const result = await service.withdrawOwnerContract("proj-1", "oc-pending", "staff-1", {});
      expect(result.status).toBe("draft");
      expect(result.withdrawReason).toBeNull();
      expect(auth.confirmPassword).not.toHaveBeenCalled();
      // Project lock + ProjectOwnerContract row FOR UPDATE lock
      expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
      expect(tx.projectOwnerContract.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: "oc-pending" },
          data: expect.objectContaining({
            status: "draft",
            withdrawnByUserId: "staff-1",
            withdrawReason: null
          })
        })
      );
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          actorUserId: "staff-1",
          action: "project.owner_contract.withdraw",
          businessType: "project_owner_contract",
          businessId: "oc-pending",
          metadata: expect.objectContaining({
            previousStatus: "pending_confirm",
            nextStatus: "draft",
            reason: null
          })
        })
      );
    });

    it("returns 409 Conflict when withdrawing an effective or voided owner contract", async () => {
      const { service, tx } = buildHarness();
      tx.projectOwnerContract.findFirst.mockResolvedValueOnce(
        makeOwnerContractRow({
          status: "effective",
          confirmedByUserId: "director-1",
          confirmedAt: new Date()
        })
      );
      await expect(
        service.withdrawOwnerContract("proj-1", "oc-pending", "staff-1", { reason: "尝试撤回已生效" })
      ).rejects.toThrow(ConflictException);

      tx.projectOwnerContract.findFirst.mockResolvedValueOnce(
        makeOwnerContractRow({
          status: "voided",
          voidedAt: new Date(),
          voidedByUserId: "director-1"
        })
      );
      await expect(
        service.withdrawOwnerContract("proj-1", "oc-pending", "staff-1", {})
      ).rejects.toThrow(ConflictException);
    });

    it("edits owner contract draft including file replacement with sha256 snapshot refresh, enforcing draft status and submitter", async () => {
      const { service, tx, audit } = buildHarness();
      const draft = makeOwnerContractRow({ status: "draft" });
      tx.projectOwnerContract.findFirst
        .mockResolvedValueOnce(draft) // load existing
        .mockResolvedValueOnce(null); // check conflictingFile
      tx.fileObject.findUnique.mockResolvedValueOnce({
        id: "file-oc-new",
        uploadedByUserId: "staff-1",
        storageStatus: "active",
        contentSha256: SHA_2
      });
      tx.projectOwnerContract.update.mockImplementation(async ({ data }) => ({
        ...draft,
        ...data
      }));

      const updated = await service.updateOwnerContractDraft("proj-1", "oc-pending", "staff-1", {
        contractName: "一期工程施工总承包合同（修订版）",
        amountCents: "125000000",
        fileId: "file-oc-new"
      });
      expect(updated.status).toBe("draft");
      expect(updated.contractName).toBe("一期工程施工总承包合同（修订版）");
      expect(updated.amountCents).toBe("125000000");
      expect(updated.fileId).toBe("file-oc-new");
      expect(updated.fileContentSha256Snapshot).toBe(SHA_2);
      expect(updated.documentVersion).toBe(2);
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: "project.owner_contract.draft_update",
          businessId: "oc-pending",
          metadata: expect.objectContaining({
            fileId: "file-oc-new",
            fileContentSha256Snapshot: SHA_2,
            documentVersion: 2
          })
        })
      );

      // Other user -> 403
      tx.projectOwnerContract.findFirst.mockResolvedValueOnce(draft);
      await expect(
        service.updateOwnerContractDraft("proj-1", "oc-pending", "director-1", {
          contractName: "越权修改"
        })
      ).rejects.toThrow(ForbiddenException);

      // Effective -> 409
      tx.projectOwnerContract.findFirst.mockResolvedValueOnce(
        makeOwnerContractRow({ status: "effective" })
      );
      await expect(
        service.updateOwnerContractDraft("proj-1", "oc-pending", "staff-1", {
          contractName: "修改已生效"
        })
      ).rejects.toThrow(ConflictException);
    });

    it("resubmits owner contract from draft and legacy withdrawn to pending_confirm and rejects effective or non-submitter", async () => {
      const { service, tx, audit } = buildHarness();
      const draft = makeOwnerContractRow({
        status: "draft",
        withdrawReason: "需要改金额",
        withdrawnByUserId: "staff-1",
        withdrawnAt: new Date()
      });
      tx.projectOwnerContract.findFirst
        .mockResolvedValueOnce(draft) // existing
        .mockResolvedValueOnce(null) // code conflict
        .mockResolvedValueOnce(null); // file conflict
      tx.projectOwnerContract.update.mockImplementation(async ({ data }) => ({
        ...draft,
        ...data
      }));

      const resubmitted = await service.resubmitOwnerContract("proj-1", "oc-pending", "staff-1", {
        amountCents: "110000000"
      });
      expect(resubmitted.status).toBe("pending_confirm");
      expect(resubmitted.amountCents).toBe("110000000");
      expect(resubmitted.withdrawReason).toBeNull();
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: "project.owner_contract.resubmit",
          metadata: expect.objectContaining({
            previousStatus: "draft",
            nextStatus: "pending_confirm"
          })
        })
      );

      // Historical withdrawn compatibility
      const legacyWithdrawn = makeOwnerContractRow({ status: "withdrawn" });
      tx.projectOwnerContract.findFirst
        .mockResolvedValueOnce(legacyWithdrawn)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null);
      const fromWithdrawn = await service.resubmitOwnerContract("proj-1", "oc-pending", "staff-1", {});
      expect(fromWithdrawn.status).toBe("pending_confirm");

      // Non-submitter -> 403
      tx.projectOwnerContract.findFirst.mockResolvedValueOnce(draft);
      await expect(
        service.resubmitOwnerContract("proj-1", "oc-pending", "director-1", {})
      ).rejects.toThrow(ForbiddenException);

      // Effective -> 409
      tx.projectOwnerContract.findFirst.mockResolvedValueOnce(
        makeOwnerContractRow({ status: "effective" })
      );
      await expect(
        service.resubmitOwnerContract("proj-1", "oc-pending", "staff-1", {})
      ).rejects.toThrow(ConflictException);
    });

    it("abandons owner contract from draft or legacy withdrawn and rejects effective or non-submitter", async () => {
      const { service, tx, audit } = buildHarness();
      const draft = makeOwnerContractRow({ status: "draft" });
      tx.projectOwnerContract.findFirst.mockResolvedValueOnce(draft);
      tx.projectOwnerContract.update.mockImplementation(async ({ data }) => ({
        ...draft,
        ...data
      }));

      const abandoned = await service.abandonOwnerContract("proj-1", "oc-pending", "staff-1", {
        reason: "重复登记放弃"
      });
      expect(abandoned.status).toBe("abandoned");
      expect(abandoned.confirmedByUserId).toBeNull();
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: "project.owner_contract.abandon",
          metadata: expect.objectContaining({
            previousStatus: "draft",
            nextStatus: "abandoned",
            reason: "重复登记放弃"
          })
        })
      );

      // Legacy withdrawn -> abandoned
      const legacyWithdrawn = makeOwnerContractRow({ status: "withdrawn" });
      tx.projectOwnerContract.findFirst.mockResolvedValueOnce(legacyWithdrawn);
      const abandonedLegacy = await service.abandonOwnerContract("proj-1", "oc-pending", "staff-1", {});
      expect(abandonedLegacy.status).toBe("abandoned");

      // Non-submitter -> 403
      tx.projectOwnerContract.findFirst.mockResolvedValueOnce(draft);
      await expect(
        service.abandonOwnerContract("proj-1", "oc-pending", "director-1", {})
      ).rejects.toThrow(ForbiddenException);

      // Effective -> 409
      tx.projectOwnerContract.findFirst.mockResolvedValueOnce(
        makeOwnerContractRow({ status: "effective" })
      );
      await expect(
        service.abandonOwnerContract("proj-1", "oc-pending", "staff-1", {})
      ).rejects.toThrow(ConflictException);
    });

    it("withdraws pending supplement to draft, enforces 403 for non-submitter and 409 for effective", async () => {
      const { service, tx, audit, auth } = buildHarness();
      const pendingSupp = makeSupplementRow({ status: "pending_confirm" });
      tx.projectOwnerContractSupplement.findFirst.mockResolvedValueOnce(pendingSupp);
      tx.projectOwnerContractSupplement.update.mockImplementation(async ({ data }) => ({
        ...pendingSupp,
        ...data
      }));

      const withdrawn = await service.withdrawSupplement("proj-1", "oc-1", "supp-pending", "staff-1", {
        reason: "金额填错"
      });
      expect(withdrawn.status).toBe("draft");
      expect(withdrawn.withdrawReason).toBe("金额填错");
      expect(auth.confirmPassword).not.toHaveBeenCalled();
      expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: "project.owner_contract_supplement.withdraw",
          metadata: expect.objectContaining({
            previousStatus: "pending_confirm",
            nextStatus: "draft",
            reason: "金额填错"
          })
        })
      );

      // Non-submitter -> 403
      tx.projectOwnerContractSupplement.findFirst.mockResolvedValueOnce(pendingSupp);
      await expect(
        service.withdrawSupplement("proj-1", "oc-1", "supp-pending", "director-1", {})
      ).rejects.toThrow(ForbiddenException);

      // Effective -> 409
      tx.projectOwnerContractSupplement.findFirst.mockResolvedValueOnce(
        makeSupplementRow({ status: "effective", confirmedByUserId: "director-1", confirmedAt: new Date() })
      );
      await expect(
        service.withdrawSupplement("proj-1", "oc-1", "supp-pending", "staff-1", {})
      ).rejects.toThrow(ConflictException);
    });

    it("edits, resubmits (draft & legacy withdrawn), and abandons supplement with file sha256 refresh and guards", async () => {
      const { service, tx, audit } = buildHarness();
      const draftSupp = makeSupplementRow({ status: "draft" });

      // Edit draft with file replacement
      tx.projectOwnerContractSupplement.findFirst
        .mockResolvedValueOnce(draftSupp)
        .mockResolvedValueOnce(null); // no conflicting file
      tx.fileObject.findUnique.mockResolvedValueOnce({
        id: "file-supp-new",
        uploadedByUserId: "staff-1",
        storageStatus: "active",
        contentSha256: SHA_2
      });
      tx.projectOwnerContractSupplement.update.mockImplementation(async ({ data }) => ({
        ...draftSupp,
        ...data
      }));

      const edited = await service.updateSupplementDraft("proj-1", "oc-1", "supp-pending", "staff-1", {
        supplementName: "增加精装范围补充协议（修正版）",
        amountDeltaCents: "18000000",
        fileId: "file-supp-new"
      });
      expect(edited.status).toBe("draft");
      expect(edited.amountDeltaCents).toBe("18000000");
      expect(edited.fileId).toBe("file-supp-new");
      expect(edited.fileContentSha256Snapshot).toBe(SHA_2);
      expect(edited.documentVersion).toBe(2);
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({ action: "project.owner_contract_supplement.draft_update" })
      );

      // Resubmit draft -> pending_confirm
      tx.projectOwnerContractSupplement.findFirst
        .mockResolvedValueOnce(draftSupp)
        .mockResolvedValueOnce(null) // code conflict
        .mockResolvedValueOnce(null); // file conflict
      tx.projectOwnerContract.findFirst.mockResolvedValueOnce(
        makeOwnerContractRow({ id: "oc-1", status: "effective" })
      );
      const resubmitted = await service.resubmitSupplement("proj-1", "oc-1", "supp-pending", "staff-1", {
        summary: "重新核对后提交"
      });
      expect(resubmitted.status).toBe("pending_confirm");
      expect(resubmitted.summary).toBe("重新核对后提交");
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: "project.owner_contract_supplement.resubmit",
          metadata: expect.objectContaining({
            previousStatus: "draft",
            nextStatus: "pending_confirm"
          })
        })
      );

      // Historical withdrawn supplement -> resubmit
      const legacyWithdrawnSupp = makeSupplementRow({ status: "withdrawn" });
      tx.projectOwnerContractSupplement.findFirst
        .mockResolvedValueOnce(legacyWithdrawnSupp)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null);
      tx.projectOwnerContract.findFirst.mockResolvedValueOnce(
        makeOwnerContractRow({ id: "oc-1", status: "effective" })
      );
      const resubmittedLegacy = await service.resubmitSupplement(
        "proj-1",
        "oc-1",
        "supp-pending",
        "staff-1",
        {}
      );
      expect(resubmittedLegacy.status).toBe("pending_confirm");

      // Abandon draft -> abandoned
      tx.projectOwnerContractSupplement.findFirst.mockResolvedValueOnce(draftSupp);
      const abandoned = await service.abandonSupplement("proj-1", "oc-1", "supp-pending", "staff-1", {
        reason: "取消该补充协议"
      });
      expect(abandoned.status).toBe("abandoned");
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: "project.owner_contract_supplement.abandon",
          metadata: expect.objectContaining({
            previousStatus: "draft",
            nextStatus: "abandoned",
            reason: "取消该补充协议"
          })
        })
      );

      // Non-submitter 403 & effective 409 on abandon
      tx.projectOwnerContractSupplement.findFirst.mockResolvedValueOnce(draftSupp);
      await expect(
        service.abandonSupplement("proj-1", "oc-1", "supp-pending", "director-1", {})
      ).rejects.toThrow(ForbiddenException);

      tx.projectOwnerContractSupplement.findFirst.mockResolvedValueOnce(
        makeSupplementRow({ status: "effective" })
      );
      await expect(
        service.abandonSupplement("proj-1", "oc-1", "supp-pending", "staff-1", {})
      ).rejects.toThrow(ConflictException);
    });

    it("exposes draft and legacy withdrawn availableActions only for the original submitter", async () => {
      const { service, tx } = buildHarness();
      tx.projectOwnerContract.findMany.mockResolvedValue([
        makeOwnerContractRow({ id: "oc-draft", status: "draft", recordedByUserId: "director-1" }),
        makeOwnerContractRow({ id: "oc-withdrawn", status: "withdrawn", recordedByUserId: "director-1" }),
        makeOwnerContractRow({ id: "oc-other-draft", status: "draft", recordedByUserId: "staff-1" }),
        makeOwnerContractRow({ id: "oc-abandoned", status: "abandoned", recordedByUserId: "director-1" })
      ]);
      tx.projectOwnerContractSupplement.findMany.mockResolvedValue([
        makeSupplementRow({ id: "s-draft", ownerContractId: "oc-draft", status: "draft", recordedByUserId: "director-1" }),
        makeSupplementRow({ id: "s-withdrawn", ownerContractId: "oc-draft", status: "withdrawn", recordedByUserId: "director-1" })
      ]);

      const res = await service.listByProject("proj-1", "director-1");
      const byId = new Map(res.contracts.map((c) => [c.id, c]));
      expect(byId.get("oc-draft")?.availableActions).toEqual(["edit_draft", "resubmit", "abandon"]);
      expect(byId.get("oc-withdrawn")?.availableActions).toEqual(["resubmit", "abandon"]);
      expect(byId.get("oc-other-draft")).toBeUndefined();
      expect(byId.get("oc-abandoned")?.availableActions).toEqual([]);

      const suppById = new Map((byId.get("oc-draft")?.supplements ?? []).map((s) => [s.id, s]));
      expect(suppById.get("s-draft")?.availableActions).toEqual(["edit_draft", "resubmit", "abandon"]);
      expect(suppById.get("s-withdrawn")?.availableActions).toEqual(["resubmit", "abandon"]);
    });

    it("hydrates fileName and fileMimeType for owner contracts and supplements from FileObject", async () => {
      const { service, tx } = buildHarness();
      tx.projectOwnerContract.findMany.mockResolvedValue([
        makeOwnerContractRow({ id: "oc-img", status: "effective", fileId: "file-main-png" })
      ]);
      tx.projectOwnerContractSupplement.findMany.mockResolvedValue([
        makeSupplementRow({ id: "supp-img", ownerContractId: "oc-img", status: "effective", fileId: "file-supp-jpg" })
      ]);
      Object.assign(tx, {
        fileObject: {
          findMany: jest.fn().mockResolvedValue([
            { id: "file-main-png", originalName: "业主主合同扫描件.png", mimeType: "image/png" },
            { id: "file-supp-jpg", originalName: "业主补充协议.jpg", mimeType: "image/jpeg" }
          ])
        }
      });

      const res = await service.listByProject("proj-1", "director-1");
      expect(res.contracts[0]).toMatchObject({
        fileId: "file-main-png",
        fileName: "业主主合同扫描件.png",
        fileMimeType: "image/png"
      });
      expect(res.contracts[0]?.supplements[0]).toMatchObject({
        fileId: "file-supp-jpg",
        fileName: "业主补充协议.jpg",
        fileMimeType: "image/jpeg"
      });
    });

    it("B11: treats legacy status='confirmed' owner contracts and supplements as effective for totals and actions", async () => {
      const { service, tx } = buildHarness();
      tx.projectOwnerContract.findMany.mockResolvedValue([
        makeOwnerContractRow({
          id: "oc-confirmed",
          status: "confirmed",
          amountCents: 100_000_000n
        })
      ]);
      tx.projectOwnerContractSupplement.findMany.mockResolvedValue([
        makeSupplementRow({
          id: "supp-confirmed",
          ownerContractId: "oc-confirmed",
          status: "confirmed",
          changeDirection: "increase",
          amountDeltaCents: 5_000_000n
        })
      ]);

      const res = await service.listByProject("proj-1", "director-1");
      expect(res.summary.effectiveCount).toBe(1);
      expect(res.summary.effectiveFixedTotalCents).toBe("105000000");
      expect(res.contracts[0]?.availableActions).toEqual(["record_supplement", "void"]);
      expect(res.contracts[0]?.supplements[0]?.availableActions).toEqual(["void"]);
    });

    it("R2 P1-2(c): hides another user's returned/withdrawn owner contracts and supplements in listByProject, listVisibleLedger, and getDetail", async () => {
      const { service, tx } = buildHarness();
      const ownEffective = makeOwnerContractRow({
        id: "oc-eff",
        status: "effective",
        recordedByUserId: "staff-1"
      });
      const otherReturned = makeOwnerContractRow({
        id: "oc-other-ret",
        status: "returned",
        recordedByUserId: "staff-1"
      });
      const otherWithdrawn = makeOwnerContractRow({
        id: "oc-other-wd",
        status: "withdrawn",
        recordedByUserId: "staff-1"
      });
      const otherSuppReturned = makeSupplementRow({
        id: "supp-other-ret",
        ownerContractId: "oc-eff",
        status: "returned",
        recordedByUserId: "staff-1"
      });
      const otherSuppWithdrawn = makeSupplementRow({
        id: "supp-other-wd",
        ownerContractId: "oc-eff",
        status: "withdrawn",
        recordedByUserId: "staff-1"
      });
      tx.projectOwnerContract.findMany.mockResolvedValue([
        ownEffective,
        otherReturned,
        otherWithdrawn
      ]);
      tx.projectOwnerContractSupplement.findMany.mockResolvedValue([
        otherSuppReturned,
        otherSuppWithdrawn
      ]);
      (tx as Record<string, unknown>).project = {
        ...tx.project,
        findMany: jest.fn().mockResolvedValue([
          { id: "proj-1", name: "测试总包项目", code: "PRJ-001", isActive: true, contractingMode: "external_construction_enterprise" }
        ])
      };

      // contract_director MUST NOT see staff-1's returned/withdrawn owner contracts or supplements
      const dirProjectList = await service.listByProject("proj-1", "director-1");
      expect(dirProjectList.contracts.map((c) => c.id)).toEqual(["oc-eff"]);
      expect(dirProjectList.contracts[0]?.supplements).toEqual([]);

      const ledgerService = new ProjectOwnerContractService(tx as never);
      const dirVisibleLedger = await ledgerService.listVisibleLedger("director-1", "proj-1");
      expect(dirVisibleLedger.contracts.map((c) => c.id)).toEqual(["oc-eff"]);
      expect(dirVisibleLedger.contracts[0]?.supplements).toEqual([]);

      tx.projectOwnerContract.findFirst.mockResolvedValueOnce(otherReturned);
      await expect(
        service.getDetail("proj-1", "oc-other-ret", "director-1")
      ).rejects.toBeInstanceOf(ForbiddenException);

      tx.projectOwnerContract.findFirst.mockResolvedValueOnce(otherWithdrawn);
      await expect(
        service.getDetail("proj-1", "oc-other-wd", "director-1")
      ).rejects.toBeInstanceOf(ForbiddenException);

      tx.projectOwnerContract.findFirst.mockResolvedValueOnce(ownEffective);
      const dirEffDetail = await service.getDetail("proj-1", "oc-eff", "director-1");
      expect(dirEffDetail.contract.supplements).toEqual([]);

      // Original recorder staff-1 CAN see their own returned/withdrawn contracts & supplements
      tx.position.findMany.mockResolvedValue([{ id: "pos-staff", key: "contract_staff" }]);
      tx.userPosition.findMany.mockResolvedValue([{ positionId: "pos-staff" }]);
      const staffProjectList = await service.listByProject("proj-1", "staff-1");
      expect(staffProjectList.contracts.map((c) => c.id).sort()).toEqual([
        "oc-eff",
        "oc-other-ret",
        "oc-other-wd"
      ]);
      expect(
        staffProjectList.contracts.find((c) => c.id === "oc-eff")?.supplements.map((s) => s.id).sort()
      ).toEqual(["supp-other-ret", "supp-other-wd"]);

      tx.projectOwnerContract.findFirst.mockResolvedValueOnce(otherReturned);
      const staffRetDetail = await service.getDetail("proj-1", "oc-other-ret", "staff-1");
      expect(staffRetDetail.contract.id).toBe("oc-other-ret");
    });

    it("P1-G: voidOwnerContract cascades non-terminal supplements to voided, strips actions on voided parent, and voidSupplement prevents negative net amount", async () => {
      const { service, tx } = buildHarness();
      const auth = { confirmPassword: jest.fn().mockResolvedValue(undefined) };
      const audit = { record: jest.fn().mockResolvedValue(undefined) };
      const prisma = {
        ...tx,
        $transaction: jest.fn(async (fn: (client: unknown) => Promise<unknown>) => fn(tx))
      };
      const serviceWithAuth = new ProjectOwnerContractService(
        prisma as never,
        audit as never,
        auth as never
      );

      tx.projectOwnerContract.findFirst.mockResolvedValue({ id: "oc-1" });
      tx.projectOwnerContract.updateMany.mockResolvedValue({ count: 1 });
      tx.projectOwnerContractSupplement.updateMany.mockResolvedValue({ count: 2 });
      tx.projectOwnerContract.findUniqueOrThrow.mockResolvedValue({
        id: "oc-1",
        status: "voided",
        voidedAt: new Date("2026-12-30T00:00:00Z")
      });

      await serviceWithAuth.voidOwnerContract("proj-1", "oc-1", "director-1", {
        confirmationPassword: "Password123!",
        reason: "合同重复录入作废"
      });

      expect(tx.projectOwnerContractSupplement.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            ownerContractId: "oc-1",
            projectId: "proj-1",
            voidedAt: null,
            status: { in: ["draft", "pending_confirm", "returned", "withdrawn"] }
          },
          data: expect.objectContaining({
            status: "voided",
            voidedByUserId: "director-1"
          })
        })
      );
      expect(audit.record).toHaveBeenCalledWith(
        tx,
        expect.objectContaining({
          action: "project.owner_contract.void",
          metadata: expect.objectContaining({ cascadedNonTerminalSupplementCount: 2 })
        })
      );

      // voidSupplement rejects voiding an increase supplement when remaining decreases would push net below zero
      tx.projectOwnerContractSupplement.findFirst.mockResolvedValue({
        id: "supp-inc",
        changeDirection: "increase",
        amountDeltaCents: 60_000_000n
      });
      tx.projectOwnerContract.findFirst.mockResolvedValue({
        id: "oc-1",
        amountNature: "fixed",
        amountCents: 100_000_000n,
        estimatedAmountCents: null
      });
      tx.projectOwnerContractSupplement.findMany.mockResolvedValue([
        { changeDirection: "decrease", amountDeltaCents: 120_000_000n }
      ]);

      await expect(
        serviceWithAuth.voidSupplement("proj-1", "oc-1", "supp-inc", "director-1", {
          confirmationPassword: "Password123!",
          reason: "误作废增项"
        })
      ).rejects.toThrow("有效金额将为负数");

      // formatOwnerContractItem (via listByProject) strips all supplement actions when parent contract is voided
      const baseContracts = (await buildHarness().tx.projectOwnerContract.findMany()) as Array<Record<string, unknown>>;
      const baseSupps = (await buildHarness().tx.projectOwnerContractSupplement.findMany()) as Array<Record<string, unknown>>;
      tx.projectOwnerContract.findMany.mockResolvedValue([
        { ...baseContracts[0], status: "voided", voidedAt: new Date("2026-12-30T00:00:00Z") }
      ]);
      tx.projectOwnerContractSupplement.findMany.mockResolvedValue([
        { ...baseSupps[0], status: "pending_confirm", voidedAt: null }
      ]);
      const listed = await service.listByProject("proj-1", "director-1");
      expect(listed.contracts[0]?.supplements[0]?.availableActions).toEqual([]);
    });
  });
});
