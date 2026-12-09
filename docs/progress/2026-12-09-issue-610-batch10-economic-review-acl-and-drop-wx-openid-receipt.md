# Issue #610 T1 验收回执：第 10 批 `ContractEconomicReviewFileReference` 最小授权与 `#523` 第二阶段删除空列 `User.wxOpenid`

- **日期**：2026-12-09
- **关联单号**：`#610`（母单 `#510` 四维体检整改收官批次；延续 `#523` 第二阶段）
- **分支**：`chore/610-batch10-economic-review-acl-and-drop-wx-openid`（通过独立临时 worktree 推进，合并后即清理）
- **变更分档**：`T1`（含第 371 条 Prisma 数据库迁移、Prisma Schema 更新与运行角色授权收敛）

## 一、生产只读核查前提（2026-12-09 09:42 CST）

1. **`ContractEconomicReviewFileReference` 潜伏缺权**：
   - `jg_contract_direct_review_retention_binding_v1` 已存在 `protocolVersion = 1` 绑定记录且指向 `jiangkong_runtime`，且已具备 `SELECT` 权限；
   - `ContractEconomicReviewFileReference` 仅授予 `jiangkong_runtime` 两列只读权（`SELECT(fileId, objectKey)`），缺少表级 `SELECT` 与 `INSERT`（当前表内 `0` 行、`ContractEconomicReview` `0` 行故暂未报错，一旦首次发起直签合同经济关系复核即触发缺权阻断）。
2. **`#523` 第二阶段 `User.wxOpenid` 删除条件**：
   - 运行代码（`services/api/src/`、`apps/`、`packages/`）对 `wxOpenid` / `/auth/wx-login` 已是 **0 处引用**；
   - 生产数据库 `jiangkong`：`User` 共 `22` 行，`wxOpenid` 非空数 **`0`**；
   - Nginx 与 `jiangkong-api` 日志 `/auth/wx-login` 命中 **`0`** 次。

## 二、核心变更

1. **新增第 371 条迁移** `services/api/prisma/migrations/20261209100000_batch10_economic_review_acl_and_drop_wx_openid/migration.sql`：
   - 对 `jiangkong_runtime` 授予最小必要表级权限 `GRANT SELECT, INSERT ON TABLE public."ContractEconomicReviewFileReference"`（严格不授 `UPDATE`/`DELETE`，满足 `contract-direct-review-qualification.ts` 的 `noElevatedRights` 反提权门禁）；对 `jiangkong_backup_reader` 授予只读 `SELECT`；
   - 删除 `User.wxOpenid` 前内置 fail-closed 守卫：若存在任何非空 `wxOpenid` 记录则直接 `RAISE EXCEPTION` 回滚整笔事务；确认全空后幂等删除索引 `User_wxOpenid_key` 与空列 `User.wxOpenid`。
2. **同步 Schema 与 371 迁移基线门禁**：
   - 从 `services/api/prisma/schema.prisma` `model User` 移除 `wxOpenid`；
   - 同步 `database-dynamic-gate-manifest.json`（371 条，terminal checksum `2db881fe9a39fc95ed6853596eb17a2a12ffda5d83f8225e29a0794dbab3bf2c`）、`dynamic-gate-353.cjs`、`run-database-dynamic-gate-local.cjs`、`local-staged-tail-qualification.cjs`（`CANDIDATE371 = d99433f75844c8eb5292a33d4f212f43ad1837228ca863807f86da00dae7ec99`）与 `scripts/lib/pol21-cross-domain-acceptance.mjs`；
   - 历史 205/259 阶段 SHA-256 封存的 ACL JSON 保持原状不动（仅作用于 205/259 历史迁移前缀）。
3. **新增守卫单测**：`services/api/src/database/batch10-economic-review-acl-and-drop-wx-openid.spec.ts`。

## 三、本地与隔离 PostgreSQL 16 验证结果

| 验证项 | 结果 |
| --- | --- |
| `pnpm --filter @jiangkong/api exec prisma generate` | 通过 |
| `pnpm check:migration-baseline` | **371 clean（0 漂移）** |
| `pnpm --filter @jiangkong/api typecheck / lint / build` | 0 错误 0 警告 |
| 后端核心回归（17 组套件，含新守卫与 auth/file-binding） | **17/17 套件、272/272 用例全绿** |
| `pnpm test:ci-orchestration` | **266/266 通过** |
| `pnpm inspect:release-manifests --skip-build` | **10/10 全站清单 READY（POL-21 15/15、POL-23 ready、0 阻塞）** |
| 隔离 PG16 `370 -> 371` 升级演练（含非空拦截 + 幂等重放 + 权限矩阵 + `prisma migrate diff` + 匿名卷清理） | 非空 `wxOpenid` 拦截回滚验证通过；升级后 `User.wxOpenid`/`User_wxOpenid_key` 均消失；`jiangkong_runtime` 权限精确为 `SELECT=true, INSERT=true, UPDATE=false, DELETE=false`；`prisma migrate diff` 零漂移；容器与匿名卷核验清零 |
| 3 组官方 CI PG16 核心门禁（`simple-takeover`、`issue420`、`issue421`） | **3/3 套件（4+3+6 = 13 项 E2E）全部通过**（33s） |
