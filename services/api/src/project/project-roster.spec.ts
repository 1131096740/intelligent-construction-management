import { listRoster } from "./project-roster";

describe("project-roster PII protection (P1-12)", () => {
  function buildPrisma() {
    return {
      userPosition: {
        findMany: jest.fn(({ where }) => {
          if (where.userId === "chairman-1" && where.projectId === null) {
            return Promise.resolve([{ userId: "chairman-1", positionId: "pos-chair", projectId: null }]);
          }
          if (where.projectId === null && where.userId?.in) {
            const ids: string[] = where.userId.in;
            return Promise.resolve(
              ids.includes("chairman-1")
                ? [{ userId: "chairman-1", positionId: "pos-chair", projectId: null }]
                : []
            );
          }
          return Promise.resolve([]);
        })
      },
      position: {
        findMany: jest.fn().mockResolvedValue([
          { id: "pos-chair", key: "chairman", name: "董事长" }
        ])
      },
      projectMember: {
        findMany: jest.fn(({ where }) => {
          const all = [
            { projectId: "proj-1", userId: "emp-1", positionKey: "employee" },
            { projectId: "proj-1", userId: "staff-1", positionKey: "contract_staff" },
            { projectId: "proj-1", userId: "pm-1", positionKey: "project_manager" }
          ];
          if (where.userId) {
            return Promise.resolve(all.filter((row) => row.userId === where.userId));
          }
          return Promise.resolve(all);
        })
      },
      projectRosterMember: {
        groupBy: jest.fn().mockResolvedValue([{ projectId: "proj-1" }]),
        findMany: jest.fn().mockResolvedValue([
          { projectId: "proj-1", userId: "emp-1" },
          { projectId: "proj-1", userId: "staff-1" },
          { projectId: "proj-1", userId: "pm-1" },
          { projectId: "proj-1", userId: "chairman-1" }
        ])
      },
      project: {
        findMany: jest.fn().mockResolvedValue([{ id: "proj-1", code: "JG-001", name: "一号项目" }])
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "emp-1", name: "普通员工", phone: "13800001001" },
          { id: "staff-1", name: "合同员", phone: "13800001002" },
          { id: "pm-1", name: "项目经理", phone: "13800001003" },
          { id: "chairman-1", name: "董事长", phone: "13900009999" }
        ])
      }
    };
  }

  it("masks other members' and executives' phones for ordinary project employees while keeping self plaintext", async () => {
    const rows = await listRoster({ prisma: buildPrisma() as never }, "emp-1");
    const byId = new Map(rows.map((row) => [row.userId, row.phone]));
    expect(byId.get("emp-1")).toBe("13800001001");
    expect(byId.get("staff-1")).toBe("138****1002");
    expect(byId.get("pm-1")).toBe("138****1003");
    expect(byId.get("chairman-1")).toBe("139****9999");
  });

  it("masks executive phones for non-leader project staff while allowing teammate phones", async () => {
    const rows = await listRoster({ prisma: buildPrisma() as never }, "staff-1");
    const byId = new Map(rows.map((row) => [row.userId, row.phone]));
    expect(byId.get("staff-1")).toBe("13800001002");
    expect(byId.get("pm-1")).toBe("13800001003");
    expect(byId.get("chairman-1")).toBe("139****9999");
  });

  it("preserves full phones for company leadership", async () => {
    const rows = await listRoster({ prisma: buildPrisma() as never }, "chairman-1");
    const byId = new Map(rows.map((row) => [row.userId, row.phone]));
    expect(byId.get("emp-1")).toBe("13800001001");
    expect(byId.get("chairman-1")).toBe("13900009999");
  });
});
