import { ProjectService } from "./project.service";

function transactionPrisma(tx: object) {
  const client = {
    user: { findUnique: jest.fn().mockResolvedValue({ isActive: true }) },
    userPosition: { findMany: jest.fn().mockResolvedValue([{ positionId: "chairman-position" }]) },
    position: { findMany: jest.fn().mockResolvedValue([{ key: "chairman" }]) },
    ...tx
  };
  return {
    $transaction: jest.fn(async (callback: (client: object) => unknown) => callback(client))
  };
}

describe("ProjectService affiliate mapping", () => {
  it("rejects scheduling a future mapping because the current-row constraint is immediate", async () => {
    const prisma = { $transaction: jest.fn() };
    const service = new ProjectService(prisma as never);

    await expect(
      service.assignAffiliate("project-1", "chairman-1", {
        businessPartyVersionId: "party-version-new",
        effectiveFrom: "2099-01-01T00:00:00.000Z",
        changeReason: "错误地提前登记未来映射"
      })
    ).rejects.toThrow("施工企业生效时间不能晚于当前时间");
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("reports explicit ready, missing, and conflicting mappings without guessing from names", async () => {
    const prisma = {
      project: {
        findMany: jest.fn().mockResolvedValue([
          { id: "project-1", code: "P-001", name: "有映射项目" },
          { id: "project-2", code: "P-002", name: "挂靠集团同名项目" },
          { id: "project-3", code: "P-003", name: "冲突项目" }
        ])
      },
      projectAffiliateAssignment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "assignment-1",
            projectId: "project-1",
            affiliateNameSnapshot: "明确挂靠公司",
            affiliateCreditCodeSnapshot: "91310000READY",
            businessPartyVersionId: "party-version-1",
            effectiveFrom: new Date("2026-07-01T00:00:00.000Z")
          },
          {
            id: "assignment-3a",
            projectId: "project-3",
            affiliateNameSnapshot: "冲突甲",
            affiliateCreditCodeSnapshot: null,
            businessPartyVersionId: "party-version-3a",
            effectiveFrom: new Date("2026-07-01T00:00:00.000Z")
          },
          {
            id: "assignment-3b",
            projectId: "project-3",
            affiliateNameSnapshot: "冲突乙",
            affiliateCreditCodeSnapshot: null,
            businessPartyVersionId: "party-version-3b",
            effectiveFrom: new Date("2026-07-02T00:00:00.000Z")
          }
        ])
      }
    };
    const service = new ProjectService(prisma as never);

    await expect(service.getAffiliateMappingReport()).resolves.toEqual({
      generatedAt: expect.any(String),
      rows: [
        expect.objectContaining({
          projectId: "project-1",
          status: "ready",
          affiliateName: "明确挂靠公司"
        }),
        expect.objectContaining({
          projectId: "project-2",
          status: "missing",
          affiliateName: null
        }),
        expect.objectContaining({
          projectId: "project-3",
          status: "conflict",
          affiliateName: null
        })
      ],
      summary: { ready: 1, missing: 1, conflict: 1 }
    });
  });

  it.each(["party-version-new", "party-version-current"])("rejects replacing an initial binding before any formal fact (%s)", async (versionId) => {
    const tx = {
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([{ id: "project-1", isActive: true, constructionEnterpriseLockedAt: null }])
        .mockResolvedValueOnce([{ id: "assignment-current", businessPartyId: "party-current", businessPartyVersionId: "party-version-current" }]),
      projectAffiliateAssignment: { create: jest.fn(), updateMany: jest.fn() }
    };
    const service = new ProjectService(transactionPrisma(tx) as never);
    await expect(service.assignAffiliate("project-1", "chairman-1", {
      businessPartyVersionId: versionId,
      effectiveFrom: "2026-07-28T00:00:00.000Z",
      changeReason: "重复绑定"
    })).rejects.toThrow("项目已绑定唯一施工企业，不能更换或重新绑定");
    expect(tx.projectAffiliateAssignment.create).not.toHaveBeenCalled();
    expect(tx.projectAffiliateAssignment.updateMany).not.toHaveBeenCalled();
  });

  it("creates the first binding with a frozen business-party version snapshot", async () => {
    const effectiveFrom = new Date("2026-07-28T00:00:00.000Z");
    const tx = {
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([{ id: "project-1", isActive: true }])
.mockResolvedValueOnce([]),
      businessPartyVersion: {
        findUnique: jest.fn().mockResolvedValue({
          id: "party-version-new",
          businessPartyId: "party-new",
          snapshot: {
            name: "新挂靠建设集团",
            unifiedSocialCreditCode: "91310000NEW",
            attachments: []
          }
        })
      },
      businessParty: {
        findUnique: jest.fn().mockResolvedValue({
          id: "party-new",
          status: "active"
        })
      },
      projectAffiliateAssignment: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockResolvedValue({
          id: "assignment-new",
          projectId: "project-1",
          businessPartyId: "party-new",
          businessPartyVersionId: "party-version-new",
          affiliateNameSnapshot: "新挂靠建设集团",
          affiliateCreditCodeSnapshot: "91310000NEW",
          effectiveFrom,
          endedAt: null,
          changeReason: "项目挂靠主体正式变更",
          assignedByUserId: "chairman-1"
        })
      },
      contractVersion: { updateMany: jest.fn() },
      projectOwnerContract: { updateMany: jest.fn() },
      projectProxyPayment: { updateMany: jest.fn() },
      settlement: { updateMany: jest.fn() },
      fileObject: { updateMany: jest.fn() },
      auditLog: { create: jest.fn() }
    };
    const service = new ProjectService(transactionPrisma(tx) as never);

    await expect(
      service.assignAffiliate("project-1", "chairman-1", {
        businessPartyVersionId: "party-version-new",
        effectiveFrom: effectiveFrom.toISOString(),
        changeReason: "项目挂靠主体正式变更"
      })
    ).resolves.toMatchObject({
      id: "assignment-new",
      affiliateNameSnapshot: "新挂靠建设集团"
    });

    const partyLockIndex = tx.$queryRaw.mock.calls.findIndex(([sql]) => sql.strings.join("").includes('FROM "BusinessParty"'));
    expect(partyLockIndex).toBeGreaterThanOrEqual(0);
    expect(tx.$queryRaw.mock.invocationCallOrder[partyLockIndex]).toBeLessThan(tx.businessParty.findUnique.mock.invocationCallOrder[0]);
    expect(tx.projectAffiliateAssignment.updateMany).not.toHaveBeenCalled();
    expect(tx.projectAffiliateAssignment.create).toHaveBeenCalledWith({
      data: {
        projectId: "project-1",
        assignmentKind: "external_affiliate",
        projectContractingMode: "external_construction_enterprise",
        businessPartyId: "party-new",
        businessPartyVersionId: "party-version-new",
        affiliateNameSnapshot: "新挂靠建设集团",
        affiliateCreditCodeSnapshot: "91310000NEW",
        effectiveFrom,
        changeReason: "项目挂靠主体正式变更",
        assignedByUserId: "chairman-1"
      }
    });
    expect(tx.contractVersion.updateMany).not.toHaveBeenCalled();
    expect(tx.projectOwnerContract.updateMany).not.toHaveBeenCalled();
    expect(tx.projectProxyPayment.updateMany).not.toHaveBeenCalled();
    expect(tx.settlement.updateMany).not.toHaveBeenCalled();
    expect(tx.fileObject.updateMany).not.toHaveBeenCalled();
  });

  it("rejects changing the construction enterprise after the first formal operating fact", async () => {
    const tx = {
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([{
          id: "project-1",
          isActive: true,
          constructionEnterpriseLockedAt: new Date("2020-08-14T01:00:00.000Z")
        }])
        .mockResolvedValueOnce([{
          id: "assignment-current",
          businessPartyId: "party-current",
          businessPartyVersionId: "party-version-current",
          effectiveFrom: new Date("2020-08-01T00:00:00.000Z")
        }]),
      businessPartyVersion: { findUnique: jest.fn() },
      businessParty: { findUnique: jest.fn() },
      projectAffiliateAssignment: {
        updateMany: jest.fn(),
        create: jest.fn()
      }
    };
    const service = new ProjectService(transactionPrisma(tx) as never);

    await expect(
      service.assignAffiliate("project-1", "chairman-1", {
        businessPartyVersionId: "party-version-new",
        effectiveFrom: "2020-08-14T00:00:00.000Z",
        changeReason: "尝试更换施工企业"
      })
    ).rejects.toThrow("项目已有正式经营事实，施工企业已经锁定，不能普通设置或更换");

    expect(tx.projectAffiliateAssignment.updateMany).not.toHaveBeenCalled();
    expect(tx.projectAffiliateAssignment.create).not.toHaveBeenCalled();
  });

  it("rejects first-time construction-enterprise assignment after a formal fact already locked the project", async () => {
    const tx = {
      $queryRaw: jest.fn()
        .mockResolvedValueOnce([{
          id: "project-1",
          isActive: true,
          constructionEnterpriseLockedAt: new Date("2026-08-13T00:00:00.000Z")
        }])
        .mockResolvedValueOnce([])
    };
    const service = new ProjectService(transactionPrisma(tx) as never);

    await expect(service.assignAffiliate("project-1", "chairman-1", {
      businessPartyVersionId: "party-version-1",
      effectiveFrom: "2020-08-13T00:00:00.000Z",
      changeReason: "事后补绑"
    })).rejects.toThrow("项目已有正式经营事实，施工企业已经锁定，不能普通设置或更换");
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
  });

  it("freezes the current affiliate snapshot into a new owner master contract", async () => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]),
      project: {
        findFirst: jest.fn().mockResolvedValue({ id: "project-1", isActive: true })
      },
      projectAffiliateAssignment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: "assignment-1",
            businessPartyId: "party-1",
            businessPartyVersionId: "party-version-4",
            affiliateNameSnapshot: "挂靠建设集团",
            affiliateCreditCodeSnapshot: "91310000AFFILIATE",
            effectiveFrom: new Date("2026-07-01T00:00:00.000Z")
          }
        ])
      },
      fileObject: {
        findUnique: jest.fn().mockResolvedValue({
          id: "file-1",
          uploadedByUserId: "contract-staff-1",
          storageStatus: "active",
          contentSha256: "c".repeat(64)
        })
      },
      projectOwnerContract: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation(async ({ data }) => ({
          id: "owner-contract-1",
          ...data,
          confirmedByUserId: null,
          confirmedAt: null,
          voidedAt: null,
          createdAt: new Date(),
          updatedAt: new Date()
        }))
      },
      auditLog: { create: jest.fn() }
    };
    const service = new ProjectService(transactionPrisma(tx) as never);

    await service.recordOwnerContract("project-1", "contract-staff-1", {
      ownerName: "建设单位",
      contractName: "施工总承包合同",
      contractCode: "OWNER-001",
      signedAt: "2026-07-01T00:00:00.000Z",
      amountCents: "1000000",
      taxRateBps: 900,
      pricingMethod: "fixed_total",
      paymentTermsSummary: "按月支付",
      retentionSummary: "3%质保金",
      fileId: "file-1"
    });

    expect(tx.projectOwnerContract.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        affiliateAssignmentId: "assignment-1",
        affiliateBusinessPartyVersionId: "party-version-4",
        affiliateNameSnapshot: "挂靠建设集团",
        affiliateCreditCodeSnapshot: "91310000AFFILIATE",
        documentVersion: 1,
        fileContentSha256Snapshot: "c".repeat(64)
      })
    });
  });

  describe("adjustConstructionEnterpriseEffectiveDate", () => {
    it("moves the active external construction enterprise effectiveFrom strictly earlier and records audit metadata", async () => {
      const tx = {
        $queryRaw: jest.fn()
          .mockResolvedValueOnce([{
            id: "project-1",
            isActive: true,
            contractingMode: "external_construction_enterprise",
            generalContractorCompanyEntityId: null,
            operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
          }])
          .mockResolvedValueOnce([{
            id: "assignment-current",
            assignmentKind: "external_affiliate",
            businessPartyId: "party-1",
            businessPartyVersionId: "party-version-1",
            affiliateNameSnapshot: "云南建投示例有限公司",
            affiliateCreditCodeSnapshot: "91530000EXAMPLE",
            effectiveFrom: new Date("2026-08-01T00:00:00.000Z")
          }])
          .mockResolvedValueOnce([]),
        projectAffiliateAssignment: {
          update: jest.fn().mockResolvedValue({
            id: "assignment-current",
            businessPartyId: "party-1",
            businessPartyVersionId: "party-version-1",
            affiliateNameSnapshot: "云南建投示例有限公司",
            affiliateCreditCodeSnapshot: "91530000EXAMPLE",
            effectiveFrom: new Date("2026-06-01T00:00:00.000Z")
          })
        },
        auditLog: { create: jest.fn() }
      };
      const service = new ProjectService(transactionPrisma(tx) as never);

      const result = await service.adjustConstructionEnterpriseEffectiveDate("project-1", "chairman-1", {
        effectiveFrom: "2026-06-01",
        changeReason: "补录 2026-06-20 历史业主付款，调整至实际开工日"
      });

      expect(result).toEqual({
        assignmentId: "assignment-current",
        businessPartyId: "party-1",
        businessPartyVersionId: "party-version-1",
        name: "云南建投示例有限公司",
        creditCode: "91530000EXAMPLE",
        previousEffectiveFrom: "2026-08-01",
        effectiveFrom: "2026-06-01"
      });
      expect(tx.projectAffiliateAssignment.update).toHaveBeenCalledWith({
        where: { id: "assignment-current" },
        data: {
          effectiveFrom: new Date("2026-06-01T00:00:00.000Z"),
          changeReason: "补录 2026-06-20 历史业主付款，调整至实际开工日"
        }
      });
      expect(tx.auditLog.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          actorUserId: "chairman-1",
          action: "project.affiliate_assignment.adjust_effective_date",
          businessType: "project_affiliate_assignment",
          businessId: "assignment-current",
          metadata: expect.objectContaining({
            projectId: "project-1",
            previousEffectiveDate: "2026-08-01",
            newEffectiveDate: "2026-06-01",
            changeReason: "补录 2026-06-20 历史业主付款，调整至实际开工日"
          })
        })
      });
    });

    it("rejects moving effectiveFrom to the same day or later", async () => {
      const tx = {
        $queryRaw: jest.fn()
          .mockResolvedValueOnce([{
            id: "project-1",
            isActive: true,
            contractingMode: "external_construction_enterprise",
            generalContractorCompanyEntityId: null,
            operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
          }])
          .mockResolvedValueOnce([{
            id: "assignment-current",
            assignmentKind: "external_affiliate",
            businessPartyId: "party-1",
            businessPartyVersionId: "party-version-1",
            affiliateNameSnapshot: "施工企业甲",
            affiliateCreditCodeSnapshot: null,
            effectiveFrom: new Date("2026-08-01T00:00:00.000Z")
          }]),
        projectAffiliateAssignment: { update: jest.fn() },
        auditLog: { create: jest.fn() }
      };
      const service = new ProjectService(transactionPrisma(tx) as never);

      await expect(
        service.adjustConstructionEnterpriseEffectiveDate("project-1", "chairman-1", {
          effectiveFrom: "2026-08-01",
          changeReason: "同日尝试"
        })
      ).rejects.toThrow("新的施工企业生效日必须早于当前生效日（2026-08-01），仅支持向前调早");
      expect(tx.projectAffiliateAssignment.update).not.toHaveBeenCalled();
    });

    it("rejects adjusting effectiveFrom on a self-operated project", async () => {
      const tx = {
        $queryRaw: jest.fn().mockResolvedValueOnce([{
          id: "project-self",
          isActive: true,
          contractingMode: "self_operated",
          generalContractorCompanyEntityId: "company-1",
          operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
        }]),
        projectAffiliateAssignment: { update: jest.fn() }
      };
      const service = new ProjectService(transactionPrisma(tx) as never);

      await expect(
        service.adjustConstructionEnterpriseEffectiveDate("project-self", "chairman-1", {
          effectiveFrom: "2026-06-01",
          changeReason: "自营项目误操作"
        })
      ).rejects.toThrow("自营总包项目无外部施工企业档案，不能调整施工企业生效日");
      expect(tx.projectAffiliateAssignment.update).not.toHaveBeenCalled();
    });

    it("rejects adjusting effectiveFrom before an ended historical assignment", async () => {
      const tx = {
        $queryRaw: jest.fn()
          .mockResolvedValueOnce([{
            id: "project-1",
            isActive: true,
            contractingMode: "external_construction_enterprise",
            generalContractorCompanyEntityId: null,
            operatingLedgerEffectiveDate: new Date("2026-08-01T00:00:00.000Z")
          }])
          .mockResolvedValueOnce([{
            id: "assignment-current",
            assignmentKind: "external_affiliate",
            businessPartyId: "party-1",
            businessPartyVersionId: "party-version-1",
            affiliateNameSnapshot: "施工企业甲",
            affiliateCreditCodeSnapshot: null,
            effectiveFrom: new Date("2026-08-01T00:00:00.000Z")
          }])
          .mockResolvedValueOnce([{
            id: "assignment-prev",
            endedAt: new Date("2026-07-01T00:00:00.000Z")
          }]),
        projectAffiliateAssignment: { update: jest.fn() }
      };
      const service = new ProjectService(transactionPrisma(tx) as never);

      await expect(
        service.adjustConstructionEnterpriseEffectiveDate("project-1", "chairman-1", {
          effectiveFrom: "2026-06-15",
          changeReason: "与历史记录重叠"
        })
      ).rejects.toThrow("施工企业生效日不能早于历史施工企业记录的结束时间");
      expect(tx.projectAffiliateAssignment.update).not.toHaveBeenCalled();
    });

    it("rejects when project has no bound construction enterprise", async () => {
      const tx = {
        $queryRaw: jest.fn()
          .mockResolvedValueOnce([{
            id: "project-1",
            isActive: true,
            contractingMode: "unconfigured",
            generalContractorCompanyEntityId: null,
            operatingLedgerEffectiveDate: null
          }])
          .mockResolvedValueOnce([]),
        projectAffiliateAssignment: { update: jest.fn() }
      };
      const service = new ProjectService(transactionPrisma(tx) as never);

      await expect(
        service.adjustConstructionEnterpriseEffectiveDate("project-1", "chairman-1", {
          effectiveFrom: "2026-06-01",
          changeReason: "尚未绑定"
        })
      ).rejects.toThrow("项目尚未绑定施工企业，请先在「项目设置」中完成绑定");
    });
  });
});
