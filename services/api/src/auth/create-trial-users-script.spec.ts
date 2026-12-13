import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const {
  assertNotProduction,
  buildUserUpdate,
  initialTemporaryPassword,
  loadTrialUsers,
  parseCliFlags,
  resolveTrialProjectName
} = jest.requireActual("../../scripts/create-trial-users.cjs") as {
  assertNotProduction: (env?: Record<string, string | undefined>) => void;
  buildUserUpdate: (
    user: { name: string; phone: string },
    passwordHash: string,
    resetExistingPassword: boolean
  ) => Record<string, unknown>;
  initialTemporaryPassword: (env: Record<string, string>) => string;
  loadTrialUsers: (
    env?: Record<string, string | undefined>,
    cliFlags?: { usersFile?: string | null }
  ) => Array<{
    id: string;
    name: string;
    phone: string;
    positionKey: string;
    globalPositionKeys?: string[];
  }>;
  parseCliFlags: (argv?: string[]) => {
    dryRun: boolean;
    execute: boolean;
    usersFile: string | null;
  };
  resolveTrialProjectName: (env: Record<string, string>, projectId: string) => string;
};

describe("create-trial-users script", () => {
  const user = { name: "试运行合同员一", phone: "18800000000" };

  it("contains zero hardcoded mainland mobile phone numbers or real executive names (P1-12)", () => {
    const scriptPath = path.resolve(__dirname, "../../scripts/create-trial-users.cjs");
    const source = fs.readFileSync(scriptPath, "utf8");
    expect(source).not.toMatch(/1[3-9]\d{9}/u);
    expect(source).not.toContain("杨济旭");
  });

  it("preserves real self-service profile data and password when no reset is requested", () => {
    expect(buildUserUpdate(user, "new-hash", false)).toEqual({
      isActive: true
    });
  });

  it("resets trial user password only when the controlled reset switch is provided", () => {
    expect(buildUserUpdate(user, "new-hash", true)).toEqual({
      passwordHash: "new-hash",
      mustChangePassword: true,
      isActive: true
    });
  });

  it("requires the configured company initial password instead of generating one", () => {
    expect(() => initialTemporaryPassword({})).toThrow("INITIAL_USER_TEMPORARY_PASSWORD is required");
    expect(() =>
      initialTemporaryPassword({ INITIAL_USER_TEMPORARY_PASSWORD: "1234567" })
    ).toThrow("INITIAL_USER_TEMPORARY_PASSWORD must be at least 8 non-blank characters");
    expect(
      initialTemporaryPassword({ INITIAL_USER_TEMPORARY_PASSWORD: "  configured-password  " })
    ).toBe("configured-password");
  });

  it("defaults to dry-run and hard-blocks NODE_ENV=production", () => {
    expect(parseCliFlags([])).toEqual({
      dryRun: true,
      execute: false,
      usersFile: null
    });
    expect(parseCliFlags(["--execute", "--dry-run"])).toEqual({
      dryRun: true,
      execute: false,
      usersFile: null
    });
    expect(parseCliFlags(["--execute", "--users-file", "/tmp/users.json"])).toEqual({
      dryRun: false,
      execute: true,
      usersFile: "/tmp/users.json"
    });
    expect(() => assertNotProduction({ NODE_ENV: "production" })).toThrow("production");
    expect(() => assertNotProduction({ APP_ENV: "prod" })).toThrow("production");
    expect(() => assertNotProduction({ NODE_ENV: "development" })).not.toThrow();
  });

  it("loads trial users only from external JSON env var or file and validates entries", () => {
    expect(() => loadTrialUsers({})).toThrow("TRIAL_USERS_JSON");

    const fromEnv = loadTrialUsers({
      TRIAL_USERS_JSON: JSON.stringify([
        {
          id: "trial-1",
          name: "测试账号",
          phone: "19900000001",
          positionKey: "contract_staff"
        }
      ])
    });
    expect(fromEnv).toEqual([
      {
        id: "trial-1",
        name: "测试账号",
        phone: "19900000001",
        positionKey: "contract_staff"
      }
    ]);

    const tmpFile = path.join(os.tmpdir(), `trial-users-${Date.now()}.json`);
    fs.writeFileSync(
      tmpFile,
      JSON.stringify([
        {
          id: "trial-2",
          name: "测试主管",
          phone: "19900000002",
          positionKey: "chairman",
          globalPositionKeys: ["chairman"]
        }
      ]),
      "utf8"
    );
    try {
      const fromFile = loadTrialUsers({}, { usersFile: tmpFile });
      expect(fromFile).toHaveLength(1);
      expect(fromFile[0]?.id).toBe("trial-2");
    } finally {
      fs.rmSync(tmpFile, { force: true });
    }
  });

  it("uses env project name or generic fallback without exposing real customer project names", () => {
    expect(resolveTrialProjectName({}, "seed-project-jgxm-001")).toBe("试运行示范项目");
    expect(resolveTrialProjectName({ TRIAL_PROJECT_NAME: "自定义项目" }, "project-2")).toBe("自定义项目");
  });
});
