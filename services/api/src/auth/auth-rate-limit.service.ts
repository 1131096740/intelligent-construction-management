import { HttpException, Injectable } from "@nestjs/common";
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { observeTask12AuthTransaction } from "../database/task12-auth-transaction-phase";
import { PrismaService } from "../database/prisma.service";

export interface AccountHttpRequest {
  socket?: { remoteAddress?: string };
  headers?: Record<string, string | string[] | undefined>;
  method?: string;
  route?: { path?: string };
  path?: string;
  body?: Record<string, unknown>;
  user?: { id?: string };
}
export function accountClientAddress(request: AccountHttpRequest) {
  const peer = request.socket?.remoteAddress ?? "unknown";
  const forwarded = request.headers?.["x-real-ip"];
  // 仅信任本机反向代理覆盖写入的真实地址，公网请求的同名头一律忽略。
  return ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(peer) && typeof forwarded === "string" && isIP(forwarded)
    ? forwarded : peer;
}

const AUTH_RATE_LIMIT_PRUNE_INTERVAL_MS = 5 * 60 * 1000;

export interface AuthRateLimitBucket {
  scope: string;
  value: string;
  seconds: number;
  max: number;
}

class RateLimitExceededRollbackError extends Error {
  constructor() {
    super("RATE_LIMIT_EXCEEDED_ROLLBACK");
  }
}

@Injectable()
export class AuthRateLimitService {
  private lastPrunedAt = 0;

  constructor(private readonly prisma: PrismaService) {}

  async tryTake(limits: AuthRateLimitBucket[], request?: object): Promise<boolean> {
    if (limits.length === 0) return true;
    const now = Date.now();
    const shouldPrune = now - this.lastPrunedAt >= AUTH_RATE_LIMIT_PRUNE_INTERVAL_MS;
    const phase = observeTask12AuthTransaction(request);
    let pruned = false;
    try {
      await this.prisma.$transaction(async (tx) => {
        phase.step("CALLBACK_ENTERED");
        if (shouldPrune) {
          phase.step("DELETE_PENDING");
          await tx.authRateLimit.deleteMany({ where: { expiresAt: { lt: new Date(now - 86400_000) } } });
          phase.step("DELETE_RETURNED");
          pruned = true;
        }
        let ordinal = 0;
        for (const limit of limits) {
          const window = Math.floor(now / (limit.seconds * 1000));
          const hash = createHash("sha256").update(limit.value).digest("hex");
          const key = `${limit.scope}:${hash}:${window}`;
          ordinal++;
          phase.step(ordinal === 1 ? "UPSERT_1_PENDING" : "UPSERT_2_PENDING", ordinal);
          const result = await tx.authRateLimit.upsert({
            where: { key },
            create: { key, hits: 1, expiresAt: new Date((window + 1) * limit.seconds * 1000) },
            update: { hits: { increment: 1 } }
          });
          phase.step(ordinal === 1 ? "UPSERT_1_RETURNED" : "UPSERT_2_RETURNED", ordinal);
          if (result.hits > limit.max) {
            phase.step("CALLBACK_RETURNED");
            // 抛出内部哨兵异常触发 Prisma $transaction 回滚，杜绝超限请求仍提交前面桶的 +1 计数
            throw new RateLimitExceededRollbackError();
          }
        }
        phase.step("CALLBACK_RETURNED");
        return true;
      });
      phase.step("TX_RESOLVED");
      if (pruned) this.lastPrunedAt = now;
      return true;
    } catch (error) {
      if (error instanceof RateLimitExceededRollbackError) {
        phase.step("TX_RESOLVED");
        return false;
      }
      phase.capture(error);
      throw error;
    }
  }

  async take(limits: AuthRateLimitBucket[], request?: object) {
    const allowed = await this.tryTake(limits, request);
    if (!allowed) throw new HttpException("操作过于频繁，请稍后再试或联系管理员", 429);
  }
}
