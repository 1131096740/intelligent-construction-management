import { HttpException, Injectable, Logger, Optional, type OnModuleInit } from "@nestjs/common";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../database/prisma.service";
import {
  OPERATIONAL_WRITE_MODULES,
  type OperationalWriteModule
} from "./operational-write-freeze.registry";

import { isOperationalWriteFrozen } from "../../scripts/operational-write-freeze-policy.cjs";

export type OperationalWriteFreezeMode = "off" | "all" | "modules";

export interface OperationalWriteFreezeState {
  mode: OperationalWriteFreezeMode;
  modules: OperationalWriteModule[];
}

function sameModules(
  left: readonly string[],
  right: readonly string[]
): boolean {
  if (left.length !== right.length) return false;
  return left.every((value, index) => value === right[index]);
}

function canonicalizeModuleList(raw: readonly unknown[]): string[] {
  const known = OPERATIONAL_WRITE_MODULES as readonly string[];
  const present = new Set(
    raw.filter((item): item is string => typeof item === "string" && item.trim() !== "")
  );
  const canonical = known.filter((module) => present.has(module));
  const unknown = [...present].filter((item) => !known.includes(item)).sort();
  return [...canonical, ...unknown];
}

@Injectable()
export class OperationalWriteFreezeService implements OnModuleInit {
  private readonly logger = new Logger(OperationalWriteFreezeService.name);

  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly audit?: AuditService
  ) {}

  async onModuleInit(): Promise<void> {
    if (
      process.env.NODE_ENV === "test" ||
      process.env.SKIP_DATABASE_CONNECT === "true"
    ) {
      return;
    }
    await this.recordFreezeStateAuditIfChanged();
  }

  readState(env: NodeJS.ProcessEnv = process.env): OperationalWriteFreezeState {
    try {
      // Delegate validation to the shared runtime policy first so invalid
      // configurations always fail closed with the same error code.
      isOperationalWriteFrozen(env, "account");
    } catch {
      throw this.invalidConfiguration();
    }
    const mode = (env.OPERATIONAL_WRITE_FREEZE_MODE?.trim() || "off") as OperationalWriteFreezeMode;
    if (mode !== "modules") {
      return { mode, modules: [] };
    }
    return {
      mode,
      modules: OPERATIONAL_WRITE_MODULES.filter((module) =>
        isOperationalWriteFrozen(env, module)
      )
    };
  }

  isFrozen(module: OperationalWriteModule): boolean {
    try {
      return isOperationalWriteFrozen(process.env, module);
    } catch {
      throw this.invalidConfiguration();
    }
  }

  isAllFrozen(): boolean {
    return this.readState(process.env).mode === "all";
  }

  isAnyFrozen(modules: readonly OperationalWriteModule[]): boolean {
    const state = this.readState(process.env);
    if (state.mode === "all") return true;
    if (state.mode === "off") return false;
    return modules.some((module) => state.modules.includes(module));
  }

  assertCanWrite(module: OperationalWriteModule) {
    if (this.isFrozen(module)) {
      throw new HttpException({
        statusCode: 503,
        code: "OPERATIONAL_WRITE_FREEZE_ACTIVE",
        message: "系统当前仅开放安全查询，请稍后刷新重试"
      }, 503);
    }
  }

  async recordFreezeStateAuditIfChanged(
    env: NodeJS.ProcessEnv = process.env
  ): Promise<boolean> {
    if (env.SKIP_DATABASE_CONNECT === "true") {
      return false;
    }
    if (!this.prisma || typeof this.prisma.auditLog?.findFirst !== "function") {
      return false;
    }
    try {
      const current = this.readState(env);
      const latest = await this.prisma.auditLog.findFirst({
        where: { action: "system.write_freeze.state" },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: { metadata: true }
      });

      let previousMode: string | null = null;
      let previousModules: string[] = [];

      if (latest) {
        const meta =
          latest.metadata &&
          typeof latest.metadata === "object" &&
          !Array.isArray(latest.metadata)
            ? (latest.metadata as Record<string, unknown>)
            : {};
        previousMode = typeof meta.mode === "string" ? meta.mode : null;
        previousModules = Array.isArray(meta.modules)
          ? canonicalizeModuleList(meta.modules)
          : [];
        if (
          previousMode === current.mode &&
          sameModules(previousModules, current.modules)
        ) {
          return false;
        }
      } else if (current.mode === "off") {
        return false;
      }

      const auditRecorder =
        this.audit && typeof this.audit.record === "function"
          ? this.audit
          : typeof this.prisma.auditLog?.create === "function"
            ? new AuditService(this.prisma)
            : null;
      if (!auditRecorder) {
        return false;
      }

      await auditRecorder.record(this.prisma, {
        actorUserId: null,
        action: "system.write_freeze.state",
        businessType: "operational_write_freeze",
        metadata: {
          previousMode,
          previousModules,
          mode: current.mode,
          modules: current.modules,
          source: "runtime_startup"
        }
      });
      return true;
    } catch {
      this.logger.warn("写冻结状态启动审计记录暂未完成，不影响服务启动");
      return false;
    }
  }

  private invalidConfiguration() {
    return new HttpException({
      statusCode: 503,
      code: "OPERATIONAL_WRITE_FREEZE_CONFIGURATION_INVALID",
      message: "系统运行控制配置无效，请联系管理员"
    }, 503);
  }
}
