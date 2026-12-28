import { ForbiddenException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";

import { FileService } from "../file/file.service";

describe("necessary-expense reserve evidence file access", () => {
  function createService(
    role: string,
    scope: "project" | "global" = "project",
    entryOverrides: {
      status?: string;
      preparedByUserId?: string;
      submittedAt?: Date | null;
      returnedAt?: Date | null;
    } = {}
  ) {
    const file = {
      id: "reserve-evidence-1",
      bucket: "private-local",
      objectKey: "uploads/reserve-evidence-1.pdf",
      originalName: "必要费用准备依据.pdf",
      mimeType: "application/pdf",
      sizeBytes: 12,
      uploadedByUserId: "evidence-uploader",
      storageStatus: "active",
      contentSha256: "a".repeat(64)
    };
    const emptyDelegate = {
      findFirst: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null)
    };
    const bindingQuery = '/* private_file_project_binding */ SELECT reserve."projectId" FROM public."ProjectNecessaryExpenseReserveEntry" entry JOIN public."ProjectNecessaryExpenseReserve" reserve ON reserve.id = entry."reserveId" WHERE entry."evidenceFileId" = $1 LIMIT 1';
    const privacyQuery = '/* private_file_entry_draft_privacy */ SELECT entry."status", entry."preparedByUserId", entry."submittedAt", entry."returnedAt" FROM public."ProjectNecessaryExpenseReserveEntry" entry WHERE entry."evidenceFileId" = $1 LIMIT 1';
    const rawLookup = jest.fn(async (query: Prisma.Sql): Promise<Array<Record<string, unknown>>> => {
      if (query.text.includes("/* registered_payment_voucher_catalog */")) return [{ state: "absent" }];
      const statement = query.text.replace(/\s+/gu, " ").trim();
      if (query.values.length && query.values.every(value => value === file.id)) {
        if (statement === bindingQuery) {
          return [{ projectId: "project-1" }];
        }
        if (statement === privacyQuery) {
          return [{
            status: entryOverrides.status ?? "submitted",
            preparedByUserId: entryOverrides.preparedByUserId ?? "preparer-1",
            submittedAt: entryOverrides.submittedAt === undefined ? new Date("2026-12-01T00:00:00.000Z") : entryOverrides.submittedAt,
            returnedAt: entryOverrides.returnedAt ?? null
          }];
        }
        if (/^\/\* private_file_(offline_revision|expense_attachment|project)_binding \*\//u.test(statement)) {
          if (statement.includes('FROM public."ProjectNecessaryExpenseReserveEntry"')) throw new Error("Unexpected project binding projection");
          return [];
        }
      }
      throw new Error("Unexpected private-file lookup");
    });
    const tx = new Proxy(
      {
        $queryRaw: rawLookup,
        contractTakeoverCorrection: { groupBy: jest.fn().mockResolvedValue([]) },
        fileObject: { findUnique: jest.fn().mockResolvedValue(file) },
        projectNecessaryExpenseReserveEntry: { findFirst: jest.fn() },
        userPosition: {
          findMany: jest.fn().mockImplementation(({ where }: { where: { projectId: string | null } }) =>
            Promise.resolve(scope === "global" && where.projectId === null
              ? [{ positionId: "position-1", projectId: null }]
              : []))
        },
        position: {
          findMany: jest.fn().mockResolvedValue(scope === "global"
            ? [{ id: "position-1", key: role }]
            : [])
        },
        projectMember: {
          findMany: jest.fn().mockResolvedValue(scope === "project"
            ? [{ positionKey: role }]
            : [])
        }
      },
      {
        get(target, key) {
          if (key === "projectNecessaryExpenseReserveEntry" && !(key in target)) {
            return undefined;
          }
          return key in target
            ? target[key as keyof typeof target]
            : emptyDelegate;
        }
      }
    );
    const prisma = {
      $transaction: jest.fn(async (work: (client: typeof tx) => unknown) => work(tx))
    };
    const audit = { record: jest.fn() };
    const spotAccess = {
      resolveFileDownloadAccess: jest.fn().mockResolvedValue("not_spot")
    };
    const service = new FileService(
      prisma as never,
      audit as never,
      {} as never,
      spotAccess as never
    );
    return { service, tx, bindingQuery };
  }

  it("allows only the new detail-read roles through the short-lived ticket seam", async () => {
    const { service, tx, bindingQuery } = createService("project_manager");

    const ticket = await service.createDownloadTicket("reserve-evidence-1", {
      actorUserId: "project-manager-1",
      downloadReason: "见证必要费用准备依据"
    });

    expect(ticket.downloadUrl).toContain("expiresAt=");
    expect(tx.$queryRaw.mock.calls.map(([query]) => query.text.replace(/\s+/gu, " ").trim())).toContain(bindingQuery);
    expect(tx.projectNecessaryExpenseReserveEntry.findFirst).not.toHaveBeenCalled();
  });

  it("denies even the original uploader after the file is bound to a reserve", async () => {
    const { service } = createService("employee");

    await expect(service.createDownloadTicket("reserve-evidence-1", {
      actorUserId: "evidence-uploader",
      downloadReason: "查看必要费用准备依据"
    })).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.createDownloadTicket("reserve-evidence-1", {
      actorUserId: "evidence-uploader",
      downloadReason: "查看必要费用准备依据"
    })).rejects.toThrow("当前账号无权下载该必要费用准备依据");
  });

  it("rejects a globally assigned project-only role for another project's evidence", async () => {
    const { service } = createService("project_manager", "global");

    await expect(service.createDownloadTicket("reserve-evidence-1", {
      actorUserId: "global-project-manager-1",
      downloadReason: "跨项目查看必要费用准备依据"
    })).rejects.toThrow("当前账号无权下载该必要费用准备依据");
  });

  it("keeps an allowed global business role able to review reserve evidence", async () => {
    const { service } = createService("finance_director", "global");

    await expect(service.createDownloadTicket("reserve-evidence-1", {
      actorUserId: "global-finance-director-1",
      downloadReason: "复核必要费用准备依据"
    })).resolves.toMatchObject({
      downloadUrl: expect.stringContaining("expiresAt=")
    });
  });

  it("keeps reserve evidence ACL fail-closed when the generated delegate is stale", async () => {
    const { service, tx } = createService("employee");
    Reflect.deleteProperty(tx, "projectNecessaryExpenseReserveEntry");
    await expect(service.createDownloadTicket("reserve-evidence-1", {
      actorUserId: "evidence-uploader",
      downloadReason: "查看必要费用准备依据"
    })).rejects.toThrow("当前账号无权下载该必要费用准备依据");
    expect(tx.$queryRaw.mock.calls.map(([query]) => query.text)).toEqual(
      expect.arrayContaining([expect.stringContaining('FROM public."ProjectNecessaryExpenseReserveEntry"')])
    );
  });

  it.each(["draft", "abandoned"] as const)(
    "P1-10a: restricts %s never-submitted reserve evidence strictly to preparedByUserId and blocks other project/global roles",
    async (status) => {
      const { service } = createService("project_manager", "project", {
        status,
        preparedByUserId: "preparer-1",
        submittedAt: null,
        returnedAt: null
      });
      await expect(service.createDownloadTicket("reserve-evidence-1", {
        actorUserId: "project-manager-other",
        downloadReason: "尝试查看他人草稿依据"
      })).rejects.toThrow("当前账号无权下载该必要费用准备依据");

      const { service: globalFinService } = createService("finance_director", "global", {
        status,
        preparedByUserId: "preparer-1",
        submittedAt: null,
        returnedAt: null
      });
      await expect(globalFinService.createDownloadTicket("reserve-evidence-1", {
        actorUserId: "global-finance-director-other",
        downloadReason: "尝试查看他人草稿依据"
      })).rejects.toThrow("当前账号无权下载该必要费用准备依据");

      await expect(service.createDownloadTicket("reserve-evidence-1", {
        actorUserId: "preparer-1",
        downloadReason: "编制人查看本人草稿依据"
      })).resolves.toMatchObject({
        downloadUrl: expect.stringContaining("expiresAt=")
      });
    }
  );
});
