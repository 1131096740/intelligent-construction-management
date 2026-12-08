# Issue #558 T1 验收回执：项目经营总览与资金工作台提速重构

- 归属母单：`#510`（四维只读体检二期第 5 批）
- 关联子单：`#558`
- 变更分档：**T1**（涉及经营投影读模型与资金工作台 SQL）
- 日期：`2026-12-08`
- 生产服务器影响：**零写入 / 零迁移 / 未触碰生产环境**

## 改动摘要

1. **列级 TOAST 字节预算预检**（`services/api/src/operating-projection/projection-work-budget.ts`）：
   - 移除对最多 12 万行（20,000 `OperatingFact` + 100,000 `OperatingImpactEntry`）逐行构造全列 JSON 的 `to_jsonb(fact)::text` 与 `to_jsonb(impact)::text`。
   - 改为 `pg_column_size(row)` + 仅针对可 TOAST 压缩的大字段（`sourceSnapshot`、`subjectSnapshot`、`basisSnapshot`、`impactSnapshot`、`description`）补偿 `GREATEST(0, octet_length(...) - pg_column_size(...))`，完整保留 64 MiB TOAST 压缩炸弹拦截边界。
2. **事务内水位校验快照缓存**（`services/api/src/operating-projection/projection-snapshot-cache.ts` + `operating-projection.service.ts`）：
   - 在 `READ ONLY` `RepeatableRead` 事务完成全部权限校验之后、全量台账扫描之前，仅对命中槽位的请求执行 1 次轻量化 MVCC 水位查询（严格只复用 `OperatingProjectionService` 已查询的既有表列与 `SECURITY DEFINER` 函数，不增加任何 `jiangkong_runtime` 额外表权限）。
   - 缓存槽位按 `scopeKind`、排序后 `projectIds`、规范化 `filters`、`numericProtocolVersion`、`collectSourceReferenceTotals`、`allowExactCentsForClose`、`requireDetailPermission` + 每项目角色集合、截止时点与游标 `readAt` 严格隔离；返回前使用 `structuredClone` 深拷贝隔离，并实时重算 `readCompanyTransferBalances`。
   - 有界 LRU（上限 32 条、TTL 120s），任何关联表写入立即导致水位不匹配并触发失效重算，零陈旧金额风险；冷未命中不增加预检前 SQL 次数。
3. **资金工作台零 JSON 数组传参**（`services/api/src/funds-workbench/funds-workbench.service.ts`）：
   - 将 `countFundsViewsInTransaction` 中对最多 20,000 条 `sourceReferenceTotals` 的 `JSON.stringify` + `jsonb_to_recordset` 改为强类型数组 `unnest(text[], bigint[])`，同时在 `moneyComplete === false` 或流出为 `0` 时直接跳过无用数据。

## 真实 PostgreSQL 16.16 对账与性能实测

- 实库基线：隔离一次性容器 `postgres:16`（16.16，341 张公有表 + `issue400` 触发器 + `20261129022000` 生产存储函数），实测后容器与匿名卷均已核验清理（0 残留）。
- 样本规模：`2,000` 条 `OperatingFact` + `6,000` 条 `OperatingImpactEntry` + `5,000` 条资金流出 + `64 MiB` TOAST 压缩载荷边界：

| 指标 | 优化前 | 优化后 | 提升 / 结果 |
| --- | --- | --- | --- |
| `preflightProjectionWork` 冷预检耗时（5 次均值） | `73.82 ms` | `29.07 ms` | **2.54x 提速** |
| `OperatingProjectionService.getProjectView`（冷算 vs 水位命中缓存） | `258.17 ms` | `14.97 ms` | **17.24x 提速** |
| `FundsWorkbench` 5,000 条资金流出计数 SQL（`jsonb_to_recordset` vs `unnest`） | `18.78 ms` | `9.01 ms` | **2.08x 提速** |
| 冷/热投影分厘级深度一致性（`deepStrictEqual`） | — | **通过** | **0 分漂移** |
| 写入 1 条新 `OperatingFact` 后缓存即时失效校验 | — | **通过** | **0 延迟失效** |
| `64 MiB - 16 KiB` 通过 & `+32 KiB` 溢出拦截（TOAST 压缩边界） | — | **通过** | **413 边界无松动** |

## 门禁与回归证据

- `pnpm verify:f11-state-machine:local`：**PASSED**（40 轮随机交错、374 次资金不变量对账 0 分漂移、`cleanupOutcome: removed_verified`）
- `src/operating-projection/` + `src/funds-workbench/` + `src/database/dist-build-purity.spec.ts`：14 suites / 311 tests 全绿（含 `operating-projection.pbt.spec.ts`、`payment-refund-projection.pbt.spec.ts`、`operating-projection-conservation.spec.ts`、新增 `projection-snapshot-cache.spec.ts`）
- `pnpm --filter @jiangkong/api typecheck` / `lint`（0 errors） / `check:business-errors` / `build`：全绿
- `pnpm inspect:release-manifests --skip-build`：全绿（808 routes, 0 blockers）
