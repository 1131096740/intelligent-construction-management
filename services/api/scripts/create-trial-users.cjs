const fs = require("node:fs");
const path = require("node:path");
const bcrypt = require("bcryptjs");
const { PrismaClient } = require("@prisma/client");

const DEFAULT_TRIAL_PROJECT_ID = "seed-project-jgxm-001";

const ROLE_NAMES = {
  chairman: "董事长",
  contract_director: "合同部主管",
  contract_staff: "合同部成员",
  finance_director: "财务部主管",
  finance_staff: "财务部成员/出纳",
  material_director: "材料部主管",
  project_manager: "项目经理",
  comprehensive_director: "综合部主管",
  super_admin: "技术管理员"
};

function readEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  return fs
    .readFileSync(filePath, "utf8")
    .split(/\r?\n/)
    .reduce((values, line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) return values;
      const eq = trimmed.indexOf("=");
      if (eq === -1) return values;
      const key = trimmed.slice(0, eq).trim();
      const raw = trimmed.slice(eq + 1).trim();
      values[key] = raw.replace(/^['"]|['"]$/g, "");
      return values;
    }, {});
}

function assertNotProduction(env = process.env) {
  const candidates = [env.NODE_ENV, env.APP_ENV, env.JIANGKONG_ENV]
    .filter((value) => typeof value === "string")
    .map((value) => value.trim().toLowerCase());
  if (candidates.includes("production") || candidates.includes("prod")) {
    throw new Error(
      "Refusing to run create-trial-users in production environment (NODE_ENV=production)."
    );
  }
}

function parseCliFlags(argv = []) {
  let execute = false;
  let explicitDryRun = false;
  let usersFile = null;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--execute") {
      execute = true;
    } else if (arg === "--dry-run") {
      explicitDryRun = true;
    } else if (arg === "--users-file") {
      index += 1;
      if (index >= argv.length || !argv[index]?.trim()) {
        throw new Error("--users-file requires a JSON file path");
      }
      usersFile = argv[index].trim();
    } else if (arg.startsWith("--users-file=")) {
      const value = arg.slice("--users-file=".length).trim();
      if (!value) {
        throw new Error("--users-file requires a JSON file path");
      }
      usersFile = value;
    } else {
      throw new Error(`Unsupported argument: ${arg}`);
    }
  }

  return {
    dryRun: explicitDryRun || !execute,
    execute: execute && !explicitDryRun,
    usersFile
  };
}

function validateTrialUsers(rawUsers) {
  if (!Array.isArray(rawUsers) || rawUsers.length === 0) {
    throw new Error("Trial users payload must be a non-empty JSON array");
  }
  return rawUsers.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`Invalid trial user entry at index ${index}`);
    }
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    const phone = typeof entry.phone === "string" ? entry.phone.trim() : "";
    const positionKey = typeof entry.positionKey === "string" ? entry.positionKey.trim() : "";
    if (!id || !name) {
      throw new Error(`Trial user at index ${index} requires non-empty id and name`);
    }
    if (!/^1\d{10}$/u.test(phone)) {
      throw new Error(`Trial user ${id} has an invalid 11-digit phone number`);
    }
    if (!ROLE_NAMES[positionKey]) {
      throw new Error(`Unsupported positionKey for trial user ${id}: ${positionKey}`);
    }
    let globalPositionKeys;
    if (entry.globalPositionKeys !== undefined) {
      if (
        !Array.isArray(entry.globalPositionKeys) ||
        entry.globalPositionKeys.length === 0 ||
        entry.globalPositionKeys.some(
          (key) => typeof key !== "string" || !ROLE_NAMES[key.trim()]
        )
      ) {
        throw new Error(`Invalid globalPositionKeys for trial user ${id}`);
      }
      globalPositionKeys = entry.globalPositionKeys.map((key) => key.trim());
    }
    return {
      id,
      name,
      phone,
      positionKey,
      ...(globalPositionKeys ? { globalPositionKeys } : {})
    };
  });
}

function loadTrialUsers(env = process.env, cliFlags = {}) {
  const usersFile = cliFlags.usersFile || env.TRIAL_USERS_FILE?.trim() || null;
  if (usersFile) {
    const resolvedPath = path.resolve(usersFile);
    if (!fs.existsSync(resolvedPath)) {
      throw new Error(`Trial users file not found: ${resolvedPath}`);
    }
    const raw = fs.readFileSync(resolvedPath, "utf8");
    return validateTrialUsers(JSON.parse(raw));
  }
  const inlineJson = env.TRIAL_USERS_JSON?.trim();
  if (inlineJson) {
    return validateTrialUsers(JSON.parse(inlineJson));
  }
  throw new Error(
    "Trial users must be supplied externally via --users-file <path>, TRIAL_USERS_FILE, or TRIAL_USERS_JSON"
  );
}

function maskPhone(phone) {
  return typeof phone === "string" && phone.length === 11
    ? `${phone.slice(0, 3)}****${phone.slice(7)}`
    : "***";
}

