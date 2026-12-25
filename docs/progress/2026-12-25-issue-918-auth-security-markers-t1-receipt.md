# 认证安全标记与限流物理隔离及短信投递状态机（Issue #918 T1 验证回执）

- 日期：2026-12-25
- 分支：`feat/issue-918-auth-security-markers-and-sms-state`
- 代码基线：`origin/main` @ `1a108ff98`（`1a108ff987d0f65603d554bb9be9fd39b646cc11`）
- 代码候选 SHA：`27dba23f6`（`27dba23f6d790cc5bcba74e03cc924c87aaa0bc5`，24 files changed, +2797/-129；本回执文件以独立文档提交追加）
- 验证分档：`T1`（触及 Prisma Schema、数据库迁移 `#422` 与认证核心安全路径）
- 关联 Issues：Closes #918（Part of #915）

## 业务与安全目标

围绕全应用隐式状态机治理路线（#915）认证安全专项（#918），解决两类高危隐式状态耦合问题：

1. **认证安全状态与限流表彻底物理隔离**：将 8 类认证安全标记（会话轮换宽限、会话显式吊销、踢出其他会话、可信设备活跃/吊销/批量失效/豁免、董事长一次性应急逃生凭证）从可清理的 `AuthRateLimit` 迁移至专用持久表 `AuthSecurityMarker`；运行时角色 `jiangkong_runtime` 仅授予 `SELECT, INSERT, UPDATE`（零 `DELETE`/`TRUNCATE`），所有失效与单次消费通过 `invalidatedAt` 软失效与条件 `updateMany`（`count === 1`）完成，确保清空 `AuthRateLimit` 时全部安全拦截 100% 持续生效。
2. **短信验证码投递与核验显式状态机**：为 `SmsChallenge` 引入显式 `deliveryStatus` 状态机（`sending -> delivered | failed`，同步维护旧 `delivered` 布尔字段保持向后兼容），消除“短信网关已发出但发信后落库 `delivered=true` 失败/崩溃导致真码永久失效”的故障窗口；网关发信失败标记 `failed` 永不可核验，发信后落库失败停留在 `sending` 时允许凭真码在 TTL 内安全核验并原子晋升为 `delivered` + `consumedAt`，同时完整保留 5 次错码封顶、过期拒绝、绑定校验、单次防重放、60 秒冷却与 `SELECT ... FOR UPDATE` 并发互斥。

## 4 组线性提交摘要（基于 `origin/main` `1a108ff98`）

1. **数据库 Schema、迁移 `#422` 与门禁清单**（`2b1f70c5b`，10 files, +310/-21）
   - `services/api/prisma/schema.prisma`：新增 `AuthSecurityMarker` 模型（含 3 组复合/TTL 索引）及 `SmsChallenge.deliveryStatus String @default("sending")`。
   - `services/api/prisma/migrations/20261225010000_auth_security_markers_and_sms_delivery_status/migration.sql`（SHA256 `edd9a54ce536f07a055433468cb1773ee5c03eb3cc0f2f30d3b6ff9b16bd8e7c`）：
     - 单事务、零破坏性 DDL、双次重跑幂等、100% 兼容回滚（不改写/不删除 `AuthRateLimit` 既有行）。
     - 幂等回填未过期 8 类安全标记（`ON CONFLICT ("key") DO NOTHING`，会话类通过 `RefreshToken` 关联 `userId`，孤儿会话允许 `userId = NULL`），并按列存在守卫回填存量 `SmsChallenge.deliveryStatus`（`delivered=true -> 'delivered'`，`false -> 'failed'`）。
     - CHECK 约束：`AuthSecurityMarker_markerType_check`、`AuthSecurityMarker_key_nonempty_check`、`SmsChallenge_deliveryStatus_check`。
     - 最小权限 ACL 与迁移内自检：`PUBLIC` 全撤销；`jiangkong_runtime` 仅 `SELECT, INSERT, UPDATE`（严格断言无 `DELETE`/`TRUNCATE`/`REFERENCES`/`TRIGGER`/`WITH GRANT OPTION`）；`jiangkong_backup_reader` 仅 `SELECT`。
   - 同步更新迁移基线、动态门、归零策略与本地入职授权夹具：`database-dynamic-gate-manifest.json`（`422`）、`dynamic-gate-353.cjs`、`run-database-dynamic-gate-local.cjs`、`local-staged-tail-qualification.cjs`（`CANDIDATE422=373c0f553085c6a966019308296255fa9263cb9ec96cb0bfe9ed63517f69642e`）、`scripts/lib/pol21-cross-domain-acceptance.mjs`、`services/api/scripts/business-zeroing-policy.cjs`、`services/api/scripts/business-zeroing-tool.test.cjs`（200 表含 `AuthSecurityMarker`）、`services/api/prisma/run-employee-onboarding-local.cjs`（未修改已封缄的 `employee-onboarding-runtime-grants.sql`）。
2. **认证安全标记迁移至 `AuthSecurityMarker`**（`032560483`，10 files, +1016/-101）
   - `services/api/src/auth/auth-session-markers.ts` & `auth-session-markers.spec.ts`：新增 8 类显式类型枚举 `AUTH_SECURITY_MARKER_TYPES` 与类型化描述构造器。
   - `services/api/src/auth/auth.service.ts`、`guards/jwt-auth.guard.ts`、`account-security.service.ts`：全部 8 条安全标记读写链路迁移至 `AuthSecurityMarker`（零 `DELETE`，使用 `upsert` / `updateMany({ invalidatedAt })` 与 fail-closed 守卫）；真正的限流逻辑（`AuthRateLimitService`、密码确认限流、换绑手机限流）保留在 `AuthRateLimit`。
   - 更新并新增 5 组认证单测，显式证明清空 `AuthRateLimit` 后吊销会话、吊销可信设备与已消费逃生凭证仍 100% 拒绝且活跃可信设备不受影响。
3. **短信验证码投递状态机与崩溃恢复**（`47e794bc2`，3 files, +1011/-7）
   - `services/api/src/auth/sms-challenge-state.ts`：冻结流转表 `SMS_DELIVERY_TRANSITIONS`（`sending -> delivered | failed`，终态不可逆）、fail-closed `resolveSmsDeliveryStatus`、同步构造器 `buildSmsDeliveryStateData`。
   - `services/api/src/auth/sms-verification.service.ts`：发信前预占 `sending`；网关异常时有界重试（`[50, 150]` ms）落盘 `failed` 并重抛；网关成功后有界重试落盘 `delivered`，重试耗尽仅打印脱敏 `id` 告警；`verify()` 在 `FOR UPDATE` 行锁下允许 `delivered` 与 `sending` 核验，真码命中时原子写 `consumedAt` 并晋升 `delivered`，错码只增 `attempts` 不晋升。
   - `services/api/src/auth/sms-verification.service.spec.ts`：14 项状态矩阵、故障注入、5 次上限、过期与 5 路并发单测。
4. **真实 PostgreSQL 16 受限角色集成测试**（`27dba23f6`，1 file, +460）
   - `services/api/src/auth/auth-security-markers-and-sms-state.pg.spec.ts`：默认无 PG 环境变量时自动 `skip`，在一次性 PG 16 容器下以受限非超级用户 `jiangkong_runtime` 端到端验证 ACL、`CHECK` 约束、`TRUNCATE "AuthRateLimit"` 隔离与 `SmsChallenge` 状态机/并发恢复。

## 验证命令与实测结果（代码候选 `27dba23f6`）