function initialTemporaryPassword(env) {
  const password = env.INITIAL_USER_TEMPORARY_PASSWORD?.trim();
  if (!password) {
    throw new Error("INITIAL_USER_TEMPORARY_PASSWORD is required");
  }
  if (password.length < 8 || !/\S/u.test(password)) {
    throw new Error("INITIAL_USER_TEMPORARY_PASSWORD must be at least 8 non-blank characters");
  }
  return password;
}

async function ensurePosition(prisma, positionKey) {
  const name = ROLE_NAMES[positionKey];
  if (!name) throw new Error(`Unsupported position: ${positionKey}`);
  return prisma.position.upsert({
    where: { key: positionKey },
    update: { name },
    create: { key: positionKey, name }
  });
}

function buildUserUpdate(user, passwordHash, resetExistingPassword) {
  return {
    ...(resetExistingPassword ? { passwordHash, mustChangePassword: true } : {}),
    isActive: true
  };
}

function resolveTrialProjectName(env, projectId) {
  return env.TRIAL_PROJECT_NAME?.trim() || (projectId === DEFAULT_TRIAL_PROJECT_ID ? "试运行示范项目" : "");
}

async function upsertTrialUser(prisma, user, projectId, passwordHash, resetExistingPassword) {
  const globalPositionKeys = user.globalPositionKeys || [user.positionKey];
  const globalPositions = await Promise.all(
    globalPositionKeys.map((positionKey) => ensurePosition(prisma, positionKey))
  );
  await prisma.user.upsert({
    where: { id: user.id },
    update: buildUserUpdate(user, passwordHash, resetExistingPassword),
    create: {
      id: user.id,
      name: user.name,
      phone: user.phone,
      passwordHash,
      mustChangePassword: true,
      isActive: true
    }
  });
  for (const position of globalPositions) {
    await prisma.userPosition.deleteMany({
      where: { userId: user.id, positionId: position.id, projectId: null }
    });
    await prisma.userPosition.create({
      data: { userId: user.id, positionId: position.id, projectId: null }
    });
  }
  await prisma.projectMember.upsert({
    where: {
      projectId_userId_positionKey: {
        projectId,
        userId: user.id,
        positionKey: user.positionKey
      }
    },
    update: {},
    create: { projectId, userId: user.id, positionKey: user.positionKey }
  });
}

async function main(argv = process.argv.slice(2)) {
  const env = {
    ...readEnvFile(path.resolve(__dirname, "..", ".env")),
    ...process.env
  };
  assertNotProduction(env);
  const cliFlags = parseCliFlags(argv);
  const trialUsers = loadTrialUsers(env, cliFlags);
  const projectId = env.TRIAL_PROJECT_ID || DEFAULT_TRIAL_PROJECT_ID;
  const projectName = resolveTrialProjectName(env, projectId);
  const resetExistingPassword = env.RESET_TRIAL_USER_INITIAL_PASSWORDS === "true";

  if (cliFlags.dryRun) {
    console.log(
      `[dry-run] Would process ${trialUsers.length} trial users for project ${projectName || projectId} (${projectId}). Pass --execute to apply changes.`
    );
    for (const user of trialUsers) {
      console.log(`  - ${user.id} (${user.positionKey}, ${maskPhone(user.phone)})`);
    }
    return;
  }

  if (!process.env.DATABASE_URL && env.DATABASE_URL) {
    process.env.DATABASE_URL = env.DATABASE_URL;
  }
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is required");
  }

  const password = initialTemporaryPassword(env);
  const prisma = new PrismaClient();
  try {
    let project = await prisma.project.findUnique({ where: { id: projectId }, select: { id: true, name: true } });
    if (!project) {
      throw new Error(`Project not found: ${projectId}`);
    }
    if (projectName && project.name !== projectName) {
      project = await prisma.project.update({
        where: { id: project.id },
        data: { name: projectName },
        select: { id: true, name: true }
      });
    }
    const passwordHash = await bcrypt.hash(password, 10);
    for (const user of trialUsers) {
      await upsertTrialUser(prisma, user, project.id, passwordHash, resetExistingPassword);
    }

    console.log(`Created/updated ${trialUsers.length} trial users for project ${project.name} (${project.id}).`);
    console.log(
      resetExistingPassword
        ? "The configured initial password was reset for all listed trial users."
        : "The configured initial password was applied only to newly-created trial users."
    );
    if (!resetExistingPassword) {
      console.log(
        "Existing trial user passwords were preserved. Set RESET_TRIAL_USER_INITIAL_PASSWORDS=true to reset them."
      );
    }
    console.log(
      resetExistingPassword
        ? "mustChangePassword: true"
        : "mustChangePassword: true for newly-created users; existing user flags were preserved."
    );
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = {
  assertNotProduction,
  buildUserUpdate,
  initialTemporaryPassword,
  loadTrialUsers,
  parseCliFlags,
  resolveTrialProjectName
};