| 类别 | 命令 | 结果 | 统计 / 证据 |
| --- | --- | --- | --- |
| 变更分档 | `pnpm verify:verification-tier:local` | PASS（自动计算 `T1`） | 24 文件（触发原因：迁移 `#422` + `schema.prisma`） |
| 认证领域 Jest（含 PG 套件默认 skip 检查） | `pnpm --filter @jiangkong/api test -- --testPathPattern='src/auth/'` | PASS | **23/23 单元测试套件通过（405/405 passed），1 个 PG 套件默认跳过（3 skipped）**，4.795s |
| 邻近领域 Jest（组织/文件/审批） | `pnpm --filter @jiangkong/api test -- --testPathPattern='src/(organization\|file\|approval)/' --testPathIgnorePatterns='\.pg(\.diagnostic)?\.spec\.ts$'` | PASS | **79/79 套件通过，1515/1515 passed（9 skipped）**，26.354s |
| API 静态与构建 | `NODE_OPTIONS="--max-old-space-size=8192" pnpm --filter @jiangkong/api typecheck && lint && build` | PASS | 0 errors, 0 warnings |
| 迁移基线检查 | `pnpm check:migration-baseline` | PASS | `expectedDirectoryCount: 422`, `drift: []`, 终端迁移 `20261225010000_auth_security_markers_and_sms_delivery_status` |
| 业务归零工具（Node 22） | `PATH="$HOME/.nvm/versions/node/v22.24.0/bin:$PATH" node --test services/api/scripts/business-zeroing-tool.test.cjs` | PASS | **75/75 passed**（3.40s，含 200 表完整归类与 `AuthSecurityMarker` 保护策略） |
| CI 编排与动态门测试 | `pnpm test:ci-orchestration` | PASS | **293/293 passed**（16.84s，含迁移基线与动态门测试） |
| 架构边界与业务语言 | `pnpm check:architecture-boundaries && pnpm check:business-language` | PASS | 1922 生产文件，0 新增违规 |
| 全站发布清单 | `pnpm inspect:release-manifests` | PASS | 1167 路由 / 738 动作 / POL-21 15/15 / POL-23 ready / 0 blockers |
| 真实隔离 PG 16（受限 `jiangkong_runtime`） | 本地一次性 `postgres:16`（PG `16.16`，容器 `f1573343c1c9`）执行 422 台账核验 + 预置数据原样执行迁移 `#422` + 双次重跑幂等 + ACL 断言 + `jest --runInBand src/auth/auth-security-markers-and-sms-state.pg.spec.ts` | PASS | **3/3 E2E 通过（1.587s）**：① 422 台账与 `CANDIDATE422` 哈希精确匹配；② 回填 9/9 活跃标记（含孤儿 `userId=NULL`）、0 过期/限流泄漏、12/12 `AuthRateLimit` 零改动、`SmsChallenge` 准确回填 `'delivered'`/`'failed'`；③ 重跑保留活跃 `'sending'` 与 `invalidatedAt`；④ `jiangkong_runtime` 对 `AuthSecurityMarker` 仅具 `SELECT/INSERT/UPDATE`，`DELETE`/`TRUNCATE` 触发 `42501` 拒绝；⑤ `TRUNCATE "AuthRateLimit"` 后已吊销会话/可信设备/已消费逃生凭证 100% 拦截且活跃可信设备正常放行；⑥ `SmsChallenge` 发信后 DB 故障恢复成功，网关失败/5次错码/过期/5路 `FOR UPDATE` 并发重放全部拦截；⑦ `docker rm --force --volumes f1573343c1c9` 完成清理，容器与匿名卷残留 `0` |

## 回滚兼容性与未覆盖边界

1. **回滚安全性**：迁移 `#422` 仅新增表 `AuthSecurityMarker` 与可默认列 `SmsChallenge."deliveryStatus"`，零破坏性 DDL、零改写/删除 `AuthRateLimit`、未施加跨列冲突约束，回滚至 `#918` 前版本应用 100% 安全。
2. **尚未推送与提 PR**：按 `AGENTS.md` 规范，分支停留在本地等待所有者确认后再推送远端、创建 PR 并跟踪 PR CI 及合并后 `main` 完整 CI（含 `Verify change verification tier`、`Secret Scan (Gitleaks)` 与全量数据库门禁）至全部绿灯。
3. **本地 Docker 基线注记**：本机既有历史停止容器 `7081dc82fff8`（`jgzg-ui-audit-pg16-20261206`，创建于 2 周前）按 `docs/runbooks/local-development-docker-cleanup.md` 规定未触碰；本次全部新建临时容器及匿名卷均已按精确 ID 删除并核验 0 残留。
